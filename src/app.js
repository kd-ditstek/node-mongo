'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const swaggerUi = require('swagger-ui-express');
const env = require('./config/env');
const requestContext = require('./middlewares/request-context');
const httpLogger = require('./middlewares/http-logger');
const metrics = require('./middlewares/metrics');
const { apiLimiter } = require('./middlewares/rate-limit');
const notFound = require('./middlewares/not-found');
const { errorHandler } = require('./middlewares/error-handler');
const healthRoutes = require('./modules/health/health.routes');
const { jsonReplacer } = require('./database/plugins/base.plugin');
const { buildSpec } = require('./docs/openapi');
const { success } = require('./utils/response');

function parseTrustProxy(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value.split(',').map((s) => s.trim());
}

function corsOptions() {
  const allowAll = env.CORS_ORIGINS.includes('*');
  return {
    origin: (origin, cb) => cb(null, allowAll || !origin || env.CORS_ORIGINS.includes(origin)),
    credentials: !allowAll,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Organization-Id', 'X-Request-Id'],
    exposedHeaders: [
      'X-Request-Id',
      'RateLimit',
      'RateLimit-Policy',
      'Retry-After',
      'Idempotent-Replayed',
      'Content-Disposition',
    ],
    maxAge: 600,
  };
}

/** Builds the Express application (without listening), so tests can drive it with supertest. */
function createApp() {
  // Load route modules first: they register themselves in the OpenAPI registry used below.
  const routes = require('./routes');
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', parseTrustProxy(env.TRUST_PROXY));
  app.set('query parser', 'simple'); // flat query strings only: no nested-object / operator injection
  app.set('json replacer', jsonReplacer); // Decimal128 -> "12.50"

  app.use(requestContext);
  app.use(httpLogger);
  app.use(metrics);
  app.use(helmet());
  app.use(cors(corsOptions()));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  app.use(healthRoutes);

  if (env.DOCS_ENABLED) {
    const spec = buildSpec();
    app.get('/docs/openapi.json', (req, res) => res.json(spec));
    app.use(
      '/docs',
      swaggerUi.serve,
      swaggerUi.setup(spec, { customSiteTitle: `${env.APP_NAME} API`, swaggerOptions: { persistAuthorization: true } }),
    );
  }

  app.get('/', (req, res) =>
    success(res, {
      message: `${env.APP_NAME} is running`,
      data: {
        api: env.API_PREFIX,
        docs: env.DOCS_ENABLED ? '/docs' : null,
        health: '/health',
        readiness: '/health/ready',
      },
    }),
  );

  app.use(env.API_PREFIX, apiLimiter);
  for (const module of routes) app.use(env.API_PREFIX + module.basePath, module.router);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
