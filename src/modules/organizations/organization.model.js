'use strict';

const mongoose = require('../../database/mongoose');
const { addressSchema } = require('../../database/schema-types');

const { Schema } = mongoose;

/**
 * The tenant itself. Not tenant-scoped (it *is* the scope): access is controlled by memberships
 * and the organization service.
 */
const settingsSchema = new Schema(
  {
    currency: { type: String, uppercase: true, minlength: 3, maxlength: 3, default: 'USD' },
    timezone: { type: String, default: 'UTC', maxlength: 64 },
    locale: { type: String, default: 'en-US', maxlength: 16 },
    lowStockThreshold: { type: Number, min: 0, default: 5 },
    orderPrefix: { type: String, default: 'ORD', maxlength: 10, match: /^[A-Z0-9]+$/ },
    allowCustomerRegistration: { type: Boolean, default: true },
    // Feature switches for organization-specific behaviour, e.g. { "webhooks": true }.
    features: { type: Map, of: Boolean, default: {} },
  },
  { _id: false },
);

const organizationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 150 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 100, match: /^[a-z0-9-]+$/ },
    status: { type: String, enum: ['active', 'suspended', 'inactive'], default: 'active', index: true },
    email: { type: String, trim: true, lowercase: true, maxlength: 191 },
    phone: { type: String, trim: true, maxlength: 30 },
    address: addressSchema,
    settings: { type: settingsSchema, default: () => ({}) },
    // Free-form organization-specific configuration (dynamic metadata).
    metadata: { type: Schema.Types.Mixed, default: {} },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, minimize: false },
);

organizationSchema.index({ slug: 1 }, { unique: true });
organizationSchema.index({ name: 'text', slug: 'text' });

module.exports = mongoose.models.Organization || mongoose.model('Organization', organizationSchema);
