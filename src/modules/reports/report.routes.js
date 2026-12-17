'use strict';

const { createRouter } = require('../../utils/router');
const { success } = require('../../utils/response');
const { z, objectId, dateRange, booleanString } = require('../../validators/common');
const { ORDER_STATUSES } = require('../orders/order.model');
const service = require('./report.service');
const { FORMATS } = require('./report.exporter');

const r = createRouter({ basePath: '/reports', tag: 'Reports' });

const typeParams = z.object({ type: z.enum(service.REPORT_TYPES) });
const filters = z.object({
  ...dateRange,
  groupBy: z.enum(['day', 'week', 'month']).optional().describe('sales'),
  status: z.enum(ORDER_STATUSES).optional().describe('orders'),
  customerId: objectId.optional().describe('orders'),
  categoryId: objectId.optional().describe('products'),
  sortBy: z.enum(['revenue', 'units']).optional().describe('products'),
  warehouseId: objectId.optional().describe('inventory'),
  lowStockOnly: booleanString.optional().describe('inventory'),
});
const query = filters.extend({
  format: z.enum(['json', ...Object.keys(FORMATS)]).default('json'),
  page: z.coerce.number().int().min(1).default(1).describe('orders'),
  limit: z.coerce.number().int().min(1).max(500).default(50).describe('orders (json); products: max rows'),
});

r.get('/', { summary: 'Available reports, formats and columns', permission: 'reports:read' }, async (req, res) => {
  success(res, { message: 'Reports fetched successfully', data: service.catalogue(req.user) });
});

r.get(
  '/exports/:jobId',
  {
    summary: 'Status of an asynchronous export',
    permission: 'reports:read',
    params: z.object({ jobId: z.string().max(64) }),
  },
  async (req, res) => {
    success(res, {
      message: 'Export status fetched successfully',
      data: await service.exportStatus(req.user, req.validated.params.jobId),
    });
  },
);

r.get(
  '/:type',
  {
    summary: 'Run a report: dashboard | sales | products | inventory | orders | organizations',
    description:
      'format=json returns data (orders is paginated); csv / xlsx download a file (capped at REPORT_MAX_EXPORT_ROWS rows). ' +
      'Date range defaults to the last 30 days (max 2 years). organizations is a cross-tenant report for super admins.',
    permission: 'reports:read',
    params: typeParams,
    query,
    produces: ['application/json', 'text/csv', FORMATS.xlsx.mime],
  },
  async (req, res) => {
    const { format, page, limit, ...f } = req.validated.query;
    const { type } = req.validated.params;
    if (format === 'json') {
      const paging = type === 'orders' ? { page, limit } : undefined;
      const result = await service.run(req.user, type, type === 'products' ? { ...f, limit } : f, paging);
      const meta = paging
        ? { page, limit, total: result.total, totalPages: Math.ceil(result.total / limit) }
        : undefined;
      return success(res, { message: 'Report generated successfully', data: result, meta });
    }
    const file = await service.download(req.user, type, format, f);
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(file.buffer);
  },
);

r.post(
  '/:type/exports',
  {
    summary: 'Generate a report export in the background',
    description: 'The file is stored in Files and an in-app notification is sent when ready.',
    permission: 'reports:read',
    params: typeParams,
    body: z.object({ format: z.enum(Object.keys(FORMATS)), filters: filters.optional().default({}) }),
    status: 202,
  },
  async (req, res) => {
    const { format, filters: f } = req.validated.body;
    success(res, {
      statusCode: 202,
      message: 'Export queued',
      data: await service.requestExport(req.user, req.validated.params.type, format, f),
    });
  },
);

module.exports = r;
