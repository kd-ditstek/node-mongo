'use strict';

const request = require('supertest');
const { createApp } = require('../../src/app');
const env = require('../../src/config/env');
const models = require('../../src/database/models');
const { connect, mongoose } = require('../../src/database/connection');
const redis = require('../../src/services/redis');
const password = require('../../src/services/password');
const mailer = require('../../src/services/mailer');
const seedRoles = require('../../src/database/seeders/01-system-roles');
const { closeResources } = require('../../src/lifecycle');
const { registerSubscribers } = require('../../src/events/subscribers');
const { runWithTenant, runAsSystem } = require('../../src/utils/tenant-context');

const PASSWORD = 'Password@123';
let app;
let sequence = 0;

function getApp() {
  registerSubscribers();
  app ??= createApp();
  return app;
}

/** Deletes keys of the test prefixes only (never FLUSHDB: the Redis server may be shared). */
async function clearRedis() {
  const client = redis.getClient();
  for (const pattern of [`${env.REDIS_KEY_PREFIX}*`, `${env.QUEUE_PREFIX}:*`]) {
    let cursor = '0';
    do {
      const [next, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
      cursor = next;
      if (keys.length) await client.del(...keys);
    } while (cursor !== '0');
  }
}

/** Empties every collection (raw driver, bypassing model hooks), re-seeds system roles, clears Redis. */
async function resetDatabase() {
  if (mongoose.connection.readyState !== 1) await connect();
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.filter((c) => !c.collectionName.startsWith('_')).map((c) => c.deleteMany({})));
  await seedRoles.up({ models });
  await clearRedis();
}

/** In-memory email transport capturing sent messages. */
function fakeMailer() {
  const sent = [];
  mailer.setTransport({
    sendMail: async (msg) => {
      sent.push(msg);
      return { messageId: `<test-${sent.length}@local>` };
    },
  });
  return sent;
}

const unique = (prefix) => `${prefix}-${Date.now().toString(36)}-${(sequence += 1)}`;

async function createOrganization(overrides = {}) {
  const slug = overrides.slug || unique('org');
  return models.Organization.create({ name: `Org ${slug}`, slug, status: 'active', ...overrides });
}

const roleBySlug = (slug) => runAsSystem(() => models.Role.findOne({ organizationId: null, slug }));

/** Creates an active user, optionally a member of `organization` with the given system role(s). */
async function createUser({
  organization,
  role = 'customer',
  roles,
  status = 'active',
  email,
  membershipStatus = 'active',
  ...rest
} = {}) {
  const user = await models.User.create({
    firstName: 'Test',
    lastName: role,
    email: email || `${unique(role)}@example.test`,
    passwordHash: await password.hash(PASSWORD),
    status,
    emailVerifiedAt: new Date(),
    passwordChangedAt: new Date(Date.now() - 5000),
    defaultOrganization: organization?._id ?? null,
    ...rest,
  });
  if (organization) {
    const roleIds = [];
    for (const slug of roles || [role]) roleIds.push((await roleBySlug(slug))._id);
    await runWithTenant(organization._id, () =>
      models.Membership.create({ user: user._id, roles: roleIds, status: membershipStatus }),
    );
  }
  return user;
}

async function login(email, pwd = PASSWORD, extra = {}) {
  const res = await request(getApp())
    .post('/api/v1/auth/login')
    .send({ email, password: pwd, ...extra });
  if (res.status !== 200) throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data.tokens;
}

/** Thin wrapper around supertest that always sends the bearer token (and optional headers). */
function authed(token, headers = {}) {
  const agent = request(getApp());
  const wrap = (method) => (url) => {
    let req = agent[method](url).set('Authorization', `Bearer ${token}`);
    for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
    return req;
  };
  return { get: wrap('get'), post: wrap('post'), put: wrap('put'), patch: wrap('patch'), delete: wrap('delete') };
}

/** Creates a user (and membership) and returns { user, tokens, token, api } with an authenticated agent. */
async function actor(options = {}) {
  const user = await createUser(options);
  const tokens = await login(user.email);
  return { user, tokens, token: tokens.accessToken, api: authed(tokens.accessToken, options.headers) };
}

/** Creates a warehouse in the organization. */
function createWarehouse(organization, overrides = {}) {
  return runWithTenant(organization._id, () =>
    models.Warehouse.create({
      code: unique('WH')
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, ''),
      name: 'Test warehouse',
      priority: 10,
      ...overrides,
    }),
  );
}

/** Creates a product with `quantity` units in a warehouse (created when not given). */
async function createProduct(
  organization,
  { quantity = 10, price = '10.00', warehouse, lowStockThreshold = 2, ...rest } = {},
) {
  const wh = warehouse || (await createWarehouse(organization));
  return runWithTenant(organization._id, async () => {
    const product = await models.Product.create({ sku: unique('SKU'), name: 'Test product', price, ...rest });
    if (quantity !== null) {
      await models.Inventory.create({ product: product._id, warehouse: wh._id, quantity, lowStockThreshold });
    }
    product.warehouse = wh;
    return product;
  });
}

const stockOf = (organization, productId) =>
  runWithTenant(organization._id, () => models.Inventory.find({ product: productId }).lean());

/** Polls until fn returns a truthy value (for asynchronous background work). */
async function waitFor(fn, { timeout = 10_000, interval = 50 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, interval));
  }
}

module.exports = {
  PASSWORD,
  request: () => request(getApp()),
  getApp,
  resetDatabase,
  clearRedis,
  fakeMailer,
  unique,
  createOrganization,
  createUser,
  roleBySlug,
  login,
  actor,
  authed,
  createWarehouse,
  createProduct,
  stockOf,
  waitFor,
  closeResources,
  runWithTenant,
  runAsSystem,
  models,
};
