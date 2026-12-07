// Two-connection tests: competing transactions must queue on row locks and the second must
// then fail (or adapt) correctly. Pattern: hold transaction 1 open, show transaction 2 is
// blocked, commit transaction 1, then check transaction 2's result.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAttempt,
  createEvent,
  createOrder,
  createTicketType,
  createUser,
  expectDbError,
  getTicketType,
  issueTickets,
  markFailed,
  markPending,
  settleSuccessIn,
  sleep,
} from './fixtures.js';
import { createTestDb } from './test-db.js';

const UNIQUE = '23505';
const CHECK = '23514';

let db;
let organiser;

beforeAll(async () => {
  db = createTestDb();
  organiser = await createUser(db, 'organiser');
});
afterAll(() => db.destroy());

// Runs `first` in an open transaction, starts `second` in its own transaction, asserts the
// second is blocked, then commits the first and returns the second's settled promise.
async function race(first, second) {
  const t1 = await db.transaction();
  try {
    await first(t1);
    const pending = db.transaction((t2) => second(t2));
    const state = await Promise.race([
      pending.then(
        () => 'finished',
        () => 'failed',
      ),
      sleep(400).then(() => 'blocked'),
    ]);
    expect(state).toBe('blocked');
    await t1.commit();
    return pending;
  } finally {
    if (!t1.isCompleted()) await t1.rollback();
  }
}

describe('concurrency', () => {
  it('cannot oversell the last ticket', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser), { total: 1 });
    const [a, b] = [await createUser(db, 'attendee'), await createUser(db, 'attendee')];
    await expectDbError(
      race(
        (t1) => createOrder(t1, { buyerId: a, ticketType: type }),
        (t2) => createOrder(t2, { buyerId: b, ticketType: type }),
      ),
      CHECK,
      'ticket_types_inventory',
    );
    expect(await getTicketType(db, type.id)).toMatchObject({
      quantity_reserved: 1,
      quantity_issued: 0,
    });
  });

  it('cannot make two simultaneous free claims for the same attendee and type', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser), {
      priceKes: 0,
      total: 5,
    });
    const buyer = await createUser(db, 'attendee');
    const claim = async (trx) => {
      const order = await createOrder(trx, {
        kind: 'free_claim',
        buyerId: buyer,
        ticketType: type,
      });
      await issueTickets(trx, order);
    };
    await expectDbError(race(claim, claim), UNIQUE, 'orders_one_free_claim_key');
    expect((await getTicketType(db, type.id)).quantity_issued).toBe(1);
  });

  it('cannot exceed event capacity with simultaneous ticket types', async () => {
    const eventId = await createEvent(db, organiser, { capacity: 10 });
    await expectDbError(
      race(
        (t1) => createTicketType(t1, eventId, { total: 6 }),
        (t2) => createTicketType(t2, eventId, { total: 6 }),
      ),
      CHECK,
      'exceed the event capacity',
    );
  });

  it('cannot check the same ticket in twice at two gates', async () => {
    const eventId = await createEvent(db, organiser);
    const staffA = await createUser(db, 'gate_staff');
    const staffB = await createUser(db, 'gate_staff');
    const [assignA] = await db('event_staff')
      .insert({ event_id: eventId, staff_user_id: staffA, assigned_by: organiser })
      .returning('*');
    const [assignB] = await db('event_staff')
      .insert({ event_id: eventId, staff_user_id: staffB, assigned_by: organiser })
      .returning('*');
    const type = await createTicketType(db, eventId);
    const buyer = await createUser(db, 'attendee');
    const ticket = await db.transaction(async (trx) => {
      const order = await createOrder(trx, {
        kind: 'complimentary',
        buyerId: buyer,
        ticketType: type,
        issuedBy: organiser,
      });
      return (await issueTickets(trx, order))[0];
    });
    const checkIn = (staff, assignment) => (trx) =>
      trx('check_ins').insert({
        ticket_id: ticket.id,
        event_id: eventId,
        assignment_id: assignment.id,
        gate_staff_id: staff,
        entrance_label: 'Gate',
      });

    await expectDbError(
      race(checkIn(staffA, assignA), checkIn(staffB, assignB)),
      CHECK,
      'cannot be checked in',
    );
    expect(await db('check_ins').where({ ticket_id: ticket.id })).toHaveLength(1);
  });

  it('serialises two successful payments for one order: one settles, one is a duplicate', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const buyer = await createUser(db, 'attendee');
    const order = await createOrder(db, { buyerId: buyer, ticketType: type });
    const early = await createAttempt(db, order);
    await markPending(db, early.id);
    await markFailed(db, early.id);
    const retry = await createAttempt(db, order);
    await markPending(db, retry.id);

    let firstOutcome;
    const second = await race(
      async (t1) => {
        firstOutcome = await settleSuccessIn(t1, early.id);
      },
      (t2) => settleSuccessIn(t2, retry.id),
    );
    expect(firstOutcome).toEqual({ outcome: 'confirmed' });
    expect(second).toEqual({ outcome: 'duplicate_charge' });
    expect(await db('tickets').where({ order_id: order.id })).toHaveLength(1);
    expect((await db('orders').where({ id: order.id }).first()).settled_by_attempt_id).toBe(
      early.id,
    );
  });

  it('makes a revocation wait for an in-progress check-in', async () => {
    const eventId = await createEvent(db, organiser);
    const staff = await createUser(db, 'gate_staff');
    const [assignment] = await db('event_staff')
      .insert({ event_id: eventId, staff_user_id: staff, assigned_by: organiser })
      .returning('*');
    const type = await createTicketType(db, eventId);
    const buyer = await createUser(db, 'attendee');
    const tickets = await db.transaction(async (trx) => {
      const order = await createOrder(trx, {
        kind: 'complimentary',
        buyerId: buyer,
        ticketType: type,
        quantity: 2,
        issuedBy: organiser,
      });
      return issueTickets(trx, order);
    });

    await race(
      (t1) =>
        t1('check_ins').insert({
          ticket_id: tickets[0].id,
          event_id: eventId,
          assignment_id: assignment.id,
          gate_staff_id: staff,
          entrance_label: 'Gate',
        }),
      (t2) => t2('event_staff').where({ id: assignment.id }).update({ revoked_by: organiser }),
    );
    // The check-in made before the revocation stands; later ones are refused.
    expect(await db('check_ins').where({ ticket_id: tickets[0].id })).toHaveLength(1);
    await expectDbError(
      db('check_ins').insert({
        ticket_id: tickets[1].id,
        event_id: eventId,
        assignment_id: assignment.id,
        gate_staff_id: staff,
        entrance_label: 'Gate',
      }),
      CHECK,
      'not actively assigned',
    );
  });
});
