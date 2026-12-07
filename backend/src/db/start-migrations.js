// Migrate-then-start for hosts without a pre-deploy step (Render free web services).
//
// Runs `migrate:latest` with the repository's own Knex configuration, but on a SEPARATE,
// single-connection pool that sets a PostgreSQL lock_timeout, so waiting for the migration
// lock or for table locks held by a still-serving old instance is bounded. Each attempt is one
// all-or-nothing transaction (Knex runs the whole batch in one transaction when no migration
// opts out, and the pre-check below refuses any that does). Only transient lock-timeout and
// connection failures are retried, at most MAX_ATTEMPTS times; everything else fails closed.
// Migrations stay forward-only: nothing here ever rolls back a migration.
//
// Logs name error codes and fixed explanations only, never connection strings or secrets.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import knex from 'knex';
import { loadDatabaseConfig } from './config.js';
import { buildKnexConfig } from './knex.js';

export const MAX_ATTEMPTS = 3;
// Wait after a failed attempt N (index N-1) before attempt N+1.
export const BACKOFF_MS = Object.freeze([5_000, 15_000]);
export const LOCK_TIMEOUT = '30s';

export class StartupMigrationError extends Error {
  constructor(message, { cause, attempts = 0 } = {}) {
    super(message, { cause });
    this.name = 'StartupMigrationError';
    this.attempts = attempts;
  }
}

// The app's Knex settings (same schema, migrations table and directory), with its own pool:
// one connection, lock_timeout set on it as soon as it is created. Never shared with getDb().
export function buildMigrationKnexConfig(dbConfig) {
  const base = buildKnexConfig(dbConfig);
  return {
    ...base,
    pool: {
      min: 0,
      max: 1,
      afterCreate(connection, done) {
        connection.query(`SET lock_timeout = '${LOCK_TIMEOUT}'`, (error) =>
          done(error, connection),
        );
      },
    },
  };
}

const defaultListMigrationFiles = async (directory) =>
  (await readdir(directory)).filter((name) => name.endsWith('.js')).sort();

const defaultImportModule = (file) => import(pathToFileURL(file).href);

// Refuses to start if ANY migration file (applied or pending) opts out of its transaction,
// or if the configuration disables transactions. Either would make Knex take the migration
// lock outside a transaction, so a killed run could leave a stale lock. No database needed.
export async function assertTransactionalMigrations(
  knexConfig,
  { listMigrationFiles = defaultListMigrationFiles, importModule = defaultImportModule } = {},
) {
  const { directory, disableTransactions } = knexConfig.migrations;
  if (disableTransactions) {
    throw new StartupMigrationError(
      'Migrations must run in transactions (disableTransactions is set).',
    );
  }
  const files = await listMigrationFiles(directory);
  const optedOut = [];
  for (const file of files) {
    const migration = await importModule(path.join(directory, file));
    if (migration?.config?.transaction === false) optedOut.push(file);
  }
  if (optedOut.length > 0) {
    throw new StartupMigrationError(
      `Refusing to migrate at startup: these migrations disable their transaction: ${optedOut.join(', ')}. ` +
        'Review and run them deliberately; startup migrations must be fully transactional.',
    );
  }
  return files.length;
}

const LOCK_TIMEOUT_TEXT = 'canceling statement due to lock timeout';
// Connection-level failures, where no migration statement can have taken effect.
const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
]);
// PostgreSQL: cannot_connect_now, connection_exception, connection_does_not_exist,
// sqlclient_unable_to_establish_sqlconnection, connection_failure.
const RETRYABLE_PG_CODES = new Set(['57P03', '08000', '08003', '08001', '08006']);

