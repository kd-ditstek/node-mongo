'use strict';

const pinoHttp = require('pino-http');
const logger = require('../utils/logger');

/** Structured access log. Health/metrics probes are skipped to keep logs useful. */
module.exports = pinoHttp({
  logger,
  genReqId: (req) => req.id,
  autoLogging: { ignore: (req) => req.url.startsWith('/health') || req.url === '/metrics' },
  customLogLevel: (req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  serializers: {
    req: (req) => ({ method: req.method, url: req.url, remoteAddress: req.remoteAddress }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
  // Request id is already attached by the logger mixin.
  quietReqLogger: true,
});
