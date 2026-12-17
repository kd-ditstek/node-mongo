'use strict';

const { ForbiddenError, UnauthorizedError } = require('../utils/errors');

/**
 * Requires the authenticated principal to hold at least one of the given permissions in the
 * active organization (requirements Module 3: permissions are always checked on the backend).
 * Super admins implicitly hold every permission.
 */
function authorize(...permissions) {
  const required = permissions.flat().filter(Boolean);
  return (req, res, next) => {
    if (!req.user) return next(new UnauthorizedError());
    if (!required.length || req.user.isSuperAdmin) return next();
    if (required.some((p) => req.user.permissions.includes(p))) return next();
    return next(new ForbiddenError(undefined, { errors: [{ field: 'permission', message: required.join(' | ') }] }));
  };
}

/** Restricts a route to platform super admins. */
function requireSuperAdmin(req, res, next) {
  if (!req.user) return next(new UnauthorizedError());
  if (!req.user.isSuperAdmin) return next(new ForbiddenError('Super admin access required'));
  return next();
}

/** Helper for services/handlers: does the principal hold a permission? */
function can(user, permission) {
  return Boolean(user && (user.isSuperAdmin || user.permissions.includes(permission)));
}

module.exports = { authorize, requireSuperAdmin, can };
