'use strict';

/**
 * Applied globally to every schema (see database/models.js):
 *  - API output uses `id` (string) instead of `_id`, and never includes `__v`;
 *  - paths declared with `hidden: true` (password hashes, encrypted secrets, storage keys) are
 *    removed from JSON even if a query explicitly selected them.
 * Decimal128 values are rendered as plain decimal strings by the Express JSON replacer in app.js.
 */
function basePlugin(schema) {
  const hidden = [];
  schema.eachPath((path, type) => {
    if (type.options?.hidden) hidden.push(path);
  });

  const transform = (doc, ret) => {
    if (ret._id !== undefined) {
      ret.id = String(ret._id);
      delete ret._id;
    }
    delete ret.__v;
    for (const path of hidden) delete ret[path];
    return ret;
  };

  schema.set('toJSON', { virtuals: true, versionKey: false, transform, ...schema.get('toJSON') });
  schema.set('toObject', { virtuals: true, ...schema.get('toObject') });
}

/**
 * Express `json replacer`: BSON Decimal128 serialises as { $numberDecimal: "12.50" }; clients get "12.50".
 * Works for hydrated documents and for lean / aggregation results alike.
 */
function jsonReplacer(key, value) {
  if (value && typeof value === 'object' && typeof value.$numberDecimal === 'string') return value.$numberDecimal;
  return value;
}

/**
 * Gives lean() results the same public shape as toJSON(): `id` instead of `_id`, no `__v`
 * (also for populated sub-documents). Hidden paths must already be excluded by projection.
 */
function leanToJSON(value) {
  if (Array.isArray(value)) return value.map(leanToJSON);
  if (!value || typeof value !== 'object' || value._bsontype || value instanceof Date) return value;
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (key === '__v') continue;
    if (key === '_id') out.id = String(v);
    else out[key] = v && typeof v === 'object' && !v._bsontype && !(v instanceof Date) ? leanToJSON(v) : v;
  }
  return out;
}

module.exports = { basePlugin, jsonReplacer, leanToJSON };
