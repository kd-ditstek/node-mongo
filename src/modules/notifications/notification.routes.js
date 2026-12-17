'use strict';

const { createRouter } = require('../../utils/router');
const { success, paginated } = require('../../utils/response');
const { z, idParams, listQuery, booleanString, objectId, dateRange } = require('../../validators/common');
const { TEMPLATES, CATEGORIES } = require('./notification.templates');
const service = require('./notification.service');

const r = createRouter({ basePath: '/notifications', tag: 'Notifications' });

const channels = z
  .array(z.enum(['in_app', 'email']))
  .min(1)
  .max(2);

r.get(
  '/',
  {
    summary: 'My in-app notifications',
    query: listQuery(['createdAt'], { unread: booleanString.optional(), category: z.enum(CATEGORIES).optional() }),
  },
  async (req, res) => {
    paginated(res, await service.listForUser(req.user.id, req.validated.query), 'Notifications fetched successfully');
  },
);

r.get('/unread-count', { summary: 'Number of unread notifications' }, async (req, res) => {
  success(res, {
    message: 'Unread count fetched successfully',
    data: { count: await service.unreadCount(req.user.id) },
  });
});

r.post(
  '/mark-read',
  {
    summary: 'Bulk mark notifications as read / unread',
    description: 'Omit ids to apply to all of your notifications.',
    body: z.object({ ids: z.array(objectId).min(1).max(500).optional(), read: z.boolean().default(true) }),
  },
  async (req, res) => {
    const updated = await service.markManyRead(req.user.id, req.validated.body);
    success(res, { message: 'Notifications updated', data: { updated } });
  },
);

r.post(
  '/bulk-delete',
  { summary: 'Bulk delete my notifications', body: z.object({ ids: z.array(objectId).min(1).max(500) }) },
  async (req, res) => {
    success(res, {
      message: 'Notifications deleted',
      data: { deleted: await service.deleteMany(req.user.id, req.validated.body.ids) },
    });
  },
);

r.get('/preferences', { summary: 'My notification preferences per category' }, async (req, res) => {
  success(res, { message: 'Preferences fetched successfully', data: await service.getPreferences(req.user.id) });
});

r.put(
  '/preferences',
  {
    summary: 'Update my notification preferences',
    description: 'Security notifications (password reset, email verification) cannot be disabled.',
    body: z.object({
      preferences: z
        .array(z.object({ category: z.enum(CATEGORIES), email: z.boolean().optional(), inApp: z.boolean().optional() }))
        .min(1),
    }),
  },
  async (req, res) => {
    success(res, {
      message: 'Preferences updated',
      data: await service.updatePreferences(req.user.id, req.validated.body.preferences),
    });
  },
);

r.patch('/:id/read', { summary: 'Mark a notification as read', params: idParams }, async (req, res) => {
  success(res, {
    message: 'Notification marked as read',
    data: await service.markRead(req.user.id, req.validated.params.id, true),
  });
});

r.patch('/:id/unread', { summary: 'Mark a notification as unread', params: idParams }, async (req, res) => {
  success(res, {
    message: 'Notification marked as unread',
    data: await service.markRead(req.user.id, req.validated.params.id, false),
  });
});

r.post(
  '/send',
  {
    summary: 'Send a notification to users and/or every member of some roles',
    permission: 'notifications:send',
    body: z
      .object({
        userIds: z.array(objectId).max(500).default([]),
        roleIds: z.array(objectId).max(20).default([]),
        title: z.string().trim().min(1).max(255),
        body: z.string().trim().min(1).max(5000),
        channels: channels.default(['in_app']),
      })
      .refine((v) => v.userIds.length || v.roleIds.length, 'Provide userIds and/or roleIds'),
    status: 201,
  },
  async (req, res) => {
    success(res, {
      statusCode: 201,
      message: 'Notification sent',
      data: await service.send(req.user, req.tenantId, req.validated.body),
    });
  },
);

r.get(
  '/history',
  {
    summary: 'Notification delivery history (all channels) of the organization',
    permission: 'notifications:manage',
    query: listQuery(['createdAt'], {
      userId: objectId.optional(),
      channel: z.enum(['in_app', 'email']).optional(),
      status: z.enum(['pending', 'sent', 'failed', 'skipped']).optional(),
      template: z.enum(Object.keys(TEMPLATES)).optional(),
      category: z.enum(CATEGORIES).optional(),
      ...dateRange,
    }),
  },
  async (req, res) => {
    paginated(
      res,
      await service.history(req.tenantId, req.validated.query),
      'Notification history fetched successfully',
    );
  },
);

r.get(
  '/templates',
  { summary: 'Notification templates (built-in + organization overrides)', permission: 'notifications:manage' },
  async (req, res) => {
    success(res, { message: 'Templates fetched successfully', data: await service.listTemplates() });
  },
);

const templateParams = z.object({ key: z.enum(Object.keys(TEMPLATES)) });

r.put(
  '/templates/:key',
  {
    summary: 'Override a template for this organization',
    description: 'Use {{variable}} placeholders; see the template list for the variables each template receives.',
    permission: 'notifications:manage',
    params: templateParams,
    body: z.object({
      title: z.string().trim().min(1).max(255),
      text: z.string().trim().min(1).max(10_000),
      html: z.string().trim().max(50_000).optional(),
      isActive: z.boolean().default(true),
    }),
  },
  async (req, res) => {
    success(res, {
      message: 'Template saved',
      data: await service.upsertTemplate(req.user, req.validated.params.key, req.validated.body),
    });
  },
);

r.delete(
  '/templates/:key',
  { summary: 'Reset a template to the built-in default', permission: 'notifications:manage', params: templateParams },
  async (req, res) => {
    await service.resetTemplate(req.validated.params.key);
    success(res, { message: 'Template reset to default' });
  },
);

module.exports = r;
