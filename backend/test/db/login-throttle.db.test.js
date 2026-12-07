// OPEN-18 (approved 2026-11-15): login throttling behind the Vercel -> Render proxy chain.
// Through the real app with TRUST_PROXY=2 (the expected production value; RUNBOOK.md §6),
// against the TEST database. All accounts are synthetic.
//
// What these tests can and cannot show. Supertest connects from 127.0.0.1, which stands in for
// Render's load balancer (the socket peer Express always trusts). The X-Forwarded-For value is
// what would REACH Express. The chains assume:
//   - Vercel sets X-Forwarded-For to the visitor's IP (documented by Vercel);
//   - Render's load balancer appends the address that connected to it (NOT documented by
//     Render; must be measured after the first deploy, RUNBOOK.md §6).
// They verify how Express and the limiter treat each chain, not the platforms themselves.
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter, LOGIN_WINDOW_MS } from '../../src/auth/rate-limit.js';
import { createUserWithPassword } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
const VERCEL_EDGE = '76.76.21.1'; // documentation-style placeholder addresses throughout
const ATTACKER = '41.0.0.66';

let db;
let app;
let clockMs;
const now = () => new Date(clockMs);

beforeAll(() => {
  db = createTestDb();
});
afterAll(() => db.destroy());

beforeEach(() => {
  clockMs = Date.now();
  const auth = createAuth({ db: () => db, config: testAuthConfig({ TRUST_PROXY: '2' }), now });
  app = createApp({
    auth,
    routers: createApiRouters({
      auth,
      db: () => db,
      now,
      loginLimiter: createLoginRateLimiter({ now }),
    }),
    checkDatabase: vi.fn(),
  });
});

