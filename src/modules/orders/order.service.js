'use strict';

const crypto = require('node:crypto');
const mongoose = require('../../database/mongoose');
const { Order } = require('./order.model');
const {
  Product,
  Inventory,
  Warehouse,
  Membership,
  User,
  Organization,
  StockMovement,
} = require('../../database/models');
const { withTransaction } = require('../../database/transaction');
const { getTenantId } = require('../../utils/tenant-context');
const { toCents, fromCents } = require('../../database/schema-types');
const inventory = require('../inventory/inventory.service');
const audit = require('../audit-logs/audit.service');
const events = require('../../events/event-bus');
const { can } = require('../../middlewares/authorize');
const { ordersCreated } = require('../../services/metrics');
const { paginate, escapeRegex, dateRangeFilter } = require('../../utils/pagination');
const {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} = require('../../utils/errors');

const { ObjectId } = mongoose.Types;

/**
 * Order lifecycle and its stock effects:
 *   create     -> pending    reserve stock          (reserved += q)
 *   confirm    -> confirmed  -
 *   ship       -> shipped    deduct reserved stock  (quantity -= q, reserved -= q)
 *   deliver    -> delivered  -
 *   cancel     -> cancelled  release reservation    (reserved -= q)   [only before shipping]
 */
const TRANSITIONS = {
  pending: ['confirmed'],
  confirmed: ['shipped'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};
const CANCELLABLE = ['pending', 'confirmed'];
const SORTABLE = ['createdAt', 'total', 'status', 'orderNumber'];

/** Customers (orders:read_own) see their own orders only; staff with orders:read see all. */
const visibility = (user) => (can(user, 'orders:read') ? {} : { customer: user.id });

async function orderNumber() {
  const org = await Organization.findById(getTenantId()).select('settings.orderPrefix').lean();
  const prefix = org?.settings?.orderPrefix || 'ORD';
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `${prefix}-${date}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

async function get(user, id) {
  const order = await Order.findOne({ _id: id, ...visibility(user) })
    .populate('customer', 'firstName lastName email')
    .populate('items.warehouse', 'code name');
  if (!order) throw new NotFoundError('Order');
  return order;
}

async function list(user, query) {
  const filter = { ...visibility(user), ...dateRangeFilter(query) };
  if (query.status) filter.status = query.status;
  if (query.customerId && can(user, 'orders:read')) filter.customer = query.customerId;
  if (query.productId) filter['items.product'] = query.productId;
  if (query.search) filter.orderNumber = new RegExp(`^${escapeRegex(query.search)}`, 'i');
  if (query.minTotal !== undefined || query.maxTotal !== undefined) {
    filter.total = {};
    if (query.minTotal !== undefined) filter.total.$gte = query.minTotal;
    if (query.maxTotal !== undefined) filter.total.$lte = query.maxTotal;
  }
  return paginate(Order, filter, query, {
    sortable: SORTABLE,
    select: '-statusHistory',
    populate: { path: 'customer', select: 'firstName lastName email' },
  });
}

/** Merges duplicate lines (same product + warehouse) into one. */
function normalizeLines(items) {
  const merged = new Map();
  for (const { productId, warehouseId, quantity } of items) {
    const key = `${productId}:${warehouseId || ''}`;
    const line = merged.get(key) || { productId, warehouseId: warehouseId || null, quantity: 0 };
    line.quantity += quantity;
    merged.set(key, line);
  }
  return [...merged.values()];
}

async function resolveCustomer(user, customerId) {
  if (!customerId || customerId === user.id) return user.id;
  if (!can(user, 'orders:manage')) throw new ForbiddenError('You can only place orders for yourself');
  const member = await Membership.exists({ user: customerId, status: 'active' });
  if (!member) throw new NotFoundError('Customer');
  return customerId;
}

/**
 * Reserves one line. With an explicit warehouse only that warehouse is tried; otherwise active
 * warehouses holding enough available stock are tried in priority order. Each attempt is a guarded
 * atomic update, so a warehouse emptied by a concurrent order is simply skipped.
 */
async function reserveLine(tx, { product, line, warehouses, orderId, userId }) {
  let candidates;
  if (line.warehouseId) {
    const w = warehouses.find((x) => String(x._id) === line.warehouseId);
    if (!w)
      throw new BadRequestError('Warehouse not found or inactive', {
        errors: [{ field: 'items.warehouseId', message: line.warehouseId }],
      });
    candidates = [w];
  } else {
    const stocked = await Inventory.find({
      product: product._id,
      warehouse: { $in: warehouses.map((w) => w._id) },
      $expr: { $gte: [{ $subtract: ['$quantity', '$reserved'] }, line.quantity] },
    })
      .select('warehouse')
      .lean();
    const ids = new Set(stocked.map((s) => String(s.warehouse)));
    candidates = warehouses.filter((w) => ids.has(String(w._id)));
  }

  for (const warehouse of candidates) {
    try {
      await inventory.applyMovement(tx, {
        product,
        warehouse,
        type: 'reserve',
        reservedChange: line.quantity,
        reason: 'order',
        reference: { kind: 'order', id: String(orderId) },
        userId,
      });
      return warehouse;
    } catch (err) {
      if (err.code !== 'INSUFFICIENT_STOCK') throw err;
    }
  }
  throw new ConflictError(`Insufficient stock for ${product.sku}`, {
    code: 'INSUFFICIENT_STOCK',
    errors: [
      {
        field: `items[${product.sku}]`,
        message: `Requested ${line.quantity}, not available in any eligible warehouse`,
      },
    ],
  });
}

/**
 * Places an order. Guarantees:
 *  - Validation: products must exist, be active and share one currency.
 *  - Stock safety: every line is reserved with a guarded atomic update (never negative, never
 *    oversold, even under concurrent orders for the last units).
 *  - Atomicity: order, reservations, stock movements and audit entry commit together or not at all.
 *  - Idempotency: the route requires an Idempotency-Key (middleware) and the key is also stored
 *    on the order under a unique index (second line of defence).
 *  - Side effects (confirmation email, webhooks) run after commit through domain events.
 */
async function create(user, { items, shippingAddress, notes, customerId: requestedCustomer }, idempotencyKey) {
  const customerId = await resolveCustomer(user, requestedCustomer);
  const lines = normalizeLines(items);
  const productIds = [...new Set(lines.map((l) => l.productId))];

  const products = await Product.find({ _id: { $in: productIds }, status: 'active' })
    .select('sku name price currency')
    .lean();
  const byId = new Map(products.map((p) => [String(p._id), p]));
  const missing = productIds.filter((id) => !byId.has(id));
  if (missing.length) {
    throw new ValidationError(
      missing.map((id) => ({ field: `items[productId=${id}]`, message: 'Product does not exist or is not available' })),
      'Some products are not available',
    );
  }
  const currencies = new Set(products.map((p) => p.currency));
  if (currencies.size > 1) throw new BadRequestError('All items of an order must use the same currency');

  const warehouses = await Warehouse.find({ status: 'active' })
    .sort({ priority: 1, code: 1 })
    .select('code name')
    .lean();
  const number = await orderNumber();

  const orderId = await withTransaction(async (tx) => {
    const id = new ObjectId();
    const orderItems = [];
    let subtotalCents = 0;
    for (const line of lines) {
      const product = byId.get(line.productId);
      const warehouse = await reserveLine(tx, { product, line, warehouses, orderId: id, userId: user.id });
      const unitCents = toCents(product.price);
      subtotalCents += unitCents * line.quantity;
      orderItems.push({
        product: product._id,
        warehouse: warehouse._id,
        sku: product.sku,
        name: product.name,
        quantity: line.quantity,
        unitPrice: fromCents(unitCents),
        lineTotal: fromCents(unitCents * line.quantity),
      });
    }

    const [order] = await Order.create([
      {
        _id: id,
        orderNumber: number,
        customer: customerId,
        placedBy: user.id,
        status: 'pending',
        items: orderItems,
        currency: [...currencies][0],
        subtotal: fromCents(subtotalCents),
        total: fromCents(subtotalCents),
        itemCount: orderItems.reduce((n, i) => n + i.quantity, 0),
        shippingAddress,
        notes,
        statusHistory: [{ from: null, to: 'pending', by: user.id }],
        idempotencyKey: idempotencyKey ?? null,
      },
    ]);

    await audit.record({
      action: audit.ACTIONS.CREATE,
      entity: 'order',
      entityId: order._id,
      metadata: { orderNumber: number, total: order.total.toString(), items: lines, customerId },
      strict: true,
    });
    events.publish(
      events.EVENTS.ORDER_CREATED,
      {
        id: String(order._id),
        orderNumber: number,
        customerId: String(customerId),
        status: order.status,
        currency: order.currency,
        total: order.total.toString(),
        itemCount: order.itemCount,
        items: orderItems.map((i) => ({
          productId: String(i.product),
          sku: i.sku,
          quantity: i.quantity,
          unitPrice: String(i.unitPrice),
        })),
      },
      { organizationId: getTenantId(), tx },
    );
    return order._id;
  });

  ordersCreated.inc();
  return get(user, orderId);
}

/**
 * Compare-and-set status change: the order is only updated if it is still in the expected
 * status, so two concurrent transitions (e.g. ship + cancel) can never both apply.
 */
async function transition(tx, order, to, actorId, note, extra = {}) {
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: order.status },
    { $set: { status: to, ...extra }, $push: { statusHistory: { from: order.status, to, by: actorId, note } } },
    { returnDocument: 'after' },
  );
  if (!updated)
    throw new ConflictError('Order was modified concurrently, please retry', { code: 'RETRYABLE_CONFLICT' });
  return updated;
}

async function stockStep(tx, order, userId, type) {
  for (const item of order.items) {
    const q = item.quantity;
    await inventory.applyMovement(tx, {
      product: { _id: item.product, sku: item.sku, name: item.name },
      warehouse: await Warehouse.findById(item.warehouse).select('code').lean().setOptions({ withDeleted: true }),
      type,
      quantityChange: type === 'stock_out' ? -q : 0,
      reservedChange: -q,
      reason: type === 'stock_out' ? 'order_shipped' : 'order_cancelled',
      reference: { kind: 'order', id: String(order._id) },
      userId,
    });
  }
}

async function updateStatus(user, id, status, note) {
  const order = await Order.findById(id);
  if (!order) throw new NotFoundError('Order');
  if (!TRANSITIONS[order.status].includes(status)) {
    throw new ConflictError(`Cannot change order status from ${order.status} to ${status}`, {
      code: 'INVALID_STATUS_TRANSITION',
    });
  }
  await withTransaction(async (tx) => {
    const updated = await transition(tx, order, status, user.id, note);
    if (status === 'shipped') await stockStep(tx, updated, user.id, 'stock_out');
    await audit.record({
      action: audit.ACTIONS.STATUS_CHANGE,
      entity: 'order',
      entityId: id,
      changes: { status: { from: order.status, to: status } },
      metadata: { note },
      strict: true,
    });
    events.publish(
      events.EVENTS.ORDER_STATUS_CHANGED,
      { id, orderNumber: order.orderNumber, customerId: String(order.customer), from: order.status, to: status },
      { organizationId: getTenantId(), tx },
    );
  });
  return get(user, id);
}

/** Cancels an order before shipping and releases its reservations atomically. */
async function cancel(user, id, reason) {
  const order = await Order.findOne({ _id: id, ...visibility(user) });
  if (!order) throw new NotFoundError('Order');
  if (String(order.customer) !== user.id && !can(user, 'orders:manage')) {
    throw new ForbiddenError('You cannot cancel this order');
  }
  if (!CANCELLABLE.includes(order.status)) {
    throw new ConflictError(`Order in status ${order.status} cannot be cancelled`, {
      code: 'INVALID_STATUS_TRANSITION',
    });
  }
  await withTransaction(async (tx) => {
    const updated = await transition(tx, order, 'cancelled', user.id, reason, {
      cancelledAt: new Date(),
      cancelReason: reason ?? null,
    });
    await stockStep(tx, updated, user.id, 'release');
    await audit.record({
      action: audit.ACTIONS.ORDER_CANCEL,
      entity: 'order',
      entityId: id,
      changes: { status: { from: order.status, to: 'cancelled' } },
      metadata: { reason },
      strict: true,
    });
    events.publish(
      events.EVENTS.ORDER_CANCELLED,
      { id, orderNumber: order.orderNumber, customerId: String(order.customer), reason: reason ?? null },
      { organizationId: getTenantId(), tx },
    );
  });
  return get(user, id);
}

/** Status history plus every stock movement caused by the order. */
async function history(user, id) {
  const order = await get(user, id);
  const movements = can(user, 'inventory:read')
    ? await StockMovement.find({ 'reference.kind': 'order', 'reference.id': String(order._id) })
        .sort({ createdAt: 1 })
        .populate('warehouse', 'code')
        .lean()
    : [];
  const actors = await User.find({ _id: { $in: order.statusHistory.map((h) => h.by).filter(Boolean) } })
    .select('firstName lastName')
    .lean();
  const names = new Map(actors.map((a) => [String(a._id), `${a.firstName} ${a.lastName}`]));
  return {
    orderId: String(order._id),
    orderNumber: order.orderNumber,
    status: order.status,
    statusHistory: order.statusHistory.map((h) => ({
      ...h.toObject(),
      by: h.by ? { id: String(h.by), name: names.get(String(h.by)) } : null,
    })),
    stockMovements: movements.map((m) => ({
      type: m.type,
      sku: order.items.find((i) => String(i.product) === String(m.product))?.sku,
      warehouse: m.warehouse?.code,
      quantityChange: m.quantityChange,
      reservedChange: m.reservedChange,
      at: m.createdAt,
    })),
  };
}

module.exports = { list, get, create, updateStatus, cancel, history, TRANSITIONS };
