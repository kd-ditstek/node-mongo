'use strict';

const { createRouter } = require('../../utils/router');
const { success } = require('../../utils/response');
const { PERMISSIONS, PLATFORM_PERMISSIONS, ROLES } = require('./permissions.catalog');

const r = createRouter({ basePath: '/permissions', tag: 'Roles' });

r.get('/', { summary: 'Permission catalogue', permission: 'roles:read' }, async (req, res) => {
  success(res, {
    message: 'Permissions fetched successfully',
    data: Object.entries(PERMISSIONS).map(([key, description]) => ({
      key,
      resource: key.split(':')[0],
      action: key.split(':')[1],
      description,
      platformOnly: PLATFORM_PERMISSIONS.includes(key),
    })),
  });
});

r.get('/me', { summary: 'Permissions of the current user in the active organization' }, async (req, res) => {
  success(res, {
    message: 'Permissions fetched successfully',
    data: {
      organizationId: req.tenantId,
      isSuperAdmin: req.user.isSuperAdmin,
      roles: req.user.roles,
      permissions: req.user.permissions,
    },
  });
});

r.get(
  '/system-roles',
  { summary: 'Default system roles and their permissions', permission: 'roles:read' },
  async (req, res) => {
    success(res, {
      message: 'System roles fetched successfully',
      data: Object.entries(ROLES).map(([slug, role]) => ({ slug, ...role })),
    });
  },
);

module.exports = r;
