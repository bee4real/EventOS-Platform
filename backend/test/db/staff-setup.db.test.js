// Integration tests for Stage 5: organiser-created gate staff, one-time setup codes, setup,
// reissue and the organiser CLI's account service (FR-03, ACC-01, ACC-03, D3, D4, A1, A4).
// Runs through the real app against the TEST database. All accounts are synthetic.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { verifyPassword } from '../../src/auth/password.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { normalizeSetupCode, SETUP_CODE_TTL_MS } from '../../src/auth/setup-codes.js';
import { createOrganiserAccount, organiserAccountSchema } from '../../src/users/organisers.js';
import { createUserWithPassword } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, setCookieFor, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const SESSION = 'eventos_session';
const PASSWORD = 'synthetic pass phrase 1';
const STAFF_PASSWORD = 'staff chosen phrase 22';
const CODE_FORMAT = /^([0-9A-HJKMNP-TV-Z]{4}-){4}[0-9A-HJKMNP-TV-Z]{4}$/;

let db;
let app;
let auth;
let clockMs;
const now = () => new Date(clockMs);

beforeAll(() => {
  db = createTestDb();
});
afterAll(() => db.destroy());

beforeEach(() => {
  clockMs = Date.now();
  auth = createAuth({ db: () => db, config: testAuthConfig(), now });
  const loginLimiter = createLoginRateLimiter({ now });
  app = createApp({
    auth,
    routers: createApiRouters({ auth, db: () => db, now, loginLimiter }),
    checkDatabase: vi.fn(),
  });
});

async function call(jar, method, path, { csrf, body } = {}) {
  let req = request(app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (jar.header()) req = req.set('Cookie', jar.header());
  if (csrf) req = req.set('X-CSRF-Token', csrf);
  if (body !== undefined) req = req.send(body);
  return jar.store(await req);
}

async function browser() {
  const jar = new CookieJar();
  jar.csrf = (await call(jar, 'get', '/auth/session')).body.csrfToken;
  return jar;
}

async function post(jar, path, body = {}) {
  const res = await call(jar, 'post', path, { csrf: jar.csrf, body });
  if (res.body?.csrfToken) jar.csrf = res.body.csrfToken;
  return res;
}

async function signedInAs(role) {
  const user = await createUserWithPassword(db, role, PASSWORD);
  const jar = await browser();
  const res = await post(jar, '/auth/login', { email: user.email, password: PASSWORD });
  expect(res.status).toBe(200);
  return { user, jar };
}

const staffInput = (overrides = {}) => ({
  email: `staff.${randomUUID()}@example.test`,
  fullName: 'Synthetic Gate Staff',
  ...overrides,
});

async function createStaff(organiserJar, overrides) {
  const res = await post(organiserJar, '/staff', staffInput(overrides));
  expect(res.status).toBe(201);
  return res.body;
}

const setup = (jar, body) => post(jar, '/auth/setup', body);
const codesFor = (staffId) =>
  db('account_setup_codes').where({ user_id: staffId }).orderBy('created_at');

describe('POST /api/staff: organiser creates a gate-staff account', () => {
  it('creates a pending gate_staff account and shows the setup code once', async () => {
    const { user: organiser, jar } = await signedInAs('organiser');
    const input = staffInput({
      email: `  Staff.${randomUUID()}@Example.TEST `,
      phone: '+254700000002',
    });
    const res = await post(jar, '/staff', input);

    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      staff: {
        id: expect.any(String),
        email: input.email.trim().toLowerCase(),
        fullName: 'Synthetic Gate Staff',
        role: 'gate_staff',
      },
      setupCode: expect.stringMatching(CODE_FORMAT),
      setupCodeExpiresAt: new Date(clockMs + SETUP_CODE_TTL_MS).toISOString(),
    });

    const [code] = await codesFor(res.body.staff.id);
    expect(code).toMatchObject({ created_by: organiser.id, used_at: null, revoked_at: null });
    expect(code.expires_at.getTime() - code.created_at.getTime()).toBe(SETUP_CODE_TTL_MS);
    // Only the keyed hash is stored, never the code itself.
    const canonical = normalizeSetupCode(res.body.setupCode);
    expect(code.code_hash.equals(auth.hashSetupCode(canonical))).toBe(true);
    const dump = (
      await db.raw('SELECT c::text AS row FROM account_setup_codes c WHERE user_id = ?', [
        res.body.staff.id,
      ])
    ).rows[0].row;
    expect(dump).not.toContain(canonical);
    expect(dump).not.toContain(Buffer.from(canonical).toString('hex'));

    // The account cannot log in yet, with any password or with the code itself.
    const staffRow = await db('users').where({ id: res.body.staff.id }).first();
    expect(staffRow.password_hash).toMatch(/^\$argon2id\$/);
    for (const password of [PASSWORD, res.body.setupCode, canonical]) {
      const login = await post(await browser(), '/auth/login', { email: input.email, password });
      expect(login.status).toBe(401);
      expect(login.body).toEqual({ error: 'invalid_credentials' });
    }
  });

  it.each([
    ['anonymous', null, 401, 'unauthenticated'],
    ['an attendee', 'attendee', 403, 'forbidden'],
    ['gate staff', 'gate_staff', 403, 'forbidden'],
  ])('is refused for %s', async (_label, role, status, error) => {
    let jar;
    if (role === 'gate_staff') {
      const { jar: organiserJar } = await signedInAs('organiser');
      const created = await createStaff(organiserJar);
      jar = await browser();
      await setup(jar, {
        email: created.staff.email,
        setupCode: created.setupCode,
        newPassword: STAFF_PASSWORD,
      });
    } else if (role) {
      ({ jar } = await signedInAs(role));
    } else {
      jar = await browser();
    }
    const input = staffInput();
    const res = await post(jar, '/staff', input);
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error });
    expect(await db('users').whereRaw('lower(email) = ?', [input.email])).toHaveLength(0);
  });

  it.each([
    ['a role', { role: 'organiser' }],
    ['a password', { password: PASSWORD }],
    ['a setup code', { setupCode: 'ABCD-ABCD-ABCD-ABCD-ABCD' }],
  ])('rejects a body containing %s', async (_label, extra) => {
    const { jar } = await signedInAs('organiser');
    const res = await post(jar, '/staff', staffInput(extra));
    expect(res.status).toBe(400);
    expect(res.body.issues[0].code).toBe('unrecognized_keys');
  });

  it('returns 409 when the email already belongs to any account (A4)', async () => {
    const { jar } = await signedInAs('organiser');
    const existingStaff = await createStaff(jar);
    const attendee = await createUserWithPassword(db, 'attendee', PASSWORD);
    for (const email of [existingStaff.staff.email.toUpperCase(), attendee.email]) {
      const res = await post(jar, '/staff', staffInput({ email }));
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'email_taken' });
    }
  });

  it('requires the trusted Origin and the session CSRF token', async () => {
    const { jar } = await signedInAs('organiser');
    const noCsrf = await call(jar, 'post', '/staff', { body: staffInput() });
    expect(noCsrf.status).toBe(403);
    const foreign = await request(app)
      .post('/api/staff')
      .set('Origin', 'https://attacker.example')
      .set('Cookie', jar.header())
      .set('X-CSRF-Token', jar.csrf)
      .send(staffInput());
    expect(foreign.status).toBe(403);
    expect(foreign.body).toEqual({ error: 'origin_rejected' });
  });
});

