'use strict';

const logger = require('./utils/logger');
const { disconnect } = require('./database/connection');
const redis = require('./services/redis');
const { closeQueues } = require('./queues');
const { stopWorkers } = require('./queues/worker');

/** Ordered shutdown of shared resources. */
async function closeResources() {
  await stopWorkers();
  await closeQueues();
  await disconnect().catch(() => {});
  await redis.closeAll();
}

/**
 * Installs signal handlers that stop accepting work, drain in-flight work and close
 * connections, with a hard timeout so a stuck dependency can't block a deploy.
 */
function installShutdownHandlers(stopAccepting, { timeoutMs = 15_000 } = {}) {
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down gracefully');
    const timer = setTimeout(() => {
      logger.error('Graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, timeoutMs);
    timer.unref();
    try {
      await stopAccepting();
      await closeResources();
      logger.info('Shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'Error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => logger.error({ err: reason }, 'Unhandled promise rejection'));
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught exception');
    shutdown('uncaughtException');
  });
}

module.exports = { closeResources, installShutdownHandlers };
