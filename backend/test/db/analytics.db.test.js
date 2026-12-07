// Stage 12: organiser analytics through the real app against the TEST database (FR-11 to
// FR-14, TC-05, TC-06 measured figures, AN-02 to AN-04, AN-06, ST-01, ST-02, ST-04, D4, D5,
// D7). All data is synthetic. Check-ins are made through the real gate scan API.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUCKET_SQL } from '../../src/analytics/analytics.service.js';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import {
  createAttempt,
  createConfirmedOrder,
  createEvent,
  createOrder,
  createTicketType,
  createUser,
  createUserWithPassword,
  expireOrder,
  markAccountSetUp,
  markFailed,
  markPending,
  settleSuccess,
  sleep,
} from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
const ANALYTICS_ROLE = 'eventos_analytics_ro';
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

const signIn = async (role) => logIn(await createUserWithPassword(db, role, PASSWORD));
const anonymous = () => ({ jar: new CookieJar() });
const analyticsPath = (eventId, query = '') => `/organiser/events/${eventId}/analytics${query}`;

// Order-short helper: a paid order whose 5-minute reservation is shortened to 1 second.
function createShortOrder(ticketType, buyerId) {
  return db.transaction(async (trx) => {
    await trx.raw('SET LOCAL eventos.reservation_seconds = 1');
    return createOrder(trx, { buyerId, ticketType, quantity: 1 });
  });
}

// The fixture event (synthetic, capacity 40) covering every D4 case:
//   General KES 1,000: one paid order of 2 (a failed attempt, a success, then the failed
//     attempt succeeds late = duplicate charge) and one pending order of 1 (held).
//   VIP KES 5,000: an expired paid order (no tickets) and 2 complimentary tickets.
//   Free KES 0: two free claims, one later cancelled by the organiser.
//   Tiny KES 500 (1 ticket): an expired order paid late after a complimentary ticket took
//     the last place -> refund_required (no tickets, no revenue).
// Three check-ins (paid, complimentary, free) at two entrances, and three rejected scans.
async function fixtureEvent() {
  const organiser = await signIn('organiser');
  const eventId = await createEvent(db, organiser.id, { capacity: 40, status: 'published' });
  const general = await createTicketType(db, eventId, { name: 'General', priceKes: 1000 });
  const vip = await createTicketType(db, eventId, { name: 'VIP', priceKes: 5000, total: 5 });
  const free = await createTicketType(db, eventId, { name: 'Free', priceKes: 0 });
  const tiny = await createTicketType(db, eventId, { name: 'Tiny', priceKes: 500, total: 1 });
  const buyer = () => createUser(db, 'attendee');

  // Paid order with a duplicate charge (PAY-12).
  const paid = await createOrder(db, { buyerId: await buyer(), ticketType: general, quantity: 2 });
  const first = await createAttempt(db, paid);
  await markPending(db, first.id);
  await markFailed(db, first.id);
  const second = await createAttempt(db, paid);
  await markPending(db, second.id);
  expect(await settleSuccess(db, second.id)).toEqual({ outcome: 'confirmed' });
  expect(await settleSuccess(db, first.id)).toEqual({ outcome: 'duplicate_charge' });

  // Pending (held in checkout) and expired paid orders.
  await createOrder(db, { buyerId: await buyer(), ticketType: general, quantity: 1 });
  const lapsed = await createShortOrder(vip, await buyer());
  const tinyOrder = await createShortOrder(tiny, await buyer());
  const tinyAttempt = await createAttempt(db, tinyOrder);
  await markPending(db, tinyAttempt.id);
  await markFailed(db, tinyAttempt.id, 1037);
  await sleep(1200);
  await expireOrder(db, lapsed.id);
  await expireOrder(db, tinyOrder.id);

  // Complimentary tickets (TKT-02), including the last Tiny place.
  const comp = await createConfirmedOrder(db, {
    kind: 'complimentary',
    buyerId: await buyer(),
    ticketType: vip,
    quantity: 2,
    issuedBy: organiser.id,
  });
  await createConfirmedOrder(db, {
    kind: 'complimentary',
    buyerId: await buyer(),
    ticketType: tiny,
    issuedBy: organiser.id,
  });
  expect(await settleSuccess(db, tinyAttempt.id)).toEqual({ outcome: 'refund_required' });

  // Free claims (TKT-01); one is cancelled by the organiser.
  const kept = await createConfirmedOrder(db, {
    kind: 'free_claim',
    buyerId: await buyer(),
    ticketType: free,
  });
  const dropped = await createConfirmedOrder(db, {
    kind: 'free_claim',
    buyerId: await buyer(),
    ticketType: free,
  });
  await db('tickets').where({ id: dropped.tickets[0].id }).update({
    status: 'cancelled',
    cancelled_by: organiser.id,
    cancellation_reason: 'Synthetic test cancellation',
  });

  // Gate staff scan through the real API.
  const account = await createUserWithPassword(db, 'gate_staff', PASSWORD);
  await markAccountSetUp(db, account.id);
  const assigned = await send(organiser, 'post', `/organiser/events/${eventId}/staff`, {
    email: account.email,
  });
  expect(assigned.status).toBe(201);
  const staff = await logIn(account);
  const scan = async (token, entranceLabel) =>
    (await send(staff, 'post', `/gate/events/${eventId}/scans`, { token, entranceLabel })).body.scan
      .result;

  const paidTicket = (await db('tickets').where({ order_id: paid.id }).orderBy('id').first())
    .qr_token;
  expect(await scan(paidTicket, 'Main gate')).toBe('accepted');
  expect(await scan(comp.tickets[0].qr_token, 'Side gate')).toBe('accepted');
  expect(await scan(kept.tickets[0].qr_token, 'Main gate')).toBe('accepted');
  expect(await scan(paidTicket, 'Main gate')).toBe('already_used');
  expect(await scan(dropped.tickets[0].qr_token, 'Main gate')).toBe('ticket_cancelled');
  expect(await scan('not-an-eventos-ticket', 'Side gate')).toBe('invalid_token');

  return { organiser, staff, eventId, general, vip, free, tiny, receipt: paid };
}

