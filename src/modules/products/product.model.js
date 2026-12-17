'use strict';

const mongoose = require('../../database/mongoose');
const { tenantPlugin } = require('../../database/plugins/tenant.plugin');
const { softDeletePlugin } = require('../../database/plugins/soft-delete.plugin');
const { money } = require('../../database/schema-types');

const { Schema } = mongoose;

/**
 * Product schema design (requirements Module 5 / 6F):
 *   - `attributes` embedded key/value pairs (always read with the product; filterable via multikey index)
 *   - `metadata`   dynamic, schema-less custom fields per organization
 *   - `images`     embedded references to File documents (files live in their own collection)
 *   - `category` + `categoryPath` referenced category with denormalised ancestors, so
 *                  "products in Electronics (including sub-categories)" is one indexed query
 */
const attributeSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    value: { type: String, required: true, trim: true, maxlength: 200 },
  },
  { _id: false },
);

const imageSchema = new Schema({
  file: { type: Schema.Types.ObjectId, ref: 'File', required: true },
  alt: { type: String, trim: true, maxlength: 200 },
  isPrimary: { type: Boolean, default: false },
  sortOrder: { type: Number, default: 0 },
});

const productSchema = new Schema(
  {
    sku: { type: String, required: true, trim: true, uppercase: true, maxlength: 64 },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    slug: { type: String, trim: true, lowercase: true, maxlength: 220 },
    description: { type: String, trim: true, maxlength: 5000 },
    category: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
    categoryPath: [{ type: Schema.Types.ObjectId, ref: 'Category' }],
    brand: { type: String, trim: true, maxlength: 100 },
    price: money({ required: true, min: 0 }),
    compareAtPrice: money({ default: null }),
    cost: money({ default: null }),
    currency: { type: String, uppercase: true, minlength: 3, maxlength: 3, default: 'USD' },
    status: { type: String, enum: ['draft', 'active', 'archived'], default: 'active' },
    tags: [{ type: String, trim: true, lowercase: true, maxlength: 40 }],
    attributes: [attributeSchema],
    metadata: { type: Schema.Types.Mixed, default: {} },
    images: [imageSchema],
    weightKg: { type: Number, min: 0 },
    dimensionsCm: { length: Number, width: Number, height: Number },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, minimize: false },
);

productSchema.plugin(tenantPlugin);
productSchema.plugin(softDeletePlugin);

// Unique SKU per organization among live products (partial unique index).
productSchema.index(
  { organizationId: 1, sku: 1 },
  { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } },
);
// Compound indexes matching the list API's filter + sort combinations (ESR rule: equality, sort, range).
productSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
productSchema.index({ organizationId: 1, categoryPath: 1, status: 1, price: 1 });
productSchema.index({ organizationId: 1, tags: 1 });
productSchema.index({ organizationId: 1, 'attributes.name': 1, 'attributes.value': 1 });
// Full-text search with relevance weights. Prefixed by organizationId (compound text index): every
// $text query carries the tenant equality filter, so each search only scans one organization's keys.
productSchema.index(
  { organizationId: 1, name: 'text', sku: 'text', description: 'text', tags: 'text', brand: 'text' },
  { weights: { name: 10, sku: 10, tags: 5, brand: 3, description: 1 }, name: 'product_text_search' },
);

module.exports = mongoose.models.Product || mongoose.model('Product', productSchema);
