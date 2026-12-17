'use strict';

const mongoose = require('../../database/mongoose');
const { Product, Category, Inventory } = require('../../database/models');
const { getTenantId } = require('../../utils/tenant-context');
const audit = require('../audit-logs/audit.service');
const events = require('../../events/event-bus');
const cache = require('../../services/cache');
const files = require('../files/file.service');
const { slugify } = require('../categories/category.service');
const { toPage } = require('../../utils/pagination');
const { BadRequestError, ConflictError, NotFoundError, ValidationError } = require('../../utils/errors');

const { ObjectId } = mongoose.Types;
const SORTABLE = ['createdAt', 'updatedAt', 'name', 'price', 'sku'];
const LIST_FIELDS = '-description -metadata';

/** Per-organization cache namespace for product lists/facets; bumped on every catalogue change. */
const listCache = () => cache.namespace(`products:${getTenantId()}`);

async function invalidate() {
  await listCache().invalidate();
}

/**
 * Builds the MongoDB filter shared by the list and facet endpoints. Values are explicitly typed
 * (ObjectId, numbers) so the same filter works in find() (cast by Mongoose) and aggregate() (not cast).
 */
async function buildFilter(query) {
  const filter = {};
  if (query.search) filter.$text = { $search: query.search };
  if (query.status) filter.status = query.status;
  if (query.categoryId) filter.categoryPath = new ObjectId(query.categoryId); // includes sub-categories
  if (query.brand) filter.brand = query.brand;
  if (query.tags?.length) filter.tags = query.tagsMode === 'all' ? { $all: query.tags } : { $in: query.tags };
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    filter.price = {};
    if (query.minPrice !== undefined) filter.price.$gte = query.minPrice;
    if (query.maxPrice !== undefined) filter.price.$lte = query.maxPrice;
  }
  // attr=color:red,size:M  ->  every pair must match one embedded attribute
  if (query.attr?.length) {
    filter.attributes = {
      $all: query.attr.map(({ name, value }) => ({
        $elemMatch: { name: new RegExp(`^${escape(name)}$`, 'i'), value },
      })),
    };
  }
  // meta=origin:IN  ->  dynamic metadata field equality
  for (const { name, value } of query.meta || []) filter[`metadata.${name}`] = value;
  if (query.inStock !== undefined) {
    const ids = await Inventory.distinct('product', { $expr: { $gt: [{ $subtract: ['$quantity', '$reserved'] }, 0] } });
    filter._id = query.inStock ? { $in: ids } : { $nin: ids };
  }
  return filter;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function list(query) {
  return listCache().wrap(['list', query], 60, async () => {
    const filter = await buildFilter(query);
    const { page, limit, skip, sort } = toPage(query, SORTABLE, 'createdAt');
    // Relevance ordering for text search unless the client chose a sort field.
    const finalSort = query.search && !query.sortBy ? { score: { $meta: 'textScore' }, _id: -1 } : sort;
    const projection = query.search ? { score: { $meta: 'textScore' } } : {};
    const [rows, total] = await Promise.all([
      Product.find(filter, projection)
        .select(LIST_FIELDS)
        .sort(finalSort)
        .skip(skip)
        .limit(limit)
        .populate('category', 'name slug')
        .lean(),
      Product.countDocuments(filter),
    ]);
    return { rows: rows.map(present), total, page, limit };
  });
}

/** lean() documents -> API shape (id instead of _id, decimals as strings via the JSON replacer). */
function present(p) {
  const { _id, ...rest } = p;
  delete rest.__v;
  return {
    id: String(_id),
    ...rest,
    category: rest.category
      ? { id: String(rest.category._id), name: rest.category.name, slug: rest.category.slug }
      : null,
  };
}

/**
 * Faceted navigation in one round-trip ($facet): counts per category, status, brand and tag,
 * plus price buckets, for the same filters as the list endpoint.
 */
