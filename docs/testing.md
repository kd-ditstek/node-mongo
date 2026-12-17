# Testing

## Running the tests

```bash
npm test                     # every project (unit, integration, e2e)
npm run test:unit            # pure functions, no database
npm run test:integration     # HTTP + MongoDB + Redis per module
npm run test:e2e             # full business workflow
npm run test:coverage        # with coverage report in coverage/
npx jest tests/integration/auth.test.js -t "refresh"   # one file / one test
```

Requirements:

- **Redis** reachable at `redis://127.0.0.1:6379/2` (override with `TEST_REDIS_URL`). Tests use the
  `nmg-test:` key prefix and delete only those keys. They never flush the database, so a shared local Redis is safe.
- **MongoDB**: by default the global setup starts an in-memory **replica set** with
  `mongodb-memory-server` (transactions need one). The first run downloads a `mongod` binary into
  `~/.cache/mongodb-binaries`. To use a `mongod` already installed instead:
  `MONGOMS_SYSTEM_BINARY=/usr/bin/mongod npm test`.
  To test against an existing replica set (for example the Compose one), set
  `TEST_MONGODB_URI=mongodb://127.0.0.1:27018/node_mongo_test?directConnection=true`. The database is
  **dropped** at the start of the run, so never point it at real data.

Before the suites start, the global setup drops the test database, runs the migrations (collections,
`$jsonSchema` validators) and syncs indexes. Each integration file resets collections in `beforeEach`
through `tests/helpers`. Suites run serially (`maxWorkers: 1`) because they share one database.

Test configuration lives in `tests/setup/env.js`. `.env` is ignored. Any variable can be overridden
with a `TEST_` prefix. Uploads go to `storage/test-uploads` (removed afterwards). Email uses a
JSON transport, and webhook tests run a local HTTP receiver with `WEBHOOK_ALLOW_PRIVATE_URLS=true`.

## Layout

| Folder | Scope |
|---|---|
| `tests/unit` | Crypto, CSV, file signatures, sanitising/redaction, templates, URL guard, webhook signatures, authorisation, validators, error handler, OpenAPI generation, data helpers |
| `tests/integration` | `auth`, `tenancy-rbac-users`, `catalog`, `orders-and-inventory`, `files`, `background-jobs-and-webhooks`, `reports-notifications-audit` |
| `tests/e2e` | `order-workflow`: organization onboarding → staff → catalogue → stock → customer order → fulfilment → reports, plus a sweep of 23 endpoints for leaked `_id`, `__v`, password hashes, tokens and secrets |
| `tests/helpers` | `resetDatabase`, `clearRedis`, `createOrganization`, `createUser`, `actor` (create a user and log in), `authed`, `createProduct`, `createWarehouse`, `stockOf`, `waitFor`, `fakeMailer` |

Mandatory scenarios from the requirements and where they are covered:

| Scenario | File |
|---|---|
| Registration, login, refresh rotation, reuse detection, logout, lockout, password reset, email verification | `integration/auth` |
| Permission denied / allowed per role, privilege escalation, custom roles | `integration/tenancy-rbac-users` |
| Cross-tenant isolation (read, update, delete, list, aggregate) | `integration/tenancy-rbac-users`, `e2e/order-workflow` |
| Validation errors and response envelopes | every integration file, `unit/error-handler` |
| Product search, filters, facets, bulk create (partial success), soft delete | `integration/catalog` |
| Stock reservation, concurrent orders without overselling, cancellation release, shipping deduction, idempotency | `integration/orders-and-inventory` |
| Upload validation (size, type, magic bytes), private access, delete rights | `integration/files` |
| Queue processing, retries, webhook signing, retries with backoff, redelivery, SSRF guard | `integration/background-jobs-and-webhooks` |
| Reports, exports (CSV/XLSX), notifications and preferences, audit trail and redaction | `integration/reports-notifications-audit` |

Current result: 19 suites, 159 tests. Coverage: 86% of lines, 82% of statements, 79% of functions,
67% of branches (`npm run test:coverage`).

## Writing tests

- Use `actor({ organization, role })` to get a user with an authenticated `api` agent instead of
  building tokens by hand.
- Assert the envelope (`success`, `code`) as well as the HTTP status.
- Never assert on log output. Assert on audit entries, notifications or stored state instead.
- For asynchronous work (queues, events), start the workers in the suite and use `waitFor(fn)`
  rather than fixed sleeps.
- Every new endpoint needs at least: a success case, a permission-denied case and, for tenant data,
  a cross-tenant case.
