'use strict';

/**
 * End-to-end business workflow through the public HTTP API only (plus the real BullMQ workers):
 * a platform admin onboards an organization, its admin sets up the catalogue and warehouses,
 * a customer self-registers and orders, staff fulfil the order, and every side effect
 * (stock, notifications, webhooks, audit trail, reports) is verified.
 */
const http = require('node:http');
const h = require('../helpers');
const { startWorkers, stopWorkers } = require('../../src/queues/worker');
const signature = require('../../src/modules/webhooks/signature');

const FORBIDDEN_KEYS = [
  '_id',
  '__v',
  'passwordHash',
  'secretEncrypted',
  'storageKey',
  'storageDriver',
  'tokenHash',
  'failedLoginAttempts',
  'lockedUntil',
];

/** Recursively collects forbidden keys found anywhere in a JSON body. */
function leakedKeys(value, path = '$', found = []) {
  if (Array.isArray(value)) value.forEach((v, i) => leakedKeys(v, `${path}[${i}]`, found));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.includes(k)) found.push(`${path}.${k}`);
      leakedKeys(v, `${path}.${k}`, found);
    }
  }
  return found;
}

describe('E2E: organization onboarding → catalogue → order → fulfilment', () => {
  const ctx = {};
  let hook;

  beforeAll(async () => {
    await h.resetDatabase();
    ctx.mail = h.fakeMailer();
    await startWorkers({ schedules: false });
    hook = await new Promise((resolve) => {
      const received = [];
      const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          received.push({ headers: req.headers, body });
          res.end('ok');
        });
      });
      server.listen(0, '127.0.0.1', () =>
        resolve({ server, received, url: `http://127.0.0.1:${server.address().port}/hooks` }),
      );
    });
  });
  afterAll(async () => {
    hook.server.close();
    await stopWorkers();
    await h.closeResources();
  });

  test('1. super admin creates the organization and its admin', async () => {
    const root = await h.actor({ isSuperAdmin: true });
    const res = await root.api.post('/api/v1/organizations').send({
      name: 'Shoply',
      slug: 'shoply',
      settings: { currency: 'USD', orderPrefix: 'SHP', lowStockThreshold: 2 },
      admin: { email: 'owner@shoply.test', firstName: 'Olivia', lastName: 'Owner', password: 'Own3r!Pass' },
    });
    expect(res.status).toBe(201);
    ctx.orgId = res.body.data.id;
    const tokens = await h.login('owner@shoply.test', 'Own3r!Pass');
    ctx.admin = h.authed(tokens.accessToken);
  });

  test('2. admin configures webhooks, warehouses, categories and products', async () => {
    const wh = await ctx.admin
      .post('/api/v1/webhooks')
      .send({ url: hook.url, events: ['order.created', 'order.status_changed', 'inventory.low_stock'] });
    expect(wh.status).toBe(201);
    ctx.webhookSecret = wh.body.data.secret;

    ctx.warehouse = (
      await ctx.admin
        .post('/api/v1/warehouses')
        .send({ code: 'MAIN', name: 'Main', location: { lng: 2.35, lat: 48.85 } })
    ).body.data;
    const category = (await ctx.admin.post('/api/v1/categories').send({ name: 'Coffee' })).body.data;
    ctx.beans = (
      await ctx.admin
        .post('/api/v1/products')
        .send({ sku: 'BEANS-1KG', name: 'Espresso beans 1kg', price: 24.9, categoryId: category.id, tags: ['coffee'] })
    ).body.data;
    ctx.mug = (
      await ctx.admin.post('/api/v1/products').send({ sku: 'MUG', name: 'Mug', price: 8.5, categoryId: category.id })
    ).body.data;
    for (const [p, quantity] of [
      [ctx.beans, 5],
      [ctx.mug, 40],
    ]) {
      expect(
        (
          await ctx.admin
            .post('/api/v1/inventory/stock-in')
            .send({ productId: p.id, warehouseId: ctx.warehouse.id, quantity })
        ).status,
      ).toBe(201);
    }
    const staffRole = (await ctx.admin.get('/api/v1/roles')).body.data.find((r) => r.slug === 'manager');
    const staff = await ctx.admin.post('/api/v1/users').send({
      email: 'staff@shoply.test',
      firstName: 'Sam',
      lastName: 'Staff',
      password: 'St4ff!Pass',
      roleIds: [staffRole.id],
    });
    expect(staff.status).toBe(201);
    ctx.staff = h.authed((await h.login('staff@shoply.test', 'St4ff!Pass')).accessToken);
  });

  test('3. a customer self-registers and browses the catalogue', async () => {
    const reg = await h.request().post('/api/v1/auth/register').send({
      firstName: 'Cleo',
      lastName: 'Client',
      email: 'cleo@example.test',
      password: 'Cl1ent!Pass',
      organizationSlug: 'shoply',
    });
    expect(reg.status).toBe(201);
    const tokens = await h.login('cleo@example.test', 'Cl1ent!Pass');
    ctx.customer = h.authed(tokens.accessToken);
    const search = await ctx.customer.get('/api/v1/products?search=espresso');
    expect(search.body.data.map((p) => p.sku)).toEqual(['BEANS-1KG']);
    expect(search.body.data[0]).not.toHaveProperty('cost');
  });

  test('4. checkout is idempotent and reserves stock', async () => {
    const body = {
      items: [
        { productId: ctx.beans.id, quantity: 4 },
        { productId: ctx.mug.id, quantity: 2 },
      ],
      shippingAddress: { line1: '1 Rue de Rivoli', city: 'Paris', postalCode: '75001', country: 'FR' },
    };
    const [a, b] = await Promise.all([
      ctx.customer.post('/api/v1/orders').set('Idempotency-Key', 'checkout-cleo-0001').send(body),
      ctx.customer.post('/api/v1/orders').set('Idempotency-Key', 'checkout-cleo-0001').send(body),
    ]);
    const ok = [a, b].find((r) => r.status === 201);
    expect(ok.body.data).toMatchObject({ status: 'pending', total: '116.60', itemCount: 6, currency: 'USD' });
    expect(ok.body.data.orderNumber).toMatch(/^SHP-\d{8}-[0-9A-F]{8}$/);
    ctx.order = ok.body.data;
    const orders = await ctx.staff.get('/api/v1/orders');
    expect(orders.body.meta.total).toBe(1);

    const stock = await ctx.staff.get(`/api/v1/inventory?productId=${ctx.beans.id}`);
    expect(stock.body.data[0]).toMatchObject({ quantity: 5, reserved: 4, available: 1, lowStock: true });
  });

  test('5. staff confirm and ship; stock is deducted', async () => {
    expect((await ctx.staff.patch(`/api/v1/orders/${ctx.order.id}/status`).send({ status: 'confirmed' })).status).toBe(
      200,
    );
    expect(
      (
        await ctx.staff
          .patch(`/api/v1/orders/${ctx.order.id}/status`)
          .send({ status: 'shipped', note: 'Tracking FR123' })
      ).status,
    ).toBe(200);
    const stock = await ctx.staff.get(`/api/v1/inventory?productId=${ctx.beans.id}`);
    expect(stock.body.data[0]).toMatchObject({ quantity: 1, reserved: 0, available: 1 });
    const movements = await ctx.staff.get(`/api/v1/inventory/movements?productId=${ctx.beans.id}`);
    expect(movements.body.data.map((m) => m.type).sort()).toEqual(['reserve', 'stock_in', 'stock_out']);
  });

  test('6. side effects: notifications, emails, signed webhooks, low-stock alert', async () => {
    await h.waitFor(async () => {
      const inbox = (await ctx.customer.get('/api/v1/notifications')).body.data;
      return (
        inbox.some((n) => n.template === 'order_confirmation') &&
        inbox.filter((n) => n.template === 'order_status_changed').length === 2
      );
    });
    await h.waitFor(() => ctx.mail.some((m) => m.to === 'cleo@example.test' && /received/.test(m.subject)));
    await h.waitFor(async () =>
      (await ctx.admin.get('/api/v1/notifications')).body.data.some((n) => n.template === 'low_stock_alert'),
    );

    await h.waitFor(() => hook.received.length >= 4, { timeout: 15_000 });
    const events = hook.received.map((r) => JSON.parse(r.body).event);
    expect(events).toEqual(expect.arrayContaining(['order.created', 'order.status_changed', 'inventory.low_stock']));
    for (const r of hook.received)
      expect(signature.verify(ctx.webhookSecret, r.body, r.headers['x-webhook-signature'])).toBe(true);
    const created = JSON.parse(hook.received.find((r) => JSON.parse(r.body).event === 'order.created').body);
    expect(created.data).toMatchObject({ orderNumber: ctx.order.orderNumber, total: '116.60' });
    expect(created.data.items[0].unitPrice).toBe('24.90');
  });

  test('7. audit trail and reports reflect the workflow', async () => {
    const audit = await ctx.admin.get(`/api/v1/audit-logs?entity=order&entityId=${ctx.order.id}`);
    expect(audit.body.data.map((e) => e.action)).toEqual(expect.arrayContaining(['create', 'status_change']));
    const dashboard = await ctx.staff.get('/api/v1/reports/dashboard');
    expect(dashboard.body.data.summary.sales).toMatchObject({ orders: 1, revenue: '116.60', units: 6 });
    expect(dashboard.body.data.summary.ordersByStatus).toEqual({ shipped: 1 });
  });

  test('8. no response exposes internal or sensitive fields', async () => {
    const endpoints = [
      [ctx.admin, '/api/v1/auth/me'],
      [ctx.admin, '/api/v1/auth/sessions'],
      [ctx.admin, '/api/v1/organizations/current'],
      [ctx.admin, '/api/v1/users'],
      [ctx.admin, '/api/v1/roles'],
      [ctx.admin, '/api/v1/categories'],
      [ctx.admin, '/api/v1/categories/tree'],
      [ctx.admin, '/api/v1/products'],
      [ctx.admin, `/api/v1/products/${ctx.beans.id}`],
      [ctx.admin, '/api/v1/warehouses'],
      [ctx.admin, '/api/v1/warehouses/nearby?lng=2.3&lat=48.8&radiusKm=50'],
      [ctx.admin, '/api/v1/inventory'],
      [ctx.admin, '/api/v1/inventory/movements'],
      [ctx.admin, '/api/v1/orders'],
      [ctx.admin, `/api/v1/orders/${ctx.order.id}`],
      [ctx.admin, `/api/v1/orders/${ctx.order.id}/history`],
      [ctx.admin, '/api/v1/files'],
      [ctx.admin, '/api/v1/notifications'],
      [ctx.admin, '/api/v1/notifications/history'],
      [ctx.admin, '/api/v1/audit-logs'],
      [ctx.admin, '/api/v1/webhooks'],
      [ctx.customer, '/api/v1/notifications'],
      [ctx.customer, '/api/v1/orders'],
    ];
    for (const [api, url] of endpoints) {
      const res = await api.get(url);
      expect({ url, status: res.status }).toEqual({ url, status: 200 });
      expect({ url, leaked: leakedKeys(res.body) }).toEqual({ url, leaked: [] });
      expect(res.body).toMatchObject({ success: true, message: expect.any(String) });
    }
  });

  test('9. logout ends the session', async () => {
    const tokens = await h.login('cleo@example.test', 'Cl1ent!Pass');
    const api = h.authed(tokens.accessToken);
    expect((await api.post('/api/v1/auth/logout').send({ refreshToken: tokens.refreshToken })).status).toBe(200);
    expect((await api.get('/api/v1/orders')).status).toBe(401);
  });
});
