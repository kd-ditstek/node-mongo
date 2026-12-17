'use strict';

const env = require('../../config/env');
const { User, Organization, Membership, Role, RefreshToken } = require('../../database/models');
const { withTransaction } = require('../../database/transaction');
const { runWithTenant } = require('../../utils/tenant-context');
const password = require('../../services/password');
const tokens = require('./token.service');
const authContext = require('./auth-context.service');
const audit = require('../audit-logs/audit.service');
const notifications = require('../notifications/notification.service');
const events = require('../../events/event-bus');
const { DEFAULT_CUSTOMER_ROLE } = require('../permissions/permissions.catalog');
const {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} = require('../../utils/errors');

const INVALID_CREDENTIALS = 'Invalid email or password';
const MINUTE = 60 * 1000;

/** Public profile returned by login and /auth/me (never contains credentials). */
async function profile(userId, organizationId = null) {
  const principal = await authContext.buildPrincipal(userId, organizationId);
  const user = await User.findById(userId).populate('defaultOrganization', 'name slug');
  const memberships = await Membership.find({ user: userId, status: 'active' })
    .setOptions({ skipTenant: true })
    .populate('organizationId', 'name slug status')
    .populate({ path: 'roles', select: 'slug name', options: { skipTenant: true } })
    .lean();
  return {
    ...user.toJSON(),
    activeOrganization: principal.organizationId,
    roles: principal.roles,
    permissions: principal.permissions,
    organizations: memberships
      .filter((m) => m.organizationId)
      .map((m) => ({
        id: String(m.organizationId._id),
        name: m.organizationId.name,
        slug: m.organizationId.slug,
        status: m.organizationId.status,
        roles: m.roles.map((r) => r.slug),
      })),
  };
}

/** Ensures a user may (still) obtain tokens. Used by login and refresh. */
function assertCanAuthenticate(user) {
  if (user.status === 'pending') {
    throw new ForbiddenError('Email address has not been verified yet', { code: 'EMAIL_NOT_VERIFIED' });
  }
  if (user.status !== 'active') throw new ForbiddenError('Account is deactivated', { code: 'ACCOUNT_DISABLED' });
}

async function sendVerificationEmail(user, organizationId, tx) {
  const raw = await tokens.createUserToken(
    user._id,
    'email_verification',
    env.EMAIL_VERIFICATION_TTL_HOURS * 60 * MINUTE,
  );
  await notifications.notify({
    userId: user._id,
    organizationId,
    template: 'email_verification',
    data: {
      firstName: user.firstName,
      verificationUrl: `${env.FRONTEND_URL}/verify-email?token=${encodeURIComponent(raw)}`,
      token: raw,
      expiresInHours: env.EMAIL_VERIFICATION_TTL_HOURS,
    },
    tx,
  });
}

/**
 * Self-service registration. The user joins the organization identified by `organizationSlug`
 * as a Customer (the default role for self-registered accounts).
 */
async function register(
  { firstName, lastName, email, password: plain, organizationSlug },
  meta = {},
  { requireVerification = env.AUTH_REQUIRE_EMAIL_VERIFICATION } = {},
) {
  const org = await Organization.findOne({ slug: organizationSlug, status: 'active' }).lean();
  if (!org || org.settings?.allowCustomerRegistration === false) throw new NotFoundError('Organization');
  if (await User.exists({ email })) {
    throw new ConflictError('Email is already registered', {
      errors: [{ field: 'email', message: 'Email is already registered' }],
    });
  }
  const customerRole = await Role.findOne({ slug: DEFAULT_CUSTOMER_ROLE, organizationId: null })
    .setOptions({ skipTenant: true })
    .lean();
  if (!customerRole) throw new AppError('System roles are not seeded (run npm run db:seed:base)');
  const passwordHash = await password.hash(plain);

  return runWithTenant(org._id, () =>
    withTransaction(async (tx) => {
      const [user] = await User.create([
        {
          firstName,
          lastName,
          email,
          passwordHash,
          status: requireVerification ? 'pending' : 'active',
          emailVerifiedAt: requireVerification ? null : new Date(),
          passwordChangedAt: new Date(),
          defaultOrganization: org._id,
        },
      ]);
      await Membership.create([{ user: user._id, roles: [customerRole._id] }]);
      await audit.record({
        action: audit.ACTIONS.REGISTER,
        entity: 'user',
        entityId: user._id,
        userId: user._id,
        metadata: { email, ip: meta.ip },
        strict: true,
      });
      if (requireVerification) await sendVerificationEmail(user, org._id, tx);
      events.publish(
        events.EVENTS.USER_REGISTERED,
        { id: String(user._id), email: user.email, firstName, lastName },
        { organizationId: org._id, tx },
      );
      return { user: user.toJSON(), emailVerificationRequired: requireVerification };
    }),
  );
}

