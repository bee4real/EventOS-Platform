// Demo-feedback phase 2 through the real app against the TEST database (all synthetic):
// FB-03 group tickets, FB-04 complimentary limits, FB-12 upgrades, FB-16 gate sales,
// FB-19 guest lookup, FB-21 transfers. M-Pesa is a fake Daraja (never a real payment).
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { createPaymentsService } from '../../src/payments/payments.service.js';
import { createUserWithPassword, expectDbError, markAccountSetUp } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
const CALLBACK_TOKEN = 'fakeCallbackTokenForDbTestsOnly_0123456789abcdefgh';
const DAY = 24 * 60 * 60 * 1000;

let db;
let app;
let payments;
const pushes = [];
const outcomes = new Map(); // checkoutRequestId -> STK Query answer (fake Daraja)

beforeAll(() => {
  db = createTestDb();
  const stk = {
    async push(details) {
      const ids = {
        merchantRequestId: `m-${randomUUID()}`,
        checkoutRequestId: `ws_CO_${randomUUID().replace(/-/g, '')}`,
      };
      pushes.push({ ...details, ...ids });
      return ids;
    },
    async query(checkoutRequestId) {
      return outcomes.get(checkoutRequestId) ?? { outcome: 'unknown', reason: 'processing' };
    },
  };
  payments = createPaymentsService({
    db: () => db,
    stk,
    callbackToken: CALLBACK_TOKEN,
    logger: { warn: () => {} },
  });
  const auth = createAuth({ db: () => db, config: testAuthConfig() });
  app = createApp({
    auth,
    routers: createApiRouters({
      auth,
      db: () => db,
      loginLimiter: createLoginRateLimiter(),
      payments,
      venueSearch: { search: vi.fn() },
    }),
    checkDatabase: vi.fn(),
  });
});
afterAll(async () => {
  await payments.settled();
  await db.destroy();
});

async function send(user, method, path, body) {
  let req = request(app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (user.jar.header()) req = req.set('Cookie', user.jar.header());
  if (user.csrf) req = req.set('X-CSRF-Token', user.csrf);
  return user.jar.store(await (body === undefined ? req : req.send(body)));
}

async function signIn(role, { phone } = {}) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  if (phone) await db('users').where({ id: account.id }).update({ phone });
  if (role === 'gate_staff') await markAccountSetUp(db, account.id);
  const user = { id: account.id, email: account.email, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email: account.email, password: PASSWORD });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

