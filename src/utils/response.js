'use strict';

const requestContext = require('./request-context');

/**
 * Standard success envelope (requirements §4.1):
 *   { success: true, message, data, meta: { requestId, timestamp, page?, limit?, total?, totalPages? } }
 */
function success(res, { data = null, message = 'OK', statusCode = 200, meta } = {}) {
  return res.status(statusCode).json({
    success: true,
    message,
    data,
    meta: { requestId: requestContext.get().requestId, timestamp: new Date().toISOString(), ...meta },
  });
}

/** Paginated success envelope: pagination fields live directly in meta. */
function paginated(res, { rows, total, page, limit, extra }, message = 'OK') {
  return success(res, {
    data: rows,
    message,
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 0, ...extra },
  });
}

/**
 * Standard error envelope (requirements §4.1):
 *   { success: false, message, code, errors: [], requestId }
 */
function failure(res, { statusCode = 500, message, code, errors }) {
  return res.status(statusCode).json({
    success: false,
    message,
    code,
    errors: errors && errors.length ? errors : [],
    requestId: requestContext.get().requestId ?? null,
  });
}

module.exports = { success, paginated, failure };
