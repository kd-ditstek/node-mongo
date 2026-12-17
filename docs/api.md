# API guide

- Base path: `/api/v1`. Interactive docs: `/docs` (Swagger UI) and `/docs/openapi.json` when
  `DOCS_ENABLED=true` (the default outside production).
- Static spec: [`docs/openapi.json`](openapi.json). Postman collection:
  [`docs/postman/collection.json`](postman/collection.json). Run *Auth → Log in* first; the collection
  stores the tokens automatically. Both are generated from the code with `npm run docs:generate`.

## Requests

| Header | When |
|---|---|
| `Authorization: Bearer <accessToken>` | every non-public endpoint |
| `X-Organization-Id: <id>` | optional: act in another organization you belong to (super admins: any) |
| `Idempotency-Key: <8–128 chars>` | required on `POST /orders` |
| `X-Request-Id` | optional: your correlation id (echoed back, stored in logs and audit entries) |

- JSON bodies up to 1 MB. Unknown body fields are stripped. Ids are 24-character hex ObjectIds.
- Query strings are parsed flat: `?a[b]=c` is not turned into an object, and a value such as
  `{"$ne":1}` is a plain string. MongoDB operators cannot be injected.
- Money is sent as numbers with at most two decimals (`19.99`) and returned as strings (`"19.99"`).

## Responses

```json
{
  "success": true,
  "message": "Orders fetched successfully",
  "data": [ { "id": "…", "orderNumber": "ACME-20261217-0A482F2A", "total": "60.27" } ],
  "meta": { "requestId": "req_…", "timestamp": "2026-12-17T10:00:00.000Z", "page": 1, "limit": 20, "total": 42, "totalPages": 3 }
}
```

```json
{
  "success": false,
  "message": "Validation failed",
  "code": "VALIDATION_ERROR",
  "errors": [{ "field": "items.0.quantity", "message": "Too big: expected number to be <=10000", "location": "body" }],
  "requestId": "req_…"
}
```

### Lists

`?page=1&limit=20&sortBy=createdAt&sortOrder=desc&search=…` plus module filters. `limit` is capped at
100. `sortBy` accepts only the fields documented for each endpoint. A stable `_id` tie-breaker keeps
pages consistent.

Examples:

```
GET /products?search=laptop&categoryId=<id>&minPrice=100&maxPrice=1500&tags=wireless,audio&tagsMode=all&inStock=true
GET /products?attr=ram:16GB&meta=warrantyYears:2&brand=Contoso&status=active
GET /products/facets?categoryId=<id>
GET /warehouses/nearby?lng=-73.98&lat=40.75&radiusKm=50&productId=<productId>
GET /inventory?lowStock=true&warehouseId=<id>
GET /orders?status=pending&from=2026-12-01&to=2026-12-31
GET /audit-logs?entity=order&entityId=<id>&action=status_change
```

## Status and error codes

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `BAD_REQUEST`, `ORGANIZATION_CONTEXT_REQUIRED`, `CATEGORY_CYCLE`, `FILE_TYPE_MISMATCH`, `UNSUPPORTED_FILE_TYPE`, `EMPTY_FILE`, `IDEMPOTENCY_KEY_REQUIRED`, `INVALID_IDEMPOTENCY_KEY`, `INVALID_TOKEN`, `INVALID_CURRENT_PASSWORD`, `WAREHOUSE_INACTIVE` | Malformed or unprocessable request |
| 401 | `UNAUTHORIZED`, `TOKEN_EXPIRED`, `SESSION_REVOKED`, `INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN`, `REFRESH_TOKEN_EXPIRED`, `REFRESH_TOKEN_REVOKED`, `REFRESH_TOKEN_REUSED` | Missing, invalid or revoked credentials |
| 403 | `FORBIDDEN`, `NOT_A_MEMBER`, `ORGANIZATION_DISABLED`, `ACCOUNT_DISABLED`, `EMAIL_NOT_VERIFIED`, `PRIVILEGE_ESCALATION`, `CROSS_TENANT_WRITE`, `AUDIT_LOG_IMMUTABLE` | Authenticated but not allowed |
| 404 | `NOT_FOUND`, `ROUTE_NOT_FOUND` | Unknown resource, or one in another organization |
| 409 | `DUPLICATE`, `CONFLICT`, `INSUFFICIENT_STOCK`, `INVALID_STATUS_TRANSITION`, `ROLE_IN_USE`, `CATEGORY_NOT_EMPTY`, `WAREHOUSE_NOT_EMPTY`, `IDEMPOTENCY_IN_PROGRESS`, `INTEGRITY_VIOLATION`, `RETRYABLE_CONFLICT` | Conflicts with the current state |
| 413 | `PAYLOAD_TOO_LARGE` | Body or upload too large |
| 422 | `VALIDATION_ERROR`, `IDEMPOTENCY_KEY_REUSED` | Field-level validation errors |
| 423 | `ACCOUNT_LOCKED` | Too many failed logins |
| 429 | `TOO_MANY_REQUESTS` | Rate limited (`Retry-After` header) |
| 500 | `INTERNAL_ERROR` | Unexpected error (details only in logs) |
| 503 | `SERVICE_UNAVAILABLE` | Database temporarily unreachable |

## Orders and idempotency

