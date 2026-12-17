'use strict';

const { leanToJSON } = require('../database/plugins/base.plugin');

/**
 * Pagination + whitelisted sorting for list endpoints (requirements §4.5).
 * `limit` is already capped by the zod list schema; sort fields are validated against `sortable`
 * so clients cannot sort on unindexed or internal fields.
 */
function toPage(query, sortable = ['createdAt'], defaultSort = 'createdAt') {
  const page = query.page || 1;
  const limit = query.limit || 20;
  const sortBy = sortable.includes(query.sortBy) ? query.sortBy : defaultSort;
  const dir = query.sortOrder === 'asc' ? 1 : -1;
  // _id as tie-breaker gives a stable order across pages.
  return { page, limit, skip: (page - 1) * limit, sort: { [sortBy]: dir, _id: dir } };
}

/**
 * Runs a paginated find + count.
 * @param {import('mongoose').Model} Model
 * @param {object} filter
 * @param {object} query validated list query
 * @param {{sortable?: string[], defaultSort?: string, populate?: any, select?: string|object, lean?: boolean}} opts
 */
async function paginate(Model, filter, query, opts = {}) {
  const { sortable = ['createdAt'], defaultSort = 'createdAt', populate, select, lean = false } = opts;
  const { page, limit, skip, sort } = toPage(query, sortable, defaultSort);
  let finder = Model.find(filter).sort(sort).skip(skip).limit(limit);
  if (select) finder = finder.select(select);
  if (populate) finder = finder.populate(populate);
  if (lean) finder = finder.lean();
  const [rows, total] = await Promise.all([finder.exec(), Model.countDocuments(filter)]);
  return { rows: lean ? leanToJSON(rows) : rows, total, page, limit };
}

/** Escapes user input for use inside a RegExp (safe prefix / contains search). */
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Inclusive date range filter from validated `from` / `to` (date-only `to` means end of day). */
function dateRangeFilter({ from, to } = {}, field = 'createdAt') {
  if (!from && !to) return {};
  const range = {};
  if (from) range.$gte = new Date(from);
  if (to) range.$lte = new Date(to.length === 10 ? `${to}T23:59:59.999Z` : to);
  return { [field]: range };
}

module.exports = { toPage, paginate, escapeRegex, dateRangeFilter };
