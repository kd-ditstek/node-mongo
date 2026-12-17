'use strict';

const mongoose = require('../../database/mongoose');
const { tenantPlugin } = require('../../database/plugins/tenant.plugin');

const { Schema } = mongoose;

/**
 * Links a user to an organization with organization-scoped roles (decision D6).
 * A user may belong to many organizations; each membership has its own roles and status.
 * Tenant-scoped: listing members of another organization is impossible by construction.
 */
const membershipSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    roles: [{ type: Schema.Types.ObjectId, ref: 'Role' }],
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    joinedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

membershipSchema.plugin(tenantPlugin);

membershipSchema.index({ organizationId: 1, user: 1 }, { unique: true });
membershipSchema.index({ user: 1, status: 1 });
membershipSchema.index({ organizationId: 1, roles: 1 });

module.exports = mongoose.models.Membership || mongoose.model('Membership', membershipSchema);
