'use strict';

const crypto = require('node:crypto');
const logger = require('../utils/logger');
const requestContext = require('../utils/request-context');

/** Domain events. Webhook subscriptions refer to these names. */
const EVENTS = Object.freeze({
  USER_REGISTERED: 'user.registered',
  USER_CREATED: 'user.created',
  ORGANIZATION_CREATED: 'organization.created',
  ORGANIZATION_UPDATED: 'organization.updated',
  CATEGORY_CREATED: 'category.created',
  PRODUCT_CREATED: 'product.created',
  PRODUCT_UPDATED: 'product.updated',
  PRODUCT_DELETED: 'product.deleted',
  INVENTORY_CHANGED: 'inventory.changed',
  INVENTORY_LOW_STOCK: 'inventory.low_stock',
  ORDER_CREATED: 'order.created',
  ORDER_STATUS_CHANGED: 'order.status_changed',
  ORDER_CANCELLED: 'order.cancelled',
  REPORT_READY: 'report.ready',
});

const handlers = new Map(); // event name or '*' -> Set<fn>

function subscribe(event, handler) {
  if (!handlers.has(event)) handlers.set(event, new Set());
  handlers.get(event).add(handler);
  return () => handlers.get(event).delete(handler);
}

async function dispatch(envelope) {
  const targets = [...(handlers.get(envelope.event) || []), ...(handlers.get('*') || [])];
  const results = await Promise.allSettled(targets.map((h) => h(envelope)));
  results
    .filter((r) => r.status === 'rejected')
    .forEach((r) => logger.error({ err: r.reason, event: envelope.event }, 'Event handler failed'));
}

/**
 * Publishes a domain event. Inside a transaction pass `tx` (from withTransaction): the event is
 * dispatched only after a successful commit, so subscribers (emails, webhooks) never observe
 * changes that were rolled back, and a retried transaction never publishes twice.
 * @returns {object|Promise<object>} the event envelope
 */
function publish(event, data, { organizationId = null, tx } = {}) {
  const envelope = {
    id: crypto.randomUUID(),
    event,
    organizationId: organizationId ? String(organizationId) : null,
    occurredAt: new Date().toISOString(),
    requestId: requestContext.get().requestId ?? null,
    data,
  };
  if (tx) {
    tx.afterCommit(() => dispatch(envelope));
    return envelope;
  }
  return dispatch(envelope).then(() => envelope);
}

function clear() {
  handlers.clear();
}

module.exports = { EVENTS, subscribe, publish, clear };
