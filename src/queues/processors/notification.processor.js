'use strict';

const notifications = require('../../modules/notifications/notification.service');
const { runWithTenant } = require('../../utils/tenant-context');

/** Fan-out: delivers one template to many users without blocking the originating request. */
module.exports = async function notificationProcessor(job) {
  const { userIds, organizationId, template, data, channels, dedupeKey } = job.data;
  const run = async () => {
    for (const userId of userIds)
      await notifications.notify({ userId, organizationId, template, data, channels, dedupeKey });
  };
  await (organizationId ? runWithTenant(organizationId, run) : run());
  return { notified: userIds.length };
};
