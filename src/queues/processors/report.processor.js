'use strict';

const reports = require('../../modules/reports/report.service');
const files = require('../../modules/files/file.service');
const notifications = require('../../modules/notifications/notification.service');
const events = require('../../events/event-bus');
const { REPORTS } = require('../../modules/reports/report.definitions');
const { runWithTenant } = require('../../utils/tenant-context');

/** Generates a report export, stores it as a private file and notifies the requester. */
module.exports = async function reportProcessor(job) {
  const { organizationId, userId, isSuperAdmin, type, format, filters } = job.data;
  return runWithTenant(organizationId, async () => {
    const output = await reports.exportReport({ id: userId, isSuperAdmin }, type, format, filters || {});
    const file = await files.store({
      userId,
      buffer: output.buffer,
      originalName: output.filename,
      mimeType: output.mime,
      visibility: 'private',
      entity: { kind: 'report_export', id: String(job.id) },
      metadata: { type, format, filters },
    });
    await notifications.notify({
      userId,
      organizationId,
      template: 'report_ready',
      data: { reportName: REPORTS[type].name, format: format.toUpperCase(), fileId: String(file._id) },
      channels: ['in_app'],
    });
    await events.publish(
      events.EVENTS.REPORT_READY,
      { type, format, fileId: String(file._id), requestedBy: userId },
      { organizationId },
    );
    return { fileId: String(file._id) };
  });
};
