'use strict';

const express = require('express');
const { authenticate } = require('../middlewares/authenticate');
const { authorize, requireSuperAdmin } = require('../middlewares/authorize');
const { validate } = require('../middlewares/validate');
const { idempotent } = require('../middlewares/idempotency');
const registry = require('../docs/registry');

/**
 * Declarative module router. One definition per endpoint wires rate limiting, authentication,
 * authorization, idempotency, uploads, validation and the handler, and registers the endpoint in
 * the OpenAPI registry, so API documentation can never drift from the actual rules.
 *
 * @example
 *   const r = createRouter({ basePath: '/products', tag: 'Products' });
 *   r.get('/:id', { summary: 'Get product', permission: 'products:read', params: idParams }, handler);
 *
 * Definition options:
 *   summary, description   documentation
 *   public                 true = no authentication (default false)
 *   permission             string | string[] (any-of); implies authentication
 *   superAdmin             true = platform super admins only
 *   idempotency            scope name; requires an Idempotency-Key header (see middlewares/idempotency.js)
 *   middleware             extra middleware run after auth, before validation (e.g. upload)
 *   params, query, body    zod schemas
 *   multipart              { field: 'file', multiple?: true } documents a multipart/form-data body
 *   status                 documented success status (default 200)
 *   produces               documented non-JSON success content types (e.g. ['text/csv'])
 *   limiter                rate limiter middleware for this route
 */
function createRouter({ basePath, tag }) {
  const router = express.Router();

  const define =
    (method) =>
    (path, def, ...handlers) => {
      const chain = [];
      if (def.limiter) chain.push(def.limiter);
      if (!def.public) chain.push(authenticate);
      if (def.superAdmin) chain.push(requireSuperAdmin);
      if (def.permission) chain.push(authorize(...[].concat(def.permission)));
      if (def.idempotency) chain.push(idempotent(def.idempotency));
      if (def.middleware) chain.push(...[].concat(def.middleware));
      if (def.params || def.query || def.body) {
        chain.push(validate({ params: def.params, query: def.query, body: def.body }));
      }
      router[method](path, ...chain, ...handlers);
      registry.add({ method, path: basePath + (path === '/' ? '' : path), tag, ...def });
      return api;
    };

  const api = {
    router,
    basePath,
    tag,
    get: define('get'),
    post: define('post'),
    put: define('put'),
    patch: define('patch'),
    delete: define('delete'),
  };
  return api;
}

module.exports = { createRouter };