const uniquePhone = () => `07${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

async function publishedEvent(owner, overrides = {}) {
  const created = await send(owner, 'post', '/organiser/events', {
    title: 'Synthetic Phase Two Night',
    venue: 'Test Hall',
    startsAt: new Date(Date.now() + 5 * DAY).toISOString(),
    capacity: 200,
    ...overrides,
  });
  expect(created.status).toBe(201);
  return created.body.event;
}
const publish = (owner, event) =>
  send(owner, 'post', `/organiser/events/${event.id}/status`, { status: 'published' });

async function addType(owner, event, body) {
  const res = await send(owner, 'post', `/organiser/events/${event.id}/ticket-types`, {
    isPublic: true,
    ...body,
  });
  expect(res.status).toBe(201);
  return res.body.ticketType;
}

// Delivers a Safaricom callback for the latest payment attempt of an order.
async function payOrder(orderId, { resultCode = 0 } = {}) {
  const attempt = await db('payment_attempts')
    .where({ order_id: orderId })
    .orderBy('created_at', 'desc')
    .first();
  outcomes.set(attempt.checkout_request_id, {
    outcome: 'final',
    status: resultCode === 0 ? 'succeeded' : 'cancelled',
    resultCode,
    resultDesc: resultCode === 0 ? 'The service request is processed successfully.' : 'Cancelled',
  });
  const res = await request(app)
    .post(`/api/payments/stk/callback/${CALLBACK_TOKEN}`)
    .send({
      Body: {
        stkCallback: {
          MerchantRequestID: attempt.merchant_request_id,
          CheckoutRequestID: attempt.checkout_request_id,
          ResultCode: resultCode,
          ResultDesc:
            resultCode === 0 ? 'The service request is processed successfully.' : 'Cancelled',
          ...(resultCode === 0
            ? {
                CallbackMetadata: {
                  Item: [
                    { Name: 'Amount', Value: attempt.amount_kes },
                    {
                      Name: 'MpesaReceiptNumber',
                      Value: `T${randomUUID().slice(0, 9).replace(/-/g, '').toUpperCase()}`,
                    },
                    { Name: 'TransactionDate', Value: 20261115120000 },
                    { Name: 'PhoneNumber', Value: Number(attempt.phone_number) },
                  ],
                },
              }
            : {}),
        },
      },
    });
  await payments.settled();
  return res;
}

async function assignStaff(owner, event) {
  const staff = await signIn('gate_staff');
  const account = await db('users').where({ id: staff.id }).first('email');
  expect(
    (await send(owner, 'post', `/organiser/events/${event.id}/staff`, { email: account.email }))
      .status,
  ).toBe(201);
  return staff;
}

const scan = (staff, event, token) =>
  send(staff, 'post', `/gate/events/${event.id}/scans`, { token, entranceLabel: 'North gate' });

describe('group tickets (FB-03)', () => {
  it('count seats against capacity and issue one QR ticket per person', async () => {
    const owner = await signIn('organiser');
    const event = await publishedEvent(owner, { capacity: 10 });
    const tooBig = await send(owner, 'post', `/organiser/events/${event.id}/ticket-types`, {
      name: 'Group of 4',
      priceKes: 0,
      isPublic: true,
      quantityTotal: 3,
      groupSize: 4,
    });
    expect(tooBig.status).toBe(409); // 12 people > capacity 10
    const group = await addType(owner, event, {
      name: 'Group of 4',
      priceKes: 0,
      quantityTotal: 2,
      groupSize: 4,
    });
    expect(group).toMatchObject({ groupSize: 4, quantityTotal: 2, seatsTotal: 8, remaining: 2 });
    await publish(owner, event);

    const attendee = await signIn('attendee');
    expect(
      (await send(attendee, 'post', `/events/${event.id}/ticket-types/${group.id}/claim`, {}))
        .status,
    ).toBe(201);
    const mine = (await send(attendee, 'get', '/me/tickets')).body.tickets.filter(
      (t) => t.event.id === event.id,
    );
    expect(mine).toHaveLength(4);
    expect(new Set(mine.map((t) => t.qrToken)).size).toBe(4);
    const publicType = (await request(app).get(`/api/events/${event.id}`)).body.event
      .ticketTypes[0];
    expect(publicType).toMatchObject({ groupSize: 4, availability: 'low', remaining: 1 });
    // The group size can no longer change once tickets exist.
    expect(
      (
        await send(owner, 'patch', `/organiser/events/${event.id}/ticket-types/${group.id}`, {
          groupSize: 2,
          quantityTotal: 4,
        })
      ).status,
    ).toBe(409);
  });
});

describe('complimentary tickets beyond five (FB-04)', () => {
  it('issues more than five at once, records who issued them, and still enforces capacity', async () => {
    const owner = await signIn('organiser');
    const event = await publishedEvent(owner, { capacity: 30 });
    const vip = await addType(owner, event, {
      name: 'VIP',
      priceKes: 3000,
      isPublic: false,
      quantityTotal: 20,
    });
    const guest = await signIn('attendee');
    const email = (await db('users').where({ id: guest.id }).first('email')).email;
    const res = await send(owner, 'post', `/organiser/events/${event.id}/complimentary`, {
      ticketTypeId: vip.id,
      email,
      quantity: 12,
    });
    expect(res.status).toBe(201);
    const order = await db('orders').where({ id: res.body.issued.id }).first();
    expect(order).toMatchObject({
      kind: 'complimentary',
      quantity: 12,
      total_kes: 0,
      issued_by: owner.id,
      acted_by: owner.id,
    });
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(12);
    const over = await send(owner, 'post', `/organiser/events/${event.id}/complimentary`, {
      ticketTypeId: vip.id,
      email,
      quantity: 9,
    });
    expect(over.status).toBe(409);
    expect(over.body.error).toBe('not_enough_tickets');
  });
});

describe('ticket transfers (FB-21)', () => {
  it('moves ownership and the QR code to another attendee; only the current holder can transfer', async () => {
    const owner = await signIn('organiser');
    const event = await publishedEvent(owner);
    const free = await addType(owner, event, { name: 'Free', priceKes: 0, quantityTotal: 10 });
    await publish(owner, event);
    const staff = await assignStaff(owner, event);
    const alice = await signIn('attendee');
    const bob = await signIn('attendee');
    const bobEmail = (await db('users').where({ id: bob.id }).first('email')).email;
    const aliceEmail = (await db('users').where({ id: alice.id }).first('email')).email;
    const claimed = await send(
      alice,
      'post',
      `/events/${event.id}/ticket-types/${free.id}/claim`,
      {},
    );
    const ticket = claimed.body.ticket;

    expect(
      (await send(alice, 'post', `/me/tickets/${ticket.id}/transfer`, { email: aliceEmail })).body
        .error,
    ).toBe('transfer_to_self');
    expect(
      (
        await send(alice, 'post', `/me/tickets/${ticket.id}/transfer`, {
          email: 'nobody@example.test',
        })
      ).status,
    ).toBe(404);
    expect(
      (await send(alice, 'post', `/me/tickets/${ticket.id}/transfer`, { email: bobEmail })).status,
    ).toBe(200);

    expect((await send(alice, 'get', `/me/tickets/${ticket.id}`)).status).toBe(404);
    const bobs = (await send(bob, 'get', `/me/tickets/${ticket.id}`)).body.ticket;
    expect(bobs.qrToken).not.toBe(ticket.qrToken);
    // Alice cannot take it back; her old QR code no longer works.
    expect(
      (await send(alice, 'post', `/me/tickets/${ticket.id}/transfer`, { email: aliceEmail }))
        .status,
    ).toBe(404);
    expect((await scan(staff, event, ticket.qrToken)).body.scan.result).toBe('invalid_token');
    // Bob (the current holder) may return it.
    expect(
      (await send(bob, 'post', `/me/tickets/${ticket.id}/transfer`, { email: aliceEmail })).status,
    ).toBe(200);
    expect(await db('ticket_transfers').where({ ticket_id: ticket.id })).toHaveLength(2);

    // A checked-in ticket cannot be transferred.
    const back = (await send(alice, 'get', `/me/tickets/${ticket.id}`)).body.ticket;
    expect((await scan(staff, event, back.qrToken)).body.scan.result).toBe('accepted');
    const refused = await send(alice, 'post', `/me/tickets/${ticket.id}/transfer`, {
      email: bobEmail,
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('ticket_not_transferable');
  });

  it('cannot change an owner outside the transfer function, and history is append-only', async () => {
    const owner = await signIn('organiser');
    const event = await publishedEvent(owner);
    const free = await addType(owner, event, { name: 'Free', priceKes: 0, quantityTotal: 5 });
    await publish(owner, event);
    const alice = await signIn('attendee');
    const bob = await signIn('attendee');
    const ticket = (
      await send(alice, 'post', `/events/${event.id}/ticket-types/${free.id}/claim`, {})
    ).body.ticket;
    await expectDbError(
      db('tickets').where({ id: ticket.id }).update({ holder_id: bob.id }),
      '23514',
    );
    await expectDbError(
      db('tickets')
        .where({ id: ticket.id })
        .update({ qr_token: 'x'.repeat(43) }),
      '23514',
    );
    await db.raw('SELECT transfer_ticket(?, ?, ?, ?)', [
      ticket.id,
      alice.id,
      bob.id,
      'y'.repeat(43),
    ]);
    const [row] = await db('ticket_transfers').where({ ticket_id: ticket.id });
    await expectDbError(db('ticket_transfers').where({ id: row.id }).del(), '23001');
    await expectDbError(
      db.raw('SELECT transfer_ticket(?, ?, ?, ?)', [ticket.id, alice.id, bob.id, 'z'.repeat(43)]),
      '23514',
    );
  });
});

describe('ticket upgrades (FB-12)', () => {
  async function setup() {
    const owner = await signIn('organiser');
    const event = await publishedEvent(owner);
    const regular = await addType(owner, event, {
      name: 'Regular',
      priceKes: 1000,
      quantityTotal: 10,
    });
    const vip = await addType(owner, event, { name: 'VIP', priceKes: 2500, quantityTotal: 5 });
    await publish(owner, event);
    const attendee = await signIn('attendee', { phone: '+254711000111' });
    const phone = uniquePhone();
    const checkout = await send(
      attendee,
      'post',
      `/events/${event.id}/ticket-types/${regular.id}/orders`,
      { quantity: 1, phone },
    );
    expect(checkout.status).toBe(201);
    await payOrder(checkout.body.order.id);
    const [ticket] = (await send(attendee, 'get', '/me/tickets')).body.tickets.filter(
      (t) => t.event.id === event.id,
    );
    const email = (await db('users').where({ id: attendee.id }).first('email')).email;
    return { owner, event, regular, vip, attendee, ticket, email, phone };
  }

  it('charges only the balance and keeps the original valid until the payment is confirmed', async () => {
    const { owner, event, vip, attendee, ticket, email, phone } = await setup();
    const found = await send(
      owner,
      'get',
      `/organiser/events/${event.id}/tickets?email=${encodeURIComponent(email)}`,
    );
    expect(found.body.tickets[0].upgradeOptions).toEqual([
      expect.objectContaining({ id: vip.id, balanceKes: 1500 }),
    ]);
    const started = await send(owner, 'post', `/organiser/events/${event.id}/upgrades`, {
      ticketId: ticket.id,
      targetTypeId: vip.id,
      phone,
    });
    expect(started.status).toBe(201);
    expect(started.body.order).toMatchObject({ status: 'pending_payment', totalKes: 1500 });
    expect(pushes.at(-1).amountKes).toBe(1500);
    // A second upgrade of the same ticket at the same time is refused (no double charge).
    const twice = await send(owner, 'post', `/organiser/events/${event.id}/upgrades`, {
      ticketId: ticket.id,
      targetTypeId: vip.id,
      phone,
    });
    expect(twice.status).toBe(409);
    // Still valid while the payment is pending.
    expect((await db('tickets').where({ id: ticket.id }).first()).status).toBe('valid');

    const orderId = started.body.order.id;
    await payOrder(orderId);
    await payOrder(orderId); // duplicate callback: processed once
    const original = await db('tickets').where({ id: ticket.id }).first();
    expect(original.status).toBe('upgraded');
    const replacement = await db('tickets').where({ order_id: orderId });
    expect(replacement).toHaveLength(1);
    expect(replacement[0]).toMatchObject({
      ticket_type_id: vip.id,
      holder_id: attendee.id,
      status: 'valid',
    });
    expect(replacement[0].qr_token).not.toBe(original.qr_token);

    const status = await send(owner, 'get', `/organiser/events/${event.id}/upgrades/${orderId}`);
    expect(status.body.order).toMatchObject({
      status: 'confirmed',
      upgradedTicketId: replacement[0].id,
    });
    // The attendee sees the new ticket; the old QR code is refused as replaced.
    const mine = (await send(attendee, 'get', '/me/tickets')).body.tickets;
    expect(mine.find((t) => t.id === ticket.id)).toMatchObject({
      status: 'upgraded',
      qrToken: null,
    });
    const staff = await assignStaff(owner, event);
    expect((await scan(staff, event, ticket.qrToken)).body.scan.result).toBe('ticket_replaced');
    expect((await scan(staff, event, replacement[0].qr_token)).body.scan.result).toBe('accepted');
  });

  it('leaves the original ticket valid when the payment fails', async () => {
    const { owner, event, vip, ticket, phone } = await setup();
    const started = await send(owner, 'post', `/organiser/events/${event.id}/upgrades`, {
      ticketId: ticket.id,
      targetTypeId: vip.id,
      phone,
    });
    await payOrder(started.body.order.id, { resultCode: 1032 });
    expect((await db('tickets').where({ id: ticket.id }).first()).status).toBe('valid');
    expect(await db('tickets').where({ order_id: started.body.order.id })).toHaveLength(0);
  });

  it('flags a refund (never issues) if the original was used before the payment arrived', async () => {
    const { owner, event, vip, ticket, phone } = await setup();
    const started = await send(owner, 'post', `/organiser/events/${event.id}/upgrades`, {
      ticketId: ticket.id,
      targetTypeId: vip.id,
      phone,
    });
    const staff = await assignStaff(owner, event);
    expect((await scan(staff, event, ticket.qrToken)).body.scan.result).toBe('accepted');
    await payOrder(started.body.order.id);
    const order = await db('orders').where({ id: started.body.order.id }).first();
    expect(order.status).toBe('refund_required');
    const attempt = await db('payment_attempts')
      .where({ order_id: order.id, status: 'succeeded' })
      .first();
    expect(attempt).toMatchObject({ refund_due: true, refund_reason: 'upgrade_ineligible' });
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(0);
    // The released VIP reservation is back in stock.
    expect((await db('ticket_types').where({ id: vip.id }).first()).quantity_reserved).toBe(0);
  });

  it('upgrades one person of a group on their own, charging only their share', async () => {
    const owner = await signIn('organiser');
    const event = await publishedEvent(owner);
    const group = await addType(owner, event, {
      name: 'Group of 4',
      priceKes: 2000,
      quantityTotal: 2,
      groupSize: 4,
    });
    const vip = await addType(owner, event, { name: 'VIP', priceKes: 2500, quantityTotal: 5 });
    await publish(owner, event);
    const attendee = await signIn('attendee');
    const phone = uniquePhone();
    const bought = await send(
      attendee,
      'post',
      `/events/${event.id}/ticket-types/${group.id}/orders`,
      {
        quantity: 1,
        phone,
      },
    );
    expect(bought.status).toBe(201);
    await payOrder(bought.body.order.id);
    const groupTickets = (await send(attendee, 'get', '/me/tickets')).body.tickets.filter(
      (t) => t.event.id === event.id,
    );
    expect(groupTickets).toHaveLength(4);
    const email = (await db('users').where({ id: attendee.id }).first('email')).email;
    const found = await send(
      owner,
      'get',
      `/organiser/events/${event.id}/tickets?email=${encodeURIComponent(email)}`,
    );
    // Each person's share of the group price is 500, so VIP costs 2000 more.
    expect(found.body.tickets[0].upgradeOptions).toEqual([
      expect.objectContaining({ id: vip.id, balanceKes: 2000 }),
    ]);
    const one = groupTickets[0];
    const started = await send(owner, 'post', `/organiser/events/${event.id}/upgrades`, {
      ticketId: one.id,
      targetTypeId: vip.id,
      phone,
    });
    expect(started.status).toBe(201);
    expect(started.body.order.totalKes).toBe(2000);
    await payOrder(started.body.order.id);
    const after = await db('tickets').whereIn(
      'id',
      groupTickets.map((t) => t.id),
    );
    expect(after.filter((t) => t.status === 'upgraded').map((t) => t.id)).toEqual([one.id]);
    expect(after.filter((t) => t.status === 'valid')).toHaveLength(3);
    // The released seat goes back to the group type; the VIP seat is taken.
    expect((await db('ticket_types').where({ id: group.id }).first()).quantity_issued).toBe(3);
    expect((await db('ticket_types').where({ id: vip.id }).first()).quantity_issued).toBe(1);
  });

  it('refuses upgrades to a cheaper tier and from non-organiser accounts', async () => {
    const { owner, event, regular, ticket, attendee, phone } = await setup();
    const cheap = await addType(owner, event, {
      name: 'Early bird',
      priceKes: 500,
      quantityTotal: 5,
    });
    const res = await send(owner, 'post', `/organiser/events/${event.id}/upgrades`, {
      ticketId: ticket.id,
      targetTypeId: cheap.id,
      phone,
    });
    expect(res.body.error).toBe('upgrade_not_more_expensive');
    expect(
      (
        await send(attendee, 'post', `/organiser/events/${event.id}/upgrades`, {
          ticketId: ticket.id,
          targetTypeId: regular.id,
          phone,
        })
      ).status,
    ).toBe(403);
  });
});

describe('gate sales and staff statistics (FB-16, FB-18)', () => {
  it('lets assigned staff sell gate stock for cash or M-Pesa only when the organiser allows it', async () => {
    const owner = await signIn('organiser');
    const event = await publishedEvent(owner);
    const gate = await addType(owner, event, {
      name: 'Gate entry',
      priceKes: 800,
      isPublic: false,
      gateSale: true,
      quantityTotal: 10,
    });
    await addType(owner, event, { name: 'Online', priceKes: 700, quantityTotal: 10 });
    await publish(owner, event);
    const staff = await assignStaff(owner, event);
    const outsider = await signIn('gate_staff');
    const buyer = await signIn('attendee', { phone: '0722000333' });

    // Online buyers can never buy gate stock.
    expect(
      (
        await send(buyer, 'post', `/events/${event.id}/ticket-types/${gate.id}/orders`, {
          quantity: 1,
          phone: uniquePhone(),
        })
      ).status,
    ).toBe(404);

    const sale = { attendeeId: buyer.id, ticketTypeId: gate.id, quantity: 2 };
    const disabled = await send(staff, 'post', `/gate/events/${event.id}/sales/cash`, sale);
    expect(disabled.body.error).toBe('gate_sales_disabled');
    await send(owner, 'patch', `/organiser/events/${event.id}`, { gateSalesEnabled: true });
    expect((await send(outsider, 'post', `/gate/events/${event.id}/sales/cash`, sale)).status).toBe(
      404,
    );

    const cash = await send(staff, 'post', `/gate/events/${event.id}/sales/cash`, sale);
    expect(cash.status).toBe(201);
    expect(cash.body.sale).toMatchObject({ paymentMethod: 'cash', amountKes: 1600 });
    expect(cash.body.sale.note).toMatch(/not verified/);
    const order = await db('orders').where({ id: cash.body.sale.orderId }).first();
    expect(order).toMatchObject({
      kind: 'gate_cash',
      acted_by: staff.id,
      settled_by_attempt_id: null,
    });
    const logged = await db('activity_log')
      .where({ event_id: event.id, action: 'order.cash_recorded' })
      .first();
    expect(logged.actor_id).toBe(staff.id);

    // Identify the buyer by phone (any format), masked.
    const found = await send(
      staff,
      'get',
      `/gate/events/${event.id}/attendees?phone=%2B254722000333`,
    );
    expect(found.body.attendees).toEqual([
      expect.objectContaining({ id: buyer.id, phone: '•••• 333' }),
    ]);

    const mpesa = await send(staff, 'post', `/gate/events/${event.id}/sales/mpesa`, {
      ...sale,
      quantity: 1,
      phone: uniquePhone(),
    });
    expect(mpesa.status).toBe(201);
    expect(mpesa.body.order.status).toBe('pending_payment');
    await payOrder(mpesa.body.order.id);
    const polled = await send(
      staff,
      'get',
      `/gate/events/${event.id}/sales/orders/${mpesa.body.order.id}`,
    );
    expect(polled.body.order).toMatchObject({ status: 'confirmed' });
    expect(polled.body.order.ticketIds).toHaveLength(1);

    const overview = (await send(staff, 'get', `/gate/events/${event.id}/overview`)).body;
    expect(overview.stock).toEqual([
      expect.objectContaining({ id: gate.id, allocation: 10, remaining: 7 }),
    ]);
    expect(overview.me).toMatchObject({
      cash: { tickets: 2, amountKes: 1600 },
      mpesa: { tickets: 1, amountKes: 800 },
    });
  });

  it('registers a walk-in attendee with a one-time setup code', async () => {
    const owner = await signIn('organiser');
    const event = await publishedEvent(owner);
    await publish(owner, event);
    const staff = await assignStaff(owner, event);
    const email = `walkin.${randomUUID().slice(0, 8)}@example.test`;
    const res = await send(staff, 'post', `/gate/events/${event.id}/attendees`, {
      fullName: 'Walk In Guest',
      email,
      phone: '0733000444',
    });
    expect(res.status).toBe(201);
    expect(res.body.attendee.name).toBe('Walk G.');
    const fresh = { jar: new CookieJar() };
    fresh.csrf = (await send(fresh, 'get', '/auth/session')).body.csrfToken;
    const setup = await send(fresh, 'post', '/auth/setup', {
      email,
      setupCode: res.body.setupCode,
      newPassword: 'walk-in guest phrase 9',
    });
    expect(setup.status).toBe(200);
    expect(setup.body.user.role).toBe('attendee');
  });
});

describe('guest lookup (FB-19)', () => {
  it('finds tickets by phone in any format, shows only what the gate needs, and admits once', async () => {
    const owner = await signIn('organiser');
    const event = await publishedEvent(owner);
    const free = await addType(owner, event, { name: 'Free', priceKes: 0, quantityTotal: 5 });
    await publish(owner, event);
    const staff = await assignStaff(owner, event);
    const last = String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
    const guest = await signIn('attendee', { phone: `+2547${last.slice(0, 1)}${last}` });
    await db('users').where({ id: guest.id }).update({ full_name: 'Achieng Synthetic Otieno' });
    const ticket = (
      await send(guest, 'post', `/events/${event.id}/ticket-types/${free.id}/claim`, {})
    ).body.ticket;

    const found = await send(
      staff,
      'get',
      `/gate/events/${event.id}/lookup?phone=07${last.slice(0, 1)}${last}`,
    );
    expect(found.status).toBe(200);
    expect(found.body.results).toEqual([
      expect.objectContaining({
        ticketId: ticket.id,
        holder: 'Achieng O.',
        ticketTypeName: 'Free',
        status: 'valid',
        eligible: true,
      }),
    ]);
    expect(JSON.stringify(found.body)).not.toMatch(/@|qr|token/i);

    const admit = await send(staff, 'post', `/gate/events/${event.id}/lookup/${ticket.id}/admit`, {
      entranceLabel: 'Side door',
    });
    expect(admit.body.scan.result).toBe('accepted');
    const again = await send(staff, 'post', `/gate/events/${event.id}/lookup/${ticket.id}/admit`, {
      entranceLabel: 'Side door',
    });
    expect(again.body.scan).toMatchObject({
      result: 'already_used',
      firstCheckIn: { entranceLabel: 'Side door' },
    });
    expect((await db('check_ins').where({ ticket_id: ticket.id }).first()).method).toBe('lookup');
    const actions = await db('activity_log').where({ event_id: event.id }).pluck('action');
    expect(actions).toEqual(expect.arrayContaining(['guest.looked_up', 'ticket.admitted']));
    // A ticket of another event cannot be admitted through this event.
    const other = await publishedEvent(owner);
    expect(
      (
        await send(staff, 'post', `/gate/events/${other.id}/lookup/${ticket.id}/admit`, {
          entranceLabel: 'X',
        })
      ).status,
    ).toBe(404);
  });
});
