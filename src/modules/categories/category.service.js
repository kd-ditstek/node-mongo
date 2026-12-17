'use strict';

const { Category, Product } = require('../../database/models');
const { withTransaction } = require('../../database/transaction');
const audit = require('../audit-logs/audit.service');
const events = require('../../events/event-bus');
const { paginate, escapeRegex } = require('../../utils/pagination');
const { BadRequestError, ConflictError, NotFoundError } = require('../../utils/errors');

const SORTABLE = ['name', 'sortOrder', 'createdAt', 'depth'];

const slugify = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 140) || 'category';

async function list(query) {
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.parentId !== undefined) filter.parent = query.parentId === 'root' ? null : query.parentId;
  if (query.ancestorId) filter.ancestors = query.ancestorId;
  if (query.search) filter.name = new RegExp(escapeRegex(query.search), 'i');
  return paginate(Category, filter, query, { sortable: SORTABLE, defaultSort: 'sortOrder', lean: true });
}

/** Whole tree as nested JSON, built in memory from one indexed query. */
async function tree({ status } = {}) {
  const rows = await Category.find(status ? { status } : {})
    .sort({ depth: 1, sortOrder: 1, name: 1 })
    .lean();
  const byId = new Map(
    rows.map((c) => [
      String(c._id),
      { id: String(c._id), name: c.name, slug: c.slug, status: c.status, sortOrder: c.sortOrder, children: [] },
    ]),
  );
  const roots = [];
  for (const c of rows) {
    const node = byId.get(String(c._id));
    const parent = c.parent && byId.get(String(c.parent));
    (parent ? parent.children : roots).push(node);
  }
  return roots;
}

async function get(id) {
  const category = await Category.findById(id).populate('parent', 'name slug').populate('ancestors', 'name slug');
  if (!category) throw new NotFoundError('Category');
  return category;
}

async function loadParent(parentId) {
  if (!parentId) return null;
  const parent = await Category.findById(parentId).lean();
  if (!parent)
    throw new BadRequestError('Parent category not found', { errors: [{ field: 'parentId', message: 'Not found' }] });
  return parent;
}

async function create(actor, { parentId, slug, ...data }) {
  const parent = await loadParent(parentId);
  const finalSlug = slug || slugify(data.name);
  if (await Category.exists({ slug: finalSlug })) {
    throw new ConflictError('A category with this slug already exists', {
      errors: [{ field: 'slug', message: 'Already exists' }],
    });
  }
  const ancestors = parent ? [...parent.ancestors, parent._id] : [];
  const category = await Category.create({
    ...data,
    slug: finalSlug,
    parent: parent?._id ?? null,
    ancestors,
    depth: ancestors.length,
    createdBy: actor.id,
  });
  await audit.record({
    action: audit.ACTIONS.CREATE,
    entity: 'category',
    entityId: category._id,
    metadata: { name: category.name },
  });
  await events.publish(
    events.EVENTS.CATEGORY_CREATED,
    { id: String(category._id), name: category.name },
    {
      organizationId: category.organizationId,
    },
  );
  return category;
}

/**
 * Updates a category. Moving it under a new parent rewrites the ancestors of the whole subtree
 * and the denormalised category path of affected products in one transaction; moving a category
 * under itself or one of its descendants is rejected (cycle).
 */
async function update(actor, id, { parentId, ...data }) {
  const category = await Category.findById(id);
  if (!category) throw new NotFoundError('Category');
  const before = category.toObject();

  if (data.slug && data.slug !== category.slug && (await Category.exists({ slug: data.slug, _id: { $ne: id } }))) {
    throw new ConflictError('A category with this slug already exists', {
      errors: [{ field: 'slug', message: 'Already exists' }],
    });
  }

  const moving = parentId !== undefined && String(parentId ?? '') !== String(category.parent ?? '');
  if (!moving) {
    Object.assign(category, data);
    await category.save();
  } else {
    const parent = await loadParent(parentId);
    if (parent && (String(parent._id) === id || parent.ancestors.some((a) => String(a) === id))) {
      throw new BadRequestError('A category cannot be moved under itself or its descendants', {
        code: 'CATEGORY_CYCLE',
      });
    }
    const newAncestors = parent ? [...parent.ancestors, parent._id] : [];
    await withTransaction(async () => {
      Object.assign(category, data, {
        parent: parent?._id ?? null,
        ancestors: newAncestors,
        depth: newAncestors.length,
      });
      await category.save();
      // Rewrite descendants: replace the old ancestor prefix with the new one.
      const descendants = await Category.find({ ancestors: category._id });
      for (const d of descendants) {
        const idx = d.ancestors.findIndex((a) => String(a) === id);
        d.ancestors = [...newAncestors, ...d.ancestors.slice(idx)];
        d.depth = d.ancestors.length;
        await d.save();
      }
      const affected = [category, ...descendants];
      await Product.bulkWrite(
        affected.map((c) => ({
          updateMany: { filter: { category: c._id }, update: { $set: { categoryPath: [...c.ancestors, c._id] } } },
        })),
      );
    });
  }

  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'category',
    entityId: id,
    changes: audit.diff(before, { ...data, ...(moving ? { parent: parentId } : {}) }),
  });
  return get(id);
}

/** Soft delete; refused while the category still has sub-categories or products. */
async function remove(actor, id) {
  const category = await Category.findById(id);
  if (!category) throw new NotFoundError('Category');
  const [children, products] = await Promise.all([
    Category.countDocuments({ parent: id }),
    Product.countDocuments({ category: id }),
  ]);
  if (children || products) {
    throw new ConflictError('Category is not empty', {
      code: 'CATEGORY_NOT_EMPTY',
      errors: [
        ...(children ? [{ field: 'children', message: `${children} sub-categories` }] : []),
        ...(products ? [{ field: 'products', message: `${products} products` }] : []),
      ],
    });
  }
  await category.softDelete(actor.id);
  await audit.record({
    action: audit.ACTIONS.DELETE,
    entity: 'category',
    entityId: id,
    metadata: { name: category.name },
  });
}

module.exports = { list, tree, get, create, update, remove, slugify };
