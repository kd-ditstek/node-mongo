'use strict';

const crypto = require('node:crypto');
const requestContext = require('../utils/request-context');

const VALID_ID = /^[A-Za-z0-9_.:-]{8,64}$/;

/**
 * Assigns a request id (honouring a well-formed incoming X-Request-Id for distributed tracing)
 * and runs the rest of the pipeline inside an AsyncLocalStorage context.
 */
function requestContextMiddleware(req, res, next) {
  const incoming = req.get('x-request-id');
  const requestId = incoming && VALID_ID.test(incoming) ? incoming : `req_${crypto.randomUUID()}`;
  req.id = requestId;
  res.setHeader('X-Request-Id', requestId);
  requestContext.run({ requestId, ip: req.ip, userAgent: req.get('user-agent')?.slice(0, 255) }, () => next());
}

module.exports = requestContextMiddleware;
