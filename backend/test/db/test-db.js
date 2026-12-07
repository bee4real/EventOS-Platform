// Connection to the TEST database only. Refuses to run against anything that is not clearly a
// test database, so a wrong URL can never touch eventos_dev. Never prints connection strings.
import knex from 'knex';
import { loadDatabaseConfig } from '../../src/db/config.js';
import { buildKnexConfig } from '../../src/db/knex.js';

function loadRootEnv() {
  try {
    process.loadEnvFile(new URL('../../../.env', import.meta.url));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

export function testDatabaseConfig() {
  loadRootEnv();
  const test = loadDatabaseConfig(process.env, 'TEST_DATABASE_URL');
  if (!test.database.endsWith('_test')) {
    throw new Error(
      `Refusing to run database tests: TEST_DATABASE_URL must name a database ending in "_test" (got "${test.database}").`,
    );
  }
  if (process.env.DATABASE_URL) {
    const dev = loadDatabaseConfig(process.env, 'DATABASE_URL');
    if (dev.host === test.host && dev.port === test.port && dev.database === test.database) {
      throw new Error(
        'Refusing to run database tests: TEST_DATABASE_URL is the same database as DATABASE_URL.',
      );
    }
  }
  return test;
}

export function createTestDb() {
  return knex({ ...buildKnexConfig(testDatabaseConfig()), pool: { min: 0, max: 8 } });
}

// Rolls back every migration newer than `name`, so a test can examine that migration's own
// rollback whatever has been added since. Restore with db.migrate.latest().
export async function rollbackNewerThan(db, name) {
  for (;;) {
    const [completed] = await db.migrate.list();
    const last = completed.at(-1);
    if (!last || (last.name ?? last) === name) return;
    await db.migrate.down();
  }
}

// The number of migration files (what db.migrate.latest() applies).
export async function migrationCount(db) {
  const [completed, pending] = await db.migrate.list();
  return completed.length + pending.length;
}
