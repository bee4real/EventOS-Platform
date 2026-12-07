// Stage 11: gate-staff assignment, revocation (ACC-03, D1) and QR check-in (QR-01 to QR-05,
// ST-02, ST-03), through the real app against the TEST database. All data is synthetic.
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import {
  createConfirmedOrder,
  createEvent,
  createTicketType,
  createUser,
  createUserWithPassword,
  markAccountSetUp,
} from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
let db;
let app;

beforeAll(() => {
  db = createTestDb();
  const auth = createAuth({ db: () => db, config: testAuthConfig() });
  app = createApp({
    auth,
    routers: createApiRouters({ auth, db: () => db, loginLimiter: createLoginRateLimiter() }),
    checkDatabase: vi.fn(),
  });
});
afterAll(() => db.destroy());

async function send(user, method, path, body) {
  let req = request(app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (user.jar.header()) req = req.set('Cookie', user.jar.header());
  if (user.csrf) req = req.set('X-CSRF-Token', user.csrf);
  return user.jar.store(await (body === undefined ? req : req.send(body)));
}

async function logIn(account) {
  const user = { id: account.id, email: account.email, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email: account.email, password: PASSWORD });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

async function newStaffAccount({ setUp = true } = {}) {
  const account = await createUserWithPassword(db, 'gate_staff', PASSWORD);
  if (setUp) await markAccountSetUp(db, account.id);
  return account;
}

const signIn = async (role) => logIn(await createUserWithPassword(db, role, PASSWORD));

// A published event owned by `organiser`, with a free public ticket type.
async function publishedEvent(organiser) {
  const eventId = await createEvent(db, organiser.id, { capacity: 500, status: 'published' });
  const type = await createTicketType(db, eventId, { name: 'General', priceKes: 0, total: 200 });
  return { eventId, type };
}

// Issues one valid ticket (a free claim by a fresh attendee) and returns { id, qr_token }.
async function issueTicket({ type }) {
  const buyerId = await createUser(db, 'attendee');
  const { tickets } = await createConfirmedOrder(db, {
    kind: 'free_claim',
    buyerId,
    ticketType: type,
  });
  return tickets[0];
}

const staffPath = (eventId) => `/organiser/events/${eventId}/staff`;
const scanPath = (eventId) => `/gate/events/${eventId}/scans`;
const scan = (user, eventId, token, entranceLabel = 'Main gate') =>
  send(user, 'post', scanPath(eventId), { token, entranceLabel });
const sha = (value) => createHash('sha256').update(value).digest('hex');

// An organiser with a published event and an assigned, signed-in staff member.
async function gateSetup() {
  const organiser = await signIn('organiser');
  const event = await publishedEvent(organiser);
  const account = await newStaffAccount();
  const assigned = await send(organiser, 'post', staffPath(event.eventId), {
    email: account.email,
  });
  expect(assigned.status).toBe(201);
  const staff = await logIn(account);
  return { organiser, event, staff, assignment: assigned.body.assignment };
}

describe('organiser staff assignment (FR-03, ACC-03, D5)', () => {
  it('assigns an active gate-staff account by email, in any casing', async () => {
    const organiser = await signIn('organiser');
    const event = await publishedEvent(organiser);
    const account = await newStaffAccount();
    const res = await send(organiser, 'post', staffPath(event.eventId), {
      email: account.email.toUpperCase(),
    });
    expect(res.status).toBe(201);
    expect(res.body.assignment).toMatchObject({
      staff: { id: account.id, email: account.email, setupComplete: true, isActive: true },
      revokedAt: null,
      active: true,
    });
    const list = await send(organiser, 'get', staffPath(event.eventId));
    expect(list.body.assignments).toHaveLength(1);
  });

  it('assigns accounts still awaiting setup', async () => {
    const organiser = await signIn('organiser');
    const event = await publishedEvent(organiser);
    const pending = await newStaffAccount({ setUp: false });
    const res = await send(organiser, 'post', staffPath(event.eventId), { email: pending.email });
    expect(res.status).toBe(201);
    expect(res.body.assignment.staff.setupComplete).toBe(false);
  });

  it('refuses duplicates, unknown emails, non-staff and inactive accounts', async () => {
    const organiser = await signIn('organiser');
    const event = await publishedEvent(organiser);
    const account = await newStaffAccount();
    await send(organiser, 'post', staffPath(event.eventId), { email: account.email });
    const dup = await send(organiser, 'post', staffPath(event.eventId), { email: account.email });
    expect(dup.body).toEqual({ error: 'already_assigned' });

    const attendee = await createUserWithPassword(db, 'attendee', PASSWORD);
    const inactive = await newStaffAccount();
    await db('users').where({ id: inactive.id }).update({ is_active: false });
    for (const email of [`nobody.${randomUUID()}@example.test`, attendee.email, inactive.email]) {
      const res = await send(organiser, 'post', staffPath(event.eventId), { email });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'staff_not_found' });
    }
    const bad = await send(organiser, 'post', staffPath(event.eventId), {
      email: 'x',
      role: 'organiser',
    });
    expect(bad.status).toBe(400);
  });

  it('refuses assignments for completed or cancelled events', async () => {
    const organiser = await signIn('organiser');
    const account = await newStaffAccount();
    for (const status of ['completed', 'cancelled']) {
      const eventId = await createEvent(db, organiser.id, { status });
      const res = await send(organiser, 'post', staffPath(eventId), { email: account.email });
      expect(res.body).toEqual({ error: 'event_not_assignable' });
    }
  });

  it('keeps staff management to the event’s organiser (SEC-05)', async () => {
    const { event, assignment } = await gateSetup();
    const stranger = await signIn('organiser');
    const attendee = await signIn('attendee');
    const staffUser = await logIn(await newStaffAccount());
    for (const [user, status] of [
      [stranger, 404],
      [attendee, 403],
      [staffUser, 403],
    ]) {
      expect((await send(user, 'get', staffPath(event.eventId))).status).toBe(status);
      expect(
        (await send(user, 'post', `${staffPath(event.eventId)}/${assignment.id}/revoke`, {}))
          .status,
      ).toBe(status);
    }
    expect((await request(app).get(`/api${staffPath(event.eventId)}`)).status).toBe(401);
  });
});