async function verifyEmail(rawToken) {
  return withTransaction(async () => {
    const token = await tokens.consumeUserToken(rawToken, 'email_verification');
    if (!token) throw new BadRequestError('Verification link is invalid or has expired', { code: 'INVALID_TOKEN' });
    const user = await User.findById(token.user);
    if (!user) throw new BadRequestError('Verification link is invalid or has expired', { code: 'INVALID_TOKEN' });
    if (user.status === 'pending') user.status = 'active';
    user.emailVerifiedAt ??= new Date();
    await user.save();
    await audit.record({
      action: audit.ACTIONS.EMAIL_VERIFIED,
      entity: 'user',
      entityId: user._id,
      userId: user._id,
      strict: true,
    });
    return user.toJSON();
  });
}

async function resendVerification(email) {
  const user = await User.findOne({ email, status: 'pending' });
  if (!user) return; // do not reveal whether the account exists
  await withTransaction((tx) => sendVerificationEmail(user, user.defaultOrganization, tx));
}

async function registerFailedAttempt(user) {
  // Atomic increment: concurrent failed attempts are all counted.
  const updated = await User.findByIdAndUpdate(
    user._id,
    { $inc: { failedLoginAttempts: 1 } },
    { returnDocument: 'after' },
  )
    .select('+failedLoginAttempts')
    .lean();
  const locked = updated.failedLoginAttempts >= env.AUTH_MAX_LOGIN_ATTEMPTS;
  if (locked) {
    await User.updateOne(
      { _id: user._id },
      { $set: { failedLoginAttempts: 0, lockedUntil: new Date(Date.now() + env.AUTH_LOCK_MINUTES * MINUTE) } },
    );
  }
  await audit.record({
    action: locked ? audit.ACTIONS.ACCOUNT_LOCKED : audit.ACTIONS.LOGIN_FAILED,
    entity: 'user',
    entityId: user._id,
    userId: user._id,
    metadata: { reason: 'invalid_password', attempts: updated.failedLoginAttempts },
  });
}

/**
 * Login with brute-force protection: generic error for unknown email / wrong password (no user
 * enumeration, timing equalised with a dummy hash), temporary lockout after N failures.
 */
async function login({ email, password: plain, organizationId }, meta = {}) {
  const user = await User.findOne({ email }).select('+passwordHash +failedLoginAttempts +lockedUntil');

  if (!user) {
    await password.verifyDummy(plain);
    await audit.record({
      action: audit.ACTIONS.LOGIN_FAILED,
      entity: 'user',
      userId: null,
      metadata: { email, reason: 'unknown_email' },
    });
    throw new UnauthorizedError(INVALID_CREDENTIALS, { code: 'INVALID_CREDENTIALS' });
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    await password.verifyDummy(plain);
    throw new AppError('Account is temporarily locked due to too many failed login attempts', {
      statusCode: 423,
      code: 'ACCOUNT_LOCKED',
    });
  }

  if (!(await password.verify(user.passwordHash, plain))) {
    await registerFailedAttempt(user);
    throw new UnauthorizedError(INVALID_CREDENTIALS, { code: 'INVALID_CREDENTIALS' });
  }

  assertCanAuthenticate(user);
  const activeOrg = await authContext.pickOrganization(user, organizationId);

  const issued = await withTransaction(async () => {
    await User.updateOne(
      { _id: user._id },
      { $set: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date() } },
    );
    const result = await tokens.issueTokens(user._id, activeOrg, { ip: meta.ip, userAgent: meta.userAgent });
    await audit.record({
      action: audit.ACTIONS.LOGIN,
      entity: 'user',
      entityId: user._id,
      userId: user._id,
      organizationId: activeOrg,
      metadata: { sessionId: result.record.familyId },
      strict: true,
    });
    return result.tokens;
  });

  return { tokens: issued, user: await profile(user._id, activeOrg) };
}

