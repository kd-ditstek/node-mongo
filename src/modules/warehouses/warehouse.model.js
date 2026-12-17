'use strict';

const mongoose = require('../../database/mongoose');
const { tenantPlugin } = require('../../database/plugins/tenant.plugin');
const { softDeletePlugin } = require('../../database/plugins/soft-delete.plugin');
const { addressSchema, pointSchema } = require('../../database/schema-types');

const { Schema } = mongoose;

/** Warehouses carry a GeoJSON location with a 2dsphere index for nearby / radius searches. */
const warehouseSchema = new Schema(
  {
    code: { type: String, required: true, trim: true, uppercase: true, maxlength: 32, match: /^[A-Z0-9_-]+$/ },
    name: { type: String, required: true, trim: true, maxlength: 150 },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    address: addressSchema,
    location: { type: pointSchema, default: undefined },
    capacityUnits: { type: Number, min: 0 },
    manager: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    contact: {
      phone: { type: String, trim: true, maxlength: 30 },
      email: { type: String, trim: true, lowercase: true, maxlength: 191 },
    },
    // Lower number = preferred when the order service picks a warehouse automatically.
    priority: { type: Number, default: 100 },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false },
);

warehouseSchema.plugin(tenantPlugin);
warehouseSchema.plugin(softDeletePlugin);

warehouseSchema.index(
  { organizationId: 1, code: 1 },
  { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } },
);
warehouseSchema.index({ location: '2dsphere' });
warehouseSchema.index({ organizationId: 1, status: 1, priority: 1 });

module.exports = mongoose.models.Warehouse || mongoose.model('Warehouse', warehouseSchema);
