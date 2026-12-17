'use strict';

const http = require('node:http');
const h = require('../helpers');
const { getQueue, QUEUES } = require('../../src/queues');
const { startWorkers, stopWorkers } = require('../../src/queues/worker');
const emailProcessor = require('../../src/queues/processors/email.processor');
const maintenanceProcessor = require('../../src/queues/processors/maintenance.processor');
const notifications = require('../../src/modules/notifications/notification.service');
const signature = require('../../src/modules/webhooks/signature');

const { Notification, WebhookDelivery, WebhookEndpoint, RefreshToken } = h.models;

/** Local HTTP receiver whose response status can be scripted per request. */
function receiver(statuses) {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.statusCode = statuses[Math.min(received.length - 1, statuses.length - 1)];
      res.end('ok');
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, received, url: `http://127.0.0.1:${server.address().port}/hook` }),
    ),
  );
}

const deliveryOf = (org, filter) => h.runWithTenant(org._id, () => WebhookDelivery.findOne(filter).lean());

describe('Background jobs', () => {
  let org;
  let user;
  let sent;

  beforeAll(async () => {
    await h.resetDatabase();
    org = await h.createOrganization();
    user = await h.createUser({ organization: org, role: 'customer' });
    sent = h.fakeMailer();
  });
  afterAll(() => h.closeResources());

  describe('email processing', () => {
    test('email notifications are queued, sent by the processor and marked as sent (idempotently)', async () => {
      const [n] = await notifications.notify({
        userId: user._id,
        organizationId: org._id,
        template: 'order_confirmation',
        channels: ['email'],
        data: { firstName: 'Ann', orderNumber: 'ORD-9', itemCount: 1, total: '5.00', currency: 'USD' },
      });
      expect(n.status).toBe('pending');
      const job = await getQueue(QUEUES.EMAIL).getJob(`notification-${n._id}`);
      expect(job).toBeTruthy();

      await emailProcessor(job);
      expect((await Notification.findById(n._id).lean()).status).toBe('sent');
      expect(sent.at(-1)).toMatchObject({ to: user.email, subject: 'Order ORD-9 received' });

      await emailProcessor(job);
      expect(sent.filter((m) => m.subject === 'Order ORD-9 received')).toHaveLength(1);
    });

    test('a failing transport keeps the notification pending until the final attempt', async () => {
      const mailer = require('../../src/services/mailer');
      mailer.setTransport({
        sendMail: async () => {
          throw new Error('SMTP down');
        },
      });
      const [n] = await notifications.notify({
        userId: user._id,
        template: 'generic',
        channels: ['email'],
        data: { title: 'T', body: 'B' },
      });
      const job = { data: { notificationId: String(n._id) }, attemptsMade: 0, opts: { attempts: 3 } };
      await expect(emailProcessor(job)).rejects.toThrow('SMTP down');
      expect((await Notification.findById(n._id).lean()).status).toBe('pending');
      await expect(emailProcessor({ ...job, attemptsMade: 2 })).rejects.toThrow('SMTP down');
      expect(await Notification.findById(n._id).lean()).toMatchObject({
        status: 'failed',
        attempts: 3,
        error: 'SMTP down',
      });
      sent = h.fakeMailer();
    });

    test('a real BullMQ worker processes queued jobs end-to-end', async () => {
      await startWorkers({ queues: [QUEUES.EMAIL], schedules: false });
      try {
        const [n] = await notifications.notify({
          userId: user._id,
          template: 'generic',
          channels: ['email'],
          data: { title: 'Via worker', body: 'Hello' },
        });
        await h.waitFor(async () => (await Notification.findById(n._id).lean()).status === 'sent');
        expect(sent.some((m) => m.subject === 'Via worker')).toBe(true);
      } finally {
        await stopWorkers();
      }
    });
  });

  describe('notifications fan-out', () => {
    test('low stock alerts reach every inventory manager once per day', async () => {
      const admin = await h.actor({ organization: org, role: 'org_admin' });
      const manager = await h.createUser({ organization: org, role: 'manager' });
      const product = await h.createProduct(org, { quantity: 10, lowStockThreshold: 5 });
      await startWorkers({ queues: [QUEUES.NOTIFICATIONS, QUEUES.EMAIL], schedules: false });
      try {
        const reserve = (quantity) =>
          admin.api
            .post('/api/v1/inventory/reserve')
            .send({ productId: String(product._id), warehouseId: String(product.warehouse._id), quantity });
        expect((await reserve(6)).status).toBe(200); // available 10 -> 4: crosses the threshold
        const alertsFor = (u) =>
          Notification.countDocuments({ user: u._id, template: 'low_stock_alert', channel: 'in_app' });
        await h.waitFor(async () => (await alertsFor(manager)) === 1 && (await alertsFor(admin.user)) === 1);

        await admin.api
          .post('/api/v1/inventory/release')
          .send({ productId: String(product._id), warehouseId: String(product.warehouse._id), quantity: 6 });
        await reserve(6); // crosses again the same day: deduplicated
        await new Promise((r) => setTimeout(r, 500));
        expect(await alertsFor(manager)).toBe(1);
        expect(await Notification.countDocuments({ user: user._id, template: 'low_stock_alert' })).toBe(0); // customers excluded
      } finally {
        await stopWorkers();
      }
    });
  });

  describe('scheduled maintenance', () => {
    test('purges revoked refresh tokens after the grace period', async () => {
      const old = new Date(Date.now() - 30 * 24 * 3600 * 1000);
      await RefreshToken.create({
        user: user._id,
        tokenHash: 'a'.repeat(64),
        familyId: 'f1',
        expiresAt: new Date(Date.now() + 1e9),
        revokedAt: old,
      });
      await RefreshToken.create({
        user: user._id,
        tokenHash: 'b'.repeat(64),
        familyId: 'f2',
        expiresAt: new Date(Date.now() + 1e9),
      });
      const result = await maintenanceProcessor({ name: 'cleanup-tokens' });
      expect(result.refreshTokensDeleted).toBe(1);
      expect(await RefreshToken.exists({ tokenHash: 'b'.repeat(64) })).toBeTruthy();
    });
  });

  describe('webhooks', () => {
    let admin;
    beforeAll(async () => {
      admin = await h.actor({ organization: org, role: 'org_admin' });
    });

    test('endpoint CRUD; the secret is returned once and stored encrypted', async () => {
      const created = await admin.api
        .post('/api/v1/webhooks')
        .send({ url: 'https://example.com/hook', events: ['order.created'] });
      expect(created.status).toBe(201);
      expect(created.body.data.secret).toMatch(/^whsec_/);
      const stored = await h.runWithTenant(org._id, () =>
        WebhookEndpoint.findById(created.body.data.id).select('+secretEncrypted').lean(),
      );
      expect(stored.secretEncrypted).toBeTruthy();
      expect(stored.secretEncrypted).not.toContain(created.body.data.secret);

      const fetched = await admin.api.get(`/api/v1/webhooks/${created.body.data.id}`);
      expect(fetched.body.data).not.toHaveProperty('secret');
      expect(fetched.body.data).not.toHaveProperty('secretEncrypted');
      const listed = await admin.api.get('/api/v1/webhooks');
      expect(JSON.stringify(listed.body)).not.toMatch(/secret/i);

      const rotated = await admin.api.post(`/api/v1/webhooks/${created.body.data.id}/rotate-secret`);
      expect(rotated.body.data.secret).toMatch(/^whsec_/);
      expect(rotated.body.data.secret).not.toBe(created.body.data.secret);

      expect(
        (await admin.api.post('/api/v1/webhooks').send({ url: 'https://example.com', events: ['made.up'] })).status,
      ).toBe(400);
      expect((await admin.api.post('/api/v1/webhooks').send({ url: 'ftp://example.com', events: ['*'] })).status).toBe(
        422,
      );
      expect(
        (await admin.api.patch(`/api/v1/webhooks/${created.body.data.id}`).send({ isActive: false })).body.data
          .isActive,
      ).toBe(false);
      expect((await admin.api.delete(`/api/v1/webhooks/${created.body.data.id}`)).status).toBe(200);
    });

    test('webhook endpoints of one organization are invisible to another', async () => {
      const created = await admin.api.post('/api/v1/webhooks').send({ url: 'https://example.com/a', events: ['*'] });
      const other = await h.actor({ organization: await h.createOrganization(), role: 'org_admin' });
      expect((await other.api.get(`/api/v1/webhooks/${created.body.data.id}`)).status).toBe(404);
      await admin.api.delete(`/api/v1/webhooks/${created.body.data.id}`);
    });

    test('domain events create signed deliveries that succeed', async () => {
      const rx = await receiver([200]);
      try {
        const { secret, id } = (
          await admin.api.post('/api/v1/webhooks').send({ url: rx.url, events: ['product.created'] })
        ).body.data;
        await admin.api.post('/api/v1/products').send({ sku: 'WH-1', name: 'Hooked', price: 1.5 });
        const pending = await h.waitFor(() => deliveryOf(org, { endpoint: id }));
        expect(pending.event).toBe('product.created');

        await startWorkers({ queues: [QUEUES.WEBHOOKS], schedules: false });
        const delivery = await h.waitFor(async () => {
          const d = await deliveryOf(org, { _id: pending._id });
          return d.status === 'succeeded' && d;
        });
        await stopWorkers();

        const req = rx.received[0];
        expect(req.headers['x-webhook-event']).toBe('product.created');
        expect(signature.verify(secret, req.body, req.headers['x-webhook-signature'])).toBe(true);
        expect(signature.verify('whsec_wrong', req.body, req.headers['x-webhook-signature'])).toBe(false);
        expect(JSON.parse(req.body)).toMatchObject({
          event: 'product.created',
          organizationId: String(org._id),
          data: { sku: 'WH-1' },
        });
        expect(delivery).toMatchObject({ attempts: 1, responseStatus: 200 });
      } finally {
        rx.server.close();
      }
    });

    test('failed deliveries are retried with backoff until they succeed', async () => {
      const rx = await receiver([500, 503, 200]);
      try {
        const { id } = (await admin.api.post('/api/v1/webhooks').send({ url: rx.url, events: ['*'], maxRetries: 3 }))
          .body.data;
        await startWorkers({ queues: [QUEUES.WEBHOOKS], schedules: false });
        const test = await admin.api.post(`/api/v1/webhooks/${id}/test`);
        expect(test.status).toBe(202);
        const delivery = await h.waitFor(
          async () => {
            const d = await deliveryOf(org, { _id: test.body.data.id });
            return d.status === 'succeeded' && d;
          },
          { timeout: 15_000 },
        );
        expect(delivery.attempts).toBe(3);
        expect(rx.received).toHaveLength(3);
        // All retries carry the same event id so receivers can deduplicate.
        expect(new Set(rx.received.map((r) => r.headers['x-webhook-event-id'])).size).toBe(1);
      } finally {
        await stopWorkers();
        rx.server.close();
      }
    });

    test('deliveries are marked failed once retries are exhausted, and can be re-sent', async () => {
      const rx = await receiver([500]);
      try {
        const { id } = (await admin.api.post('/api/v1/webhooks').send({ url: rx.url, events: ['*'], maxRetries: 1 }))
          .body.data;
        await startWorkers({ queues: [QUEUES.WEBHOOKS], schedules: false });
        const { body } = await admin.api.post(`/api/v1/webhooks/${id}/test`);
        const delivery = await h.waitFor(
          async () => {
            const d = await deliveryOf(org, { _id: body.data.id });
            return d.status === 'failed' && d;
          },
          { timeout: 15_000 },
        );
        expect(delivery).toMatchObject({ attempts: 2, responseStatus: 500, error: 'Endpoint responded with HTTP 500' });

        const history = await admin.api.get(`/api/v1/webhooks/${id}/deliveries?status=failed`);
        expect(history.body.data.map((d) => d.id)).toContain(String(delivery._id));
        const detail = await admin.api.get(`/api/v1/webhooks/deliveries/${delivery._id}`);
        expect(detail.body.data.payload.event).toBe('webhook.test');
        const again = await admin.api.post(`/api/v1/webhooks/deliveries/${delivery._id}/redeliver`);
        expect(again.status).toBe(202);
        expect(again.body.data.id).not.toBe(String(delivery._id));
      } finally {
        await stopWorkers();
        rx.server.close();
      }
    });
  });
});
