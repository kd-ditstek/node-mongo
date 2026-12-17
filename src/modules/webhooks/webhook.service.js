'use strict';

const crypto = require('node:crypto');
const env = require('../../config/env');
const { WebhookEndpoint, WebhookDelivery } = require('./webhook.models');
const { encrypt, decrypt, randomToken } = require('../../utils/crypto');
const { assertSafeUrl } = require('../../utils/url-guard');
const { runWithTenant } = require('../../utils/tenant-context');
const { webhookDeliveries } = require('../../services/metrics');
const signature = require('./signature');
const { jsonReplacer } = require('../../database/plugins/base.plugin');
const audit = require('../audit-logs/audit.service');
const events = require('../../events/event-bus');
const queues = require('../../queues');
const logger = require('../../utils/logger');
const { paginate } = require('../../utils/pagination');
const { NotFoundError, BadRequestError } = require('../../utils/errors');

const SUBSCRIBABLE_EVENTS = Object.values(events.EVENTS);
const TEST_EVENT = 'webhook.test';

const newSecret = () => `whsec_${randomToken(32)}`;

function validateEvents(list) {
  const unknown = list.filter((e) => e !== '*' && !SUBSCRIBABLE_EVENTS.includes(e));
  if (unknown.length) {
    throw new BadRequestError('Unknown events', {
      errors: unknown.map((e) => ({ field: 'events', message: `Unknown event ${e}` })),
    });
  }
}

async function list(query) {
  const filter = query.isActive !== undefined ? { isActive: query.isActive } : {};
  if (query.event) filter.events = { $in: [query.event, '*'] };
  return paginate(WebhookEndpoint, filter, query, { sortable: ['createdAt', 'url'] });
}

async function get(id) {
  const endpoint = await WebhookEndpoint.findById(id);
  if (!endpoint) throw new NotFoundError('Webhook endpoint');
  return endpoint;
}

/** Registers an endpoint. The signing secret is returned exactly once and stored encrypted (AES-256-GCM). */
async function create(actor, data) {
  validateEvents(data.events);
  await assertSafeUrl(data.url);
  const secret = newSecret();
  const endpoint = await WebhookEndpoint.create({
    url: data.url,
    description: data.description,
    events: [...new Set(data.events)],
    isActive: data.isActive ?? true,
    maxRetries: data.maxRetries ?? env.WEBHOOK_DEFAULT_MAX_RETRIES,
    secretEncrypted: encrypt(secret),
    createdBy: actor.id,
  });
  await audit.record({
    action: audit.ACTIONS.CREATE,
    entity: 'webhook_endpoint',
    entityId: endpoint._id,
    metadata: { url: data.url, events: data.events },
  });
  return { ...endpoint.toJSON(), secret };
}

async function update(id, data) {
  const endpoint = await get(id);
  if (data.events) validateEvents(data.events);
  if (data.url) await assertSafeUrl(data.url);
  const before = endpoint.toJSON();
  Object.assign(endpoint, data);
  await endpoint.save();
  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'webhook_endpoint',
    entityId: id,
    changes: audit.diff(before, data),
  });
  return endpoint;
}

async function rotateSecret(id) {
  const endpoint = await get(id);
  const secret = newSecret();
  await WebhookEndpoint.updateOne({ _id: endpoint._id }, { $set: { secretEncrypted: encrypt(secret) } });
  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'webhook_endpoint',
    entityId: id,
    metadata: { secretRotated: true },
  });
  return { ...endpoint.toJSON(), secret };
}

async function remove(id) {
  const endpoint = await get(id);
  await WebhookEndpoint.deleteOne({ _id: endpoint._id });
  await audit.record({
    action: audit.ACTIONS.DELETE,
    entity: 'webhook_endpoint',
    entityId: id,
    metadata: { url: endpoint.url },
  });
}

/** Creates a delivery record and enqueues it with the endpoint's retry policy. */
async function scheduleDelivery(endpoint, envelope) {
  const maxAttempts = endpoint.maxRetries + 1;
  const delivery = await WebhookDelivery.create({
    endpoint: endpoint._id,
    eventId: envelope.id,
    event: envelope.event,
    payload: envelope,
    status: 'pending',
    maxAttempts,
  });
  await queues.enqueue(
    queues.QUEUES.WEBHOOKS,
    'deliver',
    { deliveryId: String(delivery._id), organizationId: String(endpoint.organizationId) },
    {
      jobId: `delivery-${delivery._id}-${Date.now()}`,
      attempts: maxAttempts,
      backoff: { type: 'exponential', delay: env.WEBHOOK_RETRY_BASE_DELAY_MS },
    },
  );
  return delivery;
}

