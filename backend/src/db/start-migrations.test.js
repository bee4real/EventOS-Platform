// Migrate-then-start wrapper (Render free tier, DEPLOYMENT-READINESS-ASSESSMENT §8A).
// Unit tests only: Knex is replaced by fakes, so no database is contacted.
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildKnexConfig } from './knex.js';
import {
  BACKOFF_MS,
  LOCK_TIMEOUT,
  MAX_ATTEMPTS,
  StartupMigrationError,
  assertTransactionalMigrations,
  buildMigrationKnexConfig,
  classifyMigrationError,
  runStartupMigrations,
  startWithMigrations,
} from './start-migrations.js';

const SECRET = 'S3cret-Password-Never-Logged';
const ENV = { DATABASE_URL: `postgresql://eventos_app:${SECRET}@db.internal:5432/eventos_staging` };
const dbConfig = {
  get connectionString() {
    return ENV.DATABASE_URL;
  },
};

// Errors shaped exactly as Knex 3.3.0 / pg produce them.
const lockError = (message) => Object.assign(new Error(message), { name: 'MigrationLocked' });
const pgError = (code, message) => Object.assign(new Error(message), { code });
const LOCK_TIMEOUT_MSG = 'canceling statement due to lock timeout';
const errors = {
  lockRowTimeout: () =>
    lockError(
      `update "eventos"."knex_migrations_lock" set "is_locked" = $1 where "is_locked" = $2 - ${LOCK_TIMEOUT_MSG}`,
    ),
  staleLock: () => lockError('Migration table is already locked'),
  tableLockTimeout: () =>
    pgError('55P03', `alter table "events" add column "x" int - ${LOCK_TIMEOUT_MSG}`),
  nowait: () => pgError('55P03', 'could not obtain lock on row in relation "events"'),
  connRefused: () => pgError('ECONNREFUSED', 'connect ECONNREFUSED 10.0.0.1:5432'),
  cannotConnectNow: () => pgError('57P03', 'the database system is starting up'),
  acquireTimeout: () =>
    Object.assign(new Error('Knex: Timeout acquiring a connection.'), { name: 'KnexTimeoutError' }),
  duplicateTable: () =>
    pgError('42P07', 'create table "events" - relation "events" already exists'),
  syntax: () => pgError('42601', 'syntax error at or near "TABL"'),
  uniqueViolation: () => pgError('23505', 'duplicate key value violates unique constraint'),
  authFailed: () => pgError('28P01', 'password authentication failed for user "eventos_app"'),
  corrupt: () =>
    new Error('The migration directory is corrupt, the following files are missing: 20991231_x.js'),
};

const quietLogger = () => ({ log: vi.fn(), warn: vi.fn(), error: vi.fn() });
const transactionalFiles = {
  listMigrationFiles: async () => ['001_a.js', '002_b.js'],
  importModule: async () => ({ up: () => {}, down: () => {} }),
};

// A fake Knex factory: each instance's migrate.latest() takes the next outcome.
function fakeKnex(outcomes) {
  const instances = [];
  const events = [];
  const createKnex = vi.fn((config) => {
    const outcome = outcomes[instances.length];
    const index = instances.length;
    const instance = {
      config,
      migrate: {
        latest: vi.fn(async () => {
          events.push(`latest:${index}`);
          if (outcome instanceof Error) throw outcome;
          return outcome ?? [1, []];
        }),
      },
      destroy: vi.fn(async () => {
        events.push(`destroy:${index}`);
      }),
    };
    instances.push(instance);
    return instance;
  });
  return { createKnex, instances, events };
}

function run(outcomes, extra = {}) {
  const knexFake = fakeKnex(outcomes);
  const sleep = vi.fn(async (ms) => knexFake.events.push(`sleep:${ms}`));
  const logger = quietLogger();
  const promise = runStartupMigrations({
    env: ENV,
    createKnex: knexFake.createKnex,
    sleep,
    logger,
    ...transactionalFiles,
    ...extra,
  });
  return { promise, sleep, logger, ...knexFake };
}

