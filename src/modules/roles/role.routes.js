'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const { z, idParams, listQuery, booleanString, nonEmpty } = require('../../validators/common');
const { PERMISSIONS } = require('../permissions/permissions.catalog');
const service = require('./role.service');

const r = createRouter({ basePath: '/roles', tag: 'Roles' });

const permissionList = z.array(z.enum(Object.keys(PERMISSIONS))).max(Object.keys(PERMISSIONS).length);

r.get(
  '/',
  {
    summary: 'List system and custom roles',
    permission: 'roles:read',
    query: listQuery(['name', 'slug', 'createdAt'], { isSystem: booleanString.optional() }),
  },
  async (req, res) => {
    paginated(res, await service.list(req.validated.query), 'Roles fetched successfully');
  },
);

r.post(
  '/',
  {
    summary: 'Create a custom role',
    permission: 'roles:manage',
    body: z.object({
      name: z.string().trim().min(2).max(100),
      slug: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9_-]{2,100}$/),
      description: z.string().trim().max(255).optional(),
      permissions: permissionList.min(1),
    }),
    status: 201,
  },
  async (req, res) => {
    success(res, {
      statusCode: 201,
      message: 'Role created successfully',
      data: await service.create(req.user, req.validated.body),
    });
  },
);

r.get('/:id', { summary: 'Get a role', permission: 'roles:read', params: idParams }, async (req, res) => {
  success(res, { message: 'Role fetched successfully', data: await service.get(req.validated.params.id) });
});

r.patch(
  '/:id',
  {
    summary: 'Update a custom role (name, description, permissions)',
    permission: 'roles:manage',
    params: idParams,
    body: nonEmpty(
      z.object({
        name: z.string().trim().min(2).max(100).optional(),
        description: z.string().trim().max(255).optional(),
        permissions: permissionList.optional(),
      }),
    ),
  },
  async (req, res) => {
    success(res, {
      message: 'Role updated successfully',
      data: await service.update(req.user, req.validated.params.id, req.validated.body),
    });
  },
);

r.delete(
  '/:id',
  { summary: 'Delete a custom role', permission: 'roles:manage', params: idParams },
  async (req, res) => {
    await service.remove(req.validated.params.id);
    success(res, { message: 'Role deleted successfully' });
  },
);

module.exports = r;
