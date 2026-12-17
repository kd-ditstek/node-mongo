'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const { z, idParams, listQuery, objectId, dateRange } = require('../../validators/common');
const { AuditLog } = require('../../database/models');
const { paginate, dateRangeFilter } = require('../../utils/pagination');
const { BadRequestError, NotFoundError } = require('../../utils/errors');

/** Read-only API: audit logs can never be modified or deleted through the application. */
const r = createRouter({ basePath: '/audit-logs', tag: 'Audit Logs' });

/** Organization members see their organization's trail; super admins without a tenant see platform entries. */
function scope(req) {
  if (req.tenantId) return { organizationId: req.tenantId };
  if (req.user.isSuperAdmin) return {};
  throw new BadRequestError('No active organization', { code: 'ORGANIZATION_CONTEXT_REQUIRED' });
}

r.get(
  '/',
  {
    summary: 'Search audit logs',
    permission: 'audit:read',
    query: listQuery(['createdAt'], {
      userId: objectId.optional(),
      action: z.string().trim().max(100).optional(),
      entity: z.string().trim().max(100).optional(),
      entityId: z.string().trim().max(100).optional(),
      requestId: z.string().trim().max(100).optional(),
      ...dateRange,
    }),
  },
  async (req, res) => {
    const q = req.validated.query;
    const filter = { ...scope(req), ...dateRangeFilter(q) };
    if (q.userId) filter.user = q.userId;
    for (const key of ['action', 'entity', 'entityId', 'requestId']) if (q[key]) filter[key] = q[key];
    paginated(
      res,
      await paginate(AuditLog, filter, q, { populate: { path: 'user', select: 'firstName lastName email' } }),
      'Audit logs fetched successfully',
    );
  },
);

r.get('/:id', { summary: 'Get an audit log entry', permission: 'audit:read', params: idParams }, async (req, res) => {
  const entry = await AuditLog.findOne({ _id: req.validated.params.id, ...scope(req) }).populate(
    'user',
    'firstName lastName email',
  );
  if (!entry) throw new NotFoundError('Audit log');
  success(res, { message: 'Audit log fetched successfully', data: entry });
});

module.exports = r;
