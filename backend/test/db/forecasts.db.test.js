// Stage 13: forecasts through the real app against the TEST database (AN-01, AN-04, AN-06,
// D2-D5, U4, U5, U8, SEC-05, ST-01, ST-02). The analytics service is stubbed, except in the
// last test, which runs the real Python service with the read-only role. All data synthetic.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { createAnalyticsClient, ForecastUnavailable } from '../../src/forecasts/client.js';
import { createForecastService } from '../../src/forecasts/forecasts.service.js';
import {
  createConfirmedOrder,
  createEvent,
  createTicketType,
  createUser,
  createUserWithPassword,
} from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
let db;
let auth;
let clockOffsetMs = 0;
const now = () => new Date(Date.now() + clockOffsetMs);

beforeAll(() => {
  db = createTestDb();
  auth = createAuth({ db: () => db, config: testAuthConfig() });
});
afterAll(() => db.destroy());

function appWith(client) {
  const forecasts = createForecastService({ db: () => db, client, now });
  return createApp({
    auth,
    routers: createApiRouters({
      auth,
      db: () => db,
      loginLimiter: createLoginRateLimiter(),
      forecasts,
    }),
    checkDatabase: vi.fn(),
  });
}

// A stub of the Python service: a valid reply for whichever event it is asked about.
function stubClient(overrides = {}) {
  const calls = [];
  return {
    calls,
    forecast: vi.fn(async (body) => {
      calls.push(body);
      return {
        eventId: body.eventId,
        modelVersion: 'baseline-rate-v1',
        method: 'baseline',
        training: { source: 'own_synthetic', events: body.trainingEventIds.length, excluded: {} },
        inputs: {
          validTickets: 4,
          paid: 0,
          free: 4,
          complimentary: 0,
          capacity: 100,
          weekend: false,
          evening: true,
        },
        expectedAttendance: 3,
        expectedRate: 0.75,
        expectedNoShowRate: 0.25,
        range: null,
        validation: {
          scheme: 'time_ordered_event_level',
          outOfSampleEvents: 0,
          baselineMae: null,
          ridgeMae: null,
          ridgeRequiredImprovement: 0.05,
          chosen: 'baseline',
        },
        explanation: { kind: 'historical_rate', historicalRate: 0.75, events: 3 },
        warnings: ['range_unavailable'],
        ...overrides,
      };
    }),
  };
}

