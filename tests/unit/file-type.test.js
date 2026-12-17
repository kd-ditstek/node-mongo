'use strict';

const { detect, matchesDeclaredType } = require('../../src/utils/file-type');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PDF = Buffer.from('%PDF-1.7\n...');
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);

describe('file type detection', () => {
  test('detects common binary formats by magic bytes', () => {
    expect(detect(PNG)).toBe('image/png');
    expect(detect(PDF)).toBe('application/pdf');
    expect(detect(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detect(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(detect(Buffer.from('hello'))).toBeNull();
  });

  test('declared type must match content', () => {
    expect(matchesDeclaredType(PNG, 'image/png')).toBe(true);
    expect(matchesDeclaredType(Buffer.from('<script>alert(1)</script>'), 'image/png')).toBe(false);
    expect(matchesDeclaredType(PDF, 'image/png')).toBe(false);
    expect(matchesDeclaredType(ZIP, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe(true);
  });

  test('text types must not contain binary content', () => {
    expect(matchesDeclaredType(Buffer.from('a,b\n1,2\n'), 'text/csv')).toBe(true);
    expect(matchesDeclaredType(PNG, 'text/csv')).toBe(false);
    expect(matchesDeclaredType(Buffer.from([0x61, 0x00, 0x62]), 'text/plain')).toBe(false);
  });
});
