'use strict';

/**
 * Test environment: an isolated database, distinct Redis key / queue prefixes and fast retry
 * settings, so tests never touch development or production data.
 * MONGODB_URI is provided by global-setup (in-memory replica set) unless TEST_MONGODB_URI is set
 * (CI points it at a MongoDB service container). Any value can be overridden with a TEST_ prefix.
 */
const defaults = {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/node_mongo_test',
  REDIS_URL: 'redis://127.0.0.1:6379/2',
  REDIS_KEY_PREFIX: 'nmg-test:',
  QUEUE_PREFIX: 'nmg-test-queue',
  JWT_ACCESS_SECRET: 'test-access-secret-that-is-definitely-longer-than-32-chars',
  ENCRYPTION_KEY: 'a'.repeat(64),
  RATE_LIMIT_ENABLED: 'false',
  AUTH_REQUIRE_EMAIL_VERIFICATION: 'false',
  STORAGE_DRIVER: 'local',
  STORAGE_LOCAL_PATH: 'storage/test-uploads',
  UPLOAD_MAX_FILE_SIZE_MB: '1',
  WEBHOOK_ALLOW_PRIVATE_URLS: 'true',
  WEBHOOK_RETRY_BASE_DELAY_MS: '50',
  WEBHOOK_TIMEOUT_MS: '2000',
  MAIL_HOST: '127.0.0.1',
  MAIL_PORT: '1025',
  DOCS_ENABLED: 'true',
  RUN_WORKERS_IN_API: 'false',
  MONGODB_AUTO_INDEX: 'false',
  LOG_LEVEL: 'silent',
};

process.env.NODE_ENV = 'test';
for (const [key, value] of Object.entries(defaults)) {
  if (process.env[key] === undefined || key === 'NODE_ENV') process.env[key] = value;
}
for (const key of Object.keys(defaults)) {
  if (process.env[`TEST_${key}`]) process.env[key] = process.env[`TEST_${key}`];
}
