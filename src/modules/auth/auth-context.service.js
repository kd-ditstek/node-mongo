'use strict';

const { User, Organization, Membership, Role } = require('../../database/models');
const { ALL } = require('../permissions/permissions.catalog');
const { ForbiddenError, NotFoundError } = require('../../utils/errors');

/**
 * Builds the authenticated principal for a request: who the user is, which organization the
 * request operates on, and the permissions the user holds *in that organization*.
 * Permissions are resolved from the database on every request, so role/membership changes and
 * deactivations take effect immediately (no stale permissions inside long-lived tokens).
 */

/** Active membership of a user in an organization, with its roles. Auth lookups bypass tenancy explicitly. */
async function findMembership(userId, organizationId) {
  return Membership.findOne({ user: userId, organizationId, status: 'active' })
    .setOptions({ skipTenant: true })
    .populate({ path: 'roles', select: 'slug permissions', options: { skipTenant: true } })
    .lean();
}

/** The organization a user should land in after login: requested > default > first active membership. */
async function pickOrganization(user, requestedOrganizationId) {
  if (requestedOrganizationId) {
    const membership = await findMembership(user._id, requestedOrganizationId);
    if (!membership && !user.isSuperAdmin) throw new ForbiddenError('You are not a member of this organization');
    return requestedOrganizationId;
  }
  const memberships = await Membership.find({ user: user._id, status: 'active' })
    .setOptions({ skipTenant: true })
    .select('organizationId')
    .lean();
  const ids = memberships.map((m) => String(m.organizationId));
  if (!ids.length) return null;
  const activeOrgs = await Organization.find({ _id: { $in: ids }, status: 'active' })
    .select('_id')
    .lean();
  const active = activeOrgs.map((o) => String(o._id));
  if (user.defaultOrganization && active.includes(String(user.defaultOrganization))) {
    return String(user.defaultOrganization);
  }
  return active[0] ?? null;
}

/**
 * @param {string} userId
 * @param {string|null} organizationId requested organization (header or token claim)
 * @returns {Promise<object|null>} principal, or null if the user no longer exists
 */
async function buildPrincipal(userId, organizationId) {
  const user = await User.findById(userId).lean();
  if (!user) return null;

  const principal = {
    id: String(user._id),
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    status: user.status,
    isSuperAdmin: user.isSuperAdmin === true,
    passwordChangedAt: user.passwordChangedAt ? user.passwordChangedAt.getTime() : null,
    organizationId: null,
    membershipId: null,
    roles: [],
    permissions: [],
  };

  if (principal.isSuperAdmin) principal.permissions = [...ALL];
  if (!organizationId) return principal;

  const org = await Organization.findById(organizationId).select('status').lean();
  if (!org) throw new NotFoundError('Organization');
  if (org.status !== 'active' && !principal.isSuperAdmin) {
    throw new ForbiddenError('Organization is not active', { code: 'ORGANIZATION_DISABLED' });
  }

  const membership = await findMembership(user._id, organizationId);
  if (!membership && !principal.isSuperAdmin) {
    throw new ForbiddenError('You are not a member of this organization', { code: 'NOT_A_MEMBER' });
  }

  principal.organizationId = String(organizationId);
  if (membership) {
    principal.membershipId = String(membership._id);
    principal.roles = membership.roles.map((r) => r.slug);
    if (!principal.isSuperAdmin) {
      principal.permissions = [...new Set(membership.roles.flatMap((r) => r.permissions))];
    }
  }
  return principal;
}

/** Ids of active users in an organization holding a permission (e.g. who gets low-stock alerts). */
async function usersWithPermission(organizationId, permission) {
  const roles = await Role.find({ permissions: permission, organizationId: { $in: [organizationId, null] } })
    .setOptions({ skipTenant: true })
    .select('_id')
    .lean();
  if (!roles.length) return [];
  const memberships = await Membership.find({
    organizationId,
    status: 'active',
    roles: { $in: roles.map((r) => r._id) },
  })
    .setOptions({ skipTenant: true })
    .select('user')
    .lean();
  const users = await User.find({ _id: { $in: memberships.map((m) => m.user) }, status: 'active' })
    .select('_id')
    .lean();
  return users.map((u) => String(u._id));
}

module.exports = { buildPrincipal, pickOrganization, findMembership, usersWithPermission };
