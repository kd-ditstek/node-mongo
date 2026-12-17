'use strict';

const crypto = require('node:crypto');
const mongoose = require('../../database/mongoose');
const env = require('../../config/env');
const { User, Membership, Role, Organization } = require('../../database/models');
const { withTransaction } = require('../../database/transaction');
const password = require('../../services/password');
const tokens = require('../auth/token.service');
const audit = require('../audit-logs/audit.service');
const events = require('../../events/event-bus');
const notifications = require('../notifications/notification.service');
const { can } = require('../../middlewares/authorize');
const { toPage, escapeRegex, paginate } = require('../../utils/pagination');
const { BadRequestError, ConflictError, ForbiddenError, NotFoundError } = require('../../utils/errors');

const { ObjectId } = mongoose.Types;
const USER_FIELDS = 'firstName lastName email status emailVerifiedAt lastLoginAt profile createdAt isSuperAdmin';

/** Roles visible to the organization (own + system), validated by id. */
async function resolveRoles(roleIds) {
  const unique = [...new Set(roleIds.map(String))];
  const roles = await Role.find({ _id: { $in: unique } }).lean(); // shared tenant scope: own + system
  if (roles.length !== unique.length) {
    const found = new Set(roles.map((r) => String(r._id)));
    throw new BadRequestError('Unknown role', {
      errors: unique.filter((id) => !found.has(id)).map((id) => ({ field: 'roleIds', message: `Unknown role ${id}` })),
    });
  }
  return roles;
}

/** Nobody can grant permissions they do not hold themselves (privilege escalation guard). */
function assertCanGrant(actor, roles) {
  if (actor.isSuperAdmin) return;
  const missing = [...new Set(roles.flatMap((r) => r.permissions))].filter((p) => !can(actor, p));
  if (missing.length) {
    throw new ForbiddenError('You cannot grant permissions you do not hold', {
      code: 'PRIVILEGE_ESCALATION',
      errors: missing.map((p) => ({ field: 'roleIds', message: p })),
    });
  }
}

function present(membership, user, roles) {
  return {
    id: String(user._id),
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    status: user.status,
    membershipStatus: membership.status,
    emailVerifiedAt: user.emailVerifiedAt ?? null,
    lastLoginAt: user.lastLoginAt ?? null,
    profile: user.profile ?? {},
    roles: roles.map((r) => ({ id: String(r._id), slug: r.slug, name: r.name })),
    joinedAt: membership.joinedAt,
  };
}

/**
 * Lists organization members with search (name/email), role and status filters, sorting and
 * pagination in ONE aggregation round-trip: memberships (tenant-scoped by the plugin) joined to
 * users and roles with $lookup, paginated with $facet.
 */
async function list(query) {
  const { page, limit, skip } = toPage(query, ['createdAt'], 'createdAt');
  const sortField =
    { firstName: 'user.firstName', lastName: 'user.lastName', email: 'user.email' }[query.sortBy] || 'joinedAt';
  const dir = query.sortOrder === 'asc' ? 1 : -1;

  const membershipMatch = {};
  if (query.membershipStatus) membershipMatch.status = query.membershipStatus;
  if (query.roleId) membershipMatch.roles = new ObjectId(query.roleId);
  if (query.role) {
    const role = await Role.findOne({ slug: query.role }).lean();
    if (!role) return { rows: [], total: 0, page, limit };
    membershipMatch.roles = role._id;
  }

  const userMatch = { 'user.deletedAt': null };
  if (query.status) userMatch['user.status'] = query.status;
  if (query.search) {
    const re = new RegExp(escapeRegex(query.search), 'i');
    userMatch.$or = [{ 'user.firstName': re }, { 'user.lastName': re }, { 'user.email': re }];
  }

  const [result] = await Membership.aggregate([
    { $match: membershipMatch },
    { $lookup: { from: 'users', localField: 'user', foreignField: '_id', as: 'user' } },
    { $unwind: '$user' },
    { $match: userMatch },
    {
      $facet: {
        rows: [
          { $sort: { [sortField]: dir, _id: dir } },
          { $skip: skip },
          { $limit: limit },
          { $lookup: { from: 'roles', localField: 'roles', foreignField: '_id', as: 'roleDocs' } },
        ],
        total: [{ $count: 'count' }],
      },
    },
  ]);
  return {
    rows: result.rows.map((m) => present(m, m.user, m.roleDocs)),
    total: result.total[0]?.count ?? 0,
    page,
    limit,
  };
}

