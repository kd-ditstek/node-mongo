'use strict';

const ExcelJS = require('exceljs');
const h = require('../helpers');
const { QUEUES } = require('../../src/queues');
const { startWorkers, stopWorkers } = require('../../src/queues/worker');

const { AuditLog } = h.models;

const binary = (req) =>
  req.buffer(true).parse((res, cb) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });

describe('Reports, notifications, audit logs and platform administration', () => {
  let org;
  let admin;
  let manager;
  let customer;
  let p1;
  let p2;

  beforeAll(async () => {
    await h.resetDatabase();
    h.fakeMailer();
    org = await h.createOrganization();
    admin = await h.actor({ organization: org, role: 'org_admin' });
    manager = await h.actor({ organization: org, role: 'manager' });
    customer = await h.actor({ organization: org, role: 'customer' });
    p1 = await h.createProduct(org, { quantity: 50, price: '10.00', cost: '6.00', name: 'Ten' });
    p2 = await h.createProduct(org, { quantity: 3, price: '2.50', name: 'Cheap', lowStockThreshold: 2 });
    const order = (key, items) => customer.api.post('/api/v1/orders').set('Idempotency-Key', key).send({ items });
    await order('report-order-1', [
      { productId: String(p1._id), quantity: 2 },
      { productId: String(p2._id), quantity: 2 },
    ]);
    await order('report-order-2', [{ productId: String(p1._id), quantity: 1 }]);
    const cancelled = await order('report-order-3', [{ productId: String(p1._id), quantity: 5 }]);
    await customer.api.post(`/api/v1/orders/${cancelled.body.data.id}/cancel`).send({});
  });
  afterAll(() => h.closeResources());

  describe('reports', () => {
    test('dashboard KPIs exclude cancelled revenue', async () => {
      const res = await manager.api.get('/api/v1/reports/dashboard');
      expect(res.status).toBe(200);
      expect(res.body.data.summary.sales).toMatchObject({
        orders: 3,
        cancelled: 1,
        units: 5,
        revenue: '35.00',
        averageOrderValue: '17.50',
        uniqueCustomers: 1,
      });
      expect(res.body.data.summary.ordersByStatus).toEqual({ pending: 2, cancelled: 1 });
      expect(res.body.data.summary.topProducts[0]).toMatchObject({ name: 'Ten', units: 3, revenue: '30.00' });
    });

    test('sales by period are exact (Decimal128 sums, organization timezone)', async () => {
      const res = await manager.api.get('/api/v1/reports/sales?groupBy=month');
      expect(res.body.data.rows).toHaveLength(1);
      expect(res.body.data.rows[0]).toMatchObject({
        orders: 2,
        cancelledOrders: 1,
        units: 5,
        revenue: '35.00',
        averageOrderValue: '17.50',
      });
      expect(res.body.data.rows[0].period).toMatch(/^\d{4}-\d{2}$/);
      expect(res.body.data.summary).toMatchObject({ orders: 2, revenue: '35.00', groupBy: 'month' });
      const ranged = await manager.api.get('/api/v1/reports/sales?from=2025-06-01&to=2026-12-31&groupBy=day');
      expect(ranged.body.data.summary.from).toMatch(/^2025-06-01/);
      expect((await manager.api.get('/api/v1/reports/sales?from=2010-01-01&to=2026-01-01')).status).toBe(400); // range cap
    });

    test('product performance computes revenue share', async () => {
      const res = await manager.api.get('/api/v1/reports/products');
      const rows = Object.fromEntries(res.body.data.rows.map((r) => [r.name, r]));
      expect(rows.Ten).toMatchObject({ units: 3, revenue: '30.00', orders: 2, revenueShare: 85.71 });
      expect(rows.Cheap).toMatchObject({ units: 2, revenue: '5.00', revenueShare: 14.29 });
    });

    test('orders report supports filters and pagination', async () => {
      const page = await manager.api.get('/api/v1/reports/orders?limit=1&page=1');
      expect(page.body.data.rows).toHaveLength(1);
      expect(page.body.meta).toMatchObject({ total: 3, totalPages: 3, page: 1 });
      const cancelled = await manager.api.get('/api/v1/reports/orders?status=cancelled');
      expect(cancelled.body.data.rows.map((r) => r.total)).toEqual(['50.00']);
      expect(
        (await manager.api.get('/api/v1/reports/orders?from=2099-01-01&to=2099-01-02')).body.data.rows,
      ).toHaveLength(0);
    });

    test('inventory valuation flags low stock and values stock at cost', async () => {
      const res = await manager.api.get('/api/v1/reports/inventory');
      const rows = Object.fromEntries(res.body.data.rows.map((r) => [r.name, r]));
      expect(rows.Ten).toMatchObject({
        quantity: 50,
        reserved: 3,
        available: 47,
        stockStatus: 'in_stock',
        unitCost: '6.00',
        stockValue: '300.00',
        retailValue: '500.00',
      });
      expect(rows.Cheap).toMatchObject({
        quantity: 3,
        reserved: 2,
        available: 1,
        stockStatus: 'low_stock',
        unitCost: '2.50',
      });
      const low = await manager.api.get('/api/v1/reports/inventory?lowStockOnly=true');
      expect(low.body.data.rows.map((r) => r.name)).toEqual(['Cheap']);
    });

    test('exports to CSV and Excel with matching numbers', async () => {
      const csv = await manager.api.get('/api/v1/reports/sales?format=csv&groupBy=month');
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
      const lines = csv.text
        .replace(/^\uFEFF/, '')
        .trim()
        .split('\r\n');
      expect(lines[0]).toBe('Period,Orders,Units sold,Revenue,Avg. order value,Cancelled');
      expect(lines[1]).toMatch(/,2,5,35\.00,17\.50,1$/);

      const xlsx = await binary(manager.api.get('/api/v1/reports/inventory?format=xlsx'));
      expect(xlsx.headers['content-disposition']).toMatch(/inventory-report-.*\.xlsx/);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsx.body);
      const sheet = wb.worksheets[0];
      expect(sheet.getRow(1).values).toContain('Stock value (cost)');
      expect(sheet.rowCount).toBe(3);
      expect(wb.getWorksheet('Summary')).toBeTruthy();
      expect((await manager.api.get('/api/v1/reports/dashboard?format=csv')).status).toBe(400);
    });

    test('asynchronous export stores a private file and notifies the requester', async () => {
      await startWorkers({ queues: [QUEUES.REPORTS], schedules: false });
      try {
        const queued = await manager.api
          .post('/api/v1/reports/orders/exports')
          .send({ format: 'csv', filters: { status: 'pending' } });
        expect(queued.status).toBe(202);
        const status = await h.waitFor(async () => {
          const s = await manager.api.get(`/api/v1/reports/exports/${queued.body.data.jobId}`);
          return s.body.data.status === 'completed' && s.body.data;
        });
        const file = await manager.api.get(`/api/v1/files/${status.fileId}`);
        expect(file.body.data).toMatchObject({
          visibility: 'private',
          mimeType: 'text/csv',
          entity: { kind: 'report_export' },
        });
        const download = await manager.api.get(`/api/v1/files/${status.fileId}/download`);
        expect(download.text.trim().split('\r\n')).toHaveLength(3); // header + 2 pending orders
        const inbox = await manager.api.get('/api/v1/notifications?unread=true');
        expect(inbox.body.data.some((n) => n.template === 'report_ready')).toBe(true);
        // Another member can neither see the job nor the private file.
        expect((await admin.api.get(`/api/v1/reports/exports/${queued.body.data.jobId}`)).status).toBe(404);
        const employee = await h.actor({ organization: org, role: 'employee' });
        expect((await employee.api.get(`/api/v1/files/${status.fileId}`)).status).toBe(404);
      } finally {
        await stopWorkers();
      }
    });

    test('access control: customers cannot read reports; platform report is super-admin only', async () => {
      expect((await customer.api.get('/api/v1/reports/sales')).status).toBe(403);
      expect((await admin.api.get('/api/v1/reports/organizations')).status).toBe(403);
      const root = await h.actor({ isSuperAdmin: true });
      const platform = await root.api.get('/api/v1/reports/organizations');
      expect(platform.status).toBe(200);
      expect(platform.body.data.rows.find((r) => r.slug === org.slug)).toMatchObject({
        orders: 2,
        revenue: '35.00',
        products: 2,
      });
    });
  });

  describe('notifications', () => {
    test('order events produce in-app notifications for the customer', async () => {
      const list = await customer.api.get('/api/v1/notifications');
      expect(list.body.data.filter((n) => n.template === 'order_confirmation')).toHaveLength(3);
      expect(list.body.data.filter((n) => n.template === 'order_status_changed')).toHaveLength(1);
      expect((await customer.api.get('/api/v1/notifications/unread-count')).body.data.count).toBe(4);
    });

    test('read / unread / mark all / delete; other users cannot touch them', async () => {
      const [first] = (await customer.api.get('/api/v1/notifications')).body.data;
      expect((await customer.api.patch(`/api/v1/notifications/${first.id}/read`)).body.data.readAt).toBeTruthy();
      expect((await customer.api.get('/api/v1/notifications/unread-count')).body.data.count).toBe(3);
      await customer.api.patch(`/api/v1/notifications/${first.id}/unread`);
      await customer.api.post('/api/v1/notifications/mark-read').send({});
      expect((await customer.api.get('/api/v1/notifications?unread=true')).body.data).toHaveLength(0);
      expect((await manager.api.patch(`/api/v1/notifications/${first.id}/read`)).status).toBe(404);
      const del = await customer.api.post('/api/v1/notifications/bulk-delete').send({ ids: [first.id] });
      expect(del.body.data.deleted).toBe(1);
    });

    test('preferences: users opt out per category, security emails cannot be disabled', async () => {
      const res = await customer.api
        .put('/api/v1/notifications/preferences')
        .send({ preferences: [{ category: 'orders', email: false }] });
      expect(res.status).toBe(200);
      const prefs = await customer.api.get('/api/v1/notifications/preferences');
      expect(prefs.body.data.find((p) => p.category === 'orders')).toMatchObject({ email: false, inApp: true });
      expect(prefs.body.data.find((p) => p.category === 'security')).toMatchObject({ email: true, mandatory: true });
      const security = await customer.api
        .put('/api/v1/notifications/preferences')
        .send({ preferences: [{ category: 'security', email: false }] });
      expect(security.status).toBe(400);

      // The opt-out is honoured: the next order produces an in-app notification but no email.
      const before = await h.models.Notification.countDocuments({ user: customer.user._id, channel: 'email' });
      await customer.api
        .post('/api/v1/orders')
        .set('Idempotency-Key', 'pref-order-1')
        .send({ items: [{ productId: String(p1._id), quantity: 1 }] });
      await h.waitFor(
        async () =>
          (await h.models.Notification.countDocuments({
            user: customer.user._id,
            template: 'order_confirmation',
            channel: 'in_app',
          })) === 4,
      );
      expect(await h.models.Notification.countDocuments({ user: customer.user._id, channel: 'email' })).toBe(before);
    });

    test('staff send notifications to users and roles and inspect history', async () => {
      await startWorkers({ queues: [QUEUES.NOTIFICATIONS], schedules: false });
      const managerRole = String((await h.roleBySlug('manager'))._id);
      const sent = await admin.api.post('/api/v1/notifications/send').send({
        userIds: [String(customer.user._id)],
        roleIds: [managerRole],
        title: 'Hello',
        body: 'World',
        channels: ['in_app'],
      });
      expect(sent.status).toBe(201);
      await h.waitFor(async () =>
        (await manager.api.get('/api/v1/notifications')).body.data.some((n) => n.title === 'Hello'),
      );
      expect((await customer.api.get('/api/v1/notifications')).body.data.some((n) => n.title === 'Hello')).toBe(true);
      const history = await admin.api.get(`/api/v1/notifications/history?userId=${customer.user._id}&channel=in_app`);
      expect(history.body.data.every((n) => n.channel === 'in_app')).toBe(true);
      expect(
        (
          await customer.api
            .post('/api/v1/notifications/send')
            .send({ userIds: [String(admin.user._id)], title: 'x', body: 'y' })
        ).status,
      ).toBe(403);
      await stopWorkers();
    });

    test('organizations override built-in templates', async () => {
      const put = await admin.api.put('/api/v1/notifications/templates/order_status_changed').send({
        title: 'Acme update: {{orderNumber}} is {{status}}',
        text: 'Hi {{firstName}}, order {{orderNumber}} is now {{status}}.',
      });
      expect(put.status).toBe(200);
      const templates = await admin.api.get('/api/v1/notifications/templates');
      expect(templates.body.data.find((t) => t.key === 'order_status_changed').overridden).toBe(true);
      // Overrides are per organization.
      const other = await h.actor({ organization: await h.createOrganization(), role: 'org_admin' });
      expect(
        (await other.api.get('/api/v1/notifications/templates')).body.data.find((t) => t.key === 'order_status_changed')
          .overridden,
      ).toBe(false);
    });
  });

  describe('audit logs', () => {
    test('records logins with request metadata and correlates the request id', async () => {
      const user = await h.createUser({ organization: org });
      const res = await h
        .request()
        .post('/api/v1/auth/login')
        .set('User-Agent', 'jest-agent')
        .send({ email: user.email, password: h.PASSWORD });
      const entry = await h.runWithTenant(org._id, () =>
        AuditLog.findOne({ action: 'auth.login', user: user._id }).lean(),
      );
      expect(entry).toMatchObject({ entity: 'user', entityId: String(user._id), userAgent: 'jest-agent' });
      expect(entry.requestId).toBe(res.headers['x-request-id']);
      expect(entry.ipAddress).toBeTruthy();
    });

    test('records create / update / delete with a field diff', async () => {
      const created = await admin.api
        .post('/api/v1/products')
        .set('X-Request-Id', 'req_trace_abc12345')
        .send({ sku: 'AUD-1', name: 'Audited', price: 5 });
      const id = created.body.data.id;
      await admin.api.patch(`/api/v1/products/${id}`).send({ price: 7 });
      await admin.api.delete(`/api/v1/products/${id}`);

      const entries = await h.runWithTenant(org._id, () =>
        AuditLog.find({ entity: 'product', entityId: id }).sort({ _id: 1 }).lean(),
      );
      expect(entries.map((e) => e.action)).toEqual(['create', 'update', 'delete']);
      expect(entries[0]).toMatchObject({ user: admin.user._id, requestId: 'req_trace_abc12345' });
      expect(entries[1].changes.price).toEqual({ from: '5.00', to: '7.00' });
    });

    test('role assignments are audited with before / after', async () => {
      const user = await h.createUser({ organization: org, role: 'employee' });
      await admin.api
        .put(`/api/v1/users/${user._id}/roles`)
        .send({ roleIds: [String((await h.roleBySlug('manager'))._id)] });
      const entry = await h.runWithTenant(org._id, () =>
        AuditLog.findOne({ action: 'role.assign', entityId: String(user._id) }).lean(),
      );
      expect(entry.changes.roles).toEqual({ from: ['employee'], to: ['manager'] });
    });

    test('audit logs are immutable', async () => {
      await expect(
        h.runWithTenant(org._id, () => AuditLog.updateMany({}, { action: 'tampered' })),
      ).rejects.toMatchObject({ code: 'AUDIT_LOG_IMMUTABLE' });
      await expect(h.runWithTenant(org._id, () => AuditLog.deleteMany({}))).rejects.toMatchObject({
        code: 'AUDIT_LOG_IMMUTABLE',
      });
      const one = await h.runWithTenant(org._id, () => AuditLog.findOne());
      one.action = 'tampered';
      await expect(h.runWithTenant(org._id, () => one.save())).rejects.toMatchObject({ code: 'AUDIT_LOG_IMMUTABLE' });
    });

    test('are searchable by admins, scoped to the organization, and hidden from customers', async () => {
      const res = await admin.api.get('/api/v1/audit-logs?entity=product&action=create&limit=5');
      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThan(0);
      expect(res.body.data.every((e) => e.entity === 'product' && e.action === 'create')).toBe(true);
      expect(res.body.data[0].user).toMatchObject({ id: String(admin.user._id) });
      const today = new Date().toISOString().slice(0, 10);
      expect((await admin.api.get(`/api/v1/audit-logs?from=${today}&to=${today}`)).body.meta.total).toBeGreaterThan(0);
      expect((await admin.api.get(`/api/v1/audit-logs/${res.body.data[0].id}`)).status).toBe(200);
      expect((await customer.api.get('/api/v1/audit-logs')).status).toBe(403);
      const other = await h.actor({ organization: await h.createOrganization(), role: 'org_admin' });
      expect((await other.api.get(`/api/v1/audit-logs/${res.body.data[0].id}`)).status).toBe(404);
    });
  });

  describe('platform administration', () => {
    test('super admins manage users globally and monitor queues; others cannot', async () => {
      const root = await h.actor({ isSuperAdmin: true });
      expect((await admin.api.get('/api/v1/admin/users')).status).toBe(403);
      expect((await admin.api.get('/api/v1/admin/queues')).status).toBe(403);

      const users = await root.api.get(`/api/v1/admin/users?search=${encodeURIComponent(customer.user.email)}`);
      expect(users.body.data.map((u) => u.email)).toEqual([customer.user.email]);
      expect((await root.api.get('/api/v1/admin/queues')).body.data).toHaveProperty('email');

      const target = await h.actor({ organization: org, role: 'employee' });
      expect(
        (await root.api.patch(`/api/v1/admin/users/${target.user._id}/status`).send({ status: 'inactive' })).status,
      ).toBe(200);
      expect([401, 403]).toContain((await target.api.get('/api/v1/products')).status);
      expect(
        (await h.request().post('/api/v1/auth/refresh').send({ refreshToken: target.tokens.refreshToken })).status,
      ).toBeGreaterThanOrEqual(401);

      const promoted = await root.api
        .patch(`/api/v1/admin/users/${manager.user._id}/super-admin`)
        .send({ isSuperAdmin: true });
      expect(promoted.body.data.isSuperAdmin).toBe(true);
      expect(
        (await root.api.patch(`/api/v1/admin/users/${root.user._id}/super-admin`).send({ isSuperAdmin: false })).status,
      ).toBe(400);
      const audit = await h.runAsSystem(() => AuditLog.countDocuments({ action: 'user.super_admin_change' }));
      expect(audit).toBe(1);
    });
  });
});
