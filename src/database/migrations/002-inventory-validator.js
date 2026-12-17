'use strict';

/**
 * Database-level integrity for stock records (defence in depth on top of the guarded atomic
 * updates in inventory.service): quantities are non-negative integers and reserved stock can
 * never exceed on-hand stock. Violations fail with code 121 (-> 409 INTEGRITY_VIOLATION).
 */
const validator = {
  $and: [
    {
      $jsonSchema: {
        bsonType: 'object',
        required: ['organizationId', 'product', 'warehouse', 'quantity', 'reserved'],
        properties: {
          organizationId: { bsonType: 'objectId' },
          product: { bsonType: 'objectId' },
          warehouse: { bsonType: 'objectId' },
          quantity: { bsonType: ['int', 'long', 'double'], minimum: 0 },
          reserved: { bsonType: ['int', 'long', 'double'], minimum: 0 },
        },
      },
    },
    { $expr: { $lte: ['$reserved', '$quantity'] } },
  ],
};

module.exports = {
  async up({ db }) {
    await db.command({ collMod: 'inventories', validator, validationLevel: 'strict', validationAction: 'error' });
  },
  async down({ db }) {
    await db.command({ collMod: 'inventories', validator: {}, validationLevel: 'off' });
  },
};
