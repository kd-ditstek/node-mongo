# Security Policy

## Reporting a vulnerability

Please **do not open public issues** for security problems. Report them privately through GitHub
(**Security → Report a vulnerability** on this repository) or to the security contact named in your
project agreement. Include:

- the affected version or commit, and the endpoint or component
- reproduction steps or a proof of concept
- the impact you observed

We acknowledge reports within 3 business days and keep you informed until a fix is released.
Please allow reasonable time for remediation before any public disclosure.

## Supported versions

| Version | Supported |
|---|---|
| 1.x | ✅ |
| < 1.0 (original authentication sample) | ❌ |

## Security controls in this starter

| Area | Control |
|---|---|
| Passwords | Argon2id, password policy, timing-safe handling of unknown accounts, never returned or logged |
| Sessions | Short-lived JWT access tokens bound to issuer, audience and token type. Refresh tokens are opaque, stored as SHA-256 hashes, rotated on every use, revocable, with reuse detection that revokes the whole session family. Immediate logout through a Redis session denylist. Tokens issued before a password change are rejected |
| Brute force | Account lockout after repeated failures and Redis-backed rate limits (stricter on credential endpoints) |
| Authorization | Server-side RBAC on every route. Users cannot grant permissions they do not hold. Platform permissions cannot be assigned to organization roles |
| Multi-tenancy | A Mongoose plugin scopes every query, update, aggregation, insert and bulk write to the active organization and **fails closed** when no organization is set. Cross-tenant writes are rejected. Other tenants' ids return 404. Covered by tests |
| Input | Zod validation of every body, query and path parameter. Unknown fields stripped. Flat query parsing, so `?a[$ne]=x` can never become a MongoDB operator. Regex input escaped. Sort fields whitelisted |
| Data integrity | Multi-document transactions, guarded atomic stock updates, `$jsonSchema` validators on inventory and orders, Decimal128 money |
| Headers | Helmet (CSP, HSTS, nosniff, frameguard…), `x-powered-by` disabled, CORS allowlist |
| Uploads | Size and count limits, MIME allowlist plus magic-byte verification, sanitized filenames, random storage keys outside the web root, private visibility, `Content-Disposition: attachment` and `nosniff` on downloads |
| Webhooks | HMAC-SHA256 signatures with timestamps. Secrets encrypted at rest (AES-256-GCM), shown once, never returned again. SSRF guard (private, loopback, link-local and metadata ranges blocked, re-checked at send time). Redirects are not followed |
| Responses | Internal fields (`_id`, `__v`, password hashes, token hashes, encrypted secrets, storage keys) never leave the API, verified by an e2e sweep. Purchase cost is only visible to catalogue managers. Unknown errors return a generic message outside development |
| Health | Public health endpoints report only up/down per dependency; `/metrics` can require a bearer token |
| Secrets | Validated configuration. Placeholder secrets refused in production. `.env` is git-ignored |
| Logging and audit | Pino redaction of credentials, tokens and auth headers. Audit metadata recursively sanitized. Audit logs are immutable |
| Exports | CSV formula-injection neutralisation |
| Supply chain | `npm audit` and dependency review in CI, Dependabot, lockfile installs (`npm ci`) |
| Container | Non-root user, production dependencies only, health check; compose ports bound to 127.0.0.1 |

## Operator responsibilities

See the production checklist in [docs/deployment.md](docs/deployment.md#production-checklist): TLS
everywhere, secret management, authenticated MongoDB and Redis with least-privilege users,
private S3 buckets, backups and monitoring.
