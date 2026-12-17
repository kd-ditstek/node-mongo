# Authentication & authorization

## Tokens

| Token | Format | Lifetime | Storage |
|---|---|---|---|
| Access token | JWT HS256 with `sub` (user), `org` (active organization), `sid` (session), `typ: access`, issuer, audience, `jti` | `JWT_ACCESS_EXPIRES_IN` (15 min) | Not stored |
| Refresh token | 256-bit random, opaque | `REFRESH_TOKEN_TTL_DAYS` (30 days) | SHA-256 hash in `refreshtokens`, TTL-indexed |
| Email verification / password reset | 256-bit random, single use | 48 h / 30 min | SHA-256 hash in `usertokens` |

Send the access token as `Authorization: Bearer <token>`.

### Refresh rotation and reuse detection

Every login starts a **session family** (`familyId`, also the `sid` claim). Each `POST /auth/refresh`:

1. claims the presented token atomically inside a transaction (only one concurrent refresh can win),
2. revokes it and issues a new access + refresh token in the same family.

Presenting an already-rotated token is treated as theft: the **whole family is revoked**,
the session id is added to the Redis denylist (so its access tokens stop working immediately), an
`auth.refresh_token_reuse` audit entry is written, and the client receives `401 REFRESH_TOKEN_REUSED`.

### Logout and sessions

- `POST /auth/logout` revokes the current session (or all sessions with `allSessions: true`) and
  denylists their ids until the access tokens expire.
- `GET /auth/sessions` lists active sessions (IP, user agent, last use). `DELETE /auth/sessions/:id`
  revokes one.
- Changing or resetting the password revokes every other session. Access tokens issued before
  `passwordChangedAt` are rejected.
- Deactivating a user, a membership or an organization takes effect on the next request.

## Account protection

- Passwords: Argon2id. Policy: at least 8 characters with upper case, lower case, a digit and a symbol.
- `AUTH_MAX_LOGIN_ATTEMPTS` failures lock the account for `AUTH_LOCK_MINUTES` (`423 ACCOUNT_LOCKED`).
- Unknown emails and wrong passwords return the same `401 INVALID_CREDENTIALS`. A dummy hash is
  verified for unknown users, so timing does not reveal accounts. Forgot-password always answers
  with the same message.
- Credential endpoints have their own rate limit (`AUTH_RATE_LIMIT_MAX` per window).
- With `AUTH_REQUIRE_EMAIL_VERIFICATION=true`, self-registered accounts stay `pending`
  (`403 EMAIL_NOT_VERIFIED`) until the emailed link is used.

## Organizations and the active tenant

A user can belong to several organizations through **memberships**, each with its own roles.

- At login the active organization is the requested `organizationId`, else the user's
  `defaultOrganization`, else the first active membership. It is stored in the token's `org` claim.
- Any request can switch context with `X-Organization-Id: <id>`. The user must be an active member
  (`403 NOT_A_MEMBER`). Super admins may target any organization.
- Suspended or inactive organizations are inaccessible to their members (`403 ORGANIZATION_DISABLED`).
- Organization-scoped endpoints called without an organization (e.g. by a super admin with no
  membership) return `400 ORGANIZATION_CONTEXT_REQUIRED`.

## RBAC

Permissions are `resource:action` strings defined in
`src/modules/permissions/permissions.catalog.js` (`GET /api/v1/permissions` lists them). Routes
declare the permission they need, and `authorize()` checks it on the server for every request.

| Role | Scope | Summary |
|---|---|---|
| Super Admin | platform (`isSuperAdmin` flag) | Every permission in every organization, plus platform-only `organizations:manage` and `queues:monitor` |
| Organization Admin (`org_admin`) | organization | Every organization permission: users, roles, settings, catalogue, inventory, orders, files, notifications, audit, webhooks, reports |
| Manager | organization | Catalogue, warehouses, inventory, orders, files, notifications, audit logs, reports; read users and roles |
| Employee | organization | Read catalogue, warehouses, inventory and orders; upload files |
| Customer | organization | Browse categories and products, place orders, read **own** orders |

- System roles have `organizationId: null` and cannot be edited or deleted by organizations.
- Organizations create **custom roles** from the catalogue (`POST /roles`). Platform permissions
  cannot be granted, and roles in use cannot be deleted (`409 ROLE_IN_USE`).
- **Escalation guard:** a user can only assign roles, or create roles, whose permissions they hold
  themselves (`403 PRIVILEGE_ESCALATION`).
- Permission changes apply on the next request, because permissions are resolved from the
  membership each time, not embedded in the token.
- `GET /permissions/me` returns the caller's roles and permissions in the active organization.

Data-level rules complement permissions: customers only see their own orders, private files are
visible to their uploader and file managers, and notifications belong to their recipient.
