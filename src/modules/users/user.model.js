'use strict';

const mongoose = require('../../database/mongoose');
const { softDeletePlugin } = require('../../database/plugins/soft-delete.plugin');

const { Schema } = mongoose;

/**
 * A person / login identity. Users are global (one account, one email) and join organizations
 * through memberships (see membership.model.js), which carry their roles per organization.
 */
const channelPreferenceSchema = new Schema({ email: Boolean, inApp: Boolean }, { _id: false });

const userSchema = new Schema(
  {
    firstName: { type: String, required: true, trim: true, maxlength: 100 },
    lastName: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 191 },
    passwordHash: { type: String, required: true, select: false, hidden: true },
    status: { type: String, enum: ['pending', 'active', 'inactive'], default: 'pending', index: true },
    // Platform super admin: explicit flag, only granted by another super admin (audited).
    isSuperAdmin: { type: Boolean, default: false, index: true },
    emailVerifiedAt: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    failedLoginAttempts: { type: Number, default: 0, select: false, hidden: true },
    lockedUntil: { type: Date, default: null, select: false, hidden: true },
    passwordChangedAt: { type: Date, default: null },
    defaultOrganization: { type: Schema.Types.ObjectId, ref: 'Organization', default: null },
    profile: {
      phone: { type: String, trim: true, maxlength: 30 },
      jobTitle: { type: String, trim: true, maxlength: 100 },
      timezone: { type: String, maxlength: 64 },
      locale: { type: String, maxlength: 16 },
      avatarFile: { type: Schema.Types.ObjectId, ref: 'File' },
    },
    // Per notification category: which channels the user wants (missing = template default).
    notificationPreferences: { type: Map, of: channelPreferenceSchema, default: {} },
  },
  { timestamps: true },
);

userSchema.plugin(softDeletePlugin);

// Global uniqueness of live accounts; a soft-deleted account frees its email.
userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { deletedAt: { $type: 'null' } } });
userSchema.index({ firstName: 'text', lastName: 'text', email: 'text' });

userSchema.virtual('fullName').get(function fullName() {
  return `${this.firstName} ${this.lastName}`.trim();
});

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
