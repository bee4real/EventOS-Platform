// Payment, inventory, ticket and check-in lifecycles (PAY-02–PAY-12, DB-14, QR-01–QR-05).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAttempt,
  createConfirmedOrder,
  createEvent,
  createOrder,
  createTicketType,
  createUser,
  expectDbError,
  expireOrder,
  getOrder,
  getTicketType,
  issueTickets,
  markFailed,
  markPending,
  newReceipt,
  settleSuccess,
  sha256Hex,
  sleep,
} from './fixtures.js';
import { createTestDb } from './test-db.js';

const CHECK = '23514';
const RESTRICT = '23001';

let db;
let organiser;
let attendee;
let otherAttendee;

beforeAll(async () => {
  db = createTestDb();
  organiser = await createUser(db, 'organiser');
  attendee = await createUser(db, 'attendee');
  otherAttendee = await createUser(db, 'attendee');
});
afterAll(() => db.destroy());

// A paid order whose reservation lasts `seconds` (shortened for this transaction only).
function createShortOrder(ticketType, quantity = 1, seconds = 1) {
  return db.transaction(async (trx) => {
    await trx.raw(`SET LOCAL eventos.reservation_seconds = ${Number(seconds)}`);
    return createOrder(trx, { buyerId: attendee, ticketType, quantity });
  });
}

describe('paid order: reserve, pay, confirm, issue', () => {
  it('moves reserved inventory to issued exactly once', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser), { total: 5 });
    const order = await createOrder(db, { buyerId: attendee, ticketType: type, quantity: 2 });
    expect(await getTicketType(db, type.id)).toMatchObject({
      quantity_reserved: 2,
      quantity_issued: 0,
    });

    const attempt = await createAttempt(db, order);
    await markPending(db, attempt.id);
    expect(await settleSuccess(db, attempt.id)).toEqual({ outcome: 'confirmed' });

    expect(await getTicketType(db, type.id)).toMatchObject({
      quantity_reserved: 0,
      quantity_issued: 2,
    });
    expect(await getOrder(db, order.id)).toMatchObject({
      status: 'confirmed',
      settled_by_attempt_id: attempt.id,
    });
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(2);
  });

  it('is idempotent: a repeated success callback changes nothing', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type });
    const attempt = await createAttempt(db, order);
    await markPending(db, attempt.id);
    const receipt = newReceipt();
    await settleSuccess(db, attempt.id, { receipt });
    expect(await settleSuccess(db, attempt.id, { receipt })).toEqual({
      outcome: 'already_processed',
    });
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(1);
    await expectDbError(
      db('payment_attempts')
        .where({ id: attempt.id })
        .update({ mpesa_receipt_number: newReceipt() }),
      CHECK,
      'set only once',
    );
  });

  it('cannot be confirmed without a successful settling payment', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type });
    const attempt = await createAttempt(db, order);
    await markPending(db, attempt.id);
    await expectDbError(
      db('orders')
        .where({ id: order.id })
        .update({ status: 'confirmed', settled_by_attempt_id: attempt.id }),
      CHECK,
      'Only a successful payment',
    );
  });

  it('must have exactly its quantity of tickets at commit', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type, quantity: 2 });
    const attempt = await createAttempt(db, order);
    await markPending(db, attempt.id);

    // Too few tickets: rejected when the transaction commits.
    await expectDbError(
      db.transaction(async (trx) => {
        await trx('payment_attempts')
          .where({ id: attempt.id })
          .update({ status: 'succeeded', result_code: 0 });
        await trx('orders')
          .where({ id: order.id })
          .update({ status: 'confirmed', settled_by_attempt_id: attempt.id });
        await issueTickets(trx, order, 1);
      }),
      CHECK,
      'must have exactly 2 tickets',
    );
    expect(await getTicketType(db, type.id)).toMatchObject({
      quantity_reserved: 2,
      quantity_issued: 0,
    });

    // Too many tickets: rejected immediately.
    await settleSuccess(db, attempt.id);
    await expectDbError(issueTickets(db, order, 1), CHECK, 'already has all 2');
  });
});

