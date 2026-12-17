'use strict';

const h = require('../helpers');
const { getQueue, QUEUES } = require('../../src/queues');

const { RefreshToken, User, Notification, AuditLog, UserToken } = h.models;

/** Reads the raw token handed to the email job (it is never stored in MongoDB). */
async function tokenFromEmailJob(userId, template) {
  const notification = await Notification.findOne({ user: userId, template, channel: 'email' }).sort({ _id: -1 });
  const job = await getQueue(QUEUES.EMAIL).getJob(`notification-${notification._id}`);
  return { notification, token: job.data.data.token };
}

const register = (body) =>
  h
    .request()
    .post('/api/v1/auth/register')
    .send({ firstName: 'Reg', lastName: 'User', password: 'Str0ng!Pass', organizationSlug: 'auth-shop', ...body });

describe('Authentication', () => {
  let org;

  beforeAll(async () => {
    await h.resetDatabase();
    org = await h.createOrganization({ slug: 'auth-shop' });
  });
  afterAll(() => h.closeResources());

  describe('registration', () => {
    test('registers a customer, hashes the password and assigns the customer role', async () => {
      const res = await register({ email: 'Reg.User@Example.test' });
      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.user.email).toBe('reg.user@example.test');
      expect(res.body.data.user).not.toHaveProperty('passwordHash');

      const stored = await User.findOne({ email: 'reg.user@example.test' }).select('+passwordHash');
      expect(stored.passwordHash).toMatch(/^\$argon2id\$/);

      const tokens = await h.login('reg.user@example.test', 'Str0ng!Pass');
      const me = await h.authed(tokens.accessToken).get('/api/v1/auth/me');
      expect(me.body.data.roles).toEqual(['customer']);
      expect(me.body.data.activeOrganization).toBe(String(org._id));
      expect(me.body.data.permissions).toContain('orders:create');
      expect(me.body.data).not.toHaveProperty('passwordHash');
      expect(me.body.data).not.toHaveProperty('failedLoginAttempts');
    });

    test('rejects duplicate emails, weak passwords and unknown organizations', async () => {
      expect((await register({ email: 'reg.user@example.test' })).status).toBe(409);
      const weak = await register({ email: 'weak@example.test', password: 'password' });
      expect(weak.status).toBe(422);
      expect(weak.body.errors.map((e) => e.field)).toContain('password');
      expect((await register({ email: 'x@example.test', organizationSlug: 'nope' })).status).toBe(404);
    });

    test('email verification: pending account cannot log in until verified; token is single-use', async () => {
      const authService = require('../../src/modules/auth/auth.service');
      const { user } = await authService.register(
        {
          firstName: 'Pen',
          lastName: 'Ding',
          email: 'pending@example.test',
          password: 'Str0ng!Pass',
          organizationSlug: 'auth-shop',
        },
        {},
        { requireVerification: true },
      );
      expect(user.status).toBe('pending');

      const blocked = await h
        .request()
        .post('/api/v1/auth/login')
        .send({ email: 'pending@example.test', password: 'Str0ng!Pass' });
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('EMAIL_NOT_VERIFIED');

      const { notification, token } = await h.waitFor(() =>
        tokenFromEmailJob(user.id, 'email_verification').catch(() => null),
      );
      expect(notification.body).not.toContain(token); // the secret is never persisted
      expect(notification.data).toBeNull();
      const stored = await UserToken.find({ user: user.id }).lean();
      expect(stored.every((t) => t.tokenHash !== token)).toBe(true);

      expect((await h.request().post('/api/v1/auth/verify-email').send({ token })).status).toBe(200);
      const reused = await h.request().post('/api/v1/auth/verify-email').send({ token });
      expect(reused.status).toBe(400);
      expect(reused.body.code).toBe('INVALID_TOKEN');
      await h.login('pending@example.test', 'Str0ng!Pass');
    });
  });

  describe('login', () => {
    test('returns tokens and profile; wrong credentials give one generic error', async () => {
      const user = await h.createUser({ organization: org, role: 'manager' });
      const ok = await h.request().post('/api/v1/auth/login').send({ email: user.email, password: h.PASSWORD });
      expect(ok.status).toBe(200);
      expect(ok.body.data.tokens).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
      expect(ok.body.data.user.permissions).toContain('products:manage');

      const wrongPw = await h.request().post('/api/v1/auth/login').send({ email: user.email, password: 'Wrong!Pass1' });
      const noUser = await h
        .request()
        .post('/api/v1/auth/login')
        .send({ email: 'ghost@example.test', password: 'Wrong!Pass1' });
      expect(wrongPw.status).toBe(401);
      expect(noUser.status).toBe(401);
      expect(wrongPw.body.message).toBe(noUser.body.message); // no user enumeration
      expect(
        await AuditLog.countDocuments({ action: 'auth.login_failed' }).setOptions({ skipTenant: true }),
      ).toBeGreaterThan(0);
    });

    test('locks the account after repeated failures', async () => {
      const user = await h.createUser({ organization: org });
      for (let i = 0; i < 5; i += 1) {
        await h.request().post('/api/v1/auth/login').send({ email: user.email, password: 'Wrong!Pass1' });
      }
      const locked = await h.request().post('/api/v1/auth/login').send({ email: user.email, password: h.PASSWORD });
      expect(locked.status).toBe(423);
      expect(locked.body.code).toBe('ACCOUNT_LOCKED');
    });

    test('deactivated accounts cannot log in', async () => {
      const user = await h.createUser({ organization: org, status: 'inactive' });
      const res = await h.request().post('/api/v1/auth/login').send({ email: user.email, password: h.PASSWORD });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ACCOUNT_DISABLED');
    });
  });

  describe('protected routes', () => {
    test('require a valid bearer token', async () => {
      expect((await h.request().get('/api/v1/auth/me')).status).toBe(401);
      const bad = await h.request().get('/api/v1/auth/me').set('Authorization', 'Bearer not.a.jwt');
      expect(bad.status).toBe(401);
      expect(bad.body).toMatchObject({ success: false, requestId: expect.any(String) });
    });

    test('a refresh token cannot be used as an access token', async () => {
      const { tokens } = await h.actor({ organization: org });
      expect(
        (await h.request().get('/api/v1/auth/me').set('Authorization', `Bearer ${tokens.refreshToken}`)).status,
      ).toBe(401);
    });
  });

  describe('refresh token rotation', () => {
    test('rotates tokens; each refresh token works only once', async () => {
      const { tokens } = await h.actor({ organization: org });
      const first = await h.request().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken });
      expect(first.status).toBe(200);
      const rotated = first.body.data.tokens;
      expect(rotated.refreshToken).not.toBe(tokens.refreshToken);
      expect((await h.authed(rotated.accessToken).get('/api/v1/auth/me')).status).toBe(200);
      expect((await h.request().post('/api/v1/auth/refresh').send({ refreshToken: rotated.refreshToken })).status).toBe(
        200,
      );
    });

    test('re-using a rotated token revokes the whole session family', async () => {
      const { user, tokens } = await h.actor({ organization: org });
      const rotated = (await h.request().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken })).body
        .data.tokens;

      const replay = await h.request().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken });
      expect(replay.status).toBe(401);
      expect(replay.body.code).toBe('REFRESH_TOKEN_REUSED');

      // The legitimate (latest) token of the family is revoked too, and so are its access tokens.
      expect((await h.request().post('/api/v1/auth/refresh').send({ refreshToken: rotated.refreshToken })).status).toBe(
        401,
      );
      expect((await h.authed(rotated.accessToken).get('/api/v1/auth/me')).status).toBe(401);

      expect(await RefreshToken.countDocuments({ user: user._id, revokedAt: null })).toBe(0);
      expect(
        await AuditLog.countDocuments({ action: 'auth.refresh_token_reuse', user: user._id }).setOptions({
          skipTenant: true,
        }),
      ).toBe(1);
    });

    test('concurrent refreshes of the same token: exactly one wins', async () => {
      const { tokens } = await h.actor({ organization: org });
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          h.request().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken }),
        ),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    });

    test('refresh tokens are stored hashed', async () => {
      const { user, tokens } = await h.actor({ organization: org });
      const rows = await RefreshToken.find({ user: user._id }).lean();
      expect(rows.some((r) => r.tokenHash === tokens.refreshToken)).toBe(false);
      expect(rows[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
    });

    test('deactivating a user blocks refresh', async () => {
      const { user, tokens } = await h.actor({ organization: org });
      await User.updateOne({ _id: user._id }, { status: 'inactive' });
      const res = await h.request().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken });
      expect(res.status).toBe(403);
    });
  });

  describe('logout and sessions', () => {
    test('logout revokes the refresh token and the current access token', async () => {
      const { tokens, api } = await h.actor({ organization: org });
      expect((await api.post('/api/v1/auth/logout').send({ refreshToken: tokens.refreshToken })).status).toBe(200);
      expect((await h.request().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken })).status).toBe(
        401,
      );
      expect((await api.get('/api/v1/auth/me')).status).toBe(401);
    });

    test('lists sessions and revokes one of them', async () => {
      const user = await h.createUser({ organization: org });
      const a = await h.login(user.email);
      const b = await h.login(user.email);
      const sessions = await h.authed(a.accessToken).get('/api/v1/auth/sessions');
      expect(sessions.status).toBe(200);
      expect(sessions.body.data.length).toBe(2);
      expect(JSON.stringify(sessions.body)).not.toContain('tokenHash');

      const other = sessions.body.data.find((s) => !s.current);
      expect((await h.authed(a.accessToken).delete(`/api/v1/auth/sessions/${other.id}`)).status).toBe(200);
      expect((await h.request().post('/api/v1/auth/refresh').send({ refreshToken: b.refreshToken })).status).toBe(401);
      expect((await h.authed(b.accessToken).get('/api/v1/auth/me')).status).toBe(401);
    });
  });

  describe('password management', () => {
    test('change password revokes other sessions and returns fresh tokens', async () => {
      const user = await h.createUser({ organization: org });
      const old = await h.login(user.email);
      const res = await h
        .authed(old.accessToken)
        .post('/api/v1/auth/change-password')
        .send({ currentPassword: h.PASSWORD, newPassword: 'N3w!Password' });
      expect(res.status).toBe(200);
      expect((await h.request().post('/api/v1/auth/refresh').send({ refreshToken: old.refreshToken })).status).toBe(
        401,
      );
      expect((await h.authed(res.body.data.tokens.accessToken).get('/api/v1/auth/me')).status).toBe(200);
      await h.login(user.email, 'N3w!Password');

      const wrong = await h
        .authed(res.body.data.tokens.accessToken)
        .post('/api/v1/auth/change-password')
        .send({ currentPassword: 'nope', newPassword: 'An0ther!Pass' });
      expect(wrong.body.code).toBe('INVALID_CURRENT_PASSWORD');
    });

    test('forgot / reset password: generic response, single-use token, sessions revoked', async () => {
      const user = await h.createUser({ organization: org });
      const session = await h.login(user.email);

      const unknown = await h.request().post('/api/v1/auth/forgot-password').send({ email: 'ghost@example.test' });
      const known = await h.request().post('/api/v1/auth/forgot-password').send({ email: user.email });
      expect(known.status).toBe(200);
      expect(unknown.body.message).toBe(known.body.message); // no account enumeration

      const { token } = await h.waitFor(() => tokenFromEmailJob(user._id, 'password_reset').catch(() => null));
      const reset = await h.request().post('/api/v1/auth/reset-password').send({ token, password: 'Res3t!Password' });
      expect(reset.status).toBe(200);
      expect(
        (await h.request().post('/api/v1/auth/reset-password').send({ token, password: 'Res3t!Password2' })).status,
      ).toBe(400);
      expect((await h.request().post('/api/v1/auth/refresh').send({ refreshToken: session.refreshToken })).status).toBe(
        401,
      );
      await h.login(user.email, 'Res3t!Password');
    });
  });

  test('audit logs never contain passwords or tokens', async () => {
    const logs = await AuditLog.find({}).setOptions({ skipTenant: true }).lean();
    const dump = JSON.stringify(logs);
    expect(dump).not.toMatch(/Str0ng!Pass|Password@123|N3w!Password|Res3t!Password/);
    expect(dump).not.toMatch(/"(password|passwordHash|refreshToken|accessToken|token)"\s*:\s*"[^"[]/);
  });
});
