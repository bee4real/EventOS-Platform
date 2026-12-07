// Integration tests for Stage 7: organiser event management (FR-04, TC-01 event part,
// EVT-01, ACC-02, ST-02, ST-04), through the real app against the TEST database.
// All events and accounts are synthetic.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { createTicketType, createUserWithPassword, markAccountSetUp } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
const DAY = 24 * 60 * 60 * 1000;

let db;
let app;
let clockMs = Date.now(); // also used while it.each tables are built
const now = () => new Date(clockMs);

beforeAll(() => {
  db = createTestDb();
});
afterAll(() => db.destroy());

beforeEach(() => {
  clockMs = Date.now();
  const auth = createAuth({ db: () => db, config: testAuthConfig(), now });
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

async function send(user, method, path, body) {
  let req = request(app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (user.jar.header()) req = req.set('Cookie', user.jar.header());
  if (user.csrf) req = req.set('X-CSRF-Token', user.csrf);
  return user.jar.store(await (body === undefined ? req : req.send(body)));
}

async function signIn(role) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  if (role === 'gate_staff') await markAccountSetUp(db, account.id);
  return logIn({ id: account.id, email: account.email });
}

// Signs an existing account in from a fresh browser.
async function logIn({ id, email }) {
  const user = { id, email, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email, password: PASSWORD });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

const inDays = (days, hour = 18) => {
  const d = new Date(clockMs + days * DAY);
  d.setUTCHours(hour - 3, 0, 0, 0); // hour in Nairobi time (UTC+3)
  return d.toISOString().replace('Z', '+00:00');
};

const eventInput = (overrides = {}) => ({
  title: 'Synthetic Rooftop Sessions',
  venue: 'Test Venue, Westlands',
  startsAt: inDays(14),
  endsAt: inDays(14, 23),
  capacity: 250,
  ...overrides,
});

async function createEvent(user, overrides) {
  const res = await send(user, 'post', '/organiser/events', eventInput(overrides));
  expect(res.status).toBe(201);
  return res.body.event;
}

const setStatus = (user, id, status) =>
  send(user, 'post', `/organiser/events/${id}/status`, { status });

let organiser;
beforeEach(async () => {
  organiser = await signIn('organiser');
});

describe('access control (ACC-02, ST-02)', () => {
  it('refuses unauthenticated requests', async () => {
    const res = await request(app).get('/api/organiser/events');
    expect(res.status).toBe(401);
  });

  it('refuses attendees and gate staff', async () => {
    for (const role of ['attendee', 'gate_staff']) {
      const user = await signIn(role);
      expect((await send(user, 'get', '/organiser/events')).status).toBe(403);
      expect((await send(user, 'post', '/organiser/events', eventInput())).status).toBe(403);
    }
  });

  it("hides other organisers' events behind 404 on every event route", async () => {
    const other = await signIn('organiser');
    const event = await createEvent(other);
    const paths = [
      ['get', `/organiser/events/${event.id}`],
      ['patch', `/organiser/events/${event.id}`, { title: 'Taken over' }],
      ['post', `/organiser/events/${event.id}/status`, { status: 'cancelled' }],
    ];
    for (const [method, path, body] of paths) {
      const res = await send(organiser, method, path, body);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'not_found' });
    }
    expect((await db('events').where({ id: event.id }).first()).status).toBe('draft');
    const list = await send(organiser, 'get', '/organiser/events');
    expect(list.body.events.map((e) => e.id)).not.toContain(event.id);
  });

  it('requires the CSRF token for changes', async () => {
    const res = await send(
      { ...organiser, csrf: undefined },
      'post',
      '/organiser/events',
      eventInput(),
    );
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'csrf_invalid' });
  });
});

describe('creating and listing events (FR-04)', () => {
  it('creates a draft and lists only this organiser’s events in date order', async () => {
    const later = await createEvent(organiser, {
      title: 'Later',
      startsAt: inDays(30),
      endsAt: null,
    });
    const sooner = await createEvent(organiser, {
      title: '  Sooner  ',
      startsAt: inDays(3),
      endsAt: inDays(3, 22),
    });
    expect(sooner).toMatchObject({
      title: 'Sooner',
      venue: 'Test Venue, Westlands',
      capacity: 250,
      status: 'draft',
      editable: true,
      nextStatuses: ['published', 'cancelled'],
    });
    expect(later.endsAt).toBeNull();
    const row = await db('events').where({ id: sooner.id }).first();
    expect(row).toMatchObject({ organiser_id: organiser.id, is_synthetic: false });

    const res = await send(organiser, 'get', '/organiser/events');
    expect(res.status).toBe(200);
    expect(res.body.events.map((e) => e.id)).toEqual([sooner.id, later.id]);
  });

  it.each([
    ['an organiser id', { organiserId: randomUUID() }],
    ['a status', { status: 'published' }],
    ['is_synthetic', { isSynthetic: true }],
  ])('rejects a body containing %s', async (_label, extra) => {
    const res = await send(organiser, 'post', '/organiser/events', eventInput(extra));
    expect(res.status).toBe(400);
    expect(res.body.issues[0].code).toBe('unrecognized_keys');
  });

  it.each([
    ['a blank title', { title: '   ' }],
    ['a 201-character venue', { venue: 'x'.repeat(201) }],
    ['a zero capacity', { capacity: 0 }],
    ['a fractional capacity', { capacity: 10.5 }],
    ['a capacity given as text', { capacity: '100' }],
    ['a start time without timezone', { startsAt: '2030-01-01T18:00:00' }],
    ['an end before the start', { endsAt: inDays(13) }],
  ])('rejects %s', async (_label, change) => {
    const res = await send(organiser, 'post', '/organiser/events', eventInput(change));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('validation_failed');
  });

  it('rejects a start time in the past', async () => {
    const res = await send(
      organiser,
      'post',
      '/organiser/events',
      eventInput({ startsAt: inDays(-1), endsAt: null }),
    );
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'event_start_in_past' });
  });

  it('stores injection-style text literally', async () => {
    const event = await createEvent(organiser, { title: "Robert'); DROP TABLE events; --" });
    expect((await send(organiser, 'get', `/organiser/events/${event.id}`)).body.event.title).toBe(
      "Robert'); DROP TABLE events; --",
    );
  });
});

