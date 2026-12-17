'use strict';

const { QUEUES } = require('..');

/** Queue name -> processor. */
module.exports = {
  [QUEUES.EMAIL]: require('./email.processor'),
  [QUEUES.NOTIFICATIONS]: require('./notification.processor'),
  [QUEUES.WEBHOOKS]: require('./webhook.processor'),
  [QUEUES.REPORTS]: require('./report.processor'),
  [QUEUES.MAINTENANCE]: require('./maintenance.processor'),
};
