'use strict';

const os = require('node:os');
const mongoose = require('./mongoose');
const env = require('../config/env');
const logger = require('../utils/logger');

const connection = mongoose.connection;

let closing = false;
connection.on('disconnected', () =>
  closing ? logger.info('MongoDB connection closed') : logger.warn('MongoDB disconnected'),
);
connection.on('reconnected', () => logger.info('MongoDB reconnected'));
connection.on('error', (err) => logger.error({ err: err.message }, 'MongoDB connection error'));

async function connect(uri = env.MONGODB_URI) {
  if (connection.readyState === 1) return connection;
  await mongoose.connect(uri, {
    maxPoolSize: env.MONGODB_MAX_POOL_SIZE,
    serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    appName: env.APP_NAME,
    // The driver otherwise loads `os` through a dynamic import(), which fails inside VM sandboxes
    // (Jest) and silently produces an invalid handshake. Supplying it explicitly is equivalent.
    runtimeAdapters: { os },
  });
  logger.info({ db: connection.name }, 'MongoDB connected');
  return connection;
}

async function disconnect() {
  if (connection.readyState === 0) return;
  closing = true;
  try {
    await mongoose.disconnect();
  } finally {
    closing = false;
  }
}

async function ping() {
  const res = await connection.db.admin().command({ ping: 1 });
  return res.ok === 1;
}

/** Transactions require a replica set or sharded cluster (standalone servers reject them). */
async function supportsTransactions() {
  const hello = await connection.db.admin().command({ hello: 1 });
  return Boolean(hello.setName || hello.msg === 'isdbgrid');
}

module.exports = { mongoose, connection, connect, disconnect, ping, supportsTransactions };
