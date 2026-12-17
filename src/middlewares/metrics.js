'use strict';

const { httpRequestDuration } = require('../services/metrics');

/** Records request latency labelled by the matched route template (not the raw URL, to bound cardinality). */
module.exports = function metricsMiddleware(req, res, next) {
  const end = httpRequestDuration.startTimer();
  res.on('finish', () => {
    const route = req.route ? `${req.baseUrl}${req.route.path}` : 'unmatched';
    end({ method: req.method, route, status_code: res.statusCode });
  });
  next();
};
