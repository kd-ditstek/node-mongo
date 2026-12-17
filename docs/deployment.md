# Deployment

## Container image

The multi-stage [Dockerfile](../Dockerfile) builds a small, non-root image with production
dependencies only. The same image runs every process:

| Process | Command | Notes |
|---|---|---|
| API | `node src/server.js` (default) | Stateless; scale horizontally. Health check on `/health` |
| Worker | `node src/worker.js` | Scale by queue load. No HTTP port |
| Migrations | `node scripts/migrate.js up` | One-off task before each rollout |
| Base seed | `node scripts/seed.js --base` | Once per environment (and after permission catalogue changes) |

```bash
docker build -t node-mongo-starter .              # runtime image
docker build --target verify .                    # CI-style verification stage
```

## Local stack (Docker Compose)

```bash
cp .env.example .env
docker compose up -d --build                      # mongo (replica set), redis, mailpit, migrate+seed, api, worker
docker compose logs -f api worker
docker compose --profile s3 up -d s3              # optional S3-compatible storage, then STORAGE_DRIVER=s3 and npm run storage:init
docker compose down -v                            # stop and delete data
```

Default host ports (all bound to 127.0.0.1, overridable in `.env`): API `4100`, MongoDB `27018`,
Redis `6381`, Mailpit SMTP `1026` / UI `8026`, S3 `8334`. The MongoDB health check initiates the
single-node replica set `rs0` on first start. From the host, connect with
`mongodb://127.0.0.1:27018/node_mongo?directConnection=true`.

## CI/CD

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on pushes to `master`, `main` and
`develop` and on pull requests:

| Job | Steps |
|---|---|
| Lint & format | ESLint, Prettier check |
| Tests (Node 22 and 24) | Unit, integration, e2e against Redis and an in-memory MongoDB replica set; coverage artifact |
| Dependency audit | `npm audit --omit=dev --audit-level=high`, dependency review on PRs |
| Build & Docker image | `npm run build`, checks that `docs/openapi.json` and the Postman collection are up to date, builds the image |

[`.github/workflows/release.yml`](../.github/workflows/release.yml) publishes the image to GHCR for a
`v*.*.*` tag or a manual run. It is gated by the `production` environment (configure required
reviewers in *Settings → Environments*). Add your deployment step (ECS, Kubernetes, VM…) after the
approval gate, and run the migration task before rolling out. Dependabot keeps npm packages, actions
and the base image current.

Recommended branch protection on `master`: require the CI checks and one review, and disallow direct
pushes. Incomplete or untested work never goes into `master`.

## Rollout order

1. Build and publish the image (release workflow).
2. Run `node scripts/migrate.js up` as a one-off task (idempotent; syncs indexes).
3. Roll out workers, then the API (rolling update). `/health/ready` gates traffic.
4. On failure, roll back the image. Migrations are additive by convention, so the previous version
   keeps working. Write a `down` and run `node scripts/migrate.js down 1` only when a migration must be
   reverted.

The API handles `SIGTERM` gracefully: it stops accepting connections, drains in-flight requests, closes
workers, queues, MongoDB and Redis, and exits within 15 seconds. Keep-alive is tuned above common
load-balancer idle timeouts (65 s).

## Production checklist

**Secrets and configuration**

- [ ] `NODE_ENV=production`. Secrets come from a secret manager, never from the image or the repository.
- [ ] `JWT_ACCESS_SECRET`: 48+ random bytes. `ENCRYPTION_KEY`: 32 random bytes (hex).
- [ ] `SEED_SUPER_ADMIN_EMAIL` / `SEED_SUPER_ADMIN_PASSWORD` set for the base seed. Change the password after the first login.
- [ ] `CORS_ORIGINS` lists only your front-ends. `TRUST_PROXY` matches your load balancer.
- [ ] `DOCS_ENABLED=false` unless the docs must be public. `METRICS_TOKEN` set, or `/metrics` blocked at the edge.
- [ ] `WEBHOOK_ALLOW_PRIVATE_URLS=false`.

**Data stores**

- [ ] MongoDB replica set with authentication, TLS and a least-privilege user (`readWrite` on the app
      database). Network access restricted to the application.
- [ ] Point-in-time backups enabled and restores tested.
- [ ] `MONGODB_AUTO_INDEX=false` (default) and migrations run in the pipeline.
- [ ] Redis with authentication and TLS (`rediss://`), persistence enabled, `maxmemory-policy noeviction` (required by BullMQ).
- [ ] S3 bucket private, with server-side encryption. Access through an IAM role.

**Edge and runtime**

- [ ] TLS terminated at the load balancer, with HSTS. HTTP redirected to HTTPS.
- [ ] Request body limits and timeouts at the edge as well as in the app.
- [ ] At least two API replicas and one worker replica. Autoscaling on CPU and queue depth.
- [ ] Health checks: liveness `/health`, readiness `/health/ready`.

**Operations**

- [ ] Logs shipped to central storage (JSON on stdout). Alerts on error rate, latency, failed jobs and webhook failures.
- [ ] Prometheus scraping `/metrics` (`app_http_request_duration_seconds`, `app_jobs_processed_total`,
      `app_webhook_deliveries_total`, `app_orders_created_total`).
- [ ] Failed jobs reviewed through `GET /api/v1/admin/queues/:name/jobs?state=failed` and retried when appropriate.
- [ ] `npm audit` findings and Dependabot PRs triaged regularly.
