'use strict';

const { Worker } = require('bullmq');
const env = require('../config/env');
const logger = require('../utils/logger');
const requestContext = require('../utils/request-context');
const { createClient } = require('../services/redis');
const { jobsProcessed, jobDuration } = require('../services/metrics');
const { QUEUES, getQueue } = require('.');

const workers = [];

/** Recurring jobs, registered idempotently (upsert) on every worker start. */
async function registerSchedules() {
  await getQueue(QUEUES.MAINTENANCE).upsertJobScheduler(
    'cleanup-tokens',
    { pattern: '0 3 * * *' }, // daily at 03:00
    { name: 'cleanup-tokens', data: {} },
  );
}

/**
 * Starts one BullMQ worker per queue. Each job runs inside its own context so log lines carry
 * a job-scoped id, and outcomes are exported as Prometheus metrics.
 */
async function startWorkers({
  queues = Object.values(QUEUES),
  concurrency = env.WORKER_CONCURRENCY,
  schedules = true,
} = {}) {
  const processors = require('./processors');
  for (const name of queues) {
    const processor = processors[name];
    const worker = new Worker(
      name,
      (job) =>
        requestContext.run({ requestId: `job_${name}_${job.id}` }, async () => {
          const end = jobDuration.startTimer({ queue: name });
          try {
            return await processor(job);
          } finally {
            end();
          }
        }),
      { connection: createClient('bullmq'), prefix: env.QUEUE_PREFIX, concurrency, autorun: true },
    );
    worker.on('completed', (job) => {
      jobsProcessed.inc({ queue: name, status: 'completed' });
      logger.debug({ queue: name, jobId: job.id }, 'Job completed');
    });
    worker.on('failed', (job, err) => {
      const final = job && job.attemptsMade >= (job.opts.attempts || 1);
      jobsProcessed.inc({ queue: name, status: final ? 'failed' : 'retry' });
      logger[final ? 'error' : 'warn'](
        { queue: name, jobId: job?.id, attempt: job?.attemptsMade, err: err.message },
        final ? 'Job failed permanently' : 'Job failed, will retry',
      );
    });
    worker.on('error', (err) => logger.error({ queue: name, err: err.message }, 'Worker error'));
    workers.push(worker);
  }
  if (schedules) await registerSchedules();
  logger.info({ queues }, 'Background workers started');
  return workers;
}

async function stopWorkers() {
  await Promise.allSettled(workers.map((w) => w.close()));
  workers.length = 0;
}

module.exports = { startWorkers, stopWorkers };
