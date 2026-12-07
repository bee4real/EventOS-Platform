// Integration tests for Stage 8: organiser ticket-type management (FR-05, DB-06, TKT-01,
// TKT-03, ST-02, ST-04), through the real app against the TEST database. All data is
// synthetic.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { createConfirmedOrder, createUser, createUserWithPassword } from './fixtures.js';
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

async function signIn(role) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  const user = { id: account.id, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email: account.email, password: PASSWORD });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

async function createEvent(user, capacity = 100) {
  const startsAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  const res = await send(user, 'post', '/organiser/events', {
    title: 'Synthetic Ticketed Night',
    venue: 'Test Venue',
    startsAt,
    capacity,
  });
  expect(res.status).toBe(201);
  return res.body.event.id;
}

const typesPath = (eventId) => `/organiser/events/${eventId}/ticket-types`;
const ticketInput = (overrides = {}) => ({
  name: 'Regular',
  description: 'General admission',
  priceKes: 1500,
  isPublic: true,
  quantityTotal: 40,
  ...overrides,
});

async function createType(user, eventId, overrides) {
  const res = await send(user, 'post', typesPath(eventId), ticketInput(overrides));
  expect(res.status).toBe(201);
  return res.body.ticketType;
}

const setStatus = (user, eventId, status) =>
  send(user, 'post', `/organiser/events/${eventId}/status`, { status });

let organiser;
let eventId;
beforeEach(async () => {
  organiser = await signIn('organiser');
  eventId = await createEvent(organiser);
});

describe('access control (SEC-05, ST-02)', () => {
  it('refuses unauthenticated requests and non-organisers', async () => {
    expect((await request(app).get(`/api${typesPath(eventId)}`)).status).toBe(401);
    const attendee = await signIn('attendee');
    expect((await send(attendee, 'get', typesPath(eventId))).status).toBe(403);
    expect((await send(attendee, 'post', typesPath(eventId), ticketInput())).status).toBe(403);
  });

  it("hides another organiser's event and ticket types behind 404", async () => {
    const type = await createType(organiser, eventId);
    const other = await signIn('organiser');
    for (const [method, path, body] of [
      ['get', typesPath(eventId)],
      ['post', typesPath(eventId), ticketInput({ name: 'Hijack' })],
      ['patch', `${typesPath(eventId)}/${type.id}`, { priceKes: 1 }],
      ['delete', `${typesPath(eventId)}/${type.id}`],
    ]) {
      const res = await send(other, method, path, body);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'not_found' });
    }
    expect((await db('ticket_types').where({ id: type.id }).first()).price_kes).toBe(1500);
  });

  it("cannot reach one event's ticket type through another event's path", async () => {
    const type = await createType(organiser, eventId);
    const secondEvent = await createEvent(organiser);
    const patch = await send(organiser, 'patch', `${typesPath(secondEvent)}/${type.id}`, {
      name: 'Moved',
    });
    expect(patch.status).toBe(404);
    const del = await send(organiser, 'delete', `${typesPath(secondEvent)}/${type.id}`);
    expect(del.status).toBe(404);
    expect(await db('ticket_types').where({ id: type.id }).first()).toMatchObject({
      name: 'Regular',
      event_id: eventId,
    });
  });

  it('requires the CSRF token for changes', async () => {
    const res = await send(
      { ...organiser, csrf: undefined },
      'post',
      typesPath(eventId),
      ticketInput(),
    );
    expect(res.status).toBe(403);
  });
});

