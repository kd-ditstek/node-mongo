'use strict';

const { Warehouse, Inventory } = require('../../database/models');
const audit = require('../audit-logs/audit.service');
const { paginate, escapeRegex } = require('../../utils/pagination');
const { ConflictError, NotFoundError } = require('../../utils/errors');

const EARTH_RADIUS_KM = 6378.1;
const SORTABLE = ['createdAt', 'name', 'code', 'priority'];

const toPoint = ({ lng, lat }) => ({ type: 'Point', coordinates: [lng, lat] });

/**
 * List with optional radius filter. `$geoWithin` + `$centerSphere` (unlike `$near`) can be combined
 * with countDocuments, so the result stays paginated.
 */
async function list(query) {
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.search) {
    const re = new RegExp(escapeRegex(query.search), 'i');
    filter.$or = [{ name: re }, { code: re }, { 'address.city': re }];
  }
  if (query.lng !== undefined && query.lat !== undefined && query.radiusKm) {
    filter.location = { $geoWithin: { $centerSphere: [[query.lng, query.lat], query.radiusKm / EARTH_RADIUS_KM] } };
  }
  return paginate(Warehouse, filter, query, {
    sortable: SORTABLE,
    defaultSort: 'priority',
    populate: { path: 'manager', select: 'firstName lastName email' },
  });
}

/**
 * Nearest warehouses first, with the distance in km ($geoNear must be the first pipeline stage;
 * the tenant and soft-delete plugins inject their filters into its `query`).
 */
async function nearby({ lng, lat, radiusKm, limit = 10, status, withStockFor }) {
  const pipeline = [
    {
      $geoNear: {
        near: toPoint({ lng, lat }),
        distanceField: 'distanceMeters',
        spherical: true,
        ...(radiusKm ? { maxDistance: radiusKm * 1000 } : {}),
        query: status ? { status } : {},
      },
    },
    { $limit: limit },
  ];
  if (withStockFor) {
    // Join live stock for one product: "where is the closest warehouse that can ship this?"
    pipeline.push(
      {
        $lookup: {
          from: 'inventories',
          let: { wid: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [{ $eq: ['$warehouse', '$$wid'] }, { $eq: ['$product', { $toObjectId: withStockFor }] }],
                },
              },
            },
            { $project: { _id: 0, quantity: 1, reserved: 1, available: { $subtract: ['$quantity', '$reserved'] } } },
          ],
          as: 'stock',
        },
      },
      { $addFields: { stock: { $ifNull: [{ $first: '$stock' }, { quantity: 0, reserved: 0, available: 0 }] } } },
    );
  }
  pipeline.push({
    $project: {
      _id: 0,
      id: { $toString: '$_id' },
      code: 1,
      name: 1,
      status: 1,
      address: 1,
      location: 1,
      priority: 1,
      stock: 1,
      distanceKm: { $round: [{ $divide: ['$distanceMeters', 1000] }, 2] },
    },
  });
  return Warehouse.aggregate(pipeline);
}

async function get(id) {
  const warehouse = await Warehouse.findById(id).populate('manager', 'firstName lastName email');
  if (!warehouse) throw new NotFoundError('Warehouse');
  return warehouse;
}

async function create(actor, { location, ...data }) {
  if (await Warehouse.exists({ code: data.code.toUpperCase() })) {
    throw new ConflictError('A warehouse with this code already exists', {
      errors: [{ field: 'code', message: 'Already exists' }],
    });
  }
  const warehouse = await Warehouse.create({ ...data, ...(location ? { location: toPoint(location) } : {}) });
  await audit.record({
    action: audit.ACTIONS.CREATE,
    entity: 'warehouse',
    entityId: warehouse._id,
    metadata: { code: warehouse.code },
  });
  return warehouse;
}

async function update(actor, id, { location, ...data }) {
  const warehouse = await Warehouse.findById(id);
  if (!warehouse) throw new NotFoundError('Warehouse');
  if (
    data.code &&
    data.code.toUpperCase() !== warehouse.code &&
    (await Warehouse.exists({ code: data.code.toUpperCase(), _id: { $ne: id } }))
  ) {
    throw new ConflictError('A warehouse with this code already exists', {
      errors: [{ field: 'code', message: 'Already exists' }],
    });
  }
  const before = warehouse.toJSON();
  Object.assign(warehouse, data);
  if (location !== undefined) warehouse.location = location ? toPoint(location) : undefined;
  await warehouse.save();
  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'warehouse',
    entityId: id,
    changes: audit.diff(before, { ...data, ...(location !== undefined ? { location } : {}) }),
  });
  return get(id);
}

/** Soft delete, refused while the warehouse still holds or has reserved stock. */
async function remove(actor, id) {
  const warehouse = await Warehouse.findById(id);
  if (!warehouse) throw new NotFoundError('Warehouse');
  const stocked = await Inventory.exists({ warehouse: id, $or: [{ quantity: { $gt: 0 } }, { reserved: { $gt: 0 } }] });
  if (stocked)
    throw new ConflictError('Warehouse still holds stock; transfer or adjust it first', {
      code: 'WAREHOUSE_NOT_EMPTY',
    });
  await warehouse.softDelete(actor.id);
  await audit.record({
    action: audit.ACTIONS.DELETE,
    entity: 'warehouse',
    entityId: id,
    metadata: { code: warehouse.code },
  });
}

module.exports = { list, nearby, get, create, update, remove };
