# Architecture

## Overview

```
          HTTP                                   Redis
 client ───────► Express app (src/app.js) ───────► cache · rate limits · session denylist
                    │                                 │
                    │ routes → services → models      │ BullMQ queues
                    ▼                                 ▼
                 MongoDB replica set  ◄────────  worker (src/worker.js)
                 (Mongoose 9)                      email · notifications · webhooks · reports · maintenance
```

- **API process** (`src/server.js`): HTTP only by default. `RUN_WORKERS_IN_API=true` also runs the
  queue workers in-process, which is handy locally.
- **Worker process** (`src/worker.js`): runs the BullMQ workers and scheduled jobs. Scale it
  independently of the API.
- **MongoDB** must be a replica set (or sharded cluster): orders, inventory, registration and token
  rotation use multi-document transactions. The server refuses to start on a standalone node.
- **Redis** backs the cache, rate limiting, the session denylist and BullMQ.

## Layers

| Layer | Location | Responsibility |
|---|---|---|
| Routes | `src/modules/<m>/<m>.routes.js` | Declared with `createRouter()`: auth, permission, Zod validation, OpenAPI metadata, status codes. No business logic |
| Services | `src/modules/<m>/<m>.service.js` | Business rules, transactions, audit entries, events |
| Models | `src/modules/<m>/<m>.model.js` | Mongoose schemas, indexes, plugins |
| Cross-cutting | `src/middlewares`, `src/database/plugins`, `src/utils` | Tenancy, soft delete, errors, responses, pagination, request context |
| Side effects | `src/events`, `src/queues` | Event bus → subscribers → queues → processors |

`createRouter()` (`src/utils/router.js`) builds the middleware chain for each endpoint in a fixed
order: rate limiter → authentication (unless `public`) → super-admin check or `authorize(permission)` →
idempotency (optional) → multipart upload (optional) → Zod validation of params, query and body →
handler. It also registers the endpoint in the OpenAPI registry, so the docs cannot drift from the code.

## Request lifecycle

1. `request-context` assigns a request id (or accepts a well-formed `X-Request-Id`) and opens an
   AsyncLocalStorage context holding the id, IP and user agent.
2. `http-logger` (Pino) and `metrics` (Prometheus histogram) instrument the request.
3. `authenticate` verifies the JWT (signature, issuer, audience, `typ: access`), rejects revoked
   sessions, resolves the active organization (token `org` claim or `X-Organization-Id`), loads the
   membership and permissions (`buildPrincipal`), and stores `user` and `organizationId` in the
   request context.
4. The service runs. Every tenant-scoped query reads the organization from the request context.
5. The response helpers (`success`, `paginated`) build the envelope; the Express JSON replacer turns
   Decimal128 into strings. Errors are normalised by `error-handler`.

## Multi-tenancy

Tenant isolation lives in the data layer (`src/database/plugins/tenant.plugin.js`) instead of being
repeated in every service:

- Organization-owned schemas get an indexed, required `organizationId` and the plugin.
- **Reads, updates, deletes, counts and aggregations** get `organizationId` injected into their
  filter (for aggregations, into the first `$match`, `$geoNear.query`, or after a leading `$text` match).
- **Inserts** (`save`, `create`, `insertMany`, `bulkWrite` inserts) are stamped with the active
  organization. A document that names another organization is rejected (`CROSS_TENANT_WRITE`).
- **Updates** cannot change `organizationId`.
- **Fail closed:** without an active organization the operation throws `ORGANIZATION_CONTEXT_REQUIRED`
  (400) instead of returning everything.
- Escape hatches are explicit: `runAsSystem(fn)` for platform code (authentication lookups, super-admin
  reports, maintenance) and `.setOptions({ skipTenant: true })` for single queries that filter by
  organization themselves.
- Roles use `shared` mode: reads return the organization's own roles plus the system roles
  (`organizationId: null`); writes only touch the organization's own roles.

