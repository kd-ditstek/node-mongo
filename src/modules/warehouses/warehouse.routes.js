'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const { z, idParams, listQuery, objectId, address, metadata, email, nonEmpty } = require('../../validators/common');
const service = require('./warehouse.service');

const r = createRouter({ basePath: '/warehouses', tag: 'Warehouses' });

const lng = z.coerce.number().min(-180).max(180);
const lat = z.coerce.number().min(-90).max(90);
const location = z.object({ lng, lat }).describe('Longitude / latitude (stored as a GeoJSON Point)');

const fields = {
  code: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(1).max(150),
  status: z.enum(['active', 'inactive']).optional(),
  address: address.optional(),
  location: location.optional(),
  capacityUnits: z.number().int().min(0).optional(),
  managerId: objectId.nullable().optional(),
  contact: z.object({ phone: z.string().trim().max(30).optional(), email: email.optional() }).optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  metadata: metadata.optional(),
};
const body = z
  .object(fields)
  .transform(({ managerId, ...rest }) => ({ ...rest, ...(managerId !== undefined ? { manager: managerId } : {}) }));

r.get(
  '/',
  {
    summary: 'List warehouses (optionally within a radius of a point)',
    permission: 'warehouses:read',
    query: listQuery(['createdAt', 'name', 'code', 'priority'], {
      status: z.enum(['active', 'inactive']).optional(),
      lng: lng.optional(),
      lat: lat.optional(),
      radiusKm: z.coerce.number().positive().max(20_000).optional(),
    }),
  },
  async (req, res) => {
    paginated(res, await service.list(req.validated.query), 'Warehouses fetched successfully');
  },
);

r.get(
  '/nearby',
  {
    summary: 'Nearest warehouses to a point, with distance (km)',
    description: 'Pass productId to include live stock of that product in each warehouse.',
    permission: 'warehouses:read',
    query: z.object({
      lng,
      lat,
      radiusKm: z.coerce.number().positive().max(20_000).optional(),
      limit: z.coerce.number().int().min(1).max(50).default(10),
      status: z.enum(['active', 'inactive']).optional(),
      productId: objectId.optional(),
    }),
  },
  async (req, res) => {
    const { productId, ...q } = req.validated.query;
    success(res, {
      message: 'Nearby warehouses fetched successfully',
      data: await service.nearby({ ...q, withStockFor: productId }),
    });
  },
);

r.post('/', { summary: 'Create a warehouse', permission: 'warehouses:manage', body, status: 201 }, async (req, res) => {
  success(res, {
    statusCode: 201,
    message: 'Warehouse created successfully',
    data: await service.create(req.user, req.validated.body),
  });
});

r.get('/:id', { summary: 'Get a warehouse', permission: 'warehouses:read', params: idParams }, async (req, res) => {
  success(res, { message: 'Warehouse fetched successfully', data: await service.get(req.validated.params.id) });
});

r.patch(
  '/:id',
  {
    summary: 'Update a warehouse (including status and location)',
    permission: 'warehouses:manage',
    params: idParams,
    body: nonEmpty(z.object({ ...fields, location: location.nullable().optional() }).partial()).transform(
      ({ managerId, ...rest }) => ({
        ...rest,
        ...(managerId !== undefined ? { manager: managerId } : {}),
      }),
    ),
  },
  async (req, res) => {
    success(res, {
      message: 'Warehouse updated successfully',
      data: await service.update(req.user, req.validated.params.id, req.validated.body),
    });
  },
);

r.delete(
  '/:id',
  { summary: 'Delete (soft) an empty warehouse', permission: 'warehouses:manage', params: idParams },
  async (req, res) => {
    await service.remove(req.user, req.validated.params.id);
    success(res, { message: 'Warehouse deleted successfully' });
  },
);

module.exports = r;
