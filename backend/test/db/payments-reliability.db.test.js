// Stage 10 reliability: uncertain STK prompts, the durable callback inbox (migration 010),
// retryable unmatched callbacks, storage failure, retention and the organiser's "Payments to
// check" list. Daraja is ALWAYS a fake; nothing reaches Safaricom. TEST database only.
import { randomUUID } from 'node:crypto';
import knex from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { createPaymentsService } from '../../src/payments/payments.service.js';
import { createEvent, createTicketType, createUser, createUserWithPassword } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
const CALLBACK_TOKEN = 'fakeCallbackTokenForDbTestsOnly_0123456789abcdefgh';
const silent = { warn: () => {} };

let db;

function fakeStk() {
  const outcomes = new Map();
  const stk = {
    pushes: [],
    rejectNextPush: false,
    loseNextPushResponse: false,
    setOutcome(id, status, resultCode) {
      outcomes.set(id, { outcome: 'final', status, resultCode, resultDesc: status });
    },
    async push(details) {
      if (stk.rejectNextPush) {
        stk.rejectNextPush = false;
        throw Object.assign(new Error('refused'), { status: 400, definite: true });
      }
      const ids = {
        merchantRequestId: `m-${randomUUID()}`,
        checkoutRequestId: `ws_CO_${randomUUID().replace(/-/g, '')}`,
      };
      stk.pushes.push({ ...details, ...ids });
      if (stk.loseNextPushResponse) {
        // Daraja accepted (the prompt was sent) but the response never reached us.
        stk.loseNextPushResponse = false;
        throw Object.assign(new Error('timed out'), { definite: false });
      }
      return ids;
    },
    async query(id) {
      return outcomes.get(id) ?? { outcome: 'unknown', reason: 'processing' };
    },
  };
  return stk;
}

function buildApp({ paymentsDb, timing = {} } = {}) {
  const stk = fakeStk();
  const payments = createPaymentsService({
    db: paymentsDb ?? (() => db),
    stk,
    callbackToken: CALLBACK_TOKEN,
    logger: silent,
    ...timing,
  });
  const auth = createAuth({ db: () => db, config: testAuthConfig() });
  const app = createApp({
    auth,
    routers: createApiRouters({
      auth,
      db: () => db,
      loginLimiter: createLoginRateLimiter(),
      payments,
    }),
    checkDatabase: vi.fn(),
  });
  return { app, payments, stk };
}

// "Uncertain" and "to check" apply immediately (0-second thresholds) in this app.
let fast;
let normal;

beforeAll(() => {
  db = createTestDb();
  fast = buildApp({ timing: { uncertainAfterSeconds: 0, checkAfterSeconds: 0 } });
  normal = buildApp();
});
afterAll(async () => {
  await fast.payments.settled();
  await normal.payments.settled();
  await db.destroy();
});

