'use strict';

/**
 * Detects a file's real type from its leading bytes ("magic numbers") so that a client
 * cannot bypass upload restrictions by lying about Content-Type or the file extension.
 */
const SIGNATURES = [
  { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/gif', bytes: [0x47, 0x49, 0x46, 0x38] },
  { mime: 'application/pdf', bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  // ZIP container: xlsx/docx are zip files.
  { mime: 'application/zip', bytes: [0x50, 0x4b, 0x03, 0x04] },
];

const ZIP_BASED = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/zip',
]);

const TEXT_BASED = new Set(['text/plain', 'text/csv', 'application/json']);

function startsWith(buf, bytes, offset = 0) {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

function detect(buffer) {
  if (!buffer || buffer.length === 0) return null;
  // RIFF....WEBP
  if (startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) && startsWith(buffer, [0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }
  const sig = SIGNATURES.find((s) => startsWith(buffer, s.bytes));
  return sig ? sig.mime : null;
}

/** Text files have no signature; accept them only when they contain no binary control bytes. */
function looksLikeText(buffer) {
  const sample = buffer.subarray(0, 8192);
  for (const byte of sample) {
    if (byte === 0) return false;
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20 && byte !== 0x1b)) return false;
  }
  return true;
}

/**
 * Returns true when the buffer's content is consistent with the declared mime type.
 */
function matchesDeclaredType(buffer, declaredMime) {
  const detected = detect(buffer);
  if (TEXT_BASED.has(declaredMime)) return detected === null && looksLikeText(buffer);
  if (ZIP_BASED.has(declaredMime)) return detected === 'application/zip';
  return detected === declaredMime;
}

module.exports = { detect, matchesDeclaredType, looksLikeText };