async function refresh(rawToken, meta = {}) {
  const { tokens: issued } = await tokens.rotate(rawToken, {
    ...meta,
    loadActiveUser: async (userId, organizationId) => {
      const user = await User.findById(userId).lean();
      if (!user) throw new UnauthorizedError('Invalid refresh token', { code: 'INVALID_REFRESH_TOKEN' });
      assertCanAuthenticate(user);
      // Keep the session's organization only while the membership is still active.
      let org = organizationId ? String(organizationId) : null;
      if (org && !user.isSuperAdmin && !(await authContext.findMembership(user._id, org))) org = null;
      return { ...user, organizationId: org };
    },
  });
  return issued;
}

/**
 * Logs out the current session (or the session owning the given refresh token), or every
 * session of the user when allSessions is true. Outstanding access tokens are denylisted.
 */
async function logout(principal, { refreshToken, allSessions = false } = {}) {
  if (allSessions) {
    await tokens.revokeAllForUser(principal.id, 'logout_all');
  } else {
    let familyId = principal.sessionId;
    if (refreshToken) {
      const record = await tokens.findRefreshToken(refreshToken);
      if (record && String(record.user) === principal.id) familyId = record.familyId;
    }
    if (familyId) await tokens.revokeFamilies([familyId], 'logout');
  }
  await audit.record({
    action: audit.ACTIONS.LOGOUT,
    entity: 'user',
    entityId: principal.id,
    metadata: { allSessions },
  });
}

async function forgotPassword(email) {
  const user = await User.findOne({ email, status: { $in: ['active', 'pending'] } });
  if (!user) return; // generic response either way: no user enumeration
  await withTransaction(async (tx) => {
    const raw = await tokens.createUserToken(user._id, 'password_reset', env.PASSWORD_RESET_TTL_MINUTES * MINUTE);
    await notifications.notify({
      userId: user._id,
      organizationId: user.defaultOrganization,
      template: 'password_reset',
      data: {
        firstName: user.firstName,
        resetUrl: `${env.FRONTEND_URL}/reset-password?token=${encodeURIComponent(raw)}`,
        token: raw,
        expiresInMinutes: env.PASSWORD_RESET_TTL_MINUTES,
      },
      tx,
    });
    await audit.record({
      action: audit.ACTIONS.PASSWORD_RESET_REQUEST,
      entity: 'user',
      entityId: user._id,
      userId: user._id,
      strict: true,
    });
  });
}

