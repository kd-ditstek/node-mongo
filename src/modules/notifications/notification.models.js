'use strict';

const mongoose = require('../../database/mongoose');
const { tenantPlugin } = require('../../database/plugins/tenant.plugin');

const { Schema } = mongoose;

/**
 * Notifications are user-owned (scoped by `user`, not by the tenant plugin), because some are
 * sent outside any organization context (e.g. password reset). `organizationId` is recorded for
 * filtering and history.
 */
const notificationSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', default: null },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    channel: { type: String, enum: ['in_app', 'email'], required: true },
    template: { type: String, required: true, maxlength: 100 },
    category: { type: String, required: true, maxlength: 50 },
    title: { type: String, required: true, maxlength: 255 },
    body: { type: String, required: true, maxlength: 10_000 },
    data: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: ['pending', 'sent', 'failed', 'skipped'], default: 'pending' },
    attempts: { type: Number, default: 0 },
    error: { type: String, maxlength: 500, default: null },
    sentAt: { type: Date, default: null },
    readAt: { type: Date, default: null },
    // Prevents duplicate notifications for the same logical event (unique when set).
    dedupeKey: { type: String, default: null },
  },
  { timestamps: true },
);

notificationSchema.index({ user: 1, channel: 1, readAt: 1, createdAt: -1 });
notificationSchema.index({ organizationId: 1, createdAt: -1 });
notificationSchema.index(
  { dedupeKey: 1, channel: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } },
);

/** Organization-specific overrides of the built-in templates (notification.templates.js). */
const notificationTemplateSchema = new Schema(
  {
    key: { type: String, required: true, maxlength: 100 },
    title: { type: String, required: true, maxlength: 255 },
    text: { type: String, required: true, maxlength: 10_000 },
    html: { type: String, maxlength: 50_000 },
    isActive: { type: Boolean, default: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

notificationTemplateSchema.plugin(tenantPlugin);
notificationTemplateSchema.index({ organizationId: 1, key: 1 }, { unique: true });

const Notification = mongoose.models.Notification || mongoose.model('Notification', notificationSchema);
const NotificationTemplate =
  mongoose.models.NotificationTemplate || mongoose.model('NotificationTemplate', notificationTemplateSchema);

module.exports = { Notification, NotificationTemplate };
