'use strict';

const env = require('./config/env');
const logger = require('./utils/logger');
const { connect, supportsTransactions } = require('./database/connection');
const { createApp } = require('./app');
const { registerSubscribers } = require('./events/subscribers');
const { startWorkers } = require('./queues/worker');
const { installShutdownHandlers } = require('./lifecycle');

async function start() {
  await connect();
  if (!(await supportsTransactions())) {
    // Orders, inventory and auth rely on multi-document transactions.
    throw new Error('MongoDB must run as a replica set (or sharded cluster): transactions are required');
  }
  logger.info('MongoDB connected');

  registerSubscribers();
  if (env.RUN_WORKERS_IN_API) await startWorkers();

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info(
      `${env.APP_NAME} listening on http://localhost:${env.PORT} (docs: ${env.DOCS_ENABLED ? '/docs' : 'disabled'})`,
    );
  });
  // Keep-alive slightly above typical load balancer idle timeouts to avoid 502s.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  installShutdownHandlers(() => new Promise((resolve) => server.close(() => resolve())));
}

start().catch((err) => {
  logger.fatal({ err }, 'Failed to start server');
  process.exit(1);
});
