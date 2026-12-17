#!/usr/bin/env node
'use strict';

/**
 * Database migrations.
 *   node scripts/migrate.js up            apply pending migrations, then sync all model indexes
 *   node scripts/migrate.js down [n]      revert the last n migrations (default 1)
 *   node scripts/migrate.js status        list executed / pending migrations
 *   node scripts/migrate.js indexes       sync indexes only
 *   node scripts/migrate.js reset         drop the whole database (refuses in production)
 */
const env = require('../src/config/env');
const { connect, disconnect, mongoose } = require('../src/database/connection');
const { createMigrator, syncIndexes } = require('../src/database/migrator');

async function main() {
  const [command = 'up', arg] = process.argv.slice(2);
  await connect();
  const migrator = createMigrator();

  switch (command) {
    case 'up': {
      const done = await migrator.up();
      console.log(done.length ? `Applied: ${done.join(', ')}` : 'Migrations are up to date');
      const report = await syncIndexes();
      console.log(`Indexes synced for ${Object.keys(report).length} models`);
      break;
    }
    case 'indexes':
      console.table(await syncIndexes());
      break;
    case 'down': {
      const done = await migrator.down(Number(arg) || 1);
      console.log(`Reverted: ${done.join(', ') || 'nothing'}`);
      break;
    }
    case 'reset': {
      if (env.isProduction) throw new Error('Refusing to reset a production database');
      await mongoose.connection.db.dropDatabase();
      console.log(`Database ${mongoose.connection.name} dropped`);
      break;
    }
    case 'status': {
      (await migrator.executed()).forEach((m) => console.log(`  [x] ${m}`));
      (await migrator.pending()).forEach((m) => console.log(`  [ ] ${m}`));
      break;
    }
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => disconnect());
