'use strict';

const common = {
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/tests/setup/env.js'],
};
const withDatabase = {
  ...common,
  globalSetup: '<rootDir>/tests/setup/global-setup.js',
  globalTeardown: '<rootDir>/tests/setup/global-teardown.js',
};

/** @type {import('jest').Config} */
module.exports = {
  // Integration and e2e suites share one MongoDB replica set and Redis database.
  maxWorkers: 1,
  testTimeout: 30_000,
  collectCoverageFrom: ['src/**/*.js', '!src/server.js', '!src/worker.js', '!src/database/seeders/**'],
  coverageReporters: ['text-summary', 'lcov'],
  projects: [
    { ...common, displayName: 'unit', testMatch: ['<rootDir>/tests/unit/**/*.test.js'] },
    { ...withDatabase, displayName: 'integration', testMatch: ['<rootDir>/tests/integration/**/*.test.js'] },
    { ...withDatabase, displayName: 'e2e', testMatch: ['<rootDir>/tests/e2e/**/*.test.js'] },
  ],
};
