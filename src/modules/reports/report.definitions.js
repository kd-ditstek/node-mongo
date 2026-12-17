'use strict';

const mongoose = require('../../database/mongoose');
const env = require('../../config/env');
const { Order, Inventory, Product, Organization, Membership } = require('../../database/models');
const { getTenantId, runAsSystem } = require('../../utils/tenant-context');
const { BadRequestError } = require('../../utils/errors');

const { ObjectId } = mongoose.Types;

/**
 * Report catalogue (requirements Module 12), implemented with MongoDB aggregation pipelines.
 * Each report declares its columns (used by CSV/Excel exports) and a `run(filters, paging)`
 * function returning { rows, summary, total? }.
 *
 * Performance controls: every pipeline runs with maxTimeMS, date ranges default to 30 days and
 * are capped at 2 years, list-style reports are paginated, exports are capped by
 * REPORT_MAX_EXPORT_ROWS.
 */

const MAX_RANGE_DAYS = 731;
const PIPELINE_OPTIONS = { maxTimeMS: 30_000, allowDiskUse: true };

/** Decimal128 aggregation result -> "123.45" */
const money = (expr) => ({ $toString: { $round: [{ $ifNull: [expr, 0] }, 2] } });

function dateBounds(filters) {
  const to = filters.to ? new Date(filters.to.length === 10 ? `${filters.to}T23:59:59.999Z` : filters.to) : new Date();
  const from = filters.from ? new Date(filters.from) : new Date(to.getTime() - 30 * 24 * 3600 * 1000);
  if (from > to) throw new BadRequestError('"from" must be before "to"');
  if ((to - from) / 86_400_000 > MAX_RANGE_DAYS)
    throw new BadRequestError(`Date range cannot exceed ${MAX_RANGE_DAYS} days`);
  return { from, to };
}

async function orgSettings() {
  const org = await Organization.findById(getTenantId()).select('settings').lean();
  return {
    timezone: org?.settings?.timezone || 'UTC',
    currency: org?.settings?.currency || 'USD',
    lowStockThreshold: org?.settings?.lowStockThreshold ?? env.LOW_STOCK_THRESHOLD,
  };
}

const aggregate = (Model, pipeline) => Model.aggregate(pipeline).option(PIPELINE_OPTIONS);

const PERIOD_FORMAT = { day: '%Y-%m-%d', week: '%G-W%V', month: '%Y-%m' };

