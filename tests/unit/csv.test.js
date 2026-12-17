'use strict';

const { toCsv, escapeCell } = require('../../src/utils/csv');

describe('CSV export', () => {
  test('escapes quotes, commas and newlines', () => {
    expect(escapeCell('plain')).toBe('plain');
    expect(escapeCell('a,b')).toBe('"a,b"');
    expect(escapeCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCell('line\nbreak')).toBe('"line\nbreak"');
    expect(escapeCell(null)).toBe('');
  });

  test('neutralises spreadsheet formula injection but keeps negative numbers', () => {
    expect(escapeCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(escapeCell('+cmd')).toBe("'+cmd");
    expect(escapeCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCell('-12.50')).toBe('-12.50');
  });

  test('builds a document with header row and CRLF line endings', () => {
    const csv = toCsv(
      [
        { key: 'a', header: 'A' },
        { key: 'b', header: 'B' },
      ],
      [
        { a: 1, b: 'x' },
        { a: 2, b: null },
      ],
    );
    expect(csv).toBe('A,B\r\n1,x\r\n2,\r\n');
  });
});
