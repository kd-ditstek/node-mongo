# Environment variables

Configuration is read from the process environment (and `.env` outside tests) and validated with Zod
at startup (`src/config/env.js`). Invalid configuration stops the process with a list of problems.
In production the process also refuses to start when `JWT_ACCESS_SECRET` or `ENCRYPTION_KEY` looks
like a placeholder. [`.env.example`](../.env.example) contains working development values.

Required: `MONGODB_URI`, `JWT_ACCESS_SECRET`, `ENCRYPTION_KEY`.

## Application

| Variable | Default | Description |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test` or `production` |
| `PORT` | `4000` | HTTP port |
| `APP_NAME` | `Node-Mongo Starter` | Used in logs, emails, docs, MongoDB `appName` |
| `APP_URL` | `http://localhost:4000` | Public API URL |
| `FRONTEND_URL` | `http://localhost:3000` | Used to build links in emails (verification, password reset) |
| `API_PREFIX` | `/api/v1` | Mount point of the API |
| `TRUST_PROXY` | `loopback` | Express `trust proxy` (`true`, `false`, hop count, or a list of IPs/CIDRs). Must be correct behind a load balancer for client IPs and rate limits |
| `CORS_ORIGINS` | `http://localhost:3000` | Comma-separated allowlist, or `*` (credentials disabled) |

## MongoDB

| Variable | Default | Description |
|---|---|---|
| `MONGODB_URI` | — | `mongodb://` or `mongodb+srv://` connection string to a replica set. Include the database name |
| `MONGODB_MAX_POOL_SIZE` | `20` | Connection pool size per process |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | `10000` | How long to wait for a reachable server |
| `MONGODB_AUTO_INDEX` | `true` (not production) / `false` (production) | Build indexes on startup. In production run `npm run db:migrate` instead |
| `MONGODB_DEBUG` | `false` | Log every Mongoose query (development only) |

## Redis

| Variable | Default | Description |
|---|---|---|
| `REDIS_URL` | `redis://localhost:6379` | Cache, rate limits, session denylist and BullMQ. Use `rediss://` with a password in production |
| `REDIS_KEY_PREFIX` | `nmg:` | Prefix of cache / rate-limit / denylist keys |
| `CACHE_TTL_SECONDS` | `300` | Default cache TTL |
| `QUEUE_PREFIX` | `nmg-queue` | BullMQ key prefix |

## Authentication

| Variable | Default | Description |
|---|---|---|
| `JWT_ACCESS_SECRET` | — | HS256 signing secret, at least 32 characters (use 48+ random bytes) |
| `JWT_ACCESS_EXPIRES_IN` | `15m` | Access token lifetime |
| `JWT_ISSUER` / `JWT_AUDIENCE` | `node-mongo-starter` / `node-mongo-api` | Bound into and verified on every token |
| `REFRESH_TOKEN_TTL_DAYS` | `30` | Refresh token lifetime |
| `AUTH_MAX_LOGIN_ATTEMPTS` | `5` | Failures before lockout |
| `AUTH_LOCK_MINUTES` | `15` | Lockout duration |
| `AUTH_REQUIRE_EMAIL_VERIFICATION` | `true` | Self-registered accounts must verify their email before logging in |
| `PASSWORD_RESET_TTL_MINUTES` | `30` | Reset link lifetime |
| `EMAIL_VERIFICATION_TTL_HOURS` | `48` | Verification link lifetime |
| `ENCRYPTION_KEY` | — | 64 hex characters (32 bytes): AES-256-GCM key for secrets at rest (webhook signing secrets). Changing it makes existing webhook secrets unreadable; rotate them afterwards |
| `SEED_SUPER_ADMIN_EMAIL` / `SEED_SUPER_ADMIN_PASSWORD` | — | Super admin created by `npm run db:seed`. Required in production |

## Rate limiting

| Variable | Default | Description |
|---|---|---|
| `RATE_LIMIT_ENABLED` | `true` | Global switch |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Window length |
| `RATE_LIMIT_MAX` | `300` | Requests per window per client on the API |
| `AUTH_RATE_LIMIT_MAX` | `20` | Requests per window per client on credential endpoints |

## Logging and monitoring

| Variable | Default | Description |
|---|---|---|
| `LOG_LEVEL` | `info` | `fatal` … `trace`, or `silent` |
| `LOG_PRETTY` | `false` | Human-readable logs (development only) |
| `DOCS_ENABLED` | `true` (not production) | Serve Swagger UI at `/docs` |
| `METRICS_ENABLED` | `true` | Serve `/metrics` |
| `METRICS_TOKEN` | — | When set, `/metrics` requires `Authorization: Bearer <token>` |

## Email

| Variable | Default | Description |
|---|---|---|
| `MAIL_HOST` / `MAIL_PORT` | `localhost` / `1025` | SMTP server (Mailpit locally) |
| `MAIL_SECURE` | `false` | Implicit TLS (port 465). STARTTLS is negotiated automatically when offered |
| `MAIL_USER` / `MAIL_PASSWORD` | — | SMTP credentials |
| `MAIL_FROM` | `Node-Mongo Starter <no-reply@example.com>` | Sender |

## File storage

| Variable | Default | Description |
|---|---|---|
| `STORAGE_DRIVER` | `local` | `local` or `s3` |
| `STORAGE_LOCAL_PATH` | `storage/uploads` | Directory for the local driver (relative to the project root) |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | — / `us-east-1` | S3 or S3-compatible storage. Leave the keys empty on AWS to use the instance or task role. The bucket must be private |
| `UPLOAD_MAX_FILE_SIZE_MB` | `10` | Per-file limit |
| `UPLOAD_MAX_FILES` | `10` | Files per batch upload |
| `UPLOAD_ALLOWED_TYPES` | images, PDF, CSV, text, XLSX, DOCX | Comma-separated MIME allowlist |

## Background jobs, webhooks and business settings

| Variable | Default | Description |
|---|---|---|
| `RUN_WORKERS_IN_API` | `false` | Run BullMQ workers inside the API process (convenient locally; use a separate worker in production) |
| `WORKER_CONCURRENCY` | `5` | Concurrent jobs per queue per worker process |
| `WEBHOOK_TIMEOUT_MS` | `10000` | Per-attempt timeout |
| `WEBHOOK_ALLOW_PRIVATE_URLS` | `false` | Allow endpoints on private / loopback addresses. **Development only** |
| `WEBHOOK_DEFAULT_MAX_RETRIES` | `5` | Default retries for new endpoints (0–20) |
| `WEBHOOK_RETRY_BASE_DELAY_MS` | `10000` | Backoff base: attempt *n* waits base × 2^(n−1) |
| `WEBHOOK_DELIVERY_RETENTION_DAYS` | `30` | Delivery history retention (TTL index; changing it requires `npm run db:indexes`) |
| `IDEMPOTENCY_TTL_HOURS` | `24` | How long idempotent responses are kept |
| `REPORT_MAX_EXPORT_ROWS` | `50000` | Row cap for exports and the inventory report |
| `LOW_STOCK_THRESHOLD` | `5` | Fallback threshold when neither the stock record nor the organization sets one |

## Tests

Tests ignore `.env` and use `tests/setup/env.js`. Override any value with a `TEST_` prefix (for example
`TEST_REDIS_URL`, or `TEST_MONGODB_URI` to use an existing replica set instead of the in-memory one).
See [testing.md](testing.md).
