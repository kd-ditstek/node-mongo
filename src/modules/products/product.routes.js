'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const {
  z,
  idParams,
  listQuery,
  objectId,
  amount,
  booleanString,
  csv,
  metadata,
  nonEmpty,
} = require('../../validators/common');
const { upload, IMAGE_TYPES } = require('../../middlewares/upload');
const { can } = require('../../middlewares/authorize');
const service = require('./product.service');

const r = createRouter({ basePath: '/products', tag: 'Products' });

/** Purchase cost is internal business data: only catalogue managers see it. */
function forViewer(user, product) {
  if (!product || can(user, 'products:manage')) return product;
  const { cost, ...rest } = typeof product.toJSON === 'function' ? product.toJSON() : product; // eslint-disable-line no-unused-vars
  return rest;
}

const attribute = z.object({ name: z.string().trim().min(1).max(60), value: z.string().trim().min(1).max(200) });

const fields = {
  sku: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'SKU may contain letters, digits, . _ -'),
  name: z.string().trim().min(1).max(200),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{1,220}$/)
    .optional(),
  description: z.string().trim().max(5000).optional(),
  categoryId: objectId.nullable().optional(),
  brand: z.string().trim().max(100).optional(),
  price: amount,
  compareAtPrice: amount.nullable().optional(),
  cost: amount.nullable().optional(),
  currency: z
    .string()
    .length(3)
    .transform((v) => v.toUpperCase())
    .optional(),
  status: z.enum(['draft', 'active', 'archived']).optional(),
  tags: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(30).optional(),
  attributes: z.array(attribute).max(50).optional(),
  metadata: metadata.optional(),
  weightKg: z.number().min(0).max(100_000).optional(),
  dimensionsCm: z
    .object({ length: z.number().min(0), width: z.number().min(0), height: z.number().min(0) })
    .partial()
    .optional(),
};
const productBody = z.object(fields);

/** "color:red,size:M" -> [{ name: 'color', value: 'red' }, ...] */
const pairs = (keyPattern = /^[A-Za-z0-9 _-]{1,60}$/) =>
  csv(
    z
      .string()
      .regex(/^[^:]+:.+$/, 'Use name:value')
      .transform((v) => {
        const i = v.indexOf(':');
        return { name: v.slice(0, i).trim(), value: v.slice(i + 1).trim() };
      })
      .refine((p) => keyPattern.test(p.name), 'Invalid name'),
    10,
  );

const filters = {
  status: z.enum(['draft', 'active', 'archived']).optional(),
  categoryId: objectId.optional().describe('Includes products of every sub-category'),
  brand: z.string().trim().max(100).optional(),
  tags: csv(z.string().trim().toLowerCase().max(40), 20).optional().describe('Comma separated'),
  tagsMode: z.enum(['any', 'all']).default('any'),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  attr: pairs().optional().describe('Attribute filters, e.g. color:red,size:M'),
  meta: pairs(/^[A-Za-z0-9_-]{1,60}$/)
    .optional()
    .describe('Metadata filters, e.g. origin:IN'),
  inStock: booleanString.optional(),
};

r.get(
  '/',
  {
    summary: 'List / search / filter products',
    description:
      '`search` uses the full-text index (name, SKU, tags, brand, description) and sorts by relevance unless `sortBy` is given.',
    permission: 'products:read',
    query: listQuery(['createdAt', 'updatedAt', 'name', 'price', 'sku'], filters),
  },
  async (req, res) => {
    const result = await service.list(req.validated.query);
    paginated(
      res,
      { ...result, rows: result.rows.map((p) => forViewer(req.user, p)) },
      'Products fetched successfully',
    );
  },
);

r.get(
  '/facets',
  {
    summary: 'Facet counts (categories, status, brands, tags, price ranges) for the given filters',
    permission: 'products:read',
    query: z.object({ search: z.string().trim().min(1).max(100).optional(), ...filters }),
  },
  async (req, res) => {
    success(res, { message: 'Facets fetched successfully', data: await service.facets(req.validated.query) });
  },
);

