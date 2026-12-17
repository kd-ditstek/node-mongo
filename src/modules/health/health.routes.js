'use strict';

const express = require('express');
const { ping } = require('../../database/connection');
const redis = require('../../services/redis');
const env = require('../../config/env');
const logger = require('../../utils/logger');
const { register } = require('../../services/metrics');
const { safeEqual } = require('../../utils/crypto');

const router = express.Router();

function withTimeout(promise, ms = 2000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Only name + up/down is returned publicly; failure details go to the logs, never to clients. */
async function check(name, fn) {
  try {
    await withTimeout(fn());
    return { name, status: 'up' };
  } catch (err) {
    logger.warn({ dependency: name, err: err.message }, 'Readiness check failed');
    return { name, status: 'down' };
  }
}

/** Liveness: the process is running and the event loop responds. */
router.get('/health', (req, res) => {
  res.json({ success: true, status: 'ok', timestamp: new Date().toISOString() });
});

/** Readiness: dependencies are reachable; load balancers should only route traffic when this is 200. */
router.get('/health/ready', async (req, res) => {
  const checks = await Promise.all([
    check('database', async () => {
      if (!(await ping())) throw new Error('ping failed');
    }),
    check('cache', async () => {
      if (!(await redis.ping())) throw new Error('unexpected PING reply');
    }),
  ]);
  const ready = checks.every((c) => c.status === 'up');
  res
    .status(ready ? 200 : 503)
    .json({ success: ready, status: ready ? 'ready' : 'not_ready', checks, timestamp: new Date().toISOString() });
});

/** Prometheus scrape endpoint, protected by a bearer token when METRICS_TOKEN is set. */
router.get('/metrics', async (req, res) => {
  if (!env.METRICS_ENABLED) return res.status(404).end();
  if (env.METRICS_TOKEN) {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!safeEqual(token, env.METRICS_TOKEN)) return res.status(401).end();
  }
  res.set('Content-Type', register.contentType);
  return res.send(await register.metrics());
});

module.exports = router;
