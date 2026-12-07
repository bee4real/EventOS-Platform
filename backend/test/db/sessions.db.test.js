// Integration tests for Stage 3: database-backed sessions, cookies, CSRF and Origin checks,
// run through the real app and middleware against the TEST database. The routes under
// /api/test are test-only stand-ins for the login/logout/password routes of later stages;
// they call the same lifecycle functions those routes will use.
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  SESSION_TOUCH_INTERVAL_MS,
} from '../../src/auth/config.js';
import { createAuth } from '../../src/auth/index.js';
import { hashToken, newToken } from '../../src/auth/tokens.js';
import { createUser, markAccountSetUp } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, setCookieFor, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const SESSION = 'eventos_session';
const PRE = 'eventos_pre';
const MINUTE = 60_000;

let db;
let app;
let auth;
let clockMs;
const now = () => new Date(clockMs);
const advance = (ms) => {
  clockMs += ms;
};

function testRouter() {
  const router = express.Router();
  router.get('/csrf', (req, res) => res.json({ csrfToken: auth.issueCsrfToken(req, res) }));
  router.get('/me', (req, res) =>
    req.auth
      ? res.json({ userId: req.auth.userId, role: req.auth.role })
      : res.status(401).json({ error: 'unauthenticated' }),
  );
  router.post('/echo', (req, res) => res.json({ ok: true, userId: req.auth?.userId ?? null }));
  router.post('/login', async (req, res) => {
    const started = await db.transaction((trx) => auth.startSession(req, req.body.userId, { trx }));
    res.json({ csrfToken: auth.applySession(req, res, started) });
  });
  // Starts a session (revoking the presented one) inside a transaction that then fails.
  router.post('/login-then-fail', async (req) => {
    await db.transaction(async (trx) => {
      await auth.startSession(req, req.auth.userId, { trx });
      throw new Error('simulated failure after session insert');
    });
  });
  router.post('/password', async (req, res) => {
    if (!req.auth) return res.status(401).json({ error: 'unauthenticated' });
    const started = await db.transaction((trx) =>
      auth.replaceAllSessions(req.auth.userId, { trx }),
    );
    return res.json({ csrfToken: auth.applySession(req, res, started) });
  });
  router.post('/logout', async (req, res) =>
    res.json({ csrfToken: await auth.endSession(req, res) }),
  );
  return router;
}

beforeAll(() => {
  db = createTestDb();
  auth = createAuth({ db: () => db, config: testAuthConfig(), now });
  app = createApp({ auth, routers: [['/test', testRouter()]], checkDatabase: vi.fn() });
});
afterAll(() => db.destroy());
beforeEach(() => {
  clockMs = Date.now();
});

// Sends a request as a browser holding `jar`, storing any cookies it receives.
async function call(jar, method, path, { csrf, body, origin = TEST_FRONTEND_ORIGIN } = {}) {
  let req = request(app)[method](`/api/test${path}`);
  if (jar.header()) req = req.set('Cookie', jar.header());
  if (origin) req = req.set('Origin', origin);
  if (csrf) req = req.set('X-CSRF-Token', csrf);
  if (body) req = req.send(body);
  return jar.store(await req);
}

async function preAuthToken(jar) {
  return (await call(jar, 'get', '/csrf')).body.csrfToken;
}

// Logs `jar` in as `userId` (from whatever state it is in) and returns the new CSRF token.
async function loginAs(jar, userId, csrf) {
  const token = csrf ?? (await preAuthToken(jar));
  const res = await call(jar, 'post', '/login', { csrf: token, body: { userId } });
  expect(res.status).toBe(200);
  return res.body.csrfToken;
}

const sessionsFor = (userId) => db('sessions').where({ user_id: userId });

const markSetUp = (staffId) => markAccountSetUp(db, staffId);

