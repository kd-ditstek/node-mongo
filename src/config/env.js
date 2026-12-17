'use strict';

const path = require('node:path');
const { z } = require('zod');

// Load .env only outside of tests; tests set their own environment in tests/setup/env.js.
if (process.env.NODE_ENV !== 'test') {
  require('dotenv').config({ quiet: true });
}

const bool = (def) =>
  z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return def;
      if (typeof v === 'boolean') return v;
      return ['true', '1', 'yes', 'on'].includes(v.toLowerCase());
    });

const list = (def) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : v.split(',')).map((s) => s.trim()).filter(Boolean));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  APP_NAME: z.string().default('Node-Mongo Starter'),
  APP_URL: z.string().url().default('http://localhost:4000'),
  FRONTEND_URL: z.string().url().default('http://localhost:3000'),
  API_PREFIX: z.string().default('/api/v1'),
  TRUST_PROXY: z.string().default('loopback'),
  CORS_ORIGINS: list(['http://localhost:3000']),

  MONGODB_URI: z
    .string()
    .regex(/^mongodb(\+srv)?:\/\//, 'MONGODB_URI must be a mongodb:// or mongodb+srv:// connection string'),
  MONGODB_MAX_POOL_SIZE: z.coerce.number().int().positive().default(20),
  MONGODB_SERVER_SELECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  MONGODB_AUTO_INDEX: bool(undefined),
  MONGODB_DEBUG: bool(false),

  REDIS_URL: z.string().default('redis://localhost:6379'),
  REDIS_KEY_PREFIX: z.string().default('nmg:'),
  CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(300),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_ISSUER: z.string().default('node-mongo-starter'),
  JWT_AUDIENCE: z.string().default('node-mongo-api'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),

  AUTH_MAX_LOGIN_ATTEMPTS: z.coerce.number().int().positive().default(5),
  AUTH_LOCK_MINUTES: z.coerce.number().int().positive().default(15),
  AUTH_REQUIRE_EMAIL_VERIFICATION: bool(true),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().positive().default(30),
  EMAIL_VERIFICATION_TTL_HOURS: z.coerce.number().int().positive().default(48),

  ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be 64 hex characters (32 bytes)'),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_ENABLED: bool(true),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  LOG_PRETTY: bool(false),

  MAIL_HOST: z.string().default('localhost'),
  MAIL_PORT: z.coerce.number().int().default(1025),
  MAIL_SECURE: bool(false),
  MAIL_USER: z.string().optional(),
  MAIL_PASSWORD: z.string().optional(),
  MAIL_FROM: z.string().default('Node-Mongo Starter <no-reply@example.com>'),

  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_PATH: z.string().default('storage/uploads'),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_ENDPOINT: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool(false),
  UPLOAD_MAX_FILE_SIZE_MB: z.coerce.number().positive().default(10),
  UPLOAD_MAX_FILES: z.coerce.number().int().positive().max(50).default(10),
  UPLOAD_ALLOWED_TYPES: list([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'application/pdf',
    'text/csv',
    'text/plain',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ]),

  QUEUE_PREFIX: z.string().default('nmg-queue'),
  RUN_WORKERS_IN_API: bool(false),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(5),

  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  WEBHOOK_ALLOW_PRIVATE_URLS: bool(false),
  WEBHOOK_DEFAULT_MAX_RETRIES: z.coerce.number().int().min(0).max(20).default(5),
  WEBHOOK_RETRY_BASE_DELAY_MS: z.coerce.number().int().positive().default(10_000),
  WEBHOOK_DELIVERY_RETENTION_DAYS: z.coerce.number().int().positive().default(30),

  IDEMPOTENCY_TTL_HOURS: z.coerce.number().int().positive().default(24),
  REPORT_MAX_EXPORT_ROWS: z.coerce.number().int().positive().default(50_000),

  DOCS_ENABLED: bool(undefined),
  METRICS_ENABLED: bool(true),
  METRICS_TOKEN: z.string().optional(),

  LOW_STOCK_THRESHOLD: z.coerce.number().int().min(0).default(5),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  // Logger depends on config, so we use stderr directly here.
  process.stderr.write(`Invalid environment configuration:\n${issues}\n`);
  process.exit(1);
}

const env = parsed.data;

if (env.DOCS_ENABLED === undefined) env.DOCS_ENABLED = env.NODE_ENV !== 'production';
// Building indexes on every boot is convenient in development but must be a deliberate,
// migration-driven step in production (`npm run db:migrate` syncs indexes).
if (env.MONGODB_AUTO_INDEX === undefined) env.MONGODB_AUTO_INDEX = env.NODE_ENV !== 'production';

if (env.NODE_ENV === 'production') {
  const weak = [/change[-_]?me/i, /^dev[-_]/i, /example/i];
  for (const key of ['JWT_ACCESS_SECRET', 'ENCRYPTION_KEY']) {
    if (weak.some((re) => re.test(env[key])) || /^0+$/.test(env[key])) {
      process.stderr.write(`Refusing to start: ${key} looks like a placeholder value.\n`);
      process.exit(1);
    }
  }
}

env.isProduction = env.NODE_ENV === 'production';
env.isTest = env.NODE_ENV === 'test';
env.rootDir = path.resolve(__dirname, '..', '..');

module.exports = Object.freeze(env);
