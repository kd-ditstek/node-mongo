'use strict';

const mongoose = require('./mongoose');

const { Schema } = mongoose;
const { Decimal128 } = mongoose.Types;

/**
 * Money is stored as Decimal128 (exact decimal arithmetic, also inside aggregation pipelines)
 * rounded to 2 places. Clients send numbers and receive decimal strings ("19.99").
 */
const money = (extra = {}) => ({
  type: Schema.Types.Decimal128,
  set: (v) => (v === null || v === undefined || v === '' ? v : Decimal128.fromString(Number(v).toFixed(2))),
  ...extra,
});

/** Integer number of cents from a Decimal128 / string / number amount. */
const toCents = (value) => Math.round(Number(String(value ?? 0)) * 100);
const fromCents = (cents) => (cents / 100).toFixed(2);

/** Embedded postal address (embedded document: always read with its parent). */
const addressSchema = new Schema(
  {
    line1: { type: String, trim: true, maxlength: 200 },
    line2: { type: String, trim: true, maxlength: 200 },
    city: { type: String, trim: true, maxlength: 100 },
    state: { type: String, trim: true, maxlength: 100 },
    postalCode: { type: String, trim: true, maxlength: 20 },
    country: { type: String, trim: true, uppercase: true, minlength: 2, maxlength: 2 },
  },
  { _id: false },
);

/** GeoJSON Point. Coordinates are [longitude, latitude] (GeoJSON order). Index with `2dsphere`. */
const pointSchema = new Schema(
  {
    type: { type: String, enum: ['Point'], default: 'Point', required: true },
    coordinates: {
      type: [Number],
      required: true,
      validate: {
        validator: (c) => c.length === 2 && c[0] >= -180 && c[0] <= 180 && c[1] >= -90 && c[1] <= 90,
        message: 'coordinates must be [longitude, latitude]',
      },
    },
  },
  { _id: false },
);

module.exports = { money, toCents, fromCents, addressSchema, pointSchema };