/** Event bus subscriber: fans an event out to every matching active endpoint of the organization. */
async function dispatch(envelope) {
  if (!envelope.organizationId) return [];
  return runWithTenant(envelope.organizationId, async () => {
    const endpoints = await WebhookEndpoint.find({ isActive: true, events: { $in: [envelope.event, '*'] } });
    return Promise.all(endpoints.map((e) => scheduleDelivery(e, envelope)));
  });
}

async function sendTest(id) {
  const endpoint = await get(id);
  return scheduleDelivery(endpoint, {
    id: crypto.randomUUID(),
    event: TEST_EVENT,
    organizationId: String(endpoint.organizationId),
    occurredAt: new Date().toISOString(),
    data: { message: 'This is a test webhook delivery' },
  });
}

async function listDeliveries(endpointId, query) {
  await get(endpointId);
  const filter = { endpoint: endpointId };
  if (query.status) filter.status = query.status;
  if (query.event) filter.event = query.event;
  return paginate(WebhookDelivery, filter, query, { select: '-payload' });
}

async function getDelivery(deliveryId) {
  const delivery = await WebhookDelivery.findById(deliveryId);
  if (!delivery) throw new NotFoundError('Webhook delivery');
  return delivery;
}

/** Manually re-sends a delivery (e.g. after fixing the receiving endpoint). */
async function redeliver(deliveryId) {
  const original = await getDelivery(deliveryId);
  const endpoint = await WebhookEndpoint.findById(original.endpoint);
  if (!endpoint) throw new NotFoundError('Webhook endpoint');
  return scheduleDelivery(endpoint, original.payload);
}

/**
 * Performs one delivery attempt (called by the webhooks queue worker inside the delivery's
 * tenant scope). Throws on failure so BullMQ retries with exponential backoff; the delivery is
 * marked failed after the last attempt.
 */
async function deliver(deliveryId, { attemptsMade = 0 } = {}) {
  const delivery = await WebhookDelivery.findById(deliveryId);
  if (!delivery) return { status: 'missing' };
  if (delivery.status === 'succeeded') return { status: 'succeeded' };

  const endpoint = await WebhookEndpoint.findById(delivery.endpoint).select('+secretEncrypted');
  const attempt = attemptsMade + 1;
  const isLast = attempt >= delivery.maxAttempts;

  if (!endpoint || !endpoint.isActive) {
    Object.assign(delivery, { status: 'failed', attempts: attempt, error: 'Endpoint deleted or disabled' });
    await delivery.save();
    return { status: 'failed', final: true };
  }

  const body = JSON.stringify(delivery.payload, jsonReplacer);
  const { header, timestamp } = signature.sign(decrypt(endpoint.secretEncrypted), body);
  const started = Date.now();
  let responseStatus = null;
  let responseBody = null;
  let error = null;

  try {
    await assertSafeUrl(endpoint.url); // re-checked at send time (DNS may have changed)
    const res = await fetch(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `${env.APP_NAME.replace(/\s+/g, '-')}-Webhooks/1.0`,
        'X-Webhook-Id': String(delivery._id),
        'X-Webhook-Event': delivery.event,
        'X-Webhook-Event-Id': delivery.eventId,
        'X-Webhook-Timestamp': String(timestamp),
        'X-Webhook-Signature': header,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(env.WEBHOOK_TIMEOUT_MS),
    });
    responseStatus = res.status;
    responseBody = (await res.text().catch(() => '')).slice(0, 1000);
    if (!res.ok) error = `Endpoint responded with HTTP ${res.status}`;
  } catch (err) {
    error =
      err.name === 'TimeoutError' ? `Timed out after ${env.WEBHOOK_TIMEOUT_MS}ms` : String(err.message).slice(0, 500);
  }

  const durationMs = Date.now() - started;
  if (!error) {
    Object.assign(delivery, {
      status: 'succeeded',
      attempts: attempt,
      responseStatus,
      responseBody,
      error: null,
      durationMs,
      deliveredAt: new Date(),
      nextRetryAt: null,
    });
    await delivery.save();
    webhookDeliveries.inc({ status: 'succeeded' });
    return { status: 'succeeded' };
  }

  const backoff = env.WEBHOOK_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
  Object.assign(delivery, {
    status: isLast ? 'failed' : 'retrying',
    attempts: attempt,
    responseStatus,
    responseBody,
    error,
    durationMs,
    nextRetryAt: isLast ? null : new Date(Date.now() + backoff),
  });
  await delivery.save();
  webhookDeliveries.inc({ status: isLast ? 'failed' : 'retrying' });
  logger.warn({ deliveryId, attempt, error }, 'Webhook delivery failed');
  const failure = new Error(error);
  failure.final = isLast;
  throw failure;
}

module.exports = {
  SUBSCRIBABLE_EVENTS,
  list,
  get,
  create,
  update,
  rotateSecret,
  remove,
  dispatch,
  sendTest,
  listDeliveries,
  getDelivery,
  redeliver,
  deliver,
};
