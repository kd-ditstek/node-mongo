'use strict';

const h = require('../helpers');
const orderService = require('../../src/modules/orders/order.service');
const { buildPrincipal } = require('../../src/modules/auth/auth-context.service');

const { Order, Inventory, StockMovement, AuditLog } = h.models;

const ofOrg = (org, fn) => h.runWithTenant(org._id, fn);
const placeOrder = (api, items, key = h.unique('order-key')) =>
  api.post('/api/v1/orders').set('Idempotency-Key', key).send({ items });

describe('Inventory, warehouses and orders', () => {
  let org;
  let admin;
  let customer;
  let nyc;
  let chi;

  beforeAll(async () => {
    await h.resetDatabase();
    org = await h.createOrganization();
    admin = await h.actor({ organization: org, role: 'org_admin' });
    customer = await h.actor({ organization: org, role: 'customer' });
    nyc = (
      await admin.api
        .post('/api/v1/warehouses')
        .send({ code: 'NYC', name: 'New York', priority: 1, location: { lng: -73.98, lat: 40.75 } })
    ).body.data;
    chi = (
      await admin.api
        .post('/api/v1/warehouses')
        .send({ code: 'CHI', name: 'Chicago', priority: 2, location: { lng: -87.63, lat: 41.88 } })
    ).body.data;
  });
  afterAll(() => h.closeResources());

  const newProduct = async (price = 10) =>
    (await admin.api.post('/api/v1/products').send({ sku: h.unique('P').toUpperCase(), name: 'Item', price })).body
      .data;
  const stockIn = (productId, warehouseId, quantity) =>
    admin.api.post('/api/v1/inventory/stock-in').send({ productId, warehouseId, quantity });
  const levels = async (productId) =>
    Object.fromEntries(
      (await ofOrg(org, () => Inventory.find({ product: productId }).populate('warehouse', 'code').lean())).map((i) => [
        i.warehouse.code,
        { quantity: i.quantity, reserved: i.reserved },
      ]),
    );

  describe('warehouses', () => {
    test('geo queries find the nearest warehouse', async () => {
      const res = await admin.api.get('/api/v1/warehouses/nearby?lng=-74.0&lat=40.7&radiusKm=2000');
      expect(res.status).toBe(200);
      expect(res.body.data.map((w) => w.code)).toEqual(['NYC', 'CHI']);
      expect(res.body.data[0].distanceKm).toBeLessThan(10);
      const near = await admin.api.get('/api/v1/warehouses?lng=-74.0&lat=40.7&radiusKm=50');
      expect(near.body.data.map((w) => w.code)).toEqual(['NYC']);
    });
  });

  describe('stock operations', () => {
    test('stock-in, adjust, transfer, reserve and release keep a consistent ledger', async () => {
      const p = await newProduct();
      expect((await stockIn(p.id, nyc.id, 20)).status).toBe(201);
      expect(
        (
          await admin.api
            .post('/api/v1/inventory/adjust')
            .send({ productId: p.id, warehouseId: nyc.id, change: -2, reason: 'damaged' })
        ).status,
      ).toBe(200);
      expect(
        (
          await admin.api
            .post('/api/v1/inventory/transfer')
            .send({ productId: p.id, fromWarehouseId: nyc.id, toWarehouseId: chi.id, quantity: 5 })
        ).status,
      ).toBe(200);
      expect(
        (await admin.api.post('/api/v1/inventory/reserve').send({ productId: p.id, warehouseId: chi.id, quantity: 3 }))
          .status,
      ).toBe(200);
      expect(
        (await admin.api.post('/api/v1/inventory/release').send({ productId: p.id, warehouseId: chi.id, quantity: 1 }))
          .status,
      ).toBe(200);
      expect(await levels(p.id)).toEqual({ NYC: { quantity: 13, reserved: 0 }, CHI: { quantity: 5, reserved: 2 } });

      const movements = await admin.api.get(`/api/v1/inventory/movements?productId=${p.id}`);
      expect(movements.body.data.map((m) => m.type).sort()).toEqual(
        ['adjustment', 'release', 'reserve', 'stock_in', 'transfer_in', 'transfer_out'].sort(),
      );
      // Ledger sums reproduce the current quantity.
      const ledger = await ofOrg(org, () => StockMovement.find({ product: p.id }).lean());
      expect(ledger.reduce((s, m) => s + m.quantityChange, 0)).toBe(18);
      const audit = await ofOrg(org, () => AuditLog.countDocuments({ action: { $regex: /^inventory\./ } }));
      expect(audit).toBeGreaterThanOrEqual(5);
    });

    test('stock can never go negative and reservations never exceed stock', async () => {
      const p = await newProduct();
      await stockIn(p.id, nyc.id, 5);
      const adj = await admin.api
        .post('/api/v1/inventory/adjust')
        .send({ productId: p.id, warehouseId: nyc.id, change: -6, reason: 'lost' });
      expect(adj.status).toBe(409);
      expect(adj.body.code).toBe('INSUFFICIENT_STOCK');
      expect(
        (await admin.api.post('/api/v1/inventory/reserve').send({ productId: p.id, warehouseId: nyc.id, quantity: 6 }))
          .status,
      ).toBe(409);
      const transfer = await admin.api
        .post('/api/v1/inventory/transfer')
        .send({ productId: p.id, fromWarehouseId: nyc.id, toWarehouseId: chi.id, quantity: 9 });
      expect(transfer.status).toBe(409);
      expect(await levels(p.id)).toEqual({ NYC: { quantity: 5, reserved: 0 } }); // failed transfer rolled back entirely
    });

    test('the database validator rejects invalid stock even when application checks are bypassed', async () => {
      const p = await newProduct();
      await stockIn(p.id, nyc.id, 2);
      await expect(
        ofOrg(org, () => Inventory.updateOne({ product: p.id }, { $set: { reserved: 5 } })),
      ).rejects.toMatchObject({ code: 121 });
      await expect(
        ofOrg(org, () => Inventory.updateOne({ product: p.id }, { $inc: { quantity: -10 } })),
      ).rejects.toMatchObject({ code: 121 });
    });

    test('concurrent stock updates never oversell', async () => {
      const p = await newProduct();
      await stockIn(p.id, nyc.id, 10);
      const results = await Promise.all(
        Array.from({ length: 25 }, () =>
          admin.api.post('/api/v1/inventory/reserve').send({ productId: p.id, warehouseId: nyc.id, quantity: 1 }),
        ),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(10);
      expect(results.filter((r) => r.status === 409)).toHaveLength(15);
      expect(await levels(p.id)).toEqual({ NYC: { quantity: 10, reserved: 10 } });
    });
  });

  describe('orders', () => {
    test('placing an order reserves stock by warehouse priority and computes exact totals', async () => {
      const a = await newProduct('19.99');
      const b = await newProduct('0.10');
      await stockIn(a.id, nyc.id, 2);
      await stockIn(a.id, chi.id, 10);
      await stockIn(b.id, nyc.id, 50);

      const res = await placeOrder(customer.api, [
        { productId: a.id, quantity: 3 },
        { productId: b.id, quantity: 3 },
      ]);
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ status: 'pending', subtotal: '60.27', total: '60.27', itemCount: 6 });
      // 3 units of A do not fit NYC (2), so the line is reserved in the next warehouse that can serve it.
      expect(await levels(a.id)).toEqual({ NYC: { quantity: 2, reserved: 0 }, CHI: { quantity: 10, reserved: 3 } });
      expect(await levels(b.id)).toEqual({ NYC: { quantity: 50, reserved: 3 } });
    });

    test('lifecycle: confirm → ship deducts stock → deliver; invalid transitions are rejected', async () => {
      const p = await newProduct('5.00');
      await stockIn(p.id, nyc.id, 10);
      const order = (await placeOrder(customer.api, [{ productId: p.id, quantity: 4 }])).body.data;

      expect((await customer.api.patch(`/api/v1/orders/${order.id}/status`).send({ status: 'confirmed' })).status).toBe(
        403,
      );
      expect((await admin.api.patch(`/api/v1/orders/${order.id}/status`).send({ status: 'delivered' })).status).toBe(
        409,
      );
      expect((await admin.api.patch(`/api/v1/orders/${order.id}/status`).send({ status: 'confirmed' })).status).toBe(
        200,
      );
      expect(
        (await admin.api.patch(`/api/v1/orders/${order.id}/status`).send({ status: 'shipped', note: 'UPS' })).status,
      ).toBe(200);
      expect(await levels(p.id)).toEqual({ NYC: { quantity: 6, reserved: 0 } });
      expect((await admin.api.post(`/api/v1/orders/${order.id}/cancel`).send({})).status).toBe(409);
      const delivered = await admin.api.patch(`/api/v1/orders/${order.id}/status`).send({ status: 'delivered' });
      expect(delivered.body.data.status).toBe('delivered');

      const history = await customer.api.get(`/api/v1/orders/${order.id}/history`);
      expect(history.body.data.statusHistory.map((s) => s.to)).toEqual([
        'pending',
        'confirmed',
        'shipped',
        'delivered',
      ]);
      expect(history.body.data.stockMovements).toEqual([]); // customers do not see warehouse internals
      const internal = await admin.api.get(`/api/v1/orders/${order.id}/history`);
      expect(internal.body.data.stockMovements.map((m) => m.type)).toEqual(['reserve', 'stock_out']);
    });

    test('cancelling releases the reservation', async () => {
      const p = await newProduct();
      await stockIn(p.id, nyc.id, 5);
      const order = (await placeOrder(customer.api, [{ productId: p.id, quantity: 5 }])).body.data;
      expect(await levels(p.id)).toEqual({ NYC: { quantity: 5, reserved: 5 } });
      const res = await customer.api.post(`/api/v1/orders/${order.id}/cancel`).send({ reason: 'Changed my mind' });
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('cancelled');
      expect(await levels(p.id)).toEqual({ NYC: { quantity: 5, reserved: 0 } });
    });

    test('customers only see their own orders', async () => {
      const other = await h.actor({ organization: org, role: 'customer' });
      const p = await newProduct();
      await stockIn(p.id, nyc.id, 5);
      const mine = (await placeOrder(customer.api, [{ productId: p.id, quantity: 1 }])).body.data;
      expect((await other.api.get(`/api/v1/orders/${mine.id}`)).status).toBe(404);
      const list = await other.api.get('/api/v1/orders');
      expect(list.body.data).toHaveLength(0);
      expect((await admin.api.get(`/api/v1/orders/${mine.id}`)).status).toBe(200);
    });

    test('a failure in any line rolls back the whole order (transaction)', async () => {
      const ok = await newProduct();
      const scarce = await newProduct();
      await stockIn(ok.id, nyc.id, 10);
      await stockIn(scarce.id, nyc.id, 1);
      const before = await ofOrg(org, () => Order.countDocuments());

      const res = await placeOrder(customer.api, [
        { productId: ok.id, quantity: 2 },
        { productId: scarce.id, quantity: 2 },
      ]);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INSUFFICIENT_STOCK');
      expect(await ofOrg(org, () => Order.countDocuments())).toBe(before);
      expect(await levels(ok.id)).toEqual({ NYC: { quantity: 10, reserved: 0 } });
      expect(await ofOrg(org, () => StockMovement.countDocuments({ product: ok.id, type: 'reserve' }))).toBe(0);
    });

    test('a failure after the stock writes (e.g. audit log) also rolls back everything', async () => {
      const p = await newProduct();
      await stockIn(p.id, nyc.id, 3);
      const principal = await buildPrincipal(customer.user._id, org._id);
      const spy = jest.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('audit store unavailable'));
      await expect(
        ofOrg(org, () => orderService.create(principal, { items: [{ productId: p.id, quantity: 1 }] })),
      ).rejects.toThrow();
      spy.mockRestore();
      expect(await levels(p.id)).toEqual({ NYC: { quantity: 3, reserved: 0 } });
    });

    test('Idempotency-Key: duplicate submissions create exactly one order', async () => {
      const p = await newProduct();
      await stockIn(p.id, nyc.id, 10);
      const key = h.unique('checkout');
      const first = await placeOrder(customer.api, [{ productId: p.id, quantity: 2 }], key);
      const replay = await placeOrder(customer.api, [{ productId: p.id, quantity: 2 }], key);
      expect(first.status).toBe(201);
      expect(replay.status).toBe(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body.data.id).toBe(first.body.data.id);
      expect(await levels(p.id)).toEqual({ NYC: { quantity: 10, reserved: 2 } });

      const reused = await placeOrder(customer.api, [{ productId: p.id, quantity: 3 }], key);
      expect(reused.status).toBe(422);
      expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(
        (await customer.api.post('/api/v1/orders').send({ items: [{ productId: p.id, quantity: 1 }] })).body.code,
      ).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });

    test('Idempotency-Key: concurrent duplicates still create one order', async () => {
      const p = await newProduct();
      await stockIn(p.id, nyc.id, 10);
      const key = h.unique('double-click');
      const results = await Promise.all(
        Array.from({ length: 5 }, () => placeOrder(customer.api, [{ productId: p.id, quantity: 1 }], key)),
      );
      const created = results.filter((r) => r.status === 201);
      expect(created.length).toBeGreaterThanOrEqual(1);
      expect(new Set(created.map((r) => r.body.data.id)).size).toBe(1);
      results.filter((r) => r.status !== 201).forEach((r) => expect(r.body.code).toBe('IDEMPOTENCY_IN_PROGRESS'));
      expect(await levels(p.id)).toEqual({ NYC: { quantity: 10, reserved: 1 } });
    });

    test('concurrent orders for the last units never oversell', async () => {
      const p = await newProduct();
      await stockIn(p.id, nyc.id, 3);
      await stockIn(p.id, chi.id, 2);
      const buyers = await Promise.all(
        Array.from({ length: 4 }, () => h.actor({ organization: org, role: 'customer' })),
      );
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) => placeOrder(buyers[i % 4].api, [{ productId: p.id, quantity: 1 }])),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(5);
      results.filter((r) => r.status !== 201).forEach((r) => expect(r.body.code).toBe('INSUFFICIENT_STOCK'));
      expect(await levels(p.id)).toEqual({ NYC: { quantity: 3, reserved: 3 }, CHI: { quantity: 2, reserved: 2 } });
    });
  });
});
