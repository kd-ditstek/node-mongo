'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const { z, idParams, listQuery, email, password, name, objectId, nonEmpty } = require('../../validators/common');
const service = require('./user.service');

/** Organization user management (members of the active organization). */
const r = createRouter({ basePath: '/users', tag: 'Users' });

const profile = z
  .object({
    phone: z.string().trim().max(30).optional(),
    jobTitle: z.string().trim().max(100).optional(),
    timezone: z.string().trim().max(64).optional(),
    locale: z.string().trim().max(16).optional(),
  })
  .optional();

r.get(
  '/',
  {
    summary: 'List / search organization users',
    description: 'Search matches first name, last name and email. Filter by role slug or id and by status.',
    permission: 'users:read',
    query: listQuery(['createdAt', 'firstName', 'lastName', 'email'], {
      role: z.string().trim().max(100).optional(),
      roleId: objectId.optional(),
      status: z.enum(['pending', 'active', 'inactive']).optional(),
      membershipStatus: z.enum(['active', 'inactive']).optional(),
    }),
  },
  async (req, res) => {
    paginated(res, await service.list(req.validated.query), 'Users fetched successfully');
  },
);

r.post(
  '/',
  {
    summary: 'Create a user or add an existing account to the organization',
    description: 'Without a password the user receives an email to set one.',
    permission: 'users:create',
    body: z.object({
      email,
      firstName: name,
      lastName: name,
      password: password.optional(),
      roleIds: z.array(objectId).min(1).max(20),
      profile,
    }),
    status: 201,
  },
  async (req, res) => {
    success(res, {
      statusCode: 201,
      message: 'User added successfully',
      data: await service.create(req.user, req.tenantId, req.validated.body),
    });
  },
);

r.get('/:id', { summary: 'Get a user', permission: 'users:read', params: idParams }, async (req, res) => {
  success(res, { message: 'User fetched successfully', data: await service.get(req.validated.params.id) });
});

r.patch(
  '/:id',
  {
    summary: 'Update user profile information',
    permission: 'users:update',
    params: idParams,
    body: nonEmpty(z.object({ firstName: name.optional(), lastName: name.optional(), profile })),
  },
  async (req, res) => {
    success(res, {
      message: 'User updated successfully',
      data: await service.update(req.user, req.validated.params.id, req.validated.body),
    });
  },
);

r.patch(
  '/:id/status',
  {
    summary: "Activate or deactivate the user's access to this organization",
    permission: 'users:update',
    params: idParams,
    body: z.object({ status: z.enum(['active', 'inactive']) }),
  },
  async (req, res) => {
    success(res, {
      message: 'User status updated',
      data: await service.setStatus(req.user, req.validated.params.id, req.validated.body.status),
    });
  },
);

r.put(
  '/:id/roles',
  {
    summary: 'Replace the roles of a user in this organization',
    permission: 'users:update',
    params: idParams,
    body: z.object({ roleIds: z.array(objectId).min(1).max(20) }),
  },
  async (req, res) => {
    success(res, {
      message: 'Roles assigned successfully',
      data: await service.assignRoles(req.user, req.validated.params.id, req.validated.body.roleIds),
    });
  },
);

r.delete(
  '/:id',
  { summary: 'Remove a user from the organization', permission: 'users:delete', params: idParams },
  async (req, res) => {
    await service.remove(req.user, req.validated.params.id);
    success(res, { message: 'User removed from the organization' });
  },
);

module.exports = r;
