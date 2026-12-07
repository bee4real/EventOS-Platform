// Test data builders for the database suite. All data is synthetic (fake emails, fake
// Safaricom references) and lives only in the test database.
import { randomBytes, randomUUID } from 'node:crypto';
import { hashPassword } from '../../src/auth/password.js';

export const newToken = () => randomBytes(32).toString('base64url');
export const newReference = () => randomBytes(6).toString('hex').toUpperCase();
export const newReceipt = () => `T${randomBytes(5).toString('hex').toUpperCase()}`;
export const sha256Hex = () => randomBytes(32).toString('hex');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function createUser(db, role) {
  const [row] = await db('users')
    .insert({
      email: `${role}.${randomUUID()}@example.test`,
      full_name: `Test ${role}`,
      password_hash: 'not-a-real-hash',
      role,
    })
    .returning('id');
  return row.id;
}

// A user who can log in with `password` (synthetic test account).
export async function createUserWithPassword(db, role, password, { email } = {}) {
  const [row] = await db('users')
    .insert({
      email: email ?? `${role}.${randomUUID()}@example.test`,
      full_name: `Test ${role}`,
      password_hash: await hashPassword(password),
      role,
    })
    .returning(['id', 'email']);
  return row;
}

// Marks a gate-staff account as having completed one-time setup (a used setup code).
export async function markAccountSetUp(db, staffId) {
  const organiser = await createUser(db, 'organiser');
  const [code] = await db('account_setup_codes')
    .insert({
      user_id: staffId,
      created_by: organiser,
      code_hash: randomBytes(32),
      expires_at: db.raw("now() + interval '72 hours'"),
    })
    .returning('id');
  await db('account_setup_codes')
    .where({ id: code.id })
    .update({ used_at: db.raw('now()') });
}

const STATUS_PATH = {
  draft: [],
  published: ['published'],
  ongoing: ['published', 'ongoing'],
  completed: ['published', 'ongoing', 'completed'],
  cancelled: ['cancelled'],
};

export async function createEvent(db, organiserId, { capacity = 100, status = 'published' } = {}) {
  const [row] = await db('events')
    .insert({
      organiser_id: organiserId,
      title: 'Synthetic test event',
      venue: 'Test venue',
      starts_at: db.raw("now() + interval '7 days'"),
      capacity,
      is_synthetic: true,
    })
    .returning('id');
  for (const next of STATUS_PATH[status]) {
    await db('events').where({ id: row.id }).update({ status: next });
  }
  return row.id;
}

export async function createTicketType(db, eventId, options = {}) {
  const { priceKes = 1000, total = 10, isPublic = true, name } = options;
  const [row] = await db('ticket_types')
    .insert({
      event_id: eventId,
      name: name ?? `Type ${randomUUID().slice(0, 8)}`,
      price_kes: priceKes,
      quantity_total: total,
      is_public: isPublic,
    })
    .returning('*');
  return row;
}

export const getTicketType = (db, id) => db('ticket_types').where({ id }).first();
export const getOrder = (db, id) => db('orders').where({ id }).first();

export async function createOrder(
  db,
  { kind = 'purchase', buyerId, ticketType, quantity = 1, issuedBy, listPriceKes, unitPriceKes },
) {
  const list = listPriceKes ?? ticketType.price_kes;
  const unit = unitPriceKes ?? (kind === 'purchase' ? list : 0);
  const [row] = await db('orders')
    .insert({
      kind,
      buyer_id: buyerId,
      event_id: ticketType.event_id,
      ticket_type_id: ticketType.id,
      quantity,
      list_price_kes: list,
      unit_price_kes: unit,
      total_kes: unit * quantity,
      issued_by: issuedBy ?? null,
      account_reference: kind === 'purchase' ? newReference() : null,
      status: 'pending_payment', // overwritten by the database
    })
    .returning('*');
  return row;
}

export async function issueTickets(db, order, count = order.quantity) {
  const rows = Array.from({ length: count }, () => ({
    order_id: order.id,
    event_id: order.event_id,
    ticket_type_id: order.ticket_type_id,
    attendee_id: order.buyer_id,
    qr_token: newToken(),
  }));
  return db('tickets').insert(rows).returning('*');
}

// Free claims and complimentary orders are confirmed with their tickets in one transaction.
export function createConfirmedOrder(db, args) {
  return db.transaction(async (trx) => {
    const order = await createOrder(trx, args);
    const tickets = await issueTickets(trx, order);
    return { order, tickets };
  });
}

