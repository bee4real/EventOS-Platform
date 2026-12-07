// Integration tests for Stage 10: M-Pesa checkout, callbacks, STK Query verification,
// reconciliation, expiry, late and duplicate payments, abuse limits and the organiser refund
// list (PAY-02 to PAY-12, DB-06, D1–D4). Daraja is ALWAYS a fake here: nothing reaches
// Safaricom. All data is synthetic, in the TEST database only.
import { randomUUID } from 'node:crypto';
import knex from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { buildKnexConfig } from '../../src/db/knex.js';
import { createPaymentsService } from '../../src/payments/payments.service.js';
import { createEvent, createTicketType, createUser, createUserWithPassword } from './fixtures.js';
import { createTestDb, testDatabaseConfig } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
const CALLBACK_TOKEN = 'fakeCallbackTokenForDbTestsOnly_0123456789abcdefgh';
const silent = { warn: () => {} };

let db;
let shortDb; // reservations last 2 seconds instead of 5 minutes (test-only session setting)

// A fake Daraja: records pushes, and answers STK Query from a programmable outcome table.
function fakeStk() {
  const outcomes = new Map();
  const stk = {
    pushes: [],
    queries: [],
    rejectNextPush: false, // Daraja clearly refuses: no prompt exists
    loseNextPushResponse: false, // Daraja accepts, but the response never reaches us
    beforePushReturns: null, // lets a test deliver a callback before ids are saved
    setOutcome(checkoutRequestId, status, resultCode) {
      outcomes.set(checkoutRequestId, {
        outcome: 'final',
        status,
        resultCode,
        resultDesc:
          status === 'succeeded' ? 'The service request is processed successfully.' : status,
      });
    },
    async push(details) {
      if (stk.rejectNextPush) {
        stk.rejectNextPush = false;
        throw Object.assign(new Error('Daraja did not accept the payment request'), {
          status: 400,
          definite: true,
        });
      }
      const ids = {
        merchantRequestId: `m-${randomUUID()}`,
        checkoutRequestId: `ws_CO_${randomUUID().replace(/-/g, '')}`,
      };
      stk.pushes.push({ ...details, ...ids });
      if (stk.loseNextPushResponse) {
        // The prompt WAS sent, but we time out / crash before learning its ids.
        stk.loseNextPushResponse = false;
        throw Object.assign(new Error('Could not reach Daraja (timed out).'), { definite: false });
      }
      if (stk.beforePushReturns) await stk.beforePushReturns(ids, details);
      return ids;
    },
    async query(checkoutRequestId) {
      stk.queries.push(checkoutRequestId);
      return outcomes.get(checkoutRequestId) ?? { outcome: 'unknown', reason: 'processing' };
    },
  };
  return stk;
}

function buildApp(database, { withPayments = true, paymentsDb, timing = {} } = {}) {
  const stk = fakeStk();
  const payments = withPayments
    ? createPaymentsService({
        db: paymentsDb ?? (() => database),
        stk,
        callbackToken: CALLBACK_TOKEN,
        logger: silent,
        ...timing,
      })
    : createPaymentsService({ db: () => database, logger: silent });
  const auth = createAuth({ db: () => database, config: testAuthConfig() });
  const app = createApp({
    auth,
    routers: createApiRouters({
      auth,
      db: () => database,
      loginLimiter: createLoginRateLimiter(),
      payments,
    }),
    checkDatabase: vi.fn(),
  });
  return { app, payments, stk };
}

let main; // { app, payments, stk } on the normal database

