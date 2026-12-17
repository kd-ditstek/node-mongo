'use strict';

const { Notification, NotificationTemplate, User, Membership } = require('../../database/models');
const { TEMPLATES, CATEGORIES, renderTemplate } = require('./notification.templates');
const { redact } = require('../../utils/sanitize');
const { NotFoundError, BadRequestError } = require('../../utils/errors');
const { paginate, dateRangeFilter } = require('../../utils/pagination');
const queues = require('../../queues');
const audit = require('../audit-logs/audit.service');
const logger = require('../../utils/logger');

const SENSITIVE_BODY = '[Content withheld: contains a security link]';
const DUPLICATE_KEY = 11000;
const PREF_KEY = { email: 'email', in_app: 'inApp' };

async function loadOverride(organizationId, key) {
  if (!organizationId) return null;
  return NotificationTemplate.findOne({ organizationId, key, isActive: true })
    .setOptions({ skipTenant: true })
    .select('title text html')
    .lean();
}

/** Users can opt out per category and channel; security notifications cannot be disabled. */
function allowedByPreferences(user, category, channel) {
  if (category === 'security') return true;
  const prefs = user.notificationPreferences?.get?.(category) ?? user.notificationPreferences?.[category];
  return prefs?.[PREF_KEY[channel]] !== false;
}

/**
 * Creates notifications for a user on one or more channels.
 *  - in_app: stored and immediately visible ("sent").
 *  - email:  stored as "pending" and delivered asynchronously by the email queue (retried with backoff).
 * `dedupeKey` makes the call idempotent per channel (e.g. one low-stock alert per item per day).
 * Inside a transaction pass `tx`: email jobs are enqueued only after commit.
 */
async function notify({ userId, organizationId = null, template, data = {}, channels, dedupeKey = null, tx }) {
  const user = await User.findById(userId).select('email firstName notificationPreferences status').lean();
  if (!user) return [];
  const override = await loadOverride(organizationId, template);
  const rendered = renderTemplate(template, data, override);
  const created = [];

  for (const channel of channels || TEMPLATES[template].channels) {
    if (!allowedByPreferences(user, rendered.category, channel)) continue;
    let row;
    try {
      row = await Notification.create({
        user: userId,
        organizationId,
        channel,
        template,
        category: rendered.category,
        title: rendered.title,
        body: rendered.sensitive ? SENSITIVE_BODY : rendered.text,
        data: rendered.sensitive ? null : redact(data),
        status: channel === 'in_app' ? 'sent' : 'pending',
        sentAt: channel === 'in_app' ? new Date() : null,
        dedupeKey: dedupeKey ? `${dedupeKey}:${userId}` : null,
      });
    } catch (err) {
      if (err.code === DUPLICATE_KEY && dedupeKey) continue; // already notified for this event
      throw err;
    }
    created.push(row);

    if (channel === 'email') {
      const enqueue = () =>
        queues.enqueue(
          queues.QUEUES.EMAIL,
          'send',
          // Secrets travel only inside the job payload, which is deleted once processed.
          { notificationId: String(row._id), data: rendered.sensitive ? data : undefined },
          {
            jobId: `notification-${row._id}`,
            attempts: 5,
            ...(rendered.sensitive ? { removeOnComplete: true, removeOnFail: { age: 3600 } } : {}),
          },
        );
      if (tx) {
        tx.afterCommit(() =>
          enqueue().catch((err) => logger.error({ err, notificationId: String(row._id) }, 'Failed to enqueue email')),
        );
      } else {
        await enqueue();
      }
    }
  }
  return created;
}

/** Fan-out through the notifications queue so large audiences never block the request. */
async function notifyMany({ userIds, organizationId, template, data, channels, dedupeKey }) {
  if (!userIds.length) return null;
  return queues.enqueue(queues.QUEUES.NOTIFICATIONS, 'fanout', {
    userIds: userIds.map(String),
    organizationId: organizationId ? String(organizationId) : null,
    template,
    data,
    channels,
    dedupeKey,
  });
}

// ---------------------------------------------------------------------------------------------
// In-app inbox of the current user
// ---------------------------------------------------------------------------------------------

function inboxFilter(userId, query = {}) {
  const filter = { user: userId, channel: 'in_app' };
  if (query.unread === true) filter.readAt = null;
  if (query.unread === false) filter.readAt = { $ne: null };
  if (query.category) filter.category = query.category;
  return filter;
}

async function listForUser(userId, query) {
  return paginate(Notification, inboxFilter(userId, query), query, { lean: true });
}

async function unreadCount(userId) {
  return Notification.countDocuments({ user: userId, channel: 'in_app', readAt: null });
}

async function markRead(userId, id, read = true) {
  const n = await Notification.findOne({ _id: id, user: userId, channel: 'in_app' });
  if (!n) throw new NotFoundError('Notification');
  n.readAt = read ? (n.readAt ?? new Date()) : null;
  await n.save();
  return n;
}

