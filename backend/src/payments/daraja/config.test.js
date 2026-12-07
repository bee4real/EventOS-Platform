import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { DarajaConfigError, loadDarajaConfig } from './config.js';

// Obviously fake test values; never real credentials.
const validEnv = () => ({
  DARAJA_ENV: 'sandbox',
  DARAJA_CONSUMER_KEY: 'fakeConsumerKeyForTests0001',
  DARAJA_CONSUMER_SECRET: 'fakeConsumerSecretForTests0002',
  DARAJA_SHORTCODE: '174379',
  DARAJA_PASSKEY: 'fakePasskeyForTests0003',
  DARAJA_CALLBACK_URL: 'https://example.test/callback',
});

const SECRET_NAMES = ['DARAJA_CONSUMER_KEY', 'DARAJA_CONSUMER_SECRET', 'DARAJA_PASSKEY'];

function configError(env) {
  try {
    loadDarajaConfig(env);
  } catch (error) {
    return error;
  }
  throw new Error('expected loadDarajaConfig to throw');
}

describe('loadDarajaConfig', () => {
  it('accepts valid sandbox settings and derives the sandbox base URL', () => {
    const config = loadDarajaConfig(validEnv());
    expect(config.environment).toBe('sandbox');
    expect(config.baseUrl).toBe('https://sandbox.safaricom.co.ke');
    expect(config.shortcode).toBe('174379');
    expect(config.consumerKey).toBe('fakeConsumerKeyForTests0001');
  });

  it('keeps secrets out of JSON, object spreads and key listings', () => {
    const env = validEnv();
    const config = loadDarajaConfig(env);
    const serialised = JSON.stringify(config) + JSON.stringify({ ...config }) + Object.keys(config);
    for (const name of SECRET_NAMES) expect(serialised).not.toContain(env[name]);
  });

  // console.log, console.dir({ showHidden: true }) and debuggers all go through util.inspect.
  it('keeps secrets out of util.inspect output, including showHidden', () => {
    const env = validEnv();
    const config = loadDarajaConfig(env);
    const inspected =
      inspect(config) +
      inspect(config, { showHidden: true, getters: false }) +
      inspect(structuredClone(config), { showHidden: true });
    for (const name of SECRET_NAMES) expect(inspected).not.toContain(env[name]);
    expect(config.passkey).toBe(env.DARAJA_PASSKEY); // still readable by code that needs it
  });

  it('is immutable', () => {
    const config = loadDarajaConfig(validEnv());
    expect(Object.isFrozen(config)).toBe(true);
  });

  it.each([
    'DARAJA_ENV',
    'DARAJA_CONSUMER_KEY',
    'DARAJA_CONSUMER_SECRET',
    'DARAJA_SHORTCODE',
    'DARAJA_PASSKEY',
  ])('reports %s when missing', (name) => {
    const env = validEnv();
    delete env[name];
    const error = configError(env);
    expect(error).toBeInstanceOf(DarajaConfigError);
    expect(error.message).toContain(`${name} is missing`);
  });

  // The actual cause of the original OAuth failure: values pasted inside the
  // "<...>" placeholders from .env.example.
  it('rejects values still wrapped in placeholder angle brackets', () => {
    const env = validEnv();
    env.DARAJA_CONSUMER_KEY = `<${env.DARAJA_CONSUMER_KEY}>`;
    env.DARAJA_CONSUMER_SECRET = `<${env.DARAJA_CONSUMER_SECRET}>`;
    const error = configError(env);
    expect(error.message).toContain('DARAJA_CONSUMER_KEY contains "<" or ">"');
    expect(error.message).toContain('DARAJA_CONSUMER_SECRET contains "<" or ">"');
  });

  it('rejects surrounding whitespace and quotes', () => {
    const env = validEnv();
    env.DARAJA_CONSUMER_KEY = ` ${env.DARAJA_CONSUMER_KEY}`;
    env.DARAJA_PASSKEY = `"${env.DARAJA_PASSKEY}"`;
    const error = configError(env);
    expect(error.message).toContain('DARAJA_CONSUMER_KEY has leading or trailing whitespace');
    expect(error.message).toContain('DARAJA_PASSKEY is wrapped in quotes');
  });

  it('allows only the sandbox environment during development', () => {
    const env = validEnv();
    env.DARAJA_ENV = 'production';
    expect(configError(env).message).toContain('DARAJA_ENV must be "sandbox"');
  });

  it('requires a numeric shortcode', () => {
    const env = validEnv();
    env.DARAJA_SHORTCODE = '17437A';
    expect(configError(env).message).toContain('DARAJA_SHORTCODE must contain digits only');
  });

  it('never includes secret values in error messages', () => {
    const env = validEnv();
    env.DARAJA_CONSUMER_KEY = `<${env.DARAJA_CONSUMER_KEY}>`;
    env.DARAJA_CONSUMER_SECRET = ` ${env.DARAJA_CONSUMER_SECRET}`;
    env.DARAJA_PASSKEY = `'${env.DARAJA_PASSKEY}'`;
    const { message } = configError(env);
    for (const name of SECRET_NAMES) expect(message).not.toContain(validEnv()[name]);
  });
});
