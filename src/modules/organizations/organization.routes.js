'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const {
  z,
  idParams,
  listQuery,
  name,
  slug,
  email,
  password,
  address,
  metadata,
  nonEmpty,
} = require('../../validators/common');
const { BadRequestError } = require('../../utils/errors');
const service = require('./organization.service');

const r = createRouter({ basePath: '/organizations', tag: 'Organizations' });

const settings = z
  .object({
    currency: z
      .string()
      .length(3)
      .transform((v) => v.toUpperCase()),
    timezone: z.string().max(64),
    locale: z.string().max(16),
    lowStockThreshold: z.number().int().min(0).max(1_000_000),
    orderPrefix: z.string().regex(/^[A-Z0-9]{1,10}$/),
    allowCustomerRegistration: z.boolean(),
    features: z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,50}$/), z.boolean()),
  })
  .partial();

const editable = {
  name: z.string().trim().min(2).max(150),
  email: email.optional(),
  phone: z.string().trim().max(30).optional(),
  address: address.optional(),
  settings: settings.optional(),
  metadata: metadata.optional(),
};

const requireTenant = (req) => {
  if (!req.tenantId) {
    throw new BadRequestError('No active organization (send X-Organization-Id)', {
      code: 'ORGANIZATION_CONTEXT_REQUIRED',
    });
  }
  return req.tenantId;
};

r.get(
  '/',
  {
    summary: 'List organizations (all for super admins, own memberships otherwise)',
    query: listQuery(['createdAt', 'name', 'slug', 'status'], {
      status: z.enum(['active', 'suspended', 'inactive']).optional(),
    }),
  },
  async (req, res) => {
    paginated(res, await service.list(req.user, req.validated.query), 'Organizations fetched successfully');
  },
);

r.post(
  '/',
  {
    summary: 'Create an organization with its first administrator',
    description: 'If the admin email belongs to an existing user, that user is added as Organization Admin.',
    permission: 'organizations:manage',
    body: z.object({
      ...editable,
      slug,
      admin: z.object({ email, firstName: name, lastName: name, password: password.optional() }).optional(),
    }),
    status: 201,
  },
  async (req, res) => {
    success(res, {
      statusCode: 201,
      message: 'Organization created successfully',
      data: await service.create(req.user, req.validated.body),
    });
  },
);

r.get(
  '/current',
  { summary: 'The organization of the current request', permission: 'organizations:read' },
  async (req, res) => {
    success(res, {
      message: 'Organization fetched successfully',
      data: await service.get(req.user, requireTenant(req)),
    });
  },
);

r.patch(
  '/current',
  {
    summary: 'Update the current organization and its settings',
    permission: 'organizations:update',
    body: nonEmpty(z.object(editable).partial()),
  },
  async (req, res) => {
    success(res, {
      message: 'Organization updated successfully',
      data: await service.update(req.user, requireTenant(req), req.validated.body),
    });
  },
);

r.get(
  '/current/stats',
  { summary: 'Member statistics of the current organization', permission: 'organizations:read' },
  async (req, res) => {
    success(res, { message: 'Organization stats fetched successfully', data: await service.stats(requireTenant(req)) });
  },
);

r.get('/:id', { summary: 'Get an organization', params: idParams }, async (req, res) => {
  success(res, {
    message: 'Organization fetched successfully',
    data: await service.get(req.user, req.validated.params.id),
  });
});

r.patch(
  '/:id',
  {
    summary: 'Update any organization (platform)',
    permission: 'organizations:manage',
    params: idParams,
    body: nonEmpty(z.object(editable).partial()),
  },
  async (req, res) => {
    success(res, {
      message: 'Organization updated successfully',
      data: await service.update(req.user, req.validated.params.id, req.validated.body),
    });
  },
);

r.patch(
  '/:id/status',
  {
    summary: 'Activate, suspend or deactivate an organization (platform)',
    permission: 'organizations:manage',
    params: idParams,
    body: z.object({ status: z.enum(['active', 'suspended', 'inactive']) }),
  },
  async (req, res) => {
    success(res, {
      message: 'Organization status updated',
      data: await service.setStatus(req.user, req.validated.params.id, req.validated.body.status),
    });
  },
);

module.exports = r;
