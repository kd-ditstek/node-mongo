'use strict';

const { Queue } = require('bullmq');
const env = require('../config/env');
const logger = require('../utils/logger');
const { createClient } = require('../services/redis');

/** Queue names. Each queue has a processor in ./processors. */
const QUEUES = Object.freeze({
  EMAIL: 'email',
  NOTIFICATIONS: 'notifications',
  WEBHOOKS: 'webhooks',
  REPORTS: 'reports',
  MAINTENANCE: 'maintenance',
});

/** Default retry policy: exponential backoff, keep a bounded history for monitoring. */
const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 1_000 },
  removeOnFail: { age: 7 * 24 * 3600, count: 5_000 },
};

const queues = new Map();
let connection;

function getConnection() {
  connection ??= createClient('bullmq');
  return connection;
}

function getQueue(name) {
  if (!Object.values(QUEUES).includes(name)) throw new Error(`Unknown queue: ${name}`);
  if (!queues.has(name)) {
    queues.set(
      name,
      new Queue(name, {
        connection: getConnection(),
        prefix: env.QUEUE_PREFIX,
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      }),
    );
  }
  return queues.get(name);
}

/**
 * Adds a job. Pass `jobId` in opts for de-duplication (BullMQ ignores a job whose id already exists).
 */
async function enqueue(queueName, jobName, data, opts = {}) {
  const job = await getQueue(queueName).add(jobName, data, opts);
  logger.debug({ queue: queueName, jobName, jobId: job.id }, 'Job enqueued');
  return job;
}

/** Job counts per queue, used by the monitoring endpoint and readiness checks. */
async function stats() {
  const out = {};
  for (const name of Object.values(QUEUES)) {
    out[name] = await getQueue(name).getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed', 'paused');
  }
  return out;
}

async function closeQueues() {
  await Promise.allSettled([...queues.values()].map((q) => q.close()));
  queues.clear();
  if (connection) {
    await connection.quit().catch(() => {});
    connection = undefined;
  }
}

module.exports = { QUEUES, DEFAULT_JOB_OPTIONS, getQueue, enqueue, stats, closeQueues, getConnection };
