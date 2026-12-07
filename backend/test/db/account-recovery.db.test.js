// Stage 14 phase 2: account recovery through the real app against the TEST database (OPEN-16,
// R1–R4, SEC-08, SEC-09, ST-01, ST-02, ST-04). All data is synthetic.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { createRecoveryService } from '../../src/auth/recovery.service.js';
import { formatSetupCode, generateSetupCode } from '../../src/auth/setup-codes.js';
import { issueRecoveryCode } from '../../src/cli/recovery-code.js';
import { createStaffAssignmentsService } from '../../src/gate/staff-assignments.service.js';
import { createEvent, createUserWithPassword, sleep } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
// The organiser context (req.org) the services expect when an owner acts (FB-14).
const ownerOrg = (id) => ({ organiserId: id, actorId: id, actorRole: 'organiser' });
const NEW_PASSWORD = 'a brand new synthetic phrase';
const CODE_FORMAT = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/;
const GENERIC = { error: 'invalid_recovery_code' };

let db;
let other; // a second pool for concurrency tests
let auth;
let app;

beforeAll(() => {
  db = createTestDb();
  other = createTestDb();
  auth = createAuth({ db: () => db, config: testAuthConfig() });
  app = createApp({
    auth,
    routers: createApiRouters({ auth, db: () => db, loginLimiter: createLoginRateLimiter() }),
    checkDatabase: vi.fn(),
  });
});
afterAll(async () => {
  await db.destroy();
  await other.destroy();
});