let fixture;
const fixtureOnce = async () => (fixture ??= await fixtureEvent());

describe('event analytics figures (D4)', () => {
  it('counts tickets, revenue and capacity exactly', async () => {
    const { organiser, eventId } = await fixtureOnce();
    const res = await send(organiser, 'get', analyticsPath(eventId));
    expect(res.status).toBe(200);
    const { report } = res.body;

    expect(report.event).toMatchObject({
      id: eventId,
      status: 'published',
      capacity: 40,
      isSynthetic: true,
    });
    expect(report.tickets).toEqual({
      valid: 6, // 2 paid + 1 free + 3 complimentary; the cancelled free ticket is excluded
      sold: 2,
      free: 1,
      complimentary: 3,
      cancelled: 1,
      heldInCheckout: 1,
      capacityUsed: 0.15, // 6 valid tickets of 40 places
    });
    // One confirmed paid order: the duplicate charge, the expired order and the
    // refund_required order add nothing. Complimentary value is never revenue.
    expect(report.revenue).toEqual({
      grossKes: 2000,
      paidOrders: 1,
      complimentaryValueKes: 10500,
      cashRecordedKes: 0, // FB-16: gate cash, never part of grossKes
    });
  });

  it('breaks sales and attendance down by ticket type', async () => {
    const { organiser, eventId } = await fixtureOnce();
    const { report } = (await send(organiser, 'get', analyticsPath(eventId))).body;
    const byName = Object.fromEntries(report.ticketTypes.map((t) => [t.name, t]));

    expect(report.ticketTypes.map((t) => t.name)).toEqual(['VIP', 'General', 'Tiny', 'Free']);
    expect(byName.General).toMatchObject({
      sold: 2,
      free: 0,
      complimentary: 0,
      valid: 2,
      heldInCheckout: 1,
      remaining: 7,
      checkedIn: 1,
      revenueKes: 2000,
      paidOrders: 1,
      complimentaryValueKes: 0,
    });
    expect(byName.VIP).toMatchObject({
      sold: 0,
      complimentary: 2,
      valid: 2,
      checkedIn: 1,
      revenueKes: 0,
      complimentaryValueKes: 10000,
    });
    expect(byName.Tiny).toMatchObject({ sold: 0, complimentary: 1, revenueKes: 0, remaining: 0 });
    expect(byName.Free).toMatchObject({
      free: 1,
      cancelled: 1,
      valid: 1,
      checkedIn: 1,
      revenueKes: 0,
    });
  });

  it('measures attendance from check-in records, including free and complimentary tickets', async () => {
    const { organiser, eventId } = await fixtureOnce();
    const { report } = (await send(organiser, 'get', analyticsPath(eventId))).body;

    expect(report.attendance).toEqual({
      checkedIn: 3,
      notCheckedIn: 3,
      attendanceRate: 0.5,
      noShowRate: null, // not Completed yet: "not checked in yet", never a no-show
      final: false,
      byKind: {
        paid: { valid: 2, checkedIn: 1, attendanceRate: 0.5 },
        free: { valid: 1, checkedIn: 1, attendanceRate: 1 },
        complimentary: { valid: 3, checkedIn: 1, attendanceRate: 0.3333 },
      },
    });
    // Check-in records and ticket statuses agree (one check-in per ticket).
    const [{ n }] = await db('tickets')
      .where({ event_id: eventId, status: 'checked_in' })
      .count({ n: '*' });
    expect(Number(n)).toBe(report.attendance.checkedIn);
  });

  it('reports arrivals, the peak, entrance load and rejected scans', async () => {
    const { organiser, eventId } = await fixtureOnce();
    const { report } = (await send(organiser, 'get', analyticsPath(eventId, '?interval=5'))).body;
    const { arrivals } = report;

    expect(arrivals.intervalMinutes).toBe(5);
    expect(arrivals.sparse).toBe(false);
    expect(arrivals.series.reduce((sum, p) => sum + p.count, 0)).toBe(3);
    for (const point of arrivals.series) {
      expect(Date.parse(point.end) - Date.parse(point.start)).toBe(5 * 60_000);
      expect(new Date(point.start).getUTCMinutes() % 5).toBe(0);
      expect(point.byEntrance.reduce((a, b) => a + b, 0)).toBe(point.count);
    }
    expect(arrivals.peak.count).toBe(Math.max(...arrivals.series.map((p) => p.count)));
    expect(arrivals.peakHour).toMatchObject({ count: 3 });
    expect(Date.parse(arrivals.lastCheckInAt)).toBeGreaterThanOrEqual(
      Date.parse(arrivals.firstCheckInAt),
    );

    expect(report.entrances.map((e) => [e.label, e.total, e.share])).toEqual([
      ['Main gate', 2, 0.6667],
      ['Side gate', 1, 0.3333],
    ]);
    expect(report.rejectedScans).toEqual({
      total: 3,
      byOutcome: [
        { outcome: 'already_used', count: 1 },
        { outcome: 'invalid_token', count: 1 },
        { outcome: 'ticket_cancelled', count: 1 },
      ],
    });
  });

  it('gives a completed event without tickets no rates rather than 0% or 100%', async () => {
    const organiser = await signIn('organiser');
    const eventId = await createEvent(db, organiser.id, { status: 'completed' });
    const { report } = (await send(organiser, 'get', analyticsPath(eventId))).body;
    expect(report.attendance).toMatchObject({
      checkedIn: 0,
      final: true,
      attendanceRate: null,
      noShowRate: null,
    });
  });

  it('turns "not checked in yet" into a no-show rate after the event is completed', async () => {
    const { organiser, eventId } = await fixtureEventCompleted();
    const { report } = (await send(organiser, 'get', analyticsPath(eventId))).body;
    expect(report.attendance).toMatchObject({
      checkedIn: 1,
      notCheckedIn: 1,
      attendanceRate: 0.5,
      noShowRate: 0.5,
      final: true,
    });
  });

  it('handles an event with no tickets or check-ins without errors', async () => {
    const organiser = await signIn('organiser');
    const eventId = await createEvent(db, organiser.id);
    const res = await send(organiser, 'get', analyticsPath(eventId));
    expect(res.status).toBe(200);
    expect(res.body.report).toMatchObject({
      tickets: { valid: 0, capacityUsed: 0 },
      revenue: { grossKes: 0 },
      ticketTypes: [],
      attendance: { checkedIn: 0, attendanceRate: null, noShowRate: null },
      arrivals: { series: [], peak: null, peakHour: null, firstCheckInAt: null },
      entrances: [],
      rejectedScans: { total: 0, byOutcome: [] },
    });
  });

  it('never exposes attendee, ticket or payment details (ST-06)', async () => {
    const { organiser, eventId, receipt } = await fixtureOnce();
    const body = JSON.stringify((await send(organiser, 'get', analyticsPath(eventId))).body);
    const tickets = await db('tickets')
      .where({ event_id: eventId })
      .select('qr_token', 'attendee_id');
    const attempts = await db('payment_attempts').where({ order_id: receipt.id });
    const secrets = [
      ...tickets.flatMap((t) => [t.qr_token, t.attendee_id]),
      ...attempts.flatMap((a) => [a.mpesa_receipt_number, a.phone_number, a.checkout_request_id]),
    ].filter(Boolean);
    expect(secrets.length).toBeGreaterThan(0);
    for (const value of secrets) expect(body).not.toContain(value);
    expect(body).not.toMatch(/@example\.test|qr_?token|phone|receipt|email/i);
  });

  it('writes nothing to analytics_reports (D5)', async () => {
    const { organiser, eventId } = await fixtureOnce();
    await send(organiser, 'get', analyticsPath(eventId));
    expect(await db('analytics_reports').where({ event_id: eventId })).toEqual([]);
  });
});

