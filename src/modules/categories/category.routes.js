'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const { z, idParams, listQuery, objectId, nonEmpty } = require('../../validators/common');
const service = require('./category.service');

const r = createRouter({ basePath: '/categories', tag: 'Categories' });

const fields = {
  name: z.string().trim().min(1).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{1,140}$/)
    .optional(),
  description: z.string().trim().max(1000).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  sortOrder: z.number().int().min(0).max(100_000).optional(),
};

r.get(
  '/',
  {
    summary: 'List categories',
    description: 'parentId=root returns top-level categories; ancestorId returns every descendant of a category.',
    permission: 'categories:read',
    query: listQuery(['name', 'sortOrder', 'createdAt', 'depth'], {
      status: z.enum(['active', 'inactive']).optional(),
      parentId: z.union([z.literal('root'), objectId]).optional(),
      ancestorId: objectId.optional(),
    }),
  },
  async (req, res) => {
    paginated(res, await service.list(req.validated.query), 'Categories fetched successfully');
  },
);

r.get(
  '/tree',
  {
    summary: 'Category tree (nested)',
    permission: 'categories:read',
    query: z.object({ status: z.enum(['active', 'inactive']).optional() }),
  },
  async (req, res) => {
    success(res, { message: 'Category tree fetched successfully', data: await service.tree(req.validated.query) });
  },
);

r.post(
  '/',
  {
    summary: 'Create a category',
    permission: 'categories:manage',
    body: z.object({ ...fields, parentId: objectId.nullable().optional() }),
    status: 201,
  },
  async (req, res) => {
    success(res, {
      statusCode: 201,
      message: 'Category created successfully',
      data: await service.create(req.user, req.validated.body),
    });
  },
);

r.get('/:id', { summary: 'Get a category', permission: 'categories:read', params: idParams }, async (req, res) => {
  success(res, { message: 'Category fetched successfully', data: await service.get(req.validated.params.id) });
});

r.patch(
  '/:id',
  {
    summary: 'Update or move a category',
    description: 'Changing parentId moves the category and its whole subtree.',
    permission: 'categories:manage',
    params: idParams,
    body: nonEmpty(z.object({ ...fields, name: fields.name.optional(), parentId: objectId.nullable().optional() })),
  },
  async (req, res) => {
    success(res, {
      message: 'Category updated successfully',
      data: await service.update(req.user, req.validated.params.id, req.validated.body),
    });
  },
);

r.delete(
  '/:id',
  { summary: 'Delete an empty category', permission: 'categories:manage', params: idParams },
  async (req, res) => {
    await service.remove(req.user, req.validated.params.id);
    success(res, { message: 'Category deleted successfully' });
  },
);

module.exports = r;
