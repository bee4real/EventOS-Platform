// Shared Knex instance and the configuration used by both the app and the Knex CLI
// (knexfile.js). Connections go to the `eventos` schema only.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import knex from 'knex';
import { loadDatabaseConfig } from './config.js';

const backendDir = (relative) => fileURLToPath(new URL(`../../${relative}`, import.meta.url));

// Knex's own ES-module template, so `npm run db:make` generates `export const up/down`
// migrations (its default .js template is CommonJS, which this ESM package can't load).
const esmMigrationStub = createRequire(import.meta.url).resolve(
  'knex/lib/migrations/migrate/stub/mjs.stub',
);

export function buildKnexConfig(dbConfig) {
  return {
    client: 'pg',
    connection: { connectionString: dbConfig.connectionString },
    searchPath: ['eventos'],
    pool: { min: 0, max: 10 }, // eventos_app's connection limit is 20
    acquireConnectionTimeout: 10_000,
    migrations: {
      directory: backendDir('migrations'),
      schemaName: 'eventos',
      tableName: 'knex_migrations',
      loadExtensions: ['.js'],
      extension: 'js',
      stub: esmMigrationStub,
    },
    seeds: {
      directory: backendDir('seeds'),
      loadExtensions: ['.js'],
    },
  };
}

let instance = null;

// Created on first use, so importing this module never needs a database.
export function getDb() {
  if (!instance) instance = knex(buildKnexConfig(loadDatabaseConfig()));
  return instance;
}

export async function closeDb() {
  if (!instance) return;
  const current = instance;
  instance = null;
  await current.destroy();
}
