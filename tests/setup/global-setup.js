'use strict';

/**
 * Runs once before the integration / e2e suites:
 *  1. starts an in-memory MongoDB replica set (transactions need one) unless TEST_MONGODB_URI is set;
 *  2. drops the test database and applies every migration + index definition, exactly like a deploy.
 * The URI is exported through process.env, which Jest workers inherit.
 */
module.exports = async function globalSetup() {
  if (!process.env.TEST_MONGODB_URI) {
    const { MongoMemoryReplSet } = require('mongodb-memory-server');
    const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    globalThis.__MONGO_REPLSET__ = replSet;
    process.env.TEST_MONGODB_URI = replSet.getUri('node_mongo_test');
  }
  require('./env');
  const env = require('../../src/config/env');
  if (!/test/.test(new URL(env.MONGODB_URI).pathname)) {
    throw new Error(`Refusing to run tests against a non-test database (${new URL(env.MONGODB_URI).pathname})`);
  }
  const { connect, disconnect, mongoose } = require('../../src/database/connection');
  const { createMigrator, syncIndexes } = require('../../src/database/migrator');
  await connect();
  await mongoose.connection.db.dropDatabase();
  await createMigrator().up();
  await syncIndexes();
  await disconnect();
};
