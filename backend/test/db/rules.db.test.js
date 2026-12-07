// Single-connection tests for the database rules in migrations 001–006.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAttempt,
  createConfirmedOrder,
  createEvent,
  createOrder,
  createTicketType,
  createUser,
  expectDbError,
  getTicketType,
  newReference,
} from './fixtures.js';
import { createTestDb } from './test-db.js';

const FK = '23503';
const UNIQUE = '23505';
const CHECK = '23514';
const RESTRICT = '23001';

let db;
let organiser;
let otherOrganiser;
let attendee;
let staff;

beforeAll(async () => {
  db = createTestDb();
  organiser = await createUser(db, 'organiser');
  otherOrganiser = await createUser(db, 'organiser');
  attendee = await createUser(db, 'attendee');
  staff = await createUser(db, 'gate_staff');
});
afterAll(() => db.destroy());

describe('users and roles', () => {
  it('only lets organisers own events', async () => {
    await expectDbError(createEvent(db, attendee), FK, 'events_organiser_fk');
  });

  it('treats email addresses case-insensitively as unique', async () => {
    const email = `Case.${Date.now()}@Example.test`;
    await db('users').insert({ email, full_name: 'A', password_hash: 'x', role: 'attendee' });
    await expectDbError(
      db('users').insert({
        email: email.toLowerCase(),
        full_name: 'B',
        password_hash: 'x',
        role: 'attendee',
      }),
      UNIQUE,
    );
  });
});

describe('events', () => {
  it('enforces the status lifecycle and a fixed organiser', async () => {
    const eventId = await createEvent(db, organiser, { status: 'draft' });
    await expectDbError(
      db('events').where({ id: eventId }).update({ status: 'completed' }),
      CHECK,
      'Invalid event status',
    );
    await expectDbError(
      db('events').where({ id: eventId }).update({ organiser_id: otherOrganiser }),
      CHECK,
      'organiser cannot change',
    );
    await db('events').where({ id: eventId }).update({ status: 'cancelled' });
    await expectDbError(db('events').where({ id: eventId }).update({ status: 'published' }), CHECK);
  });
});

describe('event_staff assignment history', () => {
  it('assigns only gate staff, only by the event organiser', async () => {
    const eventId = await createEvent(db, organiser);
    await expectDbError(
      db('event_staff').insert({
        event_id: eventId,
        staff_user_id: attendee,
        assigned_by: organiser,
      }),
      FK,
      'event_staff_staff_fk',
    );
    await expectDbError(
      db('event_staff').insert({
        event_id: eventId,
        staff_user_id: staff,
        assigned_by: otherOrganiser,
      }),
      FK,
      'event_staff_assigned_by_fk',
    );
  });

  it('keeps full history with at most one active assignment', async () => {
    const eventId = await createEvent(db, organiser);
    const [first] = await db('event_staff')
      .insert({ event_id: eventId, staff_user_id: staff, assigned_by: organiser })
      .returning('*');
    await expectDbError(
      db('event_staff').insert({ event_id: eventId, staff_user_id: staff, assigned_by: organiser }),
      UNIQUE,
      'event_staff_one_active_key',
    );
    await db('event_staff').where({ id: first.id }).update({ revoked_by: organiser });
    await db('event_staff').insert({
      event_id: eventId,
      staff_user_id: staff,
      assigned_by: organiser,
    });

    const history = await db('event_staff')
      .where({ event_id: eventId, staff_user_id: staff })
      .orderBy('assigned_at');
    expect(history).toHaveLength(2);
    expect(history.filter((row) => row.revoked_at === null)).toHaveLength(1);

    await expectDbError(
      db('event_staff').where({ id: first.id }).update({ revoked_by: otherOrganiser }),
      CHECK,
      'only once',
    );
    await expectDbError(
      db('event_staff').where({ id: first.id }).update({ assigned_by: otherOrganiser }),
      CHECK,
    );
    await expectDbError(
      db('event_staff').where({ id: first.id }).del(),
      RESTRICT,
      'cannot be deleted',
    );
  });

  it('a gate staff member can work for several organisers', async () => {
    const eventA = await createEvent(db, organiser);
    const eventB = await createEvent(db, otherOrganiser);
    await db('event_staff').insert({
      event_id: eventA,
      staff_user_id: staff,
      assigned_by: organiser,
    });
    await db('event_staff').insert({
      event_id: eventB,
      staff_user_id: staff,
      assigned_by: otherOrganiser,
    });
  });
});