describe('creating and listing ticket types (FR-05)', () => {
  it('creates paid, free and private types with remaining availability', async () => {
    const paid = await createType(organiser, eventId, {
      name: '  VIP  ',
      priceKes: 5000,
      quantityTotal: 10,
    });
    const free = await createType(organiser, eventId, {
      name: 'Community',
      description: '   ',
      priceKes: 0,
      quantityTotal: 30,
    });
    const guestList = await createType(organiser, eventId, {
      name: 'Guest list',
      description: undefined,
      priceKes: 0,
      isPublic: false,
      quantityTotal: 5,
    });

    expect(paid).toMatchObject({
      name: 'VIP',
      description: 'General admission',
      priceKes: 5000,
      isFree: false,
      isPublic: true,
      quantityTotal: 10,
      quantityIssued: 0,
      quantityReserved: 0,
      remaining: 10,
    });
    expect(free).toMatchObject({ isFree: true, isPublic: true, description: null });
    expect(guestList).toMatchObject({ isFree: true, isPublic: false, description: null });

    const res = await send(organiser, 'get', typesPath(eventId));
    expect(res.status).toBe(200);
    expect(res.body.ticketTypes.map((t) => t.name)).toEqual(['VIP', 'Community', 'Guest list']);
  });

  it.each([
    ['inventory counters', { quantityIssued: 5 }],
    ['an event id', { eventId: randomUUID() }],
    ['a negative price', { priceKes: -1 }],
    ['a fractional price', { priceKes: 99.5 }],
    ['a price given as text', { priceKes: '1500' }],
    ['a zero quantity', { quantityTotal: 0 }],
    ['an 81-character name', { name: 'x'.repeat(81) }],
    ['a blank name', { name: '  ' }],
    ['a 501-character description', { description: 'x'.repeat(501) }],
    ['a missing visibility', { isPublic: undefined }],
  ])('rejects %s', async (_label, change) => {
    const res = await send(organiser, 'post', typesPath(eventId), ticketInput(change));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('validation_failed');
  });

  it('rejects a duplicate name within the event, but allows it on another event', async () => {
    await createType(organiser, eventId, { name: 'Early bird' });
    const dup = await send(
      organiser,
      'post',
      typesPath(eventId),
      ticketInput({ name: 'Early bird' }),
    );
    expect(dup.status).toBe(409);
    expect(dup.body).toEqual({ error: 'ticket_type_name_taken' });
    await createType(organiser, await createEvent(organiser), { name: 'Early bird' });
  });
});

