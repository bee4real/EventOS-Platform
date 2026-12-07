// Integration tests for Stage 4: /api/auth registration, login, logout, password change and
// session status, through the real app against the TEST database (FR-01, FR-02, ST-01, ST-04).
// Every account here is synthetic.
import { randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter, LOGIN_WINDOW_MS } from '../../src/auth/rate-limit.js';
import { hashToken } from '../../src/auth/tokens.js';
import { createUserWithPassword, markAccountSetUp } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, setCookieFor, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const SESSION = 'eventos_session';
const PASSWORD = 'synthetic pass phrase 1';
const NEW_PASSWORD = 'another synthetic phrase 2';

let db;
let app;
let clockMs;
const now = () => new Date(clockMs);

beforeAll(() => {
  db = createTestDb();
});
afterAll(() => db.destroy());

// A fresh app per test: its own rate limiter and clock.
beforeEach(() => {
  clockMs = Date.now();
  const auth = createAuth({ db: () => db, config: testAuthConfig(), now });
  const loginLimiter = createLoginRateLimiter({ now });
  app = createApp({
    auth,
    routers: createApiRouters({ auth, db: () => db, now, loginLimiter }),
    checkDatabase: vi.fn(),
  });
});

async function call(jar, method, path, { csrf, body } = {}) {
  let req = request(app)[method](`/api/auth${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (jar.header()) req = req.set('Cookie', jar.header());
  if (csrf) req = req.set('X-CSRF-Token', csrf);
  if (body !== undefined) req = req.send(body);
  return jar.store(await req);
}

// A browser that has fetched its session status (and so holds a CSRF token).
async function browser() {
  const jar = new CookieJar();
  jar.csrf = (await call(jar, 'get', '/session')).body.csrfToken;
  return jar;
}

async function post(jar, path, body) {
  const res = await call(jar, 'post', path, { csrf: jar.csrf, body });
  if (res.body?.csrfToken) jar.csrf = res.body.csrfToken;
  return res;
}

const newEmail = () => `attendee.${randomUUID()}@example.test`;
const registration = (overrides = {}) => ({
  email: newEmail(),
  password: PASSWORD,
  fullName: 'Synthetic Attendee',
  ...overrides,
});
const usersWithEmail = (email) => db('users').whereRaw('lower(email) = lower(?)', [email]);
const sessionsFor = (userId) => db('sessions').where({ user_id: userId });

// Response bodies must never carry credentials or their derivatives.
function expectNoSecrets(res, ...secrets) {
  expect(res.text).not.toMatch(/argon2|password_?hash|token_?hash/i);
  for (const secret of secrets) expect(res.text).not.toContain(secret);
}

describe('GET /api/auth/session', () => {
  it('returns null and a pre-auth CSRF token for an anonymous browser', async () => {
    const jar = new CookieJar();
    const res = await call(jar, 'get', '/session');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: null, csrfToken: expect.stringMatching(/^[\w-]{43}$/) });
    expect(jar.get('eventos_pre')).toBeDefined();
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('returns the signed-in user and a session-bound CSRF token', async () => {
    const jar = await browser();
    const reg = await post(jar, '/register', registration());
    const res = await call(jar, 'get', '/session');
    expect(res.body.user).toEqual(reg.body.user);
    expect(res.body.csrfToken).toBe(reg.body.csrfToken);
    expect(Object.keys(res.body.user).sort()).toEqual(['email', 'fullName', 'id', 'role']);
    expectNoSecrets(res, PASSWORD, jar.get(SESSION));
  });
});

describe('POST /api/auth/register (FR-01)', () => {
  it('creates an attendee, signs them in and stores only an Argon2id hash', async () => {
    const jar = await browser();
    const input = registration({
      email: `  Mixed.${randomUUID()}@Example.TEST `,
      phone: '+254700000001',
    });
    const res = await post(jar, '/register', input);

    expect(res.status).toBe(201);
    expect(res.body.user).toEqual({
      id: expect.any(String),
      email: input.email.trim().toLowerCase(),
      fullName: 'Synthetic Attendee',
      role: 'attendee',
    });
    expect(setCookieFor(res, SESSION).attributes).toEqual(
      expect.arrayContaining(['httponly', 'samesite=lax', 'path=/']),
    );
    expectNoSecrets(res, PASSWORD);

    const [row] = await usersWithEmail(input.email.trim());
    expect(row.role).toBe('attendee');
    expect(row.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,p=1,t=2\$/);
    expect(row.password_hash).not.toContain(PASSWORD);
    expect(await sessionsFor(row.id)).toHaveLength(1);
  });

  it.each([
    ['role: organiser', { role: 'organiser' }],
    ['role: gate_staff', { role: 'gate_staff' }],
    ['role: attendee (any role field)', { role: 'attendee' }],
    ['isActive', { isActive: false }],
    ['id', { id: randomUUID() }],
  ])('rejects a body containing %s and creates nothing', async (_label, extra) => {
    const jar = await browser();
    const input = registration(extra);
    const res = await post(jar, '/register', input);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('validation_failed');
    expect(res.body.issues[0]).toMatchObject({ code: 'unrecognized_keys' });
    expect(await usersWithEmail(input.email)).toHaveLength(0);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it.each([
    ['a short password', { password: 'x'.repeat(11) }],
    ['a long password', { password: 'x'.repeat(129) }],
    ['an invalid email', { email: 'not-an-email' }],
    ['a blank name', { fullName: '  ' }],
    ['an invalid phone', { phone: '12345' }],
  ])('rejects %s without echoing input', async (_label, change) => {
    const jar = await browser();
    const res = await post(jar, '/register', registration(change));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('validation_failed');
    if (change.password) expect(res.text).not.toContain(change.password);
  });

  it('rejects malformed JSON and non-JSON bodies', async () => {
    const jar = await browser();
    const bad = await request(app)
      .post('/api/auth/register')
      .set('Origin', TEST_FRONTEND_ORIGIN)
      .set('Cookie', jar.header())
      .set('X-CSRF-Token', jar.csrf)
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'invalid_json' });
    const form = await request(app)
      .post('/api/auth/register')
      .set('Origin', TEST_FRONTEND_ORIGIN)
      .set('Cookie', jar.header())
      .set('X-CSRF-Token', jar.csrf)
      .type('form')
      .send({ email: newEmail(), password: PASSWORD, fullName: 'x' });
    expect(form.status).toBe(400);
  });

  it('returns 409 for an existing email in any casing (accepted disclosure, A5)', async () => {
    const email = newEmail();
    await post(await browser(), '/register', registration({ email }));
    const res = await post(
      await browser(),
      '/register',
      registration({ email: email.toUpperCase() }),
    );
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'email_taken' });
    expect(await usersWithEmail(email)).toHaveLength(1);
  });

  it('stores injection-style input as plain text (ST-04)', async () => {
    const jar = await browser();
    const fullName = "Robert'); DROP TABLE users; --";
    const res = await post(jar, '/register', registration({ fullName }));
    expect(res.status).toBe(201);
    expect(res.body.user.fullName).toBe(fullName);
    expect(await db('users').count('* as n').first()).toBeDefined(); // table still exists
  });

  it('requires the trusted Origin and a CSRF token', async () => {
    const jar = await browser();
    const noCsrf = await call(jar, 'post', '/register', { body: registration() });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body).toEqual({ error: 'csrf_invalid' });
    const foreign = await request(app)
      .post('/api/auth/register')
      .set('Origin', 'https://attacker.example')
      .set('Cookie', jar.header())
      .set('X-CSRF-Token', jar.csrf)
      .send(registration());
    expect(foreign.status).toBe(403);
    expect(foreign.body).toEqual({ error: 'origin_rejected' });
  });
});

describe('POST /api/auth/login (FR-01, ST-01)', () => {
  it.each(['attendee', 'organiser', 'gate_staff'])('signs in a %s', async (role) => {
    const user = await createUserWithPassword(db, role, PASSWORD);
    if (role === 'gate_staff') await markAccountSetUp(db, user.id);
    const jar = await browser();
    const res = await post(jar, '/login', { email: user.email.toUpperCase(), password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({
      id: user.id,
      email: user.email,
      fullName: `Test ${role}`,
      role,
    });
    expectNoSecrets(res, PASSWORD, jar.get(SESSION));
    expect((await call(jar, 'get', '/session')).body.user.role).toBe(role);
  });

  it('gives the same 401 for unknown email, wrong password, inactive and unset-up accounts', async () => {
    const wrong = await createUserWithPassword(db, 'attendee', PASSWORD);
    const inactive = await createUserWithPassword(db, 'organiser', PASSWORD);
    await db('users').where({ id: inactive.id }).update({ is_active: false });
    const pending = await createUserWithPassword(db, 'gate_staff', PASSWORD);

    const attempts = [
      { email: newEmail(), password: PASSWORD },
      { email: wrong.email, password: `${PASSWORD}x` },
      { email: inactive.email, password: PASSWORD },
      { email: pending.email, password: PASSWORD },
    ];
    const responses = [];
    for (const attempt of attempts) {
      const res = await post(await browser(), '/login', attempt);
      responses.push({ status: res.status, body: res.body, cookie: setCookieFor(res, SESSION) });
    }
    for (const response of responses) {
      expect(response).toEqual({
        status: 401,
        body: { error: 'invalid_credentials' },
        cookie: null,
      });
    }
    // ST-01: no session was created for any of them.
    for (const user of [wrong, inactive, pending])
      expect(await sessionsFor(user.id)).toHaveLength(0);
  });

  it("revokes the browser's existing session for another account", async () => {
    const first = await createUserWithPassword(db, 'attendee', PASSWORD);
    const second = await createUserWithPassword(db, 'organiser', PASSWORD);
    const jar = await browser();
    await post(jar, '/login', { email: first.email, password: PASSWORD });
    const firstCookie = jar.get(SESSION);
    await post(jar, '/login', { email: second.email, password: PASSWORD });

    expect(await sessionsFor(first.id)).toHaveLength(0);
    const replay = await call(new CookieJar({ [SESSION]: firstCookie }), 'get', '/session');
    expect(replay.body.user).toBeNull();
    expect((await call(jar, 'get', '/session')).body.user.id).toBe(second.id);
  });

  it('upgrades an outdated password hash after a successful login', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    const weak = await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 8192 });
    await db('users').where({ id: user.id }).update({ password_hash: weak });
    const res = await post(await browser(), '/login', { email: user.email, password: PASSWORD });
    expect(res.status).toBe(200);
    const { password_hash: stored } = await db('users').where({ id: user.id }).first();
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=19456,p=1,t=2\$/);
  });

  it('rejects unexpected fields', async () => {
    const res = await post(await browser(), '/login', {
      email: newEmail(),
      password: PASSWORD,
      role: 'organiser',
    });
    expect(res.status).toBe(400);
  });
});

describe('login rate limiting (D6)', () => {
  it('blocks the 6th attempt for an email+IP, even with the right password', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    const jar = await browser();
    for (let i = 0; i < 5; i += 1) {
      expect((await post(jar, '/login', { email: user.email, password: 'wrong' })).status).toBe(
        401,
      );
    }
    const blocked = await post(jar, '/login', { email: user.email, password: PASSWORD });
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: 'too_many_attempts' });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(setCookieFor(blocked, SESSION)).toBeNull();

    // Another account from the same IP is unaffected; the window then expires.
    const other = await createUserWithPassword(db, 'attendee', PASSWORD);
    expect((await post(jar, '/login', { email: other.email, password: PASSWORD })).status).toBe(
      200,
    );
    clockMs += LOGIN_WINDOW_MS;
    expect((await post(jar, '/login', { email: user.email, password: PASSWORD })).status).toBe(200);
  });

  it('blocks an IP after 50 failures across different emails', async () => {
    const jar = await browser();
    for (let i = 0; i < 50; i += 1) {
      await post(jar, '/login', { email: newEmail(), password: 'wrong' });
    }
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    const res = await post(jar, '/login', { email: user.email, password: PASSWORD });
    expect(res.status).toBe(429);
  });
});

describe('POST /api/auth/logout', () => {
  it('deletes the session server-side and returns a fresh pre-auth CSRF token', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    const jar = await browser();
    await post(jar, '/login', { email: user.email, password: PASSWORD });
    const oldCookie = jar.get(SESSION);
    const oldCsrf = jar.csrf;

    const res = await post(jar, '/logout', {});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ csrfToken: expect.stringMatching(/^[\w-]{43}$/) });
    expect(await sessionsFor(user.id)).toHaveLength(0);
    expect(jar.get(SESSION)).toBeUndefined();

    const replay = await call(new CookieJar({ [SESSION]: oldCookie }), 'get', '/session');
    expect(replay.body.user).toBeNull();
    expect((await call(jar, 'post', '/logout', { csrf: oldCsrf, body: {} })).status).toBe(403);
  });

  it('is safe to call without a session', async () => {
    expect((await post(await browser(), '/logout', {})).status).toBe(200);
  });
});

describe('POST /api/auth/password', () => {
  async function signedIn(user) {
    const jar = await browser();
    await post(jar, '/login', { email: user.email, password: PASSWORD });
    return jar;
  }

  it('requires a signed-in user', async () => {
    const res = await post(await browser(), '/password', {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'unauthenticated' });
  });

  it('revokes all sessions, keeps this browser signed in and swaps the password', async () => {
    const user = await createUserWithPassword(db, 'organiser', PASSWORD);
    const browserA = await signedIn(user);
    const browserB = await signedIn(user);
    const oldCookieA = browserA.get(SESSION);
    const oldCsrfA = browserA.csrf;

    const res = await post(browserA, '/password', {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    expect(res.status).toBe(200);
    expectNoSecrets(res, PASSWORD, NEW_PASSWORD);

    // Exactly one session remains: this browser's new one.
    const rows = await sessionsFor(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash.equals(hashToken(browserA.get(SESSION)))).toBe(true);
    expect(browserA.get(SESSION)).not.toBe(oldCookieA);
    expect(browserA.csrf).not.toBe(oldCsrfA);
    expect((await call(browserA, 'get', '/session')).body.user.id).toBe(user.id);

    // The other browser and the old cookie are signed out.
    expect((await call(browserB, 'get', '/session')).body.user).toBeNull();
    const replay = await call(new CookieJar({ [SESSION]: oldCookieA }), 'get', '/session');
    expect(replay.body.user).toBeNull();

    // Only the new password works.
    expect(
      (await post(await browser(), '/login', { email: user.email, password: PASSWORD })).status,
    ).toBe(401);
    expect(
      (await post(await browser(), '/login', { email: user.email, password: NEW_PASSWORD })).status,
    ).toBe(200);
  });

  it('rejects a wrong current password without touching any session', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    const jar = await signedIn(user);
    const res = await post(jar, '/password', {
      currentPassword: 'not the password',
      newPassword: NEW_PASSWORD,
    });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'invalid_current_password' });
    expect(await sessionsFor(user.id)).toHaveLength(1);
    expect((await call(jar, 'get', '/session')).body.user.id).toBe(user.id);
  });

  it('rate-limits wrong current passwords', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    const jar = await signedIn(user);
    for (let i = 0; i < 5; i += 1) {
      await post(jar, '/password', { currentPassword: 'wrong', newPassword: NEW_PASSWORD });
    }
    const res = await post(jar, '/password', {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    expect(res.status).toBe(429);
  });

  it('validates the new password', async () => {
    const user = await createUserWithPassword(db, 'attendee', PASSWORD);
    const jar = await signedIn(user);
    for (const newPassword of [PASSWORD, 'short', 'x'.repeat(129)]) {
      const res = await post(jar, '/password', { currentPassword: PASSWORD, newPassword });
      expect(res.status).toBe(400);
    }
  });
});