Global collections (users, organizations, refresh tokens, user tokens, notifications owned by a user)
do not use the plugin and are always queried by explicit keys.

## Transactions and consistency

`withTransaction(fn)` (`src/database/transaction.js`) wraps `connection.transaction()`. Mongoose's
`transactionAsyncLocalStorage` makes every query inside `fn` join the session automatically, so
services do not pass sessions around. It provides `tx.afterCommit(cb)` for side effects. These run
only after a successful commit, never for a rolled-back attempt, and only once even when the driver
retries a transient conflict.

Inventory uses **guarded atomic updates**: one `findOneAndUpdate` with an `$expr` condition
(`quantity + Δq ≥ 0`, `reserved + Δr ≥ 0`, `reserved + Δr ≤ quantity + Δq`). Two requests can never
both take the last unit: one update matches, the other gets `409 INSUFFICIENT_STOCK`. A `$jsonSchema`
validator on the collection enforces the same invariant as a second line of defence.

## Events and background jobs

```
service ──publish(event, data, { tx })──► event bus ──► subscribers (src/events/subscribers.js)
                                                         ├─ webhooks.dispatch → WebhookDelivery + queue "webhooks"
                                                         ├─ order events → notifications.notify
                                                         └─ inventory.low_stock → notifyMany → queue "notifications"
notifications.notify (email channel) ──► queue "email"
reports.requestExport ──► queue "reports" ──► file stored + "report_ready" notification
scheduler ──► queue "maintenance" (daily token cleanup)
```

- Queue names: `email`, `notifications`, `webhooks`, `reports`, `maintenance` (`src/queues/index.js`).
- Each job runs in its own context (`job_<queue>_<id>` request id). Processors that touch
  tenant data call `runWithTenant(organizationId, …)`.
- Retries use exponential backoff. Webhook attempts = endpoint `maxRetries + 1`.
- Secrets needed by an email (verification or reset links) travel only in the job payload, which
  is removed after processing. The stored notification has a generic body.
- Monitor queues at `GET /api/v1/admin/queues` (super admin) and through the `app_jobs_*` metrics.

## Caching

`src/services/cache.js` wraps Redis with JSON values, TTLs and namespaces. Product listings are cached
per organization (`products:<organizationId>`) and invalidated on every catalogue or stock change.
The dashboard report is cached for 60 seconds. When Redis is unavailable the cache degrades to a miss.

## Observability

- Structured JSON logs (Pino) with request ids and redaction of credentials, tokens and auth headers.
- `GET /health` (liveness), `GET /health/ready` (MongoDB and Redis reachable; names and up/down only).
- `GET /metrics` (Prometheus): HTTP latency, job durations and outcomes, webhook deliveries, orders
  created, Node.js runtime metrics. Protect it with `METRICS_TOKEN`.

## Extending the starter

To add a module (for example `suppliers`):

1. **Model** `src/modules/suppliers/supplier.model.js`: require `../../database/mongoose`, add
   `schema.plugin(tenantPlugin)` for organization-owned data (and `softDeletePlugin` if needed),
   declare indexes that start with `organizationId`, mark internal fields `select: false` / `hidden: true`.
   Register it in `src/database/models.js`.
2. **Permissions** in `src/modules/permissions/permissions.catalog.js` (`suppliers:read`,
   `suppliers:manage`), and add them to the relevant system roles. Re-run `npm run db:seed` to update
   existing databases.
3. **Service** with the business rules: `withTransaction` for multi-step writes, `audit.record` for
   important changes, `events.publish` for side effects (add the event to `EVENTS` to make it
   available to webhooks).
4. **Routes** with `createRouter({ basePath: '/suppliers', tag: 'Suppliers' })`, Zod schemas from
   `src/validators/common.js`, and `paginate()` for lists. Add the router to `src/routes.js`.
5. **Migration** if you need collection validators or data changes. Index definitions are synced
   automatically by `npm run db:migrate`.
6. **Tests** (integration: CRUD, permissions, tenant isolation) and `npm run docs:generate`.
