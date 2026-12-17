# Phase 1 – Existing Codebase Review and Gap Analysis

**Project:** Node-Mongo – Enterprise Backend Starter Kit
**Reviewed revision:** `5344073` (branch `master`)
**Date:** 2026-12-17
**Status:** Submitted for technical approval. No structural changes have been made yet.

---

## 1. Summary

The repository is an early authentication prototype of about 230 lines of application code. It has no tests, no configuration management and no documentation. **In its current state the application does not start** (see B1).

There is very little existing code that could serve as a base for the target architecture. We therefore recommend treating Phase 2 onward as a **structured rebuild inside the same repository**. We would keep the git history and the stack choices that already match the requirements (Express, Mongoose, JWT, dotenv), and we would not try to incrementally refactor the current files. Section 7 lists the decisions that need approval before Phase 2 starts.

---

## 2. Current Architecture

```text
node-mongo/
├── index.js               # Express app + server listen (single file bootstrap)
├── dbconnection.js        # Mongoose connect, hard-coded URI, global unhandledRejection hook
├── controllers/auth.js    # register, login (business logic inline)
├── routes/auth.js         # POST /register, POST /login, GET /verifytoken
├── middlewares/authJWT.js # Bearer JWT verification
├── models/user.js         # User schema
├── package.json           # name "cwps", no scripts besides placeholder test
└── README.md              # Title only
```

- **Pattern:** flat MVC-style split (routes → controllers → model). There are no service, repository, validation or error-handling layers.
- **Runtime:** CommonJS, no Node version pinned (reviewed on Node v24.15.0 / npm 11.12.1).
- **Database:** a single local MongoDB at `mongodb://localhost:27017/cwpsdb`, hard-coded. No replica set, so transactions cannot run.
- **Configuration:** `dotenv`, with no `.env.example` and no validation. Variables the code reads: `PORT`, `API_SECRET`, `REFRESH_TOKEN_SECRET`, `PARSE_TOKEN`.

---

## 3. Existing Functionality

| Endpoint | Intended behaviour | Actual behaviour |
|---|---|---|
| `POST /register` | Create user with bcrypt-hashed password | Works, but returns the full user document **including the password hash**, and stores `first_name` as `last_name` |
| `POST /login` | Verify credentials, issue access and refresh tokens | **Broken.** Handler is not exported, so the app crashes at startup |
| `GET /verifytoken` | Confirm a token is valid | Always returns `403 "Invalid JWT token"`, even for a valid token |

User model fields: `first_name`, `last_name`, `email` (unique, lowercased, regex-validated), `password`, `created`.

**Preserve:** the stack choices (Express, Mongoose, JWT, dotenv), the email normalisation rules, and the general idea of a Bearer-token middleware. There is no other behaviour worth preserving as-is. Because the app cannot boot, no client can currently depend on these endpoint paths.

---

## 4. Defects and Security Findings in Existing Code

### Bugs

| # | Location | Issue |
|---|---|---|
| B1 | `controllers/auth.js:27` | `login` is assigned as an implicit global, not `exports.login`. `routes/auth.js` receives `undefined`, and Express throws `Route.post() requires a callback function but got a [object Undefined]` on startup. **Verified by loading the module.** |
| B2 | `controllers/auth.js:9` | `last_name: req.body.first_name` |
| B3 | `models/user.js:8,12` | `require:` typo (should be `required:`), so first and last name are never validated |
| B4 | `models/user.js:16` | `unique` is an index option, not a validator. The custom message is ignored, and a duplicate email surfaces as a raw `E11000` error |
| B5 | `dbconnection.js` | `mongoose.connect` is not awaited, so "connected to db" is logged before the connection exists and errors bypass the `try/catch`. `handleError` is undefined |
| B6 | `index.js:18` | Operator precedence: the log always prints `process.env.PORT`, which may be `undefined` |
| B7 | `routes/auth.js:18-37` | `/verifytoken` unconditionally responds 403 after successful verification |
| B8 | several | Implicit globals (`authRoutes`, `User`, `login`). `dotenv` is loaded after the DB module is required |

