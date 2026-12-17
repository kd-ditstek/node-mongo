'use strict';

const crypto = require('node:crypto');
const env = require('../config/env');
const logger = require('../utils/logger');
const { getClient } = require('./redis');

/**
 * Redis-backed cache. Every operation degrades gracefully: if Redis is unavailable the
 * cache behaves as a miss and the application keeps working (just slower).
 */
const prefix = `${env.REDIS_KEY_PREFIX}cache:`;
const k = (key) => `${prefix}${key}`;

async function get(key) {
  try {
    const raw = await getClient().get(k(key));
    return raw === null ? undefined : JSON.parse(raw);
  } catch (err) {
    logger.warn({ err: err.message, key }, 'cache get failed');
    return undefined;
  }
}

async function set(key, value, ttlSeconds = env.CACHE_TTL_SECONDS) {
  try {
    await getClient().set(k(key), JSON.stringify(value), 'EX', ttlSeconds);
  } catch (err) {
    logger.warn({ err: err.message, key }, 'cache set failed');
  }
}

async function del(...keys) {
  if (!keys.length) return;
  try {
    await getClient().del(...keys.map(k));
  } catch (err) {
    logger.warn({ err: err.message, keys }, 'cache del failed');
  }
}

/** Read-through helper: returns the cached value or computes, stores and returns it. */
async function wrap(key, ttlSeconds, compute) {
  const hit = await get(key);
  if (hit !== undefined) return hit;
  const value = await compute();
  if (value !== undefined) await set(key, value, ttlSeconds);
  return value;
}

/**
 * Namespaced cache with O(1) invalidation. Keys embed a version number; bumping the version
 * makes every previous entry unreachable (they expire naturally via TTL). Ideal for list
 * queries whose keys depend on arbitrary filters.
 */
function namespace(name) {
  const versionKey = `ns:${name}:v`;
  const currentVersion = async () => (await get(versionKey)) ?? 0;
  return {
    async key(...parts) {
      const hash = crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
      return `ns:${name}:${await currentVersion()}:${hash}`;
    },
    async wrap(parts, ttlSeconds, compute) {
      return wrap(await this.key(...parts), ttlSeconds, compute);
    },
    async invalidate() {
      try {
        await getClient().incr(k(versionKey));
        await getClient().expire(k(versionKey), 60 * 60 * 24 * 30);
      } catch (err) {
        logger.warn({ err: err.message, name }, 'cache invalidate failed');
      }
    },
  };
}

module.exports = { get, set, del, wrap, namespace };
