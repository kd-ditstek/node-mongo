'use strict';

const client = require('prom-client');

const register = new client.Registry();
client.collectDefaultMetrics({ register, prefix: 'app_' });

const httpRequestDuration = new client.Histogram({
  name: 'app_http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

const jobsProcessed = new client.Counter({
  name: 'app_jobs_processed_total',
  help: 'Background jobs processed',
  labelNames: ['queue', 'status'],
  registers: [register],
});

const jobDuration = new client.Histogram({
  name: 'app_job_duration_seconds',
  help: 'Background job processing time',
  labelNames: ['queue'],
  buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 15, 60],
  registers: [register],
});

const webhookDeliveries = new client.Counter({
  name: 'app_webhook_deliveries_total',
  help: 'Webhook delivery attempts',
  labelNames: ['status'],
  registers: [register],
});

const ordersCreated = new client.Counter({
  name: 'app_orders_created_total',
  help: 'Orders created',
  registers: [register],
});

module.exports = { register, httpRequestDuration, jobsProcessed, jobDuration, webhookDeliveries, ordersCreated };
