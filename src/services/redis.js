'use strict';

const { Redis } = require('ioredis');
const env = require('../config/env');
const logger = require('../utils/logger');

const clients = new Set();

/**
 * Creates a Redis connection.
 * @param {'default'|'bullmq'} purpose BullMQ requires maxRetriesPerRequest = null.
 */
function createClient(purpose = 'default') {
  const client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: purpose === 'bullmq' ? null : 2,
    enableReadyCheck: true,
    lazyConnect: false,
    connectionName: `${env.APP_NAME}:${purpose}`.replace(/\s+/g, '-'),
  });
  client.on('error', (err) => logger.warn({ err: err.message, purpose }, 'Redis connection error'));
  clients.add(client);
  client.once('end', () => clients.delete(client));
  return client;
}

let shared;
/** Shared general-purpose connection (cache, rate limiting, health checks). */
function getClient() {
  shared ??= createClient('default');
  return shared;
}

async function ping() {
  return (await getClient().ping()) === 'PONG';
}

async function closeAll() {
  await Promise.allSettled([...clients].map((c) => c.quit()));
  clients.clear();
  shared = undefined;
}

module.exports = { createClient, getClient, ping, closeAll };
