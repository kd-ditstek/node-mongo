'use strict';

const pino = require('pino');
const env = require('../config/env');
const requestContext = require('./request-context');
const { LOG_REDACT_PATHS } = require('./sanitize');

const logger = pino({
  level: env.isTest ? process.env.LOG_LEVEL || 'silent' : env.LOG_LEVEL,
  base: { service: env.APP_NAME, env: env.NODE_ENV },
  redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' },
  timestamp: pino.stdTimeFunctions.isoTime,
  // Every log line written during a request automatically carries its request id.
  mixin() {
    const ctx = requestContext.get();
    const out = {};
    if (ctx.requestId) out.requestId = ctx.requestId;
    if (ctx.user) out.userId = ctx.user.id;
    return out;
  },
  transport: env.LOG_PRETTY
    ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:standard' } }
    : undefined,
});

module.exports = logger;