describe('revoking an assignment (ACC-03, D1)', () => {
  it('ends access to the event and every session of the staff member', async () => {
    const { organiser, event, staff, assignment } = await gateSetup();
    // A second browser session, and a second assignment with another organiser.
    const secondBrowser = await logIn({ id: staff.id, email: staff.email });
    const otherOrganiser = await signIn('organiser');
    const otherEvent = await publishedEvent(otherOrganiser);
    await send(otherOrganiser, 'post', staffPath(otherEvent.eventId), { email: staff.email });
    expect(await db('sessions').where({ user_id: staff.id })).toHaveLength(2);

    const res = await send(
      organiser,
      'post',
      `${staffPath(event.eventId)}/${assignment.id}/revoke`,
      {},
    );
    expect(res.status).toBe(200);
    expect(res.body.assignment).toMatchObject({ active: false, revokedAt: expect.any(String) });
    expect(await db('sessions').where({ user_id: staff.id })).toHaveLength(0);
    for (const browser of [staff, secondBrowser]) {
      expect((await send(browser, 'get', '/gate/events')).status).toBe(401);
    }

    // Signing in again works; only the other event is still assigned.
    const again = await logIn({ id: staff.id, email: staff.email });
    const events = (await send(again, 'get', '/gate/events')).body.events;
    expect(events.map((e) => e.id)).toEqual([otherEvent.eventId]);
    expect((await scan(again, event.eventId, randomUUID())).status).toBe(404);
  });

  it('can be revoked once, and the staff member can be assigned again (history kept)', async () => {
    const { organiser, event, staff, assignment } = await gateSetup();
    const path = `${staffPath(event.eventId)}/${assignment.id}/revoke`;
    await send(organiser, 'post', path, {});
    expect((await send(organiser, 'post', path, {})).body).toEqual({
      error: 'assignment_already_revoked',
    });
    expect(
      (await send(organiser, 'post', `${staffPath(event.eventId)}/${randomUUID()}/revoke`, {}))
        .status,
    ).toBe(404);
    const reassigned = await send(organiser, 'post', staffPath(event.eventId), {
      email: staff.email,
    });
    expect(reassigned.status).toBe(201);
    const list = (await send(organiser, 'get', staffPath(event.eventId))).body.assignments;
    expect(list.map((a) => a.active)).toEqual([true, false]);
  });
});

describe('gate staff events', () => {
  it('lists active assignments with whether scanning is open', async () => {
    const { organiser, event, staff } = await gateSetup();
    const draftId = await createEvent(db, organiser.id, { status: 'draft' });
    await send(organiser, 'post', staffPath(draftId), { email: staff.email });
    const res = await send(staff, 'get', '/gate/events');
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.events.map((e) => [e.id, e]));
    expect(byId[event.eventId]).toMatchObject({ status: 'published', scanningOpen: true });
    expect(byId[draftId]).toMatchObject({ status: 'draft', scanningOpen: false });
  });

  it('is for gate staff only', async () => {
    const attendee = await signIn('attendee');
    expect((await send(attendee, 'get', '/gate/events')).status).toBe(403);
    expect((await request(app).get('/api/gate/events')).status).toBe(401);
  });
});

