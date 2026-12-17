'use strict';

const mongoose = require('../../database/mongoose');
const env = require('../../config/env');
const { Inventory, StockMovement, Product, Warehouse, Organization } = require('../../database/models');
const { withTransaction } = require('../../database/transaction');
const { getTenantId } = require('../../utils/tenant-context');
const audit = require('../audit-logs/audit.service');
const events = require('../../events/event-bus');
const productService = require('../products/product.service');
const { toPage, escapeRegex, paginate, dateRangeFilter } = require('../../utils/pagination');
const { BadRequestError, ConflictError, NotFoundError } = require('../../utils/errors');

const { ObjectId } = mongoose.Types;

async function orgThreshold() {
  const org = await Organization.findById(getTenantId()).select('settings.lowStockThreshold').lean();
  return org?.settings?.lowStockThreshold ?? env.LOW_STOCK_THRESHOLD;
}

/**
 * The single primitive every stock change goes through.
 *
 * Applies `quantityChange` (on hand) and `reservedChange` with ONE conditional atomic update whose
 * filter guarantees the invariants  quantity >= 0,  reserved >= 0,  reserved <= quantity
 * evaluated against the document's current values at write time ($expr). Two concurrent requests
 * can therefore never both take the last unit: the second update simply matches nothing.
 * Inside a transaction the movement ledger entry is written atomically with the change, and
 * concurrent transactions touching the same inventory document are serialised by MongoDB
 * (write conflicts are retried by withTransaction).
 *
 * Must be called inside withTransaction (pass its `tx`).
 */
async function applyMovement(
  tx,
  { product, warehouse, type, quantityChange = 0, reservedChange = 0, reason, note, reference, userId },
) {
  const guard = {
    $expr: {
      $and: [
        { $gte: [{ $add: ['$quantity', quantityChange] }, 0] },
        { $gte: [{ $add: ['$reserved', reservedChange] }, 0] },
        { $lte: [{ $add: ['$reserved', reservedChange] }, { $add: ['$quantity', quantityChange] }] },
      ],
    },
  };
  const isStockIn = quantityChange > 0 && reservedChange === 0;
  const inventory = await Inventory.findOneAndUpdate(
    { product: product._id, warehouse: warehouse._id, ...(isStockIn ? {} : guard) },
    { $inc: { quantity: quantityChange, reserved: reservedChange }, $set: { lastMovementAt: new Date() } },
    { returnDocument: 'after', upsert: isStockIn, setDefaultsOnInsert: true },
  );

  if (!inventory) {
    const current = await Inventory.findOne({ product: product._id, warehouse: warehouse._id }).lean();
    const available = current ? current.quantity - current.reserved : 0;
    throw new ConflictError(
      `Insufficient stock for ${product.sku} in ${warehouse.code}: ${available} available, ${current?.reserved ?? 0} reserved`,
      {
        code: 'INSUFFICIENT_STOCK',
        errors: [
          {
            field: 'quantity',
            message: `Available ${available}, on hand ${current?.quantity ?? 0}, reserved ${current?.reserved ?? 0}`,
          },
        ],
      },
    );
  }

  await StockMovement.create([
    {
      product: product._id,
      warehouse: warehouse._id,
      type,
      quantityChange,
      reservedChange,
      quantityAfter: inventory.quantity,
      reservedAfter: inventory.reserved,
      reason,
      note,
      reference,
      user: userId ?? null,
    },
  ]);

  // Low-stock alert when *available* stock crosses the threshold downwards.
  const threshold = inventory.lowStockThreshold ?? (await orgThreshold());
  const after = inventory.quantity - inventory.reserved;
  const before = after - (quantityChange - reservedChange);
  if (before > threshold && after <= threshold) {
    events.publish(
      events.EVENTS.INVENTORY_LOW_STOCK,
      {
        inventoryId: String(inventory._id),
        productId: String(product._id),
        sku: product.sku,
        name: product.name,
        warehouseId: String(warehouse._id),
        warehouseCode: warehouse.code,
        available: after,
        threshold,
      },
      { organizationId: inventory.organizationId, tx },
    );
  }
  tx.afterCommit(() => productService.invalidate());
  return inventory;
}

async function loadProduct(productId) {
  const product = await Product.findById(productId).select('sku name status').lean();
  if (!product) throw new NotFoundError('Product');
  return product;
}

