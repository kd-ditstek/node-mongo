'use strict';

const { AuditLog } = require('../../database/models');
const requestContext = require('../../utils/request-context');
const { redact } = require('../../utils/sanitize');
const logger = require('../../utils/logger');

/** Canonical audit action names. */
const ACTIONS = Object.freeze({
  LOGIN: 'auth.login',
  LOGIN_FAILED: 'auth.login_failed',
  LOGOUT: 'auth.logout',
  REGISTER: 'auth.register',
  EMAIL_VERIFIED: 'auth.email_verified',
  PASSWORD_CHANGE: 'auth.password_change',
  PASSWORD_RESET_REQUEST: 'auth.password_reset_request',
  PASSWORD_RESET: 'auth.password_reset',
  TOKEN_REUSE: 'auth.refresh_token_reuse',
  ACCOUNT_LOCKED: 'auth.account_locked',
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  RESTORE: 'restore',
  STATUS_CHANGE: 'status_change',
  ROLE_ASSIGN: 'role.assign',
  PERMISSIONS_UPDATE: 'role.permissions_update',
  SUPER_ADMIN_CHANGE: 'user.super_admin_change',
  MEMBER_ADD: 'organization.member_add',
  MEMBER_REMOVE: 'organization.member_remove',
  BULK: 'bulk',
  ORDER_CANCEL: 'order.cancel',
  STOCK_IN: 'inventory.stock_in',
  STOCK_ADJUST: 'inventory.adjust',
  STOCK_TRANSFER: 'inventory.transfer',
  STOCK_RESERVE: 'inventory.reserve',
  STOCK_RELEASE: 'inventory.release',
  EXPORT: 'export',
});

/**
 * Records an audit entry. Request id, IP, user agent, user and organization are taken from the
 * request context automatically; metadata/changes are redacted so passwords, tokens and secrets
 * can never reach the audit trail.
 *
 * Pass `strict: true` (always do so inside a transaction) to write atomically with the business
 * change and propagate errors. Otherwise failures are logged but never break the caller.
 */
async function record({ action, entity, entityId, changes, metadata, userId, organizationId, strict = false }) {
  const ctx = requestContext.get();
  const doc = {
    action,
    entity,
    entityId: entityId != null ? String(entityId) : null,
    user: userId !== undefined ? userId : (ctx.user?.id ?? null),
    organizationId: organizationId !== undefined ? organizationId : (ctx.organizationId ?? null),
    requestId: ctx.requestId ?? null,
    ipAddress: ctx.ip ?? null,
    userAgent: ctx.userAgent ?? null,
    changes: changes ? redact(changes) : null,
    metadata: metadata ? redact(metadata) : null,
  };
  if (strict) return AuditLog.create(doc);
  try {
    return await AuditLog.create(doc);
  } catch (err) {
    logger.error({ err, action, entity }, 'Failed to write audit log');
    return null;
  }
}

/** Field-level diff for update entries: { field: { from, to } } for changed fields only. */
function diff(before, after) {
  const changes = {};
  for (const key of Object.keys(after || {})) {
    const a = before?.[key];
    const b = after[key];
    const norm = (v) => JSON.stringify(v?.toJSON ? v.toJSON() : (v ?? null));
    if (norm(a) !== norm(b)) changes[key] = { from: a ?? null, to: b ?? null };
  }
  return changes;
}

module.exports = { record, diff, ACTIONS };
