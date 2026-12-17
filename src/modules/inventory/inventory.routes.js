'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const { z, idParams, listQuery, objectId, booleanString, dateRange } = require('../../validators/common');
const { MOVEMENT_TYPES } = require('./inventory.models');
const service = require('./inventory.service');

const r = createRouter({ basePath: '/inventory', tag: 'Inventory' });

const qty = z.number().int().positive().max(1_000_000);
const note = z.string().trim().max(500).optional();
const reference = z
  .object({ kind: z.string().trim().min(1).max(50), id: z.string().trim().min(1).max(100) })
  .optional()
  .describe('External reference, e.g. { kind: "purchase_order", id: "PO-1001" }');
const target = { productId: objectId, warehouseId: objectId };

r.get(
  '/',
  {
    summary: 'Stock levels per product and warehouse',
    description: 'search matches product name / SKU. lowStock=true returns items at or below their threshold.',
    permission: 'inventory:read',
    query: listQuery(['updatedAt', 'quantity', 'available', 'sku'], {
      productId: objectId.optional(),
      warehouseId: objectId.optional(),
      lowStock: booleanString.optional(),
    }),
  },
  async (req, res) => {
    paginated(res, await service.list(req.validated.query), 'Inventory fetched successfully');
  },
);

r.get(
  '/movements',
  {
    summary: 'Stock movement history (ledger)',
    permission: 'inventory:read',
    query: listQuery(['createdAt'], {
      productId: objectId.optional(),
      warehouseId: objectId.optional(),
      type: z.enum(MOVEMENT_TYPES).optional(),
      referenceKind: z.string().max(50).optional(),
      referenceId: z.string().max(100).optional(),
      ...dateRange,
    }),
  },
  async (req, res) => {
    paginated(res, await service.movements(req.validated.query), 'Stock movements fetched successfully');
  },
);

r.post(
  '/stock-in',
  {
    summary: 'Add stock to a warehouse (creates the stock record if needed)',
    permission: 'inventory:manage',
    body: z.object({ ...target, quantity: qty, note, reference }),
    status: 201,
  },
  async (req, res) => {
    success(res, {
      statusCode: 201,
      message: 'Stock added successfully',
      data: await service.stockIn(req.user, req.validated.body),
    });
  },
);

r.post(
  '/adjust',
  {
    summary: 'Adjust on-hand stock (signed correction)',
    description: 'Negative adjustments can never take available stock below zero.',
    permission: 'inventory:manage',
    body: z.object({
      ...target,
      change: z.number().int().min(-1_000_000).max(1_000_000),
      reason: z.enum(['count_correction', 'damaged', 'lost', 'returned', 'other']),
      note,
    }),
  },
  async (req, res) => {
    success(res, { message: 'Stock adjusted successfully', data: await service.adjust(req.user, req.validated.body) });
  },
);

r.post(
  '/transfer',
  {
    summary: 'Transfer stock between warehouses (atomic)',
    permission: 'inventory:manage',
    body: z.object({ productId: objectId, fromWarehouseId: objectId, toWarehouseId: objectId, quantity: qty, note }),
  },
  async (req, res) => {
    success(res, {
      message: 'Stock transferred successfully',
      data: await service.transfer(req.user, req.validated.body),
    });
  },
);

r.post(
  '/reserve',
  {
    summary: 'Reserve available stock',
    permission: 'inventory:manage',
    body: z.object({ ...target, quantity: qty, reference, note }),
  },
  async (req, res) => {
    success(res, { message: 'Stock reserved successfully', data: await service.reserve(req.user, req.validated.body) });
  },
);

r.post(
  '/release',
  {
    summary: 'Release reserved stock',
    permission: 'inventory:manage',
    body: z.object({ ...target, quantity: qty, reference, note }),
  },
  async (req, res) => {
    success(res, {
      message: 'Reservation released successfully',
      data: await service.release(req.user, req.validated.body),
    });
  },
);

r.get('/:id', { summary: 'Get a stock record', permission: 'inventory:read', params: idParams }, async (req, res) => {
  success(res, { message: 'Inventory fetched successfully', data: await service.get(req.validated.params.id) });
});

r.patch(
  '/:id',
  {
    summary: 'Update stock record settings (low-stock threshold)',
    permission: 'inventory:manage',
    params: idParams,
    body: z.object({ lowStockThreshold: z.number().int().min(0).max(1_000_000).nullable() }),
  },
  async (req, res) => {
    success(res, {
      message: 'Inventory updated successfully',
      data: await service.updateSettings(req.validated.params.id, req.validated.body),
    });
  },
);

module.exports = r;
