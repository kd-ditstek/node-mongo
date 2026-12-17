'use strict';

const mongoose = require('../../database/mongoose');
const { AppError } = require('../../utils/errors');

const { Schema } = mongoose;

/**
 * Append-only audit trail (requirements Module 10).
 * Immutability is enforced in the data layer: every update / delete / replace operation on this
 * model throws, and the API exposes read endpoints only. For stronger guarantees in production,
 * grant the application's database user `insert` + `find` only on this collection
 * (see docs/database.md).
 */
const auditLogSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', default: null },
    user: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    action: { type: String, required: true, maxlength: 100 },
    entity: { type: String, required: true, maxlength: 100 },
    entityId: { type: String, default: null, maxlength: 100 },
    requestId: { type: String, default: null },
    ipAddress: { type: String, default: null, maxlength: 45 },
    userAgent: { type: String, default: null, maxlength: 255 },
    changes: { type: Schema.Types.Mixed, default: null },
    metadata: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

auditLogSchema.index({ organizationId: 1, createdAt: -1 });
auditLogSchema.index({ organizationId: 1, entity: 1, entityId: 1, createdAt: -1 });
auditLogSchema.index({ organizationId: 1, user: 1, createdAt: -1 });
auditLogSchema.index({ organizationId: 1, action: 1, createdAt: -1 });

const immutableError = () => new AppError('Audit logs are immutable', { statusCode: 403, code: 'AUDIT_LOG_IMMUTABLE' });

auditLogSchema.pre(
  [
    'updateOne',
    'updateMany',
    'findOneAndUpdate',
    'replaceOne',
    'findOneAndReplace',
    'deleteOne',
    'deleteMany',
    'findOneAndDelete',
  ],
  function rejectMutation() {
    throw immutableError();
  },
);
auditLogSchema.pre('save', function onlyInsert() {
  if (!this.isNew) throw immutableError();
});
auditLogSchema.pre('bulkWrite', function onlyInsertBulk(ops) {
  if (ops.some((op) => !op.insertOne)) throw immutableError();
});

module.exports = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
