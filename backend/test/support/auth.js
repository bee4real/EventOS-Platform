// Shared fake authentication settings for tests. The secret is a fixed, obviously fake
// value used only in tests; real values live in the gitignored .env.
import { loadAuthConfig } from '../../src/auth/config.js';

export const TEST_FRONTEND_ORIGIN = 'http://localhost:5173';
export const FAKE_SESSION_SECRET = 'fakeSessionSecretForTestsOnly-0123456789';

export const testAuthConfig = (overrides = {}) =>
  loadAuthConfig({
    NODE_ENV: 'test',
    SESSION_SECRET: FAKE_SESSION_SECRET,
    FRONTEND_ORIGIN: TEST_FRONTEND_ORIGIN,
    ...overrides,
  });

// A database stand-in for tests that must never reach PostgreSQL.
export const noDatabase = () => {
  throw new Error('This test must not use the database');
};

// Minimal cookie jar for Supertest: keeps name -> value, applies Set-Cookie (including
// clears), and lets tests replay an old cookie on purpose.
export class CookieJar {
  constructor(entries = {}) {
    this.cookies = new Map(Object.entries(entries));
  }

  store(res) {
    for (const header of res.headers['set-cookie'] ?? []) {
      const [pair, ...attributes] = header.split(';').map((part) => part.trim());
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      const expires = attributes.find((a) => a.toLowerCase().startsWith('expires='));
      const expired = expires && new Date(expires.slice(8)).getTime() <= Date.now();
      if (value === '' || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  get(name) {
    return this.cookies.get(name);
  }

  header() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  clone() {
    return new CookieJar(Object.fromEntries(this.cookies));
  }
}

// Parses one Set-Cookie header for a given cookie name into { value, attributes }.
export function setCookieFor(res, name) {
  const header = (res.headers['set-cookie'] ?? []).find((h) => h.startsWith(`${name}=`));
  if (!header) return null;
  const [pair, ...attributes] = header.split(';').map((part) => part.trim());
  return {
    value: pair.slice(name.length + 1),
    attributes: attributes.map((a) => a.toLowerCase()),
  };
}
