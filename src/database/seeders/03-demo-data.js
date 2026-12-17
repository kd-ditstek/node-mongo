'use strict';

const env = require('../../config/env');
const requestContext = require('../../utils/request-context');
const password = require('../../services/password');
const logger = require('../../utils/logger');
const { runAsSystem } = require('../../utils/tenant-context');
const { buildPrincipal } = require('../../modules/auth/auth-context.service');
const categories = require('../../modules/categories/category.service');
const products = require('../../modules/products/product.service');
const warehouses = require('../../modules/warehouses/warehouse.service');
const inventory = require('../../modules/inventory/inventory.service');
const orders = require('../../modules/orders/order.service');

/**
 * Demo data for local development and API exploration (never run in production):
 *   - organizations "Acme Retail" (acme) and "Globex Supplies" (globex)
 *   - one user per role in Acme, an admin in Globex (password: Password@123)
 *   - a category tree, products, three geo-located warehouses with stock, and sample orders
 * The catalogue/inventory/orders are created through the services, so the data obeys the same
 * rules (ledger entries, reservations, audit logs) as data created through the API.
 */
const DEMO_PASSWORD = 'Password@123';

const ACME_USERS = [
  { email: 'admin@acme.test', firstName: 'Alice', lastName: 'Admin', role: 'org_admin' },
  { email: 'manager@acme.test', firstName: 'Mark', lastName: 'Manager', role: 'manager' },
  { email: 'employee@acme.test', firstName: 'Emma', lastName: 'Employee', role: 'employee' },
  { email: 'customer@acme.test', firstName: 'Carl', lastName: 'Customer', role: 'customer' },
  { email: 'customer2@acme.test', firstName: 'Cora', lastName: 'Client', role: 'customer' },
];

const CATEGORY_TREE = [
  { name: 'Electronics', children: ['Laptops', 'Phones', 'Accessories'] },
  { name: 'Office', children: ['Furniture', 'Stationery'] },
];

const PRODUCTS = [
  {
    sku: 'LAP-PRO-14',
    name: 'ProBook 14 Laptop',
    category: 'Laptops',
    brand: 'Northwind',
    price: 1299.0,
    cost: 950.0,
    tags: ['laptop', 'business'],
    attributes: [
      { name: 'ram', value: '16GB' },
      { name: 'cpu', value: '8-core' },
    ],
  },
  {
    sku: 'LAP-AIR-13',
    name: 'AirLite 13 Ultrabook',
    category: 'Laptops',
    brand: 'Contoso',
    price: 999.0,
    cost: 720.0,
    tags: ['laptop', 'ultralight'],
    attributes: [{ name: 'ram', value: '8GB' }],
  },
  {
    sku: 'PHN-X1',
    name: 'Phone X1 128GB',
    category: 'Phones',
    brand: 'Contoso',
    price: 699.0,
    cost: 480.0,
    tags: ['phone', '5g'],
    attributes: [{ name: 'storage', value: '128GB' }],
  },
  {
    sku: 'PHN-LITE',
    name: 'Phone Lite 64GB',
    category: 'Phones',
    brand: 'Northwind',
    price: 299.0,
    cost: 190.0,
    tags: ['phone', 'budget'],
  },
  {
    sku: 'ACC-USB-C',
    name: 'USB-C Charger 65W',
    category: 'Accessories',
    brand: 'Volt',
    price: 39.99,
    cost: 18.5,
    tags: ['charger', 'usb-c'],
  },
  {
    sku: 'ACC-MOUSE',
    name: 'Wireless Mouse',
    category: 'Accessories',
    brand: 'Volt',
    price: 24.5,
    cost: 9.75,
    tags: ['mouse', 'wireless'],
  },
  {
    sku: 'ACC-HDPH',
    name: 'Noise-Cancelling Headphones',
    category: 'Accessories',
    brand: 'Sonora',
    price: 199.0,
    cost: 120.0,
    tags: ['audio', 'wireless'],
  },
  {
    sku: 'OFF-CHAIR',
    name: 'Ergonomic Office Chair',
    category: 'Furniture',
    brand: 'Sitwell',
    price: 349.0,
    cost: 210.0,
    tags: ['chair', 'ergonomic'],
  },
  {
    sku: 'OFF-DESK',
    name: 'Standing Desk 140cm',
    category: 'Furniture',
    brand: 'Sitwell',
    price: 549.0,
    cost: 330.0,
    tags: ['desk', 'standing'],
  },
  {
    sku: 'STA-NOTE',
    name: 'A5 Notebook (pack of 5)',
    category: 'Stationery',
    brand: 'Papyr',
    price: 12.9,
    cost: 4.2,
    tags: ['paper'],
  },
];

const WAREHOUSES = [
  {
    code: 'NYC-01',
    name: 'New York Fulfilment',
    location: { lng: -73.9857, lat: 40.7484 },
    priority: 10,
    address: { line1: '350 5th Ave', city: 'New York', state: 'NY', postalCode: '10118', country: 'US' },
  },
  {
    code: 'CHI-01',
    name: 'Chicago Hub',
    location: { lng: -87.6298, lat: 41.8781 },
    priority: 20,
    address: { line1: '233 S Wacker Dr', city: 'Chicago', state: 'IL', postalCode: '60606', country: 'US' },
  },
  {
    code: 'LAX-01',
    name: 'Los Angeles Depot',
    location: { lng: -118.2437, lat: 34.0522 },
    priority: 30,
    address: { line1: '200 N Spring St', city: 'Los Angeles', state: 'CA', postalCode: '90012', country: 'US' },
  },
];