/** Bulk read/unread: specific ids, or every notification when ids is omitted. */
async function markManyRead(userId, { ids, read = true }) {
  const filter = { user: userId, channel: 'in_app', ...(ids ? { _id: { $in: ids } } : {}) };
  filter.readAt = read ? null : { $ne: null };
  const res = await Notification.updateMany(filter, { $set: { readAt: read ? new Date() : null } });
  return res.modifiedCount;
}

async function deleteMany(userId, ids) {
  const res = await Notification.deleteMany({ user: userId, channel: 'in_app', _id: { $in: ids } });
  return res.deletedCount;
}

// ---------------------------------------------------------------------------------------------
// Preferences
// ---------------------------------------------------------------------------------------------

async function getPreferences(userId) {
  const user = await User.findById(userId).select('notificationPreferences').lean();
  return CATEGORIES.map((category) => {
    const p = user?.notificationPreferences?.[category] || {};
    const mandatory = category === 'security';
    return { category, email: mandatory || p.email !== false, inApp: mandatory || p.inApp !== false, mandatory };
  });
}

async function updatePreferences(userId, preferences) {
  const $set = {};
  for (const { category, email, inApp } of preferences) {
    if (category === 'security') throw new BadRequestError('Security notifications cannot be disabled');
    if (email !== undefined) $set[`notificationPreferences.${category}.email`] = email;
    if (inApp !== undefined) $set[`notificationPreferences.${category}.inApp`] = inApp;
  }
  await User.updateOne({ _id: userId }, { $set });
  return getPreferences(userId);
}

// ---------------------------------------------------------------------------------------------
// Admin: sending, history, templates
// ---------------------------------------------------------------------------------------------

/** Sends a message to explicit users and/or every member holding one of the given roles. */
async function send(actor, organizationId, { userIds = [], roleIds = [], title, body, channels }) {
  const targets = new Set(userIds);
  const memberFilter = { status: 'active', $or: [{ user: { $in: userIds } }] };
  if (roleIds.length) memberFilter.$or.push({ roles: { $in: roleIds } });
  const members = await Membership.find(memberFilter).select('user').lean(); // tenant-scoped
  const allowed = new Set(members.map((m) => String(m.user)));
  const unknown = [...targets].filter((id) => !allowed.has(id));
  if (unknown.length) throw new NotFoundError(`User(s) ${unknown.join(', ')}`);
  const recipients = [...allowed];
  if (!recipients.length) throw new BadRequestError('No recipients matched');

  await audit.record({
    action: audit.ACTIONS.CREATE,
    entity: 'notification',
    metadata: { recipients: recipients.length, channels, title },
  });
  if (recipients.length === 1) {
    const created = await notify({
      userId: recipients[0],
      organizationId,
      template: 'generic',
      data: { title, body },
      channels,
    });
    return { recipients: 1, queued: false, notifications: created };
  }
  await notifyMany({ userIds: recipients, organizationId, template: 'generic', data: { title, body }, channels });
  return { recipients: recipients.length, queued: true };
}

async function history(organizationId, query) {
  const filter = { organizationId, ...dateRangeFilter(query) };
  for (const key of ['channel', 'status', 'template', 'category']) if (query[key]) filter[key] = query[key];
  if (query.userId) filter.user = query.userId;
  return paginate(Notification, filter, query, {
    lean: true,
    populate: { path: 'user', select: 'email firstName lastName' },
  });
}

async function listTemplates() {
  const overrides = await NotificationTemplate.find().lean(); // tenant-scoped
  const byKey = new Map(overrides.map((o) => [o.key, o]));
  return Object.entries(TEMPLATES).map(([key, t]) => {
    const o = byKey.get(key);
    return {
      key,
      category: t.category,
      sensitive: Boolean(t.sensitive),
      defaultChannels: t.channels,
      variables: t.variables,
      title: o?.title ?? t.title,
      text: o?.text ?? t.text,
      html: o?.html ?? t.html ?? null,
      overridden: Boolean(o),
      isActive: o ? o.isActive : true,
    };
  });
}

async function upsertTemplate(actor, key, data) {
  if (!TEMPLATES[key]) throw new NotFoundError('Template');
  const doc = await NotificationTemplate.findOneAndUpdate(
    { key },
    { $set: { ...data, updatedBy: actor.id }, $setOnInsert: { key } },
    { upsert: true, returnDocument: 'after', runValidators: true },
  );
  await audit.record({ action: audit.ACTIONS.UPDATE, entity: 'notification_template', entityId: key, metadata: data });
  return doc;
}

async function resetTemplate(key) {
  if (!TEMPLATES[key]) throw new NotFoundError('Template');
  await NotificationTemplate.deleteOne({ key });
  await audit.record({ action: audit.ACTIONS.DELETE, entity: 'notification_template', entityId: key });
}

module.exports = {
  notify,
  notifyMany,
  listForUser,
  unreadCount,
  markRead,
  markManyRead,
  deleteMany,
  getPreferences,
  updatePreferences,
  send,
  history,
  listTemplates,
  upsertTemplate,
  resetTemplate,
};
