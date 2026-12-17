'use strict';

const { z } = require('zod');

/** 24-hex-character MongoDB ObjectId (requirements §4.2: validate ObjectId values). */
const objectId = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{24}$/, 'Must be a valid id (24 hex characters)')
  .transform((v) => v.toLowerCase());

const idParams = z.object({ id: objectId });

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(191)
  .pipe(z.email({ message: 'Valid email is required' }));

/** Password policy: 8-128 chars with upper, lower, digit and symbol. */
const password = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[a-z]/, 'Password must contain a lowercase letter')
  .regex(/[A-Z]/, 'Password must contain an uppercase letter')
  .regex(/\d/, 'Password must contain a number')
  .regex(/[^A-Za-z0-9]/, 'Password must contain a symbol');

const name = z.string().trim().min(1).max(100);

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(100)
  .regex(/^[a-z0-9-]+$/, 'Only lowercase letters, digits and hyphens');

const booleanString = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

const isoDate = z.iso.date().or(z.iso.datetime({ offset: true }));

/** Positive amount with at most 2 decimals. */
const amount = z.coerce
  .number()
  .min(0)
  .max(1_000_000_000)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, { message: 'At most 2 decimal places' });

/** Comma separated list in a query string: "a,b,c" -> ['a','b','c'] */
const csv = (item = z.string().trim().min(1).max(100), max = 50) =>
  z
    .string()
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(item).max(max));

/**
 * Standard list query (requirements §4.5): page, page size (capped), whitelisted sort field and
 * direction, free-text search, plus endpoint-specific filters.
 * @param {string[]} sortable whitelist of sortable fields (prevents arbitrary/expensive sorts)
 * @param {object} extra additional filter fields
 */
function listQuery(sortable = ['createdAt'], extra = {}) {
  return z.object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    sortBy: z.enum(sortable).optional(),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
    search: z.string().trim().min(1).max(100).optional(),
    ...extra,
  });
}

const dateRange = {
  from: isoDate.optional(),
  to: isoDate.optional(),
};

/** Free-form metadata object with bounded size and no operator-like keys. */
const metadata = z
  .record(
    z
      .string()
      .min(1)
      .max(60)
      .regex(/^[A-Za-z0-9_-]+$/, 'Metadata keys may only contain letters, digits, _ and -'),
    z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]),
  )
  .refine((o) => Object.keys(o).length <= 50, 'At most 50 metadata keys');

const address = z.object({
  line1: z.string().trim().max(200).optional(),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  postalCode: z.string().trim().max(20).optional(),
  country: z
    .string()
    .trim()
    .length(2)
    .transform((v) => v.toUpperCase())
    .optional(),
});

/** At least one field must be present in a PATCH body. */
const nonEmpty = (schema) => schema.refine((v) => Object.keys(v).length > 0, 'At least one field is required');

module.exports = {
  z,
  objectId,
  idParams,
  email,
  password,
  name,
  slug,
  booleanString,
  isoDate,
  amount,
  csv,
  listQuery,
  dateRange,
  metadata,
  address,
  nonEmpty,
};
