import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { DatabaseConfigError, loadDatabaseConfig } from './config.js';

// Obviously fake values; never real credentials. No test connects to a database.
const FAKE_PASSWORD = 'fakeDbPasswordForTests0001';
const FAKE_URL = `postgres://eventos_app:${FAKE_PASSWORD}@localhost:5432/eventos_dev`;

function configError(env, name) {
  try {
    loadDatabaseConfig(env, name);
  } catch (error) {
    return error;
  }
  throw new Error('expected loadDatabaseConfig to throw');
}

describe('loadDatabaseConfig', () => {
  it('accepts a valid PostgreSQL URL and exposes only non-secret details', () => {
    const config = loadDatabaseConfig({ DATABASE_URL: FAKE_URL });
    expect({ ...config }).toEqual({
      host: 'localhost',
      port: 5432,
      database: 'eventos_dev',
      user: 'eventos_app',
    });
    expect(config.connectionString).toBe(FAKE_URL);
  });

  it('accepts postgresql:// and defaults the port to 5432', () => {
    const config = loadDatabaseConfig({
      DATABASE_URL: `postgresql://eventos_app:${FAKE_PASSWORD}@db.example.test/eventos_dev`,
    });
    expect(config.port).toBe(5432);
    expect(config.host).toBe('db.example.test');
  });

  it('reads a differently named variable when asked', () => {
    const config = loadDatabaseConfig(
      { ANALYTICS_DATABASE_URL: FAKE_URL },
      'ANALYTICS_DATABASE_URL',
    );
    expect(config.database).toBe('eventos_dev');
  });

  it('keeps the connection string out of JSON, spreads, keys and util.inspect', () => {
    const config = loadDatabaseConfig({ DATABASE_URL: FAKE_URL });
    const output =
      JSON.stringify(config) +
      JSON.stringify({ ...config }) +
      Object.keys(config).join() +
      inspect(config) +
      inspect(config, { showHidden: true }) +
      inspect(structuredClone(config), { showHidden: true });
    expect(output).not.toContain(FAKE_PASSWORD);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it.each([
    ['missing', {}, 'DATABASE_URL is missing.'],
    ['empty', { DATABASE_URL: '' }, 'DATABASE_URL is missing.'],
  ])('reports a %s value and nothing else', (_label, env, expected) => {
    const error = configError(env);
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error.message).toBe(`Database configuration is invalid: ${expected}`);
  });

  it.each([
    [
      'template placeholder',
      'postgres://<user>:<password>@localhost:5432/<database>',
      'contains "<" or ">"',
    ],
    ['surrounding spaces', ` ${FAKE_URL} `, 'has leading or trailing whitespace'],
    ['quotes', `"${FAKE_URL}"`, 'is wrapped in quotes'],
    ['not a URL', 'eventos_dev', 'is not a valid URL'],
    [
      'wrong scheme',
      `mysql://eventos_app:${FAKE_PASSWORD}@localhost/eventos_dev`,
      'must start with postgres://',
    ],
    [
      'no database',
      `postgres://eventos_app:${FAKE_PASSWORD}@localhost:5432`,
      'must name a database',
    ],
  ])('rejects %s', (_label, value, expected) => {
    expect(configError({ DATABASE_URL: value }).message).toContain(expected);
  });

  it('never includes the connection string or password in error messages', () => {
    for (const value of [` ${FAKE_URL}`, `"${FAKE_URL}"`, `mysql://u:${FAKE_PASSWORD}@h/db`]) {
      const { message } = configError({ DATABASE_URL: value });
      expect(message).not.toContain(FAKE_PASSWORD);
      expect(message).not.toContain('localhost');
    }
  });
});
