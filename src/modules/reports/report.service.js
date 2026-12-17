'use strict';

const env = require('../../config/env');
const { REPORTS } = require('./report.definitions');
const exporter = require('./report.exporter');
const audit = require('../audit-logs/audit.service');
const cache = require('../../services/cache');
const queues = require('../../queues');
const { getTenantId } = require('../../utils/tenant-context');
const { NotFoundError, ForbiddenError, BadRequestError } = require('../../utils/errors');

function definition(user, type) {
  const def = REPORTS[type];
  if (!def) throw new NotFoundError('Report');
  if (def.platform && !user.isSuperAdmin) throw new ForbiddenError('Platform reports require super admin access');
  if (!def.platform && !getTenantId()) {
    throw new BadRequestError('An organization context is required (send X-Organization-Id)', {
      code: 'ORGANIZATION_CONTEXT_REQUIRED',
    });
  }
  return def;
}

function catalogue(user) {
  return Object.entries(REPORTS)
    .filter(([, d]) => !d.platform || user.isSuperAdmin)
    .map(([type, d]) => ({
      type,
      name: d.name,
      formats: d.exportable === false ? ['json'] : ['json', ...Object.keys(exporter.FORMATS)],
      paginated: Boolean(d.paginated),
      platform: Boolean(d.platform),
      columns: d.columns,
    }));
}

/** JSON report. The dashboard is cached briefly per organization and date range. */
async function run(user, type, filters, paging) {
  const def = definition(user, type);
  const exec = async () => ({
    report: type,
    name: def.name,
    columns: def.columns,
    ...(await def.run(filters, paging)),
  });
  if (type === 'dashboard')
    return cache.wrap(`dashboard:${getTenantId()}:${filters.from || ''}:${filters.to || ''}`, 60, exec);
  return exec();
}

/** Generates an export file in memory (used by synchronous downloads and by the reports worker). */
async function exportReport(user, type, format, filters) {
  const def = definition(user, type);
  if (def.exportable === false) throw new BadRequestError(`The ${type} report cannot be exported`);
  const { rows, summary } = await def.run(
    filters,
    def.paginated ? { page: 1, limit: env.REPORT_MAX_EXPORT_ROWS } : undefined,
  );
  return exporter.render(format, { key: type, name: def.name, columns: def.columns, rows, summary });
}

async function download(user, type, format, filters) {
  const file = await exportReport(user, type, format, filters);
  await audit.record({ action: audit.ACTIONS.EXPORT, entity: 'report', entityId: type, metadata: { format, filters } });
  return file;
}

/** Queues a large export; the worker stores the file (Files module) and notifies the requester. */
async function requestExport(user, type, format, filters) {
  const def = definition(user, type);
  if (def.exportable === false) throw new BadRequestError(`The ${type} report cannot be exported`);
  // The generated file is stored in (and owned by) the current organization.
  if (!getTenantId()) {
    throw new BadRequestError('An organization context is required to store the export (send X-Organization-Id)', {
      code: 'ORGANIZATION_CONTEXT_REQUIRED',
    });
  }
  const job = await queues.enqueue(queues.QUEUES.REPORTS, 'export', {
    organizationId: getTenantId(),
    userId: user.id,
    isSuperAdmin: user.isSuperAdmin,
    type,
    format,
    filters,
  });
  await audit.record({
    action: audit.ACTIONS.EXPORT,
    entity: 'report',
    entityId: type,
    metadata: { format, filters, async: true, jobId: job.id },
  });
  return { jobId: job.id, status: 'queued' };
}

async function exportStatus(user, jobId) {
  const job = await queues.getQueue(queues.QUEUES.REPORTS).getJob(jobId);
  if (!job || (job.data.userId !== user.id && !user.isSuperAdmin)) throw new NotFoundError('Export job');
  const state = await job.getState();
  return {
    jobId: job.id,
    status: state,
    type: job.data.type,
    format: job.data.format,
    fileId: job.returnvalue?.fileId ?? null,
    error: state === 'failed' ? job.failedReason : null,
    createdAt: new Date(job.timestamp).toISOString(),
    finishedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
  };
}

module.exports = {
  catalogue,
  run,
  exportReport,
  download,
  requestExport,
  exportStatus,
  REPORT_TYPES: Object.keys(REPORTS),
};
