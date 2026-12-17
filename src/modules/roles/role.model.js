'use strict';

const mongoose = require('../../database/mongoose');
const { tenantPlugin } = require('../../database/plugins/tenant.plugin');
const { PERMISSIONS } = require('../permissions/permissions.catalog');

const { Schema } = mongoose;

/**
 * Roles are either system roles (organizationId = null, seeded from the catalogue, shared by
 * every organization, immutable for tenants) or custom roles owned by one organization.
 * The tenant plugin runs in `shared` mode: reads return own + system roles, writes only own.
 */
const roleSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 100, match: /^[a-z0-9_-]+$/ },
    description: { type: String, trim: true, maxlength: 255 },
    permissions: {
      type: [String],
      default: [],
      validate: {
        validator: (list) => list.every((p) => Object.hasOwn(PERMISSIONS, p)),
        message: 'Unknown permission in list',
      },
    },
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true },
);

roleSchema.plugin(tenantPlugin, { shared: true });

roleSchema.index({ organizationId: 1, slug: 1 }, { unique: true });

module.exports = mongoose.models.Role || mongoose.model('Role', roleSchema);
