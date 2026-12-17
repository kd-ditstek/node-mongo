'use strict';

const env = require('../../config/env');
const logger = require('../../utils/logger');
const { getClient } = require('../../services/redis');

/**
 * Short-lived denylist of session (refresh-token family) ids. Access tokens carry their
 * session id in the `sid` claim, so logging out invalidates outstanding access tokens
 * immediately instead of waiting for them to expire.
 */
const key = (sid) => `${env.REDIS_KEY_PREFIX}auth:revoked-sid:${sid}`;
// Longest possible remaining lifetime of an access token issued for the session.
const TTL_SECONDS = 24 * 60 * 60;

async function revoke(...sids) {
  const ids = sids.filter(Boolean);
  if (!ids.length) return;
  const pipeline = getClient().pipeline();
  ids.forEach((sid) => pipeline.set(key(sid), '1', 'EX', TTL_SECONDS));
  await pipeline.exec();
}

async function isRevoked(sid) {
  try {
    return (await getClient().exists(key(sid))) === 1;
  } catch (err) {
    // Failing closed would lock everyone out during a Redis outage; access tokens are short-lived,
    // so we log and allow. Refresh tokens are always checked against MongoDB.
    logger.error({ err: err.message }, 'Session revocation check failed');
    return false;
  }
}

module.exports = { revoke, isRevoked };
