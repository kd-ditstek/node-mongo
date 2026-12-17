'use strict';

/** Keys whose values must never be logged, audited or returned. */
const SENSITIVE_KEY = /pass(word)?|secret|token|authorization|cookie|api[-_]?key|hash|otp|credit|cvv/i;

const REDACTED = '[REDACTED]';

/**
 * Deep-copies a value, replacing sensitive fields with a placeholder.
 * Handles cycles and limits depth to keep audit metadata small.
 */
function redact(value, depth = 0, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (depth > 6) return '[Truncated]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
  // BSON values (Decimal128 money, ObjectId references) are stored as readable strings.
  if (value._bsontype) return value.toString();
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1, seen));

  const out = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(v, depth + 1, seen);
  }
  return out;
}

/** Pino redaction paths (pino needs explicit paths rather than a regex). */
const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.passwordHash',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secret',
];

module.exports = { redact, REDACTED, SENSITIVE_KEY, LOG_REDACT_PATHS };
