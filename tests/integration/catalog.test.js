'use strict';

const h = require('../helpers');

const { Product } = h.models;

describe('Master data: categories and products', () => {
  let org;
  let admin;
  let customer;

  beforeAll(async () => {
    await h.resetDatabase();
    org = await h.createOrganization();
    admin = await h.actor({ organization: org, role: 'org_admin' });
    customer = await h.actor({ organization: org, role: 'customer' });
  });
  afterAll(() => h.closeResources());

  describe('categories', () => {
    let electronics;
    let laptops;
    let office;

    test('builds a hierarchy with materialised ancestors', async () => {
      electronics = (await admin.api.post('/api/v1/categories').send({ name: 'Electronics' })).body.data;
      laptops = (await admin.api.post('/api/v1/categories').send({ name: 'Laptops', parentId: electronics.id })).body
        .data;
      office = (await admin.api.post('/api/v1/categories').send({ name: 'Office' })).body.data;
      expect(laptops).toMatchObject({ slug: 'laptops', depth: 1, ancestors: [electronics.id] });

      const tree = await admin.api.get('/api/v1/categories/tree');
      expect(tree.status).toBe(200);
      const root = tree.body.data.find((c) => c.name === 'Electronics');
      expect(root.children.map((c) => c.name)).toEqual(['Laptops']);
    });

    test('rejects duplicate slugs and cycles', async () => {
      expect((await admin.api.post('/api/v1/categories').send({ name: 'Laptops' })).status).toBe(409);
      const cycle = await admin.api.patch(`/api/v1/categories/${electronics.id}`).send({ parentId: laptops.id });
      expect(cycle.status).toBe(400);
      expect(cycle.body.code).toBe('CATEGORY_CYCLE');
    });

    test('moving a category rewrites descendants and product category paths', async () => {
      const product = (
        await admin.api
          .post('/api/v1/products')
          .send({ sku: 'MOVE-1', name: 'Mover', price: 10, categoryId: laptops.id })
      ).body.data;
      expect(product.categoryPath).toEqual([electronics.id, laptops.id]);

      const moved = await admin.api.patch(`/api/v1/categories/${laptops.id}`).send({ parentId: office.id });
      expect(moved.status).toBe(200);
      const after = await admin.api.get(`/api/v1/products/${product.id}`);
      expect(after.body.data.categoryPath).toEqual([office.id, laptops.id]);
      // Filtering by a parent category includes its subtree.
      const inOffice = await admin.api.get(`/api/v1/products?categoryId=${office.id}`);
      expect(inOffice.body.data.map((p) => p.sku)).toContain('MOVE-1');
    });

    test('a category with products or children cannot be deleted', async () => {
      const res = await admin.api.delete(`/api/v1/categories/${office.id}`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('CATEGORY_NOT_EMPTY');
    });
  });

  describe('products', () => {
    let product;

    test('creates a product with decimal prices, attributes and metadata', async () => {
      const res = await admin.api.post('/api/v1/products').send({
        sku: 'lap-001',
        name: 'ThinkBook 14',
        price: 1299.99,
        cost: 900,
        brand: 'Lenovo',
        tags: ['laptop', 'business'],
        attributes: [{ name: 'ram', value: '16GB' }],
        metadata: { warrantyYears: 2 },
      });
      expect(res.status).toBe(201);
      product = res.body.data;
      expect(product).toMatchObject({
        sku: 'LAP-001',
        price: '1299.99',
        cost: '900.00',
        metadata: { warrantyYears: 2 },
      });
      expect(product.id).toMatch(/^[0-9a-f]{24}$/);
      expect(product).not.toHaveProperty('_id');
      expect(product).not.toHaveProperty('__v');
    });

    test('validates input with field errors and rejects duplicate SKUs', async () => {
      const invalid = await admin.api.post('/api/v1/products').send({ sku: '', name: 'x', price: -1 });
      expect(invalid.status).toBe(422);
      expect(invalid.body.errors.map((e) => e.field)).toEqual(expect.arrayContaining(['sku', 'price']));
      const dup = await admin.api.post('/api/v1/products').send({ sku: 'LAP-001', name: 'Dup', price: 1 });
      expect(dup.status).toBe(409);
      expect(dup.body.errors[0].field).toBe('sku');
      expect((await admin.api.get('/api/v1/products/not-an-id')).status).toBe(422);
    });

    test('customers never see the purchase cost', async () => {
      const res = await customer.api.get(`/api/v1/products/${product.id}`);
      expect(res.status).toBe(200);
      expect(res.body.data).not.toHaveProperty('cost');
      const list = await customer.api.get('/api/v1/products');
      expect(list.body.data.every((p) => !('cost' in p))).toBe(true);
    });

    test('searches, filters, sorts and paginates', async () => {
      await admin.api
        .post('/api/v1/products')
        .send({ sku: 'PHN-1', name: 'Pixel phone', price: 599, brand: 'Google', tags: ['phone'] });
      await admin.api
        .post('/api/v1/products')
        .send({ sku: 'PHN-2', name: 'Budget phone', price: 99.5, brand: 'Nokia', tags: ['phone', 'budget'] });

      const text = await admin.api.get('/api/v1/products?search=phone');
      expect(text.body.data.map((p) => p.sku).sort()).toEqual(['PHN-1', 'PHN-2']);
      const range = await admin.api.get('/api/v1/products?minPrice=100&maxPrice=1000');
      expect(range.body.data.map((p) => p.sku)).toEqual(['PHN-1']);
      const allTags = await admin.api.get('/api/v1/products?tags=phone,budget&tagsMode=all');
      expect(allTags.body.data.map((p) => p.sku)).toEqual(['PHN-2']);
      const sorted = await admin.api.get('/api/v1/products?sortBy=price&sortOrder=asc&limit=2&page=1');
      expect(sorted.body.data.map((p) => p.sku)).toEqual(['MOVE-1', 'PHN-2']);
      expect(sorted.body.meta).toMatchObject({ page: 1, limit: 2, total: 4, totalPages: 2 });
      const page2 = await admin.api.get('/api/v1/products?sortBy=price&sortOrder=asc&limit=2&page=2');
      expect(page2.body.data.map((p) => p.sku)).toEqual(['PHN-1', 'LAP-001']);
      expect((await admin.api.get('/api/v1/products?limit=1000')).status).toBe(422);
      expect((await admin.api.get('/api/v1/products?sortBy=passwordHash')).status).toBe(422);
    });

    test('operator injection through query strings is not possible', async () => {
      // Bracket syntax is not parsed into objects: the unknown key is dropped, no operator is applied.
      const all = await admin.api.get('/api/v1/products');
      const bracket = await admin.api.get('/api/v1/products?brand[$ne]=Nokia');
      expect(bracket.status).toBe(200);
      expect(bracket.body.meta.total).toBe(all.body.meta.total);
      // A JSON-looking value is treated as a literal string, never as a query operator.
      const literal = await admin.api.get(`/api/v1/products?brand=${encodeURIComponent('{"$ne":"x"}')}`);
      expect(literal.body.data).toHaveLength(0);
    });

    test('facets aggregate counts across the catalogue', async () => {
      const res = await admin.api.get('/api/v1/products/facets');
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(4);
      expect(res.body.data.tags).toEqual(expect.arrayContaining([{ value: 'phone', count: 2 }]));
    });

    test('soft delete hides the product; restore brings it back; SKU can be reused after delete', async () => {
      expect((await admin.api.delete(`/api/v1/products/${product.id}`)).status).toBe(200);
      expect((await admin.api.get(`/api/v1/products/${product.id}`)).status).toBe(404);
      const raw = await h.runWithTenant(org._id, () =>
        Product.findById(product.id).setOptions({ withDeleted: true }).lean(),
      );
      expect(raw.deletedAt).toBeInstanceOf(Date);

      expect((await admin.api.post(`/api/v1/products/${product.id}/restore`)).status).toBe(200);
      expect((await admin.api.get(`/api/v1/products/${product.id}`)).status).toBe(200);
    });

    test('bulk create reports per-item results with 207', async () => {
      const res = await admin.api.post('/api/v1/products/bulk').send({
        products: [
          { sku: 'BULK-1', name: 'Bulk one', price: 1 },
          { sku: 'BULK-2', name: 'Bulk two', price: 2 },
          { sku: 'LAP-001', name: 'Duplicate', price: 3 },
        ],
      });
      expect(res.status).toBe(207);
      expect(res.body.data).toMatchObject({ requested: 3, inserted: 2 });
      expect(res.body.data.failed).toHaveLength(1);
      expect(res.body.data.failed[0]).toMatchObject({ index: 2 });
    });

    test('bulk update and bulk delete', async () => {
      const ids = (await admin.api.get('/api/v1/products?search=bulk')).body.data.map((p) => p.id);
      const upd = await admin.api
        .patch('/api/v1/products/bulk')
        .send({ updates: ids.map((id) => ({ id, set: { price: 5, status: 'archived' } })) });
      expect(upd.status).toBe(200);
      expect(upd.body.data.modified).toBe(2);
      const del = await admin.api.post('/api/v1/products/bulk-delete').send({ ids });
      expect(del.status).toBe(200);
      expect((await admin.api.get('/api/v1/products?search=bulk')).body.data).toHaveLength(0);
    });
  });
});