r.post(
  '/bulk',
  {
    summary: 'Bulk create products (partial success reported per item)',
    permission: 'products:manage',
    body: z.object({ products: z.array(productBody).min(1).max(500) }),
    status: 207,
  },
  async (req, res) => {
    const result = await service.bulkCreate(req.user, req.validated.body.products);
    const status = result.failed.length === 0 ? 201 : result.inserted === 0 ? 422 : 207;
    success(res, {
      statusCode: status,
      message: `${result.inserted} of ${result.requested} products created`,
      data: result,
    });
  },
);

r.patch(
  '/bulk',
  {
    summary: 'Bulk update products (price, status, tags...)',
    permission: 'products:manage',
    body: z.object({
      updates: z
        .array(
          z.object({
            id: objectId,
            set: nonEmpty(
              z.object({
                price: amount.optional(),
                compareAtPrice: amount.nullable().optional(),
                status: z.enum(['draft', 'active', 'archived']).optional(),
                tags: fields.tags,
                brand: fields.brand,
              }),
            ),
          }),
        )
        .min(1)
        .max(500),
    }),
  },
  async (req, res) => {
    const result = await service.bulkUpdate(req.user, req.validated.body.updates);
    success(res, { message: `${result.modified} of ${result.requested} products updated`, data: result });
  },
);

r.post(
  '/bulk-delete',
  {
    summary: 'Bulk soft-delete products',
    permission: 'products:manage',
    body: z.object({ ids: z.array(objectId).min(1).max(500) }),
  },
  async (req, res) => {
    const result = await service.bulkDelete(req.user, req.validated.body.ids);
    success(res, { message: `${result.deleted} of ${result.requested} products deleted`, data: result });
  },
);

r.post(
  '/',
  { summary: 'Create a product', permission: 'products:manage', body: productBody, status: 201 },
  async (req, res) => {
    success(res, {
      statusCode: 201,
      message: 'Product created successfully',
      data: await service.create(req.user, req.validated.body),
    });
  },
);

r.get(
  '/:id',
  { summary: 'Get a product with stock per warehouse', permission: 'products:read', params: idParams },
  async (req, res) => {
    success(res, {
      message: 'Product fetched successfully',
      data: forViewer(req.user, await service.get(req.validated.params.id)),
    });
  },
);

r.patch(
  '/:id',
  {
    summary: 'Update a product',
    permission: 'products:manage',
    params: idParams,
    body: nonEmpty(productBody.partial()),
  },
  async (req, res) => {
    success(res, {
      message: 'Product updated successfully',
      data: await service.update(req.user, req.validated.params.id, req.validated.body),
    });
  },
);

r.delete(
  '/:id',
  { summary: 'Delete (soft) a product', permission: 'products:manage', params: idParams },
  async (req, res) => {
    await service.remove(req.user, req.validated.params.id);
    success(res, { message: 'Product deleted successfully' });
  },
);

r.post(
  '/:id/restore',
  { summary: 'Restore a deleted product', permission: 'products:manage', params: idParams },
  async (req, res) => {
    success(res, {
      message: 'Product restored successfully',
      data: await service.restore(req.user, req.validated.params.id),
    });
  },
);

r.post(
  '/:id/images',
  {
    summary: 'Upload product images',
    permission: 'products:manage',
    params: idParams,
    middleware: upload({ field: 'images', multiple: true, allowedTypes: IMAGE_TYPES }),
    multipart: { field: 'images', multiple: true },
    body: z.object({ alt: z.string().trim().max(200).optional() }),
    status: 201,
  },
  async (req, res) => {
    success(res, {
      statusCode: 201,
      message: 'Images uploaded successfully',
      data: await service.addImages(req.user, req.validated.params.id, req.files, req.validated.body),
    });
  },
);

r.delete(
  '/:id/images/:imageId',
  { summary: 'Remove a product image', permission: 'products:manage', params: idParams.extend({ imageId: objectId }) },
  async (req, res) => {
    success(res, {
      message: 'Image removed successfully',
      data: await service.removeImage(req.user, req.validated.params.id, req.validated.params.imageId),
    });
  },
);

module.exports = r;
