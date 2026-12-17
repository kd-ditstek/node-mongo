#!/usr/bin/env node
'use strict';

/**
 * Runs pending seeders in src/database/seeders (each is idempotent).
 *   node scripts/seed.js            system roles, super admin and demo data
 *   node scripts/seed.js --base     system roles and super admin only
 * Role permissions are re-applied on every run, so catalogue changes reach existing databases.
 */
const { connect, disconnect } = require('../src/database/connection');
const { createSeeder } = require('../src/database/migrator');
const models = require('../src/database/models');
const roles = require('../src/database/seeders/01-system-roles');

async function main() {
  await connect();
  const baseOnly = process.argv.includes('--base');
  const seeder = createSeeder();
  const done = await seeder.up({ only: (name) => !baseOnly || !name.includes('demo') });
  if (!done.includes('01-system-roles')) await roles.up({ models }); // keep system roles in sync
  console.log(done.length ? `Seeded: ${done.join(', ')}` : 'Seed data is up to date');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnect();
    await require('../src/services/redis').closeAll();
  });