async function send(user, method, path, body) {
  let req = request(app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (user.jar.header()) req = req.set('Cookie', user.jar.header());
  if (user.csrf) req = req.set('X-CSRF-Token', user.csrf);
  return user.jar.store(await (body === undefined ? req : req.send(body)));
}

async function visitor() {
  const user = { jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  return user;
}

async function logIn(email, password = PASSWORD) {
  const user = await visitor();
  const res = await send(user, 'post', '/auth/login', { email, password });
  if (res.status === 200) user.csrf = res.body.csrfToken;
  return { user, res };
}

async function signIn(role) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  const { user } = await logIn(account.email);
  return { ...user, id: account.id, email: account.email };
}

// A set-up gate-staff account created by `organiser` (through the real API), assigned to a
// new event of that organiser. Returns { staff, eventId, assignmentId }.
async function staffOf(organiser, { assignTo = organiser } = {}) {
  const email = `staff.${randomUUID()}@example.test`;
  const created = await send(organiser, 'post', '/staff', { email, fullName: 'Synthetic Staff' });
  expect(created.status).toBe(201);
  const setup = await visitor();
  const done = await send(setup, 'post', '/auth/setup', {
    email,
    setupCode: created.body.setupCode,
    newPassword: PASSWORD,
  });
  expect(done.status).toBe(200);
  const eventId = await createEvent(db, assignTo.id, { status: 'published' });
  const assigned = await send(assignTo, 'post', `/organiser/events/${eventId}/staff`, { email });
  expect(assigned.status).toBe(201);
  const staffId = (await db('users').where({ email }).first('id')).id;
  return { staff: { id: staffId, email }, eventId, assignmentId: assigned.body.assignment.id };
}

const issuePath = (eventId, assignmentId) =>
  `/organiser/events/${eventId}/staff/${assignmentId}/recovery-code`;

const reset = async (email, recoveryCode, newPassword = NEW_PASSWORD) => {
  const user = await visitor();
  const res = await send(user, 'post', '/auth/reset', { email, recoveryCode, newPassword });
  return { user, res };
};

describe('organiser-issued codes for gate staff (R1, R2)', () => {
  it('issues a 24-hour code shown once, and revokes the previous one', async () => {
    const organiser = await signIn('organiser');
    const { eventId, assignmentId, staff } = await staffOf(organiser);
    const first = await send(organiser, 'post', issuePath(eventId, assignmentId), {});
    expect(first.status).toBe(201);
    expect(first.body.code).toMatch(CODE_FORMAT);
    expect(Date.parse(first.body.expiresAt) - Date.now()).toBeGreaterThan(23.9 * 3600_000);
    expect(first.headers['cache-control']).toContain('no-store');

    const second = await send(organiser, 'post', issuePath(eventId, assignmentId), {});
    expect(second.status).toBe(201);
    const rows = await db('account_recovery_codes').where({ user_id: staff.id });
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => !r.used_at && !r.revoked_at)).toHaveLength(1);
    expect(rows.every((r) => r.code_hash.length === 32)).toBe(true); // only HMACs stored
    expect((await reset(staff.email, first.body.code)).res.status).toBe(401);
    expect((await reset(staff.email, second.body.code)).res.status).toBe(200);
  });

  it('refuses staff the organiser did not create, or who also work for someone else', async () => {
    const creator = await signIn('organiser');
    const other = await signIn('organiser');
    // Created by `creator`, assigned only to `other`: other did not create it.
    const a = await staffOf(creator, { assignTo: other });
    const notCreator = await send(other, 'post', issuePath(a.eventId, a.assignmentId), {});
    expect(notCreator.status).toBe(409);
    expect(notCreator.body.error).toBe('recovery_not_allowed');
    // Created by `creator`, assigned to creator AND to other: not exclusive.
    const b = await staffOf(creator);
    const elsewhere = await createEvent(db, other.id, { status: 'published' });
    await send(other, 'post', `/organiser/events/${elsewhere}/staff`, { email: b.staff.email });
    const shared = await send(creator, 'post', issuePath(b.eventId, b.assignmentId), {});
    expect(shared.status).toBe(409);
    expect(shared.body.error).toBe('recovery_not_allowed');
  });

  it('points staff who have not finished setup to their setup code', async () => {
    const organiser = await signIn('organiser');
    const email = `pending.${randomUUID()}@example.test`;
    await send(organiser, 'post', '/staff', { email, fullName: 'Pending Staff' });
    const eventId = await createEvent(db, organiser.id, { status: 'published' });
    const assigned = await send(organiser, 'post', `/organiser/events/${eventId}/staff`, { email });
    const res = await send(organiser, 'post', issuePath(eventId, assigned.body.assignment.id), {});
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('staff_setup_incomplete');
  });

  it('is for the event owner only, and only for an active assignment of that event', async () => {
    const organiser = await signIn('organiser');
    const { eventId, assignmentId } = await staffOf(organiser);
    const stranger = await signIn('organiser');
    const attendee = await signIn('attendee');
    expect((await send(stranger, 'post', issuePath(eventId, assignmentId), {})).status).toBe(404);
    expect((await send(attendee, 'post', issuePath(eventId, assignmentId), {})).status).toBe(403);
    const otherEvent = await createEvent(db, organiser.id, { status: 'published' });
    expect((await send(organiser, 'post', issuePath(otherEvent, assignmentId), {})).status).toBe(
      404,
    );
    expect((await send(organiser, 'post', issuePath(eventId, randomUUID()), {})).status).toBe(404);
    expect((await send(organiser, 'post', issuePath(eventId, 'nope'), {})).status).toBe(404);
    expect((await send(organiser, 'post', issuePath(eventId, assignmentId), { x: 1 })).status).toBe(
      400,
    );
    await send(organiser, 'post', `/organiser/events/${eventId}/staff/${assignmentId}/revoke`, {});
    expect((await send(organiser, 'post', issuePath(eventId, assignmentId), {})).status).toBe(404);
  });

  it('handles simultaneous issuing: both succeed in turn and only the later code works', async () => {
    const organiser = await signIn('organiser');
    const { eventId, assignmentId, staff } = await staffOf(organiser);
    const results = await Promise.all([
      send(organiser, 'post', issuePath(eventId, assignmentId), {}),
      send(organiser, 'post', issuePath(eventId, assignmentId), {}),
    ]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    const active = await db('account_recovery_codes')
      .where({ user_id: staff.id })
      .whereNull('used_at')
      .whereNull('revoked_at');
    expect(active).toHaveLength(1);
    const outcomes = [];
    for (const r of results) outcomes.push((await reset(staff.email, r.body.code)).res.status);
    expect(outcomes.sort()).toEqual([200, 401]);
  });
});

