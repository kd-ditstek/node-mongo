'use strict';

const { redact } = require('../../src/utils/sanitize');
const { render, escapeHtml } = require('../../src/utils/template');
const { renderTemplate } = require('../../src/modules/notifications/notification.templates');

describe('redact', () => {
  test('removes secrets at any depth and handles cycles', () => {
    const input = {
      email: 'a@b.c',
      password: 'x',
      nested: { refreshToken: 'y', apiKey: 'z', ok: 1 },
      list: [{ secret: 's' }],
    };
    input.self = input;
    const out = redact(input);
    expect(out).toMatchObject({
      email: 'a@b.c',
      password: '[REDACTED]',
      nested: { refreshToken: '[REDACTED]', apiKey: '[REDACTED]', ok: 1 },
      list: [{ secret: '[REDACTED]' }],
      self: '[Circular]',
    });
  });
});

describe('templates', () => {
  test('renders variables and escapes HTML in html mode', () => {
    expect(render('Hi {{ user.name }}!', { user: { name: 'Ann' } })).toBe('Hi Ann!');
    expect(render('{{x}}', { x: '<b>' }, { html: true })).toBe('&lt;b&gt;');
    expect(render('{{{x}}}', { x: '<b>' }, { html: true })).toBe('<b>');
    expect(render('{{missing}}', {})).toBe('');
    expect(escapeHtml(`"'&`)).toBe('&quot;&#39;&amp;');
  });

  test('notification templates render title, text and html', () => {
    const r = renderTemplate('order_confirmation', {
      firstName: '<Bob>',
      orderNumber: 'ORD-1',
      itemCount: 2,
      total: '10.00',
      currency: 'USD',
    });
    expect(r.title).toBe('Order ORD-1 received');
    expect(r.text).toContain('Total: 10.00 USD');
    expect(r.html).toContain('&lt;Bob&gt;');
    expect(renderTemplate('password_reset', {}).sensitive).toBe(true);
    expect(() => renderTemplate('nope')).toThrow(/Unknown notification template/);
  });
});

describe('notification template catalogue', () => {
  test('every template declares a valid category and channels', () => {
    const { TEMPLATES, CATEGORIES } = require('../../src/modules/notifications/notification.templates');
    for (const [key, t] of Object.entries(TEMPLATES)) {
      expect(CATEGORIES).toContain(t.category);
      expect(t.channels.length).toBeGreaterThan(0);
      expect(() => renderTemplate(key, {})).not.toThrow();
    }
  });
});
