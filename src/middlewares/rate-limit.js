'use strict';

const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const env = require('../config/env');
const logger = require('../utils/logger');
const { getClient } = require('../services/redis');
const { TooManyRequestsError } = require('../utils/errors');

/**
 * express-rate-limit store backed by Redis so limits are shared across all API instances.
 * Falls back to allowing the request if Redis is unreachable (availability over strictness).
 */
class RedisStore {
  constructor(prefix) {
    this.prefix = `${env.REDIS_KEY_PREFIX}rl:${prefix}:`;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  async increment(key) {
    const k = this.prefix + key;
    try {
      const [[, totalHits], [, ttl]] = await getClient().multi().incr(k).pttl(k).exec();
      let remaining = ttl;
      if (ttl < 0) {
        await getClient().pexpire(k, this.windowMs);
        remaining = this.windowMs;
      }
      return { totalHits, resetTime: new Date(Date.now() + remaining) };
    } catch (err) {
      logger.warn({ err: err.message }, 'Rate limit store unavailable');
      return { totalHits: 0, resetTime: new Date(Date.now() + this.windowMs) };
    }
  }

  async decrement(key) {
    await getClient()
      .decr(this.prefix + key)
      .catch(() => {});
  }

  async resetKey(key) {
    await getClient()
      .del(this.prefix + key)
      .catch(() => {});
  }
}

function createLimiter({
  name,
  windowMs = env.RATE_LIMIT_WINDOW_MS,
  limit,
  keyByEmail = false,
  enabled = env.RATE_LIMIT_ENABLED,
}) {
  if (!enabled) return (req, res, next) => next();
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new RedisStore(name),
    keyGenerator: (req) => {
      const ip = ipKeyGenerator(req.ip);
      const email = keyByEmail && typeof req.body?.email === 'string' ? req.body.email.toLowerCase() : '';
      return email ? `${ip}:${email}` : ip;
    },
    handler: (req, res, next) => next(new TooManyRequestsError()),
  });
}

/** General API limiter. */
const apiLimiter = createLimiter({ name: 'api', limit: env.RATE_LIMIT_MAX });

/** Stricter limiter for credential endpoints (login, register, password reset). */
const authLimiter = createLimiter({ name: 'auth', limit: env.AUTH_RATE_LIMIT_MAX });

module.exports = { apiLimiter, authLimiter, createLimiter, RedisStore };
