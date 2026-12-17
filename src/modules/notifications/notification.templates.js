'use strict';

const env = require('../../config/env');
const { render } = require('../../utils/template');

/**
 * Built-in notification templates. Organizations may override title/text/html per template key
 * (NotificationTemplate collection); the variables listed in `variables` remain available.
 *
 *  - category   drives user notification preferences. `security` notifications are mandatory.
 *  - sensitive  templates carry secrets (verification/reset links): their rendered content is never
 *               persisted, only handed to the email job, which is removed on completion.
 *  - channels   default channels when the caller does not specify them.
 */
const TEMPLATES = {
  email_verification: {
    category: 'security',
    sensitive: true,
    channels: ['email'],
    variables: ['firstName', 'verificationUrl', 'expiresInHours'],
    title: 'Verify your {{appName}} email address',
    text: 'Hi {{firstName}},\n\nConfirm your email address using this link (valid for {{expiresInHours}} hours):\n{{verificationUrl}}\n\nIf you did not create an account you can ignore this email.',
    html: '<p>Hi {{firstName}},</p><p>Confirm your email address (link valid for {{expiresInHours}} hours):</p><p><a href="{{verificationUrl}}">Verify email</a></p><p>If you did not create an account you can ignore this email.</p>',
  },
  password_reset: {
    category: 'security',
    sensitive: true,
    channels: ['email'],
    variables: ['firstName', 'resetUrl', 'expiresInMinutes'],
    title: 'Reset your {{appName}} password',
    text: 'Hi {{firstName}},\n\nReset your password using this link (valid for {{expiresInMinutes}} minutes):\n{{resetUrl}}\n\nIf you did not request this you can ignore this email.',
    html: '<p>Hi {{firstName}},</p><p>Reset your password (link valid for {{expiresInMinutes}} minutes):</p><p><a href="{{resetUrl}}">Reset password</a></p><p>If you did not request this you can ignore this email.</p>',
  },
  password_changed: {
    category: 'security',
    channels: ['email'],
    variables: ['firstName'],
    title: 'Your password was changed',
    text: 'Hi {{firstName}},\n\nThe password of your {{appName}} account was just changed and all sessions were signed out. If this was not you, reset your password immediately and contact support.',
  },
  welcome_member: {
    category: 'general',
    channels: ['in_app', 'email'],
    variables: ['firstName', 'organizationName'],
    title: 'You were added to {{organizationName}}',
    text: 'Hi {{firstName}},\n\nYou now have access to {{organizationName}} on {{appName}}.',
  },
  order_confirmation: {
    category: 'orders',
    channels: ['in_app', 'email'],
    variables: ['firstName', 'orderNumber', 'itemCount', 'total', 'currency'],
    title: 'Order {{orderNumber}} received',
    text: 'Hi {{firstName}},\n\nThank you for your order {{orderNumber}}.\nItems: {{itemCount}}\nTotal: {{total}} {{currency}}\n\nWe will let you know when it ships.',
    html: '<p>Hi {{firstName}},</p><p>Thank you for your order <strong>{{orderNumber}}</strong>.</p><p>Items: {{itemCount}}<br>Total: <strong>{{total}} {{currency}}</strong></p><p>We will let you know when it ships.</p>',
  },
  order_status_changed: {
    category: 'orders',
    channels: ['in_app'],
    variables: ['firstName', 'orderNumber', 'status'],
    title: 'Order {{orderNumber}} is now {{status}}',
    text: 'Hi {{firstName}},\n\nYour order {{orderNumber}} status changed to "{{status}}".',
  },
  low_stock_alert: {
    category: 'inventory',
    channels: ['in_app', 'email'],
    variables: ['sku', 'name', 'warehouseCode', 'available', 'threshold'],
    title: 'Low stock: {{sku}} in {{warehouseCode}}',
    text: 'Product "{{name}}" ({{sku}}) is low on stock in warehouse {{warehouseCode}}: {{available}} available (threshold {{threshold}}).',
  },
  report_ready: {
    category: 'reports',
    channels: ['in_app'],
    variables: ['reportName', 'format', 'fileId'],
    title: 'Your {{reportName}} export is ready',
    text: 'Your {{reportName}} report ({{format}}) is ready. File id: {{fileId}}.',
  },
  generic: {
    category: 'general',
    channels: ['in_app'],
    variables: ['title', 'body'],
    title: '{{title}}',
    text: '{{body}}',
  },
};

const CATEGORIES = [...new Set(Object.values(TEMPLATES).map((t) => t.category))];

/**
 * Renders a template, applying an organization override if given.
 * @param {string} key
 * @param {object} data
 * @param {{title: string, text: string, html?: string}|null} override
 */
function renderTemplate(key, data = {}, override = null) {
  const base = TEMPLATES[key];
  if (!base) throw new Error(`Unknown notification template: ${key}`);
  const tpl = override ? { ...base, ...override, html: override.html || (override.text ? null : base.html) } : base;
  const ctx = { appName: env.APP_NAME, ...data };
  const text = render(tpl.text, ctx);
  return {
    category: base.category,
    sensitive: Boolean(base.sensitive),
    title: render(tpl.title, ctx),
    text,
    html: tpl.html
      ? render(tpl.html, ctx, { html: true })
      : `<p>${render(tpl.text, ctx, { html: true }).replace(/\n/g, '<br>')}</p>`,
  };
}

module.exports = { TEMPLATES, CATEGORIES, renderTemplate };