async function send(ctx, user, method, path, body) {
  let req = request(ctx.app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (user.jar.header()) req = req.set('Cookie', user.jar.header());
  if (user.csrf) req = req.set('X-CSRF-Token', user.csrf);
  return user.jar.store(await (body === undefined ? req : req.send(body)));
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

const signIn = async (ctx, role) => logIn(ctx, await createUserWithPassword(db, role, PASSWORD));

async function paidEvent({ priceKes = 1500, organiserId } = {}) {
  const owner = organiserId ?? (await createUser(db, 'organiser'));
  const eventId = await createEvent(db, owner, { capacity: 1000, status: 'published' });
  const type = await createTicketType(db, eventId, { priceKes, total: 20 });
  return { eventId, type };
}

const checkout = (ctx, user, { eventId, type }, body) =>
  send(ctx, user, 'post', `/events/${eventId}/ticket-types/${type.id}/orders`, body);

const uniquePhone = () => `07${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const attemptsOf = (orderId) =>
  db('payment_attempts').where({ order_id: orderId }).orderBy('created_at');
const callbackRows = (id) => db('mpesa_callbacks').where({ checkout_request_id: id });

function stkCallback(ids, { resultCode = 0, amount, receipt, phone } = {}) {
  return {
    Body: {
      stkCallback: {
        MerchantRequestID: ids.merchantRequestId,
        CheckoutRequestID: ids.checkoutRequestId,
        ResultCode: resultCode,
        ResultDesc: 'test',
        ...(resultCode === 0
          ? {
              CallbackMetadata: {
                Item: [
                  { Name: 'Amount', Value: amount },
                  { Name: 'MpesaReceiptNumber', Value: receipt },
                  { Name: 'PhoneNumber', Value: Number(phone) },
                ],
              },
            }
          : {}),
      },
    },
  };
}

async function postCallback(ctx, payload, token = CALLBACK_TOKEN) {
  const res = await request(ctx.app).post(`/api/payments/stk/callback/${token}`).send(payload);
  await ctx.payments.settled();
  return res;
}

const idsOf = (attempt) => ({
  merchantRequestId: attempt.merchant_request_id,
  checkoutRequestId: attempt.checkout_request_id,
});

describe('uncertain STK prompts', () => {
  it('stay initiating: never a failure, no retry, and a clear warning', async () => {
    const event = await paidEvent();
    const attendee = await signIn(fast, 'attendee');
    fast.stk.loseNextPushResponse = true;
    const phone = uniquePhone();
    const { order } = (await checkout(fast, attendee, event, { quantity: 1, phone })).body;

    expect((await attemptsOf(order.id))[0]).toMatchObject({
      status: 'initiating',
      checkout_request_id: null,
    });
    expect(order).toMatchObject({ paymentUncertain: true, canRetry: false });
    expect(order.attempts[0]).toMatchObject({ uncertain: true });
    expect(order.attempts[0].message).toMatch(/don’t pay again/);

    const retry = await send(fast, attendee, 'post', `/me/orders/${order.id}/payment-attempts`, {
      phone,
    });
    expect(retry.body).toEqual({ error: 'payment_in_progress' });
    await fast.payments.reconcile({ minAgeSeconds: 0 });
    expect((await attemptsOf(order.id))[0].status).toBe('initiating');
  });

  it('a definite Daraja refusal is still an error that can be retried', async () => {
    const event = await paidEvent();
    const attendee = await signIn(fast, 'attendee');
    fast.stk.rejectNextPush = true;
    const { order } = (await checkout(fast, attendee, event, { quantity: 1, phone: uniquePhone() }))
      .body;
    expect(order).toMatchObject({
      paymentUncertain: false,
      canRetry: true,
      attempts: [{ status: 'error' }],
    });
  });
});

describe('callbacks for prompts we never recorded', () => {
  it('are stored but never linked by phone and amount; shown to the organiser to check', async () => {
    const ownerAccount = await createUserWithPassword(db, 'organiser', PASSWORD);
    const event = await paidEvent({ priceKes: 1700, organiserId: ownerAccount.id });
    const attendee = await signIn(fast, 'attendee');
    fast.stk.loseNextPushResponse = true;
    const { order } = (await checkout(fast, attendee, event, { quantity: 1, phone: uniquePhone() }))
      .body;
    const lost = fast.stk.pushes.at(-1);
    fast.stk.setOutcome(lost.checkoutRequestId, 'succeeded', 0);

    // The customer paid the lost prompt; Safaricom's callback arrives.
    const res = await postCallback(
      fast,
      stkCallback(lost, { amount: 1700, receipt: 'TKLOSTPAY01', phone: lost.phone }),
    );
    expect(res.status).toBe(200);
    expect((await callbackRows(lost.checkoutRequestId))[0]).toMatchObject({
      outcome: 'unmatched',
      processed_at: null,
      payment_attempt_id: null,
    });
    expect((await attemptsOf(order.id))[0].status).toBe('initiating');
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(0);

    // Reconciliation passes leave it unmatched AND still eligible.
    await fast.payments.reconcile({ minAgeSeconds: 0 });
    await fast.payments.reconcile({ minAgeSeconds: 0 });
    expect((await callbackRows(lost.checkoutRequestId))[0].processed_at).toBeNull();

    const owner = await logIn(fast, ownerAccount);
    const checks = await send(
      fast,
      owner,
      'get',
      `/organiser/events/${event.eventId}/payment-checks`,
    );
    expect(checks.status).toBe(200);
    expect(checks.body.checks).toEqual([
      expect.objectContaining({
        accountReference: expect.stringMatching(/^[A-Z0-9]{10}$/),
        amountKes: 1700,
        phone: expect.stringMatching(/^2547\*{4}\d{3}$|^2541\*{4}\d{3}$/),
        orderStatus: 'pending_payment',
        possibleCallbacks: [expect.objectContaining({ receipt: 'TKLOSTPAY01' })],
      }),
    ]);
    expect(checks.text).not.toMatch(/254[17]\d{8}|ws_CO_|m-[0-9a-f]{8}/);

    const stranger = await signIn(fast, 'organiser');
    expect(
      (await send(fast, stranger, 'get', `/organiser/events/${event.eventId}/payment-checks`))
        .status,
    ).toBe(404);
    expect(
      (await send(fast, attendee, 'get', `/organiser/events/${event.eventId}/payment-checks`))
        .status,
    ).toBe(403);
  });

  it('are retried and linked once the request ids become known', async () => {
    const event = await paidEvent();
    const attendee = await signIn(fast, 'attendee');
    fast.stk.loseNextPushResponse = true;
    const { order } = (await checkout(fast, attendee, event, { quantity: 1, phone: uniquePhone() }))
      .body;
    const sent = fast.stk.pushes.at(-1);
    fast.stk.setOutcome(sent.checkoutRequestId, 'succeeded', 0);

    await postCallback(
      fast,
      stkCallback(sent, { amount: sent.amountKes, receipt: 'TKRETRY0001', phone: sent.phone }),
    );
    await fast.payments.reconcile({ minAgeSeconds: 0 });
    expect((await callbackRows(sent.checkoutRequestId))[0]).toMatchObject({ outcome: 'unmatched' });

    // The ids are saved later (as sendPrompt does when Daraja's response arrives late).
    const [attempt] = await attemptsOf(order.id);
    await db('payment_attempts').where({ id: attempt.id }).update({
      status: 'pending',
      merchant_request_id: sent.merchantRequestId,
      checkout_request_id: sent.checkoutRequestId,
    });
    await fast.payments.reconcile({ minAgeSeconds: 0 });
    await fast.payments.settled();
    expect((await callbackRows(sent.checkoutRequestId))[0]).toMatchObject({
      outcome: 'linked',
      payment_attempt_id: attempt.id,
      phone_number: null,
    });
    expect((await db('orders').where({ id: order.id }).first()).status).toBe('confirmed');
    expect((await attemptsOf(order.id))[0].mpesa_receipt_number).toBe('TKRETRY0001');
  });
});

describe('the durable callback inbox', () => {
  it('survives a restart: a fresh service instance settles a stored callback', async () => {
    const event = await paidEvent();
    const attendee = await signIn(normal, 'attendee');
    const { order } = (
      await checkout(normal, attendee, event, { quantity: 2, phone: uniquePhone() })
    ).body;
    const [attempt] = await attemptsOf(order.id);
    // Stored, then the process died before processing it.
    await db('mpesa_callbacks').insert({
      checkout_request_id: attempt.checkout_request_id,
      merchant_request_id: attempt.merchant_request_id,
      result_code: 0,
      amount_kes: attempt.amount_kes,
      receipt_number: 'TKRESTART01',
      phone_number: attempt.phone_number,
    });
    const restarted = buildApp();
    restarted.stk.setOutcome(attempt.checkout_request_id, 'succeeded', 0);
    await restarted.payments.reconcile({ minAgeSeconds: 0 });
    await restarted.payments.settled();
    expect((await db('orders').where({ id: order.id }).first()).status).toBe('confirmed');
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(2);
    expect((await attemptsOf(order.id))[0].mpesa_receipt_number).toBe('TKRESTART01');
  });

  it('collapses exact duplicate callbacks into one row', async () => {
    const event = await paidEvent();
    const attendee = await signIn(normal, 'attendee');
    const { order } = (
      await checkout(normal, attendee, event, { quantity: 1, phone: uniquePhone() })
    ).body;
    const [attempt] = await attemptsOf(order.id);
    const payload = stkCallback(idsOf(attempt), {
      amount: attempt.amount_kes,
      receipt: 'TKDUPROW001',
      phone: attempt.phone_number,
    });
    await Promise.all([1, 2, 3].map(() => postCallback(normal, payload)));
    expect(await callbackRows(attempt.checkout_request_id)).toHaveLength(1);
  });

  it('answers 503 when a callback cannot be stored, keeps it, and stores it later', async () => {
    const broken = knex({
      client: 'pg',
      connection: { host: '127.0.0.1', port: 1, user: 'nobody', database: 'none' },
      pool: { min: 0, max: 1 },
      acquireConnectionTimeout: 2000,
    });
    let down = false;
    const ctx = buildApp({ paymentsDb: () => (down ? broken : db) });
    const event = await paidEvent();
    const attendee = await signIn(ctx, 'attendee');
    const { order } = (await checkout(ctx, attendee, event, { quantity: 1, phone: uniquePhone() }))
      .body;
    const [attempt] = await attemptsOf(order.id);
    ctx.stk.setOutcome(attempt.checkout_request_id, 'succeeded', 0);
    const payload = stkCallback(idsOf(attempt), {
      amount: attempt.amount_kes,
      receipt: 'TKDBDOWN001',
      phone: attempt.phone_number,
    });

    down = true;
    const res = await postCallback(ctx, payload);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ ResultCode: 1, ResultDesc: 'Temporarily unavailable' });
    expect(await callbackRows(attempt.checkout_request_id)).toHaveLength(0);

    down = false;
    await ctx.payments.reconcile({ minAgeSeconds: 3600 }); // the queued-callback path only
    await ctx.payments.settled();
    expect(await callbackRows(attempt.checkout_request_id)).toHaveLength(1);
    expect((await db('orders').where({ id: order.id }).first()).status).toBe('confirmed');
    expect((await attemptsOf(order.id))[0].mpesa_receipt_number).toBe('TKDBDOWN001');
    await broken.destroy();
  });

  it('marks callbacks with mismatched request ids and drops their phone number', async () => {
    const event = await paidEvent();
    const attendee = await signIn(normal, 'attendee');
    const { order } = (
      await checkout(normal, attendee, event, { quantity: 1, phone: uniquePhone() })
    ).body;
    const [attempt] = await attemptsOf(order.id);
    await postCallback(
      normal,
      stkCallback(
        { merchantRequestId: 'm-forged', checkoutRequestId: attempt.checkout_request_id },
        { amount: attempt.amount_kes, receipt: 'TKFORGED01', phone: attempt.phone_number },
      ),
    );
    expect((await callbackRows(attempt.checkout_request_id))[0]).toMatchObject({
      outcome: 'mismatched',
      phone_number: null,
      payment_attempt_id: null,
    });
    expect((await attemptsOf(order.id))[0].status).toBe('pending');
  });

  it('stores nothing for a wrong token', async () => {
    const id = `ws_CO_${randomUUID().replace(/-/g, '')}`;
    const res = await postCallback(
      normal,
      stkCallback({ merchantRequestId: 'm-x', checkoutRequestId: id }, { resultCode: 1032 }),
      'x'.repeat(48),
    );
    expect(res.status).toBe(200);
    expect(await callbackRows(id)).toHaveLength(0);
  });

  it('applies retention: processed 30 days, unmatched or mismatched 90 days', async () => {
    const id = () => `ws_CO_retention_${randomUUID().replace(/-/g, '')}`;
    const rows = {
      linkedOld: {
        checkout_request_id: id(),
        outcome: 'linked',
        processed_at: db.raw("now() - interval '31 days'"),
      },
      linkedRecent: {
        checkout_request_id: id(),
        outcome: 'linked',
        processed_at: db.raw("now() - interval '29 days'"),
      },
      unmatchedOld: {
        checkout_request_id: id(),
        outcome: 'unmatched',
        received_at: db.raw("now() - interval '91 days'"),
      },
      unmatchedRecent: {
        checkout_request_id: id(),
        outcome: 'unmatched',
        received_at: db.raw("now() - interval '89 days'"),
      },
      mismatchedOld: {
        checkout_request_id: id(),
        outcome: 'mismatched',
        processed_at: db.raw("now() - interval '91 days'"),
        received_at: db.raw("now() - interval '91 days'"),
      },
    };
    for (const row of Object.values(rows)) {
      await db('mpesa_callbacks').insert({
        merchant_request_id: 'm-retention',
        result_code: 1032,
        ...row,
      });
    }
    await normal.payments.reconcile({ minAgeSeconds: 3600 });
    const left = await db('mpesa_callbacks')
      .whereIn(
        'checkout_request_id',
        Object.values(rows).map((r) => r.checkout_request_id),
      )
      .pluck('checkout_request_id');
    expect(left.sort()).toEqual(
      [rows.linkedRecent.checkout_request_id, rows.unmatchedRecent.checkout_request_id].sort(),
    );
  });
});
