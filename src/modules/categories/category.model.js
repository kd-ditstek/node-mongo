'use strict';

const mongoose = require('../../database/mongoose');
const { tenantPlugin } = require('../../database/plugins/tenant.plugin');
const { softDeletePlugin } = require('../../database/plugins/soft-delete.plugin');

const { Schema } = mongoose;

/**
 * Hierarchical categories using the "array of ancestors" tree pattern:
 *   - `parent`    direct parent (null for roots)
 *   - `ancestors` every ancestor id from the root down, so "all descendants of X" is a single
 *                 indexed query: { ancestors: X }  (used by product filtering)
 *   - `depth`     ancestors.length
 */
const categorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 140, match: /^[a-z0-9-]+$/ },
    description: { type: String, trim: true, maxlength: 1000 },
    parent: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
    ancestors: [{ type: Schema.Types.ObjectId, ref: 'Category' }],
    depth: { type: Number, default: 0 },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    sortOrder: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

categorySchema.plugin(tenantPlugin);
categorySchema.plugin(softDeletePlugin);

categorySchema.index(
  { organizationId: 1, slug: 1 },
  { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } },
);
categorySchema.index({ organizationId: 1, parent: 1, sortOrder: 1 });
categorySchema.index({ organizationId: 1, ancestors: 1 });

module.exports = mongoose.models.Category || mongoose.model('Category', categorySchema);
