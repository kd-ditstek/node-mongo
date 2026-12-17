'use strict';

const requestContext = require('./request-context');

/**
 * Tenant context helpers built on the per-request AsyncLocalStorage store.
 *
 * The tenant plugin (database/plugins/tenant.plugin.js) reads the active organization from here,
 * so services never pass organization filters by hand. Code that legitimately runs without a
 * request (background jobs, seeders) states its scope explicitly with `runWithTenant` or
 * `runAsSystem`; there is no implicit fallback.
 */

/** The organization the current request/job operates on, or null (platform scope). */
function getTenantId() {
  return requestContext.get().organizationId ?? null;
}

/** True when the current scope explicitly bypasses tenant isolation (platform/system code). */
function isSystemScope() {
  return requestContext.get().systemScope === true;
}

/**
 * Mongoose queries are lazy thenables: awaiting inside the scope guarantees the query executes
 * (and its tenant hooks run) while the scope is active, even if fn returns an un-awaited query.
 */
function runScoped(values, fn) {
  return requestContext.run({ ...requestContext.get(), ...values }, async () => await fn());
}

/** Runs fn with the given organization as the active tenant (e.g. inside a queue worker). */
function runWithTenant(organizationId, fn) {
  if (!organizationId) throw new Error('runWithTenant requires an organization id');
  return runScoped({ organizationId: String(organizationId), systemScope: false }, fn);
}

/**
 * Runs fn with tenant isolation disabled. Reserved for platform-level code paths
 * (super-admin cross-organization reports, authentication lookups, maintenance jobs).
 */
function runAsSystem(fn) {
  return runScoped({ systemScope: true }, fn);
}

module.exports = { getTenantId, isSystemScope, runWithTenant, runAsSystem };