// A completed event with one checked-in and one absent free ticket.
async function fixtureEventCompleted() {
  const organiser = await signIn('organiser');
  const eventId = await createEvent(db, organiser.id, { status: 'published' });
  const type = await createTicketType(db, eventId, { priceKes: 0 });
  const tickets = [];
  for (let i = 0; i < 2; i += 1) {
    const { tickets: issued } = await createConfirmedOrder(db, {
      kind: 'free_claim',
      buyerId: await createUser(db, 'attendee'),
      ticketType: type,
    });
    tickets.push(issued[0]);
  }
  const account = await createUserWithPassword(db, 'gate_staff', PASSWORD);
  await markAccountSetUp(db, account.id);
  await send(organiser, 'post', `/organiser/events/${eventId}/staff`, { email: account.email });
  const staff = await logIn(account);
  const res = await send(staff, 'post', `/gate/events/${eventId}/scans`, {
    token: tickets[0].qr_token,
    entranceLabel: 'Main gate',
  });
  expect(res.body.scan.result).toBe('accepted');
  await db('events').where({ id: eventId }).update({ status: 'ongoing' });
  await db('events').where({ id: eventId }).update({ status: 'completed' });
  return { organiser, eventId };
}

describe('arrival intervals in Nairobi time (D7, AN-03)', () => {
  const bucket = async (minutes, iso) =>
    (
      await db.raw(`SELECT ${BUCKET_SQL} AS b FROM (VALUES (?::timestamptz)) AS v(t)`, [
        minutes,
        't',
        iso,
      ])
    ).rows[0].b.toISOString();

  it('aligns intervals to Nairobi clock time across midnight', async () => {
    // 23:59 and 00:07 in Nairobi (UTC+3) fall either side of Nairobi midnight.
    expect(await bucket(15, '2026-03-14T20:59:00Z')).toBe('2026-03-14T20:45:00.000Z'); // 23:45 EAT
    expect(await bucket(15, '2026-03-14T21:07:00Z')).toBe('2026-03-14T21:00:00.000Z'); // 00:00 EAT
    expect(await bucket(30, '2026-03-14T21:40:00Z')).toBe('2026-03-14T21:30:00.000Z'); // 00:30 EAT
    expect(await bucket(60, '2026-03-14T20:59:59Z')).toBe('2026-03-14T20:00:00.000Z'); // 23:00 EAT
    expect(await bucket(5, '2026-03-14T21:04:59Z')).toBe('2026-03-14T21:00:00.000Z');
  });
});

