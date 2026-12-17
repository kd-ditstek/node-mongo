# Contributing

## Setup

```bash
cp .env.example .env
npm ci
docker compose up -d mongo redis mailpit
npm run db:migrate && npm run db:seed
npm run dev
```

Tests start their own in-memory MongoDB replica set and use Redis with isolated key prefixes. See
[docs/testing.md](docs/testing.md). Run `npm test` before pushing.

## Workflow

1. Branch from `master`: `feature/<short-name>`, `fix/<short-name>` or `chore/<short-name>`.
   Never push incomplete or untested work to `master`.
2. Keep pull requests focused, and include tests and docs in the same PR.
3. Use [Conventional Commits](https://www.conventionalcommits.org/): `feat(orders): support partial cancellation`,
   `fix(auth): …`, `docs: …`, `test: …`, `chore(deps): …`.
4. CI must be green: lint, format, unit, integration, e2e, audit, build, docs up to date.
5. At least one reviewer approves. Squash-merge.

## Coding standards

- CommonJS, `'use strict'`, async/await. ESLint and Prettier are authoritative: `npm run lint:fix && npm run format`.
- Follow the module layout (`*.model.js`, `*.service.js`, `*.routes.js`) described in
  [docs/architecture.md](docs/architecture.md#extending-the-starter).
- Declare endpoints with `createRouter()`. Always give a `summary`, a `permission` (unless `public`)
  and Zod schemas for every input. Read input from `req.validated`, never from raw `req.body`.
- Organization-owned models use the tenant plugin (`schema.plugin(tenantPlugin)`). Never accept
  `organizationId` from the client. Use `runAsSystem()` only for deliberate platform-level code paths.
- Throw `AppError` subclasses (`NotFoundError`, `ConflictError`…). Never send ad-hoc error JSON.
- Respond with `success()` / `paginated()` from `utils/response.js`.
- Wrap multi-step writes in `withTransaction()`. Write audit entries with `strict: true` inside the
  transaction. Publish side effects as events with `{ tx }`, so they run after commit.
- Store money as Decimal128 (`money()` schema type) and calculate in integer cents.
- Never log or audit secrets. Add new sensitive field names to `utils/sanitize.js` if needed. Mark
  internal fields `select: false` and/or `hidden: true`.
- Index or validator changes need a new migration file (`src/database/migrations/NNN-name.js`). Never
  edit an applied migration.
- New permissions go into `permissions.catalog.js` and the relevant system roles.

## Tests

| Suite | Location | Needs |
|---|---|---|
| Unit | `tests/unit` | nothing |
| Integration | `tests/integration` | Redis (MongoDB is started in memory) |
| End-to-end | `tests/e2e` | Redis (starts BullMQ workers in-process) |

Use the helpers in `tests/helpers` (`actor()`, `createOrganization()`, `createProduct()`, `waitFor()`…).
Each test file starts with `resetDatabase()` and ends with `closeResources()`.

## Documentation

After changing routes, run `npm run docs:generate` and commit `docs/openapi.json` and
`docs/postman/collection.json`. CI fails if they are stale. Update the relevant guide in `docs/` and
add an entry to `CHANGELOG.md` under *Unreleased*.
