'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const { z, idParams, listQuery, objectId, address, dateRange } = require('../../validators/common');
const { ORDER_STATUSES } = require('./order.model');
const service = require('./order.service');

const r = createRouter({ basePath: '/orders', tag: 'Orders' });

r.get(
  '/',
  {
    summary: 'List orders (own orders for customers, all for staff)',
    permission: ['orders:read', 'orders:read_own'],
    query: listQuery(['createdAt', 'total', 'status', 'orderNumber'], {
      status: z.enum(ORDER_STATUSES).optional(),
      customerId: objectId.optional(),
      productId: objectId.optional(),
      minTotal: z.coerce.number().min(0).optional(),
      maxTotal: z.coerce.number().min(0).optional(),
      ...dateRange,
    }),
  },
  async (req, res) => {
    paginated(res, await service.list(req.user, req.validated.query), 'Orders fetched successfully');
  },
);

r.post(
  '/',
  {
    summary: 'Place an order',
    description:
      'Requires an Idempotency-Key header: retrying with the same key returns the original order instead of creating a duplicate. ' +
      'Stock is reserved atomically; without warehouseId the highest-priority warehouse with enough stock is used.',
    permission: 'orders:create',
    idempotency: 'orders.create',
    body: z.object({
      items: z
        .array(
          z.object({
            productId: objectId,
            quantity: z.number().int().min(1).max(10_000),
            warehouseId: objectId.optional(),
          }),
        )
        .min(1)
        .max(100),
      shippingAddress: address.optional(),
      notes: z.string().trim().max(1000).optional(),
      customerId: objectId.optional().describe('Staff with orders:manage may order on behalf of a member'),
    }),
    status: 201,
  },
  async (req, res) => {
    const order = await service.create(req.user, req.validated.body, req.get('idempotency-key'));
    success(res, { statusCode: 201, message: 'Order placed successfully', data: order });
  },
);

r.get(
  '/:id',
  { summary: 'Get an order', permission: ['orders:read', 'orders:read_own'], params: idParams },
  async (req, res) => {
    success(res, { message: 'Order fetched successfully', data: await service.get(req.user, req.validated.params.id) });
  },
);

r.get(
  '/:id/history',
  {
    summary: 'Order status history and stock movements',
    permission: ['orders:read', 'orders:read_own'],
    params: idParams,
  },
  async (req, res) => {
    success(res, {
      message: 'Order history fetched successfully',
      data: await service.history(req.user, req.validated.params.id),
    });
  },
);

r.patch(
  '/:id/status',
  {
    summary: 'Advance the order status (pending -> confirmed -> shipped -> delivered)',
    description: 'Shipping deducts the reserved stock.',
    permission: 'orders:manage',
    params: idParams,
    body: z.object({
      status: z.enum(['confirmed', 'shipped', 'delivered']),
      note: z.string().trim().max(500).optional(),
    }),
  },
  async (req, res) => {
    const { status, note } = req.validated.body;
    success(res, {
      message: 'Order status updated',
      data: await service.updateStatus(req.user, req.validated.params.id, status, note),
    });
  },
);

r.post(
  '/:id/cancel',
  {
    summary: 'Cancel an order (before shipping) and release its stock',
    permission: ['orders:manage', 'orders:create'],
    params: idParams,
    body: z.object({ reason: z.string().trim().max(500).optional() }),
  },
  async (req, res) => {
    success(res, {
      message: 'Order cancelled',
      data: await service.cancel(req.user, req.validated.params.id, req.validated.body.reason),
    });
  },
);

module.exports = r;