describe('failed attempts, retries and expiry (PAY-08)', () => {
  it('a failed attempt leaves the order open for another attempt', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type });
    const first = await createAttempt(db, order);
    await markPending(db, first.id);
    await markFailed(db, first.id);
    expect((await getOrder(db, order.id)).status).toBe('pending_payment');
    const retry = await createAttempt(db, order);
    await markPending(db, retry.id);
    expect(await settleSuccess(db, retry.id)).toEqual({ outcome: 'confirmed' });
  });

  it('expires only after the reservation, releasing inventory once', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser), { total: 3 });
    const order = await createShortOrder(type, 2);
    await expectDbError(
      db('orders').where({ id: order.id }).update({ status: 'expired' }),
      CHECK,
      'not expired yet',
    );
    await sleep(1200);
    await expectDbError(createAttempt(db, order), CHECK, 'can no longer be paid');
    await expireOrder(db, order.id);
    expect(await getTicketType(db, type.id)).toMatchObject({
      quantity_reserved: 0,
      quantity_issued: 0,
    });
    await expectDbError(
      db('orders').where({ id: order.id }).update({ status: 'pending_payment' }),
      CHECK,
    );
  });

  it('a late success after expiry confirms the order if inventory remains (PAY-11)', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser), { total: 3 });
    const order = await createShortOrder(type, 1);
    const attempt = await createAttempt(db, order);
    await markPending(db, attempt.id);
    await db('payment_attempts')
      .where({ id: attempt.id })
      .update({ status: 'timed_out', result_code: 1037 });
    await sleep(1200);
    await expireOrder(db, order.id);

    expect(await settleSuccess(db, attempt.id)).toEqual({ outcome: 'confirmed_late' });
    expect(await getTicketType(db, type.id)).toMatchObject({
      quantity_reserved: 0,
      quantity_issued: 1,
    });
  });

  it('a late success with no inventory becomes refund_required and records the payment', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser), { total: 1 });
    const order = await createShortOrder(type, 1);
    const attempt = await createAttempt(db, order);
    await markPending(db, attempt.id);
    await markFailed(db, attempt.id, 1037);
    await sleep(1200);
    await expireOrder(db, order.id);
    // Someone else takes the last ticket.
    await createConfirmedOrder(db, {
      kind: 'complimentary',
      buyerId: otherAttendee,
      ticketType: type,
      issuedBy: organiser,
    });

    expect(await settleSuccess(db, attempt.id)).toEqual({ outcome: 'refund_required' });
    expect(await getOrder(db, order.id)).toMatchObject({
      status: 'refund_required',
      settled_by_attempt_id: attempt.id,
    });
    expect(await db('payment_attempts').where({ id: attempt.id }).first()).toMatchObject({
      status: 'succeeded',
      refund_due: true,
      refund_reason: 'no_inventory',
    });
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(0);
    expect(await getTicketType(db, type.id)).toMatchObject({
      quantity_issued: 1,
      quantity_reserved: 0,
    });
  });
});

describe('duplicate successful payments (PAY-12)', () => {
  it('only one payment settles the order; the other is flagged duplicate_charge', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type });
    const early = await createAttempt(db, order);
    await markPending(db, early.id);
    await markFailed(db, early.id);
    const retry = await createAttempt(db, order);
    await markPending(db, retry.id);

    // The "failed" attempt succeeds late while the retry is still pending.
    expect(await settleSuccess(db, early.id)).toEqual({ outcome: 'confirmed' });
    // The retry then succeeds too: recorded, flagged, no extra tickets.
    expect(await settleSuccess(db, retry.id)).toEqual({ outcome: 'duplicate_charge' });

    expect((await getOrder(db, order.id)).settled_by_attempt_id).toBe(early.id);
    expect(await db('payment_attempts').where({ id: retry.id }).first()).toMatchObject({
      status: 'succeeded',
      refund_due: true,
      refund_reason: 'duplicate_charge',
    });
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(1);
  });

  it('refuses to commit a successful payment that is neither settlement nor flagged', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type });
    const first = await createAttempt(db, order);
    await markPending(db, first.id);
    await markFailed(db, first.id);
    const second = await createAttempt(db, order);
    await markPending(db, second.id);
    await settleSuccess(db, second.id);

    await expectDbError(
      db('payment_attempts')
        .where({ id: first.id })
        .update({ status: 'succeeded', result_code: 0 }),
      CHECK,
      'neither settles its order nor is flagged',
    );
  });

  it('cannot settle an order twice', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type });
    const a = await createAttempt(db, order);
    await markPending(db, a.id);
    await settleSuccess(db, a.id);
    await expectDbError(
      db('orders').where({ id: order.id }).update({ settled_by_attempt_id: null }),
      CHECK,
    );
  });
});

