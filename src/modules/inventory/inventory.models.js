'use strict';

const mongoose = require('../../database/mongoose');
const { tenantPlugin } = require('../../database/plugins/tenant.plugin');

const { Schema } = mongoose;

/**
 * Stock level of one product in one warehouse.
 *   quantity  units physically on hand
 *   reserved  units promised to open orders (subset of quantity)
 *   available = quantity - reserved
 *
 * Invariants (0 <= reserved <= quantity) are enforced three times: by conditional atomic updates
 * in the inventory service, by Mongoose validators, and by a server-side $jsonSchema/$expr
 * collection validator (see database/migrations/002-inventory-validator.js), so even a buggy
 * script cannot persist negative stock.
 */
const inventorySchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    quantity: { type: Number, required: true, min: 0, default: 0, validate: Number.isInteger },
    reserved: { type: Number, required: true, min: 0, default: 0, validate: Number.isInteger },
    lowStockThreshold: { type: Number, min: 0, default: null },
    lastMovementAt: { type: Date, default: null },
  },
  { timestamps: true },
);

inventorySchema.plugin(tenantPlugin);

inventorySchema.virtual('available').get(function available() {
  return (this.quantity ?? 0) - (this.reserved ?? 0);
});

inventorySchema.index({ organizationId: 1, product: 1, warehouse: 1 }, { unique: true });
inventorySchema.index({ organizationId: 1, warehouse: 1 });

/** Append-only stock ledger: every change to quantity or reserved is recorded here. */
const MOVEMENT_TYPES = ['stock_in', 'adjustment', 'reserve', 'release', 'stock_out', 'transfer_in', 'transfer_out'];

const stockMovementSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    type: { type: String, enum: MOVEMENT_TYPES, required: true },
    // Signed change applied to `quantity` (on hand) and to `reserved`.
    quantityChange: { type: Number, required: true, default: 0 },
    reservedChange: { type: Number, required: true, default: 0 },
    quantityAfter: { type: Number, required: true },
    reservedAfter: { type: Number, required: true },
    reason: { type: String, trim: true, maxlength: 100 },
    note: { type: String, trim: true, maxlength: 500 },
    reference: {
      kind: { type: String, trim: true, maxlength: 50 },
      id: { type: String, trim: true, maxlength: 100 },
    },
    user: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

stockMovementSchema.plugin(tenantPlugin);

stockMovementSchema.index({ organizationId: 1, product: 1, createdAt: -1 });
stockMovementSchema.index({ organizationId: 1, warehouse: 1, createdAt: -1 });
stockMovementSchema.index({ organizationId: 1, 'reference.kind': 1, 'reference.id': 1 });

const Inventory = mongoose.models.Inventory || mongoose.model('Inventory', inventorySchema, 'inventories');
const StockMovement = mongoose.models.StockMovement || mongoose.model('StockMovement', stockMovementSchema);

module.exports = { Inventory, StockMovement, MOVEMENT_TYPES };
