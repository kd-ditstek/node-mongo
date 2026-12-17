'use strict';

const { User } = require('../database/models');
const { EVENTS, subscribe } = require('./event-bus');
const notifications = require('../modules/notifications/notification.service');
const webhooks = require('../modules/webhooks/webhook.service');
const { usersWithPermission } = require('../modules/auth/auth-context.service');

let registered = false;

const firstName = async (userId) => (await User.findById(userId).select('firstName').lean())?.firstName;

/** Wires domain events to their side effects. Called once per process (API and worker). */
function registerSubscribers() {
  if (registered) return;
  registered = true;

  // Every organization-scoped event is offered to the webhook engine.
  subscribe('*', (envelope) => webhooks.dispatch(envelope));

  subscribe(EVENTS.ORDER_CREATED, async ({ organizationId, data }) => {
    const name = await firstName(data.customerId);
    if (name === undefined) return;
    await notifications.notify({
      userId: data.customerId,
      organizationId,
      template: 'order_confirmation',
      channels: ['in_app', 'email'],
      dedupeKey: `order-created:${data.id}`,
      data: {
        firstName: name,
        orderNumber: data.orderNumber,
        itemCount: data.itemCount,
        total: data.total,
        currency: data.currency,
      },
    });
  });

  const notifyStatus = async ({ organizationId, data }, status) => {
    const name = await firstName(data.customerId);
    if (name === undefined) return;
    await notifications.notify({
      userId: data.customerId,
      organizationId,
      template: 'order_status_changed',
      channels: ['in_app'],
      dedupeKey: `order-status:${data.id}:${status}`,
      data: { firstName: name, orderNumber: data.orderNumber, status },
    });
  };
  subscribe(EVENTS.ORDER_STATUS_CHANGED, (e) => notifyStatus(e, e.data.to));
  subscribe(EVENTS.ORDER_CANCELLED, (e) => notifyStatus(e, 'cancelled'));

  subscribe(EVENTS.INVENTORY_LOW_STOCK, async ({ organizationId, data }) => {
    const userIds = await usersWithPermission(organizationId, 'inventory:manage');
    await notifications.notifyMany({
      userIds,
      organizationId,
      template: 'low_stock_alert',
      data,
      channels: ['in_app', 'email'],
      // At most one alert per inventory record per day, even if stock oscillates around the threshold.
      dedupeKey: `low-stock:${data.inventoryId}:${new Date().toISOString().slice(0, 10)}`,
    });
  });
}

module.exports = { registerSubscribers };
