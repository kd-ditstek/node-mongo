'use strict';

const { Role, Membership } = require('../../database/models');
const audit = require('../audit-logs/audit.service');
const { can } = require('../../middlewares/authorize');
const { PLATFORM_PERMISSIONS } = require('../permissions/permissions.catalog');
const { paginate, escapeRegex } = require('../../utils/pagination');
const { BadRequestError, ConflictError, ForbiddenError, NotFoundError } = require('../../utils/errors');

function assertGrantable(actor, permissions) {
  const platform = permissions.filter((p) => PLATFORM_PERMISSIONS.includes(p));
  if (platform.length) {
    throw new BadRequestError('Platform permissions cannot be assigned to organization roles', {
      errors: platform.map((p) => ({ field: 'permissions', message: p })),
    });
  }
  if (actor.isSuperAdmin) return;
  const missing = permissions.filter((p) => !can(actor, p));
  if (missing.length) {
    throw new ForbiddenError('You cannot grant permissions you do not hold', {
      code: 'PRIVILEGE_ESCALATION',
      errors: missing.map((p) => ({ field: 'permissions', message: p })),
    });
  }
}

/** System roles + the organization's custom roles (tenant plugin in shared mode). */
async function list(query) {
  const filter = {};
  if (query.isSystem !== undefined) filter.isSystem = query.isSystem;
  if (query.search) {
    const re = new RegExp(escapeRegex(query.search), 'i');
    filter.$or = [{ name: re }, { slug: re }];
  }
  return paginate(Role, filter, query, { sortable: ['name', 'slug', 'createdAt'], defaultSort: 'name' });
}

async function get(id) {
  const role = await Role.findById(id);
  if (!role) throw new NotFoundError('Role');
  return role;
}

async function getCustom(id) {
  const role = await get(id);
  if (role.isSystem || !role.organizationId) throw new ForbiddenError('System roles cannot be modified');
  return role;
}

async function create(actor, { name, slug, description, permissions }) {
  assertGrantable(actor, permissions);
  if (await Role.exists({ slug })) {
    throw new ConflictError('A role with this slug already exists', {
      errors: [{ field: 'slug', message: 'Already exists' }],
    });
  }
  const role = await Role.create({ name, slug, description, permissions: [...new Set(permissions)], isSystem: false });
  await audit.record({
    action: audit.ACTIONS.CREATE,
    entity: 'role',
    entityId: role._id,
    metadata: { slug, permissions: role.permissions },
  });
  return role;
}

async function update(actor, id, data) {
  const role = await getCustom(id);
  if (data.permissions) assertGrantable(actor, data.permissions);
  const before = { name: role.name, description: role.description, permissions: [...role.permissions] };
  if (data.name !== undefined) role.name = data.name;
  if (data.description !== undefined) role.description = data.description;
  if (data.permissions) role.permissions = [...new Set(data.permissions)];
  await role.save();
  await audit.record({
    action: data.permissions ? audit.ACTIONS.PERMISSIONS_UPDATE : audit.ACTIONS.UPDATE,
    entity: 'role',
    entityId: role._id,
    changes: audit.diff(before, data),
  });
  return role;
}

async function remove(id) {
  const role = await getCustom(id);
  const assigned = await Membership.countDocuments({ roles: role._id });
  if (assigned) {
    throw new ConflictError(`Role is assigned to ${assigned} user(s); reassign them first`, { code: 'ROLE_IN_USE' });
  }
  await Role.deleteOne({ _id: role._id });
  await audit.record({
    action: audit.ACTIONS.DELETE,
    entity: 'role',
    entityId: role._id,
    metadata: { slug: role.slug },
  });
}

module.exports = { list, get, create, update, remove };
