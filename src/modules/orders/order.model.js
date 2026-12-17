'use strict';

const mongoose = require('../../database/mongoose');
const { tenantPlugin } = require('../../database/plugins/tenant.plugin');
const { money, addressSchema } = require('../../database/schema-types');

const { Schema } = mongoose;

const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'];

/**
 * Orders embed their line items and status history: both are always read with the order, are
 * bounded in size and must be written atomically with it (classic embedding use case).
 * Line items snapshot sku/name/price so later catalogue changes never alter historical orders.
 */
const orderItemSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    sku: { type: String, required: true },
    name: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: money({ required: true }),
    lineTotal: money({ required: true }),
  },
  { _id: false },
);

const statusChangeSchema = new Schema(
  {
    from: { type: String, enum: [...ORDER_STATUSES, null], default: null },
    to: { type: String, enum: ORDER_STATUSES, required: true },
    note: { type: String, maxlength: 500 },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    orderNumber: { type: String, required: true },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    placedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: ORDER_STATUSES, default: 'pending' },
    items: { type: [orderItemSchema], validate: [(v) => v.length > 0, 'An order needs at least one item'] },
    currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3 },
    subtotal: money({ required: true }),
    total: money({ required: true }),
    itemCount: { type: Number, required: true },
    shippingAddress: addressSchema,
    notes: { type: String, trim: true, maxlength: 1000 },
    statusHistory: [statusChangeSchema],
    idempotencyKey: { type: String, default: null },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, maxlength: 500, default: null },
  },
  { timestamps: true },
);

orderSchema.plugin(tenantPlugin);

orderSchema.index({ organizationId: 1, orderNumber: 1 }, { unique: true });
orderSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
orderSchema.index({ organizationId: 1, customer: 1, createdAt: -1 });
orderSchema.index({ organizationId: 1, 'items.product': 1 });
// Second line of defence behind the idempotency middleware: one order per key per customer.
orderSchema.index(
  { organizationId: 1, customer: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);

module.exports = {
  Order: mongoose.models.Order || mongoose.model('Order', orderSchema),
  ORDER_STATUSES,
};