### Security

| # | Issue | Requirement affected |
|---|---|---|
| S1 | Password hash returned in the register response | Module 1: no sensitive data in responses |
| S2 | Refresh tokens are signed **without expiry**, kept in an in-memory array (lost on restart, grows without limit), and there is no refresh or revoke endpoint | Module 1: rotation and revocation |
| S3 | User enumeration: `404 User Not found` vs `401 Invalid Password!` | Module 1 |
| S4 | `console.log(user)` on login logs the password hash. The decoded JWT is logged on every request | §4.4: no secrets in logs |
| S5 | Raw error objects returned to clients with status 500 | §4.1: no internal details |
| S6 | No input validation, rate limiting, Helmet or CORS policy | Module 1, §4.2 |
| S7 | `bcrypt.hashSync` with cost 8 blocks the event loop and uses a low work factor | Module 1: Argon2 required |
| S8 | 24 h access-token lifetime. The token payload nests the email under `credentials` | Module 1: appropriate expiry |
| S9 | Hard-coded DB URI. No startup check for missing secrets, so `jwt.sign` with an undefined secret throws at request time | §5.2 |

---

## 5. Dependency Review

| Package | Locked | Latest | Assessment |
|---|---|---|---|
| express | 4.18.2 | 5.3.0 | Keep Express. Locked version has high-severity advisories (`path-to-regexp`, `body-parser`, `qs`, `send`). **Recommend Express 5** (see D3) |
| mongoose | 8.0.2 | 9.13.6 | Keep Mongoose. Locked version is **critical** (via the `mongodb` driver). Upgrade to the latest 8.x at minimum |
| jsonwebtoken | 9.0.2 | 9.0.3 | Keep, update (transitive `jws` advisory) |
| dotenv | 16.3.1 | 18.0.10 | Keep, update |
| bcrypt | 5.1.1 | 6.0.0 | **Replace with `argon2`** per requirements. Also removes the `node-pre-gyp`/`tar` critical chain |
| nodemon | 3.0.1 | 3.1.14 | Dev only. Could be replaced by `node --watch` (built in) |

`npm audit`: **20 vulnerabilities: 4 critical, 9 high, 4 moderate, 3 low.** All of them are fixed by the upgrades and replacements above.

Other: the package name is `cwps` (it should be `node-mongo`), there is no `engines` field, and the only script is the placeholder `test`.

### Packages to add (all from the requirements stack table)