describe('ticket cancellation (DB-14)', () => {
  async function confirmedTickets(quantity) {
    const type = await createTicketType(db, await createEvent(db, organiser), { total: 10 });
    const { order, tickets } = await createConfirmedOrder(db, {
      kind: 'complimentary',
      buyerId: attendee,
      ticketType: type,
      quantity,
      issuedBy: organiser,
    });
    return { type, order, tickets };
  }

  it('cancelling one ticket of three frees one place exactly once and keeps the record', async () => {
    const { type, order, tickets } = await confirmedTickets(3);
    await db('tickets').where({ id: tickets[0].id }).update({
      status: 'cancelled',
      cancelled_by: attendee,
      cancellation_reason: 'Plans changed',
    });
    // Repeating the same update is a no-op: no second decrement.
    await db('tickets').where({ id: tickets[0].id }).update({ status: 'cancelled' });
    expect((await getTicketType(db, type.id)).quantity_issued).toBe(2);
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(3);
    // The deferred count still holds (3 rows incl. the cancelled one); a replacement is refused.
    await expectDbError(issueTickets(db, order, 1), CHECK, 'already has all 3');
  });

  it('only the ticket holder or the event organiser may cancel', async () => {
    const { tickets } = await confirmedTickets(1);
    await expectDbError(
      db('tickets')
        .where({ id: tickets[0].id })
        .update({ status: 'cancelled', cancelled_by: otherAttendee, cancellation_reason: 'x' }),
      CHECK,
      'ticket holder or the event organiser',
    );
    await db('tickets').where({ id: tickets[0].id }).update({
      status: 'cancelled',
      cancelled_by: organiser,
      cancellation_reason: 'Guest list change',
    });
    await expectDbError(
      db('tickets').where({ id: tickets[0].id }).update({ status: 'valid' }),
      CHECK,
    );
  });

  it('keeps tickets fixed, undeletable and not directly check-in-able', async () => {
    const { tickets } = await confirmedTickets(1);
    const other = await confirmedTickets(1);
    await expectDbError(
      db('tickets').where({ id: tickets[0].id }).update({ order_id: other.order.id }),
      CHECK,
      'cannot change',
    );
    await expectDbError(
      db('tickets').where({ id: tickets[0].id }).update({ status: 'checked_in' }),
      CHECK,
      'recording a check-in',
    );
    await expectDbError(db('tickets').where({ id: tickets[0].id }).del(), RESTRICT);
  });
});

describe('check-ins and scans', () => {
  async function scanningSetup() {
    const eventId = await createEvent(db, organiser);
    const staff = await createUser(db, 'gate_staff');
    const [assignment] = await db('event_staff')
      .insert({ event_id: eventId, staff_user_id: staff, assigned_by: organiser })
      .returning('*');
    const type = await createTicketType(db, eventId);
    const { tickets } = await createConfirmedOrder(db, {
      kind: 'complimentary',
      buyerId: attendee,
      ticketType: type,
      quantity: 2,
      issuedBy: organiser,
    });
    const checkIn = (ticketId) =>
      db('check_ins')
        .insert({
          ticket_id: ticketId,
          event_id: eventId,
          assignment_id: assignment.id,
          gate_staff_id: staff,
          entrance_label: 'Main gate',
        })
        .returning('*');
    return { eventId, staff, assignment, tickets, checkIn };
  }

  it('checks a ticket in once and marks it checked_in', async () => {
    const { tickets, checkIn } = await scanningSetup();
    await checkIn(tickets[0].id);
    expect((await db('tickets').where({ id: tickets[0].id }).first()).status).toBe('checked_in');
    await expectDbError(checkIn(tickets[0].id), CHECK, 'checked_in and cannot be checked in');
    await expectDbError(
      db('tickets')
        .where({ id: tickets[0].id })
        .update({ status: 'cancelled', cancelled_by: organiser, cancellation_reason: 'x' }),
      CHECK,
      'checked-in ticket cannot be cancelled',
    );
  });

  it('requires an active assignment and keeps the historical one', async () => {
    const { assignment, tickets, checkIn } = await scanningSetup();
    await checkIn(tickets[0].id);
    await db('event_staff').where({ id: assignment.id }).update({ revoked_by: organiser });
    await expectDbError(checkIn(tickets[1].id), CHECK, 'not actively assigned');
    const recorded = await db('check_ins').where({ ticket_id: tickets[0].id }).first();
    expect(recorded.assignment_id).toBe(assignment.id);
  });

  it('records scans append-only, without raw tokens', async () => {
    const { eventId, staff, assignment, tickets } = await scanningSetup();
    const [scan] = await db('scan_attempts')
      .insert({
        event_id: eventId,
        assignment_id: assignment.id,
        gate_staff_id: staff,
        entrance_label: 'Main gate',
        ticket_id: null,
        token_sha256: sha256Hex(),
        outcome: 'invalid_token',
      })
      .returning('*');
    await expectDbError(
      db('scan_attempts').where({ id: scan.id }).update({ outcome: 'accepted' }),
      RESTRICT,
      'append-only',
    );
    await expectDbError(db('scan_attempts').where({ id: scan.id }).del(), RESTRICT);
    await expectDbError(
      db('scan_attempts').insert({
        event_id: eventId,
        assignment_id: assignment.id,
        gate_staff_id: staff,
        entrance_label: 'Main gate',
        ticket_id: tickets[0].id,
        token_sha256: 'not-a-hash',
        outcome: 'accepted',
      }),
      CHECK,
    );
  });
});