async function send(app, user, method, path, body) {
  let req = request(app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (user.jar.header()) req = req.set('Cookie', user.jar.header());
  if (user.csrf) req = req.set('X-CSRF-Token', user.csrf);
  return user.jar.store(await (body === undefined ? req : req.send(body)));
}

async function signIn(app, role) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  const user = { id: account.id, jar: new CookieJar() };
  user.csrf = (await send(app, user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(app, user, 'post', '/auth/login', {
    email: account.email,
    password: PASSWORD,
  });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

const forecastPath = (eventId) => `/organiser/events/${eventId}/forecast`;

// An event with `tickets` free tickets and an assigned gate-staff member (direct inserts).
async function eventWithTickets(
  organiserId,
  { tickets = 4, synthetic = true, startsInDays = 7 } = {},
) {
  const eventId = await createEvent(db, organiserId, { status: 'published', capacity: 100 });
  await db('events')
    .where({ id: eventId })
    .update({
      starts_at: db.raw(`now() + interval '${Number(startsInDays)} days'`),
      is_synthetic: synthetic,
    });
  const type = await createTicketType(db, eventId, { priceKes: 0, total: 50 });
  const staffId = await createUser(db, 'gate_staff');
  const [assignment] = await db('event_staff')
    .insert({ event_id: eventId, staff_user_id: staffId, assigned_by: organiserId })
    .returning('id');
  const issued = [];
  const issue = async () => {
    const { tickets: t } = await createConfirmedOrder(db, {
      kind: 'free_claim',
      buyerId: await createUser(db, 'attendee'),
      ticketType: type,
    });
    issued.push(t[0]);
    return t[0];
  };
  for (let i = 0; i < tickets; i += 1) await issue();
  const checkIn = (ticket) =>
    db.transaction(async (trx) => {
      await trx.raw('SELECT 1 FROM events WHERE id = ? FOR SHARE', [eventId]);
      await trx('check_ins').insert({
        ticket_id: ticket.id,
        event_id: eventId,
        assignment_id: assignment.id,
        gate_staff_id: staffId,
        entrance_label: 'Main gate',
      });
    });
  return { eventId, issued, issue, checkIn };
}

// A completed past-style event: tickets issued, `attended` checked in, then completed.
async function completedEvent(organiserId, { tickets = 4, attended = 3, ...options } = {}) {
  const event = await eventWithTickets(organiserId, { tickets, startsInDays: 1, ...options });
  for (const ticket of event.issued.slice(0, attended)) await event.checkIn(ticket);
  await db('events').where({ id: event.eventId }).update({ status: 'ongoing' });
  await db('events').where({ id: event.eventId }).update({ status: 'completed' });
  return event.eventId;
}

describe('forecast access (SEC-05, ST-01, ST-02, ST-04)', () => {
  it('is for the event owner only, and takes no input', async () => {
    const app = appWith(stubClient());
    const owner = await signIn(app, 'organiser');
    const { eventId } = await eventWithTickets(owner.id);
    const stranger = await signIn(app, 'organiser');
    const attendee = await signIn(app, 'attendee');
    for (const method of ['get', 'post']) {
      expect((await send(app, stranger, method, forecastPath(eventId), {})).status).toBe(404);
      expect((await send(app, attendee, method, forecastPath(eventId), {})).status).toBe(403);
    }
    const anonymous = { jar: new CookieJar() };
    expect((await send(app, anonymous, 'get', forecastPath(eventId))).status).toBe(401);
    // A signed-out POST is stopped by the CSRF check before authentication.
    const post = await send(app, anonymous, 'post', forecastPath(eventId), {});
    expect(post.status).toBe(403);
    expect(await db('analytics_reports').where({ event_id: eventId })).toEqual([]);
    const extra = await send(app, owner, 'post', forecastPath(eventId), {
      trainingEventIds: [randomUUID()],
    });
    expect(extra.status).toBe(400);
  });
});

describe('forecast generation (D3, U4, U5)', () => {
  it("trains only on the organiser's own earlier completed events of the same kind", async () => {
    const client = stubClient();
    const app = appWith(client);
    const owner = await signIn(app, 'organiser');
    const own = [
      await completedEvent(owner.id),
      await completedEvent(owner.id),
      await completedEvent(owner.id),
    ];
    const someoneElse = await createUser(db, 'organiser');
    await completedEvent(someoneElse); // another organiser's history
    await completedEvent(owner.id, { synthetic: false }); // real, while the target is synthetic
    await completedEvent(owner.id, { startsInDays: 30 }); // starts after the target
    const cancelled = await createEvent(db, owner.id, { status: 'cancelled' });
    expect(cancelled).toBeTruthy();
    const { eventId } = await eventWithTickets(owner.id);

    const res = await send(app, owner, 'post', forecastPath(eventId), {});
    expect(res.status).toBe(200);
    expect(res.body.generation).toBe('created');
    expect(client.calls).toHaveLength(1);
    // Python receives only event ids (UUIDs): never personal or payment data.
    expect(Object.keys(client.calls[0]).sort()).toEqual(['eventId', 'trainingEventIds']);
    expect(client.calls[0].eventId).toBe(eventId);
    expect([...client.calls[0].trainingEventIds].sort()).toEqual([...own].sort());

    expect(res.body).toMatchObject({ eligible: true, frozen: false, available: true });
    expect(res.body.forecast).toMatchObject({
      method: 'baseline',
      modelVersion: 'baseline-rate-v1',
      expectedAttendance: 3,
      training: { source: 'own_synthetic', events: 3 },
    });
    expect(res.body.forecast).not.toHaveProperty('inputFingerprint');
    const [stored] = await db('analytics_reports').where({ event_id: eventId });
    expect(stored).toMatchObject({ stage: 'pre_event', is_synthetic: true });
    expect(stored.metrics.inputFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reuses a forecast while inputs are unchanged and generates at most once a minute', async () => {
    const client = stubClient();
    const app = appWith(client);
    const owner = await signIn(app, 'organiser');
    const target = await eventWithTickets(owner.id);
    const post = async () =>
      (await send(app, owner, 'post', forecastPath(target.eventId), {})).body;

    expect((await post()).generation).toBe('created');
    expect((await post()).generation).toBe('current');
    expect(client.calls).toHaveLength(1);

    await target.issue(); // inputs change
    expect((await post()).generation).toBe('throttled');
    expect(client.calls).toHaveLength(1);
    clockOffsetMs = 61_000;
    try {
      expect((await post()).generation).toBe('created');
    } finally {
      clockOffsetMs = 0;
    }
    expect(client.calls).toHaveLength(2);
    expect(await db('analytics_reports').where({ event_id: target.eventId })).toHaveLength(2);
  });

  it('stores at most one forecast a minute even for simultaneous requests (U4)', async () => {
    // Both requests pass the early check (nothing stored yet) and reach the service; a ticket
    // is issued in between, so their input fingerprints differ and the unique fingerprint
    // index alone would not stop a second forecast.
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    let arrived = 0;
    let bothArrived;
    const waiting = new Promise((resolve) => (bothArrived = resolve));
    const stub = stubClient();
    const blocking = {
      forecast: async (body) => {
        arrived += 1;
        if (arrived === 2) bothArrived();
        await gate;
        return stub.forecast(body);
      },
    };
    const forecasts = createForecastService({ db: () => db, client: blocking, now });
    const owner = await createUser(db, 'organiser');
    const target = await eventWithTickets(owner);

    const first = forecasts.generate(target.eventId);
    while (arrived < 1) await new Promise((resolve) => setTimeout(resolve, 10));
    await target.issue();
    const second = forecasts.generate(target.eventId);
    await waiting;
    release();

    const outcomes = (await Promise.all([first, second])).map((o) => o.generation).sort();
    expect(stub.calls).toHaveLength(2); // the service may be asked twice...
    expect(outcomes).toEqual(['created', 'throttled']);
    // ...but only one forecast is stored.
    expect(
      await db('analytics_reports').where({ event_id: target.eventId, stage: 'pre_event' }),
    ).toHaveLength(1);
  });

  it('freezes at the first check-in: no new forecast, the frozen one is shown', async () => {
    const client = stubClient();
    const app = appWith(client);
    const owner = await signIn(app, 'organiser');
    const target = await eventWithTickets(owner.id);
    await send(app, owner, 'post', forecastPath(target.eventId), {});
    await target.checkIn(target.issued[0]);
    await target.issue();

    const res = await send(app, owner, 'post', forecastPath(target.eventId), {});
    expect(res.body).toMatchObject({ generation: 'frozen', eligible: false, frozen: true });
    expect(res.body.forecast.expectedAttendance).toBe(3);
    expect(client.calls).toHaveLength(1);
  });

  it('reports "unavailable" when the service is missing or fails; Stage 12 still works', async () => {
    const owner = await signIn(appWith(null), 'organiser');
    const { eventId } = await eventWithTickets(owner.id);
    const noService = appWith(null);
    const res = await send(noService, owner, 'post', forecastPath(eventId), {});
    expect(res.body).toMatchObject({
      generation: 'unavailable',
      reason: 'not_configured',
      available: false,
      forecast: null,
    });
    const analytics = await send(noService, owner, 'get', `/organiser/events/${eventId}/analytics`);
    expect(analytics.status).toBe(200);

    const failing = {
      forecast: vi.fn(async () => {
        throw new ForecastUnavailable('timeout');
      }),
    };
    const timedOut = await send(appWith(failing), owner, 'post', forecastPath(eventId), {});
    expect(timedOut.body).toMatchObject({ generation: 'unavailable', reason: 'timeout' });
    expect(await db('analytics_reports').where({ event_id: eventId })).toEqual([]);
  });
});

describe('forecast versus actual (AN-04, U8)', () => {
  async function runEvent(app, owner, { forecast }) {
    const target = await eventWithTickets(owner.id);
    if (forecast) await send(app, owner, 'post', forecastPath(target.eventId), {});
    await target.checkIn(target.issued[0]);
    await target.checkIn(target.issued[1]);
    const late = await target.issue(); // issued after the forecast
    expect(late).toBeTruthy();
    for (const status of ['ongoing', 'completed']) {
      const res = await send(app, owner, 'post', `/organiser/events/${target.eventId}/status`, {
        status,
      });
      expect(res.status).toBe(200);
    }
    return target.eventId;
  }

  it('stores one comparison against the frozen forecast when the event is completed', async () => {
    const app = appWith(stubClient());
    const owner = await signIn(app, 'organiser');
    const eventId = await runEvent(app, owner, { forecast: true });
    const { body } = await send(app, owner, 'get', forecastPath(eventId));
    expect(body.comparison).toMatchObject({
      forecast: {
        expectedAttendance: 3,
        method: 'baseline',
        modelVersion: 'baseline-rate-v1',
        trainingSource: 'own_synthetic',
      },
      actual: { checkedIn: 2, validTickets: 5 },
      error: 1,
      absoluteError: 1,
      percentageError: 0.5,
      withinRange: null,
      ticketsIssuedAfterForecast: 1,
    });
    expect(body.comparison.forecastReportId).toBe(body.forecast.id);
    expect(
      await db('analytics_reports').where({ event_id: eventId, stage: 'post_event' }),
    ).toHaveLength(1);
  });

  it('never fabricates a comparison when no forecast was made', async () => {
    const app = appWith(stubClient());
    const owner = await signIn(app, 'organiser');
    const eventId = await runEvent(app, owner, { forecast: false });
    const { body } = await send(app, owner, 'get', forecastPath(eventId));
    expect(body).toMatchObject({ forecast: null, comparison: null });
    expect(await db('analytics_reports').where({ event_id: eventId })).toEqual([]);
  });

  it('summarises accuracy per real/synthetic group and training source', async () => {
    const app = appWith(stubClient());
    const owner = await signIn(app, 'organiser');
    await runEvent(app, owner, { forecast: true });
    await runEvent(app, owner, { forecast: false });
    const { body } = await send(app, owner, 'get', '/organiser/analytics');
    expect(body.overview.forecastAccuracy).toEqual({
      real: {},
      synthetic: {
        own_synthetic: { events: 1, mae: 1, wape: 0.5, bias: 1, rangeEvents: 0, withinRange: 0 },
      },
    });
  });
});

// --- The real Python service, with the read-only role on the TEST database ---------------

const PYTHON = fileURLToPath(
  new URL('../../../analytics/.venv/Scripts/python.exe', import.meta.url),
);
const ANALYTICS_DIR = fileURLToPath(new URL('../../../analytics/', import.meta.url));

function readOnlyTestUrl() {
  const explicit = process.env.ANALYTICS_TEST_DATABASE_URL;
  if (explicit && !/[<>]/.test(explicit)) return explicit;
  const base = process.env.ANALYTICS_DATABASE_URL;
  const test = process.env.TEST_DATABASE_URL;
  if (!base || !test || /[<>]/.test(base) || /[<>]/.test(test)) return null;
  const url = new URL(base);
  url.pathname = new URL(test).pathname;
  return url.pathname.endsWith('_test') ? url.toString() : null;
}

const realServiceReady = existsSync(PYTHON) && readOnlyTestUrl() !== null;

describe.skipIf(!realServiceReady)('with the real analytics service (read-only role)', () => {
  const port = 8199;
  const token = randomBytes(32).toString('base64url');
  let service;

  beforeAll(async () => {
    service = spawn(
      PYTHON,
      [
        '-m',
        'uvicorn',
        'app.main:create_app',
        '--factory',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
      ],
      {
        cwd: ANALYTICS_DIR,
        env: {
          ...process.env,
          ANALYTICS_SERVICE_TOKEN: token,
          ANALYTICS_DATABASE_URL: readOnlyTestUrl(),
        },
        stdio: 'ignore',
      },
    );
    for (let i = 0; i < 120; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return;
      } catch {
        /* not up yet */
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('The analytics service did not start');
  });
  afterAll(() => service?.kill());

  it('forecasts from history reconstructed at each freeze point', async () => {
    const config = { url: `http://127.0.0.1:${port}` };
    Object.defineProperty(config, 'token', { value: token });
    const app = appWith(createAnalyticsClient(config, { timeoutMs: 30_000 }));
    const owner = await signIn(app, 'organiser');
    // 8 + 6 + 7 of 10 attended: a tickets-weighted show-up rate of 70%.
    for (const attended of [8, 6, 7]) await completedEvent(owner.id, { tickets: 10, attended });
    const { eventId } = await eventWithTickets(owner.id, { tickets: 10 });

    const res = await send(app, owner, 'post', forecastPath(eventId), {});
    expect(res.body.generation).toBe('created');
    expect(res.body.forecast).toMatchObject({
      method: 'baseline',
      modelVersion: 'baseline-rate-v1',
      training: { source: 'own_synthetic', events: 3 },
      inputs: { validTickets: 10, free: 10 },
      expectedAttendance: 7,
      expectedRate: 0.7,
      range: null,
    });
    expect(res.body.forecast.warnings).toContain('range_unavailable');
  }, 60_000);

  it('uses the labelled synthetic fallback when there is too little history', async () => {
    const config = { url: `http://127.0.0.1:${port}` };
    Object.defineProperty(config, 'token', { value: token });
    const app = appWith(createAnalyticsClient(config, { timeoutMs: 30_000 }));
    const owner = await signIn(app, 'organiser');
    const { eventId } = await eventWithTickets(owner.id, { tickets: 10, synthetic: false });
    const res = await send(app, owner, 'post', forecastPath(eventId), {});
    expect(res.body.forecast).toMatchObject({
      method: 'synthetic_prior',
      modelVersion: 'prior-synthetic-v1',
      training: { source: 'synthetic_prior', events: 600 },
      range: null,
    });
    expect(res.body.forecast.warnings).toContain('insufficient_history');
    const [stored] = await db('analytics_reports').where({ event_id: eventId });
    expect(stored.is_synthetic).toBe(false); // a real event stays real (D2)
  }, 60_000);
});