| Concern | Package(s) |
|---|---|
| Validation | `zod` (+ `@asteasolutions/zod-to-openapi` to generate Swagger from the same schemas) |
| Security | `helmet`, `cors`, `express-rate-limit` + `rate-limit-redis` |
| Logging | `pino`, `pino-http` (`pino-pretty` dev only) |
| Docs | `swagger-ui-express` |
| Cache / queues | `ioredis`, `bullmq` |
| Files | `multer`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` |
| Email | `nodemailer` |
| Exports | `exceljs` (not in the stack table, needed for Excel export; CSV can stream without a library) |
| Migrations | `migrate-mongo` (not in the stack table) |
| Testing | `jest`, `supertest`, `mongodb-memory-server` (replica-set mode, for transaction tests) |
| Quality | `eslint`, `prettier` |

---

## 6. Gap Analysis by Requirement

Legend: ✅ exists, ⚠️ partial / broken, ❌ missing

| Area | Status | Notes |
|---|---|---|
| M1 Authentication | ⚠️ | Register works with defects. Login broken. No logout, refresh, rotation, revocation, password reset/change, email verification, lockout or Argon2 |
| M2 User management | ❌ | Only a model exists |
| M3 RBAC | ❌ | |
| M4 Organizations / tenant isolation | ❌ | |
| M5 Categories / products | ❌ | |
| M6 Advanced MongoDB | ❌ | Only one unique index. No replica set, so no transactions |
| M7 Warehouse / inventory / orders | ❌ | |
| M8 File management | ❌ | |
| M9 Notifications / jobs | ❌ | No Redis or queue |
| M10 Audit logging | ❌ | |
| M11 Webhooks | ❌ | |
| M12 Reporting / exports | ❌ | |
| §4.1 Response envelope | ❌ | Each handler uses its own ad-hoc shape |
| §4.2 Validation | ❌ | |
| §4.3 Error handling / graceful shutdown | ❌ | |
| §4.4 Structured logging, request IDs | ❌ | `console.log` only |
| §4.5 Pagination / filtering | ❌ | |
| §5.1 Docker / Compose | ❌ | |
| §5.2 `.env.example` + validation | ❌ | |
| §5.3 Health / readiness | ❌ | |
| §5.4 CI/CD | ❌ | |
| §7 Tests | ❌ | |
| §8 Documentation, Swagger, Postman, seed data | ❌ | README is a title only |

---

## 7. Decisions Requiring Approval

Each item has a recommendation. Phase 2 will proceed on these defaults unless they are changed.

| # | Decision | Recommendation | Rationale |
|---|---|---|---|
| D1 | Refactor or rebuild | **Rebuild inside the same repo** on a feature branch, deleting the old flat files once the new auth module replaces them | Under 230 LOC, non-functional, and every file has defects. There is nothing to migrate |
| D2 | Language / module system | **JavaScript (CommonJS), Node 24 LTS**, JSDoc for types | Matches existing code and the `app.js`/`server.js` layout in the spec. Every chosen library supports CJS. TypeScript is the alternative if the team prefers it, and switching later is costly, so decide now |
| D3 | Express major version | **Express 5** | Stable, fixes the advisories, and forwards rejected async handlers to the error middleware natively (removes `asyncHandler` boilerplate). There is no existing code to break |
| D4 | Mongoose major version | **Latest 8.x** now. Evaluate 9 separately | Fixes the critical advisory with the smallest API change. Moving to 9 is a deliberate step, not a side effect <br>**Revised during implementation:** upgraded to Mongoose 9.13 (driver 7.9), because 8.x still pulled driver versions affected by critical advisories (GHSA-qmhq-mh7j-xr7c, GHSA-77w5-j825-v4qm, GHSA-c5cf-gf4q-92vj). Hooks were moved to the Mongoose 9 style and the full suite passes |
| D5 | Validation library | **Zod** | One schema serves validation and OpenAPI generation |
| D6 | Tenant model | **Membership collection** `(userId, organizationId, roleIds, status)`. The active organization comes from a token claim (`orgId`), and switching organization issues new tokens | Supports users in multiple organizations, which SaaS clients need. Super Admin is a platform-level flag, never an implicit bypass |
| D7 | Tenant enforcement | **Mongoose plugin + `AsyncLocalStorage` request context.** The plugin injects `organizationId` into every find, update, delete and aggregate (`$match` prepended) and into every insert on tenant-owned models. **It fails closed** (throws) when no tenant context exists, unless the call is explicitly marked `{ skipTenant: true }` for super-admin or system jobs | Meets "central, not per-developer" (Module 4). Cross-tenant tests target the plugin directly |
| D8 | Refresh tokens | Opaque random token, **SHA-256 hash stored in MongoDB** with a TTL index, a rotation family ID and reuse detection (reusing a rotated token revokes the whole family) | Revocable, survives restarts, auditable. Redis is used for rate limiting, cache and BullMQ, not as the token source of truth |
| D9 | RBAC model | Permission strings `resource:action` (e.g. `product:create`), roles scoped to an organization, system default roles seeded, middleware `authorize('product:create')` | Simple, cacheable, supports custom roles |
| D10 | Inventory concurrency | Conditional atomic update (`{ available: { $gte: qty } }` + `$inc`) inside a transaction with the order and stock-movement writes. **`Idempotency-Key` header** stored in a collection with a unique index + TTL | Prevents negative stock without application locks. Retries return the original response |
| D11 | Infrastructure timing | **Move Docker Compose (Mongo replica set, Redis, Mailpit), lint, test harness and a basic CI job into Phase 2**, not Phase 13 | Transactions need a replica set from Phase 3, and the spec requires testing to run continuously. CI must exist before PRs can be gated on it |
| D12 | API versioning | All routes under `/api/v1`. Old unversioned `/register`, `/login`, `/verifytoken` are **dropped**, not aliased | They never worked, so no consumer depends on them |
| D13 | Branching | One feature branch and PR per phase into `master`, merged only with green CI | Required by guideline 12 |

---

## 8. Proposed Implementation Sequence

This follows the spec's phases with two adjustments: infrastructure moves to Phase 2 (D11), and RBAC and multi-tenancy are built together because roles are organization-scoped.

| Phase | Scope | Exit criteria |
|---|---|---|
| **2. Foundation** | `src/` layout (§6 of spec), config loader with Zod env validation, `.env.example`, Pino + request ID, response helpers, `AppError` hierarchy, error/not-found middleware, Helmet/CORS/rate limit, health and readiness endpoints, graceful shutdown, Swagger skeleton, ESLint/Prettier, Jest + Supertest + in-memory replica set, Dockerfile + Compose (Mongo RS, Redis, Mailpit, MinIO), CI (lint, format, test, audit, Docker build). Remove legacy files | `docker compose up` boots, `/health` green, CI green |
| **3. Database base** | Base schema plugins (timestamps, soft delete, `toJSON` sanitising, pagination/sort/filter helper with whitelists and max page size), tenant plugin (D7), migrations, seeder framework | Plugin unit tests, including fail-closed tenant tests |
| **4. Authentication** | Full Module 1 on Argon2, D8 tokens, email verification and reset via queue + Mailpit, lockout | All auth scenarios in spec §7 pass |
| **5–6. Orgs, users, RBAC** | Modules 2, 3, 4, default roles seeded, `authorize()` middleware, organization switching | Cross-tenant and permission-enforcement tests pass |
| **7. Master data** | Categories (tree), products (text index, attributes, metadata, images pending Phase 10) | CRUD + search tests |
| **8. Advanced MongoDB** | Aggregation helpers, geospatial (warehouse locations), bulk operations with partial-failure reporting, documented index catalogue | `docs/database.md` drafted |
| **9. Inventory demo** | Warehouses, inventory, stock movements, orders, D10, low-stock alerts | Rollback, concurrency and idempotency tests pass |
| **10. Common services** | Audit log (append-only, write via service only, secret redaction), files (local/S3 driver), notifications (in-app + email, templates, preferences) | |
| **11. Webhooks** | Endpoints, subscriptions, HMAC signing, BullMQ delivery with backoff, delivery log, secrets encrypted at rest | Signature and retry tests |
| **12. Reporting** | Dashboard and report aggregations, streamed CSV, Excel export, limits | Aggregation accuracy tests against seeded data |
| **13. Infrastructure hardening** | Production Compose profile, release workflow with environment approvals | |
| **14–15. QA and release** | E2E business workflow (spec §3 M7 steps 1–14), Postman/Bruno collection, full docs set, security review, CHANGELOG | Definition of Done checklist |

Documentation and tests ship with every phase. Phases 14–15 only consolidate them.

---

## 9. Open Questions

1. **Excel export and migrations:** `exceljs` and `migrate-mongo` are not in the approved stack table. Are they acceptable?
2. **MinIO:** the spec marks it optional. We recommend including it so the S3 code path is exercised locally and in CI. Agree?
3. **License:** `package.json` says ISC and there is no LICENSE file. Which license should the starter kit carry (or is it proprietary/internal)?
4. **Deployment target** for the release workflow (registry, cloud provider) is unspecified. It is needed only by Phase 13.
