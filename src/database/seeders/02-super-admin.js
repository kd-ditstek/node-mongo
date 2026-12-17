'use strict';

const env = require('../../config/env');
const password = require('../../services/password');
const logger = require('../../utils/logger');

/**
 * Creates the platform super admin once. In production the credentials must be supplied through
 * SEED_SUPER_ADMIN_EMAIL / SEED_SUPER_ADMIN_PASSWORD (never hard-coded).
 */
module.exports = {
  async up({ models: { User } }) {
    const email = process.env.SEED_SUPER_ADMIN_EMAIL || (env.isProduction ? null : 'superadmin@example.com');
    const plain = process.env.SEED_SUPER_ADMIN_PASSWORD || (env.isProduction ? null : 'SuperAdmin@123');
    if (!email || !plain) {
      logger.warn('Skipping super admin seed: SEED_SUPER_ADMIN_EMAIL / SEED_SUPER_ADMIN_PASSWORD not set');
      return;
    }
    if (await User.exists({ email: email.toLowerCase() }).setOptions({ withDeleted: true })) return;
    await User.create({
      firstName: 'Super',
      lastName: 'Admin',
      email,
      passwordHash: await password.hash(plain),
      status: 'active',
      isSuperAdmin: true,
      emailVerifiedAt: new Date(),
      passwordChangedAt: new Date(),
    });
    logger.info({ email }, 'Super admin created');
  },
};
