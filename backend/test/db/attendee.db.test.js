// Integration tests for Stage 9: public event discovery, free ticket claims and My Tickets
// (FR-06, FR-08, EVT-01, TKT-01, TKT-03, TKT-04, ACC-05, SEC-07, ST-02), through the real app
// against the TEST database. All data is synthetic.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import {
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

// An anonymous browser with a pre-auth CSRF token.
async function visitor() {
  const user = { jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  return user;
}

async function signIn(role) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  if (role === 'gate_staff') await markAccountSetUp(db, account.id);
  const user = await visitor();
  user.id = account.id;
  user.email = account.email;
  const res = await send(user, 'post', '/auth/login', { email: account.email, password: PASSWORD });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

const claimPath = (eventId, typeId) => `/events/${eventId}/ticket-types/${typeId}/claim`;
const claim = (user, eventId, typeId) => send(user, 'post', claimPath(eventId, typeId), {});

let organiserId;
let published;
let freeType;
let paidType;
let privateFreeType;

beforeEach(async () => {
  organiserId = await createUser(db, 'organiser');
  published = await createEvent(db, organiserId, { capacity: 500, status: 'published' });
  freeType = await createTicketType(db, published, { name: 'Community', priceKes: 0, total: 50 });
  paidType = await createTicketType(db, published, { name: 'VIP', priceKes: 3000, total: 20 });
  privateFreeType = await createTicketType(db, published, {
    name: 'Guest list',
    priceKes: 0,
    total: 10,
    isPublic: false,
  });
});

describe('public event discovery (FR-06, EVT-01)', () => {
  // FB-06/FB-20: upcoming = Published and Ongoing (on sale); past = Completed; drafts and
  // cancelled events are never public. The organiser's public identity is shown (FB-01:
  // every card links to the organiser profile); inventory and capacity never are.
  it('lists upcoming (published, ongoing) and past (completed) events, with no internal fields', async () => {
    const byStatus = {};
    for (const status of ['draft', 'ongoing', 'completed', 'cancelled']) {
      byStatus[status] = await createEvent(db, organiserId, { status });
    }
    // Scoped to this organiser: the shared test database holds many events.
    const res = await request(app).get(`/api/events?organiserId=${organiserId}`);
    expect(res.status).toBe(200);
    const ids = res.body.events.map((e) => e.id);
    expect(ids).toContain(published);
    expect(ids).toContain(byStatus.ongoing);
    for (const status of ['draft', 'completed', 'cancelled'])
      expect(ids).not.toContain(byStatus[status]);

    const past = (
      await request(app).get(`/api/events?scope=past&organiserId=${organiserId}`)
    ).body.events.map((e) => e.id);
    expect(past).toContain(byStatus.completed);
    for (const status of ['draft', 'ongoing', 'cancelled'])
      expect(past).not.toContain(byStatus[status]);
    expect(past).not.toContain(published);

    const event = res.body.events.find((e) => e.id === published);
    expect(Object.keys(event).sort()).toEqual(
      [
        'categories',
        'endsAt',
        'hasTickets',
        'id',
        'mainImage',
        'onSale',
        'organiser',
        'priceFrom',
        'remainingTickets',
        'soldOut',
        'startsAt',
        'status',
        'title',
        'venue',
        'venueAddress',
        'venueLocation',
      ].sort(),
    );
    expect(Object.keys(event.organiser).sort()).toEqual(['avatarUrl', 'id', 'name']);
    // The private Guest list (also free) never shapes public data: price from the public types.
    expect(event).toMatchObject({ priceFrom: 0, hasTickets: true, soldOut: false });
    // FB-05: remaining capacity only when the organiser switches it on (off by default).
    expect(event.remainingTickets).toBeNull();
    expect(res.text).not.toMatch(/capacity|quantity|issued|reserved|email|phone/i);
  });

  it('shows a published event with its public ticket types and availability labels only', async () => {
    const ten = await createTicketType(db, published, { name: 'Last ten', priceKes: 0, total: 10 });
    const eleven = await createTicketType(db, published, {
      name: 'Eleven',
      priceKes: 0,
      total: 11,
    });
    const res = await request(app).get(`/api/events/${published}`);
    expect(res.status).toBe(200);
    const types = res.body.event.ticketTypes;
    expect(types.map((t) => t.name)).not.toContain('Guest list');
    expect(types.find((t) => t.id === eleven.id)).toMatchObject({ availability: 'available' });
    expect(types.find((t) => t.id === eleven.id)).not.toHaveProperty('remaining');
    expect(types.find((t) => t.id === ten.id)).toMatchObject({
      availability: 'low',
      remaining: 10,
    });
    expect(types.find((t) => t.id === paidType.id)).toMatchObject({
      priceKes: 3000,
      isFree: false,
    });
    expect(res.text).not.toMatch(/quantity|issued|reserved|capacity|email|phone/i);
  });

  it('shows ongoing and completed events (FB-06, FB-20) but 404s drafts, cancelled, unknown and malformed ids', async () => {
    for (const status of ['ongoing', 'completed']) {
      const id = await createEvent(db, organiserId, { status });
      const res = await request(app).get(`/api/events/${id}`);
      expect(res.status).toBe(200);
      expect(res.body.event).toMatchObject({ status, onSale: status === 'ongoing' });
    }
    for (const status of ['draft', 'cancelled']) {
      const id = await createEvent(db, organiserId, { status });
      expect((await request(app).get(`/api/events/${id}`)).status).toBe(404);
    }
    for (const id of [randomUUID(), 'not-a-uuid', "1' OR '1'='1"]) {
      expect((await request(app).get(`/api/events/${encodeURIComponent(id)}`)).status).toBe(404);
    }
  });
});

describe('free ticket claims (TKT-01, TKT-04)', () => {
  it('requires a signed-in attendee and the CSRF token', async () => {
    const anon = await visitor();
    expect((await claim(anon, published, freeType.id)).status).toBe(401);
    for (const role of ['organiser', 'gate_staff']) {
      const user = await signIn(role);
      expect((await claim(user, published, freeType.id)).status).toBe(403);
    }
    const attendee = await signIn('attendee');
    const noCsrf = await send(
      { ...attendee, csrf: undefined },
      'post',
      claimPath(published, freeType.id),
      {},
    );
    expect(noCsrf.status).toBe(403);
  });

  it('issues exactly one valid ticket with a random token and no personal data', async () => {
    const attendee = await signIn('attendee');
    const res = await claim(attendee, published, freeType.id);
    expect(res.status).toBe(201);
    const { ticket } = res.body;
    expect(ticket).toMatchObject({
      status: 'valid',
      kind: 'free_claim',
      ticketTypeName: 'Community',
      event: { id: published, status: 'published' },
    });
    expect(ticket.qrToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const personal of [attendee.id, attendee.email, published, freeType.id]) {
      expect(ticket.qrToken).not.toContain(personal);
    }

    const order = await db('orders').where({ buyer_id: attendee.id }).first();
    expect(order).toMatchObject({
      kind: 'free_claim',
      status: 'confirmed',
      quantity: 1,
      total_kes: 0,
    });
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(1);
    expect((await db('ticket_types').where({ id: freeType.id }).first()).quantity_issued).toBe(1);

    const event = await send(attendee, 'get', `/events/${published}`);
    expect(event.body.event.ticketTypes.find((t) => t.id === freeType.id).claimedTicketId).toBe(
      ticket.id,
    );
  });

  it('allows one claim per attendee per ticket type, permanently', async () => {
    const attendee = await signIn('attendee');
    expect((await claim(attendee, published, freeType.id)).status).toBe(201);
    const again = await claim(attendee, published, freeType.id);
    expect(again.status).toBe(409);
    expect(again.body).toEqual({ error: 'already_claimed' });
    // A different free type of the same event is a separate claim.
    const other = await createTicketType(db, published, { name: 'Early', priceKes: 0, total: 5 });
    expect((await claim(attendee, published, other.id)).status).toBe(201);
    expect(await db('tickets').where({ attendee_id: attendee.id })).toHaveLength(2);
  });

  it('refuses paid, private, unknown and cross-event ticket types', async () => {
    const attendee = await signIn('attendee');
    const paid = await claim(attendee, published, paidType.id);
    expect(paid.status).toBe(409);
    expect(paid.body).toEqual({ error: 'ticket_type_not_free' });
    expect((await claim(attendee, published, privateFreeType.id)).status).toBe(404);
    expect((await claim(attendee, published, randomUUID())).status).toBe(404);
    const otherEvent = await createEvent(db, organiserId, { status: 'published' });
    expect((await claim(attendee, otherEvent, freeType.id)).status).toBe(404);
    expect(await db('orders').where({ buyer_id: attendee.id })).toHaveLength(0);
  });

  // FB-06: Ongoing events stay on sale; drafts, cancelled and completed events never are.
  it('refuses claims for events that are not on sale, and allows Ongoing ones', async () => {
    const attendee = await signIn('attendee');
    const paths = {
      draft: [],
      ongoing: ['published', 'ongoing'],
      cancelled: ['cancelled'],
      completed: ['published', 'ongoing', 'completed'],
    };
    for (const [status, path] of Object.entries(paths)) {
      const eventId = await createEvent(db, organiserId, { status: 'draft' });
      const type = await createTicketType(db, eventId, { priceKes: 0, total: 5 });
      for (const next of path) await db('events').where({ id: eventId }).update({ status: next });
      expect((await claim(attendee, eventId, type.id)).status).toBe(
        status === 'ongoing' ? 201 : 404,
      );
    }
  });

  it('reports sold out, and the event shows it', async () => {
    const lastOne = await createTicketType(db, published, {
      name: 'Last one',
      priceKes: 0,
      total: 1,
    });
    const first = await signIn('attendee');
    const second = await signIn('attendee');
    expect((await claim(first, published, lastOne.id)).status).toBe(201);
    const res = await claim(second, published, lastOne.id);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'sold_out' });
    const event = (await request(app).get(`/api/events/${published}`)).body.event;
    expect(event.ticketTypes.find((t) => t.id === lastOne.id)).toMatchObject({
      availability: 'sold_out',
    });
  });

  it('lets only one of two simultaneous claims by the same attendee succeed', async () => {
    const attendee = await signIn('attendee');
    const results = await Promise.all([
      claim(attendee, published, freeType.id),
      claim(attendee, published, freeType.id),
      claim(attendee, published, freeType.id),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await db('tickets').where({ attendee_id: attendee.id })).toHaveLength(1);
  });

  it('never oversells the last ticket to simultaneous attendees', async () => {
    const lastOne = await createTicketType(db, published, { name: 'Final', priceKes: 0, total: 1 });
    const attendees = await Promise.all([
      signIn('attendee'),
      signIn('attendee'),
      signIn('attendee'),
    ]);
    const results = await Promise.all(attendees.map((a) => claim(a, published, lastOne.id)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect((await db('ticket_types').where({ id: lastOne.id }).first()).quantity_issued).toBe(1);
  });
});

describe('My Tickets (FR-08, ACC-05)', () => {
  it('lists only the attendee’s own tickets', async () => {
    const mine = await signIn('attendee');
    const theirs = await signIn('attendee');
    const myTicket = (await claim(mine, published, freeType.id)).body.ticket;
    const theirTicket = (await claim(theirs, published, freeType.id)).body.ticket;

    const list = await send(mine, 'get', '/me/tickets');
    expect(list.status).toBe(200);
    expect(list.body.tickets.map((t) => t.id)).toEqual([myTicket.id]);
    expect(list.text).not.toContain(theirTicket.qrToken);

    expect((await send(mine, 'get', `/me/tickets/${myTicket.id}`)).body.ticket.qrToken).toBe(
      myTicket.qrToken,
    );
    const foreign = await send(mine, 'get', `/me/tickets/${theirTicket.id}`);
    expect(foreign.status).toBe(404);
    expect(foreign.text).not.toContain(theirTicket.qrToken);
    expect((await send(mine, 'get', '/me/tickets/not-a-uuid')).status).toBe(404);
  });

  it('is for signed-in attendees only', async () => {
    expect((await request(app).get('/api/me/tickets')).status).toBe(401);
    const organiser = await signIn('organiser');
    expect((await send(organiser, 'get', '/me/tickets')).status).toBe(403);
  });
});
