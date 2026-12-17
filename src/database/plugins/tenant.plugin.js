'use strict';

const { Schema, Types } = require('mongoose');
const { getTenantId, isSystemScope } = require('../../utils/tenant-context');
const { AppError, ForbiddenError } = require('../../utils/errors');

/**
 * Central multi-tenant isolation (requirements Module 4, decision D7).
 *
 * Applied to every tenant-owned schema. It:
 *  - adds an immutable, indexed `organizationId` field;
 *  - injects `organizationId = <active tenant>` into every query, update, delete, count, distinct
 *    and aggregation pipeline;
 *  - stamps the active tenant on inserts (save / create / insertMany / bulkWrite) and rejects
 *    writes that target another organization;
 *  - FAILS CLOSED: if no tenant is active the operation throws instead of running unfiltered.
 *
 * The only ways around it are explicit and greppable:
 *  - `tenantContext.runAsSystem(fn)` for platform code paths (super-admin reports, auth lookups, jobs);
 *  - `{ skipTenant: true }` as a query/aggregate option for a single operation.
 *
 * `shared: true` models (e.g. roles) also contain platform-owned documents (organizationId = null):
 * reads return the tenant's documents plus shared ones; writes only ever touch the tenant's own.
 */

const READ_OPS = ['countDocuments', 'distinct', 'find', 'findOne'];
const WRITE_OPS = [
  'deleteMany',
  'deleteOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'replaceOne',
  'updateMany',
  'updateOne',
];

class TenantContextError extends AppError {
  constructor(modelName) {
    super('An organization context is required for this operation (send X-Organization-Id)', {
      statusCode: 400,
      code: 'ORGANIZATION_CONTEXT_REQUIRED',
      errors: [{ field: 'organizationId', message: `No active organization while accessing ${modelName}` }],
    });
  }
}

const toObjectId = (id) => (id instanceof Types.ObjectId ? id : new Types.ObjectId(String(id)));

function tenantPlugin(schema, { shared = false, field = 'organizationId' } = {}) {
  if (!schema.path(field)) {
    schema.add({
      [field]: {
        type: Schema.Types.ObjectId,
        ref: 'Organization',
        required: !shared,
        default: shared ? null : undefined,
        immutable: true,
        index: true,
      },
    });
  }
  schema.set('tenantScoped', true);

  /** Returns the active tenant id, null when isolation is explicitly bypassed, or throws. */
  function activeTenant(modelName, options = {}) {
    const skip = options.skipTenant === true;
    if (options.skipTenant !== undefined) delete options.skipTenant; // never forwarded to the driver
    if (skip || isSystemScope()) return null;
    const tenantId = getTenantId();
    if (!tenantId) throw new TenantContextError(modelName);
    return tenantId;
  }

  function stripTenantFromUpdate(update) {
    if (!update || typeof update !== 'object') return;
    delete update[field];
    for (const op of ['$set', '$setOnInsert', '$unset', '$rename', '$inc']) {
      if (update[op]) delete update[op][field];
    }
  }

  const readFilter = (tenantId) => (shared ? { $in: [toObjectId(tenantId), null] } : toObjectId(tenantId));

  schema.pre(READ_OPS, function scopeRead() {
    const tenantId = activeTenant(this.model.modelName, this.options);
    if (tenantId) this.setQuery({ ...this.getFilter(), [field]: readFilter(tenantId) });
  });

  schema.pre(WRITE_OPS, function scopeWrite() {
    const tenantId = activeTenant(this.model.modelName, this.options);
    if (tenantId) this.setQuery({ ...this.getFilter(), [field]: toObjectId(tenantId) });
    stripTenantFromUpdate(this.getUpdate());
  });

  schema.pre('estimatedDocumentCount', function noUnscopedCount() {
    // Metadata count cannot be filtered: only allowed when isolation is explicitly bypassed.
    if (activeTenant(this.model.modelName, this.options)) {
      throw new AppError('estimatedDocumentCount is not tenant-safe; use countDocuments', { code: 'TENANT_UNSAFE' });
    }
  });

  schema.pre('aggregate', function scopeAggregate() {
    const tenantId = activeTenant(this.model().modelName, this.options);
    if (!tenantId) return;
    const match = { [field]: readFilter(tenantId) };
    const pipeline = this.pipeline();
    const first = pipeline[0];
    // Stages that must stay first in the pipeline receive the tenant filter themselves / right after.
    if (first?.$geoNear) first.$geoNear.query = { ...(first.$geoNear.query || {}), ...match };
    else if (first?.$match?.$text)
      Object.assign(first.$match, match); // $text must stay in the first stage
    else if (first && (first.$search || first.$searchMeta || first.$vectorSearch))
      pipeline.splice(1, 0, { $match: match });
    else pipeline.unshift({ $match: match });
  });

  function stampDocument(doc, modelName) {
    if (isSystemScope()) {
      if (!shared && !doc[field]) throw new TenantContextError(modelName);
      return;
    }
    const tenantId = getTenantId();
    if (!tenantId) throw new TenantContextError(modelName);
    if (doc[field] == null) doc[field] = toObjectId(tenantId);
    else if (String(doc[field]) !== String(tenantId)) {
      throw new ForbiddenError('Cannot write data that belongs to another organization', {
        code: 'CROSS_TENANT_WRITE',
      });
    }
  }

  // Validation runs before 'save' hooks: stamp new documents here so `required` passes.
  schema.pre('validate', function stampNew() {
    if (this.isNew) stampDocument(this, this.constructor.modelName);
  });

  schema.pre('save', function scopeSave() {
    if (this.isNew) return stampDocument(this, this.constructor.modelName);
    if (isSystemScope()) return undefined;
    const tenantId = getTenantId();
    if (!tenantId) throw new TenantContextError(this.constructor.modelName);
    if (String(this[field]) !== String(tenantId)) {
      throw new ForbiddenError('Cannot modify data that belongs to another organization', {
        code: 'CROSS_TENANT_WRITE',
      });
    }
    return undefined;
  });

  // Mongoose 9 middleware: arguments are passed directly; throwing rejects the operation.
  schema.pre('insertMany', function scopeInsertMany(docs) {
    for (const doc of [].concat(docs)) stampDocument(doc, this.modelName);
  });

  schema.pre('bulkWrite', function scopeBulkWrite(ops) {
    if (isSystemScope()) return;
    const tenantId = getTenantId();
    if (!tenantId) throw new TenantContextError(this.modelName);
    const own = toObjectId(tenantId);
    for (const op of ops) {
      const [type] = Object.keys(op);
      const spec = op[type];
      if (type === 'insertOne') stampDocument(spec.document, this.modelName);
      else {
        spec.filter = { ...(spec.filter || {}), [field]: own };
        stripTenantFromUpdate(spec.update);
        if (spec.replacement) spec.replacement[field] = own;
      }
    }
  });
}

module.exports = { tenantPlugin, TenantContextError };
