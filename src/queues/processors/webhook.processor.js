'use strict';

const webhooks = require('../../modules/webhooks/webhook.service');
const { runWithTenant } = require('../../utils/tenant-context');

/** One delivery attempt; throwing makes BullMQ retry with exponential backoff. */
module.exports = async function webhookProcessor(job) {
  return runWithTenant(job.data.organizationId, () =>
    webhooks.deliver(job.data.deliveryId, { attemptsMade: job.attemptsMade }),
  );
};
