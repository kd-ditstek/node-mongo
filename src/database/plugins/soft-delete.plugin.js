'use strict';

const { Schema } = require('mongoose');

/**
 * Soft deletion: documents get `deletedAt` / `deletedBy` and are hidden from every read
 * (queries and aggregations) unless the caller opts in with `{ withDeleted: true }` or filters on
 * `deletedAt` explicitly. `deletedAt` is always stored (null when live) so it can be used in
 * partial unique indexes: `partialFilterExpression: { deletedAt: { $type: 'null' } }`.
 */
const READ_OPS = ['countDocuments', 'distinct', 'find', 'findOne', 'findOneAndUpdate', 'updateMany', 'updateOne'];

function softDeletePlugin(schema) {
  schema.add({
    deletedAt: { type: Date, default: null, index: true },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  });

  schema.pre(READ_OPS, function hideDeleted() {
    const opts = this.getOptions();
    const withDeleted = opts.withDeleted === true;
    if (opts.withDeleted !== undefined) delete this.options.withDeleted;
    const filter = this.getFilter();
    if (!withDeleted && !Object.hasOwn(filter, 'deletedAt')) this.setQuery({ ...filter, deletedAt: null });
  });

  schema.pre('aggregate', function hideDeletedInPipeline() {
    const withDeleted = this.options.withDeleted === true;
    if (this.options.withDeleted !== undefined) delete this.options.withDeleted;
    if (withDeleted) return;
    const pipeline = this.pipeline();
    const first = pipeline[0];
    if (first?.$geoNear) first.$geoNear.query = { ...(first.$geoNear.query || {}), deletedAt: null };
    else if (first?.$match) Object.assign(first.$match, { deletedAt: first.$match.deletedAt ?? null });
    else pipeline.unshift({ $match: { deletedAt: null } });
  });

  schema.methods.softDelete = function softDelete(userId) {
    this.deletedAt = new Date();
    this.deletedBy = userId ?? null;
    return this.save();
  };

  schema.methods.restore = function restore() {
    this.deletedAt = null;
    this.deletedBy = null;
    return this.save();
  };
}

module.exports = { softDeletePlugin };