// One request as it reaches Express, with the given X-Forwarded-For (or none).
async function call(jar, method, path, { forwardedFor, body } = {}) {
  let req = request(app)[method](`/api/auth${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (forwardedFor) req = req.set('X-Forwarded-For', forwardedFor);
  if (jar.header()) req = req.set('Cookie', jar.header());
  if (jar.csrf) req = req.set('X-CSRF-Token', jar.csrf);
  const res = jar.store(await (body === undefined ? req : req.send(body)));
  if (res.body?.csrfToken) jar.csrf = res.body.csrfToken;
  return res;
}

async function login(email, password, forwardedFor) {
  const jar = new CookieJar();
  await call(jar, 'get', '/session', { forwardedFor });
  return call(jar, 'post', '/login', { forwardedFor, body: { email, password } });
}

const viaVercel = (visitor) => `${visitor}, ${VERCEL_EDGE}`;
const directForged = (forged) => `${forged}, ${ATTACKER}`;

describe('OPEN-18: direct requests to the backend host', () => {
  it('1. rotating forged X-Forwarded-For addresses are blocked after 20 failures', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    for (let i = 1; i <= 20; i += 1) {
      // A new forged address every time, so the per-IP and email+IP counters never fill.
      const res = await login(user.email, 'wrong guess', directForged(`198.51.100.${i}`));
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'invalid_credentials' });
    }
    // Now refused whatever the address, even with the right password; same generic answer.
    const blocked = await login(user.email, PASSWORD, directForged('198.51.100.200'));
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: 'too_many_attempts' });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    // Other accounts are unaffected, and the block ends with the window.
    const other = await createUserWithPassword(db, 'attendee', PASSWORD);
    expect((await login(other.email, PASSWORD, directForged('198.51.100.201'))).status).toBe(200);
    clockMs += LOGIN_WINDOW_MS;
    expect((await login(user.email, PASSWORD, directForged('198.51.100.202'))).status).toBe(200);
  });

  it('2. without a forged header the caller is its own address: blocked after 5 (email+IP)', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    // Only the load balancer's entry (the real caller), and also no header at all.
    for (const forwardedFor of [ATTACKER, undefined]) {
      clockMs += LOGIN_WINDOW_MS;
      for (let i = 0; i < 5; i += 1) {
        expect((await login(user.email, 'wrong guess', forwardedFor)).status).toBe(401);
      }
      expect((await login(user.email, PASSWORD, forwardedFor)).status).toBe(429);
    }
  });
});

describe('OPEN-18: visitors behind Vercel', () => {
  it('3. two visitors keep separate IP limits but share the per-email limit', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    const visitorA = viaVercel('102.0.0.10');
    const visitorB = viaVercel('102.0.0.20');
    for (let i = 0; i < 5; i += 1) {
      expect((await login(user.email, 'wrong guess', visitorA)).status).toBe(401);
    }
    expect((await login(user.email, PASSWORD, visitorA)).status).toBe(429); // A: email+IP
    // B is a different visitor: not blocked by A's failures...
    for (let i = 0; i < 5; i += 1) {
      expect((await login(user.email, 'wrong guess', visitorB)).status).toBe(401);
    }
    expect((await login(user.email, PASSWORD, visitorB)).status).toBe(429); // B: its own 5
    // ...and A can still sign in to OTHER accounts: the shared Vercel edge is not the key.
    const other = await createUserWithPassword(db, 'attendee', PASSWORD);
    expect((await login(other.email, PASSWORD, visitorA)).status).toBe(200);

    // 10 failures so far; ten more visitors bring the shared per-email count to 20.
    for (let i = 0; i < 10; i += 1) {
      expect((await login(user.email, 'wrong guess', viaVercel(`102.0.1.${i}`))).status).toBe(401);
    }
    expect((await login(user.email, PASSWORD, viaVercel('102.0.9.9'))).status).toBe(429);
  });

  it("4. a forged header through Vercel cannot change the visitor's address", async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    // Vercel documents that it SETS X-Forwarded-For, so a forged value never arrives. In case
    // it were appended instead, Express (trusting exactly 2 hops) still takes the visitor.
    for (let i = 1; i <= 5; i += 1) {
      const chain = `203.0.113.${i}, ${viaVercel('102.0.0.10')}`;
      expect((await login(user.email, 'wrong guess', chain)).status).toBe(401);
    }
    expect(
      (await login(user.email, PASSWORD, `203.0.113.99, ${viaVercel('102.0.0.10')}`)).status,
    ).toBe(429);
    expect((await login(user.email, PASSWORD, viaVercel('102.0.0.10'))).status).toBe(429);
  });
});

describe('OPEN-18: clearing and sharing', () => {
  it('5. a successful sign-in clears the per-email counter', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    for (let i = 1; i <= 19; i += 1) {
      await login(user.email, 'wrong guess', directForged(`198.51.100.${i}`));
    }
    expect((await login(user.email, PASSWORD, directForged('198.51.100.50'))).status).toBe(200);
    for (let i = 51; i <= 69; i += 1) {
      expect((await login(user.email, 'wrong guess', directForged(`198.51.100.${i}`))).status).toBe(
        401,
      );
    }
    // 38 failures in the window, but never 20 since the success.
    expect((await login(user.email, PASSWORD, directForged('198.51.100.70'))).status).toBe(200);
  });

  it('the per-email count is shared with account recovery (one allowance per account)', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    for (let i = 1; i <= 20; i += 1) {
      const jar = new CookieJar();
      const forwardedFor = directForged(`198.51.100.${i}`);
      await call(jar, 'get', '/session', { forwardedFor });
      const res = await call(jar, 'post', '/reset', {
        forwardedFor,
        body: {
          email: user.email,
          recoveryCode: 'ABCD-EFGH-JKMN-PQRS-TVWX',
          newPassword: 'a new synthetic phrase 9',
        },
      });
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'invalid_recovery_code' });
    }
    expect((await login(user.email, PASSWORD, directForged('198.51.100.99'))).status).toBe(429);
  });
});