describe('editing events', () => {
  it('updates only the given fields', async () => {
    const event = await createEvent(organiser);
    const res = await send(organiser, 'patch', `/organiser/events/${event.id}`, {
      title: 'Renamed Sessions',
      capacity: 300,
    });
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({
      title: 'Renamed Sessions',
      capacity: 300,
      venue: event.venue,
      startsAt: event.startsAt,
    });
  });

  it('checks the end time against the stored start time', async () => {
    const event = await createEvent(organiser);
    const res = await send(organiser, 'patch', `/organiser/events/${event.id}`, {
      endsAt: inDays(13),
    });
    expect(res.status).toBe(400);
    expect(res.body.issues[0].path).toBe('endsAt');
    const cleared = await send(organiser, 'patch', `/organiser/events/${event.id}`, {
      endsAt: null,
    });
    expect(cleared.body.event.endsAt).toBeNull();
  });

  it('rejects empty and unknown changes', async () => {
    const event = await createEvent(organiser);
    expect((await send(organiser, 'patch', `/organiser/events/${event.id}`, {})).status).toBe(400);
    expect(
      (await send(organiser, 'patch', `/organiser/events/${event.id}`, { status: 'completed' }))
        .status,
    ).toBe(400);
  });

  it('allows edits while draft or published, not once the event is ongoing', async () => {
    const event = await createEvent(organiser);
    await setStatus(organiser, event.id, 'published');
    expect(
      (await send(organiser, 'patch', `/organiser/events/${event.id}`, { venue: 'New Venue' }))
        .status,
    ).toBe(200);
    await setStatus(organiser, event.id, 'ongoing');
    const res = await send(organiser, 'patch', `/organiser/events/${event.id}`, { venue: 'Late' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'event_not_editable' });
  });

  it('refuses a capacity below the ticket types already defined', async () => {
    const event = await createEvent(organiser);
    await createTicketType(db, event.id, { total: 120 });
    const res = await send(organiser, 'patch', `/organiser/events/${event.id}`, { capacity: 100 });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'capacity_below_ticket_types' });
    expect((await db('events').where({ id: event.id }).first()).capacity).toBe(250);
  });
});

describe('lifecycle (EVT-01)', () => {
  it('moves through Draft → Published → Ongoing → Completed', async () => {
    const event = await createEvent(organiser);
    const steps = [
      ['published', ['ongoing', 'cancelled'], true],
      ['ongoing', ['completed', 'cancelled'], false],
      ['completed', [], false],
    ];
    for (const [status, nextStatuses, editable] of steps) {
      const res = await setStatus(organiser, event.id, status);
      expect(res.status).toBe(200);
      expect(res.body.event).toMatchObject({ status, nextStatuses, editable });
    }
  });

  it('can be cancelled from draft, published or ongoing, and cancelled is final', async () => {
    for (const path of [[], ['published'], ['published', 'ongoing']]) {
      const event = await createEvent(organiser);
      for (const status of path) await setStatus(organiser, event.id, status);
      expect((await setStatus(organiser, event.id, 'cancelled')).status).toBe(200);
      for (const status of ['published', 'ongoing', 'completed', 'cancelled']) {
        const res = await setStatus(organiser, event.id, status);
        expect(res.status).toBe(409);
        expect(res.body).toEqual({ error: 'invalid_status_transition' });
      }
    }
  });

  it('rejects skipped steps and unknown targets', async () => {
    const event = await createEvent(organiser);
    expect((await setStatus(organiser, event.id, 'ongoing')).status).toBe(409);
    expect((await setStatus(organiser, event.id, 'completed')).status).toBe(409);
    expect((await setStatus(organiser, event.id, 'draft')).status).toBe(400);
    expect((await setStatus(organiser, event.id, 'archived')).status).toBe(400);
  });

  it('refuses to publish an event whose start time has passed', async () => {
    const event = await createEvent(organiser, { startsAt: inDays(1), endsAt: null });
    clockMs += 2 * DAY;
    organiser = await logIn(organiser); // the old session expired with the clock jump
    const res = await setStatus(organiser, event.id, 'published');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'event_start_in_past' });
  });

  it('serialises concurrent transitions: exactly one publish succeeds', async () => {
    const event = await createEvent(organiser);
    const results = await Promise.all([
      setStatus(organiser, event.id, 'published'),
      setStatus(organiser, event.id, 'published'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});
