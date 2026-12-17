'use strict';

const crypto = require('node:crypto');
const { Organization, Membership, Role, User } = require('../../database/models');
const { withTransaction } = require('../../database/transaction');
const { runWithTenant } = require('../../utils/tenant-context');
const password = require('../../services/password');
const audit = require('../audit-logs/audit.service');
const events = require('../../events/event-bus');
const notifications = require('../notifications/notification.service');
const { ORG_ADMIN_ROLE } = require('../permissions/permissions.catalog');
const { paginate, escapeRegex } = require('../../utils/pagination');
const { ConflictError, ForbiddenError, NotFoundError } = require('../../utils/errors');

const SORTABLE = ['createdAt', 'name', 'slug', 'status'];

/** Super admins see every organization; everyone else only organizations they belong to. */
async function list(principal, query) {
  const filter = {};
  if (!principal.isSuperAdmin) {
    const memberships = await Membership.find({ user: principal.id, status: 'active' })
      .setOptions({ skipTenant: true })
      .select('organizationId')
      .lean();
    filter._id = { $in: memberships.map((m) => m.organizationId) };
  }
  if (query.status) filter.status = query.status;
  if (query.search) {
    const re = new RegExp(escapeRegex(query.search), 'i');
    filter.$or = [{ name: re }, { slug: re }];
  }
  return paginate(Organization, filter, query, { sortable: SORTABLE });
}

async function get(principal, id) {
  const org = await Organization.findById(id);
  if (!org) throw new NotFoundError('Organization');
  if (!principal.isSuperAdmin && String(org._id) !== principal.organizationId) {
    const member = await Membership.exists({ user: principal.id, organizationId: id, status: 'active' }).setOptions({
      skipTenant: true,
    });
    if (!member) throw new NotFoundError('Organization');
  }
  return org;
}

/**
 * Creates an organization and (optionally) its first administrator, atomically.
 * The admin is an existing user (matched by email) or a new account.
 */
async function create(actor, { admin, ...data }) {
  if (await Organization.exists({ slug: data.slug })) {
    throw new ConflictError('Organization slug is already taken', {
      errors: [{ field: 'slug', message: 'Slug is already taken' }],
    });
  }
  const adminRole = await Role.findOne({ slug: ORG_ADMIN_ROLE, organizationId: null })
    .setOptions({ skipTenant: true })
    .lean();
  const existingAdmin = admin ? await User.findOne({ email: admin.email }).lean() : null;
  const generatedPassword =
    admin && !existingAdmin && !admin.password ? `${crypto.randomBytes(9).toString('base64url')}!aA1` : null;
  const passwordHash = admin && !existingAdmin ? await password.hash(admin.password || generatedPassword) : null;

  const result = await withTransaction(async (tx) => {
    const [org] = await Organization.create([{ ...data, createdBy: actor.id }]);
    let adminUser = existingAdmin;
    if (admin) {
      if (!adminUser) {
        [adminUser] = await User.create([
          {
            firstName: admin.firstName,
            lastName: admin.lastName,
            email: admin.email,
            passwordHash,
            status: 'active',
            emailVerifiedAt: new Date(),
            passwordChangedAt: new Date(),
            defaultOrganization: org._id,
          },
        ]);
      }
      await runWithTenant(org._id, () =>
        Membership.create([{ user: adminUser._id, roles: [adminRole._id], invitedBy: actor.id }]),
      );
    }
    await audit.record({
      action: audit.ACTIONS.CREATE,
      entity: 'organization',
      entityId: org._id,
      organizationId: org._id,
      metadata: { name: org.name, slug: org.slug, admin: admin?.email },
      strict: true,
    });
    events.publish(
      events.EVENTS.ORGANIZATION_CREATED,
      { id: String(org._id), name: org.name, slug: org.slug },
      {
        organizationId: org._id,
        tx,
      },
    );
    return { org, adminUser };
  });

  if (result.adminUser) {
    await notifications.notify({
      userId: result.adminUser._id,
      organizationId: result.org._id,
      template: 'welcome_member',
      data: { firstName: result.adminUser.firstName, organizationName: result.org.name },
    });
  }
  return {
    ...result.org.toJSON(),
    admin: result.adminUser ? { id: String(result.adminUser._id), email: result.adminUser.email } : null,
    // Shown once when the platform generated the admin's password (share it securely, then reset).
    ...(generatedPassword ? { temporaryPassword: generatedPassword } : {}),
  };
}

/** Partial update; nested settings are merged field by field instead of replaced. */
async function update(principal, id, data) {
  const org = await get(principal, id);
  if (!principal.isSuperAdmin && String(org._id) !== principal.organizationId) {
    throw new ForbiddenError('You can only update the organization you are working in');
  }
  const before = org.toObject();
  const { settings, ...rest } = data;
  Object.assign(org, rest);
  if (settings) {
    for (const [key, value] of Object.entries(settings)) org.set(`settings.${key}`, value);
  }
  await org.save();
  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'organization',
    entityId: org._id,
    organizationId: org._id,
    changes: audit.diff(before, { ...rest, ...(settings ? { settings: org.settings.toObject() } : {}) }),
  });
  await events.publish(
    events.EVENTS.ORGANIZATION_UPDATED,
    { id: String(org._id), changes: Object.keys(data) },
    {
      organizationId: org._id,
    },
  );
  return org;
}

/** Suspending an organization blocks every member immediately (checked on each request). */
async function setStatus(actor, id, status) {
  const org = await Organization.findById(id);
  if (!org) throw new NotFoundError('Organization');
  const from = org.status;
  org.status = status;
  await org.save();
  await audit.record({
    action: audit.ACTIONS.STATUS_CHANGE,
    entity: 'organization',
    entityId: org._id,
    organizationId: org._id,
    changes: { status: { from, to: status } },
  });
  return org;
}

/** Member counts by status and role for the organization dashboard (aggregation with $lookup). */
async function stats(organizationId) {
  const [byStatus, byRole] = await Promise.all([
    Membership.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Membership.aggregate([
      { $match: { status: 'active' } },
      { $unwind: '$roles' },
      { $lookup: { from: 'roles', localField: 'roles', foreignField: '_id', as: 'role' } },
      { $unwind: '$role' },
      { $group: { _id: '$role.slug', name: { $first: '$role.name' }, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
  ]);
  return {
    organizationId,
    members: Object.fromEntries(byStatus.map((s) => [s._id, s.count])),
    roles: byRole.map((r) => ({ slug: r._id, name: r.name, count: r.count })),
  };
}

module.exports = { list, get, create, update, setStatus, stats };
