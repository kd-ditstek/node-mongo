'use strict';

const { RefreshToken, UserToken } = require('../../database/models');
const { runAsSystem } = require('../../utils/tenant-context');

const DAY = 24 * 60 * 60 * 1000;

/**
 * Scheduled housekeeping. TTL indexes already purge expired tokens; this also removes revoked /
 * used ones after a grace period (kept for reuse detection and auditing).
 */
module.exports = async function maintenanceProcessor(job) {
  if (job.name !== 'cleanup-tokens') return { skipped: job.name };
  const cutoff = new Date(Date.now() - 7 * DAY);
  return runAsSystem(async () => {
    const refresh = await RefreshToken.deleteMany({
      $or: [{ expiresAt: { $lt: cutoff } }, { revokedAt: { $lt: cutoff } }],
    });
    const single = await UserToken.deleteMany({ $or: [{ expiresAt: { $lt: cutoff } }, { usedAt: { $lt: cutoff } }] });
    return { refreshTokensDeleted: refresh.deletedCount, userTokensDeleted: single.deletedCount };
  });
};
