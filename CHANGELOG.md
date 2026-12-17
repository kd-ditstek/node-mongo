# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.0] - 2026-12-17

Complete rebuild of the original authentication sample into an enterprise starter kit. See
[docs/phase-1-gap-analysis.md](docs/phase-1-gap-analysis.md) for the review that led to it.

### Added

- Authentication: registration into an organization, email verification, login with lockout, JWT
  access tokens, rotating hashed refresh tokens with reuse detection, logout, session management,
  forgot / reset / change password.
- Users, organization memberships, RBAC with `resource:action` permissions, system and custom roles,
  privilege-escalation guard, Super Admin.
- Multi-tenancy enforced by a fail-closed Mongoose tenant plugin, with `X-Organization-Id` switching.
- Master data: category tree, products (Decimal128 prices, attributes, metadata, text search,
  facets, bulk operations, soft delete / restore, images).
- Warehouses with geo queries; inventory with a movement ledger and atomic no-oversell updates;
  orders with reservations, a status lifecycle, transactions and Idempotency-Key support.
- Files (local / S3), notifications (in-app + email, templates, preferences), immutable audit logs,
  signed webhooks with retries, reports (JSON / CSV / Excel, background exports).
- BullMQ workers, Redis cache, Prometheus metrics, health and readiness endpoints.
- MongoDB migrations (collections, `$jsonSchema` validators, index sync) and seeders.
- Docker image, Docker Compose stack (MongoDB replica set, Redis, Mailpit, optional S3), GitHub
  Actions CI and release workflows, Dependabot.
- 159 unit, integration and end-to-end tests; OpenAPI spec, Swagger UI and Postman collection.

### Changed

- Runtime upgraded to Node.js 24, Express 5 and Mongoose 9; all endpoints moved under `/api/v1`.

### Removed

- The original `/auth/signup` and `/auth/signin` routes and their unvalidated controllers.

### Security

- Replaced vulnerable dependencies reported by `npm audit` (including the MongoDB driver advisories
  GHSA-qmhq-mh7j-xr7c, GHSA-77w5-j825-v4qm and GHSA-c5cf-gf4q-92vj, fixed by driver 7.9).
