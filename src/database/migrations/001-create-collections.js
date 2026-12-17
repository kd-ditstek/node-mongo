'use strict';

/** Creates every collection up front: collections cannot be created inside some transactions on older servers. */
module.exports = {
  async up({ models }) {
    for (const Model of Object.values(models)) {
      await Model.createCollection().catch((err) => {
        if (err.codeName !== 'NamespaceExists') throw err;
      });
    }
  },
  async down() {
    // Intentionally a no-op: dropping collections would destroy data. Use `db:reset` in development.
  },
};