describe('POST /auth/reset (R3)', () => {
  async function attendeeWithCode() {
    const account = await createUserWithPassword(db, 'attendee', PASSWORD);
    const recovery = createRecoveryService({ db: () => db, hashCode: auth.hashRecoveryCode });
    const { code } = await recovery.issueByOperator({
      email: account.email,
      operatorLabel: 'Synthetic operator',
    });
    return { account, code };
  }

  it('sets the new password, signs this browser in and every other session out', async () => {
    const { account, code } = await attendeeWithCode();
    const { user: oldSession } = await logIn(account.email);
    expect((await send(oldSession, 'get', '/auth/session')).body.user).not.toBeNull();

    const { user, res } = await reset(
      account.email.toUpperCase(),
      code.toLowerCase().replace(/-/g, ' '),
    );
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: account.id, role: 'attendee' });
    expect((await send(user, 'get', '/auth/session')).body.user.id).toBe(account.id);
    expect((await send(oldSession, 'get', '/auth/session')).body.user).toBeNull();
    expect((await logIn(account.email, PASSWORD)).res.status).toBe(401);
    expect((await logIn(account.email, NEW_PASSWORD)).res.status).toBe(200);
  });

  it('gives the same 401 for every kind of invalid attempt', async () => {
    const cases = [];
    const used = await attendeeWithCode();
    expect((await reset(used.account.email, used.code)).res.status).toBe(200);
    cases.push(['used code', used.account.email, used.code]);

    const revoked = await attendeeWithCode();
    await db('account_recovery_codes')
      .where({ user_id: revoked.account.id })
      .update({ revoked_at: db.raw('now()') });
    cases.push(['revoked code', revoked.account.email, revoked.code]);

    const valid = await attendeeWithCode();
    cases.push(['wrong code', valid.account.email, formatSetupCode(generateSetupCode())]);
    cases.push(['malformed code', valid.account.email, 'not-a-code']);
    cases.push(['unknown email', `nobody.${randomUUID()}@example.test`, valid.code]);
    cases.push(['someone else’s code', (await attendeeWithCode()).account.email, valid.code]);

    const inactive = await attendeeWithCode();
    await db('users').where({ id: inactive.account.id }).update({ is_active: false });
    cases.push(['inactive account', inactive.account.email, inactive.code]);

    // Expired: a fixture with the guard trigger disabled only while it is inserted (see the
    // migration tests); the API never reaches the trigger, because no row matches.
    const expired = await createUserWithPassword(db, 'attendee', PASSWORD);
    const canonical = generateSetupCode();
    await db.transaction(async (trx) => {
      await trx.raw(
        'ALTER TABLE account_recovery_codes DISABLE TRIGGER account_recovery_codes_guard',
      );
      await trx('account_recovery_codes').insert({
        user_id: expired.id,
        user_role: 'attendee',
        issued_by_kind: 'operator',
        operator_label: 'Synthetic operator',
        code_hash: auth.hashRecoveryCode(canonical),
        created_at: trx.raw("now() - interval '2 hours'"),
        expires_at: trx.raw("now() - interval '1 hour'"),
      });
      await trx.raw(
        'ALTER TABLE account_recovery_codes ENABLE TRIGGER account_recovery_codes_guard',
      );
    });
    cases.push(['expired code', expired.email, formatSetupCode(canonical)]);

    // A setup code is hashed with a different key, so it can never pass as a recovery code.
    const organiser = await signIn('organiser');
    const pendingEmail = `pending.${randomUUID()}@example.test`;
    const pending = await send(organiser, 'post', '/staff', { email: pendingEmail, fullName: 'P' });
    cases.push(['setup code', pendingEmail, pending.body.setupCode]);

    for (const [label, email, code] of cases) {
      const { res } = await reset(email, code);
      expect([label, res.status, res.body]).toEqual([label, 401, GENERIC]);
    }
    expect(
      await db('account_recovery_codes').where({ user_id: expired.id }).whereNotNull('used_at'),
    ).toEqual([]);
  });

  it('refuses at redemption when R1 no longer holds (same generic 401)', async () => {
    const organiser = await signIn('organiser');
    const { eventId, assignmentId, staff } = await staffOf(organiser);
    const issued = await send(organiser, 'post', issuePath(eventId, assignmentId), {});
    const other = await signIn('organiser');
    const elsewhere = await createEvent(db, other.id, { status: 'published' });
    await send(other, 'post', `/organiser/events/${elsewhere}/staff`, { email: staff.email });
    const { res } = await reset(staff.email, issued.body.code);
    expect([res.status, res.body]).toEqual([401, GENERIC]);
    expect((await logIn(staff.email, PASSWORD)).res.status).toBe(200); // password unchanged
  });

  it('uses a code once, even when redeemed twice at the same moment', async () => {
    const { account, code } = await attendeeWithCode();
    const [a, b] = await Promise.all([reset(account.email, code), reset(account.email, code)]);
    expect([a.res.status, b.res.status].sort()).toEqual([200, 401]);
  });

  it('shares the login rate limit (SEC-09) and requires CSRF', async () => {
    const { account } = await attendeeWithCode();
    for (let i = 0; i < 5; i += 1) {
      expect((await reset(account.email, formatSetupCode(generateSetupCode()))).res.status).toBe(
        401,
      );
    }
    const limited = (await reset(account.email, formatSetupCode(generateSetupCode()))).res;
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect((await logIn(account.email)).res.status).toBe(429); // same counters as login

    const noCsrf = await request(app)
      .post('/api/auth/reset')
      .set('Origin', TEST_FRONTEND_ORIGIN)
      .send({ email: 'x@example.test', recoveryCode: 'x', newPassword: NEW_PASSWORD });
    expect(noCsrf.status).toBe(403);
  });
});