async function facets(query) {
  return listCache().wrap(['facets', query], 60, async () => {
    const match = await buildFilter(query);
    const [result] = await Product.aggregate([
      { $match: match },
      {
        $facet: {
          total: [{ $count: 'count' }],
          status: [{ $group: { _id: '$status', count: { $sum: 1 } } }, { $sort: { count: -1 } }],
          brands: [
            { $match: { brand: { $nin: [null, ''] } } },
            { $group: { _id: '$brand', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 20 },
          ],
          tags: [
            { $unwind: '$tags' },
            { $group: { _id: '$tags', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 30 },
          ],
          categories: [
            { $match: { category: { $ne: null } } },
            { $group: { _id: '$category', count: { $sum: 1 } } },
            { $lookup: { from: 'categories', localField: '_id', foreignField: '_id', as: 'category' } },
            { $unwind: '$category' },
            { $project: { _id: 0, id: '$_id', name: '$category.name', slug: '$category.slug', count: 1 } },
            { $sort: { count: -1 } },
          ],
          priceRanges: [
            {
              $bucket: {
                groupBy: '$price',
                boundaries: [0, 10, 50, 100, 500, 1000],
                default: '1000+',
                output: { count: { $sum: 1 }, min: { $min: '$price' }, max: { $max: '$price' } },
              },
            },
          ],
          priceStats: [
            { $group: { _id: null, min: { $min: '$price' }, max: { $max: '$price' }, avg: { $avg: '$price' } } },
          ],
        },
      },
    ]);
    const label = (b) => (b === '1000+' ? '1000+' : `${b}`);
    return {
      total: result.total[0]?.count ?? 0,
      status: result.status.map((s) => ({ value: s._id, count: s.count })),
      brands: result.brands.map((s) => ({ value: s._id, count: s.count })),
      tags: result.tags.map((s) => ({ value: s._id, count: s.count })),
      categories: result.categories.map((c) => ({ ...c, id: String(c.id) })),
      priceRanges: result.priceRanges.map((b) => ({ from: label(b._id), count: b.count, min: b.min, max: b.max })),
      priceStats: result.priceStats[0]
        ? { min: result.priceStats[0].min, max: result.priceStats[0].max, avg: result.priceStats[0].avg }
        : null,
    };
  });
}

/** Product with category, images and live stock per warehouse ($lookup aggregation). */
async function get(id) {
  const product = await Product.findById(id)
    .populate('category', 'name slug')
    .populate('images.file', 'originalName mimeType size');
  if (!product) throw new NotFoundError('Product');
  const stock = await Inventory.aggregate([
    { $match: { product: product._id } },
    { $lookup: { from: 'warehouses', localField: 'warehouse', foreignField: '_id', as: 'warehouse' } },
    { $unwind: '$warehouse' },
    {
      $project: {
        _id: 0,
        warehouseId: '$warehouse._id',
        warehouseCode: '$warehouse.code',
        warehouseName: '$warehouse.name',
        quantity: 1,
        reserved: 1,
        available: { $subtract: ['$quantity', '$reserved'] },
      },
    },
    { $sort: { warehouseCode: 1 } },
  ]);
  const totals = stock.reduce(
    (acc, s) => ({
      quantity: acc.quantity + s.quantity,
      reserved: acc.reserved + s.reserved,
      available: acc.available + s.available,
    }),
    { quantity: 0, reserved: 0, available: 0 },
  );
  return {
    ...product.toJSON(),
    stock: { ...totals, warehouses: stock.map((s) => ({ ...s, warehouseId: String(s.warehouseId) })) },
  };
}

async function categoryPathFor(categoryId) {
  if (!categoryId) return { category: null, categoryPath: [] };
  const category = await Category.findById(categoryId).select('ancestors').lean();
  if (!category) {
    throw new BadRequestError('Category not found', {
      errors: [{ field: 'categoryId', message: 'Category not found' }],
    });
  }
  return { category: category._id, categoryPath: [...category.ancestors, category._id] };
}

async function create(actor, { categoryId, ...data }) {
  if (await Product.exists({ sku: data.sku.toUpperCase() })) {
    throw new ConflictError('A product with this SKU already exists', {
      errors: [{ field: 'sku', message: 'Already exists' }],
    });
  }
  const product = await Product.create({
    ...data,
    slug: data.slug || slugify(data.name),
    ...(await categoryPathFor(categoryId)),
    createdBy: actor.id,
    updatedBy: actor.id,
  });
  await invalidate();
  await audit.record({
    action: audit.ACTIONS.CREATE,
    entity: 'product',
    entityId: product._id,
    metadata: { sku: product.sku },
  });
  await events.publish(
    events.EVENTS.PRODUCT_CREATED,
    { id: String(product._id), sku: product.sku, name: product.name },
    {
      organizationId: product.organizationId,
    },
  );
  return get(product._id);
}

async function update(actor, id, { categoryId, ...data }) {
  const product = await Product.findById(id);
  if (!product) throw new NotFoundError('Product');
  if (
    data.sku &&
    data.sku.toUpperCase() !== product.sku &&
    (await Product.exists({ sku: data.sku.toUpperCase(), _id: { $ne: id } }))
  ) {
    throw new ConflictError('A product with this SKU already exists', {
      errors: [{ field: 'sku', message: 'Already exists' }],
    });
  }
  const before = product.toJSON();
  Object.assign(product, data, { updatedBy: actor.id });
  if (categoryId !== undefined) Object.assign(product, await categoryPathFor(categoryId));
  await product.save();
  await invalidate();
  const changes = audit.diff(before, product.toJSON());
  delete changes.updatedAt;
  delete changes.updatedBy;
  await audit.record({ action: audit.ACTIONS.UPDATE, entity: 'product', entityId: id, changes });
  await events.publish(
    events.EVENTS.PRODUCT_UPDATED,
    { id, sku: product.sku, changes: Object.keys(changes) },
    {
      organizationId: product.organizationId,
    },
  );
  return get(id);
}

async function remove(actor, id) {
  const product = await Product.findById(id);
  if (!product) throw new NotFoundError('Product');
  await product.softDelete(actor.id);
  await invalidate();
  await audit.record({ action: audit.ACTIONS.DELETE, entity: 'product', entityId: id, metadata: { sku: product.sku } });
  await events.publish(
    events.EVENTS.PRODUCT_DELETED,
    { id, sku: product.sku },
    { organizationId: product.organizationId },
  );
}

async function restore(actor, id) {
  const product = await Product.findOne({ _id: id, deletedAt: { $ne: null } });
  if (!product) throw new NotFoundError('Deleted product');
  if (await Product.exists({ sku: product.sku })) {
    throw new ConflictError('Another live product already uses this SKU', {
      errors: [{ field: 'sku', message: 'Already exists' }],
    });
  }
  await product.restore();
  await invalidate();
  await audit.record({ action: audit.ACTIONS.RESTORE, entity: 'product', entityId: id });
  return get(id);
}

// ---------------------------------------------------------------------------------------------
// Bulk operations (requirements Module 6G): validated up front, partial failures reported per item
// ---------------------------------------------------------------------------------------------

/**
 * Inserts many products. Every item is validated (schema, category, duplicate SKU in the payload
 * or in the database) before writing; valid items are inserted with an unordered insertMany so
 * one bad item never blocks the rest. Returns per-item failures.
 */
async function bulkCreate(actor, items) {
  const failed = [];
  const fail = (index, sku, errors) => failed.push({ index, sku, errors });

  const categoryIds = [...new Set(items.map((i) => i.categoryId).filter(Boolean))];
  const categories = new Map(
    (
      await Category.find({ _id: { $in: categoryIds } })
        .select('ancestors')
        .lean()
    ).map((c) => [String(c._id), c]),
  );
  const skus = items.map((i) => i.sku.toUpperCase());
  const existing = new Set(await Product.distinct('sku', { sku: { $in: skus } }));
  const seen = new Set();

  const candidates = [];
  for (const [index, { categoryId, ...item }] of items.entries()) {
    const sku = item.sku.toUpperCase();
    if (existing.has(sku)) {
      fail(index, sku, [{ field: 'sku', message: 'SKU already exists' }]);
      continue;
    }
    if (seen.has(sku)) {
      fail(index, sku, [{ field: 'sku', message: 'Duplicate SKU in request' }]);
      continue;
    }
    seen.add(sku);
    const category = categoryId ? categories.get(categoryId) : null;
    if (categoryId && !category) {
      fail(index, sku, [{ field: 'categoryId', message: 'Category not found' }]);
      continue;
    }
    const doc = new Product({
      ...item,
      organizationId: getTenantId(),
      slug: item.slug || slugify(item.name),
      category: category?._id ?? null,
      categoryPath: category ? [...category.ancestors, category._id] : [],
      createdBy: actor.id,
      updatedBy: actor.id,
    });
    const validation = await doc.validate().then(
      () => null,
      (err) => err,
    );
    if (validation && !validation.errors) throw validation; // not a validation failure
    if (validation) {
      fail(
        index,
        sku,
        Object.values(validation.errors).map((e) => ({ field: e.path, message: e.message })),
      );
      continue;
    }
    candidates.push({ index, doc });
  }

  let insertedIds = [];
  if (candidates.length) {
    try {
      const inserted = await Product.insertMany(
        candidates.map((c) => c.doc),
        { ordered: false },
      );
      insertedIds = inserted.map((d) => String(d._id));
    } catch (err) {
      if (!err.writeErrors) throw err;
      // Race with a concurrent writer: report the rows the server rejected, keep the rest.
      for (const we of err.writeErrors) {
        const c = candidates[we.index];
        fail(c.index, c.doc.sku, [{ field: 'sku', message: we.code === 11000 ? 'SKU already exists' : we.errmsg }]);
      }
      insertedIds = (err.insertedDocs || []).map((d) => String(d._id));
    }
  }
  if (insertedIds.length) await invalidate();
  await audit.record({
    action: audit.ACTIONS.BULK,
    entity: 'product',
    metadata: { operation: 'create', requested: items.length, inserted: insertedIds.length, failed: failed.length },
  });
  return {
    requested: items.length,
    inserted: insertedIds.length,
    insertedIds,
    failed: failed.sort((a, b) => a.index - b.index),
  };
}

/** Updates many products with one bulkWrite; reports ids that matched nothing. */
async function bulkUpdate(actor, updates) {
  const ids = updates.map((u) => u.id);
  if (new Set(ids).size !== ids.length)
    throw new ValidationError([{ field: 'updates', message: 'Duplicate ids in request' }]);
  const found = new Set(
    (
      await Product.find({ _id: { $in: ids } })
        .select('_id')
        .lean()
    ).map((p) => String(p._id)),
  );
  const ops = updates
    .filter((u) => found.has(u.id))
    .map(({ id, set }) => ({
      updateOne: { filter: { _id: new ObjectId(id) }, update: { $set: { ...set, updatedBy: actor.id } } },
    }));
  const res = ops.length ? await Product.bulkWrite(ops, { ordered: false }) : { modifiedCount: 0, matchedCount: 0 };
  const missing = ids.filter((id) => !found.has(id));
  if (ops.length) await invalidate();
  await audit.record({
    action: audit.ACTIONS.BULK,
    entity: 'product',
    metadata: {
      operation: 'update',
      requested: updates.length,
      matched: res.matchedCount,
      modified: res.modifiedCount,
    },
  });
  return {
    requested: updates.length,
    matched: res.matchedCount,
    modified: res.modifiedCount,
    failed: missing.map((id) => ({ id, errors: [{ field: 'id', message: 'Product not found' }] })),
  };
}

/** Soft-deletes many products in one updateMany. */
async function bulkDelete(actor, ids) {
  const found = (
    await Product.find({ _id: { $in: ids } })
      .select('_id')
      .lean()
  ).map((p) => String(p._id));
  const res = await Product.updateMany(
    { _id: { $in: found } },
    { $set: { deletedAt: new Date(), deletedBy: actor.id } },
  );
  if (found.length) await invalidate();
  await audit.record({ action: audit.ACTIONS.BULK, entity: 'product', metadata: { operation: 'delete', ids: found } });
  const foundSet = new Set(found);
  return {
    requested: ids.length,
    deleted: res.modifiedCount,
    failed: ids
      .filter((id) => !foundSet.has(id))
      .map((id) => ({ id, errors: [{ field: 'id', message: 'Product not found' }] })),
  };
}

// ---------------------------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------------------------

async function addImages(actor, id, uploaded, { alt } = {}) {
  const product = await Product.findById(id);
  if (!product) throw new NotFoundError('Product');
  if (!uploaded?.length) throw new BadRequestError('No images uploaded (multipart field "images")');
  if (product.images.length + uploaded.length > 20) throw new BadRequestError('A product can have at most 20 images');
  const stored = [];
  for (const file of uploaded) {
    stored.push(
      await files.upload(
        actor,
        file,
        { entity: { kind: 'product', id: String(product._id) }, visibility: 'organization' },
        { imagesOnly: true },
      ),
    );
  }
  const hasPrimary = product.images.some((i) => i.isPrimary);
  stored.forEach((f, i) =>
    product.images.push({ file: f._id, alt, isPrimary: !hasPrimary && i === 0, sortOrder: product.images.length + i }),
  );
  await product.save();
  await invalidate();
  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'product',
    entityId: id,
    metadata: { imagesAdded: stored.length },
  });
  return get(id);
}

async function removeImage(actor, id, imageId) {
  const product = await Product.findById(id);
  if (!product) throw new NotFoundError('Product');
  const image = product.images.id(imageId);
  if (!image) throw new NotFoundError('Image');
  const fileId = image.file;
  const wasPrimary = image.isPrimary;
  image.deleteOne();
  if (wasPrimary && product.images.length) product.images[0].isPrimary = true;
  await product.save();
  await files.remove(actor, String(fileId), { force: true });
  await invalidate();
  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'product',
    entityId: id,
    metadata: { imageRemoved: imageId },
  });
  return get(id);
}

module.exports = {
  list,
  facets,
  get,
  create,
  update,
  remove,
  restore,
  bulkCreate,
  bulkUpdate,
  bulkDelete,
  addImages,
  removeImage,
  buildFilter,
  invalidate,
};