describe('ticket types, capacity and inventory counters', () => {
  it('keeps the total ticket quantity within event capacity', async () => {
    const eventId = await createEvent(db, organiser, { capacity: 10 });
    const type = await createTicketType(db, eventId, { total: 6 });
    await expectDbError(
      createTicketType(db, eventId, { total: 5 }),
      CHECK,
      'exceed the event capacity',
    );
    await expectDbError(
      db('ticket_types').where({ id: type.id }).update({ quantity_total: 11 }),
      CHECK,
    );
    await expectDbError(
      db('events').where({ id: eventId }).update({ capacity: 5 }),
      CHECK,
      'cannot be lower',
    );
  });

  it('lets only the database change the inventory counters', async () => {
    const eventId = await createEvent(db, organiser);
    await expectDbError(
      db('ticket_types').insert({
        event_id: eventId,
        name: 'Forged',
        price_kes: 0,
        quantity_total: 5,
        quantity_issued: 3,
      }),
      CHECK,
      'starts with no issued',
    );
    const type = await createTicketType(db, eventId);
    await expectDbError(
      db('ticket_types').where({ id: type.id }).update({ quantity_issued: 1 }),
      CHECK,
      'maintained by the database',
    );
    await expectDbError(
      db('ticket_types').where({ id: type.id }).update({ quantity_reserved: 1 }),
      CHECK,
    );
    const otherEvent = await createEvent(db, organiser);
    await expectDbError(
      db('ticket_types').where({ id: type.id }).update({ event_id: otherEvent }),
      CHECK,
    );
  });
});

describe('orders: kinds, price snapshots and visibility', () => {
  it('requires the list price to equal the current ticket type price', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser), { priceKes: 1500 });
    await expectDbError(
      createOrder(db, { buyerId: attendee, ticketType: type, listPriceKes: 1000 }),
      CHECK,
      'current price',
    );
  });

  it('only lets attendees hold tickets', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    await expectDbError(
      createOrder(db, { buyerId: organiser, ticketType: type }),
      FK,
      'orders_buyer_fk',
    );
  });

  it('does not sell or give away private ticket types publicly (TKT-03)', async () => {
    const eventId = await createEvent(db, organiser);
    const paidPrivate = await createTicketType(db, eventId, { isPublic: false });
    const freePrivate = await createTicketType(db, eventId, { priceKes: 0, isPublic: false });
    await expectDbError(
      createOrder(db, { buyerId: attendee, ticketType: paidPrivate }),
      CHECK,
      'Only public',
    );
    await expectDbError(
      createOrder(db, { kind: 'free_claim', buyerId: attendee, ticketType: freePrivate }),
      CHECK,
      'Only public',
    );
  });

  it('does not sell tickets for draft events', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser, { status: 'draft' }));
    await expectDbError(
      createOrder(db, { buyerId: attendee, ticketType: type }),
      CHECK,
      'not available',
    );
  });

  it('sets status, expiry and confirmation itself', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type });
    expect(order.status).toBe('pending_payment');
    expect(new Date(order.expires_at) - new Date(order.created_at)).toBe(5 * 60 * 1000);
    expect(order.confirmed_at).toBeNull();
    expect((await getTicketType(db, type.id)).quantity_reserved).toBe(1);
  });

  it('keeps an order’s details fixed and refuses deletion', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type });
    await expectDbError(
      db('orders').where({ id: order.id }).update({ quantity: 2 }),
      CHECK,
      'cannot change',
    );
    await expectDbError(
      db('orders').where({ id: order.id }).update({ status: 'confirmed' }),
      CHECK,
    );
    await expectDbError(db('orders').where({ id: order.id }).del(), RESTRICT);
    await expectDbError(db.raw('TRUNCATE orders CASCADE'), RESTRICT);
  });
});

describe('free claims (TKT-01, TKT-04)', () => {
  it('confirms immediately, for exactly one ticket, without payment', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser), { priceKes: 0 });
    const buyer = await createUser(db, 'attendee');
    const { order, tickets } = await createConfirmedOrder(db, {
      kind: 'free_claim',
      buyerId: buyer,
      ticketType: type,
    });
    expect(order.status).toBe('confirmed');
    expect(tickets).toHaveLength(1);
    expect((await getTicketType(db, type.id)).quantity_issued).toBe(1);
    // Rejected by the attempt trigger (order not pending); the composite FK would also reject it.
    await expectDbError(createAttempt(db, order), CHECK, 'can no longer be paid');
  });

  it('rejects quantities above one and paid ticket types', async () => {
    const eventId = await createEvent(db, organiser);
    const free = await createTicketType(db, eventId, { priceKes: 0 });
    const paid = await createTicketType(db, eventId, { priceKes: 500 });
    await expectDbError(
      createOrder(db, { kind: 'free_claim', buyerId: attendee, ticketType: free, quantity: 2 }),
      CHECK,
    );
    await expectDbError(
      createOrder(db, { kind: 'free_claim', buyerId: attendee, ticketType: paid }),
      CHECK,
    );
  });

  it('allows one claim per attendee per type, even after cancelling the ticket', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser), { priceKes: 0 });
    const buyer = await createUser(db, 'attendee');
    const { tickets } = await createConfirmedOrder(db, {
      kind: 'free_claim',
      buyerId: buyer,
      ticketType: type,
    });
    await db('tickets')
      .where({ id: tickets[0].id })
      .update({ status: 'cancelled', cancelled_by: buyer, cancellation_reason: 'Cannot attend' });
    await expectDbError(
      createConfirmedOrder(db, { kind: 'free_claim', buyerId: buyer, ticketType: type }),
      UNIQUE,
      'orders_one_free_claim_key',
    );
  });
});