async function loadWarehouse(warehouseId, { requireActive = true } = {}) {
  const warehouse = await Warehouse.findById(warehouseId).select('code name status').lean();
  if (!warehouse) throw new NotFoundError('Warehouse');
  if (requireActive && warehouse.status !== 'active') {
    throw new BadRequestError(`Warehouse ${warehouse.code} is not active`, { code: 'WAREHOUSE_INACTIVE' });
  }
  return warehouse;
}

/** Runs a manual stock operation: transaction + audit (atomic) + inventory.changed event. */
async function manualOperation(actor, auditAction, summary, steps) {
  const result = await withTransaction(async (tx) => {
    const inventories = [];
    for (const step of steps) inventories.push(await applyMovement(tx, { ...step, userId: actor.id }));
    await audit.record({
      action: auditAction,
      entity: 'inventory',
      entityId: inventories[0]._id,
      metadata: summary,
      strict: true,
    });
    events.publish(
      events.EVENTS.INVENTORY_CHANGED,
      { ...summary, inventories: inventories.map(view) },
      {
        organizationId: getTenantId(),
        tx,
      },
    );
    return inventories;
  });
  return result.map(view);
}

function view(inv) {
  const o = inv.toJSON ? inv.toJSON() : inv;
  return { ...o, available: o.quantity - o.reserved };
}

async function stockIn(actor, { productId, warehouseId, quantity, note, reference }) {
  const [product, warehouse] = await Promise.all([loadProduct(productId), loadWarehouse(warehouseId)]);
  const [inv] = await manualOperation(actor, audit.ACTIONS.STOCK_IN, { productId, warehouseId, quantity, note }, [
    { product, warehouse, type: 'stock_in', quantityChange: quantity, reason: 'stock_in', note, reference },
  ]);
  return inv;
}

/** Signed correction of on-hand stock (count corrections, damage, shrinkage...). */
async function adjust(actor, { productId, warehouseId, change, reason, note }) {
  if (change === 0) throw new BadRequestError('change must not be zero');
  const [product, warehouse] = await Promise.all([
    loadProduct(productId),
    loadWarehouse(warehouseId, { requireActive: false }),
  ]);
  // Adjustments correct existing stock records; new stock enters through stock-in.
  const exists = await Inventory.exists({ product: productId, warehouse: warehouseId });
  if (!exists) throw new NotFoundError('Inventory record (use stock-in to add new stock)');
  const [inv] = await manualOperation(
    actor,
    audit.ACTIONS.STOCK_ADJUST,
    { productId, warehouseId, change, reason, note },
    [{ product, warehouse, type: 'adjustment', quantityChange: change, reason, note }],
  );
  return inv;
}

/** Moves available stock between two warehouses atomically (both legs or neither). */
async function transfer(actor, { productId, fromWarehouseId, toWarehouseId, quantity, note }) {
  if (fromWarehouseId === toWarehouseId) throw new BadRequestError('Source and destination warehouses must differ');
  const [product, from, to] = await Promise.all([
    loadProduct(productId),
    loadWarehouse(fromWarehouseId, { requireActive: false }),
    loadWarehouse(toWarehouseId),
  ]);
  const reference = { kind: 'transfer', id: new ObjectId().toHexString() };
  const [source, destination] = await manualOperation(
    actor,
    audit.ACTIONS.STOCK_TRANSFER,
    { productId, fromWarehouseId, toWarehouseId, quantity, note, transferId: reference.id },
    [
      {
        product,
        warehouse: from,
        type: 'transfer_out',
        quantityChange: -quantity,
        reason: 'transfer',
        note,
        reference,
      },
      { product, warehouse: to, type: 'transfer_in', quantityChange: quantity, reason: 'transfer', note, reference },
    ],
  );
  return { transferId: reference.id, source, destination };
}

async function reserve(actor, { productId, warehouseId, quantity, reference, note }) {
  const [product, warehouse] = await Promise.all([loadProduct(productId), loadWarehouse(warehouseId)]);
  const [inv] = await manualOperation(
    actor,
    audit.ACTIONS.STOCK_RESERVE,
    { productId, warehouseId, quantity, reference },
    [{ product, warehouse, type: 'reserve', reservedChange: quantity, reason: 'manual_reservation', note, reference }],
  );
  return inv;
}

async function release(actor, { productId, warehouseId, quantity, reference, note }) {
  const [product, warehouse] = await Promise.all([
    loadProduct(productId),
    loadWarehouse(warehouseId, { requireActive: false }),
  ]);
  const [inv] = await manualOperation(
    actor,
    audit.ACTIONS.STOCK_RELEASE,
    { productId, warehouseId, quantity, reference },
    [{ product, warehouse, type: 'release', reservedChange: -quantity, reason: 'manual_release', note, reference }],
  );
  return inv;
}

