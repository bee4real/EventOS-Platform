// Stage 14 phase 3: cancelled events — summary before cancelling and the read-only manual
// refund list after (OPEN-10 decision 3). Through the real app against the TEST database.
// All data is synthetic; nothing is ever refunded or sent to a payment provider.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
  markPending,
  newReceipt,
  settleSuccess,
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

async function signIn(role) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  const user = { id: account.id, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email: account.email, password: PASSWORD });
  user.csrf = res.body.csrfToken;
  return user;
}

// A published event with: 2 paid orders (2 + 1 tickets, KES 3,000 in all), one paid order
// still waiting for M-Pesa, one free claim and 2 complimentary tickets.
async function eventWithSales(organiser) {
  const eventId = await createEvent(db, organiser.id, { status: 'published', capacity: 50 });
  const regular = await createTicketType(db, eventId, { name: 'Regular', priceKes: 1000 });
  const free = await createTicketType(db, eventId, { name: 'Community', priceKes: 0 });
  const paid = [];
  const receipts = [];
  for (const quantity of [2, 1]) {
    const order = await createOrder(db, {
      buyerId: await createUser(db, 'attendee'),
      ticketType: regular,
      quantity,
    });
    const attempt = await createAttempt(db, order);
    await markPending(db, attempt.id);
    const receipt = newReceipt(); // unique across the test database
    await settleSuccess(db, attempt.id, { receipt });
    paid.push(order.id);
    receipts.push(receipt);
  }
  await createOrder(db, { buyerId: await createUser(db, 'attendee'), ticketType: regular });
  await createConfirmedOrder(db, {
    kind: 'free_claim',
    buyerId: await createUser(db, 'attendee'),
    ticketType: free,
  });
  await createConfirmedOrder(db, {
    kind: 'complimentary',
    buyerId: await createUser(db, 'attendee'),
    ticketType: regular,
    quantity: 2,
    issuedBy: organiser.id,
  });
  return { eventId, paid, receipts };
}

const cancel = (organiser, eventId) =>
  send(organiser, 'post', `/organiser/events/${eventId}/status`, { status: 'cancelled' });

describe('before cancelling: what it affects', () => {
  it('counts paid, free and complimentary tickets, money collected and payments in progress', async () => {
    const organiser = await signIn('organiser');
    const { eventId } = await eventWithSales(organiser);
    const res = await send(organiser, 'get', `/organiser/events/${eventId}/cancellation-summary`);
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({
      tickets: { paid: 3, free: 1, complimentary: 2, checkedIn: 0 },
      paidOrders: 2,
      paidTotalKes: 3000,
      paymentsInProgress: 1,
    });
  });
});

describe('after cancelling: the manual refund list', () => {
  it('lists only confirmed paid orders, with masked phone numbers, and changes nothing', async () => {
    const organiser = await signIn('organiser');
    const { eventId, paid, receipts } = await eventWithSales(organiser);
    const before = await send(organiser, 'get', `/organiser/events/${eventId}/manual-refunds`);
    expect(before.body).toEqual({ applies: false, orders: [], totalKes: 0 });

    expect((await cancel(organiser, eventId)).status).toBe(200);
    const res = await send(organiser, 'get', `/organiser/events/${eventId}/manual-refunds`);
    expect(res.status).toBe(200);
    expect(res.body.applies).toBe(true);
    expect(res.body.totalKes).toBe(3000);
    expect(res.body.orders.map((o) => o.id)).toEqual(paid);
    expect(res.body.orders[0]).toMatchObject({
      ticketTypeName: 'Regular',
      quantity: 2,
      amountKes: 2000,
      receipt: receipts[0],
      phone: '2547****001',
    });
    expect(res.body.orders[0].reference).toMatch(/^[A-Z0-9]{1,12}$/);
    expect(JSON.stringify(res.body)).not.toContain('254700000001'); // never the full number

    // Read-only: no order, payment or ticket was changed by cancelling or listing.
    const orders = await db('orders').whereIn('id', paid);
    expect(orders.every((o) => o.status === 'confirmed')).toBe(true);
    const attempts = await db('payment_attempts').whereIn('order_id', paid);
    expect(attempts.every((a) => a.refund_due === false)).toBe(true);
    const tickets = await db('tickets').where({ event_id: eventId });
    expect(tickets.every((t) => t.status === 'valid')).toBe(true);
  });

  it('is for the event owner only', async () => {
    const organiser = await signIn('organiser');
    const { eventId } = await eventWithSales(organiser);
    await cancel(organiser, eventId);
    const stranger = await signIn('organiser');
    const attendee = await signIn('attendee');
    for (const path of ['cancellation-summary', 'manual-refunds']) {
      expect((await send(stranger, 'get', `/organiser/events/${eventId}/${path}`)).status).toBe(
        404,
      );
      expect((await send(attendee, 'get', `/organiser/events/${eventId}/${path}`)).status).toBe(
        403,
      );
      expect(
        (await send({ jar: new CookieJar() }, 'get', `/organiser/events/${eventId}/${path}`))
          .status,
      ).toBe(401);
    }
  });
});

describe("attendees' tickets for a cancelled event", () => {
  it('show the event as cancelled, and the gate refuses them', async () => {
    const organiser = await signIn('organiser');
    const eventId = await createEvent(db, organiser.id, { status: 'published' });
    const type = await createTicketType(db, eventId, { priceKes: 0 });
    const attendee = await signIn('attendee');
    const { tickets } = await createConfirmedOrder(db, {
      kind: 'free_claim',
      buyerId: attendee.id,
      ticketType: type,
    });
    await cancel(organiser, eventId);
    const mine = await send(attendee, 'get', `/me/tickets/${tickets[0].id}`);
    expect(mine.body.ticket.event.status).toBe('cancelled');

    const staffId = await createUser(db, 'gate_staff');
    const [assignment] = await db('event_staff')
      .insert({ event_id: eventId, staff_user_id: staffId, assigned_by: organiser.id })
      .returning('id');
    await expect(
      db('check_ins').insert({
        ticket_id: tickets[0].id,
        event_id: eventId,
        assignment_id: assignment.id,
        gate_staff_id: staffId,
        entrance_label: 'Main gate',
      }),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
