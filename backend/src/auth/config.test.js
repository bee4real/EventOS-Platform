import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { AuthConfigError, loadAuthConfig } from './config.js';
import { FAKE_SESSION_SECRET, TEST_FRONTEND_ORIGIN } from '../../test/support/auth.js';

const valid = {
  NODE_ENV: 'development',
  SESSION_SECRET: FAKE_SESSION_SECRET,
  FRONTEND_ORIGIN: TEST_FRONTEND_ORIGIN,
};

const errorFor = (env) => {
  try {
    loadAuthConfig(env);
  } catch (error) {
    return error;
  }
  throw new Error('expected loadAuthConfig to throw');
};

describe('loadAuthConfig', () => {
  it('accepts valid settings with safe defaults', () => {
    const config = loadAuthConfig(valid);
    expect(config).toEqual({
      nodeEnv: 'development',
      frontendOrigin: TEST_FRONTEND_ORIGIN,
      trustProxy: 0,
      secureCookies: false,
    });
    expect(config.sessionSecret).toBe(FAKE_SESSION_SECRET);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it('never exposes the secret through serialisation or inspection', () => {
    const config = loadAuthConfig(valid);
    expect(JSON.stringify(config)).not.toContain(FAKE_SESSION_SECRET);
    expect(inspect(config, { showHidden: true, depth: 5 })).not.toContain(FAKE_SESSION_SECRET);
    expect(JSON.stringify({ ...config })).not.toContain(FAKE_SESSION_SECRET);
  });

  it('uses Secure cookies in production and requires an https frontend origin', () => {
    const config = loadAuthConfig({
      ...valid,
      NODE_ENV: 'production',
      FRONTEND_ORIGIN: 'https://eventos.example',
    });
    expect(config.secureCookies).toBe(true);
    expect(errorFor({ ...valid, NODE_ENV: 'production' }).message).toContain(
      'FRONTEND_ORIGIN must use https:// in production',
    );
  });

  it.each([
    [{ SESSION_SECRET: undefined }, 'SESSION_SECRET is missing'],
    [{ SESSION_SECRET: 'too-short-secret' }, 'SESSION_SECRET must be at least 32 characters'],
    [{ SESSION_SECRET: '<generate-a-long-random-value-here>' }, 'SESSION_SECRET contains "<"'],
    [{ SESSION_SECRET: `"${FAKE_SESSION_SECRET}"` }, 'SESSION_SECRET is wrapped in quotes'],
    [{ FRONTEND_ORIGIN: undefined }, 'FRONTEND_ORIGIN is missing'],
    [{ FRONTEND_ORIGIN: 'localhost:5173' }, 'FRONTEND_ORIGIN must start with http'],
    [{ FRONTEND_ORIGIN: 'http://localhost:5173/' }, 'FRONTEND_ORIGIN must be an origin only'],
    [{ FRONTEND_ORIGIN: 'http://localhost:5173/app' }, 'FRONTEND_ORIGIN must be an origin only'],
    [{ TRUST_PROXY: 'true' }, 'TRUST_PROXY must be a whole number'],
    [{ TRUST_PROXY: '-1' }, 'TRUST_PROXY must be a whole number'],
    [{ NODE_ENV: 'staging' }, 'NODE_ENV'],
  ])('rejects %o', (override, message) => {
    const error = errorFor({ ...valid, ...override });
    expect(error).toBeInstanceOf(AuthConfigError);
    expect(error.message).toContain(message);
  });

  it('never repeats a secret value in its error message', () => {
    const almost = 'abc"defghijklmnopqrstuvwxyz0123456789<x>';
    expect(errorFor({ ...valid, SESSION_SECRET: almost }).message).not.toContain(almost);
  });

  it('parses TRUST_PROXY as a hop count', () => {
    expect(loadAuthConfig({ ...valid, TRUST_PROXY: '2' }).trustProxy).toBe(2);
  });
});
