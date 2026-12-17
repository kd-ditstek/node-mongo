'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const { z, idParams, listQuery, booleanString } = require('../../validators/common');
const queues = require('../../queues');
const users = require('../users/user.service');
const { NotFoundError } = require('../../utils/errors');

/**
 * Platform administration (super admin only): background job monitoring and global user
 * management across organizations.
 */
const r = createRouter({ basePath: '/admin', tag: 'Admin' });
const queueParams = z.object({ name: z.enum(Object.values(queues.QUEUES)) });

r.get('/queues', { summary: 'Background job counts per queue', superAdmin: true }, async (req, res) => {
  success(res, { message: 'Queue stats fetched successfully', data: await queues.stats() });
});

r.get(
  '/queues/:name/jobs',
  {
    summary: 'Recent jobs of a queue by state',
    superAdmin: true,
    params: queueParams,
    query: z.object({
      state: z.enum(['failed', 'completed', 'waiting', 'active', 'delayed']).default('failed'),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    }),
  },
  async (req, res) => {
    const { state, limit } = req.validated.query;
    const jobs = await queues.getQueue(req.validated.params.name).getJobs([state], 0, limit - 1);
    success(res, {
      message: 'Jobs fetched successfully',
      // Job payloads are not returned: they may carry one-time secrets (e.g. reset links).
      data: jobs.filter(Boolean).map((j) => ({
        id: j.id,
        name: j.name,
        attemptsMade: j.attemptsMade,
        failedReason: j.failedReason || null,
        timestamp: new Date(j.timestamp).toISOString(),
        finishedOn: j.finishedOn ? new Date(j.finishedOn).toISOString() : null,
      })),
    });
  },
);

r.post(
  '/queues/:name/jobs/:jobId/retry',
  { summary: 'Retry a failed job', superAdmin: true, params: queueParams.extend({ jobId: z.string().max(100) }) },
  async (req, res) => {
    const job = await queues.getQueue(req.validated.params.name).getJob(req.validated.params.jobId);
    if (!job) throw new NotFoundError('Job');
    await job.retry('failed');
    success(res, { message: 'Job re-queued' });
  },
);

r.get(
  '/users',
  {
    summary: 'All users across organizations',
    superAdmin: true,
    query: listQuery(['createdAt', 'email', 'lastName', 'lastLoginAt'], {
      status: z.enum(['pending', 'active', 'inactive']).optional(),
      isSuperAdmin: booleanString.optional(),
    }),
  },
  async (req, res) => {
    paginated(res, await users.platformList(req.validated.query), 'Users fetched successfully');
  },
);

r.patch(
  '/users/:id/status',
  {
    summary: 'Activate / deactivate a user platform-wide (revokes sessions when deactivated)',
    superAdmin: true,
    params: idParams,
    body: z.object({ status: z.enum(['active', 'inactive']) }),
  },
  async (req, res) => {
    const data = await users.platformSetStatus(req.user, req.validated.params.id, req.validated.body.status);
    success(res, { message: 'User status updated successfully', data });
  },
);

r.patch(
  '/users/:id/super-admin',
  {
    summary: 'Grant or revoke super admin',
    superAdmin: true,
    params: idParams,
    body: z.object({ isSuperAdmin: z.boolean() }),
  },
  async (req, res) => {
    const data = await users.setSuperAdmin(req.user, req.validated.params.id, req.validated.body.isSuperAdmin);
    success(res, { message: 'Super admin flag updated successfully', data });
  },
);

r.delete(
  '/users/:id',
  { summary: 'Soft-delete a user platform-wide', superAdmin: true, params: idParams },
  async (req, res) => {
    await users.platformDelete(req.user, req.validated.params.id);
    success(res, { message: 'User deleted successfully' });
  },
);

module.exports = r;