describe('event capacity (DB-06)', () => {
  it('keeps the total across all ticket types within capacity', async () => {
    const a = await createType(organiser, eventId, { name: 'A', quantityTotal: 60 });
    const b = await createType(organiser, eventId, { name: 'B', quantityTotal: 40 });
    const over = await send(
      organiser,
      'post',
      typesPath(eventId),
      ticketInput({ name: 'C', quantityTotal: 1 }),
    );
    expect(over.status).toBe(409);
    expect(over.body).toEqual({ error: 'exceeds_event_capacity' });
    const grow = await send(organiser, 'patch', `${typesPath(eventId)}/${b.id}`, {
      quantityTotal: 41,
    });
    expect(grow.status).toBe(409);
    expect(grow.body).toEqual({ error: 'exceeds_event_capacity' });
    // Shrinking one type makes room for another.
    expect(
      (await send(organiser, 'patch', `${typesPath(eventId)}/${a.id}`, { quantityTotal: 50 }))
        .status,
    ).toBe(200);
    expect(
      (await send(organiser, 'patch', `${typesPath(eventId)}/${b.id}`, { quantityTotal: 50 }))
        .status,
    ).toBe(200);
  });

  it('lets exactly one of two simultaneous over-capacity creates succeed', async () => {
    const results = await Promise.all([
      send(
        organiser,
        'post',
        typesPath(eventId),
        ticketInput({ name: 'First', quantityTotal: 60 }),
      ),
      send(
        organiser,
        'post',
        typesPath(eventId),
        ticketInput({ name: 'Second', quantityTotal: 60 }),
      ),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const { total } = await db('ticket_types')
      .where({ event_id: eventId })
      .sum('quantity_total as total')
      .first();
    expect(Number(total)).toBe(60);
  });
});

describe('editing and deleting', () => {
  it('updates only the given fields and recomputes free/paid', async () => {
    const type = await createType(organiser, eventId);
    const res = await send(organiser, 'patch', `${typesPath(eventId)}/${type.id}`, {
      priceKes: 0,
      description: '',
    });
    expect(res.status).toBe(200);
    expect(res.body.ticketType).toMatchObject({
      name: 'Regular',
      priceKes: 0,
      isFree: true,
      description: null,
      quantityTotal: 40,
    });
    expect((await send(organiser, 'patch', `${typesPath(eventId)}/${type.id}`, {})).status).toBe(
      400,
    );
    expect(
      (await send(organiser, 'patch', `${typesPath(eventId)}/${type.id}`, { quantityReserved: 0 }))
        .status,
    ).toBe(400);
  });

  it('protects tickets already issued: no shrinking below them, no deleting', async () => {
    await setStatus(organiser, eventId, 'published');
    const type = await createType(organiser, eventId, {
      name: 'Free entry',
      priceKes: 0,
      quantityTotal: 5,
    });
    const ticketType = await db('ticket_types').where({ id: type.id }).first();
    for (let i = 0; i < 2; i += 1) {
      await createConfirmedOrder(db, {
        kind: 'free_claim',
        buyerId: await createUser(db, 'attendee'),
        ticketType,
      });
    }
    const list = (await send(organiser, 'get', typesPath(eventId))).body.ticketTypes;
    expect(list[0]).toMatchObject({ quantityIssued: 2, remaining: 3 });

    const shrink = await send(organiser, 'patch', `${typesPath(eventId)}/${type.id}`, {
      quantityTotal: 1,
    });
    expect(shrink.status).toBe(409);
    expect(shrink.body).toEqual({ error: 'quantity_below_allocated' });
    expect(
      (await send(organiser, 'patch', `${typesPath(eventId)}/${type.id}`, { quantityTotal: 2 }))
        .status,
    ).toBe(200);

    const del = await send(organiser, 'delete', `${typesPath(eventId)}/${type.id}`);
    expect(del.status).toBe(409);
    expect(del.body).toEqual({ error: 'ticket_type_in_use' });
    expect(await db('ticket_types').where({ id: type.id }).first()).toBeDefined();
  });

  it('deletes an unused ticket type', async () => {
    const type = await createType(organiser, eventId);
    const res = await send(organiser, 'delete', `${typesPath(eventId)}/${type.id}`);
    expect(res.status).toBe(204);
    expect(await db('ticket_types').where({ id: type.id }).first()).toBeUndefined();
    expect((await send(organiser, 'delete', `${typesPath(eventId)}/${type.id}`)).status).toBe(404);
  });

  it('TKT-05 (revised): allows changes while draft, published or ongoing, not once cancelled', async () => {
    const type = await createType(organiser, eventId);
    await setStatus(organiser, eventId, 'published');
    expect(
      (await send(organiser, 'patch', `${typesPath(eventId)}/${type.id}`, { priceKes: 2000 }))
        .status,
    ).toBe(200);
    await setStatus(organiser, eventId, 'ongoing');
    const late = await send(organiser, 'post', typesPath(eventId), ticketInput({ name: 'Late' }));
    expect(late.status).toBe(201);
    expect(
      (await send(organiser, 'patch', `${typesPath(eventId)}/${type.id}`, { priceKes: 2500 }))
        .status,
    ).toBe(200);
    expect(
      (await send(organiser, 'delete', `${typesPath(eventId)}/${late.body.ticketType.id}`)).status,
    ).toBe(204);
    await setStatus(organiser, eventId, 'cancelled');
    for (const [method, path, body] of [
      ['post', typesPath(eventId), ticketInput({ name: 'Later' })],
      ['patch', `${typesPath(eventId)}/${type.id}`, { priceKes: 1 }],
      ['delete', `${typesPath(eventId)}/${type.id}`],
    ]) {
      const res = await send(organiser, method, path, body);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'ticket_types_locked' });
    }
    // Reading is still allowed.
    expect((await send(organiser, 'get', typesPath(eventId))).status).toBe(200);
  });

  it('returns 404 for malformed ticket type ids', async () => {
    for (const id of ['not-a-uuid', "1' OR '1'='1"]) {
      const res = await send(
        organiser,
        'patch',
        `${typesPath(eventId)}/${encodeURIComponent(id)}`,
        {
          name: 'x',
        },
      );
      expect(res.status).toBe(404);
    }
  });
});
