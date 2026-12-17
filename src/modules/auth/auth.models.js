'use strict';

const mongoose = require('../../database/mongoose');

const { Schema } = mongoose;

/**
 * Refresh tokens (decision D8): opaque random values, stored only as SHA-256 hashes.
 * `familyId` groups every rotation of one login session; re-using a rotated token revokes the family.
 * Expired tokens are purged automatically by a TTL index on `expiresAt`.
 */
const refreshTokenSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', default: null },
    tokenHash: { type: String, required: true, hidden: true },
    familyId: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, default: null },
    replacedBy: { type: Schema.Types.ObjectId, ref: 'RefreshToken', default: null },
    lastUsedAt: { type: Date, default: null },
    ipAddress: { type: String, maxlength: 45 },
    userAgent: { type: String, maxlength: 255 },
  },
  { timestamps: true },
);

refreshTokenSchema.index({ tokenHash: 1 }, { unique: true });
refreshTokenSchema.index({ user: 1, revokedAt: 1 });
refreshTokenSchema.index({ familyId: 1 });
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // TTL

/** Single-use tokens for email verification and password reset (hash only, TTL-purged). */
const userTokenSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: ['email_verification', 'password_reset'], required: true },
    tokenHash: { type: String, required: true, hidden: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

userTokenSchema.index({ tokenHash: 1 }, { unique: true });
userTokenSchema.index({ user: 1, type: 1, usedAt: 1 });
userTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // TTL

const RefreshToken = mongoose.models.RefreshToken || mongoose.model('RefreshToken', refreshTokenSchema);
const UserToken = mongoose.models.UserToken || mongoose.model('UserToken', userTokenSchema);

module.exports = { RefreshToken, UserToken };
