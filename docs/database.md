# Database

MongoDB ≥ 7 running as a **replica set** (Atlas, a self-managed replica set, or the single-node set in
`docker-compose.yml`). Transactions are required; the API refuses to start on a standalone server.

## Conventions

- **Tenant-scoped** collections have a required `organizationId` (see
  [architecture.md](architecture.md#multi-tenancy)). Their indexes start with `organizationId`.
- **Soft delete** (`softDeletePlugin`): `deletedAt` is always present (`null` while live), so partial
  unique indexes can use `{ deletedAt: { $type: 'null' } }`. Deleted documents are hidden from every
  query unless `.setOptions({ withDeleted: true })` is used. A deleted SKU or email can be reused.
- **Money** is Decimal128 with two decimals (`money()` in `src/database/schema-types.js`). Arithmetic is
  done in integer cents (`toCents` / `fromCents`). APIs return money as strings (`"19.99"`).
- **Output**: `toJSON` exposes `id` (not `_id`), drops `__v`, and removes every path marked
  `hidden: true`. Secrets are also `select: false`.
- Timestamps (`createdAt`, `updatedAt`) on every collection.

## Collections

| Collection | Scope | Purpose | Notable indexes |
|---|---|---|---|
| `organizations` | global | Tenants, settings (currency, timezone, order prefix, low-stock threshold) | unique `slug`, text |
| `memberships` | tenant | User ↔ organization with roles and status | unique `{organizationId, user}` |
| `users` | global | Accounts, profile, notification preferences, lockout state | partial unique `email` (live only), text |
| `roles` | tenant (shared) | System roles (`organizationId: null`) and custom roles | unique `{organizationId, slug}` |
| `refreshtokens` | global | Hashed refresh tokens, `familyId` per session | unique `tokenHash`, TTL `expiresAt` |
| `usertokens` | global | Hashed single-use email verification / password reset tokens | unique `tokenHash`, TTL `expiresAt` |
| `categories` | tenant | Tree with `parent`, materialised `ancestors`, `depth` | partial unique `slug`, `ancestors` |
| `products` | tenant | Catalogue: Decimal prices, `categoryPath`, tags, attributes, metadata, images | partial unique `sku`, `{categoryPath, status, price}`, tags, attributes, weighted text index |
| `warehouses` | tenant | Locations (GeoJSON point), priority, manager | partial unique `code`, `2dsphere` |
| `inventories` | tenant | Stock per product × warehouse (`quantity`, `reserved`) | unique `{organizationId, product, warehouse}` |
| `stockmovements` | tenant | Append-only ledger of every stock change | product / warehouse / reference + date |
| `orders` | tenant | Embedded items and status history, totals, idempotency key | unique `orderNumber`, status/customer + date, partial unique `idempotencyKey` |
| `idempotencykeys` | tenant | Stored responses for `Idempotency-Key` | unique `{organizationId, user, scope, key}`, TTL |
| `files` | tenant | File metadata; storage key hidden | entity, uploader |
| `notifications` | user-owned | In-app and email notifications; `dedupeKey` | inbox `{user, channel, readAt, createdAt}`, partial unique `dedupeKey` |
| `notificationtemplates` | tenant | Organization overrides of built-in templates | unique `{organizationId, key}` |
| `auditlogs` | tenant | Immutable audit trail | entity / user / action + date |
| `webhookendpoints` | tenant | Endpoints with encrypted secrets | `{isActive, events}` |
| `webhookdeliveries` | tenant | Delivery attempts and responses | endpoint + date, status, TTL retention |
| `_migrations`, `_seeders` | system | Executed migration / seeder names | — |

## Data integrity

| Mechanism | Where |
|---|---|
| Multi-document transactions | Registration, organization creation, token rotation, stock operations, order creation / transitions / cancellation, category moves |
| Guarded atomic updates (`$expr`) | Every stock change; order status transitions (compare-and-set on the current status) |
| Unique indexes | SKU, slug, email, warehouse code, order number, memberships, idempotency keys, notification dedupe keys |
| `$jsonSchema` validators | `inventories`: non-negative quantities, `reserved ≤ quantity`. `orders`: status enum, at least one line, positive quantities, non-negative total |
| Immutability | Audit logs reject update, replace and delete operations at the model level |
| TTL indexes | Refresh and user tokens, idempotency records, webhook delivery history (`WEBHOOK_DELIVERY_RETENTION_DAYS`) |

A validator violation surfaces as `409 INTEGRITY_VIOLATION`, a duplicate key as `409 DUPLICATE`, and a
transient transaction conflict that survived the driver's retries as `409 RETRYABLE_CONFLICT`.

## Aggregations used

| Feature | Operators |
|---|---|
| Product facets | `$facet`, `$bucket` (price ranges), `$unwind`, `$group`, `$sortByCount` |
| Product search | `$text` with `textScore` ordering |
| Warehouse proximity | `$geoNear` with distance, `$geoWithin` / `$centerSphere`, `$lookup` of stock |
| Inventory listing | `$lookup` product and warehouse, computed `available` and `lowStock` |
| User listing | `$lookup` memberships → users, `$facet` for page + total |
| Reports | `$dateTrunc` in the organization timezone, conditional sums (`$cond`), `$switch`, revenue share, cross-tenant `$lookup` for the platform report |

All report pipelines set `maxTimeMS` and `allowDiskUse`. Date ranges are capped at two years.

## Migrations

```bash
npm run db:migrate           # apply pending migrations, then sync every model's indexes
npm run db:migrate:status    # executed / pending
node scripts/migrate.js down 1
npm run db:indexes           # sync indexes only
npm run db:reset             # drop + migrate + seed (refused when NODE_ENV=production)
```

- Files: `src/database/migrations/NNN-description.js` exporting `up({ db, mongoose, models })` and
  `down(...)`. They run in file-name order, and executed names are recorded in `_migrations`.
- **Indexes** are declared on the schemas and synced by `db:migrate` (`Model.syncIndexes()`: builds
  missing indexes, drops undeclared ones). In production `MONGODB_AUTO_INDEX` defaults to `false`, so
  index builds happen only during the migration step.
- Write new migrations for validators, data backfills and renames. Never edit an applied migration.

Included migrations: `001-create-collections`, `002-inventory-validator`, `003-order-validator`.

## Seeding

```bash
npm run db:seed        # system roles + super admin + demo data
npm run db:seed:base   # system roles + super admin only (use this in production)
```

- `01-system-roles` upserts the system roles from the permission catalogue. It is re-applied on every
  `db:seed` run, so permission changes reach existing databases.
- `02-super-admin` creates the platform super admin from `SEED_SUPER_ADMIN_EMAIL` /
  `SEED_SUPER_ADMIN_PASSWORD`. Development falls back to `superadmin@example.com` / `SuperAdmin@123`.
  Production requires the variables.
- `03-demo-data` (never in production) creates *Acme Retail* and *Globex Supplies*, users for every role,
  a category tree, ten products, three geo-located warehouses with stock, and sample orders. All of
  it is created through the services, so ledger entries, reservations and audit logs are consistent.

## Backups and operations

- Use point-in-time backups (Atlas continuous backup, or `mongodump --oplog` on self-managed sets).
- Run `npm run db:migrate` as a one-off task before rolling out a new version. Index builds on
  large collections run online but consume resources, so schedule them off-peak.
- Give the application user `readWrite` on its database only. Run migrations with the same user.
