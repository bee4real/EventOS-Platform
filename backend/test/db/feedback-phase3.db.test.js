// Demo-feedback phase 3 against the TEST database (synthetic data): FB-06 automatic start
// and organiser-confirmed completion, FB-08 gate access ending on completion with history kept.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { advanceLifecycle } from '../../src/events/lifecycle.js';
import { createUserWithPassword, markAccountSetUp } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
const MINUTE = 60 * 1000;
let db;
let app;

beforeAll(() => {
  db = createTestDb();
  const auth = createAuth({ db: () => db, config: testAuthConfig() });
  app = createApp({
    auth,
    routers: createApiRouters({
      auth,
      db: () => db,
      loginLimiter: createLoginRateLimiter(),
      venueSearch: { search: vi.fn() },
    }),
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

async function signIn(role) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  if (role === 'gate_staff') await markAccountSetUp(db, account.id);
  const user = { id: account.id, email: account.email, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email: account.email, password: PASSWORD });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

// A published event, then its start (and optionally end) moved into the past directly in the
// database, as if time had passed (the API refuses past start times, as it should).
async function eventThatHasStarted(owner, { endsInPast = false } = {}) {
  const created = await send(owner, 'post', '/organiser/events', {
    title: 'Synthetic Lifecycle Night',
    venue: 'Test Hall',
    startsAt: new Date(Date.now() + 60 * MINUTE).toISOString(),
    endsAt: new Date(Date.now() + 120 * MINUTE).toISOString(),
    capacity: 50,
  });
  const event = created.body.event;
  await send(owner, 'post', `/organiser/events/${event.id}/status`, { status: 'published' });
  await db('events')
    .where({ id: event.id })
    .update({
      starts_at: new Date(Date.now() - 30 * MINUTE),
      ends_at: new Date(Date.now() + (endsInPast ? -5 : 60) * MINUTE),
    });
  return event;
}

describe('automatic start (FB-06)', () => {
  it('moves a Published event to Ongoing once its start time passes, logged as the system', async () => {
    const owner = await signIn('organiser');
    const event = await eventThatHasStarted(owner);
    const later = (
      await send(owner, 'post', '/organiser/events', {
        title: 'Still to come',
        venue: 'Test Hall',
        startsAt: new Date(Date.now() + 90 * MINUTE).toISOString(),
        capacity: 10,
      })
    ).body.event;
    await send(owner, 'post', `/organiser/events/${later.id}/status`, { status: 'published' });

    const res = await send(owner, 'get', `/organiser/events/${event.id}`);
    expect(res.body.event.status).toBe('ongoing');
    expect((await send(owner, 'get', `/organiser/events/${later.id}`)).body.event.status).toBe(
      'published',
    );
    const logged = await db('activity_log')
      .where({ event_id: event.id, action: 'event.started_automatically' })
      .first();
    expect(logged).toMatchObject({ actor_id: null, actor_role: 'system', organiser_id: owner.id });
    // Idempotent: nothing else to start for this event.
    await advanceLifecycle(() => db);
    expect(
      await db('activity_log').where({ event_id: event.id, action: 'event.started_automatically' }),
    ).toHaveLength(1);
  });

  it('follows a changed start time (evaluated at each check, never a browser timer)', async () => {
    const owner = await signIn('organiser');
    const created = (
      await send(owner, 'post', '/organiser/events', {
        title: 'Moved start',
        venue: 'Test Hall',
        startsAt: new Date(Date.now() + 60 * MINUTE).toISOString(),
        capacity: 10,
      })
    ).body.event;
    await send(owner, 'post', `/organiser/events/${created.id}/status`, { status: 'published' });
    const moved = await send(owner, 'patch', `/organiser/events/${created.id}`, {
      startsAt: new Date(Date.now() + 5 * MINUTE).toISOString(),
    });
    expect(moved.status).toBe(200);
    await advanceLifecycle(() => db);
    expect((await db('events').where({ id: created.id }).first()).status).toBe('published');
    await db('events')
      .where({ id: created.id })
      .update({ starts_at: new Date(Date.now() - MINUTE) });
    await advanceLifecycle(() => db);
    expect((await db('events').where({ id: created.id }).first()).status).toBe('ongoing');
  });
});

describe('organiser-confirmed completion (FB-06, FB-08)', () => {
  it('flags completion once the end time passes but never completes on its own', async () => {
    const owner = await signIn('organiser');
    const event = await eventThatHasStarted(owner, { endsInPast: true });
    const res = await send(owner, 'get', `/organiser/events/${event.id}`);
    expect(res.body.event).toMatchObject({ status: 'ongoing', completionDue: true });
    await advanceLifecycle(() => db);
    expect((await db('events').where({ id: event.id }).first()).status).toBe('ongoing');
  });

  it('lets the end time be extended while Ongoing, but not other details', async () => {
    const owner = await signIn('organiser');
    const event = await eventThatHasStarted(owner, { endsInPast: true });
    await send(owner, 'get', `/organiser/events/${event.id}`); // starts it
    const extended = await send(owner, 'patch', `/organiser/events/${event.id}`, {
      endsAt: new Date(Date.now() + 120 * MINUTE).toISOString(),
    });
    expect(extended.status).toBe(200);
    expect(extended.body.event.completionDue).toBe(false);
    expect(
      (await send(owner, 'patch', `/organiser/events/${event.id}`, { title: 'Renamed' })).status,
    ).toBe(409);
  });

  it('ends gate access on confirmation and keeps every record', async () => {
    const owner = await signIn('organiser');
    const event = await eventThatHasStarted(owner);
    await send(owner, 'get', `/organiser/events/${event.id}`);
    const staff = await signIn('gate_staff');
    const busy = await signIn('gate_staff'); // also works another, still-running event
    const other = await eventThatHasStarted(owner);
    for (const [who, ev] of [
      [staff, event],
      [busy, event],
      [busy, other],
    ]) {
      expect(
        (await send(owner, 'post', `/organiser/events/${ev.id}/staff`, { email: who.email }))
          .status,
      ).toBe(201);
    }
    const scan = await send(staff, 'post', `/gate/events/${event.id}/scans`, {
      token: 'not-a-real-token',
      entranceLabel: 'Main',
    });
    expect(scan.body.scan.result).toBe('invalid_token');

    const done = await send(owner, 'post', `/organiser/events/${event.id}/status`, {
      status: 'completed',
    });
    expect(done.status).toBe(200);

    const assignments = await db('event_staff').where({ event_id: event.id });
    expect(assignments).toHaveLength(2);
    expect(assignments.every((a) => a.revoked_at && a.revoked_by === owner.id)).toBe(true);
    // The staff member with no other event is signed out; the busy one keeps their session
    // and their other event, but loses this one.
    expect((await send(staff, 'get', '/gate/events')).status).toBe(401);
    const busyEvents = await send(busy, 'get', '/gate/events');
    expect(busyEvents.body.events.map((e) => e.id)).toEqual([other.id]);
    expect(
      (
        await send(busy, 'post', `/gate/events/${event.id}/scans`, {
          token: 'x'.repeat(43),
          entranceLabel: 'Main',
        })
      ).status,
    ).toBe(404);
    // History is preserved.
    expect(await db('scan_attempts').where({ event_id: event.id })).toHaveLength(1);
    const actions = await db('activity_log').where({ event_id: event.id }).pluck('action');
    expect(actions).toEqual(
      expect.arrayContaining([
        'staff.revoked_on_completion',
        'event.status_changed',
        'scan.rejected',
      ]),
    );
  });
});

// ---- Phase 4: FB-09 entrance load, FB-10 report and reconciliation ----------------------

describe('entrance load warnings (FB-09)', () => {
  async function liveEventWithStaff(owner, labels) {
    const event = await eventThatHasStarted(owner);
    // Ticket types are set up before the event starts (they lock once it is Ongoing).
    const type = (
      await send(owner, 'post', `/organiser/events/${event.id}/ticket-types`, {
        name: 'Free',
        priceKes: 0,
        isPublic: true,
        quantityTotal: 40,
      })
    ).body.ticketType;
    await send(owner, 'get', `/organiser/events/${event.id}`); // starts it
    const staff = await signIn('gate_staff');
    await send(owner, 'post', `/organiser/events/${event.id}/staff`, { email: staff.email });
    const admit = async (label) => {
      const guest = await signIn('attendee');
      const claimed = await send(
        guest,
        'post',
        `/events/${event.id}/ticket-types/${type.id}/claim`,
        {},
      );
      const res = await send(staff, 'post', `/gate/events/${event.id}/scans`, {
        token: claimed.body.ticket.qrToken,
        entranceLabel: label,
      });
      expect(res.body.scan.result).toBe('accepted');
    };
    for (const label of labels) await admit(label);
    return { event, staff };
  }

  it('warns organiser and gate staff when one entrance takes too large a share, with suggestions', async () => {
    const owner = await signIn('organiser');
    await send(owner, 'get', '/auth/session');
    const labels = [...Array(5).fill('North gate'), 'South gate'];
    const { event, staff } = await liveEventWithStaff(owner, labels);
    // Organiser-configured rule: 60% share once at least 5 arrivals in the window.
    expect(
      (await send(owner, 'patch', `/organiser/events/${event.id}`, { alertMinArrivals: 5 })).status,
    ).toBe(200);

    const load = (await send(owner, 'get', `/organiser/events/${event.id}/analytics/entrance-load`))
      .body.load;
    expect(load).toMatchObject({
      warning: true,
      arrivalsInWindow: 6,
      rules: { sharePct: 60, minArrivals: 5 },
    });
    const north = load.entrances.find((e) => e.label === 'North gate');
    expect(north).toMatchObject({ warning: true, rules: ['share'], arrivalsInWindow: 5 });
    expect(load.suggestions).toEqual(
      expect.arrayContaining([{ kind: 'redirect', from: 'North gate', to: 'South gate' }]),
    );
    const staffView = (await send(staff, 'get', `/gate/events/${event.id}/entrance-load`)).body
      .load;
    expect(staffView.warning).toBe(true);
    // Logged once per window, as the system.
    const warnings = await db('activity_log').where({
      event_id: event.id,
      action: 'entrance.load_warning',
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ actor_role: 'system' });
  });

  it('applies the optional rate rule and stays quiet below the thresholds', async () => {
    const owner = await signIn('organiser');
    const { event } = await liveEventWithStaff(owner, ['Main', 'Main', 'Main']);
    let load = (await send(owner, 'get', `/organiser/events/${event.id}/analytics/entrance-load`))
      .body.load;
    expect(load.warning).toBe(false); // one entrance, and only 3 arrivals: share rule inactive
    await send(owner, 'patch', `/organiser/events/${event.id}`, { alertRatePerWindow: 3 });
    load = (await send(owner, 'get', `/organiser/events/${event.id}/analytics/entrance-load`)).body
      .load;
    expect(load.entrances[0]).toMatchObject({ warning: true, rules: ['rate'] });
    expect(load.suggestions).toEqual(
      expect.arrayContaining([{ kind: 'open_entrance', entrance: 'Main' }]),
    );
    expect(
      (await send(owner, 'patch', `/organiser/events/${event.id}`, { alertSharePct: 10 })).status,
    ).toBe(400);
  });
});

describe('printable report (FB-10)', () => {
  it('names the file safely and reconciles nothing as revenue that is not confirmed', async () => {
    const owner = await signIn('organiser');
    await send(owner, 'put', '/organiser/profile', { displayName: 'Synthetic Sounds' });
    const event = await eventThatHasStarted(owner);
    await db('events')
      .where({ id: event.id })
      .update({ title: 'The Hive: Vol/2', venue: 'The Alchemist' });
    const res = await send(owner, 'get', `/organiser/events/${event.id}/analytics/report`);
    expect(res.status).toBe(200);
    const { report } = res.body;
    expect(report.header).toMatchObject({
      eventName: 'The Hive: Vol/2',
      organiserName: 'Synthetic Sounds',
      venue: 'The Alchemist',
    });
    expect(report.fileName).toMatch(
      /^\d{4} [A-Z][a-z]+ \d{1,2}(st|nd|rd|th), The Hive Vol 2, The Alchemist, Event Report by EventOS$/,
    );
    expect(report.reconciliation).toMatchObject({
      complete: false,
      grossCollectionsKes: 0,
      refundsRecordedKes: null,
      feesRecordedKes: null,
      netAfterKnownDeductionsKes: 0,
      confirmedRevenueKes: 0,
      consistent: true,
    });
    expect(report.reconciliation).not.toHaveProperty('netRevenueKes');
  });
});
