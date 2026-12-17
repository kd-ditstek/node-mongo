'use strict';

const ExcelJS = require('exceljs');
const { toCsv } = require('../../utils/csv');

const FORMATS = {
  csv: { mime: 'text/csv', ext: 'csv' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' },
};

const flatten = (summary) =>
  Object.entries(summary || {}).flatMap(([k, v]) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.entries(v).map(([k2, v2]) => [`${k}.${k2}`, typeof v2 === 'object' ? JSON.stringify(v2) : v2])
      : [[k, Array.isArray(v) ? JSON.stringify(v) : v]],
  );

async function toXlsx(title, columns, rows, summary) {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  const ws = wb.addWorksheet(title.slice(0, 31));
  ws.columns = columns.map((c) => ({
    header: c.header,
    key: c.key,
    width: Math.max(12, c.header.length + 4),
    style: c.type === 'money' ? { numFmt: '#,##0.00' } : undefined,
  }));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  // Money is exported as real numbers so spreadsheet formulas work.
  const moneyKeys = columns.filter((c) => c.type === 'money').map((c) => c.key);
  rows.forEach((r) =>
    ws.addRow(moneyKeys.reduce((acc, k) => ({ ...acc, [k]: r[k] == null ? null : Number(r[k]) }), { ...r })),
  );
  if (summary) {
    const s = wb.addWorksheet('Summary');
    s.columns = [
      { header: 'Metric', key: 'k', width: 28 },
      { header: 'Value', key: 'v', width: 40 },
    ];
    s.getRow(1).font = { bold: true };
    flatten(summary).forEach(([k, v]) => s.addRow({ k, v }));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** @returns {Promise<{buffer: Buffer, mime: string, filename: string}>} */
async function render(format, { key, name, columns, rows, summary }) {
  const def = FORMATS[format];
  if (!def) throw new Error(`Unsupported export format ${format}`);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const buffer =
    format === 'csv'
      ? Buffer.from(`\uFEFF${toCsv(columns, rows)}`, 'utf8')
      : await toXlsx(name, columns, rows, summary);
  return { buffer, mime: def.mime, filename: `${key}-report-${stamp}.${def.ext}` };
}

module.exports = { render, FORMATS };