async function findMember(userId) {
  const membership = await Membership.findOne({ user: userId }).populate('roles', 'slug name permissions');
  if (!membership) throw new NotFoundError('User');
  const user = await User.findById(userId).select(USER_FIELDS);
  if (!user) throw new NotFoundError('User');
  return { membership, user };
}

async function get(userId) {
  const { membership, user } = await findMember(userId);
  return present(membership, user, membership.roles);
}

/**
 * Adds a user to the current organization. Existing accounts (same email) get a membership;
 * new accounts are created. Without a password, the new user receives a "set your password"
 * email (password reset flow) and stays pending until they use it.
 */
async function create(actor, organizationId, { email, firstName, lastName, password: plain, roleIds, profile }) {
  const roles = await resolveRoles(roleIds);
  assertCanGrant(actor, roles);
  const existing = await User.findOne({ email }).lean();
  if (existing && (await Membership.exists({ user: existing._id }))) {
    throw new ConflictError('User is already a member of this organization', {
      errors: [{ field: 'email', message: 'Already a member' }],
    });
  }
  const passwordHash = existing ? null : await password.hash(plain || crypto.randomBytes(32).toString('base64url'));
  const org = await Organization.findById(organizationId).select('name').lean();

  const { user, created } = await withTransaction(async (tx) => {
    let target = existing;
    if (!target) {
      [target] = await User.create([
        {
          email,
          firstName,
          lastName,
          profile,
          passwordHash,
          status: plain ? 'active' : 'pending',
          emailVerifiedAt: plain ? new Date() : null,
          passwordChangedAt: new Date(),
          defaultOrganization: organizationId,
        },
      ]);
    }
    await Membership.create([{ user: target._id, roles: roles.map((r) => r._id), invitedBy: actor.id }]);
    await audit.record({
      action: audit.ACTIONS.MEMBER_ADD,
      entity: 'user',
      entityId: target._id,
      metadata: { email, roles: roles.map((r) => r.slug), newAccount: !existing },
      strict: true,
    });
    if (!existing && !plain) {
      const raw = await tokens.createUserToken(
        target._id,
        'password_reset',
        env.EMAIL_VERIFICATION_TTL_HOURS * 3600 * 1000,
      );
      await notifications.notify({
        userId: target._id,
        organizationId,
        template: 'password_reset',
        data: {
          firstName,
          resetUrl: `${env.FRONTEND_URL}/reset-password?token=${encodeURIComponent(raw)}`,
          token: raw,
          expiresInMinutes: env.EMAIL_VERIFICATION_TTL_HOURS * 60,
        },
        tx,
      });
    }
    events.publish(
      events.EVENTS.USER_CREATED,
      { id: String(target._id), email, roles: roles.map((r) => r.slug) },
      {
        organizationId,
        tx,
      },
    );
    return { user: target, created: !existing };
  });

  await notifications.notify({
    userId: user._id,
    organizationId,
    template: 'welcome_member',
    data: { firstName: user.firstName, organizationName: org?.name },
    channels: ['in_app'],
  });
  return { ...(await get(user._id)), newAccount: created };
}

/** Updates profile fields of a member. Email and credentials are owned by the user themselves. */
async function update(actor, userId, data) {
  const { user } = await findMember(userId);
  if (user.isSuperAdmin && !actor.isSuperAdmin) throw new ForbiddenError('Cannot modify a platform administrator');
  const before = user.toObject();
  const { profile, ...rest } = data;
  Object.assign(user, rest);
  if (profile) user.profile = { ...(before.profile || {}), ...profile };
  await user.save();
  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'user',
    entityId: userId,
    changes: audit.diff(before, data),
  });
  return get(userId);
}

