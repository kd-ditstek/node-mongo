'use strict';

/**
 * Model registry: requiring this module compiles every model once, in a known order.
 * Services import the models they need from here.
 */
require('./mongoose');

const Organization = require('../modules/organizations/organization.model');
const Membership = require('../modules/organizations/membership.model');
const User = require('../modules/users/user.model');
const Role = require('../modules/roles/role.model');
const { RefreshToken, UserToken } = require('../modules/auth/auth.models');
const Category = require('../modules/categories/category.model');
const Product = require('../modules/products/product.model');
const Warehouse = require('../modules/warehouses/warehouse.model');
const { Inventory, StockMovement } = require('../modules/inventory/inventory.models');
const { Order } = require('../modules/orders/order.model');
const IdempotencyKey = require('./idempotency-key.model');
const File = require('../modules/files/file.model');
const { Notification, NotificationTemplate } = require('../modules/notifications/notification.models');
const AuditLog = require('../modules/audit-logs/audit-log.model');
const { WebhookEndpoint, WebhookDelivery } = require('../modules/webhooks/webhook.models');

module.exports = {
  Organization,
  Membership,
  User,
  Role,
  RefreshToken,
  UserToken,
  Category,
  Product,
  Warehouse,
  Inventory,
  StockMovement,
  Order,
  IdempotencyKey,
  File,
  Notification,
  NotificationTemplate,
  AuditLog,
  WebhookEndpoint,
  WebhookDelivery,
};
