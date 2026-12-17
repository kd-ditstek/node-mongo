'use strict';

const { ROLES } = require('../../modules/permissions/permissions.catalog');
const { runAsSystem } = require('../../utils/tenant-context');

/**
 * Upserts the system roles (organizationId = null) from the permission catalogue. Safe to re-run:
 * permission changes in code are applied to existing system roles.
 */
module.exports = {
  async up({ models: { Role } }) {
    await runAsSystem(async () => {
      for (const [slug, def] of Object.entries(ROLES)) {
        await Role.updateOne(
          { organizationId: null, slug },
          { $set: { name: def.name, description: def.description, permissions: def.permissions, isSystem: true } },
          { upsert: true, runValidators: true },
        );
      }
    });
  },
};