describe('migration connection (separate from the app pool)', () => {
  it('keeps the app migration settings but uses its own one-connection pool', () => {
    const app = buildKnexConfig(dbConfig);
    const migration = buildMigrationKnexConfig(dbConfig);
    expect(migration.migrations).toEqual(app.migrations); // same schema, table and directory
    expect(migration.searchPath).toEqual(['eventos']);
    expect(migration.pool).not.toBe(app.pool);
    expect(migration.pool).toMatchObject({ min: 0, max: 1 });
    expect(app.pool).toEqual({ min: 0, max: 10 }); // the app pool is untouched
    expect(app.pool.afterCreate).toBeUndefined();
    expect(migration.migrations.disableTransactions).toBeUndefined();
  });

  it(`sets lock_timeout = ${LOCK_TIMEOUT} on every new migration connection`, async () => {
    const { pool } = buildMigrationKnexConfig(dbConfig);
    const connection = { query: vi.fn((sql, cb) => cb(null)) };
    const done = vi.fn();
    pool.afterCreate(connection, done);
    expect(connection.query).toHaveBeenCalledWith("SET lock_timeout = '30s'", expect.any(Function));
    expect(done).toHaveBeenCalledWith(null, connection);
  });

  it('reports a failure to set lock_timeout so the connection is discarded', () => {
    const { pool } = buildMigrationKnexConfig(dbConfig);
    const failure = new Error('boom');
    const connection = { query: vi.fn((sql, cb) => cb(failure)) };
    const done = vi.fn();
    pool.afterCreate(connection, done);
    expect(done).toHaveBeenCalledWith(failure, connection);
  });
});

describe('transactional pre-check', () => {
  const config = buildMigrationKnexConfig(dbConfig);

  it('passes for the 20 real migration files (none opts out of its transaction)', async () => {
    await expect(assertTransactionalMigrations(config)).resolves.toBe(20);
  });

  it('refuses any migration that disables its transaction, naming the file', async () => {
    const modules = {
      '001_a.js': { up() {}, down() {} },
      '002_concurrently.js': { up() {}, down() {}, config: { transaction: false } },
      '003_c.js': { up() {}, down() {}, config: { transaction: true } },
    };
    const check = assertTransactionalMigrations(config, {
      listMigrationFiles: async () => Object.keys(modules),
      importModule: async (file) => modules[path.basename(file)],
    });
    await expect(check).rejects.toBeInstanceOf(StartupMigrationError);
    await expect(check).rejects.toThrow(/002_concurrently\.js/);
    await expect(check).rejects.not.toThrow(/003_c\.js/);
  });

  it('refuses a configuration that disables transactions', async () => {
    const disabled = { ...config, migrations: { ...config.migrations, disableTransactions: true } };
    await expect(assertTransactionalMigrations(disabled, transactionalFiles)).rejects.toThrow(
      /must run in transactions/,
    );
  });

  it('a failing pre-check never opens a database connection', async () => {
    const { promise, createKnex } = run([], {
      importModule: async () => ({ up() {}, down() {}, config: { transaction: false } }),
    });
    await expect(promise).rejects.toBeInstanceOf(StartupMigrationError);
    expect(createKnex).not.toHaveBeenCalled();
  });
});

describe('error classification', () => {
  it.each([
    ['lock-row wait hit lock_timeout', errors.lockRowTimeout],
    ['table-lock wait hit lock_timeout (55P03)', errors.tableLockTimeout],
    ['connection refused', errors.connRefused],
    ['database starting up (57P03)', errors.cannotConnectNow],
    ['no pooled connection (KnexTimeoutError)', errors.acquireTimeout],
  ])('retries: %s', (_label, make) => {
    expect(classifyMigrationError(make())).toBe('retry');
  });

  it.each([
    ['genuine stale lock', errors.staleLock],
    ['NOWAIT lock failure (55P03 without timeout)', errors.nowait],
    ['migration SQL: relation exists', errors.duplicateTable],
    ['migration SQL: syntax error', errors.syntax],
    ['migration SQL: unique violation', errors.uniqueViolation],
    ['authentication failure', errors.authFailed],
    ['corrupt migration directory (code older than database)', errors.corrupt],
    ['plain Error', () => new Error('anything')],
    ['non-error value', () => 'string'],
    ['undefined', () => undefined],
  ])('never retries: %s', (_label, make) => {
    expect(classifyMigrationError(make())).toBe('fatal');
  });

  it('does not retry a stale lock even if its message mentions a timeout elsewhere', () => {
    expect(classifyMigrationError(lockError('Migration table is already locked (timeout)'))).toBe(
      'fatal',
    );
  });
});