describe('analytics access (SEC-05, ST-01, ST-02, ST-04)', () => {
  it("gives another organiser 404 for an event they don't own", async () => {
    const { eventId } = await fixtureOnce();
    const other = await signIn('organiser');
    expect((await send(other, 'get', analyticsPath(eventId))).status).toBe(404);
    expect((await send(other, 'get', analyticsPath(randomUUID()))).status).toBe(404);
    expect((await send(other, 'get', analyticsPath('not-a-uuid'))).status).toBe(404);
  });

  it('refuses gate staff, attendees and signed-out visitors', async () => {
    const { eventId, staff } = await fixtureOnce();
    const attendee = await signIn('attendee');
    for (const user of [staff, attendee]) {
      expect((await send(user, 'get', analyticsPath(eventId))).status).toBe(403);
      expect((await send(user, 'get', '/organiser/analytics')).status).toBe(403);
    }
    expect((await send(anonymous(), 'get', analyticsPath(eventId))).status).toBe(401);
    expect((await send(anonymous(), 'get', '/organiser/analytics')).status).toBe(401);
  });

  it('rejects unknown, repeated or malformed query parameters', async () => {
    const { organiser, eventId } = await fixtureOnce();
    for (const query of ['?interval=10', '?interval=15&interval=30', '?eventId=x', '?interval=']) {
      const res = await send(organiser, 'get', analyticsPath(eventId, query));
      expect(res.status, query).toBe(400);
      expect(res.body.error).toBe('validation_failed');
    }
    for (const query of [
      '?from=2026-02-01&to=2026-01-01',
      '?from=yesterday',
      '?organiserId=x',
      `?eventIds=${eventId}`,
    ]) {
      expect((await send(organiser, 'get', `/organiser/analytics${query}`)).status, query).toBe(
        400,
      );
    }
  });
});