/**
 * Inventory list joined with product and warehouse ($lookup), with search on product name/SKU,
 * low-stock filter (per-item threshold falling back to the organization default) and pagination
 * via $facet.
 */
async function list(query) {
  const { page, limit, skip } = toPage(query, ['updatedAt'], 'updatedAt');
  const sortField =
    { quantity: 'quantity', available: 'available', updatedAt: 'updatedAt', sku: 'product.sku' }[query.sortBy] ||
    'updatedAt';
  const dir = query.sortOrder === 'asc' ? 1 : -1;
  const threshold = await orgThreshold();

  const match = {};
  if (query.productId) match.product = new ObjectId(query.productId);
  if (query.warehouseId) match.warehouse = new ObjectId(query.warehouseId);

  const pipeline = [
    { $match: match },
    {
      $addFields: {
        available: { $subtract: ['$quantity', '$reserved'] },
        effectiveThreshold: { $ifNull: ['$lowStockThreshold', threshold] },
      },
    },
    { $addFields: { lowStock: { $lte: ['$available', '$effectiveThreshold'] } } },
  ];
  if (query.lowStock !== undefined) pipeline.push({ $match: { lowStock: query.lowStock } });
  pipeline.push(
    {
      $lookup: {
        from: 'products',
        localField: 'product',
        foreignField: '_id',
        as: 'product',
        pipeline: [{ $project: { sku: 1, name: 1, status: 1, deletedAt: 1 } }],
      },
    },
    { $unwind: '$product' },
    { $match: { 'product.deletedAt': null } },
  );
  if (query.search) {
    const re = new RegExp(escapeRegex(query.search), 'i');
    pipeline.push({ $match: { $or: [{ 'product.name': re }, { 'product.sku': re }] } });
  }
  pipeline.push(
    {
      $lookup: {
        from: 'warehouses',
        localField: 'warehouse',
        foreignField: '_id',
        as: 'warehouse',
        pipeline: [{ $project: { code: 1, name: 1, status: 1 } }],
      },
    },
    { $unwind: '$warehouse' },
    {
      $facet: {
        rows: [{ $sort: { [sortField]: dir, _id: dir } }, { $skip: skip }, { $limit: limit }],
        total: [{ $count: 'count' }],
      },
    },
  );
  const [result] = await Inventory.aggregate(pipeline);
  return {
    rows: result.rows.map((r) => ({
      id: String(r._id),
      product: { id: String(r.product._id), sku: r.product.sku, name: r.product.name, status: r.product.status },
      warehouse: { id: String(r.warehouse._id), code: r.warehouse.code, name: r.warehouse.name },
      quantity: r.quantity,
      reserved: r.reserved,
      available: r.available,
      lowStockThreshold: r.effectiveThreshold,
      lowStock: r.lowStock,
      lastMovementAt: r.lastMovementAt,
      updatedAt: r.updatedAt,
    })),
    total: result.total[0]?.count ?? 0,
    page,
    limit,
  };
}

async function get(id) {
  const inv = await Inventory.findById(id).populate('product', 'sku name').populate('warehouse', 'code name');
  if (!inv) throw new NotFoundError('Inventory');
  return view(inv);
}

async function updateSettings(id, { lowStockThreshold }) {
  const inv = await Inventory.findById(id);
  if (!inv) throw new NotFoundError('Inventory');
  const from = inv.lowStockThreshold;
  inv.lowStockThreshold = lowStockThreshold;
  await inv.save();
  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'inventory',
    entityId: id,
    changes: { lowStockThreshold: { from, to: lowStockThreshold } },
  });
  return get(id);
}

async function movements(query) {
  const filter = { ...dateRangeFilter(query) };
  if (query.productId) filter.product = query.productId;
  if (query.warehouseId) filter.warehouse = query.warehouseId;
  if (query.type) filter.type = query.type;
  if (query.referenceKind) filter['reference.kind'] = query.referenceKind;
  if (query.referenceId) filter['reference.id'] = query.referenceId;
  return paginate(StockMovement, filter, query, {
    populate: [
      { path: 'product', select: 'sku name' },
      { path: 'warehouse', select: 'code name' },
      { path: 'user', select: 'firstName lastName email' },
    ],
  });
}

module.exports = {
  applyMovement,
  loadProduct,
  loadWarehouse,
  stockIn,
  adjust,
  transfer,
  reserve,
  release,
  list,
  get,
  updateSettings,
  movements,
};