/** Runs fn as `principal` inside the organization, like an authenticated API request would. */
const actAs = (principal, fn) =>
  requestContext.run(
    { requestId: 'seed', user: principal, organizationId: principal.organizationId, systemScope: false },
    async () => fn(),
  );

async function ensureUser(User, hash, { email, firstName, lastName }, orgId) {
  const existing = await User.findOne({ email });
  if (existing) return existing;
  return User.create({
    email,
    firstName,
    lastName,
    passwordHash: hash,
    status: 'active',
    emailVerifiedAt: new Date(),
    passwordChangedAt: new Date(),
    defaultOrganization: orgId,
  });
}

module.exports = {
  async up({ models }) {
    if (env.isProduction) {
      logger.warn('Demo data is never seeded in production');
      return;
    }
    const { Organization, Membership, User, Role } = models;
    const hash = await password.hash(DEMO_PASSWORD);

    const { acme, members } = await runAsSystem(async () => {
      if (await Organization.exists({ slug: 'acme' })) return {};
      const roles = new Map((await Role.find({ organizationId: null }).lean()).map((r) => [r.slug, r._id]));
      const acmeOrg = await Organization.create({
        name: 'Acme Retail',
        slug: 'acme',
        email: 'hello@acme.test',
        settings: { currency: 'USD', timezone: 'America/New_York', orderPrefix: 'ACME', lowStockThreshold: 5 },
      });
      const globexOrg = await Organization.create({
        name: 'Globex Supplies',
        slug: 'globex',
        email: 'hello@globex.test',
        settings: { currency: 'EUR', timezone: 'Europe/Berlin', orderPrefix: 'GLX' },
      });
      const out = {};
      for (const u of ACME_USERS) {
        const user = await ensureUser(User, hash, u, acmeOrg._id);
        await Membership.create({ organizationId: acmeOrg._id, user: user._id, roles: [roles.get(u.role)] });
        out[u.role === 'customer' && out.customer ? 'customer2' : u.role] = user;
      }
      const globexAdmin = await ensureUser(
        User,
        hash,
        { email: 'admin@globex.test', firstName: 'Greta', lastName: 'Globex' },
        globexOrg._id,
      );
      await Membership.create({
        organizationId: globexOrg._id,
        user: globexAdmin._id,
        roles: [roles.get('org_admin')],
      });
      return { acme: acmeOrg, members: { ...out, globexAdmin } };
    });
    if (!acme) {
      logger.info('Demo data already present, skipping');
      return;
    }

    const admin = await buildPrincipal(members.org_admin._id, acme._id);
    const customer = await buildPrincipal(members.customer._id, acme._id);
    const customer2 = await buildPrincipal(members.customer2._id, acme._id);

    await actAs(admin, async () => {
      const categoryIds = {};
      for (const root of CATEGORY_TREE) {
        const parent = await categories.create(admin, { name: root.name });
        categoryIds[root.name] = parent.id ?? String(parent._id);
        for (const child of root.children) {
          const c = await categories.create(admin, { name: child, parentId: categoryIds[root.name] });
          categoryIds[child] = c.id ?? String(c._id);
        }
      }

      const productIds = {};
      for (const { category, ...p } of PRODUCTS) {
        const created = await products.create(admin, {
          ...p,
          categoryId: categoryIds[category],
          metadata: { seeded: true },
        });
        productIds[p.sku] = created.id ?? String(created._id);
      }

      const warehouseIds = {};
      for (const w of WAREHOUSES) {
        const created = await warehouses.create(admin, w);
        warehouseIds[w.code] = created.id ?? String(created._id);
      }

      // Stock: plenty in NYC, some in Chicago, a couple of low-stock records to demo alerts.
      const stock = { 'NYC-01': 40, 'CHI-01': 15, 'LAX-01': 8 };
      for (const sku of Object.keys(productIds)) {
        for (const [code, qty] of Object.entries(stock)) {
          const quantity = sku === 'OFF-DESK' && code !== 'NYC-01' ? 3 : qty;
          await inventory.stockIn(admin, {
            productId: productIds[sku],
            warehouseId: warehouseIds[code],
            quantity,
            note: 'Initial stock (seed)',
          });
        }
      }

      // Sample orders through the real order workflow (reservations + ledger + audit).
      await actAs(customer, async () => {
        const o1 = await orders.create(customer, {
          items: [
            { productId: productIds['LAP-PRO-14'], quantity: 1 },
            { productId: productIds['ACC-MOUSE'], quantity: 2 },
          ],
        });
        const o2 = await orders.create(customer, { items: [{ productId: productIds['PHN-X1'], quantity: 1 }] });
        await actAs(admin, async () => {
          await orders.updateStatus(admin, o1.id ?? String(o1._id), 'confirmed', 'Payment received');
          await orders.updateStatus(admin, o1.id ?? String(o1._id), 'shipped', 'Handed to carrier');
          await orders.updateStatus(admin, o2.id ?? String(o2._id), 'confirmed');
        });
      });
      await actAs(customer2, async () => {
        const o3 = await orders.create(customer2, {
          items: [
            { productId: productIds['OFF-CHAIR'], quantity: 2 },
            { productId: productIds['STA-NOTE'], quantity: 3 },
          ],
        });
        await actAs(admin, () => orders.cancel(admin, o3.id ?? String(o3._id), 'Customer changed their mind'));
        await orders.create(customer2, { items: [{ productId: productIds['ACC-HDPH'], quantity: 1 }] });
      });
    });

    logger.info(
      {
        organizations: ['acme', 'globex'],
        users: [...ACME_USERS.map((u) => u.email), 'admin@globex.test'],
        password: DEMO_PASSWORD,
      },
      'Demo data seeded',
    );
  },
};