describe('pre-authentication CSRF state', () => {
  it('is issued as an HttpOnly, SameSite=Lax, Path=/ cookie and binds the token', async () => {
    const jar = new CookieJar();
    const res = await call(jar, 'get', '/csrf');
    const cookie = setCookieFor(res, PRE);
    expect(cookie.attributes).toEqual(
      expect.arrayContaining(['httponly', 'samesite=lax', 'path=/']),
    );
    expect(cookie.attributes).not.toContain('secure'); // development/test over plain HTTP
    expect(res.body.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.body.csrfToken).not.toBe(cookie.value);

    // The same browser keeps its pre-auth state and token.
    expect((await call(jar, 'get', '/csrf')).headers['set-cookie']).toBeUndefined();
    expect(await preAuthToken(jar)).toBe(res.body.csrfToken);
  });

  it('accepts its own token and rejects missing, foreign or tampered tokens', async () => {
    const jar = new CookieJar();
    const token = await preAuthToken(jar);
    const otherToken = await preAuthToken(new CookieJar());

    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect((await call(jar, 'post', '/echo', { csrf: token })).status).toBe(200);
    for (const bad of [undefined, otherToken, tampered, 'x']) {
      const res = await call(jar, 'post', '/echo', { csrf: bad });
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: 'csrf_invalid' });
    }
    // A browser with no pre-auth state cannot pass the check at all.
    expect((await call(new CookieJar(), 'post', '/echo', { csrf: token })).status).toBe(403);
  });

  it('checks the Origin before the CSRF token', async () => {
    const jar = new CookieJar();
    const token = await preAuthToken(jar);
    for (const origin of [null, 'https://attacker.example', 'null']) {
      const res = await call(jar, 'post', '/echo', { csrf: token, origin });
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: 'origin_rejected' });
    }
  });
});

describe('starting a session', () => {
  it('sets a secure-attribute session cookie, ends the pre-auth state and rotates CSRF', async () => {
    const user = await createUser(db, 'attendee');
    const jar = new CookieJar();
    const preToken = await preAuthToken(jar);
    const res = await call(jar, 'post', '/login', { csrf: preToken, body: { userId: user } });

    const cookie = setCookieFor(res, SESSION);
    expect(cookie.attributes).toEqual(
      expect.arrayContaining(['httponly', 'samesite=lax', 'path=/']),
    );
    const expires = cookie.attributes.find((a) => a.startsWith('expires='));
    expect(new Date(expires.slice(8)).getTime()).toBeCloseTo(clockMs + SESSION_ABSOLUTE_MS, -4);
    expect(setCookieFor(res, PRE).value).toBe(''); // pre-auth cookie cleared
    expect(jar.get(PRE)).toBeUndefined();

    const sessionToken = res.body.csrfToken;
    expect(sessionToken).not.toBe(preToken);
    expect((await call(jar, 'post', '/echo', { csrf: preToken })).status).toBe(403);
    const echo = await call(jar, 'post', '/echo', { csrf: sessionToken });
    expect(echo.body).toEqual({ ok: true, userId: user });
    expect((await call(jar, 'get', '/me')).body).toEqual({ userId: user, role: 'attendee' });
  });

  it('stores only the SHA-256 hash of the session token', async () => {
    const user = await createUser(db, 'attendee');
    const jar = new CookieJar();
    await loginAs(jar, user);
    const token = jar.get(SESSION);
    const rows = await sessionsFor(user);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash.equals(hashToken(token))).toBe(true);
    const dump = (await db.raw('SELECT s::text AS row FROM sessions s')).rows
      .map((r) => r.row)
      .join('\n');
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(Buffer.from(token).toString('hex'));
  });

  it("revokes another account's session server-side when the browser logs in again", async () => {
    const first = await createUser(db, 'attendee');
    const second = await createUser(db, 'organiser');
    const jar = new CookieJar();
    const firstCsrf = await loginAs(jar, first);
    const firstCookie = jar.get(SESSION);

    await loginAs(jar, second, firstCsrf);
    expect(await sessionsFor(first)).toHaveLength(0); // deleted, not just un-cookied
    expect(await sessionsFor(second)).toHaveLength(1);
    expect(jar.get(SESSION)).not.toBe(firstCookie);

    const replay = new CookieJar({ [SESSION]: firstCookie });
    const res = await call(replay, 'get', '/me');
    expect(res.status).toBe(401);
    expect(setCookieFor(res, SESSION).value).toBe(''); // the dead cookie is cleared
    expect((await call(jar, 'get', '/me')).body.userId).toBe(second);
  });

  it('prevents session fixation: a planted cookie value is never adopted', async () => {
    const user = await createUser(db, 'attendee');
    const planted = newToken();
    const jar = new CookieJar({ [SESSION]: planted });
    await loginAs(jar, user);
    expect(jar.get(SESSION)).not.toBe(planted);
    const rows = await sessionsFor(user);
    expect(rows[0].token_hash.equals(hashToken(planted))).toBe(false);
  });

  it('sends no cookie and keeps the old session when the transaction rolls back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = await createUser(db, 'attendee');
    const jar = new CookieJar();
    const csrf = await loginAs(jar, user);
    const res = await call(jar, 'post', '/login-then-fail', { csrf });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'internal_error' });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect((await call(jar, 'get', '/me')).body.userId).toBe(user);
    vi.restoreAllMocks();
  });
});