const REPORTS = {
  dashboard: {
    name: 'Dashboard summary',
    exportable: false,
    columns: [],
    /** KPIs, status breakdown, daily revenue and top products in ONE $facet over orders, plus stock/catalogue counters. */
    async run(filters) {
      const { from, to } = dateBounds(filters);
      const { timezone, currency, lowStockThreshold } = await orgSettings();
      const [orders] = await aggregate(Order, [
        { $match: { createdAt: { $gte: from, $lte: to } } },
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  orders: { $sum: 1 },
                  // Conditional sums: revenue excludes cancelled orders.
                  revenue: { $sum: { $cond: [{ $ne: ['$status', 'cancelled'] }, '$total', 0] } },
                  units: { $sum: { $cond: [{ $ne: ['$status', 'cancelled'] }, '$itemCount', 0] } },
                  cancelled: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
                  customers: { $addToSet: '$customer' },
                },
              },
              {
                $project: {
                  _id: 0,
                  orders: 1,
                  units: 1,
                  cancelled: 1,
                  revenue: money('$revenue'),
                  averageOrderValue: money({
                    $cond: [
                      { $gt: [{ $subtract: ['$orders', '$cancelled'] }, 0] },
                      { $divide: ['$revenue', { $subtract: ['$orders', '$cancelled'] }] },
                      0,
                    ],
                  }),
                  uniqueCustomers: { $size: '$customers' },
                },
              },
            ],
            byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }, { $sort: { count: -1 } }],
            revenueByDay: [
              { $match: { status: { $ne: 'cancelled' } } },
              {
                $group: {
                  _id: { $dateTrunc: { date: '$createdAt', unit: 'day', timezone } },
                  revenue: { $sum: '$total' },
                  orders: { $sum: 1 },
                },
              },
              { $sort: { _id: 1 } },
              {
                $project: {
                  _id: 0,
                  date: { $dateToString: { date: '$_id', format: '%Y-%m-%d', timezone } },
                  orders: 1,
                  revenue: money('$revenue'),
                },
              },
            ],
            topProducts: [
              { $match: { status: { $ne: 'cancelled' } } },
              { $unwind: '$items' },
              {
                $group: {
                  _id: '$items.product',
                  sku: { $first: '$items.sku' },
                  name: { $first: '$items.name' },
                  units: { $sum: '$items.quantity' },
                  revenue: { $sum: '$items.lineTotal' },
                },
              },
              { $sort: { revenue: -1 } },
              { $limit: 5 },
              {
                $project: {
                  _id: 0,
                  productId: { $toString: '$_id' },
                  sku: 1,
                  name: 1,
                  units: 1,
                  revenue: money('$revenue'),
                },
              },
            ],
            recentOrders: [
              { $sort: { createdAt: -1 } },
              { $limit: 5 },
              {
                $project: {
                  _id: 0,
                  id: { $toString: '$_id' },
                  orderNumber: 1,
                  status: 1,
                  total: money('$total'),
                  createdAt: 1,
                },
              },
            ],
          },
        },
      ]);

      const [stock] = await aggregate(Inventory, [
        {
          $addFields: {
            available: { $subtract: ['$quantity', '$reserved'] },
            threshold: { $ifNull: ['$lowStockThreshold', lowStockThreshold] },
          },
        },
        {
          $group: {
            _id: null,
            records: { $sum: 1 },
            unitsOnHand: { $sum: '$quantity' },
            unitsReserved: { $sum: '$reserved' },
            lowStock: { $sum: { $cond: [{ $lte: ['$available', '$threshold'] }, 1, 0] } },
            outOfStock: { $sum: { $cond: [{ $lte: ['$available', 0] }, 1, 0] } },
          },
        },
      ]);
      const [activeProducts, members] = await Promise.all([
        Product.countDocuments({ status: 'active' }),
        Membership.countDocuments({ status: 'active' }),
      ]);

      return {
        rows: [],
        summary: {
          from: from.toISOString(),
          to: to.toISOString(),
          currency,
          sales: orders.totals[0] ?? {
            orders: 0,
            units: 0,
            cancelled: 0,
            revenue: '0.00',
            averageOrderValue: '0.00',
            uniqueCustomers: 0,
          },
          ordersByStatus: Object.fromEntries(orders.byStatus.map((s) => [s._id, s.count])),
          revenueByDay: orders.revenueByDay,
          topProducts: orders.topProducts,
          recentOrders: orders.recentOrders,
          inventory: stock
            ? {
                records: stock.records,
                unitsOnHand: stock.unitsOnHand,
                unitsReserved: stock.unitsReserved,
                lowStock: stock.lowStock,
                outOfStock: stock.outOfStock,
              }
            : { records: 0, unitsOnHand: 0, unitsReserved: 0, lowStock: 0, outOfStock: 0 },
          catalogue: { activeProducts },
          members: { active: members },
        },
      };
    },
  },

  sales: {
    name: 'Sales by period',
    columns: [
      { key: 'period', header: 'Period' },
      { key: 'orders', header: 'Orders' },
      { key: 'units', header: 'Units sold' },
      { key: 'revenue', header: 'Revenue', type: 'money' },
      { key: 'averageOrderValue', header: 'Avg. order value', type: 'money' },
      { key: 'cancelledOrders', header: 'Cancelled' },
    ],
    /** Date-based aggregation with $dateTrunc in the organization's timezone (day / week / month). */
    async run(filters) {
      const { from, to } = dateBounds(filters);
      const { timezone, currency } = await orgSettings();
      const unit = filters.groupBy || 'day';
      const rows = await aggregate(Order, [
        { $match: { createdAt: { $gte: from, $lte: to } } },
        {
          $group: {
            _id: {
              $dateTrunc: { date: '$createdAt', unit, timezone, ...(unit === 'week' ? { startOfWeek: 'monday' } : {}) },
            },
            orders: { $sum: { $cond: [{ $ne: ['$status', 'cancelled'] }, 1, 0] } },
            cancelledOrders: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
            units: { $sum: { $cond: [{ $ne: ['$status', 'cancelled'] }, '$itemCount', 0] } },
            revenue: { $sum: { $cond: [{ $ne: ['$status', 'cancelled'] }, '$total', 0] } },
          },
        },
        { $sort: { _id: 1 } },
        {
          $project: {
            _id: 0,
            period: { $dateToString: { date: '$_id', format: PERIOD_FORMAT[unit], timezone } },
            orders: 1,
            cancelledOrders: 1,
            units: 1,
            revenue: money('$revenue'),
            averageOrderValue: money({ $cond: [{ $gt: ['$orders', 0] }, { $divide: ['$revenue', '$orders'] }, 0] }),
          },
        },
      ]);
      const totals = rows.reduce(
        (acc, r) => ({
          orders: acc.orders + r.orders,
          units: acc.units + r.units,
          revenueCents: acc.revenueCents + Math.round(Number(r.revenue) * 100),
        }),
        { orders: 0, units: 0, revenueCents: 0 },
      );
      return {
        rows,
        summary: {
          from: from.toISOString(),
          to: to.toISOString(),
          groupBy: unit,
          timezone,
          currency,
          orders: totals.orders,
          units: totals.units,
          revenue: (totals.revenueCents / 100).toFixed(2),
        },
      };
    },
  },

  products: {
    name: 'Product performance',
    columns: [
      { key: 'sku', header: 'SKU' },
      { key: 'name', header: 'Product' },
      { key: 'category', header: 'Category' },
      { key: 'orders', header: 'Orders' },
      { key: 'units', header: 'Units sold' },
      { key: 'revenue', header: 'Revenue', type: 'money' },
      { key: 'revenueShare', header: 'Revenue share %' },
      { key: 'averagePrice', header: 'Avg. unit price', type: 'money' },
    ],
    /** $unwind order lines, group per product, $lookup product + category, share of revenue via $cond. */
    async run(filters) {
      const { from, to } = dateBounds(filters);
      const match = { createdAt: { $gte: from, $lte: to }, status: { $ne: 'cancelled' } };
      const rows = await aggregate(Order, [
        { $match: match },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.product',
            sku: { $first: '$items.sku' },
            name: { $first: '$items.name' },
            orders: { $addToSet: '$_id' },
            units: { $sum: '$items.quantity' },
            revenue: { $sum: '$items.lineTotal' },
          },
        },
        {
          $lookup: {
            from: 'products',
            localField: '_id',
            foreignField: '_id',
            as: 'product',
            pipeline: [{ $project: { category: 1, categoryPath: 1 } }],
          },
        },
        { $set: { product: { $first: '$product' } } },
        ...(filters.categoryId ? [{ $match: { 'product.categoryPath': new ObjectId(filters.categoryId) } }] : []),
        {
          $lookup: {
            from: 'categories',
            localField: 'product.category',
            foreignField: '_id',
            as: 'category',
            pipeline: [{ $project: { name: 1 } }],
          },
        },
        {
          $group: {
            _id: null,
            grandTotal: { $sum: '$revenue' },
            items: { $push: '$$ROOT' },
          },
        },
        { $unwind: '$items' },
        {
          $project: {
            _id: 0,
            productId: { $toString: '$items._id' },
            sku: '$items.sku',
            name: '$items.name',
            category: { $ifNull: [{ $first: '$items.category.name' }, '-'] },
            orders: { $size: '$items.orders' },
            units: '$items.units',
            revenue: money('$items.revenue'),
            averagePrice: money({ $divide: ['$items.revenue', '$items.units'] }),
            revenueShare: {
              $cond: [
                { $gt: ['$grandTotal', 0] },
                { $round: [{ $multiply: [{ $divide: ['$items.revenue', '$grandTotal'] }, 100] }, 2] },
                0,
              ],
            },
            sortKey: '$items.revenue',
          },
        },
        { $sort: { [filters.sortBy === 'units' ? 'units' : 'sortKey']: -1, sku: 1 } },
        { $limit: filters.limit ?? 100 },
        { $unset: 'sortKey' },
      ]);
      return {
        rows: rows.map((r) => ({ ...r, revenueShare: Number(r.revenueShare.toString()) })),
        summary: { from: from.toISOString(), to: to.toISOString(), products: rows.length },
      };
    },
  },

  inventory: {
    name: 'Inventory valuation',
    columns: [
      { key: 'sku', header: 'SKU' },
      { key: 'name', header: 'Product' },
      { key: 'warehouse', header: 'Warehouse' },
      { key: 'quantity', header: 'On hand' },
      { key: 'reserved', header: 'Reserved' },
      { key: 'available', header: 'Available' },
      { key: 'threshold', header: 'Threshold' },
      { key: 'stockStatus', header: 'Status' },
      { key: 'unitCost', header: 'Unit cost', type: 'money' },
      { key: 'stockValue', header: 'Stock value (cost)', type: 'money' },
      { key: 'retailValue', header: 'Stock value (retail)', type: 'money' },
    ],
    /** Valuation per product x warehouse; stock status via $switch; cost falls back to price. */
    async run(filters) {
      const { lowStockThreshold } = await orgSettings();
      const match = {};
      if (filters.warehouseId) match.warehouse = new ObjectId(filters.warehouseId);
      const rows = await aggregate(Inventory, [
        { $match: match },
        {
          $lookup: {
            from: 'products',
            localField: 'product',
            foreignField: '_id',
            as: 'product',
            pipeline: [{ $match: { deletedAt: null } }, { $project: { sku: 1, name: 1, price: 1, cost: 1 } }],
          },
        },
        { $unwind: '$product' },
        {
          $lookup: {
            from: 'warehouses',
            localField: 'warehouse',
            foreignField: '_id',
            as: 'warehouse',
            pipeline: [{ $project: { code: 1 } }],
          },
        },
        { $unwind: '$warehouse' },
        {
          $set: {
            available: { $subtract: ['$quantity', '$reserved'] },
            threshold: { $ifNull: ['$lowStockThreshold', lowStockThreshold] },
            unitCost: { $ifNull: ['$product.cost', '$product.price'] },
          },
        },
        {
          $set: {
            stockStatus: {
              $switch: {
                branches: [
                  { case: { $lte: ['$available', 0] }, then: 'out_of_stock' },
                  { case: { $lte: ['$available', '$threshold'] }, then: 'low_stock' },
                ],
                default: 'in_stock',
              },
            },
          },
        },
        ...(filters.lowStockOnly ? [{ $match: { stockStatus: { $in: ['low_stock', 'out_of_stock'] } } }] : []),
        { $sort: { 'product.sku': 1, 'warehouse.code': 1 } },
        {
          $project: {
            _id: 0,
            sku: '$product.sku',
            name: '$product.name',
            warehouse: '$warehouse.code',
            quantity: 1,
            reserved: 1,
            available: 1,
            threshold: 1,
            stockStatus: 1,
            unitCost: money('$unitCost'),
            stockValue: money({ $multiply: ['$unitCost', '$quantity'] }),
            retailValue: money({ $multiply: ['$product.price', '$quantity'] }),
          },
        },
        { $limit: env.REPORT_MAX_EXPORT_ROWS },
      ]);
      const cents = (k) => rows.reduce((s, r) => s + Math.round(Number(r[k]) * 100), 0) / 100;
      return {
        rows,
        summary: {
          records: rows.length,
          unitsOnHand: rows.reduce((s, r) => s + r.quantity, 0),
          unitsReserved: rows.reduce((s, r) => s + r.reserved, 0),
          lowStock: rows.filter((r) => r.stockStatus === 'low_stock').length,
          outOfStock: rows.filter((r) => r.stockStatus === 'out_of_stock').length,
          totalStockValue: cents('stockValue').toFixed(2),
          totalRetailValue: cents('retailValue').toFixed(2),
        },
      };
    },
  },

  orders: {
    name: 'Orders',
    paginated: true,
    columns: [
      { key: 'orderNumber', header: 'Order #' },
      { key: 'createdAt', header: 'Date' },
      { key: 'customerEmail', header: 'Customer' },
      { key: 'status', header: 'Status' },
      { key: 'itemCount', header: 'Units' },
      { key: 'total', header: 'Total', type: 'money' },
      { key: 'currency', header: 'Currency' },
    ],
    /** Paginated order list with a status summary, in one $facet. */
    async run(filters, { page = 1, limit = env.REPORT_MAX_EXPORT_ROWS } = {}) {
      const { from, to } = dateBounds(filters);
      const match = { createdAt: { $gte: from, $lte: to } };
      if (filters.status) match.status = filters.status;
      if (filters.customerId) match.customer = new ObjectId(filters.customerId);
      const [result] = await aggregate(Order, [
        { $match: match },
        {
          $facet: {
            rows: [
              { $sort: { createdAt: -1, _id: -1 } },
              { $skip: (page - 1) * limit },
              { $limit: limit },
              {
                $lookup: {
                  from: 'users',
                  localField: 'customer',
                  foreignField: '_id',
                  as: 'customer',
                  pipeline: [{ $project: { email: 1 } }],
                },
              },
              {
                $project: {
                  _id: 0,
                  id: { $toString: '$_id' },
                  orderNumber: 1,
                  createdAt: { $dateToString: { date: '$createdAt' } },
                  customerEmail: { $first: '$customer.email' },
                  status: 1,
                  itemCount: 1,
                  total: money('$total'),
                  currency: 1,
                },
              },
            ],
            total: [{ $count: 'count' }],
            byStatus: [{ $group: { _id: '$status', count: { $sum: 1 }, value: { $sum: '$total' } } }],
          },
        },
      ]);
      return {
        rows: result.rows,
        total: result.total[0]?.count ?? 0,
        summary: {
          from: from.toISOString(),
          to: to.toISOString(),
          byStatus: Object.fromEntries(
            result.byStatus.map((s) => [s._id, { count: s.count, value: Number(s.value.toString()).toFixed(2) }]),
          ),
        },
      };
    },
  },

  organizations: {
    name: 'Organizations overview',
    platform: true,
    columns: [
      { key: 'name', header: 'Organization' },
      { key: 'slug', header: 'Slug' },
      { key: 'status', header: 'Status' },
      { key: 'members', header: 'Members' },
      { key: 'products', header: 'Products' },
      { key: 'orders', header: 'Orders' },
      { key: 'revenue', header: 'Revenue', type: 'money' },
    ],
    /** Cross-tenant report for super admins: explicitly runs outside tenant isolation. */
    async run(filters) {
      const { from, to } = dateBounds(filters);
      return runAsSystem(async () => {
        const rows = await aggregate(Organization, [
          {
            $lookup: {
              from: 'memberships',
              localField: '_id',
              foreignField: 'organizationId',
              as: 'm',
              pipeline: [{ $match: { status: 'active' } }, { $count: 'n' }],
            },
          },
          {
            $lookup: {
              from: 'products',
              localField: '_id',
              foreignField: 'organizationId',
              as: 'p',
              pipeline: [{ $match: { deletedAt: null } }, { $count: 'n' }],
            },
          },
          {
            $lookup: {
              from: 'orders',
              localField: '_id',
              foreignField: 'organizationId',
              as: 'o',
              pipeline: [
                { $match: { createdAt: { $gte: from, $lte: to }, status: { $ne: 'cancelled' } } },
                { $group: { _id: null, n: { $sum: 1 }, revenue: { $sum: '$total' } } },
              ],
            },
          },
          {
            $project: {
              _id: 0,
              id: { $toString: '$_id' },
              name: 1,
              slug: 1,
              status: 1,
              members: { $ifNull: [{ $first: '$m.n' }, 0] },
              products: { $ifNull: [{ $first: '$p.n' }, 0] },
              orders: { $ifNull: [{ $first: '$o.n' }, 0] },
              revenue: money({ $first: '$o.revenue' }),
            },
          },
          { $sort: { orders: -1, name: 1 } },
        ]);
        return { rows, summary: { from: from.toISOString(), to: to.toISOString(), organizations: rows.length } };
      });
    },
  },
};

module.exports = { REPORTS, MAX_RANGE_DAYS };