`POST /orders` requires an `Idempotency-Key`:

- The first request runs and its 2xx response is stored for `IDEMPOTENCY_TTL_HOURS`.
- Repeating the same key with the same body returns the stored response with `Idempotent-Replayed: true`.
- The same key with a different body is rejected: `422 IDEMPOTENCY_KEY_REUSED`.
- A duplicate sent while the first is still running gets `409 IDEMPOTENCY_IN_PROGRESS`. Retry later.
- Failed requests (non-2xx) release the key, so a corrected retry can use it again.

Order lifecycle: `pending → confirmed → shipped → delivered`, and `pending | confirmed → cancelled`.
Placing an order **reserves** stock (warehouse priority order, falling back to the next warehouse that
can serve the whole line). Shipping **deducts** it, and cancelling **releases** it. Every step writes
stock movements, an audit entry and a domain event. Customers can create, read and cancel their own
orders. Staff with `orders:manage` change statuses.

## Bulk operations

| Endpoint | Behaviour |
|---|---|
| `POST /products/bulk` | Up to 500 products. Valid items are inserted and invalid ones reported with their index: `201` all inserted, `207` partial, `422` none |
| `PATCH /products/bulk` | `[{ id, set: { price, status, tags… } }]` in one `bulkWrite` |
| `POST /products/bulk-delete` | Soft-deletes up to 500 ids |

## Files

`POST /files` (multipart field `file`) or `POST /files/batch` (`files`, up to `UPLOAD_MAX_FILES`).
Optional fields: `visibility` (`organization` or `private`), `entityKind`, `entityId`. Content must
match its declared type (magic bytes). Download through `GET /files/:id/download`, which streams with
`Content-Disposition: attachment`. Storage URLs and keys are never exposed. Product images:
`POST /products/:id/images` (images only).

## Webhooks

Subscribe with `POST /webhooks` `{ url, events: ["order.created", …] | ["*"], maxRetries }`. The
response contains the signing secret **once** (`whsec_…`). `GET /webhooks/events` lists the events.

Each delivery is a `POST` with a JSON envelope:

```json
{ "id": "<event uuid>", "event": "order.created", "organizationId": "…", "occurredAt": "…", "requestId": "req_…", "data": { … } }
```

Headers: `X-Webhook-Id` (delivery), `X-Webhook-Event`, `X-Webhook-Event-Id` (same for every retry:
deduplicate on it), `X-Webhook-Timestamp`, and
`X-Webhook-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.

Verify the signature over the raw body, reject timestamps older than 5 minutes, and compare in
constant time:

```js
const crypto = require('node:crypto');
function verify(secret, rawBody, header) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return v1.length === expected.length && crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected));
}
```

Any non-2xx response, timeout (`WEBHOOK_TIMEOUT_MS`) or network error is retried with exponential
backoff (`WEBHOOK_RETRY_BASE_DELAY_MS × 2^(attempt-1)`) up to `maxRetries`. Redirects are not followed.
Inspect attempts with `GET /webhooks/:id/deliveries` and `GET /webhooks/deliveries/:deliveryId`,
re-send with `POST /webhooks/deliveries/:deliveryId/redeliver`, and test with `POST /webhooks/:id/test`.
URLs resolving to private, loopback or metadata addresses are rejected unless
`WEBHOOK_ALLOW_PRIVATE_URLS=true` (development only).

## Reports

`GET /reports/:type?format=json|csv|xlsx&from=&to=` with `type`:

| Type | Content | Extra filters |
|---|---|---|
| `dashboard` | KPIs, orders by status, revenue by day, top products, recent orders, stock and catalogue counters (JSON only) | — |
| `sales` | Orders, units, revenue, average order value and cancellations per period | `groupBy=day|week|month` |
| `products` | Units, revenue and revenue share per product | `categoryId`, `sortBy=revenue|units`, `limit` |
| `inventory` | Stock valuation (cost and retail) and status per product × warehouse | `warehouseId`, `lowStockOnly` |
| `orders` | Order list with status summary (paginated in JSON) | `status`, `customerId`, `page`, `limit` |
| `organizations` | Cross-tenant overview: members, products, orders, revenue (super admin) | — |

Dates default to the last 30 days, and ranges are limited to two years. Revenue excludes cancelled
orders, and periods use the organization's timezone. Large exports run in the background:
`POST /reports/:type/exports { format, filters }` → `GET /reports/exports/:jobId`. The file is stored
as a private file, and the requester gets a `report_ready` notification.

## Notifications

`GET /notifications` (own inbox; `?unread=true`), `GET /notifications/unread-count`,
`PATCH /notifications/:id/read|unread`, `POST /notifications/mark-read`, `POST /notifications/bulk-delete`,
`GET|PUT /notifications/preferences` (opt out per category and channel; security notifications are
mandatory). Staff: `POST /notifications/send` (users and/or roles), `GET /notifications/history`,
`GET /notifications/templates`, `PUT|DELETE /notifications/templates/:key` (per-organization overrides
with `{{variable}}` placeholders).

## Health and metrics

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /health` | none | Liveness |
| `GET /health/ready` | none | Readiness: `database` and `cache` up/down only |
| `GET /metrics` | `Bearer METRICS_TOKEN` if set | Prometheus metrics |