// 'retry' only for failures that a later, identical attempt can cure without risk:
//   * the 30 s lock_timeout expiring, on Knex's lock row (reported as MigrationLocked with
//     PostgreSQL's message) or on a table lock inside a migration (SQLSTATE 55P03 + message);
//   * the database being briefly unreachable.
// Everything else is 'fatal', notably: migration SQL errors, a committed (stale) migration
// lock ("Migration table is already locked"), NOWAIT lock failures (55P03 without the
// timeout message), a corrupt migration directory, authentication and configuration errors.
export function classifyMigrationError(error) {
  if (!error || typeof error !== 'object') return 'fatal';
  const message = typeof error.message === 'string' ? error.message : '';
  if (error.name === 'MigrationLocked') {
    return message.includes(LOCK_TIMEOUT_TEXT) ? 'retry' : 'fatal';
  }
  if (error.code === '55P03') {
    return message.includes(LOCK_TIMEOUT_TEXT) ? 'retry' : 'fatal';
  }
  if (RETRYABLE_PG_CODES.has(error.code) || RETRYABLE_NETWORK_CODES.has(error.code)) return 'retry';
  if (error.name === 'KnexTimeoutError') return 'retry'; // no pooled connection within 10 s
  return 'fatal';
}

// A short, secret-free label for logs.
export function describeMigrationError(error) {
  if (error?.name === 'MigrationLocked') {
    return error.message?.includes(LOCK_TIMEOUT_TEXT)
      ? 'migration lock wait exceeded lock_timeout'
      : 'migration lock is held and committed (stale lock; run knex migrate:unlock only if no migration is running)';
  }
  if (error?.code === '55P03') return 'lock not available (55P03)';
  if (
    typeof error?.message === 'string' &&
    error.message.includes('migration directory is corrupt')
  ) {
    return 'the database has migrations this code does not contain (deploy newer code; never roll back)';
  }
  return error?.code ?? error?.name ?? 'unknown error';
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runStartupMigrations({
  env = process.env,
  createKnex = knex,
  sleep = defaultSleep,
  logger = console,
  listMigrationFiles,
  importModule,
} = {}) {
  // Configuration and the transactional pre-check fail before any connection is opened.
  const knexConfig = buildMigrationKnexConfig(loadDatabaseConfig(env));
  const fileCount = await assertTransactionalMigrations(knexConfig, {
    listMigrationFiles,
    importModule,
  });
  logger.log(`Startup migrations: ${fileCount} migration files, all transactional.`);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const db = createKnex(knexConfig);
    let failure = null;
    try {
      const [batchNo, applied] = await db.migrate.latest();
      logger.log(
        applied.length === 0
          ? 'Startup migrations: already up to date.'
          : `Startup migrations: batch ${batchNo} applied ${applied.length} migration(s).`,
      );
    } catch (error) {
      failure = error;
    } finally {
      // Always release the migration pool before waiting, retrying or starting the server.
      await db.destroy().catch(() => {});
    }
    if (!failure) return { attempts: attempt };

    const reason = describeMigrationError(failure);
    if (classifyMigrationError(failure) === 'fatal') {
      throw new StartupMigrationError(`Startup migrations failed (not retried): ${reason}.`, {
        cause: failure,
        attempts: attempt,
      });
    }
    if (attempt === MAX_ATTEMPTS) {
      throw new StartupMigrationError(
        `Startup migrations failed after ${MAX_ATTEMPTS} attempts: ${reason}.`,
        { cause: failure, attempts: attempt },
      );
    }
    const wait = BACKOFF_MS[attempt - 1];
    logger.warn(
      `Startup migrations: attempt ${attempt} of ${MAX_ATTEMPTS} failed (${reason}); retrying in ${wait / 1000} s.`,
    );
    await sleep(wait);
  }
  throw new StartupMigrationError('Startup migrations: no attempt was made.');
}

// Entry point used by scripts/start-with-migrations.js. The server is started only after the
// migrations succeed, in THIS process, so Render's SIGTERM reaches the server's own handler.
export async function startWithMigrations({
  migrate = runStartupMigrations,
  startServer = () => import('../server.js'),
  exit = (code) => process.exit(code),
  logger = console,
} = {}) {
  try {
    await migrate();
  } catch (error) {
    logger.error(
      error instanceof StartupMigrationError || error?.name === 'DatabaseConfigError'
        ? error.message
        : `Startup migrations failed (${describeMigrationError(error)}).`,
    );
    logger.error('EventOS backend NOT started (exit 1).');
    exit(1);
    return false;
  }
  await startServer();
  return true;
}