describe('POST /api/auth/setup: gate staff set their own password', () => {
  it('uses the code once, sets the password and signs the staff member in', async () => {
    const { jar: organiserJar } = await signedInAs('organiser');
    const created = await createStaff(organiserJar);
    const staffJar = await browser();
    const res = await setup(staffJar, {
      email: created.staff.email.toUpperCase(),
      setupCode: created.setupCode.toLowerCase().replace(/-/g, ' '), // forgiving input
      newPassword: STAFF_PASSWORD,
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: created.staff, csrfToken: expect.any(String) });
    expect(setCookieFor(res, SESSION)).not.toBeNull();
    expect(res.text).not.toContain(STAFF_PASSWORD);
    expect((await call(staffJar, 'get', '/auth/session')).body.user.role).toBe('gate_staff');

    const [code] = await codesFor(created.staff.id);
    expect(code.used_at).not.toBeNull();
    const { password_hash: hash } = await db('users').where({ id: created.staff.id }).first();
    expect(await verifyPassword(hash, STAFF_PASSWORD)).toBe(true);

    // The staff member can now log in normally; the code cannot be used again.
    const login = await post(await browser(), '/auth/login', {
      email: created.staff.email,
      password: STAFF_PASSWORD,
    });
    expect(login.status).toBe(200);
    const again = await setup(await browser(), {
      email: created.staff.email,
      setupCode: created.setupCode,
      newPassword: 'yet another phrase 333',
    });
    expect(again.status).toBe(401);
    expect(
      await verifyPassword(
        (await db('users').where({ id: created.staff.id }).first()).password_hash,
        STAFF_PASSWORD,
      ),
    ).toBe(true);
  });

  it('fails identically for every kind of invalid attempt, creating no session', async () => {
    const { jar: organiserJar } = await signedInAs('organiser');
    const wrongCode = await createStaff(organiserJar);
    const expired = await createStaff(organiserJar);
    const revoked = await createStaff(organiserJar);
    const inactive = await createStaff(organiserJar);
    await db('users').where({ id: inactive.staff.id }).update({ is_active: false });
    const attendee = await createUserWithPassword(db, 'attendee', PASSWORD);
    const organiser = await createUserWithPassword(db, 'organiser', PASSWORD);
    // Reissue revokes the first code.
    await post(organiserJar, `/staff/${revoked.staff.id}/setup-code`);

    const attempts = [
      [
        'unknown email',
        { email: `nobody.${randomUUID()}@example.test`, setupCode: wrongCode.setupCode },
      ],
      ['wrong code', { email: wrongCode.staff.email, setupCode: revoked.setupCode }],
      ['malformed code', { email: wrongCode.staff.email, setupCode: 'not-a-code' }],
      ['revoked code', { email: revoked.staff.email, setupCode: revoked.setupCode }],
      ['inactive account', { email: inactive.staff.email, setupCode: inactive.setupCode }],
      ['attendee email', { email: attendee.email, setupCode: wrongCode.setupCode }],
      ['organiser email', { email: organiser.email, setupCode: wrongCode.setupCode }],
    ];
    for (const [label, attempt] of attempts) {
      const res = await setup(await browser(), { ...attempt, newPassword: STAFF_PASSWORD });
      expect({
        label,
        status: res.status,
        body: res.body,
        cookie: setCookieFor(res, SESSION),
      }).toEqual({
        label,
        status: 401,
        body: { error: 'invalid_setup_code' },
        cookie: null,
      });
    }

    // Expired: 72 hours after issue.
    clockMs += SETUP_CODE_TTL_MS;
    const late = await setup(await browser(), {
      email: expired.staff.email,
      setupCode: expired.setupCode,
      newPassword: STAFF_PASSWORD,
    });
    expect(late.status).toBe(401);
    expect(late.body).toEqual({ error: 'invalid_setup_code' });

    // Nothing changed: no code used, no passwords set, no sessions, attendee untouched.
    for (const created of [wrongCode, expired, revoked, inactive]) {
      expect((await codesFor(created.staff.id)).every((c) => c.used_at === null)).toBe(true);
      expect(await db('sessions').where({ user_id: created.staff.id })).toHaveLength(0);
    }
    const attendeeRow = await db('users').where({ id: attendee.id }).first();
    expect(await verifyPassword(attendeeRow.password_hash, PASSWORD)).toBe(true);
  });

  it('is rate-limited like login: the 6th attempt is refused even with the right code', async () => {
    const { jar: organiserJar } = await signedInAs('organiser');
    const created = await createStaff(organiserJar);
    const jar = await browser();
    for (let i = 0; i < 5; i += 1) {
      const res = await setup(jar, {
        email: created.staff.email,
        setupCode: 'AAAA-AAAA-AAAA-AAAA-AAAA',
        newPassword: STAFF_PASSWORD,
      });
      expect(res.status).toBe(401);
    }
    const blocked = await setup(jar, {
      email: created.staff.email,
      setupCode: created.setupCode,
      newPassword: STAFF_PASSWORD,
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect((await codesFor(created.staff.id))[0].used_at).toBeNull();
  });

  it('validates input strictly', async () => {
    const jar = await browser();
    for (const body of [
      { email: 'x@example.test', setupCode: 'AAAA', newPassword: 'short' },
      {
        email: 'x@example.test',
        setupCode: 'AAAA',
        newPassword: STAFF_PASSWORD,
        role: 'organiser',
      },
      { email: 'x@example.test', newPassword: STAFF_PASSWORD },
    ]) {
      expect((await setup(jar, body)).status).toBe(400);
    }
  });

  it('lets exactly one of two simultaneous setups with the same code succeed', async () => {
    const { jar: organiserJar } = await signedInAs('organiser');
    const created = await createStaff(organiserJar);
    const [a, b] = await Promise.all([browser(), browser()]);
    const results = await Promise.all(
      [
        [a, 'first phrase choice 1'],
        [b, 'second phrase choice 2'],
      ].map(([jar, newPassword]) =>
        setup(jar, { email: created.staff.email, setupCode: created.setupCode, newPassword }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect((await codesFor(created.staff.id)).filter((c) => c.used_at)).toHaveLength(1);
    expect(await db('sessions').where({ user_id: created.staff.id })).toHaveLength(1);
  });
});

describe('POST /api/staff/:id/setup-code: reissue', () => {
  it('revokes the outstanding code and issues a new one that works', async () => {
    const { jar } = await signedInAs('organiser');
    const created = await createStaff(jar);
    clockMs += 60_000;
    const res = await post(jar, `/staff/${created.staff.id}/setup-code`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      setupCode: expect.stringMatching(CODE_FORMAT),
      setupCodeExpiresAt: new Date(clockMs + SETUP_CODE_TTL_MS).toISOString(),
    });
    expect(res.body.setupCode).not.toBe(created.setupCode);

    const codes = await codesFor(created.staff.id);
    expect(codes).toHaveLength(2);
    expect(codes[0].revoked_at).not.toBeNull();
    expect(codes[1]).toMatchObject({ used_at: null, revoked_at: null });

    const staffJar = await browser();
    const old = await setup(staffJar, {
      email: created.staff.email,
      setupCode: created.setupCode,
      newPassword: STAFF_PASSWORD,
    });
    expect(old.status).toBe(401);
    const fresh = await setup(staffJar, {
      email: created.staff.email,
      setupCode: res.body.setupCode,
      newPassword: STAFF_PASSWORD,
    });
    expect(fresh.status).toBe(200);
  });

  it('replaces an expired code', async () => {
    const { user: organiser, jar: firstJar } = await signedInAs('organiser');
    const created = await createStaff(firstJar);
    clockMs += SETUP_CODE_TTL_MS + 1000;
    // The organiser's own session has expired too (12-hour limit): sign in again.
    const jar = await browser();
    await post(jar, '/auth/login', { email: organiser.email, password: PASSWORD });
    const res = await post(jar, `/staff/${created.staff.id}/setup-code`);
    expect(res.status).toBe(200);
    const fresh = await setup(await browser(), {
      email: created.staff.email,
      setupCode: res.body.setupCode,
      newPassword: STAFF_PASSWORD,
    });
    expect(fresh.status).toBe(200);
  });

  it('returns 409 once setup is complete, and issues nothing', async () => {
    const { jar } = await signedInAs('organiser');
    const created = await createStaff(jar);
    await setup(await browser(), {
      email: created.staff.email,
      setupCode: created.setupCode,
      newPassword: STAFF_PASSWORD,
    });
    const res = await post(jar, `/staff/${created.staff.id}/setup-code`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'setup_already_completed' });
    expect(await codesFor(created.staff.id)).toHaveLength(1);
  });

  it("returns 404 for another organiser's staff, non-staff, unknown and malformed ids", async () => {
    const { jar: owner } = await signedInAs('organiser');
    const { jar: other } = await signedInAs('organiser');
    const created = await createStaff(owner);
    const attendee = await createUserWithPassword(db, 'attendee', PASSWORD);
    for (const [jar, id] of [
      [other, created.staff.id],
      [owner, attendee.id],
      [owner, randomUUID()],
      [owner, 'not-a-uuid'],
      [owner, "1' OR '1'='1"],
    ]) {
      const res = await post(jar, `/staff/${encodeURIComponent(id)}/setup-code`);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'not_found' });
    }
    // The owner's original code is untouched by the other organiser's attempt.
    expect((await codesFor(created.staff.id))[0].revoked_at).toBeNull();
  });

  it('is refused for non-organisers', async () => {
    const { jar: owner } = await signedInAs('organiser');
    const created = await createStaff(owner);
    const { jar: attendeeJar } = await signedInAs('attendee');
    const res = await post(attendeeJar, `/staff/${created.staff.id}/setup-code`);
    expect(res.status).toBe(403);
  });

  it('keeps exactly one outstanding code under concurrent reissues', async () => {
    const { jar } = await signedInAs('organiser');
    const created = await createStaff(jar);
    const results = await Promise.all([
      post(jar, `/staff/${created.staff.id}/setup-code`),
      post(jar, `/staff/${created.staff.id}/setup-code`),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const outstanding = (await codesFor(created.staff.id)).filter(
      (c) => !c.used_at && !c.revoked_at,
    );
    expect(outstanding).toHaveLength(1);
  });
});

describe('organiser account service (CLI, ACC-01, D3)', () => {
  it('creates an organiser who can log in, and rejects duplicates and weak input', async () => {
    const input = organiserAccountSchema.parse({
      email: `  Organiser.${randomUUID()}@Example.TEST `,
      fullName: ' Synthetic Organiser ',
      password: PASSWORD,
    });
    const organiser = await createOrganiserAccount(db, input);
    expect(organiser).toEqual({
      id: expect.any(String),
      email: input.email,
      fullName: 'Synthetic Organiser',
      role: 'organiser',
    });
    const login = await post(await browser(), '/auth/login', {
      email: input.email,
      password: PASSWORD,
    });
    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe('organiser');

    await expect(createOrganiserAccount(db, input)).rejects.toMatchObject({
      status: 409,
      code: 'email_taken',
    });
    for (const bad of [
      { email: input.email, fullName: 'x', password: 'short' },
      { email: 'not-an-email', fullName: 'x', password: PASSWORD },
      { email: input.email, fullName: 'x', password: PASSWORD, role: 'attendee' },
    ]) {
      expect(organiserAccountSchema.safeParse(bad).success).toBe(false);
    }
  });
});
