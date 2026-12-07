import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { createAuth } from './auth/index.js';
import { noDatabase, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../test/support/auth.js';

// The database check is replaced with fakes, so these tests never touch PostgreSQL.
const FAKE_SECRET = 'fakeDbPasswordForTests0001';

const auth = createAuth({ db: noDatabase, config: testAuthConfig() });
const appWith = (options = {}) => createApp({ auth, checkDatabase: vi.fn(), ...options });

afterEach(() => vi.restoreAllMocks());

describe('createApp', () => {
  it('refuses to build an app without the auth runtime', () => {
    expect(() => createApp({ checkDatabase: vi.fn() })).toThrow(/requires the auth runtime/);
  });
});

describe('GET /api/health (liveness)', () => {
  it('returns 200 without checking the database', async () => {
    const checkDatabase = vi.fn();
    const res = await request(appWith({ checkDatabase })).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'eventos-backend' });
    expect(checkDatabase).not.toHaveBeenCalled();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('does not look up a session, even when a cookie is sent', async () => {
    const res = await request(appWith())
      .get('/api/health')
      .set('Cookie', 'eventos_session=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ');
    expect(res.status).toBe(200);
  });
});

describe('GET /api/health/ready (readiness)', () => {
  it('returns 200 when the database answers', async () => {
    const checkDatabase = vi.fn().mockResolvedValue();
    const res = await request(appWith({ checkDatabase })).get('/api/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ready', service: 'eventos-backend' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(checkDatabase).toHaveBeenCalledTimes(1);
  });

  it('returns 503 without leaking error details when the database fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failure = Object.assign(
      new Error(`connect failed for postgres://eventos_app:${FAKE_SECRET}@localhost/eventos_dev`),
      { code: 'ECONNREFUSED' },
    );
    const checkDatabase = vi.fn().mockRejectedValue(failure);
    const res = await request(appWith({ checkDatabase })).get('/api/health/ready');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable', service: 'eventos-backend' });
    expect(res.text).not.toContain(FAKE_SECRET);
    expect(res.text).not.toContain('ECONNREFUSED');
    // The server log gets only the error code, never the message or connection string.
    expect(console.warn).toHaveBeenCalledWith('Readiness check failed (ECONNREFUSED).');
    expect(JSON.stringify(console.warn.mock.calls)).not.toContain(FAKE_SECRET);
  });

  it('returns 503 when the check throws synchronously (e.g. invalid DATABASE_URL)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const checkDatabase = () => {
      throw Object.assign(new Error('Database configuration is invalid'), {
        name: 'DatabaseConfigError',
      });
    };
    const res = await request(appWith({ checkDatabase })).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(console.warn).toHaveBeenCalledWith('Readiness check failed (DatabaseConfigError).');
  });

  it('returns 503 when the database does not answer in time', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const checkDatabase = () => new Promise(() => {}); // never settles
    const res = await request(appWith({ checkDatabase, readinessTimeoutMs: 50 })).get(
      '/api/health/ready',
    );
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unavailable');
  });
});

describe('security headers', () => {
  it('are set on every response', async () => {
    const res = await request(appWith()).get('/api/nope');
    expect(res.headers).toMatchObject({
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      'cross-origin-resource-policy': 'same-origin',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'cache-control': 'no-store',
    });
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('include HSTS in production', async () => {
    const productionAuth = createAuth({
      db: noDatabase,
      config: testAuthConfig({
        NODE_ENV: 'production',
        FRONTEND_ORIGIN: 'https://eventos.example',
      }),
    });
    const res = await request(createApp({ auth: productionAuth })).get('/api/health');
    expect(res.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
  });
});

describe('Origin validation (SEC-03)', () => {
  it.each([
    ['missing', undefined],
    ['"null"', 'null'],
    ['another site', 'https://attacker.example'],
    ['a look-alike port', 'http://localhost:5174'],
    ['a trailing slash', `${TEST_FRONTEND_ORIGIN}/`],
  ])('rejects state-changing requests with a %s Origin', async (_label, origin) => {
    let req = request(appWith()).post('/api/anything').send({});
    if (origin !== undefined) req = req.set('Origin', origin);
    const res = await req;
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'origin_rejected' });
  });

  it('then requires a CSRF token even from the trusted origin', async () => {
    const res = await request(appWith())
      .post('/api/anything')
      .set('Origin', TEST_FRONTEND_ORIGIN)
      .send({});
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'csrf_invalid' });
  });

  it('does not apply to safe methods', async () => {
    const res = await request(appWith()).get('/api/nope').set('Origin', 'https://attacker.example');
    expect(res.status).toBe(404);
  });
});

describe('unknown API routes', () => {
  it('return a JSON 404', async () => {
    const res = await request(appWith()).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });
});
