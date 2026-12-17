'use strict';

const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const env = require('../../config/env');
const { RefreshToken, UserToken } = require('../../database/models');
const { withTransaction } = require('../../database/transaction');
const { randomToken, sha256 } = require('../../utils/crypto');
const { UnauthorizedError } = require('../../utils/errors');
const sessions = require('./session-revocation');
const audit = require('../audit-logs/audit.service');
const logger = require('../../utils/logger');

const DAY_MS = 24 * 60 * 60 * 1000;

/** Short-lived JWT access token. Claims: sub (user), org (active organization), sid (session). */
function signAccessToken(userId, organizationId, sessionId) {
  return jwt.sign(
    { typ: 'access', org: organizationId ? String(organizationId) : null, sid: sessionId },
    env.JWT_ACCESS_SECRET,
    {
      subject: String(userId),
      expiresIn: env.JWT_ACCESS_EXPIRES_IN,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      algorithm: 'HS256',
      jwtid: crypto.randomUUID(),
    },
  );
}

/**
 * Issues an access token and a new refresh token. The refresh token is returned once in plain
 * text and stored only as a SHA-256 hash. `familyId` groups all rotations of one login session.
 */
async function issueTokens(userId, organizationId, { familyId = crypto.randomUUID(), ip, userAgent } = {}) {
  const refreshToken = randomToken(48);
  const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * DAY_MS);
  const [record] = await RefreshToken.create([
    {
      user: userId,
      organizationId: organizationId || null,
      tokenHash: sha256(refreshToken),
      familyId,
      expiresAt,
      ipAddress: ip?.slice(0, 45),
      userAgent: userAgent?.slice(0, 255),
    },
  ]);
  const accessToken = signAccessToken(userId, organizationId, familyId);
  const { exp, iat } = jwt.decode(accessToken);
  return {
    record,
    tokens: {
      tokenType: 'Bearer',
      accessToken,
      expiresIn: exp - iat,
      refreshToken,
      refreshTokenExpiresAt: expiresAt.toISOString(),
    },
  };
}

/** Revokes every live token of the given families and blocks their outstanding access tokens. */
async function revokeFamilies(familyIds, reason, tx) {
  if (!familyIds.length) return;
  await RefreshToken.updateMany(
    { familyId: { $in: familyIds }, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: reason } },
  );
  const denylist = () =>
    sessions.revoke(...familyIds).catch((err) => logger.error({ err }, 'Failed to add sessions to the denylist'));
  if (tx) tx.afterCommit(denylist);
  else await denylist();
}

async function revokeAllForUser(userId, reason, { exceptFamilyId, tx } = {}) {
  const filter = { user: userId, revokedAt: null, expiresAt: { $gt: new Date() } };
  if (exceptFamilyId) filter.familyId = { $ne: exceptFamilyId };
  const families = await RefreshToken.distinct('familyId', filter);
  await revokeFamilies(families, reason, tx);
}

/**
 * Rotates a refresh token. Presenting a token that was already rotated indicates theft (the
 * legitimate client and an attacker both hold it): the whole family is revoked.
 *
 * Rotation runs in a transaction and claims the token with a conditional update
 * (`revokedAt: null` -> now), so two concurrent refreshes with the same token cannot both succeed.
 *
 * @param {string} raw
 * @param {{ip?: string, userAgent?: string, loadActiveUser: (userId: string) => Promise<object>}} opts
 */
async function rotate(raw, { ip, userAgent, loadActiveUser }) {
  const tokenHash = sha256(String(raw));
  const outcome = await withTransaction(async (tx) => {
    const current = await RefreshToken.findOneAndUpdate(
      { tokenHash, revokedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { revokedAt: new Date(), revokedReason: 'rotated', lastUsedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!current) {
      const existing = await RefreshToken.findOne({ tokenHash }).lean();
      if (!existing) throw new UnauthorizedError('Invalid refresh token', { code: 'INVALID_REFRESH_TOKEN' });
      if (existing.revokedReason === 'rotated') {
        // Reuse detected. The revocation must be committed, so return instead of throwing.
        await revokeFamilies([existing.familyId], 'reuse_detected', tx);
        return { reused: existing };
      }
      if (existing.revokedAt) {
        throw new UnauthorizedError('Refresh token has been revoked', { code: 'REFRESH_TOKEN_REVOKED' });
      }
      throw new UnauthorizedError('Refresh token has expired', { code: 'REFRESH_TOKEN_EXPIRED' });
    }

    const user = await loadActiveUser(String(current.user), current.organizationId);
    const { record, tokens } = await issueTokens(current.user, user.organizationId, {
      familyId: current.familyId,
      ip,
      userAgent,
    });
    current.replacedBy = record._id;
    await current.save();
    return { tokens };
  });

  if (outcome.reused) {
    const { user, familyId } = outcome.reused;
    logger.warn({ userId: String(user), familyId }, 'Refresh token reuse detected');
    await audit.record({
      action: audit.ACTIONS.TOKEN_REUSE,
      entity: 'user',
      entityId: user,
      userId: user,
      metadata: { familyId },
    });
    throw new UnauthorizedError('Refresh token reuse detected; all sessions in this family were revoked', {
      code: 'REFRESH_TOKEN_REUSED',
    });
  }
  return outcome;
}

async function findRefreshToken(raw) {
  return RefreshToken.findOne({ tokenHash: sha256(String(raw)) }).lean();
}

/** Creates a single-use token (verification / password reset), invalidating earlier unused ones. */
async function createUserToken(userId, type, ttlMs) {
  await UserToken.updateMany({ user: userId, type, usedAt: null }, { $set: { usedAt: new Date() } });
  const raw = randomToken(32);
  await UserToken.create([{ user: userId, type, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + ttlMs) }]);
  return raw;
}

/** Atomically consumes a single-use token; returns the record or null when invalid/expired/used. */
async function consumeUserToken(raw, type) {
  return UserToken.findOneAndUpdate(
    { tokenHash: sha256(String(raw)), type, usedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: new Date() } },
    { returnDocument: 'after' },
  ).lean();
}

module.exports = {
  signAccessToken,
  issueTokens,
  rotate,
  revokeFamilies,
  revokeAllForUser,
  findRefreshToken,
  createUserToken,
  consumeUserToken,
};