export async function createAttempt(db, order) {
  const [row] = await db('payment_attempts')
    .insert({ order_id: order.id, amount_kes: order.total_kes, phone_number: '254700000001' })
    .returning('*');
  return row;
}

export async function markPending(db, attemptId) {
  const [row] = await db('payment_attempts')
    .where({ id: attemptId })
    .update({
      status: 'pending',
      merchant_request_id: `test-${randomUUID()}`,
      checkout_request_id: `ws_CO_test_${randomUUID()}`,
    })
    .returning('*');
  return row;
}

export async function markFailed(db, attemptId, resultCode = 1032) {
  await db('payment_attempts').where({ id: attemptId }).update({
    status: 'failed',
    result_code: resultCode,
    result_desc: 'Request cancelled by user',
  });
}

// Locks in the agreed order: event (share) -> ticket type -> order.
async function lockOrderContext(trx, orderId) {
  const ref = await trx('orders').where({ id: orderId }).first();
  await trx.raw('SELECT 1 FROM events WHERE id = ? FOR SHARE', [ref.event_id]);
  await trx.raw('SELECT 1 FROM ticket_types WHERE id = ? FOR UPDATE', [ref.ticket_type_id]);
  return (await trx.raw('SELECT * FROM orders WHERE id = ? FOR UPDATE', [orderId])).rows[0];
}

export function expireOrder(db, orderId) {
  return db.transaction(async (trx) => {
    await lockOrderContext(trx, orderId);
    await trx('orders').where({ id: orderId }).update({ status: 'expired' });
  });
}

// Model of PAY-11/PAY-12 success processing: idempotent, serialised on the order lock;
// exactly one success settles the order; any other success is flagged duplicate_charge.
export function settleSuccess(db, attemptId, options) {
  return db.transaction((trx) => settleSuccessIn(trx, attemptId, options));
}

// The same logic inside a caller-managed transaction (used to hold it open in concurrency tests).
export async function settleSuccessIn(trx, attemptId, { receipt = newReceipt() } = {}) {
  const { order_id: orderId } = await trx('payment_attempts').where({ id: attemptId }).first();
  const order = await lockOrderContext(trx, orderId);
  const attempt = (
    await trx.raw('SELECT * FROM payment_attempts WHERE id = ? FOR UPDATE', [attemptId])
  ).rows[0];
  if (attempt.status === 'succeeded') return { outcome: 'already_processed' };

  await trx('payment_attempts').where({ id: attemptId }).update({
    status: 'succeeded',
    result_code: 0,
    result_desc: 'Success',
    mpesa_receipt_number: receipt,
  });

  if (order.settled_by_attempt_id) {
    await trx('payment_attempts')
      .where({ id: attemptId })
      .update({ refund_due: true, refund_reason: 'duplicate_charge' });
    return { outcome: 'duplicate_charge' };
  }

  if (order.status === 'pending_payment') {
    await trx('orders')
      .where({ id: orderId })
      .update({ status: 'confirmed', settled_by_attempt_id: attemptId });
    await issueTickets(trx, order);
    return { outcome: 'confirmed' };
  }

  // Expired: confirm late if inventory remains, otherwise refund_required (PAY-11).
  try {
    await trx.transaction(async (sp) => {
      await sp('orders')
        .where({ id: orderId })
        .update({ status: 'confirmed', settled_by_attempt_id: attemptId });
      await issueTickets(sp, order);
    });
    return { outcome: 'confirmed_late' };
  } catch {
    await trx('payment_attempts')
      .where({ id: attemptId })
      .update({ refund_due: true, refund_reason: 'no_inventory' });
    await trx('orders')
      .where({ id: orderId })
      .update({ status: 'refund_required', settled_by_attempt_id: attemptId });
    return { outcome: 'refund_required' };
  }
}

// Expects a database error; checks the SQLSTATE code and (optionally) part of the message.
export async function expectDbError(promise, code, messagePart) {
  let error;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  if (!error) throw new Error(`Expected database error ${code}, but the statement succeeded`);
  if (error.code !== code) {
    throw new Error(`Expected SQLSTATE ${code} but got ${error.code}: ${error.message}`);
  }
  if (messagePart && !error.message.includes(messagePart)) {
    throw new Error(`Expected message containing "${messagePart}" but got: ${error.message}`);
  }
  return error;
}
