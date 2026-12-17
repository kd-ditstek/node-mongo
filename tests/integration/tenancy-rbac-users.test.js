'use strict';

const h = require('../helpers');
const { runWithTenant, runAsSystem } = require('../../src/utils/tenant-context');

const { Product, Membership, Role, AuditLog } = h.models;

describe('Multi-tenancy, RBAC and user management', () => {
  let acme;
  let globex;
  let acmeAdmin;
  let globexAdmin;
  let acmeProduct;
  let globexProduct;

  beforeAll(async () => {
    await h.resetDatabase();
    acme = await h.createOrganization({ slug: 'acme-t' });
    globex = await h.createOrganization({ slug: 'globex-t' });
    acmeAdmin = await h.actor({ organization: acme, role: 'org_admin' });
    globexAdmin = await h.actor({ organization: globex, role: 'org_admin' });
    acmeProduct = await h.createProduct(acme, { name: 'Acme widget' });
    globexProduct = await h.createProduct(globex, { name: 'Globex gadget' });
  });
  afterAll(() => h.closeResources());

  describe('tenant isolation', () => {
    test('lists only contain the caller organization data', async () => {
      const res = await acmeAdmin.api.get('/api/v1/products');
      expect(res.status).toBe(200);
      expect(res.body.data.map((p) => p.id)).toEqual([String(acmeProduct._id)]);
      expect(res.body.meta.total).toBe(1);
    });

    test('another tenant record behaves as if it does not exist (read, update, delete)', async () => {
      const id = String(globexProduct._id);
      expect((await acmeAdmin.api.get(`/api/v1/products/${id}`)).status).toBe(404);
      expect((await acmeAdmin.api.patch(`/api/v1/products/${id}`).send({ name: 'hacked' })).status).toBe(404);
      expect((await acmeAdmin.api.delete(`/api/v1/products/${id}`)).status).toBe(404);
      const untouched = await runWithTenant(globex._id, () => Product.findById(id).lean());
      expect(untouched.name).toBe('Globex gadget');
      expect(untouched.deletedAt).toBeNull();
    });

    test('a body-supplied organizationId cannot move data into another tenant', async () => {
      const res = await acmeAdmin.api
        .post('/api/v1/products')
        .send({ sku: 'INJECT-1', name: 'Injected', price: 5, organizationId: String(globex._id) });
      expect([201, 422]).toContain(res.status);
      const inGlobex = await runWithTenant(globex._id, () => Product.exists({ sku: 'INJECT-1' }));
      expect(inGlobex).toBeNull();
    });

    test('X-Organization-Id for an organization the user does not belong to is rejected', async () => {
      const res = await acmeAdmin.api.get('/api/v1/products').set('X-Organization-Id', String(globex._id));
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('NOT_A_MEMBER');
    });

    test('a user in several organizations switches context with the header', async () => {
      const both = await h.createUser({ organization: acme, role: 'manager' });
      await runWithTenant(globex._id, async () =>
        Membership.create({ user: both._id, roles: [(await h.roleBySlug('employee'))._id] }),
      );
      const { accessToken } = await h.login(both.email);
      const inAcme = await h.authed(accessToken).get('/api/v1/products');
      const inGlobex = await h.authed(accessToken, { 'X-Organization-Id': String(globex._id) }).get('/api/v1/products');
      expect(inAcme.body.data.map((p) => p.name)).toEqual(expect.arrayContaining(['Acme widget']));
      expect(inAcme.body.data.map((p) => p.name)).not.toContain('Globex gadget');
      expect(inGlobex.body.data.map((p) => p.name)).toEqual(['Globex gadget']);
      // Permissions follow the membership of the active organization.
      const create = await h
        .authed(accessToken, { 'X-Organization-Id': String(globex._id) })
        .post('/api/v1/products')
        .send({ sku: 'EMP-1', name: 'x', price: 1 });
      expect(create.status).toBe(403);
    });

    test('super admins may target any organization explicitly', async () => {
      const root = await h.actor({ isSuperAdmin: true });
      const res = await root.api.get('/api/v1/products').set('X-Organization-Id', String(globex._id));
      expect(res.status).toBe(200);
      expect(res.body.data.map((p) => p.name)).toEqual(['Globex gadget']);
    });

    test('suspended organizations are inaccessible to their members', async () => {
      const org = await h.createOrganization({ status: 'suspended' });
      const member = await h.createUser({ organization: org, role: 'org_admin' });
      const res = await h
        .request()
        .post('/api/v1/auth/login')
        .send({ email: member.email, password: h.PASSWORD, organizationId: String(org._id) });
      expect(res.status).toBe(403);
    });

    test('the data layer fails closed without a tenant and blocks cross-tenant writes', async () => {
      await expect(Product.find({})).rejects.toMatchObject({ code: 'ORGANIZATION_CONTEXT_REQUIRED' });
      await expect(Product.countDocuments()).rejects.toMatchObject({ statusCode: 400 });
      await expect(Product.aggregate([{ $match: {} }])).rejects.toMatchObject({
        code: 'ORGANIZATION_CONTEXT_REQUIRED',
      });
      await expect(
        runWithTenant(acme._id, () => Product.create({ organizationId: globex._id, sku: 'X-1', name: 'x', price: 1 })),
      ).rejects.toMatchObject({ code: 'CROSS_TENANT_WRITE' });
      const acmeCount = await runWithTenant(acme._id, () => Product.countDocuments());
      const res = await runWithTenant(acme._id, () => Product.updateMany({}, { $set: { brand: 'Acme' } }));
      expect(res.modifiedCount).toBe(acmeCount);
      expect(await runAsSystem(() => Product.countDocuments({ brand: 'Acme' }))).toBe(acmeCount);
      expect(await runAsSystem(() => Product.countDocuments({ organizationId: globex._id, brand: 'Acme' }))).toBe(0);
    });
  });

  describe('role-based access control', () => {
    test('each system role sees exactly its allowed operations', async () => {
      const customer = await h.actor({ organization: acme, role: 'customer' });
      const employee = await h.actor({ organization: acme, role: 'employee' });
      const manager = await h.actor({ organization: acme, role: 'manager' });

      expect((await customer.api.get('/api/v1/products')).status).toBe(200);
      expect((await customer.api.post('/api/v1/products').send({ sku: 'C-1', name: 'x', price: 1 })).status).toBe(403);
      expect((await customer.api.get('/api/v1/users')).status).toBe(403);
      expect((await customer.api.get('/api/v1/audit-logs')).status).toBe(403);
      expect((await employee.api.get('/api/v1/inventory')).status).toBe(200);
      expect((await employee.api.post('/api/v1/warehouses').send({ code: 'E1', name: 'x' })).status).toBe(403);
      expect((await manager.api.post('/api/v1/products').send({ sku: 'M-1', name: 'x', price: 1 })).status).toBe(201);
      expect(
        (await manager.api.post('/api/v1/roles').send({ name: 'Nope', slug: 'nope', permissions: ['products:read'] }))
          .status,
      ).toBe(403);
      expect((await manager.api.get('/api/v1/webhooks')).status).toBe(403);

      const denied = await customer.api.get('/api/v1/users');
      expect(denied.body).toMatchObject({ success: false, code: 'FORBIDDEN', requestId: expect.any(String) });
    });

    test('custom roles grant their permissions; platform permissions cannot be granted', async () => {
      const created = await acmeAdmin.api
        .post('/api/v1/roles')
        .send({ name: 'Auditor', slug: 'auditor', permissions: ['audit:read', 'reports:read'] });
      expect(created.status).toBe(201);
      const platform = await acmeAdmin.api
        .post('/api/v1/roles')
        .send({ name: 'Root', slug: 'root', permissions: ['organizations:manage'] });
      expect(platform.status).toBeGreaterThanOrEqual(400);

      const auditor = await h.createUser({ organization: acme, role: 'customer' });
      const assign = await acmeAdmin.api
        .put(`/api/v1/users/${auditor._id}/roles`)
        .send({ roleIds: [created.body.data.id] });
      expect(assign.status).toBe(200);
      const { accessToken } = await h.login(auditor.email);
      expect((await h.authed(accessToken).get('/api/v1/audit-logs')).status).toBe(200);
      expect((await h.authed(accessToken).get('/api/v1/products')).status).toBe(403);

      // The role is invisible to other tenants.
      const globexRoles = await globexAdmin.api.get('/api/v1/roles');
      expect(globexRoles.body.data.map((r) => r.slug)).not.toContain('auditor');
      // In-use roles cannot be deleted; system roles never.
      expect((await acmeAdmin.api.delete(`/api/v1/roles/${created.body.data.id}`)).body.code).toBe('ROLE_IN_USE');
      const system = await runAsSystem(() => Role.findOne({ slug: 'manager', organizationId: null }));
      expect((await acmeAdmin.api.delete(`/api/v1/roles/${system._id}`)).status).toBe(403);
    });

    test('users cannot grant permissions they do not hold (privilege escalation guard)', async () => {
      const lead = await h.actor({ organization: acme, role: 'manager' });
      // Give the manager users:update via a custom role, but not roles:manage / org admin powers.
      const helper = await acmeAdmin.api
        .post('/api/v1/roles')
        .send({ name: 'Team lead', slug: 'team-lead', permissions: ['users:read', 'users:update'] });
      await acmeAdmin.api.put(`/api/v1/users/${lead.user._id}/roles`).send({
        roleIds: [helper.body.data.id, String((await h.roleBySlug('manager'))._id)],
      });
      const { accessToken } = await h.login(lead.user.email);
      const victim = await h.createUser({ organization: acme, role: 'customer' });
      const res = await h
        .authed(accessToken)
        .put(`/api/v1/users/${victim._id}/roles`)
        .send({ roleIds: [String((await h.roleBySlug('org_admin'))._id)] });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('PRIVILEGE_ESCALATION');
    });

    test('permission changes apply immediately to existing tokens', async () => {
      const user = await h.actor({ organization: acme, role: 'manager' });
      expect((await user.api.get('/api/v1/inventory')).status).toBe(200);
      await acmeAdmin.api
        .put(`/api/v1/users/${user.user._id}/roles`)
        .send({ roleIds: [String((await h.roleBySlug('customer'))._id)] });
      expect((await user.api.get('/api/v1/inventory')).status).toBe(403);
    });
  });

  describe('user management', () => {
    test('creates, lists, updates, deactivates and removes organization members', async () => {
      const managerRole = String((await h.roleBySlug('manager'))._id);
      const created = await acmeAdmin.api.post('/api/v1/users').send({
        email: 'New.Member@Example.test',
        firstName: 'New',
        lastName: 'Member',
        password: 'Str0ng!Pass',
        roleIds: [managerRole],
      });
      expect(created.status).toBe(201);
      expect(created.body.data).not.toHaveProperty('passwordHash');
      const id = created.body.data.id;

      const list = await acmeAdmin.api.get('/api/v1/users?search=new.member');
      expect(list.body.data.map((u) => u.email)).toEqual(['new.member@example.test']);
      expect(list.body.meta).toMatchObject({ page: 1, total: 1 });
      expect((await globexAdmin.api.get(`/api/v1/users/${id}`)).status).toBe(404);

      expect(
        (await acmeAdmin.api.patch(`/api/v1/users/${id}`).send({ firstName: 'Renamed' })).body.data.firstName,
      ).toBe('Renamed');

      const tokens = await h.login('new.member@example.test', 'Str0ng!Pass');
      expect((await acmeAdmin.api.patch(`/api/v1/users/${id}/status`).send({ status: 'inactive' })).status).toBe(200);
      expect((await h.authed(tokens.accessToken).get('/api/v1/products')).status).toBe(403);

      expect((await acmeAdmin.api.delete(`/api/v1/users/${id}`)).status).toBe(200);
      expect((await acmeAdmin.api.get(`/api/v1/users/${id}`)).status).toBe(404);
      const audit = await runWithTenant(acme._id, () => AuditLog.find({ entityId: id }).lean());
      expect(audit.length).toBeGreaterThan(0);
    });

    test('adding an existing account from another organization creates a membership only', async () => {
      const employeeRole = String((await h.roleBySlug('employee'))._id);
      const res = await acmeAdmin.api
        .post('/api/v1/users')
        .send({ email: globexAdmin.user.email, firstName: 'Ignored', lastName: 'Ignored', roleIds: [employeeRole] });
      expect(res.status).toBe(201);
      const memberships = await Membership.find({ user: globexAdmin.user._id }).setOptions({ skipTenant: true }).lean();
      expect(memberships).toHaveLength(2);
      expect(
        (
          await acmeAdmin.api
            .post('/api/v1/users')
            .send({ email: globexAdmin.user.email, firstName: 'a', lastName: 'b', roleIds: [employeeRole] })
        ).status,
      ).toBe(409);
    });

    test('admins cannot remove or deactivate themselves', async () => {
      expect((await acmeAdmin.api.delete(`/api/v1/users/${acmeAdmin.user._id}`)).status).toBe(400);
      expect(
        (await acmeAdmin.api.patch(`/api/v1/users/${acmeAdmin.user._id}/status`).send({ status: 'inactive' })).status,
      ).toBe(400);
    });
  });

  describe('organizations (platform)', () => {
    test('super admin creates an organization with its first admin; others cannot', async () => {
      const root = await h.actor({ isSuperAdmin: true });
      expect((await acmeAdmin.api.post('/api/v1/organizations').send({ name: 'Nope', slug: 'nope' })).status).toBe(403);
      const res = await root.api.post('/api/v1/organizations').send({
        name: 'Initech',
        slug: 'initech',
        admin: { email: 'boss@initech.test', firstName: 'Bill', lastName: 'Lumbergh' },
      });
      expect(res.status).toBe(201);
      expect(res.body.data.slug).toBe('initech');
      expect(res.body.data.admin.email).toBe('boss@initech.test');
      const password = res.body.data.temporaryPassword;
      expect(password).toBeTruthy();
      const tokens = await h.login('boss@initech.test', password);
      const me = await h.authed(tokens.accessToken).get('/api/v1/auth/me');
      expect(me.body.data.roles).toEqual(['org_admin']);
      expect((await root.api.post('/api/v1/organizations').send({ name: 'Dup', slug: 'initech' })).status).toBe(409);
    });

    test('org admins update settings of their own organization only', async () => {
      const res = await acmeAdmin.api
        .patch('/api/v1/organizations/current')
        .send({ settings: { currency: 'EUR', lowStockThreshold: 3 } });
      expect(res.status).toBe(200);
      expect(res.body.data.settings).toMatchObject({ currency: 'EUR', lowStockThreshold: 3, timezone: 'UTC' });
      expect(
        (await acmeAdmin.api.patch(`/api/v1/organizations/${globex._id}`).send({ name: 'x' })).status,
      ).toBeGreaterThanOrEqual(403);
      const list = await acmeAdmin.api.get('/api/v1/organizations');
      expect(list.body.data.map((o) => o.slug)).toEqual(['acme-t']);
    });
  });
});