async function setPassword(userId, plain) {
  await User.updateOne(
    { _id: userId },
    {
      $set: {
        passwordHash: await password.hash(plain),
        passwordChangedAt: new Date(),
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    },
  );
}

async function resetPassword({ token, password: plain }) {
  const passwordHashReady = password.hash(plain); // hash outside the transaction (CPU-bound)
  await withTransaction(async (tx) => {
    const record = await tokens.consumeUserToken(token, 'password_reset');
    if (!record) throw new BadRequestError('Reset link is invalid or has expired', { code: 'INVALID_TOKEN' });
    const user = await User.findById(record.user);
    if (!user) throw new BadRequestError('Reset link is invalid or has expired', { code: 'INVALID_TOKEN' });
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          passwordHash: await passwordHashReady,
          passwordChangedAt: new Date(),
          failedLoginAttempts: 0,
          lockedUntil: null,
          // A reset proves control of the mailbox.
          ...(user.status === 'pending' ? { status: 'active', emailVerifiedAt: new Date() } : {}),
        },
      },
    );
    await tokens.revokeAllForUser(user._id, 'password_reset', { tx });
    await audit.record({
      action: audit.ACTIONS.PASSWORD_RESET,
      entity: 'user',
      entityId: user._id,
      userId: user._id,
      strict: true,
    });
    await notifications.notify({
      userId: user._id,
      organizationId: user.defaultOrganization,
      template: 'password_changed',
      data: { firstName: user.firstName },
      tx,
    });
  });
}

/** Changes the password, revokes every session, and returns fresh tokens for the caller. */
async function changePassword(principal, { currentPassword, newPassword }, meta = {}) {
  const user = await User.findById(principal.id).select('+passwordHash');
  if (!(await password.verify(user.passwordHash, currentPassword))) {
    throw new BadRequestError('Current password is incorrect', {
      code: 'INVALID_CURRENT_PASSWORD',
      errors: [{ field: 'currentPassword', message: 'Current password is incorrect' }],
    });
  }
  if (await password.verify(user.passwordHash, newPassword)) {
    throw new BadRequestError('New password must be different from the current password', {
      errors: [{ field: 'newPassword', message: 'Must differ from the current password' }],
    });
  }
  await setPassword(user._id, newPassword);
  return withTransaction(async (tx) => {
    await tokens.revokeAllForUser(user._id, 'password_change', { tx });
    await audit.record({ action: audit.ACTIONS.PASSWORD_CHANGE, entity: 'user', entityId: user._id, strict: true });
    await notifications.notify({
      userId: user._id,
      organizationId: principal.organizationId,
      template: 'password_changed',
      data: { firstName: user.firstName },
      tx,
    });
    const { tokens: issued } = await tokens.issueTokens(user._id, principal.organizationId, {
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return issued;
  });
}

async function updateProfile(principal, data) {
  const user = await User.findById(principal.id);
  const before = user.toObject();
  const { profile: profileData, ...rest } = data;
  Object.assign(user, rest);
  if (profileData) user.profile = { ...(before.profile || {}), ...profileData };
  if (data.defaultOrganization && !(await authContext.findMembership(user._id, data.defaultOrganization))) {
    throw new BadRequestError('You are not a member of that organization', {
      errors: [{ field: 'defaultOrganization', message: 'Not a member' }],
    });
  }
  await user.save();
  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'user',
    entityId: user._id,
    changes: audit.diff(before, data),
  });
  return profile(user._id, principal.organizationId);
}

async function listSessions(principal) {
  const rows = await RefreshToken.find({ user: principal.id, revokedAt: null, expiresAt: { $gt: new Date() } })
    .sort({ createdAt: -1 })
    .lean();
  return rows.map((t) => ({
    id: t.familyId,
    ipAddress: t.ipAddress,
    userAgent: t.userAgent,
    lastRefreshedAt: t.createdAt,
    expiresAt: t.expiresAt,
    current: t.familyId === principal.sessionId,
  }));
}

async function revokeSession(principal, familyId) {
  const exists = await RefreshToken.exists({ user: principal.id, familyId });
  if (!exists) throw new NotFoundError('Session');
  await tokens.revokeFamilies([familyId], 'session_revoked');
  await audit.record({
    action: audit.ACTIONS.LOGOUT,
    entity: 'user',
    entityId: principal.id,
    metadata: { sessionId: familyId },
  });
}

module.exports = {
  register,
  verifyEmail,
  resendVerification,
  login,
  refresh,
  logout,
  forgotPassword,
  resetPassword,
  changePassword,
  updateProfile,
  listSessions,
  revokeSession,
  profile,
};
