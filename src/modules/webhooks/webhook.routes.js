'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const { z, idParams, listQuery, booleanString, objectId, nonEmpty } = require('../../validators/common');
const { DELIVERY_STATUSES } = require('./webhook.models');
const service = require('./webhook.service');

const r = createRouter({ basePath: '/webhooks', tag: 'Webhooks' });

const base = {
  url: z.url({ protocol: /^https?$/ }).max(2048),
  description: z.string().trim().max(255).optional(),
  events: z.array(z.string().trim().min(1).max(100)).min(1).max(50).describe('Event names, or ["*"] for all'),
  isActive: z.boolean().optional(),
  maxRetries: z.number().int().min(0).max(20).optional(),
};
const deliveryParams = z.object({ deliveryId: objectId });

r.get('/events', { summary: 'List subscribable events', permission: 'webhooks:manage' }, async (req, res) => {
  success(res, { message: 'Events fetched successfully', data: service.SUBSCRIBABLE_EVENTS });
});

r.get(
  '/',
  {
    summary: 'List webhook endpoints',
    permission: 'webhooks:manage',
    query: listQuery(['createdAt', 'url'], {
      isActive: booleanString.optional(),
      event: z.string().max(100).optional(),
    }),
  },
  async (req, res) => {
    paginated(res, await service.list(req.validated.query), 'Webhooks fetched successfully');
  },
);

r.post(
  '/',
  {
    summary: 'Register a webhook endpoint',
    description:
      'The response contains the signing secret. It is shown only once: store it to verify the X-Webhook-Signature header ' +
      '(t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>).',
    permission: 'webhooks:manage',
    body: z.object(base),
    status: 201,
  },
  async (req, res) => {
    success(res, {
      statusCode: 201,
      message: 'Webhook created successfully',
      data: await service.create(req.user, req.validated.body),
    });
  },
);

r.get(
  '/deliveries/:deliveryId',
  {
    summary: 'Get a delivery record (payload, response, error, timestamps)',
    permission: 'webhooks:manage',
    params: deliveryParams,
  },
  async (req, res) => {
    success(res, {
      message: 'Delivery fetched successfully',
      data: await service.getDelivery(req.validated.params.deliveryId),
    });
  },
);

r.post(
  '/deliveries/:deliveryId/redeliver',
  { summary: 'Re-send a delivery', permission: 'webhooks:manage', params: deliveryParams, status: 202 },
  async (req, res) => {
    success(res, {
      statusCode: 202,
      message: 'Redelivery scheduled',
      data: await service.redeliver(req.validated.params.deliveryId),
    });
  },
);

r.get(
  '/:id',
  { summary: 'Get a webhook endpoint', permission: 'webhooks:manage', params: idParams },
  async (req, res) => {
    success(res, { message: 'Webhook fetched successfully', data: await service.get(req.validated.params.id) });
  },
);

r.patch(
  '/:id',
  {
    summary: 'Update a webhook endpoint (URL, events, enable/disable, retry limit)',
    permission: 'webhooks:manage',
    params: idParams,
    body: nonEmpty(z.object(base).partial()),
  },
  async (req, res) => {
    success(res, {
      message: 'Webhook updated successfully',
      data: await service.update(req.validated.params.id, req.validated.body),
    });
  },
);

r.delete(
  '/:id',
  { summary: 'Delete a webhook endpoint', permission: 'webhooks:manage', params: idParams },
  async (req, res) => {
    await service.remove(req.validated.params.id);
    success(res, { message: 'Webhook deleted successfully' });
  },
);

r.post(
  '/:id/rotate-secret',
  { summary: 'Rotate the signing secret (returned once)', permission: 'webhooks:manage', params: idParams },
  async (req, res) => {
    success(res, { message: 'Secret rotated successfully', data: await service.rotateSecret(req.validated.params.id) });
  },
);

r.post(
  '/:id/test',
  { summary: 'Send a test event to the endpoint', permission: 'webhooks:manage', params: idParams, status: 202 },
  async (req, res) => {
    success(res, {
      statusCode: 202,
      message: 'Test delivery scheduled',
      data: await service.sendTest(req.validated.params.id),
    });
  },
);

r.get(
  '/:id/deliveries',
  {
    summary: 'Delivery history of an endpoint',
    permission: 'webhooks:manage',
    params: idParams,
    query: listQuery(['createdAt'], {
      status: z.enum(DELIVERY_STATUSES).optional(),
      event: z.string().max(100).optional(),
    }),
  },
  async (req, res) => {
    paginated(
      res,
      await service.listDeliveries(req.validated.params.id, req.validated.query),
      'Deliveries fetched successfully',
    );
  },
);

module.exports = r;
