'use strict';

const mongoose = require('../../database/mongoose');
const { tenantPlugin } = require('../../database/plugins/tenant.plugin');
const env = require('../../config/env');

const { Schema } = mongoose;

const webhookEndpointSchema = new Schema(
  {
    url: { type: String, required: true, maxlength: 2048 },
    description: { type: String, trim: true, maxlength: 255 },
    // AES-256-GCM encrypted signing secret: never selected by default, never serialised.
    secretEncrypted: { type: String, required: true, select: false, hidden: true },
    events: { type: [String], required: true },
    isActive: { type: Boolean, default: true },
    maxRetries: { type: Number, min: 0, max: 20, default: 5 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

webhookEndpointSchema.plugin(tenantPlugin);
webhookEndpointSchema.index({ organizationId: 1, isActive: 1, events: 1 });

const DELIVERY_STATUSES = ['pending', 'retrying', 'succeeded', 'failed'];

const webhookDeliverySchema = new Schema(
  {
    endpoint: { type: Schema.Types.ObjectId, ref: 'WebhookEndpoint', required: true },
    eventId: { type: String, required: true },
    event: { type: String, required: true, maxlength: 100 },
    payload: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: DELIVERY_STATUSES, default: 'pending' },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 1 },
    responseStatus: { type: Number, default: null },
    responseBody: { type: String, maxlength: 1000, default: null },
    error: { type: String, maxlength: 500, default: null },
    durationMs: { type: Number, default: null },
    nextRetryAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
  },
  { timestamps: true },
);

webhookDeliverySchema.plugin(tenantPlugin);
webhookDeliverySchema.index({ organizationId: 1, endpoint: 1, createdAt: -1 });
webhookDeliverySchema.index({ organizationId: 1, status: 1 });
// Delivery history retention (TTL index).
webhookDeliverySchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: env.WEBHOOK_DELIVERY_RETENTION_DAYS * 24 * 3600, name: 'delivery_retention_ttl' },
);

module.exports = {
  WebhookEndpoint: mongoose.models.WebhookEndpoint || mongoose.model('WebhookEndpoint', webhookEndpointSchema),
  WebhookDelivery: mongoose.models.WebhookDelivery || mongoose.model('WebhookDelivery', webhookDeliverySchema),
  DELIVERY_STATUSES,
};