describe('attempts, back-off and clean-up', () => {
  it('succeeds first time: one attempt, no wait, pool destroyed', async () => {
    const { promise, sleep, instances, logger } = run([[3, ['020_x.js']]]);
    await expect(promise).resolves.toEqual({ attempts: 1 });
    expect(sleep).not.toHaveBeenCalled();
    expect(instances).toHaveLength(1);
    expect(instances[0].destroy).toHaveBeenCalledOnce();
    expect(logger.log).toHaveBeenCalledWith('Startup migrations: batch 3 applied 1 migration(s).');
  });

  it('logs "already up to date" for a no-op run', async () => {
    const { promise, logger } = run([[2, []]]);
    await promise;
    expect(logger.log).toHaveBeenCalledWith('Startup migrations: already up to date.');
  });

  it('retries transient failures with 5 s then 15 s back-off, destroying each pool first', async () => {
    const { promise, events } = run([errors.lockRowTimeout(), errors.connRefused(), [4, []]]);
    await expect(promise).resolves.toEqual({ attempts: 3 });
    expect(events).toEqual([
      'latest:0',
      'destroy:0',
      'sleep:5000',
      'latest:1',
      'destroy:1',
      'sleep:15000',
      'latest:2',
      'destroy:2',
    ]);
  });

  it(`fails closed after ${MAX_ATTEMPTS} transient failures`, async () => {
    const { promise, sleep, instances } = run([
      errors.tableLockTimeout(),
      errors.tableLockTimeout(),
      errors.tableLockTimeout(),
      [9, []], // never reached
    ]);
    const error = await promise.catch((e) => e);
    expect(error).toBeInstanceOf(StartupMigrationError);
    expect(error.attempts).toBe(3);
    expect(error.message).toMatch(/after 3 attempts/);
    expect(instances).toHaveLength(3);
    expect(instances.every((i) => i.destroy.mock.calls.length === 1)).toBe(true);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([5000, 15000]);
    expect(BACKOFF_MS).toEqual([5000, 15000]);
  });

  it.each([
    ['migration SQL error', errors.syntax],
    ['stale lock', errors.staleLock],
    ['corrupt directory', errors.corrupt],
    ['authentication failure', errors.authFailed],
  ])('does not retry a %s: one attempt, no wait, pool destroyed', async (_label, make) => {
    const failure = make();
    const { promise, sleep, instances } = run([failure, [1, []]]);
    const error = await promise.catch((e) => e);
    expect(error).toBeInstanceOf(StartupMigrationError);
    expect(error.attempts).toBe(1);
    expect(error.cause).toBe(failure);
    expect(sleep).not.toHaveBeenCalled();
    expect(instances).toHaveLength(1);
    expect(instances[0].destroy).toHaveBeenCalledOnce();
  });

  it('a fatal error after a retry still stops at once', async () => {
    const { promise, sleep, instances } = run([errors.connRefused(), errors.duplicateTable()]);
    const error = await promise.catch((e) => e);
    expect(error.attempts).toBe(2);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([5000]);
    expect(instances).toHaveLength(2);
  });

  it('invalid configuration fails before any connection, without the value in the message', async () => {
    const { promise, createKnex } = run([], { env: { DATABASE_URL: 'mysql://u:p@h/db' } });
    const error = await promise.catch((e) => e);
    expect(error.name).toBe('DatabaseConfigError');
    expect(error.message).not.toContain('mysql://');
    expect(createKnex).not.toHaveBeenCalled();
  });

  it('passes the migration-only config (lock_timeout pool) to Knex', async () => {
    const { promise, createKnex } = run([[1, []]]);
    await promise;
    const [config] = createKnex.mock.calls[0];
    expect(config.pool.max).toBe(1);
    expect(typeof config.pool.afterCreate).toBe('function');
    expect(config.migrations.schemaName).toBe('eventos');
  });

  it('never logs the connection string or password', async () => {
    const { promise, logger } = run([errors.connRefused(), errors.authFailed()]);
    await promise.catch(() => {});
    const logged = JSON.stringify([
      logger.log.mock.calls,
      logger.warn.mock.calls,
      logger.error.mock.calls,
    ]);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain('postgresql://');
  });
});

describe('startWithMigrations (exit behaviour)', () => {
  it('starts the server only after migrations succeed', async () => {
    const order = [];
    const ok = await startWithMigrations({
      migrate: async () => order.push('migrate'),
      startServer: async () => order.push('server'),
      exit: () => order.push('exit'),
      logger: quietLogger(),
    });
    expect(ok).toBe(true);
    expect(order).toEqual(['migrate', 'server']);
  });

  it.each([
    [
      'a migration failure',
      new StartupMigrationError('Startup migrations failed (not retried): 42601.'),
    ],
    [
      'a configuration error',
      Object.assign(new Error('Database configuration is invalid: DATABASE_URL is missing.'), {
        name: 'DatabaseConfigError',
      }),
    ],
    [
      'an unexpected error',
      Object.assign(new Error(`connect to ${ENV.DATABASE_URL}`), { code: 'EWEIRD' }),
    ],
  ])('exits 1 without starting the server on %s', async (_label, failure) => {
    const startServer = vi.fn();
    const exit = vi.fn();
    const logger = quietLogger();
    const ok = await startWithMigrations({
      migrate: async () => {
        throw failure;
      },
      startServer,
      exit,
      logger,
    });
    expect(ok).toBe(false);
    expect(exit).toHaveBeenCalledWith(1);
    expect(startServer).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(SECRET);
  });
});
