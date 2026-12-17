# Node-Mongo – Enterprise Backend Starter Kit

A production-ready REST API foundation built with **Node.js 24, Express 5, MongoDB (Mongoose 9),
Redis and BullMQ**. Use it as the starting point for multi-tenant business applications: it ships
with authentication, RBAC, organization isolation, master data, an inventory and order workflow,
files, notifications, audit logs, webhooks, reports, background jobs, Docker, CI and tests.

| | |
|---|---|
| Runtime | Node.js ≥ 22 (24 recommended), CommonJS |
| HTTP | Express 5, Helmet, CORS allowlist, Redis-backed rate limiting |
| Data | MongoDB ≥ 7 as a **replica set** (transactions), Mongoose 9, Decimal128 money |
| Validation | Zod 4 (also generates the OpenAPI schemas) |
| Auth | JWT access tokens + rotating, hashed refresh tokens with reuse detection, Argon2id |
| Jobs | BullMQ on Redis: email, notification fan-out, webhooks, report exports, maintenance |
| Docs | Swagger UI at `/docs`, `docs/openapi.json`, Postman collection |
| Tests | Jest + Supertest + mongodb-memory-server: 159 unit, integration and e2e tests |

## Quick start

```bash
cp .env.example .env          # development defaults; change the secrets for anything shared
npm ci
docker compose up -d mongo redis mailpit
npm run db:migrate            # collections, validators, indexes
npm run db:seed               # system roles, super admin, demo organizations and data
npm run dev                   # http://localhost:4100  (Swagger UI: /docs)
```

Run everything in containers instead: `docker compose up -d --build` (API on port 4100, a separate
worker, and a one-off migrate + seed job).

### Demo accounts (development seed)

| Email | Role | Organization |
|---|---|---|
| `superadmin@example.com` / `SuperAdmin@123` | Super Admin (platform) | any |
| `admin@acme.test` | Organization Admin | Acme Retail |
| `manager@acme.test` | Manager | Acme Retail |
| `employee@acme.test` | Employee | Acme Retail |
| `customer@acme.test`, `customer2@acme.test` | Customer | Acme Retail |
| `admin@globex.test` | Organization Admin | Globex Supplies |

Demo password: `Password@123`. Emails are captured by Mailpit at http://localhost:8026. The demo
seeder never runs in production.

## Modules

| Module | Highlights |
|---|---|
| Authentication | Register into an organization, email verification, login with lockout, refresh rotation, logout, sessions, forgot / reset / change password |
| Users | Organization members, invitations of existing accounts, status, role assignment with an escalation guard |
| RBAC | `resource:action` permissions, system roles (Org Admin, Manager, Employee, Customer), custom roles per organization, Super Admin flag |
| Organizations | Multi-tenancy with memberships; the active organization comes from the token or `X-Organization-Id`. Settings, status, stats |
| Master data | Category tree (materialised ancestors), products with Decimal prices, attributes, metadata, text search, facets, bulk create / update / delete, soft delete and restore |
| Advanced MongoDB | Aggregations (`$facet`, `$lookup`, `$bucket`, `$dateTrunc`), geo queries (`$geoNear`), text indexes, partial unique indexes, transactions, `$jsonSchema` validators |
| Inventory & orders | Warehouses, stock-in / adjust / transfer / reserve / release with a movement ledger, atomic no-oversell updates, an order lifecycle with reservations, Idempotency-Key |
| Files | Local or S3 storage, MIME allowlist + magic-byte checks, private files, authenticated downloads |
| Notifications | In-app inbox and email, templates with per-organization overrides, user preferences, low-stock alerts |
| Audit logs | Immutable, tenant-scoped trail with request id, IP, user agent and field diffs; secrets redacted |
| Webhooks | Signed (HMAC-SHA256) deliveries with retries and exponential backoff, delivery history, redelivery, SSRF protection |
| Reports | Dashboard, sales, product performance, inventory valuation, orders and a platform overview; JSON, CSV or Excel; background exports |

## Common commands

| Command | Purpose |
|---|---|
| `npm run dev` / `npm start` | API with / without file watching |
| `npm run worker` | Background job worker (separate process) |
| `npm run db:migrate` · `db:migrate:status` · `db:indexes` | Apply migrations and sync indexes |
| `npm run db:seed` · `db:seed:base` · `db:reset` | Seed data (base = roles + super admin only); reset drops the database (not in production) |
| `npm test` · `test:unit` · `test:integration` · `test:e2e` · `test:coverage` | Tests |
| `npm run lint` · `format` | ESLint and Prettier |
| `npm run build` | Syntax check, application load, OpenAPI generation (used in CI and Docker) |
| `npm run docs:generate` | Regenerate `docs/openapi.json` and the Postman collection |
| `npm run audit:deps` | Production dependency audit |

## API conventions

All endpoints live under `/api/v1`. Successful responses:

```json
{ "success": true, "message": "Products fetched successfully", "data": [], "meta": { "requestId": "req_…", "timestamp": "…", "page": 1, "limit": 20, "total": 0, "totalPages": 0 } }
```

Errors:

```json
{ "success": false, "message": "Validation failed", "code": "VALIDATION_ERROR", "errors": [{ "field": "price", "message": "…", "location": "body" }], "requestId": "req_…" }
```

See [docs/api.md](docs/api.md) for pagination, filtering, error codes, idempotency and examples.

## Documentation

- [Architecture](docs/architecture.md): layers, request lifecycle, tenancy, events and jobs, extending the starter
- [Database](docs/database.md): collections, indexes, validators, transactions, migrations and seeding
- [Authentication & authorization](docs/authentication.md): tokens, sessions, RBAC, multi-tenancy
- [API guide](docs/api.md): conventions, error codes, idempotency, webhooks and reports
- [Environment variables](docs/environment.md)
- [Deployment](docs/deployment.md): Docker, CI/CD, production checklist
- [Testing](docs/testing.md)
- [Security policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)
- [Phase 1 gap analysis](docs/phase-1-gap-analysis.md): review of the original sample and the decisions behind this rebuild

## Project layout

```
src/
  app.js, server.js, worker.js, routes.js, lifecycle.js
  config/          validated environment
  database/        connection, transactions, plugins (tenant, soft delete), migrations, seeders
  modules/<name>/  model(s), routes (validation + OpenAPI), service (business logic)
  middlewares/     authentication, authorization, idempotency, uploads, errors, logging, metrics
  events/          domain event bus and subscribers (webhooks, notifications)
  queues/          BullMQ queues, worker and processors
  services/        cache, mailer, password hashing, Redis, storage drivers, metrics
  utils/           responses, errors, pagination, request context, crypto, CSV, sanitizing
tests/             unit, integration and e2e suites with shared helpers
scripts/           migrate, seed, build, docs generation, storage init
```