describe('session validation and expiry (D5)', () => {
  it('expires after 2 hours idle', async () => {
    const user = await createUser(db, 'attendee');
    const jar = new CookieJar();
    await loginAs(jar, user);
    advance(SESSION_IDLE_MS - MINUTE);
    expect((await call(jar, 'get', '/me')).status).toBe(200);
    advance(SESSION_IDLE_MS - MINUTE); // still within 2 h of the last activity
    expect((await call(jar, 'get', '/me')).status).toBe(200);
    advance(SESSION_IDLE_MS + 1);
    const res = await call(jar, 'get', '/me');
    expect(res.status).toBe(401);
    expect(jar.get(SESSION)).toBeUndefined();
  });

  it('expires 12 hours after login even when continuously active', async () => {
    const user = await createUser(db, 'attendee');
    const jar = new CookieJar();
    await loginAs(jar, user);
    for (let hour = 1; hour < 12; hour += 1) {
      advance(60 * MINUTE);
      expect((await call(jar, 'get', '/me')).status).toBe(200);
    }
    advance(60 * MINUTE);
    expect((await call(jar, 'get', '/me')).status).toBe(401);
  });

  it('records activity at most once a minute', async () => {
    const user = await createUser(db, 'attendee');
    const jar = new CookieJar();
    await loginAs(jar, user);
    const lastSeen = async () => (await sessionsFor(user).first()).last_seen_at.getTime();
    const loginAt = await lastSeen();
    advance(SESSION_TOUCH_INTERVAL_MS - 1000);
    await call(jar, 'get', '/me');
    expect(await lastSeen()).toBe(loginAt);
    advance(2000);
    await call(jar, 'get', '/me');
    expect(await lastSeen()).toBe(clockMs);
  });

  it('rejects a deactivated user immediately', async () => {
    const user = await createUser(db, 'organiser');
    const jar = new CookieJar();
    await loginAs(jar, user);
    expect((await call(jar, 'get', '/me')).status).toBe(200);
    await db('users').where({ id: user }).update({ is_active: false });
    expect((await call(jar, 'get', '/me')).status).toBe(401);
  });

  it('rejects gate staff whose account setup is not complete', async () => {
    const staff = await createUser(db, 'gate_staff');
    const jar = new CookieJar();
    await loginAs(jar, staff);
    expect((await call(jar, 'get', '/me')).status).toBe(401);

    const ready = await createUser(db, 'gate_staff');
    await markSetUp(ready);
    const readyJar = new CookieJar();
    await loginAs(readyJar, ready);
    expect((await call(readyJar, 'get', '/me')).body).toEqual({
      userId: ready,
      role: 'gate_staff',
    });
  });

  it('treats malformed and unknown cookie values as anonymous without errors', async () => {
    for (const value of ['', 'garbage', `${newToken()}x`, "' OR 1=1 --", newToken()]) {
      const res = await call(new CookieJar({ [SESSION]: value }), 'get', '/me');
      expect(res.status).toBe(401);
    }
  });
});