describe('scanning tickets (QR-01 to QR-05)', () => {
  it('admits a valid ticket and records who, when and where', async () => {
    const { event, staff, assignment } = await gateSetup();
    const ticket = await issueTicket(event);
    const res = await scan(staff, event.eventId, ticket.qr_token, '  North gate ');
    expect(res.status).toBe(200);
    expect(res.body.scan).toMatchObject({
      result: 'accepted',
      ticketTypeName: 'General',
      checkedInAt: expect.any(String),
    });
    expect(res.text).not.toContain(ticket.qr_token);

    const checkIn = await db('check_ins').where({ ticket_id: ticket.id }).first();
    expect(checkIn).toMatchObject({
      event_id: event.eventId,
      assignment_id: assignment.id,
      gate_staff_id: staff.id,
      entrance_label: 'North gate',
    });
    expect((await db('tickets').where({ id: ticket.id }).first()).status).toBe('checked_in');
    const attempt = await db('scan_attempts').where({ ticket_id: ticket.id }).first();
    expect(attempt).toMatchObject({ outcome: 'accepted', token_sha256: sha(ticket.qr_token) });
  });

  it('rejects a second scan as already used, with the first check-in time and entrance', async () => {
    const { event, staff } = await gateSetup();
    const ticket = await issueTicket(event);
    await scan(staff, event.eventId, ticket.qr_token, 'North gate');
    const res = await scan(staff, event.eventId, ticket.qr_token, 'South gate');
    expect(res.body.scan).toEqual({
      result: 'already_used',
      ticketTypeName: 'General',
      firstCheckIn: { at: expect.any(String), entranceLabel: 'North gate' },
    });
    expect(await db('check_ins').where({ ticket_id: ticket.id })).toHaveLength(1);
    const outcomes = await db('scan_attempts')
      .where({ ticket_id: ticket.id })
      .orderBy('scanned_at')
      .pluck('outcome');
    expect(outcomes).toEqual(['accepted', 'already_used']);
  });

  it('rejects cancelled tickets', async () => {
    const { event, staff } = await gateSetup();
    const ticket = await issueTicket(event);
    await db('tickets').where({ id: ticket.id }).update({
      status: 'cancelled',
      cancelled_by: ticket.attendee_id,
      cancellation_reason: 'Synthetic cancellation',
    });
    const res = await scan(staff, event.eventId, ticket.qr_token);
    expect(res.body.scan).toEqual({ result: 'ticket_cancelled', ticketTypeName: 'General' });
    expect(await db('check_ins').where({ ticket_id: ticket.id })).toHaveLength(0);
  });

  it('rejects unknown, malformed and injection-style tokens, storing only a hash', async () => {
    const { event, staff } = await gateSetup();
    for (const token of [
      'A'.repeat(43),
      'short',
      "' OR 1=1 --",
      'https://example.test/ticket?id=1',
      // A typical non-EventOS QR code (a long link) is longer than a ticket token, but is
      // still recorded as a rejected scan (QR-04) rather than refused as a bad request.
      `https://example.test/promo?ref=${'a'.repeat(280)}`,
    ]) {
      const res = await scan(staff, event.eventId, token);
      expect(res.body.scan).toEqual({ result: 'invalid_token' });
      const attempt = await db('scan_attempts')
        .where({ token_sha256: sha(token), event_id: event.eventId })
        .first();
      expect(attempt).toMatchObject({ outcome: 'invalid_token', ticket_id: null });
    }
    const dump = (
      await db.raw('SELECT s::text AS r FROM scan_attempts s WHERE event_id = ?', [event.eventId])
    ).rows
      .map((r) => r.r)
      .join('\n');
    expect(dump).not.toContain("' OR 1=1");
  });

  it('rejects a ticket for another event without revealing that event', async () => {
    const { event, staff } = await gateSetup();
    const otherOrganiser = await signIn('organiser');
    const other = await publishedEvent(otherOrganiser);
    const ticket = await issueTicket(other);
    const res = await scan(staff, event.eventId, ticket.qr_token);
    expect(res.body.scan).toEqual({ result: 'wrong_event' });
    expect(res.text).not.toContain(other.eventId);
    expect((await db('tickets').where({ id: ticket.id }).first()).status).toBe('valid');
    expect(
      await db('scan_attempts').where({ ticket_id: ticket.id, outcome: 'wrong_event' }),
    ).toHaveLength(1);
  });

  it('rejects scans while the event is not open', async () => {
    const { organiser, event, staff } = await gateSetup();
    const ticket = await issueTicket(event);
    for (const status of ['ongoing', 'completed']) {
      await send(organiser, 'post', `/organiser/events/${event.eventId}/status`, { status });
    }
    // FB-08: confirming completion ends the gate team's access to the event altogether (this
    // staff member has no other event, so they are signed out: 401/403 for the stale session)
    // rather than being told the event is closed. Nothing changes.
    const res = await scan(staff, event.eventId, ticket.qr_token);
    expect([401, 403]).toContain(res.status);
    expect(res.body.scan).toBeUndefined();
    expect((await db('tickets').where({ id: ticket.id }).first()).status).toBe('valid');
    expect(
      await db('event_staff').where({ event_id: event.eventId }).whereNull('revoked_at'),
    ).toHaveLength(0);
  });

  it('admits during an ongoing event', async () => {
    const { organiser, event, staff } = await gateSetup();
    const ticket = await issueTicket(event);
    await send(organiser, 'post', `/organiser/events/${event.eventId}/status`, {
      status: 'ongoing',
    });
    expect((await scan(staff, event.eventId, ticket.qr_token)).body.scan.result).toBe('accepted');
  });

  it('lets exactly one of several simultaneous scans of a ticket succeed (ST-03)', async () => {
    const { organiser, event, staff } = await gateSetup();
    const colleague = await logIn(await newStaffAccount());
    await send(organiser, 'post', staffPath(event.eventId), { email: colleague.email });
    const ticket = await issueTicket(event);
    const results = await Promise.all([
      scan(staff, event.eventId, ticket.qr_token, 'North gate'),
      scan(staff, event.eventId, ticket.qr_token, 'North gate'),
      scan(colleague, event.eventId, ticket.qr_token, 'South gate'),
      scan(colleague, event.eventId, ticket.qr_token, 'South gate'),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(results.map((r) => r.body.scan.result).sort()).toEqual([
      'accepted',
      'already_used',
      'already_used',
      'already_used',
    ]);
    expect(await db('check_ins').where({ ticket_id: ticket.id })).toHaveLength(1);
    expect(await db('scan_attempts').where({ ticket_id: ticket.id })).toHaveLength(4);
  });

  it('admits many different tickets scanned at the same time', async () => {
    const { event, staff } = await gateSetup();
    const tickets = await Promise.all(Array.from({ length: 6 }, () => issueTicket(event)));
    const results = await Promise.all(tickets.map((t) => scan(staff, event.eventId, t.qr_token)));
    expect(results.map((r) => r.body.scan.result)).toEqual(Array(6).fill('accepted'));
  });

  it('is for actively assigned gate staff only', async () => {
    const { organiser, event } = await gateSetup();
    const ticket = await issueTicket(event);
    const unassigned = await logIn(await newStaffAccount());
    const attendee = await signIn('attendee');
    expect((await scan(unassigned, event.eventId, ticket.qr_token)).status).toBe(404);
    expect((await scan(organiser, event.eventId, ticket.qr_token)).status).toBe(403);
    expect((await scan(attendee, event.eventId, ticket.qr_token)).status).toBe(403);
    expect((await db('tickets').where({ id: ticket.id }).first()).status).toBe('valid');
  });

  it('validates input and requires the CSRF token', async () => {
    const { event, staff } = await gateSetup();
    const ticket = await issueTicket(event);
    for (const body of [
      { token: ticket.qr_token },
      { token: ticket.qr_token, entranceLabel: '   ' },
      { token: ticket.qr_token, entranceLabel: 'x'.repeat(61) },
      { token: 'x'.repeat(513), entranceLabel: 'Main' },
      { token: ticket.qr_token, entranceLabel: 'Main', ticketId: ticket.id },
    ]) {
      expect((await send(staff, 'post', scanPath(event.eventId), body)).status).toBe(400);
    }
    const noCsrf = await send({ ...staff, csrf: undefined }, 'post', scanPath(event.eventId), {
      token: ticket.qr_token,
      entranceLabel: 'Main',
    });
    expect(noCsrf.status).toBe(403);
    expect((await db('tickets').where({ id: ticket.id }).first()).status).toBe('valid');
  });
});
