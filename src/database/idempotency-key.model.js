'use strict';

const mongoose = require('./mongoose');

const { Schema } = mongoose;

/**
 * Stored responses for idempotent requests (see middlewares/idempotency.js).
 * The unique index makes "first request wins" atomic across API instances; a TTL index purges
 * records after IDEMPOTENCY_TTL_HOURS.
 */
const idempotencyKeySchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', default: null },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    scope: { type: String, required: true },
    key: { type: String, required: true },
    requestHash: { type: String, required: true },
    status: { type: String, enum: ['processing', 'completed'], default: 'processing' },
    statusCode: { type: Number },
    responseBody: { type: Schema.Types.Mixed },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

idempotencyKeySchema.index({ organizationId: 1, user: 1, scope: 1, key: 1 }, { unique: true });
idempotencyKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.IdempotencyKey || mongoose.model('IdempotencyKey', idempotencyKeySchema);