/** Activates / deactivates the membership (access to this organization). */
async function setStatus(actor, userId, status) {
  if (userId === actor.id) throw new BadRequestError('You cannot change your own status');
  const { membership } = await findMember(userId);
  const from = membership.status;
  membership.status = status;
  await membership.save();
  await audit.record({
    action: audit.ACTIONS.STATUS_CHANGE,
    entity: 'user',
    entityId: userId,
    changes: { membershipStatus: { from, to: status } },
  });
  return get(userId);
}

async function assignRoles(actor, userId, roleIds) {
  if (userId === actor.id && !actor.isSuperAdmin) throw new ForbiddenError('You cannot change your own roles');
  const roles = await resolveRoles(roleIds);
  assertCanGrant(actor, roles);
  const { membership } = await findMember(userId);
  const before = membership.roles.map((r) => r.slug);
  membership.roles = roles.map((r) => r._id);
  await membership.save();
  await audit.record({
    action: audit.ACTIONS.ROLE_ASSIGN,
    entity: 'user',
    entityId: userId,
    changes: { roles: { from: before, to: roles.map((r) => r.slug) } },
  });
  return get(userId);
}

/** Removes the user from the organization (the account itself stays: it may belong to others). */
async function remove(actor, userId) {
  if (userId === actor.id) throw new BadRequestError('You cannot remove yourself');
  const { membership, user } = await findMember(userId);
  await withTransaction(async () => {
    await Membership.deleteOne({ _id: membership._id });
    if (String(user.defaultOrganization) === String(membership.organizationId)) {
      await User.updateOne({ _id: user._id }, { $set: { defaultOrganization: null } });
    }
    await audit.record({
      action: audit.ACTIONS.MEMBER_REMOVE,
      entity: 'user',
      entityId: userId,
      metadata: { email: user.email },
      strict: true,
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Platform (super admin) operations on global accounts
// ---------------------------------------------------------------------------------------------

async function platformList(query) {
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.isSuperAdmin !== undefined) filter.isSuperAdmin = query.isSuperAdmin;
  if (query.search) {
    const re = new RegExp(escapeRegex(query.search), 'i');
    filter.$or = [{ firstName: re }, { lastName: re }, { email: re }];
  }
  return paginate(User, filter, query, { sortable: ['createdAt', 'email', 'lastName', 'lastLoginAt'] });
}

async function platformSetStatus(actor, userId, status) {
  if (userId === actor.id) throw new BadRequestError('You cannot change your own status');
  const user = await User.findById(userId);
  if (!user) throw new NotFoundError('User');
  const from = user.status;
  user.status = status;
  await user.save();
  if (status !== 'active') await tokens.revokeAllForUser(user._id, 'account_deactivated');
  await audit.record({
    action: audit.ACTIONS.STATUS_CHANGE,
    entity: 'user',
    entityId: userId,
    organizationId: null,
    changes: { status: { from, to: status } },
  });
  return user;
}

async function setSuperAdmin(actor, userId, isSuperAdmin) {
  if (userId === actor.id) throw new BadRequestError('You cannot change your own super admin flag');
  const user = await User.findById(userId);
  if (!user) throw new NotFoundError('User');
  user.isSuperAdmin = isSuperAdmin;
  await user.save();
  await audit.record({
    action: audit.ACTIONS.SUPER_ADMIN_CHANGE,
    entity: 'user',
    entityId: userId,
    organizationId: null,
    changes: { isSuperAdmin: { from: !isSuperAdmin, to: isSuperAdmin } },
  });
  return user;
}

async function platformDelete(actor, userId) {
  if (userId === actor.id) throw new BadRequestError('You cannot delete yourself');
  const user = await User.findById(userId);
  if (!user) throw new NotFoundError('User');
  await user.softDelete(actor.id);
  await tokens.revokeAllForUser(user._id, 'account_deleted');
  await audit.record({
    action: audit.ACTIONS.DELETE,
    entity: 'user',
    entityId: userId,
    organizationId: null,
    metadata: { email: user.email },
  });
}

module.exports = {
  list,
  get,
  create,
  update,
  setStatus,
  assignRoles,
  remove,
  platformList,
  platformSetStatus,
  setSuperAdmin,
  platformDelete,
};
