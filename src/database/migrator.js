'use strict';

const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('./mongoose');
const models = require('./models');
const logger = require('../utils/logger');

/**
 * Minimal, dependency-free migration runner for MongoDB.
 *
 * - Migration files live in src/database/migrations (sorted by file name) and export
 *   `{ up(ctx), down(ctx) }` where ctx = { db, mongoose, models }.
 * - Seeders live in src/database/seeders and export `{ up(ctx) }`; they must be idempotent.
 * - Executed names are recorded in the `_migrations` / `_seeders` collections.
 * - After migrations run, every model's indexes are synced so index definitions in code are
 *   the single source of truth (production runs with MONGODB_AUTO_INDEX=false).
 */
function createRunner(dirName, collectionName) {
  const dir = path.join(__dirname, dirName);
  const files = () =>
    fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.js'))
      .sort();
  const log = () => mongoose.connection.db.collection(collectionName);
  const ctx = () => ({ db: mongoose.connection.db, mongoose, models });

  async function executed() {
    return (
      await log()
        .find({}, { projection: { _id: 0, name: 1, executedAt: 1 } })
        .sort({ name: 1 })
        .toArray()
    ).map((d) => d.name);
  }

  async function pending() {
    const done = new Set(await executed());
    return files()
      .map((f) => path.basename(f, '.js'))
      .filter((n) => !done.has(n));
  }

  async function up({ only } = {}) {
    const applied = [];
    for (const name of await pending()) {
      if (only && !only(name)) continue;
      const started = Date.now();
      await require(path.join(dir, name)).up(ctx());
      await log().insertOne({ name, executedAt: new Date(), durationMs: Date.now() - started });
      logger.info({ name }, `${collectionName === '_seeders' ? 'Seeded' : 'Migrated'}`);
      applied.push(name);
    }
    return applied;
  }

  async function down(step = 1) {
    const names = (await executed()).reverse().slice(0, step);
    for (const name of names) {
      const mod = require(path.join(dir, name));
      if (typeof mod.down === 'function') await mod.down(ctx());
      await log().deleteOne({ name });
    }
    return names;
  }

  return { executed, pending, up, down };
}

/** Creates missing collections and syncs indexes (drops indexes no longer declared, builds new ones). */
async function syncIndexes() {
  const report = {};
  for (const [name, Model] of Object.entries(models)) {
    await Model.createCollection().catch((err) => {
      if (err.codeName !== 'NamespaceExists') throw err;
    });
    const dropped = await Model.syncIndexes();
    report[name] = dropped.length ? { dropped } : 'ok';
  }
  return report;
}

module.exports = {
  createMigrator: () => createRunner('migrations', '_migrations'),
  createSeeder: () => createRunner('seeders', '_seeders'),
  syncIndexes,
};