describe('logout and revocation', () => {
  it('logout deletes the session, clears the cookie and starts a new pre-auth state', async () => {
    const user = await createUser(db, 'attendee');
    const jar = new CookieJar();
    const csrf = await loginAs(jar, user);
    const oldCookie = jar.get(SESSION);

    const res = await call(jar, 'post', '/logout', { csrf });
    expect(res.status).toBe(200);
    expect(setCookieFor(res, SESSION).value).toBe('');
    expect(jar.get(PRE)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await sessionsFor(user)).toHaveLength(0);

    // The old cookie and old CSRF token are dead; the new pre-auth token works.
    expect((await call(new CookieJar({ [SESSION]: oldCookie }), 'get', '/me')).status).toBe(401);
    expect((await call(jar, 'post', '/echo', { csrf })).status).toBe(403);
    expect((await call(jar, 'post', '/echo', { csrf: res.body.csrfToken })).status).toBe(200);
  });

  it('password change revokes every session and issues a fresh one for this browser', async () => {
    const user = await createUser(db, 'attendee');
    const browserA = new CookieJar();
    const browserB = new CookieJar();
    const csrfA = await loginAs(browserA, user);
    const csrfB = await loginAs(browserB, user);
    const oldCookieA = browserA.get(SESSION);
    expect(await sessionsFor(user)).toHaveLength(2);

    const res = await call(browserA, 'post', '/password', { csrf: csrfA });
    expect(res.status).toBe(200);
    const rows = await sessionsFor(user);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash.equals(hashToken(browserA.get(SESSION)))).toBe(true);
    expect(browserA.get(SESSION)).not.toBe(oldCookieA);

    // Current browser: new cookie and new CSRF token work; the old ones do not.
    expect((await call(browserA, 'post', '/echo', { csrf: res.body.csrfToken })).status).toBe(200);
    expect((await call(browserA, 'post', '/echo', { csrf: csrfA })).status).toBe(403);
    const replay = new CookieJar({ [SESSION]: oldCookieA });
    expect((await call(replay, 'get', '/me')).status).toBe(401);
    // Other browser: logged out.
    expect((await call(browserB, 'get', '/me')).status).toBe(401);
    expect((await call(browserB, 'post', '/echo', { csrf: csrfB })).status).toBe(403);
  });

  it('revokeAllSessions ends every session of a user only', async () => {
    const user = await createUser(db, 'organiser');
    const other = await createUser(db, 'organiser');
    const jar = new CookieJar();
    const otherJar = new CookieJar();
    await loginAs(jar, user);
    await loginAs(otherJar, other);
    expect(await auth.revokeAllSessions(user)).toBe(1);
    expect((await call(jar, 'get', '/me')).status).toBe(401);
    expect((await call(otherJar, 'get', '/me')).status).toBe(200);
  });
});

describe('expired-session clean-up', () => {
  it('deletes idle and expired sessions and keeps live ones', async () => {
    const idleUser = await createUser(db, 'attendee');
    const liveUser = await createUser(db, 'attendee');
    const idleJar = new CookieJar();
    await loginAs(idleJar, idleUser);
    advance(SESSION_IDLE_MS + MINUTE);
    const liveJar = new CookieJar();
    await loginAs(liveJar, liveUser);

    expect(await auth.purgeExpiredSessions()).toBeGreaterThanOrEqual(1);
    expect(await sessionsFor(idleUser)).toHaveLength(0);
    expect(await sessionsFor(liveUser)).toHaveLength(1);
  });
});
