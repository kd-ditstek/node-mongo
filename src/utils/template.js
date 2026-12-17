'use strict';

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/**
 * Minimal mustache-style renderer: {{ name }} (escaped in html mode) and {{{ name }}} (raw).
 * Supports dotted paths such as {{ order.number }}. Unknown variables render as empty.
 */
function render(template, data = {}, { html = false } = {}) {
  const lookup = (path) => path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), data);
  return String(template)
    .replace(/\{\{\{\s*([\w.]+)\s*\}\}\}/g, (_, p) => String(lookup(p) ?? ''))
    .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, p) => {
      const v = lookup(p);
      return html ? escapeHtml(v) : String(v ?? '');
    });
}

module.exports = { render, escapeHtml };
