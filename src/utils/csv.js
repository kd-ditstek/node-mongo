'use strict';

/**
 * Escapes one CSV cell (RFC 4180) and neutralises spreadsheet formula injection
 * (cells starting with = + - @ are prefixed with a single quote).
 */
function escapeCell(value) {
  if (value === null || value === undefined) return '';
  let str = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(str) && !/^-?\d+(\.\d+)?$/.test(str)) str = `'${str}`;
  if (/[",\r\n]/.test(str)) str = `"${str.replace(/"/g, '""')}"`;
  return str;
}

/**
 * @param {{key: string, header: string}[]} columns
 * @param {object[]} rows
 */
function toCsv(columns, rows) {
  const lines = [columns.map((c) => escapeCell(c.header)).join(',')];
  for (const row of rows) lines.push(columns.map((c) => escapeCell(row[c.key])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

module.exports = { toCsv, escapeCell };
