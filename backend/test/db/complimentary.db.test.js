// Stage 14 phase 1: complimentary tickets through the real app against the TEST database
// (TKT-02, TKT-03, SEC-05, ST-02, ST-04, DB-06). All data is synthetic.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import {
  createEvent,
  createTicketType,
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

async function signIn(role, options) {
  const account = await createUserWithPassword(db, role, PASSWORD, options);
  if (role === 'gate_staff') await markAccountSetUp(db, account.id); // needed to sign in
  const user = { id: account.id, email: account.email, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email: account.email, password: PASSWORD });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

const path = (eventId) => `/organiser/events/${eventId}/complimentary`;

async function setup({ status = 'published', vip = {} } = {}) {
  const organiser = await signIn('organiser');
  const eventId = await createEvent(db, organiser.id, { status, capacity: 50 });
  const types = {
    vip: await createTicketType(db, eventId, { name: 'VIP', priceKes: 5000, total: 5, ...vip }),
    guest: await createTicketType(db, eventId, {
      name: 'Guest list',
      priceKes: 0,
      isPublic: false,
    }),
  };
  const guest = await signIn('attendee', {
    email: `Guest.${randomUUID()}@Example.test`, // stored with capitals: lookup ignores case
  });
  return { organiser, eventId, types, guest };
}

describe('issuing complimentary tickets (TKT-02)', () => {
  it("issues tickets on a paid type into the attendee's My Tickets, at no charge", async () => {
    const { organiser, eventId, types, guest } = await setup();
    const res = await send(organiser, 'post', path(eventId), {
      ticketTypeId: types.vip.id,
      email: `  ${guest.email.toUpperCase()} `,
      quantity: 3,
    });
    expect(res.status).toBe(201);
    expect(res.body.issued).toMatchObject({
      attendeeEmail: guest.email,
      ticketTypeId: types.vip.id,
      ticketTypeName: 'VIP',
      quantity: 3,
      listPriceKes: 5000,
    });
    // Only what the organiser needs: no names, phones, ids of the attendee or QR tokens.
    expect(Object.keys(res.body.issued).sort()).toEqual(
      [
        'attendeeEmail',
        'id',
        'issuedAt',
        'listPriceKes',
        'quantity',
        'ticketTypeId',
        'ticketTypeName',
      ].sort(),
    );

    const order = await db('orders').where({ id: res.body.issued.id }).first();
    expect(order).toMatchObject({
      kind: 'complimentary',
      buyer_id: guest.id,
      issued_by: organiser.id,
      unit_price_kes: 0,
      total_kes: 0,
      list_price_kes: 5000,
      status: 'confirmed',
    });
    expect(await db('payment_attempts').where({ order_id: order.id })).toEqual([]);
    expect((await db('ticket_types').where({ id: types.vip.id }).first()).quantity_issued).toBe(3);

    const mine = await send(guest, 'get', '/me/tickets');
    expect(mine.body.tickets.filter((t) => t.kind === 'complimentary')).toHaveLength(3);

    // Never revenue; reported separately as complimentary value (Stage 12 D4).
    const { report } = (await send(organiser, 'get', `/organiser/events/${eventId}/analytics`))
      .body;
    expect(report.revenue).toMatchObject({ grossKes: 0, complimentaryValueKes: 15000 });
    expect(report.tickets).toMatchObject({ complimentary: 3, sold: 0 });
  });

  it('allows private types and draft events, and lists what was issued', async () => {
    const { organiser, eventId, types, guest } = await setup({ status: 'draft' });
    const res = await send(organiser, 'post', path(eventId), {
      ticketTypeId: types.guest.id,
      email: guest.email,
      quantity: 1,
    });
    expect(res.status).toBe(201);
    const list = await send(organiser, 'get', path(eventId));
    expect(list.body.issued).toEqual([res.body.issued]);
  });

  it('never oversells, even with simultaneous requests', async () => {
    const { organiser, eventId, types, guest } = await setup();
    const body = { ticketTypeId: types.vip.id, email: guest.email, quantity: 3 };
    const results = await Promise.all([
      send(organiser, 'post', path(eventId), body),
      send(organiser, 'post', path(eventId), body),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409).body.error).toBe('not_enough_tickets');
    expect((await db('ticket_types').where({ id: types.vip.id }).first()).quantity_issued).toBe(3);
  });

  it('refuses more tickets than are left', async () => {
    const { organiser, eventId, types, guest } = await setup({ vip: { total: 2 } });
    const res = await send(organiser, 'post', path(eventId), {
      ticketTypeId: types.vip.id,
      email: guest.email,
      quantity: 3,
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('not_enough_tickets');
  });

  it.each(['completed', 'cancelled'])('refuses a %s event', async (status) => {
    const { organiser, eventId, types, guest } = await setup({ status });
    const res = await send(organiser, 'post', path(eventId), {
      ticketTypeId: types.vip.id,
      email: guest.email,
      quantity: 1,
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('event_not_issuable');
  });

  it('only issues to active attendee accounts, revealing nothing else about others', async () => {
    const { organiser, eventId, types } = await setup();
    const otherOrganiser = await createUserWithPassword(db, 'organiser', PASSWORD);
    const staff = await createUserWithPassword(db, 'gate_staff', PASSWORD);
    for (const email of [
      `nobody.${randomUUID()}@example.test`,
      otherOrganiser.email,
      staff.email,
    ]) {
      const res = await send(organiser, 'post', path(eventId), {
        ticketTypeId: types.vip.id,
        email,
        quantity: 1,
      });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'attendee_not_found' });
    }
  });

  it("refuses another event's ticket type", async () => {
    const { organiser, eventId, guest } = await setup();
    const elsewhere = await setup();
    const res = await send(organiser, 'post', path(eventId), {
      ticketTypeId: elsewhere.types.vip.id,
      email: guest.email,
      quantity: 1,
    });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('ticket_type_not_found');
  });
});

describe('complimentary access and validation (SEC-05, ST-02, ST-04)', () => {
  it('is for the event owner only', async () => {
    const { eventId, types, guest } = await setup();
    const stranger = await signIn('organiser');
    const staff = await signIn('gate_staff');
    const body = { ticketTypeId: types.vip.id, email: guest.email, quantity: 1 };
    expect((await send(stranger, 'post', path(eventId), body)).status).toBe(404);
    expect((await send(stranger, 'get', path(eventId))).status).toBe(404);
    for (const user of [guest, staff]) {
      expect((await send(user, 'post', path(eventId), body)).status).toBe(403);
      expect((await send(user, 'get', path(eventId))).status).toBe(403);
    }
    expect((await send({ jar: new CookieJar() }, 'get', path(eventId))).status).toBe(401);
    expect(await db('orders').where({ event_id: eventId })).toEqual([]);
  });

  it.each([
    [{ quantity: 0 }],
    [{ quantity: 1001 }], // FB-04: up to 1,000 per issue (was 5)
    [{ quantity: 1.5 }],
    [{ quantity: '2' }],
    [{ email: 'not-an-email' }],
    [{ ticketTypeId: 'not-a-uuid' }],
    [{ issuedBy: randomUUID() }],
    [{ buyerId: randomUUID() }],
  ])('rejects %o', async (change) => {
    const { organiser, eventId, types, guest } = await setup();
    const res = await send(organiser, 'post', path(eventId), {
      ticketTypeId: types.vip.id,
      email: guest.email,
      quantity: 1,
      ...change,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('validation_failed');
    expect(await db('orders').where({ event_id: eventId })).toEqual([]);
  });
});
