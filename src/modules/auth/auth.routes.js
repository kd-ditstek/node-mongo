'use strict';

const { createRouter } = require('../../utils/router');
const { success } = require('../../utils/response');
const { authLimiter } = require('../../middlewares/rate-limit');
const { z, email, password, name, objectId, slug, nonEmpty } = require('../../validators/common');
const service = require('./auth.service');

const r = createRouter({ basePath: '/auth', tag: 'Auth' });
const meta = (req) => ({ ip: req.ip, userAgent: req.get('user-agent') });

const GENERIC_EMAIL_MESSAGE = 'If an account exists for this email, you will receive a message shortly';
const opaqueToken = z.string().min(20).max(200);

r.post(
  '/register',
  {
    public: true,
    limiter: authLimiter,
    summary: 'Register a customer account in an organization',
    body: z.object({
      firstName: name,
      lastName: name,
      email,
      password,
      organizationSlug: slug.describe('Slug of the organization to join as a customer'),
    }),
    status: 201,
  },
  async (req, res) => {
    const result = await service.register(req.validated.body, meta(req));
    success(res, {
      statusCode: 201,
      message: result.emailVerificationRequired
        ? 'Registration successful. Check your email to verify your account'
        : 'Registration successful',
      data: result,
    });
  },
);

r.post(
  '/verify-email',
  {
    public: true,
    limiter: authLimiter,
    summary: 'Verify an email address with the emailed token',
    body: z.object({ token: opaqueToken }),
  },
  async (req, res) => {
    const user = await service.verifyEmail(req.validated.body.token);
    success(res, { message: 'Email verified', data: { id: user.id, email: user.email, status: user.status } });
  },
);

r.post(
  '/resend-verification',
  { public: true, limiter: authLimiter, summary: 'Resend the verification email', body: z.object({ email }) },
  async (req, res) => {
    await service.resendVerification(req.validated.body.email);
    success(res, { message: GENERIC_EMAIL_MESSAGE });
  },
);

r.post(
  '/login',
  {
    public: true,
    limiter: authLimiter,
    summary: 'Log in and obtain access + refresh tokens',
    description: 'Optionally pick the organization to work in; defaults to your default or first organization.',
    body: z.object({ email, password: z.string().min(1).max(128), organizationId: objectId.optional() }),
  },
  async (req, res) => {
    const result = await service.login(req.validated.body, meta(req));
    success(res, { message: 'Login successful', data: result });
  },
);

r.post(
  '/refresh',
  {
    public: true,
    limiter: authLimiter,
    summary: 'Rotate a refresh token and obtain a new token pair',
    description: 'Each refresh token can be used once. Re-using a rotated token revokes the whole session family.',
    body: z.object({ refreshToken: opaqueToken }),
  },
  async (req, res) => {
    const tokens = await service.refresh(req.validated.body.refreshToken, meta(req));
    success(res, { message: 'Token refreshed', data: { tokens } });
  },
);

r.post(
  '/logout',
  {
    summary: 'Log out the current session (or all sessions)',
    body: z.object({ refreshToken: opaqueToken.optional(), allSessions: z.boolean().optional().default(false) }),
  },
  async (req, res) => {
    await service.logout(req.user, req.validated.body);
    success(res, { message: 'Logged out' });
  },
);

r.post(
  '/forgot-password',
  { public: true, limiter: authLimiter, summary: 'Request a password reset email', body: z.object({ email }) },
  async (req, res) => {
    await service.forgotPassword(req.validated.body.email);
    success(res, { message: GENERIC_EMAIL_MESSAGE });
  },
);

r.post(
  '/reset-password',
  {
    public: true,
    limiter: authLimiter,
    summary: 'Reset password with the emailed token',
    body: z.object({ token: opaqueToken, password }),
  },
  async (req, res) => {
    await service.resetPassword(req.validated.body);
    success(res, { message: 'Password has been reset. Please log in again' });
  },
);

r.post(
  '/change-password',
  {
    summary: 'Change own password (revokes all sessions, returns new tokens)',
    body: z.object({ currentPassword: z.string().min(1).max(128), newPassword: password }),
  },
  async (req, res) => {
    const tokens = await service.changePassword(req.user, req.validated.body, meta(req));
    success(res, { message: 'Password changed', data: { tokens } });
  },
);

r.get('/me', { summary: 'Current user profile, organizations, roles and permissions' }, async (req, res) => {
  success(res, { message: 'Profile fetched successfully', data: await service.profile(req.user.id, req.tenantId) });
});

r.patch(
  '/me',
  {
    summary: 'Update own profile',
    body: nonEmpty(
      z.object({
        firstName: name.optional(),
        lastName: name.optional(),
        defaultOrganization: objectId.optional(),
        profile: z
          .object({
            phone: z.string().trim().max(30).optional(),
            jobTitle: z.string().trim().max(100).optional(),
            timezone: z.string().trim().max(64).optional(),
            locale: z.string().trim().max(16).optional(),
          })
          .optional(),
      }),
    ),
  },
  async (req, res) => {
    success(res, {
      message: 'Profile updated successfully',
      data: await service.updateProfile(req.user, req.validated.body),
    });
  },
);

r.get('/sessions', { summary: 'List active sessions of the current user' }, async (req, res) => {
  success(res, { message: 'Sessions fetched successfully', data: await service.listSessions(req.user) });
});

r.delete(
  '/sessions/:sessionId',
  { summary: 'Revoke one of your sessions', params: z.object({ sessionId: z.uuid() }) },
  async (req, res) => {
    await service.revokeSession(req.user, req.validated.params.sessionId);
    success(res, { message: 'Session revoked' });
  },
);

module.exports = r;