beforeAll(() => {
  db = createTestDb();
  shortDb = knex({
    ...buildKnexConfig(testDatabaseConfig()),
    pool: {
      min: 0,
      max: 4,
      afterCreate: (connection, done) =>
        connection.query("SET eventos.reservation_seconds = '2'", (error) =>
          done(error, connection),
        ),
    },
  });
  main = buildApp(db);
});
afterAll(async () => {
  await main.payments.settled();
  await db.destroy();
  await shortDb.destroy();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function send(ctx, user, method, path, body) {
  let req = request(ctx.app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (user.jar.header()) req = req.set('Cookie', user.jar.header());
  if (user.csrf) req = req.set('X-CSRF-Token', user.csrf);
  return user.jar.store(await (body === undefined ? req : req.send(body)));
}

async function signIn(ctx, role) {
  return logIn(ctx, await createUserWithPassword(db, role, PASSWORD));
}

async function logIn(ctx, account) {
  const user = { id: account.id, jar: new CookieJar() };
  user.csrf = (await send(ctx, user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(ctx, user, 'post', '/auth/login', {
    email: account.email,
    password: PASSWORD,
  });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

// A published event owned by a fresh organiser, with a paid public type.
async function paidEvent({
  priceKes = 1500,
  total = 20,
  isPublic = true,
  organiserId: owner,
} = {}) {
  const organiserId = owner ?? (await createUser(db, 'organiser'));
  const eventId = await createEvent(db, organiserId, { capacity: 1000, status: 'published' });
  const type = await createTicketType(db, eventId, {
    priceKes,
    total,
    isPublic,
    name: `Paid ${randomUUID().slice(0, 6)}`,
  });
  return { organiserId, eventId, type };
}

const checkout = (ctx, user, { eventId, type }, body) =>
  send(ctx, user, 'post', `/events/${eventId}/ticket-types/${type.id}/orders`, body);

const uniquePhone = () => `07${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

async function attemptsOf(orderId) {
  return db('payment_attempts').where({ order_id: orderId }).orderBy('created_at');
}

// Sends a callback the way Safaricom would (no cookies, Origin or CSRF token).
async function callback(
  ctx,
  attempt,
  { resultCode = 0, amount, receipt, token = CALLBACK_TOKEN, merchantRequestId } = {},
) {
  const items =
    resultCode === 0
      ? [
          { Name: 'Amount', Value: amount ?? attempt.amount_kes },
          {
            Name: 'MpesaReceiptNumber',
            Value: receipt ?? `T${randomUUID().slice(0, 9).replace(/-/g, '').toUpperCase()}`,
          },
          { Name: 'TransactionDate', Value: 20261113120000 },
          { Name: 'PhoneNumber', Value: Number(attempt.phone_number) },
        ]
      : undefined;
  const res = await request(ctx.app)
    .post(`/api/payments/stk/callback/${token}`)
    .send({
      Body: {
        stkCallback: {
          MerchantRequestID: merchantRequestId ?? attempt.merchant_request_id,
          CheckoutRequestID: attempt.checkout_request_id,
          ResultCode: resultCode,
          ResultDesc:
            resultCode === 0 ? 'The service request is processed successfully.' : 'Cancelled',
          ...(items ? { CallbackMetadata: { Item: items } } : {}),
        },
      },
    });
  await ctx.payments.settled();
  return res;
}

describe('starting checkout (PAY-02, PAY-03, D2, D3)', () => {
  it('creates a pending order, reserves inventory and sends the STK prompt', async () => {
    const event = await paidEvent();
    const attendee = await signIn(main, 'attendee');
    const res = await checkout(main, attendee, event, { quantity: 2, phone: '0708 374 149' });

    expect(res.status).toBe(201);
    const { order } = res.body;
    expect(order).toMatchObject({
      status: 'pending_payment',
      quantity: 2,
      unitPriceKes: 1500,
      totalKes: 3000,
      canRetry: false,
      ticketIds: [],
      attempts: [{ status: 'pending', phone: '2547****149' }],
    });
    const msLeft = new Date(order.expiresAt) - new Date(order.serverNow);
    expect(msLeft).toBeGreaterThan(290_000);
    expect(msLeft).toBeLessThanOrEqual(300_000);
    // No Safaricom identifiers or full phone numbers reach the browser.
    expect(res.text).not.toMatch(/ws_CO_|m-[0-9a-f]{8}|254708374149|checkout|merchant/i);

    expect((await db('ticket_types').where({ id: event.type.id }).first()).quantity_reserved).toBe(
      2,
    );
    const push = main.stk.pushes.at(-1);
    expect(push).toMatchObject({ amountKes: 3000, phone: '254708374149' });
    expect(push.accountReference).toMatch(/^[A-Z0-9]{10}$/);
  });

  it('is for signed-in attendees only, with CSRF', async () => {
    const event = await paidEvent();
    expect(
      (
        await request(main.app)
          .post(`/api/events/${event.eventId}/ticket-types/${event.type.id}/orders`)
          .set('Origin', TEST_FRONTEND_ORIGIN)
          .send({ quantity: 1, phone: '0708374149' })
      ).status,
    ).toBe(403);
    const organiser = await signIn(main, 'organiser');
    expect(
      (await checkout(main, organiser, event, { quantity: 1, phone: '0708374149' })).status,
    ).toBe(403);
    const attendee = await signIn(main, 'attendee');
    const noCsrf = await checkout(main, { ...attendee, csrf: undefined }, event, {
      quantity: 1,
      phone: '0708374149',
    });
    expect(noCsrf.status).toBe(403);
  });

  it.each([
    ['zero tickets', { quantity: 0, phone: '0708374149' }, 400, 'validation_failed'],
    ['six tickets', { quantity: 6, phone: '0708374149' }, 400, 'validation_failed'],
    ['a non-Kenyan phone', { quantity: 1, phone: '+1 555 0100' }, 400, 'invalid_phone'],
    ['an amount field', { quantity: 1, phone: '0708374149', amount: 1 }, 400, 'validation_failed'],
  ])('rejects %s', async (_label, body, status, error) => {
    const event = await paidEvent();
    const attendee = await signIn(main, 'attendee');
    const res = await checkout(main, attendee, event, body);
    expect(res.status).toBe(status);
    expect(res.body.error).toBe(error);
  });

  it('refuses free, private and unpublished types, and totals over KES 250,000 (D3)', async () => {
    const attendee = await signIn(main, 'attendee');
    const free = await paidEvent({ priceKes: 0 });
    expect(
      (await checkout(main, attendee, free, { quantity: 1, phone: uniquePhone() })).body,
    ).toEqual({ error: 'ticket_type_free' });
    const hidden = await paidEvent({ isPublic: false });
    expect(
      (await checkout(main, attendee, hidden, { quantity: 1, phone: uniquePhone() })).status,
    ).toBe(404);
    const draftOrganiser = await createUser(db, 'organiser');
    const draftId = await createEvent(db, draftOrganiser, { status: 'draft' });
    const draftType = await createTicketType(db, draftId, { priceKes: 100 });
    expect(
      (
        await checkout(
          main,
          attendee,
          { eventId: draftId, type: draftType },
          { quantity: 1, phone: uniquePhone() },
        )
      ).status,
    ).toBe(404);
    const pricey = await paidEvent({ priceKes: 60_000 });
    const tooHigh = await checkout(main, attendee, pricey, { quantity: 5, phone: uniquePhone() });
    expect(tooHigh.status).toBe(409);
    expect(tooHigh.body).toEqual({ error: 'order_total_too_high' });
    expect(await db('orders').where({ buyer_id: attendee.id })).toHaveLength(0);
  });

  it('refuses more tickets than remain', async () => {
    const event = await paidEvent({ total: 3 });
    const attendee = await signIn(main, 'attendee');
    const res = await checkout(main, attendee, event, { quantity: 4, phone: uniquePhone() });
    expect(res.body).toEqual({ error: 'not_enough_tickets' });
  });

  it('allows one unpaid order per attendee at a time (D2)', async () => {
    const event = await paidEvent();
    const other = await paidEvent();
    const attendee = await signIn(main, 'attendee');
    const first = await checkout(main, attendee, event, { quantity: 1, phone: uniquePhone() });
    const second = await checkout(main, attendee, other, { quantity: 1, phone: uniquePhone() });
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ error: 'pending_order_exists' });
    const pending = await send(main, attendee, 'get', '/me/orders/pending');
    expect(pending.body.order.id).toBe(first.body.order.id);
  });

  it('serialises simultaneous checkouts by one attendee', async () => {
    const event = await paidEvent();
    const attendee = await signIn(main, 'attendee');
    const results = await Promise.all(
      [0, 1, 2].map(() => checkout(main, attendee, event, { quantity: 1, phone: uniquePhone() })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('never oversells the last ticket to simultaneous buyers', async () => {
    const event = await paidEvent({ total: 1 });
    const buyers = await Promise.all([
      signIn(main, 'attendee'),
      signIn(main, 'attendee'),
      signIn(main, 'attendee'),
    ]);
    const results = await Promise.all(
      buyers.map((b) => checkout(main, b, event, { quantity: 1, phone: uniquePhone() })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect((await db('ticket_types').where({ id: event.type.id }).first()).quantity_reserved).toBe(
      1,
    );
  });

  it('keeps the order retryable when Daraja refuses the prompt', async () => {
    const event = await paidEvent();
    const attendee = await signIn(main, 'attendee');
    main.stk.rejectNextPush = true;
    const res = await checkout(main, attendee, event, { quantity: 1, phone: uniquePhone() });
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({
      status: 'pending_payment',
      canRetry: true,
      attempts: [{ status: 'error' }],
    });
  });

  it('answers 503 when M-Pesa is not configured', async () => {
    const ctx = buildApp(db, { withPayments: false });
    const event = await paidEvent();
    const attendee = await signIn(ctx, 'attendee');
    const res = await checkout(ctx, attendee, event, { quantity: 1, phone: uniquePhone() });
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'payments_unavailable' });
  });
});

describe('callbacks are notifications; STK Query decides (D1)', () => {
  async function startPaid(quantity = 2) {
    const event = await paidEvent();
    const attendee = await signIn(main, 'attendee');
    const res = await checkout(main, attendee, event, { quantity, phone: uniquePhone() });
    const [attempt] = await attemptsOf(res.body.order.id);
    return { event, attendee, orderId: res.body.order.id, attempt };
  }

  it('confirms the order and issues tickets once Safaricom confirms success', async () => {
    const { event, attendee, orderId, attempt } = await startPaid(2);
    main.stk.setOutcome(attempt.checkout_request_id, 'succeeded', 0);
    const res = await callback(main, attempt, { receipt: 'TK1234ABCD' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ResultCode: 0, ResultDesc: 'Accepted' });

    const order = (await send(main, attendee, 'get', `/me/orders/${orderId}`)).body.order;
    expect(order.status).toBe('confirmed');
    expect(order.ticketIds).toHaveLength(2);
    const stored = await db('payment_attempts').where({ id: attempt.id }).first();
    expect(stored).toMatchObject({
      status: 'succeeded',
      mpesa_receipt_number: 'TK1234ABCD',
      refund_due: false,
    });
    expect(stored.callback_received_at).not.toBeNull();
    const type = await db('ticket_types').where({ id: event.type.id }).first();
    expect(type).toMatchObject({ quantity_issued: 2, quantity_reserved: 0 });
    const tickets = (await send(main, attendee, 'get', '/me/tickets')).body.tickets;
    expect(tickets.filter((t) => t.kind === 'purchase')).toHaveLength(2);
  });

  it('never issues tickets on a callback alone: unverified success stays pending', async () => {
    const { orderId, attempt } = await startPaid();
    await callback(main, attempt); // the fake query answers "still processing"
    expect((await db('orders').where({ id: orderId }).first()).status).toBe('pending_payment');
    expect(await db('tickets').where({ order_id: orderId })).toHaveLength(0);
    expect((await db('payment_attempts').where({ id: attempt.id }).first()).status).toBe('pending');
  });

  it('cannot be fooled by a forged success: Safaricom says cancelled', async () => {
    const { orderId, attempt } = await startPaid();
    main.stk.setOutcome(attempt.checkout_request_id, 'cancelled', 1032);
    await callback(main, attempt, { resultCode: 0 });
    expect((await db('payment_attempts').where({ id: attempt.id }).first()).status).toBe(
      'cancelled',
    );
    expect(await db('tickets').where({ order_id: orderId })).toHaveLength(0);
  });

  it('cannot be fooled by a forged failure: Safaricom says success', async () => {
    const { orderId, attempt } = await startPaid();
    main.stk.setOutcome(attempt.checkout_request_id, 'succeeded', 0);
    await callback(main, attempt, { resultCode: 1032 });
    expect((await db('orders').where({ id: orderId }).first()).status).toBe('confirmed');
  });

  it('ignores callbacks with the wrong token or mismatched request ids, without querying', async () => {
    const { orderId, attempt } = await startPaid();
    main.stk.setOutcome(attempt.checkout_request_id, 'succeeded', 0);
    const queriesBefore = main.stk.queries.length;
    const forged = await callback(main, attempt, { token: 'x'.repeat(48) });
    expect(forged.status).toBe(200);
    expect(forged.body).toEqual({ ResultCode: 0, ResultDesc: 'Accepted' }); // reveals nothing
    await callback(main, attempt, { merchantRequestId: 'm-not-ours' });
    expect(main.stk.queries.length).toBe(queriesBefore);
    expect((await db('orders').where({ id: orderId }).first()).status).toBe('pending_payment');
  });

  it('does not record the receipt from a callback whose amount differs', async () => {
    const { orderId, attempt } = await startPaid();
    main.stk.setOutcome(attempt.checkout_request_id, 'succeeded', 0);
    await callback(main, attempt, { amount: 1, receipt: 'TKWRONGAMT1' });
    expect((await db('orders').where({ id: orderId }).first()).status).toBe('confirmed');
    expect(
      (await db('payment_attempts').where({ id: attempt.id }).first()).mpesa_receipt_number,
    ).toBeNull();
  });

  it('settles exactly once under simultaneous duplicate callbacks', async () => {
    const { orderId, attempt } = await startPaid(3);
    main.stk.setOutcome(attempt.checkout_request_id, 'succeeded', 0);
    await Promise.all([1, 2, 3, 4].map(() => callback(main, attempt, { receipt: 'TKDUPCALL01' })));
    await main.payments.settled();
    expect(await db('tickets').where({ order_id: orderId })).toHaveLength(3);
    const attempt2 = await db('payment_attempts').where({ id: attempt.id }).first();
    expect(attempt2).toMatchObject({ status: 'succeeded', refund_due: false });
  });

  it('handles a callback that arrives before the request ids are saved (safeguard 1)', async () => {
    const ctx = buildApp(db);
    const event = await paidEvent();
    const attendee = await signIn(ctx, 'attendee');
    ctx.stk.beforePushReturns = async (ids, details) => {
      ctx.stk.beforePushReturns = null;
      ctx.stk.setOutcome(ids.checkoutRequestId, 'succeeded', 0);
      await callback(
        ctx,
        {
          merchant_request_id: ids.merchantRequestId,
          checkout_request_id: ids.checkoutRequestId,
          amount_kes: details.amountKes,
          phone_number: details.phone,
        },
        { receipt: 'TKEARLYCB01' },
      );
    };
    const res = await checkout(ctx, attendee, event, { quantity: 1, phone: uniquePhone() });
    await ctx.payments.settled();
    const order = (await send(ctx, attendee, 'get', `/me/orders/${res.body.order.id}`)).body.order;
    expect(order.status).toBe('confirmed');
    const [attempt] = await attemptsOf(order.id);
    expect(attempt.mpesa_receipt_number).toBe('TKEARLYCB01');
  });

  it('reconciles with STK Query when no callback ever arrives (PAY-05)', async () => {
    const { orderId, attempt } = await startPaid();
    // First round: Safaricom is still processing, so nothing changes.
    await main.payments.reconcile({ minAgeSeconds: 0 });
    expect((await db('orders').where({ id: orderId }).first()).status).toBe('pending_payment');
    const queried = await db('payment_attempts').where({ id: attempt.id }).first();
    expect(queried.last_queried_at).not.toBeNull();
    // Normally the next query waits 30 seconds; move the last query back to allow it now.
    await db('payment_attempts')
      .where({ id: attempt.id })
      .update({ last_queried_at: db.raw("now() - interval '1 minute'") });
    main.stk.setOutcome(attempt.checkout_request_id, 'succeeded', 0);
    await main.payments.reconcile({ minAgeSeconds: 0 });
    expect((await db('orders').where({ id: orderId }).first()).status).toBe('confirmed');
    expect(
      (await db('payment_attempts').where({ id: attempt.id }).first()).mpesa_receipt_number,
    ).toBeNull();
  });
});

describe('retries, expiry and late payments (PAY-08, PAY-11, PAY-12)', () => {
  it('retries a failed prompt on the same order, at most three prompts per order', async () => {
    const event = await paidEvent();
    const attendee = await signIn(main, 'attendee');
    const phone = uniquePhone();
    const { order } = (await checkout(main, attendee, event, { quantity: 1, phone })).body;

    const busy = await send(main, attendee, 'post', `/me/orders/${order.id}/payment-attempts`, {
      phone,
    });
    expect(busy.body).toEqual({ error: 'payment_in_progress' });

    for (let i = 0; i < 2; i += 1) {
      const attempt = (await attemptsOf(order.id)).at(-1);
      main.stk.setOutcome(attempt.checkout_request_id, 'cancelled', 1032);
      await callback(main, attempt, { resultCode: 1032 });
      const retry = await send(main, attendee, 'post', `/me/orders/${order.id}/payment-attempts`, {
        phone,
      });
      expect(retry.status).toBe(201);
    }
    const third = (await attemptsOf(order.id)).at(-1);
    main.stk.setOutcome(third.checkout_request_id, 'failed', 2001);
    await callback(main, third, { resultCode: 2001 });
    const view = (await send(main, attendee, 'get', `/me/orders/${order.id}`)).body.order;
    expect(view.attempts.map((a) => a.status)).toEqual(['cancelled', 'cancelled', 'failed']);
    expect(view.canRetry).toBe(false);
    const fourth = await send(main, attendee, 'post', `/me/orders/${order.id}/payment-attempts`, {
      phone,
    });
    expect(fourth.body).toEqual({ error: 'too_many_payment_attempts' });
  });

  it('records a later success on an attempt that was marked failed as a duplicate charge', async () => {
    const event = await paidEvent();
    const attendee = await signIn(main, 'attendee');
    const phone = uniquePhone();
    const { order } = (await checkout(main, attendee, event, { quantity: 1, phone })).body;
    const first = (await attemptsOf(order.id))[0];
    main.stk.setOutcome(first.checkout_request_id, 'timed_out', 1037);
    await callback(main, first, { resultCode: 1037 });

    await send(main, attendee, 'post', `/me/orders/${order.id}/payment-attempts`, { phone });
    const second = (await attemptsOf(order.id))[1];
    main.stk.setOutcome(second.checkout_request_id, 'succeeded', 0);
    await callback(main, second, { receipt: 'TKSECOND001' });
    expect((await db('orders').where({ id: order.id }).first()).settled_by_attempt_id).toBe(
      second.id,
    );

    // Safaricom later reports the first prompt as paid too: recorded and flagged (PAY-12).
    main.stk.setOutcome(first.checkout_request_id, 'succeeded', 0);
    await callback(main, first, { receipt: 'TKFIRST0001' });
    const flagged = await db('payment_attempts').where({ id: first.id }).first();
    expect(flagged).toMatchObject({
      status: 'succeeded',
      refund_due: true,
      refund_reason: 'duplicate_charge',
    });
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(1);
  });

  describe('with 2-second reservations', () => {
    let short;
    beforeAll(() => {
      short = buildApp(shortDb);
    });
    afterAll(() => short.payments.settled());

    it('expires unpaid orders, releases inventory and allows a new order', async () => {
      const event = await paidEvent({ total: 5 });
      const attendee = await signIn(short, 'attendee');
      const phone = uniquePhone();
      const { order } = (await checkout(short, attendee, event, { quantity: 3, phone })).body;
      expect(
        (await db('ticket_types').where({ id: event.type.id }).first()).quantity_reserved,
      ).toBe(3);
      await sleep(2200);
      const view = (await send(short, attendee, 'get', `/me/orders/${order.id}`)).body.order;
      expect(view.status).toBe('expired');
      expect(
        (await db('ticket_types').where({ id: event.type.id }).first()).quantity_reserved,
      ).toBe(0);
      const retry = await send(short, attendee, 'post', `/me/orders/${order.id}/payment-attempts`, {
        phone,
      });
      expect(retry.body).toEqual({ error: 'order_not_payable' });
      expect((await checkout(short, attendee, event, { quantity: 1, phone })).status).toBe(201);
    });

    it('confirms a late success when inventory remains', async () => {
      const event = await paidEvent({ total: 5 });
      const attendee = await signIn(short, 'attendee');
      const { order } = (
        await checkout(short, attendee, event, { quantity: 2, phone: uniquePhone() })
      ).body;
      const attempt = (await attemptsOf(order.id))[0];
      await sleep(2200);
      await short.payments.reconcile();
      expect((await db('orders').where({ id: order.id }).first()).status).toBe('expired');
      short.stk.setOutcome(attempt.checkout_request_id, 'succeeded', 0);
      await callback(short, attempt, { receipt: 'TKLATEOK001' });
      const late = await db('orders').where({ id: order.id }).first();
      expect(late.status).toBe('confirmed');
      expect(await db('tickets').where({ order_id: order.id })).toHaveLength(2);
    });

    it('marks a late success without inventory refund_required and lists it for the organiser (PAY-11, D4)', async () => {
      const ownerAccount = await createUserWithPassword(db, 'organiser', PASSWORD);
      const event = await paidEvent({ total: 1, priceKes: 2000, organiserId: ownerAccount.id });
      const late = await signIn(short, 'attendee');
      const lateOrder = (await checkout(short, late, event, { quantity: 1, phone: '0708374149' }))
        .body.order;
      const lateAttempt = (await attemptsOf(lateOrder.id))[0];
      await sleep(2200);
      await short.payments.reconcile();

      // Someone else buys the last ticket meanwhile.
      const other = await signIn(short, 'attendee');
      const otherOrder = (
        await checkout(short, other, event, { quantity: 1, phone: uniquePhone() })
      ).body.order;
      const otherAttempt = (await attemptsOf(otherOrder.id))[0];
      short.stk.setOutcome(otherAttempt.checkout_request_id, 'succeeded', 0);
      await callback(short, otherAttempt);

      short.stk.setOutcome(lateAttempt.checkout_request_id, 'succeeded', 0);
      await callback(short, lateAttempt, { receipt: 'TKNOSTOCK01' });
      expect((await db('orders').where({ id: lateOrder.id }).first()).status).toBe(
        'refund_required',
      );
      expect(await db('payment_attempts').where({ id: lateAttempt.id }).first()).toMatchObject({
        status: 'succeeded',
        refund_due: true,
        refund_reason: 'no_inventory',
      });
      expect((await db('ticket_types').where({ id: event.type.id }).first()).quantity_issued).toBe(
        1,
      );

      // D4: the event's organiser sees it; nobody else does.
      const owner = await logIn(short, ownerAccount);
      const refunds = await send(short, owner, 'get', `/organiser/events/${event.eventId}/refunds`);
      expect(refunds.status).toBe(200);
      expect(refunds.body.refunds).toEqual([
        expect.objectContaining({
          receipt: 'TKNOSTOCK01',
          amountKes: 2000,
          phone: '2547****149',
          reason: 'no_inventory',
          quantity: 1,
        }),
      ]);
      expect(refunds.text).not.toContain('254708374149');

      const stranger = await signIn(short, 'organiser');
      expect(
        (await send(short, stranger, 'get', `/organiser/events/${event.eventId}/refunds`)).status,
      ).toBe(404);
      expect(
        (await send(short, late, 'get', `/organiser/events/${event.eventId}/refunds`)).status,
      ).toBe(403);
    });

    it('limits prompts per attendee to five in 15 minutes (D2)', async () => {
      const attendee = await signIn(short, 'attendee');
      let prompts = 0;
      while (prompts < 5) {
        const event = await paidEvent();
        const { order } = (
          await checkout(short, attendee, event, { quantity: 1, phone: uniquePhone() })
        ).body;
        prompts += 1;
        for (let i = 0; i < 2 && prompts < 5; i += 1) {
          const attempt = (await attemptsOf(order.id)).at(-1);
          short.stk.setOutcome(attempt.checkout_request_id, 'cancelled', 1032);
          await callback(short, attempt, { resultCode: 1032 });
          expect(
            (
              await send(short, attendee, 'post', `/me/orders/${order.id}/payment-attempts`, {
                phone: uniquePhone(),
              })
            ).status,
          ).toBe(201);
          prompts += 1;
        }
        await sleep(2200); // let the reservation expire so a new order is allowed
      }
      const res = await checkout(short, attendee, await paidEvent(), {
        quantity: 1,
        phone: uniquePhone(),
      });
      expect(res.status).toBe(429);
      expect(res.body).toEqual({ error: 'too_many_payment_prompts' });
    });
  });

  it('limits prompts to one phone number across accounts (D2)', async () => {
    const phone = uniquePhone();
    for (let i = 0; i < 5; i += 1) {
      const attendee = await signIn(main, 'attendee');
      expect(
        (await checkout(main, attendee, await paidEvent(), { quantity: 1, phone })).status,
      ).toBe(201);
    }
    const sixth = await signIn(main, 'attendee');
    const res = await checkout(main, sixth, await paidEvent(), { quantity: 1, phone });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'too_many_payment_prompts' });
  });
});

describe('order privacy', () => {
  it('shows an order only to its buyer', async () => {
    const event = await paidEvent();
    const buyer = await signIn(main, 'attendee');
    const { order } = (await checkout(main, buyer, event, { quantity: 1, phone: uniquePhone() }))
      .body;
    const stranger = await signIn(main, 'attendee');
    expect((await send(main, stranger, 'get', `/me/orders/${order.id}`)).status).toBe(404);
    expect(
      (
        await send(main, stranger, 'post', `/me/orders/${order.id}/payment-attempts`, {
          phone: uniquePhone(),
        })
      ).status,
    ).toBe(404);
    expect((await send(main, buyer, 'get', '/me/orders/not-a-uuid')).status).toBe(404);
    expect((await request(main.app).get(`/api/me/orders/${order.id}`)).status).toBe(401);
  });
});