describe('organiser overview (FR-13, FR-14, AN-06)', () => {
  it("covers only the organiser's own non-draft events, never another organiser's", async () => {
    const { eventId: othersEvent } = await fixtureOnce();
    const organiser = await signIn('organiser');
    const published = await createEvent(db, organiser.id, { status: 'published' });
    const cancelled = await createEvent(db, organiser.id, { status: 'cancelled' });
    await createEvent(db, organiser.id, { status: 'draft' });

    const res = await send(organiser, 'get', '/organiser/analytics');
    expect(res.status).toBe(200);
    const ids = res.body.overview.events.map((e) => e.id);
    expect(ids.sort()).toEqual([published, cancelled].sort());
    expect(ids).not.toContain(othersEvent);
    expect(res.body.range).toEqual({ from: null, to: null });
  });

  it('summarises each event and averages completed events only', async () => {
    const { organiser, eventId } = await fixtureEventCompleted();
    await createEvent(db, organiser.id, { status: 'cancelled' });
    const { overview } = (await send(organiser, 'get', '/organiser/analytics')).body;

    expect(overview.events.find((e) => e.id === eventId)).toMatchObject({
      status: 'completed',
      tickets: { valid: 2, free: 2, sold: 0 },
      checkedIn: 1,
      attendanceRate: 0.5,
      noShowRate: 0.5,
      grossKes: 0,
    });
    expect(overview.totals.synthetic).toMatchObject({
      events: 2,
      completedEvents: 1,
      cancelledEvents: 1,
      validTickets: 2,
      checkedIn: 1,
      averageAttendanceRate: 0.5,
      averageNoShowRate: 0.5,
    });
    expect(overview.totals.real).toMatchObject({ events: 0, averageAttendanceRate: null });
    expect(overview.truncated).toBe(false);
  });

  it('keeps real and synthetic events in separate totals (AN-06)', async () => {
    const organiser = await signIn('organiser');
    const realId = await createEvent(db, organiser.id);
    await db('events').where({ id: realId }).update({ is_synthetic: false });
    await createEvent(db, organiser.id);
    const { overview } = (await send(organiser, 'get', '/organiser/analytics')).body;
    expect(overview.totals.real.events).toBe(1);
    expect(overview.totals.synthetic.events).toBe(1);
    expect(overview.events.find((e) => e.id === realId).isSynthetic).toBe(false);
  });

  it('filters by start date in Nairobi time, inclusive of both ends', async () => {
    const organiser = await signIn('organiser');
    const eventId = await createEvent(db, organiser.id);
    // 00:30 on 15 March 2030 in Nairobi is still 14 March in UTC.
    await db('events').where({ id: eventId }).update({ starts_at: '2030-03-14T21:30:00Z' });
    const ids = async (query) =>
      (await send(organiser, 'get', `/organiser/analytics${query}`)).body.overview.events.map(
        (e) => e.id,
      );

    expect(await ids('?to=2030-03-14')).not.toContain(eventId);
    expect(await ids('?from=2030-03-15&to=2030-03-15')).toEqual([eventId]);
    expect(await ids('?from=2030-03-16')).toEqual([]);
  });
});