describe('complimentary tickets (TKT-02)', () => {
  it('records the list price, charges nothing and allows private types and draft events', async () => {
    const eventId = await createEvent(db, organiser, { status: 'draft' });
    const vip = await createTicketType(db, eventId, { priceKes: 5000, isPublic: false });
    const { order, tickets } = await createConfirmedOrder(db, {
      kind: 'complimentary',
      buyerId: attendee,
      ticketType: vip,
      quantity: 3,
      issuedBy: organiser,
    });
    expect(order).toMatchObject({
      status: 'confirmed',
      list_price_kes: 5000,
      unit_price_kes: 0,
      total_kes: 0,
    });
    expect(tickets).toHaveLength(3);
    await expectDbError(createAttempt(db, order), CHECK, 'can no longer be paid');
  });

  it('only the event’s own organiser can issue them', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const args = { kind: 'complimentary', buyerId: attendee, ticketType: type };
    await expectDbError(
      createOrder(db, { ...args, issuedBy: otherOrganiser }),
      FK,
      'orders_issued_by_fk',
    );
    await expectDbError(createOrder(db, { ...args, issuedBy: attendee }), FK);
    await expectDbError(createOrder(db, args), CHECK, 'orders_complimentary_rules');
  });

  it('cannot exceed inventory', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser), { total: 2 });
    await expectDbError(
      createConfirmedOrder(db, {
        kind: 'complimentary',
        buyerId: attendee,
        ticketType: type,
        quantity: 3,
        issuedBy: organiser,
      }),
      CHECK,
      'ticket_types_inventory',
    );
    expect((await getTicketType(db, type.id)).quantity_issued).toBe(0);
  });

  it('cannot be issued for completed or cancelled events', async () => {
    const eventId = await createEvent(db, organiser, { status: 'draft' });
    const type = await createTicketType(db, eventId);
    await db('events').where({ id: eventId }).update({ status: 'cancelled' });
    await expectDbError(
      createOrder(db, {
        kind: 'complimentary',
        buyerId: attendee,
        ticketType: type,
        issuedBy: organiser,
      }),
      CHECK,
      'cannot be issued',
    );
  });
});

describe('payment attempts', () => {
  it('must match the order total exactly', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type });
    await expectDbError(
      db('payment_attempts').insert({
        order_id: order.id,
        amount_kes: order.total_kes - 1,
        phone_number: '254700000001',
      }),
      FK,
    );
    await expectDbError(
      db('payment_attempts').insert({
        order_id: order.id,
        amount_kes: order.total_kes,
        phone_number: '0700000001',
      }),
      CHECK,
    );
  });

  it('allows only one attempt in progress per order', async () => {
    const type = await createTicketType(db, await createEvent(db, organiser));
    const order = await createOrder(db, { buyerId: attendee, ticketType: type });
    await createAttempt(db, order);
    await expectDbError(createAttempt(db, order), UNIQUE, 'payment_attempts_one_active_key');
  });

  it('requires unique Safaricom references', async () => {
    const eventId = await createEvent(db, organiser);
    const type = await createTicketType(db, eventId);
    const orderA = await createOrder(db, { buyerId: attendee, ticketType: type });
    const orderB = await createOrder(db, { buyerId: attendee, ticketType: type });
    const a = await createAttempt(db, orderA);
    const b = await createAttempt(db, orderB);
    const checkout = `ws_CO_test_${newReference()}`;
    await db('payment_attempts')
      .where({ id: a.id })
      .update({ status: 'pending', checkout_request_id: checkout });
    await expectDbError(
      db('payment_attempts')
        .where({ id: b.id })
        .update({ status: 'pending', checkout_request_id: checkout }),
      UNIQUE,
    );
    await expectDbError(
      db('payment_attempts')
        .where({ id: a.id })
        .update({ checkout_request_id: `${checkout}X` }),
      CHECK,
      'set only once',
    );
  });
});

describe('analytics views', () => {
  it('exclude free and complimentary orders from revenue', async () => {
    const eventId = await createEvent(db, organiser);
    const free = await createTicketType(db, eventId, { priceKes: 0 });
    const vip = await createTicketType(db, eventId, { priceKes: 5000 });
    await createConfirmedOrder(db, { kind: 'free_claim', buyerId: attendee, ticketType: free });
    await createConfirmedOrder(db, {
      kind: 'complimentary',
      buyerId: attendee,
      ticketType: vip,
      quantity: 2,
      issuedBy: organiser,
    });

    const orders = await db('analytics_orders').where({ event_id: eventId });
    expect(orders.every((o) => o.counts_as_revenue === false)).toBe(true);
    expect(orders.find((o) => o.kind === 'complimentary').waived_kes).toBe(10000);
    expect(await db('analytics_event_revenue').where({ event_id: eventId })).toEqual([]);
    const tickets = await db('analytics_tickets').where({ event_id: eventId });
    expect(tickets).toHaveLength(3);
    expect(Object.keys(tickets[0])).not.toContain('qr_token');
  });
});