// Waits until some session on the test database is waiting for a lock.
async function waitForLockWait() {
  for (let i = 0; i < 100; i += 1) {
    const { rows } = await db.raw(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (rows[0].n > 0) return;
    await sleep(50);
  }
  throw new Error('No transaction started waiting for a lock');
}

function held(conn, work) {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let ready;
  const started = new Promise((resolve) => (ready = resolve));
  const done = conn.transaction(async (trx) => {
    const value = await work(trx);
    ready();
    await gate;
    return value;
  });
  return { started, done, commit: () => release() };
}

describe('recovery and staff assignment are serialised on the account (R1)', () => {
  it('a redemption waits for an assignment in progress, then refuses', async () => {
    const organiser = await signIn('organiser');
    const { eventId, assignmentId, staff } = await staffOf(organiser);
    const issued = await send(organiser, 'post', issuePath(eventId, assignmentId), {});
    const otherOrganiser = await createUserWithPassword(db, 'organiser', PASSWORD);
    const elsewhere = await createEvent(db, otherOrganiser.id, { status: 'published' });

    // Another organiser's assignment, as assign() does it: event FOR SHARE, staff FOR SHARE.
    const assignment = held(db, async (trx) => {
      await trx('events').where({ id: elsewhere }).forShare().first('id');
      await trx('users').where({ id: staff.id }).forShare().first('id');
      await trx('event_staff').insert({
        event_id: elsewhere,
        staff_user_id: staff.id,
        assigned_by: otherOrganiser.id,
      });
    });
    await assignment.started;
    const recovery = createRecoveryService({ db: () => other, hashCode: auth.hashRecoveryCode });
    const canonical = issued.body.code.replace(/-/g, '');
    const redemption = other.transaction((trx) =>
      recovery.redeemInTransaction(trx, {
        email: staff.email,
        codeHash: auth.hashRecoveryCode(canonical),
      }),
    );
    await waitForLockWait();
    assignment.commit();
    await assignment.done;
    expect(await redemption).toBeNull(); // R1 re-check sees the new assignment
  });

  it('an assignment waits for a redemption in progress', async () => {
    const organiser = await signIn('organiser');
    const { eventId, assignmentId, staff } = await staffOf(organiser);
    const issued = await send(organiser, 'post', issuePath(eventId, assignmentId), {});
    const recovery = createRecoveryService({ db: () => db, hashCode: auth.hashRecoveryCode });
    const redemption = held(db, (trx) =>
      recovery.redeemInTransaction(trx, {
        email: staff.email,
        codeHash: auth.hashRecoveryCode(issued.body.code.replace(/-/g, '')),
      }),
    );
    await redemption.started;
    const assignments = createStaffAssignmentsService({ db: () => other, auth });
    const secondEvent = await createEvent(db, organiser.id, { status: 'published' });
    const assigning = assignments.assign(secondEvent, ownerOrg(organiser.id), staff.email);
    await waitForLockWait();
    redemption.commit();
    expect(await redemption.done).toMatchObject({ id: staff.id });
    expect(await assigning).toMatchObject({ staff: { id: staff.id } });
  });

  it('parallel assignments of the same staff member do not block each other', async () => {
    const organiser = await signIn('organiser');
    const { staff } = await staffOf(organiser);
    const assignments = createStaffAssignmentsService({ db: () => db, auth });
    const events = [
      await createEvent(db, organiser.id, { status: 'published' }),
      await createEvent(db, organiser.id, { status: 'published' }),
    ];
    const results = await Promise.all(
      events.map((e) => assignments.assign(e, ownerOrg(organiser.id), staff.email)),
    );
    expect(results.map((r) => r.staff.id)).toEqual([staff.id, staff.id]);
  });
});

describe('operator script logic (R2, R4)', () => {
  const run = (answers, databaseName = 'eventos_cli_check') => {
    const lines = [];
    const queue = [...answers];
    return issueRecoveryCode({
      db,
      hashCode: auth.hashRecoveryCode,
      databaseName,
      ask: async () => queue.shift() ?? '',
      print: (line) => lines.push(line),
    }).then((code) => ({ code, lines, out: lines.join('\n') }));
  };

  it('refuses a test database and anything not confirmed as VERIFIED', async () => {
    const account = await createUserWithPassword(db, 'organiser', PASSWORD);
    const refused = await run([account.email, 'Op', 'VERIFIED'], 'eventos_test');
    expect(refused.code).toBe(1);
    expect(refused.out).toContain('refusing');
    const unconfirmed = await run([account.email, 'Op', 'yes']);
    expect(unconfirmed.code).toBe(1);
    expect(await db('account_recovery_codes').where({ user_id: account.id })).toEqual([]);
  });

  it('issues a 1-hour code once, which then resets the password', async () => {
    const account = await createUserWithPassword(db, 'organiser', PASSWORD);
    const result = await run([account.email, 'Synthetic operator', 'VERIFIED']);
    expect(result.code).toBe(0);
    const code = result.lines.map((l) => l.trim()).find((l) => CODE_FORMAT.test(l));
    expect(code).toBeDefined();
    const [row] = await db('account_recovery_codes').where({ user_id: account.id });
    expect(row).toMatchObject({ issued_by_kind: 'operator', operator_label: 'Synthetic operator' });
    expect(row.expires_at - row.created_at).toBe(3600_000);
    expect(result.out).not.toContain(row.code_hash.toString('hex'));
    expect((await reset(account.email, code)).res.status).toBe(200);
  });

  it('explains refusals: inactive accounts and gate staff before setup', async () => {
    const inactive = await createUserWithPassword(db, 'attendee', PASSWORD);
    await db('users').where({ id: inactive.id }).update({ is_active: false });
    expect((await run([inactive.email, 'Op', 'VERIFIED'])).out).toContain('no active account');
    const organiser = await signIn('organiser');
    const email = `pending.${randomUUID()}@example.test`;
    await send(organiser, 'post', '/staff', { email, fullName: 'Pending' });
    expect((await run([email, 'Op', 'VERIFIED'])).out).toContain('not finished setup');
  });
});

describe('hash collisions are retried', () => {
  it('retries once with a fresh code when the hash collides', async () => {
    const first = await createUserWithPassword(db, 'attendee', PASSWORD);
    const second = await createUserWithPassword(db, 'attendee', PASSWORD);
    const fixed = generateSetupCode();
    const sequence = [fixed, fixed, generateSetupCode()];
    const recovery = createRecoveryService({
      db: () => db,
      hashCode: auth.hashRecoveryCode,
      generateCode: () => sequence.shift(),
    });
    await recovery.issueByOperator({ email: first.email, operatorLabel: 'Op' });
    const issued = await recovery.issueByOperator({ email: second.email, operatorLabel: 'Op' });
    expect(issued.code.replace(/-/g, '')).not.toBe(fixed);
  });
});