describe('organiser dashboard: last 30 days', () => {
  it('counts recent events, issued tickets and confirmed revenue for the own organiser only', async () => {
    const organiser = await signIn('organiser');
    const eventId = await createEvent(db, organiser.id, { status: 'published' });
    const old = await createEvent(db, organiser.id, { status: 'published' });
    await db('events')
      .where({ id: old })
      .update({ created_at: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) });
    const paidType = await createTicketType(db, eventId, { name: 'Paid', priceKes: 1500 });
    const paid = await createOrder(db, {
      buyerId: await createUser(db, 'attendee'),
      ticketType: paidType,
      quantity: 2,
    });
    const attempt = await createAttempt(db, paid);
    await markPending(db, attempt.id);
    expect(await settleSuccess(db, attempt.id)).toEqual({ outcome: 'confirmed' });
    // Complimentary: tickets issued, but never revenue.
    await createConfirmedOrder(db, {
      kind: 'complimentary',
      buyerId: await createUser(db, 'attendee'),
      ticketType: paidType,
      issuedBy: organiser.id,
    });
    const other = await signIn('organiser');
    await createEvent(db, other.id, { status: 'published' });

    const res = await send(organiser, 'get', '/organiser/analytics/past-month');
    expect(res.status).toBe(200);
    expect(res.body.summary).toMatchObject({
      eventsCreated: 1,
      ticketsIssued: 3,
      grossRevenueKes: 3000,
    });
    const attendee = await signIn('attendee');
    expect((await send(attendee, 'get', '/organiser/analytics/past-month')).status).toBe(403);
  });
});

describe('read-only analytics role (DB-13, AN-07)', () => {
  it('can still only SELECT the approved analytics views and analytics_reports', async () => {
    const { rows } = await db.raw(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
        WHERE grantee = ? ORDER BY table_name, privilege_type`,
      [ANALYTICS_ROLE],
    );
    expect(rows).toEqual(
      [
        'analytics_check_ins',
        'analytics_event_cash', // FB-16 (migration 017)
        'analytics_event_revenue',
        'analytics_events',
        'analytics_orders',
        'analytics_reports',
        'analytics_scan_attempts',
        'analytics_ticket_types',
        'analytics_tickets',
      ].map((table_name) => ({ table_name, privilege_type: 'SELECT' })),
    );
  });
});
