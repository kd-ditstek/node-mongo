'use strict';

const logger = require('./utils/logger');
const { connect } = require('./database/connection');
const { registerSubscribers } = require('./events/subscribers');
const { startWorkers } = require('./queues/worker');
const { installShutdownHandlers } = require('./lifecycle');

/** Standalone background worker process: `npm run worker` (scale independently of the API). */
async function start() {
  await connect();
  registerSubscribers();
  await startWorkers();
  installShutdownHandlers(async () => {});
  logger.info('Worker process ready');
}

start().catch((err) => {
  logger.fatal({ err }, 'Failed to start worker');
  process.exit(1);
});
