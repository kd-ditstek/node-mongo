'use strict';

const jwt = require('jsonwebtoken');
const env = require('../config/env');
const requestContext = require('../utils/request-context');
const authContext = require('../modules/auth/auth-context.service');
const sessions = require('../modules/auth/session-revocation');
const { UnauthorizedError, BadRequestError } = require('../utils/errors');

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

function extractToken(req) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  return scheme && /^Bearer$/i.test(scheme) && token ? token : null;
}

function verifyAccessToken(token) {
  try {
    return jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      throw new UnauthorizedError('Access token has expired', { code: 'TOKEN_EXPIRED' });
    }
    throw new UnauthorizedError('Invalid access token', { code: 'INVALID_TOKEN' });
  }
}

/** X-Organization-Id overrides the organization in the token (membership is still verified). */
function requestedOrganization(req, payload) {
  const header = req.get('x-organization-id');
  if (header !== undefined && header !== '') {
    if (!OBJECT_ID.test(header)) throw new BadRequestError('X-Organization-Id must be a valid id');
    return header.toLowerCase();
  }
  return payload.org ?? null;
}

/**
 * Authenticates the bearer access token, then resolves the active organization and the
 * permissions the user holds in it. The verified state is checked live on every request, so
 * deactivated accounts, removed memberships, revoked sessions and tokens issued before a password
 * change are rejected immediately rather than at token expiry.
 *
 * Sets req.user (principal) and req.tenantId, and publishes both into the request context used
 * by the tenant plugin, audit logging and structured logs.
 */
async function authenticate(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) throw new UnauthorizedError('Authentication required');
    const payload = verifyAccessToken(token);
    if (payload.typ !== 'access') throw new UnauthorizedError('Invalid token type', { code: 'INVALID_TOKEN' });
    if (payload.sid && (await sessions.isRevoked(payload.sid))) {
      throw new UnauthorizedError('Session has been revoked', { code: 'SESSION_REVOKED' });
    }

    const principal = await authContext.buildPrincipal(payload.sub, requestedOrganization(req, payload));
    if (!principal) throw new UnauthorizedError('User no longer exists');
    if (principal.status !== 'active') {
      throw new UnauthorizedError('Account is not active', { code: 'ACCOUNT_DISABLED' });
    }
    // 1s tolerance: JWT iat has second precision.
    if (principal.passwordChangedAt && payload.iat * 1000 < principal.passwordChangedAt - 1000) {
      throw new UnauthorizedError('Token issued before the last password change', { code: 'TOKEN_REVOKED' });
    }
    principal.sessionId = payload.sid;

    req.user = principal;
    req.tenantId = principal.organizationId;
    requestContext.set({ user: { id: principal.id }, organizationId: principal.organizationId });
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { authenticate, extractToken, verifyAccessToken };
