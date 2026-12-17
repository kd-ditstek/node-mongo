'use strict';

/** Orders always have at least one line, a known status and non-negative totals. */
const validator = {
  $jsonSchema: {
    bsonType: 'object',
    required: ['organizationId', 'orderNumber', 'customer', 'status', 'items', 'total'],
    properties: {
      status: { enum: ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'] },
      items: {
        bsonType: 'array',
        minItems: 1,
        items: {
          bsonType: 'object',
          required: ['product', 'quantity', 'unitPrice'],
          properties: { quantity: { bsonType: ['int', 'long', 'double'], minimum: 1 } },
        },
      },
      total: { bsonType: 'decimal', minimum: 0 },
    },
  },
};

module.exports = {
  async up({ db }) {
    await db.command({ collMod: 'orders', validator, validationLevel: 'strict', validationAction: 'error' });
  },
  async down({ db }) {
    await db.command({ collMod: 'orders', validator: {}, validationLevel: 'off' });
  },
};
