// M-Pesa checkout (Stage 10; PAY-01 to PAY-15, DB-06, DB-07, D1–D4, reliability fixes).
//
// Trust model (D1): a Daraja callback is only a NOTIFICATION. Callbacks that pass the
// secret-token check are stored durably in mpesa_callbacks (migration 010) before they are
// acknowledged. A stored callback is linked to its payment attempt only by an exact
// CheckoutRequestID + MerchantRequestID match, and then triggers an STK Query: an
// authenticated call from this server to Safaricom. Only the query's answer changes an
// attempt (success settles the order and issues tickets; cancelled / timed out / failed are
// recorded only for pending attempts). A forged callback can neither issue tickets nor mark a
// payment failed. STK Query does not return the receipt number, so the receipt comes only
// from a linked callback whose amount matches the attempt.
//
// Uncertain prompts: when the STK Push request may have reached Daraja (network error,
// timeout, 5xx, unreadable answer, crash before the ids were saved) the attempt stays
// 'initiating' = "outcome unknown". It is never turned into an ordinary failure, it blocks
// further prompts for that order, and it is listed for the organiser's manual check. A
// callback cannot be linked to such an attempt automatically: Daraja callbacks carry no
// EventOS reference, so phone + amount could match the wrong order. Such callbacks stay
// stored, are retried, and are shown as possible matches for manual reconciliation.
//
// Settlement follows the approved lock order (event FOR SHARE -> ticket type FOR UPDATE ->
// order FOR UPDATE -> payment attempt FOR UPDATE) and the database rules: exactly one
// success settles an order (PAY-12); a late success with no inventory left marks the order
// refund_required (PAY-11); every other success is flagged duplicate_charge.
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { maskPhone, normaliseMpesaPhone } from './phone.js';
import { newToken } from '../auth/tokens.js';
import { HttpError } from '../http/errors.js';

export const MAX_TICKETS_PER_ORDER = 5; // PAY-02
export const MAX_ORDER_TOTAL_KES = 250_000; // D3
export const MAX_PROMPTS_PER_ORDER = 3; // D2 (first prompt + 2 retries)
export const MAX_PROMPTS_PER_ATTENDEE = 5; // D2, per 15 minutes
export const MAX_PROMPTS_PER_PHONE = 5; // D2, per 15 minutes, across all accounts
const PROMPT_WINDOW = "interval '15 minutes'";

const FIRST_QUERY_AFTER_S = 20; // give the customer time to enter their PIN
const REQUERY_EVERY_S = 30;
const GIVE_UP_AFTER = "interval '24 hours'";
// An 'initiating' attempt older than this may have produced a prompt we never heard about.
// (The push request itself times out after 15 seconds.)
const UNCERTAIN_AFTER_S = 30;
// After this, the prompt would have expired on the handset: listed for manual checking.
const CHECK_AFTER_S = 120;
// A callback received this soon after an uncertain prompt is shown as a possible match.
const POSSIBLE_MATCH_WINDOW = "interval '10 minutes'";
// Retention (approved): processed callbacks 30 days; unmatched/mismatched 90 days.
const KEEP_PROCESSED = "interval '30 days'";
const KEEP_UNMATCHED = "interval '90 days'";
const MAX_QUEUED_CALLBACKS = 1000;

// Statuses from which Safaricom-confirmed success may still be recorded (the database
// allows failed/cancelled/timed_out/error -> succeeded).
const VERIFIABLE_STATUSES = new Set(['pending', 'failed', 'cancelled', 'timed_out', 'error']);

const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';
const RECEIPT_PATTERN = /^[A-Z0-9]{8,12}$/;
const PHONE_PATTERN = /^254[0-9]{9}$/;
const ACCOUNT_REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const newAccountReference = () =>
  Array.from(
    { length: 10 },
    () => ACCOUNT_REF_ALPHABET[randomInt(ACCOUNT_REF_ALPHABET.length)],
  ).join('');

const digest = (value) => createHash('sha256').update(String(value)).digest();
const sameSecret = (a, b) =>
  typeof a === 'string' && typeof b === 'string' && timingSafeEqual(digest(a), digest(b));

// Callback metadata items -> { Amount, MpesaReceiptNumber, ... }.
function metadataOf(callback) {
  const items = callback?.CallbackMetadata?.Item;
  if (!Array.isArray(items)) return {};
  return Object.fromEntries(
    items.filter((i) => typeof i?.Name === 'string').map((i) => [i.Name, i.Value]),
  );
}

// Parses a Daraja STK callback into the fields stored in mpesa_callbacks, or null.
export function parseStkCallback(payload) {
  const callback = payload?.Body?.stkCallback;
  const checkoutRequestId = callback?.CheckoutRequestID;
  const merchantRequestId = callback?.MerchantRequestID;
  const resultCode = Number(callback?.ResultCode);
  if (
    typeof checkoutRequestId !== 'string' ||
    checkoutRequestId.length < 1 ||
    checkoutRequestId.length > 100 ||
    typeof merchantRequestId !== 'string' ||
    merchantRequestId.length < 1 ||
    merchantRequestId.length > 100 ||
    !Number.isInteger(resultCode)
  ) {
    return null;
  }
  const meta = resultCode === 0 ? metadataOf(callback) : {};
  const amount = Number(meta.Amount);
  const receipt = String(meta.MpesaReceiptNumber ?? '');
  const phone = String(meta.PhoneNumber ?? '');
  return {
    checkout_request_id: checkoutRequestId,
    merchant_request_id: merchantRequestId,
    result_code: resultCode,
    amount_kes: Number.isInteger(amount) && amount >= 1 ? amount : null,
    receipt_number: RECEIPT_PATTERN.test(receipt) ? receipt : null,
    phone_number: PHONE_PATTERN.test(phone) ? phone : null,
  };
}

const ATTEMPT_MESSAGES = {
  initiating: 'Sending the M-Pesa prompt to your phone…',
  uncertain:
    'We couldn’t confirm whether the M-Pesa prompt reached your phone. Please don’t pay again.',
  pending: 'Check your phone and enter your M-Pesa PIN.',
  succeeded: 'Payment received.',
  failed: 'The payment didn’t go through.',
  cancelled: 'The payment was cancelled on the phone.',
  timed_out: 'The M-Pesa prompt timed out before a PIN was entered.',
  error: 'We couldn’t send the M-Pesa prompt.',
};

export function createPaymentsService({
  db,
  stk = null,
  callbackToken = null,
  now = () => new Date(),
  logger = console,
  // Overridable in tests only.
  uncertainAfterSeconds = UNCERTAIN_AFTER_S,
  checkAfterSeconds = CHECK_AFTER_S,
}) {
  const enabled = Boolean(stk && callbackToken);
  const inFlight = new Map(); // attemptId -> verification promise (one at a time per attempt)
  const background = new Set();
  // Callbacks that passed the token check but could not be stored (database unavailable).
  // Written as soon as the database is reachable again; bounded. See storeCallback.
  const unstored = [];

  const log = (message) => logger.warn(`[payments] ${message}`);
  const codeOf = (error) => error?.code ?? error?.name ?? 'error';

  // Runs work in the background but keeps track of it (tests and shutdown can wait).
  function track(promise) {
    const tracked = promise
      .catch((error) => log(`background task failed (${codeOf(error)})`))
      .finally(() => background.delete(tracked));
    background.add(tracked);
    return tracked;
  }

  // ---- locking helpers ---------------------------------------------------------------

  // Serialises checkout/retry per attendee and per destination phone (D2), so limits and
  // "one unpaid order" cannot be bypassed by simultaneous requests. Taken before any row
  // locks, always in the same order.
  async function lockAccounts(trx, attendeeId, phone) {
    for (const key of [
      `eventos:checkout:attendee:${attendeeId}`,
      `eventos:checkout:phone:${phone}`,
    ]) {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [key]);
    }
  }

  async function lockOrderContext(trx, orderId) {
    const ref = await trx('orders').where({ id: orderId }).first('event_id', 'ticket_type_id');
    if (!ref) return null;
    await trx.raw('SELECT 1 FROM events WHERE id = ? FOR SHARE', [ref.event_id]);
    await trx.raw('SELECT 1 FROM ticket_types WHERE id = ? FOR UPDATE', [ref.ticket_type_id]);
    return (await trx.raw('SELECT * FROM orders WHERE id = ? FOR UPDATE', [orderId])).rows[0];
  }

  async function enforcePromptLimits(trx, attendeeId, phone) {
    const [{ attendee, byPhone }] = (
      await trx.raw(
        `SELECT
           (SELECT count(*) FROM payment_attempts a JOIN orders o ON o.id = a.order_id
             WHERE o.buyer_id = ? AND a.created_at > now() - ${PROMPT_WINDOW})::int AS attendee,
           (SELECT count(*) FROM payment_attempts a
             WHERE a.phone_number = ? AND a.created_at > now() - ${PROMPT_WINDOW})::int AS "byPhone"`,
        [attendeeId, phone],
      )
    ).rows;
    if (attendee >= MAX_PROMPTS_PER_ATTENDEE || byPhone >= MAX_PROMPTS_PER_PHONE) {
      throw new HttpError(429, 'too_many_payment_prompts');
    }
  }

  // ---- STK Push ----------------------------------------------------------------------

  async function sendPrompt(attemptId) {
    const attempt = await db()('payment_attempts as a')
      .join('orders as o', 'o.id', 'a.order_id')
      .where('a.id', attemptId)
      .first('a.id', 'a.amount_kes', 'a.phone_number', 'a.status', 'o.account_reference');
    if (attempt?.status !== 'initiating') return;
    let ids;
    try {
      ids = await stk.push({
        amountKes: attempt.amount_kes,
        phone: attempt.phone_number,
        accountReference: attempt.account_reference,
        description: 'EventOS tickets',
      });
    } catch (error) {
      // Only a clear refusal (or failing before any request was sent, e.g. OAuth) means no
      // prompt exists. Anything else stays 'initiating': the outcome is unknown.
      const definite = error?.definite === true || error?.name === 'DarajaAuthError';
      log(
        `STK push ${definite ? 'refused' : 'outcome UNCERTAIN'} for ${maskPhone(attempt.phone_number)} (${error?.code ?? error?.status ?? error?.name})`,
      );
      if (definite) {
        await db()('payment_attempts')
          .where({ id: attemptId, status: 'initiating' })
          .update({ status: 'error', result_desc: 'M-Pesa did not accept the payment request.' });
      }
      return;
    }
    await db()('payment_attempts').where({ id: attemptId, status: 'initiating' }).update({
      status: 'pending',
      merchant_request_id: ids.merchantRequestId,
      checkout_request_id: ids.checkoutRequestId,
    });
    // A callback may already be stored (it arrived before the ids were saved): link it now.
    await processCallbacksFor(ids.checkoutRequestId);
  }

  // ---- settlement (only after Safaricom has confirmed success) -------------------------

  // One ticket per SEAT (FB-03 group tickets admit several people, one QR code each). An
  // upgrade (FB-12) issues the new ticket and only then retires the original, in the same
  // transaction as the confirmed payment: until this commits, the original stays valid.
  async function issueTickets(trx, order) {
    const rows = Array.from({ length: order.seats }, () => ({
      order_id: order.id,
      event_id: order.event_id,
      ticket_type_id: order.ticket_type_id,
      attendee_id: order.buyer_id,
      qr_token: newToken(),
    }));
    await trx('tickets').insert(rows);
    if (order.kind === 'upgrade') {
      await trx('tickets')
        .where({ id: order.upgrade_from_ticket_id })
        .update({ status: 'upgraded' });
    }
  }

  // Why a paid order could not be fulfilled: an upgrade whose original ticket is no longer
  // valid (used, cancelled or transferred away), or no inventory left.
  async function refundReasonFor(trx, order) {
    if (order.kind !== 'upgrade') return 'no_inventory';
    const source = await trx('tickets')
      .where({ id: order.upgrade_from_ticket_id })
      .first('status', 'holder_id');
    return source?.status === 'valid' && source.holder_id === order.buyer_id
      ? 'no_inventory'
      : 'upgrade_ineligible';
  }

  // The receipt from a linked success callback whose amount matches the attempt, if any,
  // and not already recorded on another payment.
  async function receiptFor(trx, attempt) {
    const row = await trx('mpesa_callbacks')
      .where({ payment_attempt_id: attempt.id, result_code: 0, amount_kes: attempt.amount_kes })
      .whereNotNull('receipt_number')
      .orderBy('received_at')
      .first('receipt_number');
    if (!row) return null;
    const used = await trx('payment_attempts')
      .where({ mpesa_receipt_number: row.receipt_number })
      .whereNot({ id: attempt.id })
      .first('id');
    if (used) {
      log('callback receipt already recorded on another payment; not stored');
      return null;
    }
    return row.receipt_number;
  }

  // Returns 'confirmed' | 'confirmed_late' | 'refund_required' | 'duplicate_charge' |
  // 'already_processed' | 'not_pending'.
  async function settleSuccess(attemptId, { resultDesc }) {
    return db().transaction(async (trx) => {
      const ref = await trx('payment_attempts').where({ id: attemptId }).first('order_id');
      const order = await lockOrderContext(trx, ref.order_id);
      const attempt = (
        await trx.raw('SELECT * FROM payment_attempts WHERE id = ? FOR UPDATE', [attemptId])
      ).rows[0];
      if (attempt.status === 'succeeded') return 'already_processed';
      if (!VERIFIABLE_STATUSES.has(attempt.status)) return 'not_pending';

      await trx('payment_attempts')
        .where({ id: attemptId })
        .update({
          status: 'succeeded',
          result_code: 0,
          result_desc: resultDesc ?? 'Success',
          mpesa_receipt_number: await receiptFor(trx, attempt),
          last_queried_at: now(),
        });

      if (order.settled_by_attempt_id) {
        await trx('payment_attempts')
          .where({ id: attemptId })
          .update({ refund_due: true, refund_reason: 'duplicate_charge' });
        return 'duplicate_charge';
      }
      if (order.status === 'pending_payment' && order.kind !== 'upgrade') {
        await trx('orders')
          .where({ id: order.id })
          .update({ status: 'confirmed', settled_by_attempt_id: attemptId });
        await issueTickets(trx, order);
        return 'confirmed';
      }
      if (order.status === 'pending_payment') {
        try {
          await trx.transaction(async (savepoint) => {
            await savepoint('orders')
              .where({ id: order.id })
              .update({ status: 'confirmed', settled_by_attempt_id: attemptId });
            await issueTickets(savepoint, order);
          });
          return 'confirmed';
        } catch (error) {
          if (error?.code !== CHECK_VIOLATION) throw error;
          await trx('payment_attempts')
            .where({ id: attemptId })
            .update({ refund_due: true, refund_reason: await refundReasonFor(trx, order) });
          await trx('orders')
            .where({ id: order.id })
            .update({ status: 'refund_required', settled_by_attempt_id: attemptId });
          return 'refund_required';
        }
      }
      // The order expired before the payment was confirmed (PAY-11).
      try {
        await trx.transaction(async (savepoint) => {
          await savepoint('orders')
            .where({ id: order.id })
            .update({ status: 'confirmed', settled_by_attempt_id: attemptId });
          await issueTickets(savepoint, order);
        });
        return 'confirmed_late';
      } catch (error) {
        if (error?.code !== CHECK_VIOLATION) throw error;
        await trx('payment_attempts')
          .where({ id: attemptId })
          .update({ refund_due: true, refund_reason: await refundReasonFor(trx, order) });
        await trx('orders')
          .where({ id: order.id })
          .update({ status: 'refund_required', settled_by_attempt_id: attemptId });
        return 'refund_required';
      }
    });
  }

  // A matching receipt that arrives after the success was settled is recorded once.
  async function recordLateReceipt(attempt) {
    if (attempt.mpesa_receipt_number) return;
    await db().transaction(async (trx) => {
      const receipt = await receiptFor(trx, attempt);
      if (!receipt) return;
      await trx('payment_attempts')
        .where({ id: attempt.id, status: 'succeeded' })
        .whereNull('mpesa_receipt_number')
        .update({ mpesa_receipt_number: receipt });
    });
  }

  // ---- verification with STK Query -----------------------------------------------------

  // Asks Safaricom for the outcome of one attempt and applies it. Returns the outcome
  // ('confirmed', 'failed', 'unknown', ...) for logging and tests.
  async function verify(attemptId) {
    const attempt = await db()('payment_attempts').where({ id: attemptId }).first();
    if (!attempt?.checkout_request_id) return 'not_sent';
    if (attempt.status === 'succeeded') {
      await recordLateReceipt(attempt);
      return 'already_processed';
    }
    // Pending attempts are always verified. An attempt already recorded as failed,
    // cancelled or timed out is re-checked only when a linked callback reports success: if
    // Safaricom confirms it, that late success must still be recorded (PAY-12).
    if (attempt.status !== 'pending') {
      const reportedSuccess = await db()('mpesa_callbacks')
        .where({ payment_attempt_id: attemptId, result_code: 0 })
        .first('id');
      if (!(reportedSuccess && VERIFIABLE_STATUSES.has(attempt.status))) return 'not_pending';
    }

    const result = await stk.query(attempt.checkout_request_id);
    if (result.outcome !== 'final') {
      await db()('payment_attempts')
        .where({ id: attemptId, status: 'pending' })
        .update({ last_queried_at: now() });
      return 'unknown';
    }
    if (result.status === 'succeeded') {
      return settleSuccess(attemptId, { resultDesc: result.resultDesc });
    }
    // A final non-success answer only ever moves a PENDING attempt.
    await db()('payment_attempts').where({ id: attemptId, status: 'pending' }).update({
      status: result.status,
      result_code: result.resultCode,
      result_desc: result.resultDesc,
      last_queried_at: now(),
    });
    return result.status;
  }

  // At most one verification per attempt at a time; concurrent callers share it.
  function verifyOnce(attemptId) {
    if (!inFlight.has(attemptId)) {
      inFlight.set(
        attemptId,
        verify(attemptId).finally(() => inFlight.delete(attemptId)),
      );
    }
    return inFlight.get(attemptId);
  }

  const verifyInBackground = (attemptId) => track(verifyOnce(attemptId));

  // ---- the callback inbox (migration 010) ----------------------------------------------

  // Stores a parsed callback. Exact repeats collapse to the existing row. Throws if the
  // database is unavailable.
  async function insertCallback(row) {
    const { rows } = await db().raw(
      `INSERT INTO mpesa_callbacks
         (checkout_request_id, merchant_request_id, result_code, amount_kes, receipt_number, phone_number)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        row.checkout_request_id,
        row.merchant_request_id,
        row.result_code,
        row.amount_kes,
        row.receipt_number,
        row.phone_number,
      ],
    );
    return rows[0]?.id ?? null; // null: an identical callback was already stored
  }

  // Links one stored callback to its attempt by exact request ids, or leaves it unmatched
  // and retryable. Never links by phone or amount.
  async function processCallback(callbackId) {
    const row = await db()('mpesa_callbacks').where({ id: callbackId }).first();
    if (!row || row.processed_at) return 'done';
    const attempt = await db()('payment_attempts')
      .where({ checkout_request_id: row.checkout_request_id })
      .first('id', 'merchant_request_id');
    if (!attempt) {
      // Possibly arrived before the request ids were saved: stays unprocessed, so it is
      // picked up again when the ids are saved or on the next reconciliation pass.
      await db()('mpesa_callbacks')
        .where({ id: callbackId })
        .whereNull('processed_at')
        .update({ outcome: 'unmatched' });
      return 'unmatched';
    }
    if (attempt.merchant_request_id !== row.merchant_request_id) {
      log('callback with mismatched request ids ignored');
      await db()('mpesa_callbacks')
        .where({ id: callbackId })
        .whereNull('processed_at')
        .update({ outcome: 'mismatched', processed_at: now(), phone_number: null });
      return 'mismatched';
    }
    const linked = await db()('mpesa_callbacks')
      .where({ id: callbackId })
      .whereNull('processed_at')
      .update({
        payment_attempt_id: attempt.id,
        outcome: 'linked',
        processed_at: now(),
        phone_number: null, // no longer needed once linked (data minimisation)
      });
    if (linked === 0) return 'done'; // processed concurrently
    await db()('payment_attempts')
      .where({ id: attempt.id })
      .whereNull('callback_received_at')
      .update({ callback_received_at: now() });
    verifyInBackground(attempt.id);
    return 'linked';
  }

  async function processCallbacksFor(checkoutRequestId) {
    const ids = await db()('mpesa_callbacks')
      .where({ checkout_request_id: checkoutRequestId })
      .whereNull('processed_at')
      .pluck('id');
    for (const id of ids) await processCallback(id);
  }

  // D1: callbacks are notifications. Returns:
  //   'stored'   - stored (or an identical one already was); processing continues in background
  //   'ignored'  - wrong token or malformed: nothing stored, nothing revealed
  //   'deferred' - valid, but the database could not store it right now; kept in memory and
  //                written later. The route answers 503 so that a resend, if Safaricom makes
  //                one, is not discouraged.
  async function receiveCallback(token, payload) {
    if (!enabled || !sameSecret(token, callbackToken)) {
      log('callback with an invalid token ignored');
      return 'ignored';
    }
    const row = parseStkCallback(payload);
    if (!row) {
      log('malformed callback ignored');
      return 'ignored';
    }
    let id;
    try {
      id = await insertCallback(row);
    } catch (error) {
      if (unstored.length >= MAX_QUEUED_CALLBACKS) unstored.shift();
      unstored.push(row);
      log(`callback could not be stored yet; queued (${codeOf(error)})`);
      return 'deferred';
    }
    if (id) track(processCallback(id));
    return 'stored';
  }

  // Writes callbacks that could not be stored earlier.
  async function flushUnstored() {
    while (unstored.length > 0) {
      const id = await insertCallback(unstored[0]); // throws if the database is still down
      unstored.shift();
      if (id) await processCallback(id);
    }
  }

  // ---- expiry ----------------------------------------------------------------------------

  async function expireOrder(orderId) {
    await db().transaction(async (trx) => {
      const order = await lockOrderContext(trx, orderId);
      if (order?.status !== 'pending_payment') return;
      const { rows } = await trx.raw('SELECT now() >= ?::timestamptz AS due', [order.expires_at]);
      if (!rows[0].due) return;
      await trx('orders').where({ id: orderId }).update({ status: 'expired' });
    });
  }

  // ---- reconciliation ------------------------------------------------------------------------

  // PAY-05/PAY-08 plus the reliability fixes: store queued callbacks, retry unmatched ones,
  // expire overdue reservations, verify pending attempts with STK Query, apply retention.
  // 'initiating' attempts are NEVER turned into failures here (their outcome is unknown).
  async function reconcile({ limit = 20, minAgeSeconds = FIRST_QUERY_AFTER_S } = {}) {
    await flushUnstored().catch((error) =>
      log(`queued callbacks still cannot be stored (${codeOf(error)})`),
    );

    const retryable = await db()('mpesa_callbacks')
      .whereNull('processed_at')
      .andWhere('received_at', '>', db().raw(`now() - ${KEEP_UNMATCHED}`))
      .orderBy('received_at')
      .limit(200)
      .pluck('id');
    for (const id of retryable) {
      await processCallback(id).catch((error) =>
        log(`callback processing failed and will be retried (${codeOf(error)})`),
      );
    }

    const overdue = await db()('orders')
      .where({ status: 'pending_payment' })
      .andWhere('expires_at', '<=', db().raw('now()'))
      .limit(100)
      .pluck('id');
    for (const id of overdue) await expireOrder(id);

    let verified = 0;
    if (enabled) {
      const due = await db()('payment_attempts')
        .where({ status: 'pending' })
        .whereNotNull('checkout_request_id')
        .andWhere('created_at', '<=', db().raw('now() - make_interval(secs => ?)', [minAgeSeconds]))
        .andWhere('created_at', '>', db().raw(`now() - ${GIVE_UP_AFTER}`))
        .andWhere((q) =>
          q
            .whereNull('last_queried_at')
            .orWhere(
              'last_queried_at',
              '<',
              db().raw(`now() - interval '${REQUERY_EVERY_S} seconds'`),
            ),
        )
        .orderBy('created_at')
        .limit(limit)
        .pluck('id');
      // One failing verification must not stop the others; it is retried next round.
      for (const id of due) {
        await verifyOnce(id).catch((error) =>
          log(`verification failed and will be retried (${codeOf(error)})`),
        );
      }
      verified = due.length;
    }

    // Retention: processed (linked) callbacks 30 days; unmatched/mismatched 90 days.
    await db()('mpesa_callbacks')
      .whereIn('outcome', ['linked', 'adopted'])
      .andWhere('processed_at', '<', db().raw(`now() - ${KEEP_PROCESSED}`))
      .del();
    await db()('mpesa_callbacks')
      .where((q) => q.whereIn('outcome', ['unmatched', 'mismatched']).orWhereNull('outcome'))
      .andWhere('received_at', '<', db().raw(`now() - ${KEEP_UNMATCHED}`))
      .del();

    return { expired: overdue.length, verified };
  }

  // ---- order view for the buyer ------------------------------------------------------------

  async function orderView(orderId) {
    const order = await db()('orders as o')
      .join('events as e', 'e.id', 'o.event_id')
      .join('ticket_types as t', 't.id', 'o.ticket_type_id')
      .where('o.id', orderId)
      .first(
        'o.id',
        'o.buyer_id',
        'o.status',
        'o.quantity',
        'o.unit_price_kes',
        'o.total_kes',
        'o.expires_at',
        'o.created_at',
        'e.id as event_id',
        'e.title as event_title',
        'e.venue as event_venue',
        'e.starts_at as event_starts_at',
        't.id as ticket_type_id',
        't.name as ticket_type_name',
        db().raw('now() AS db_now'),
      );
    if (!order) return null;
    const attempts = await db()('payment_attempts')
      .where({ order_id: orderId })
      .orderBy('created_at', 'asc')
      .select('id', 'status', 'phone_number', 'created_at');
    const tickets = await db()('tickets')
      .where({ order_id: orderId })
      .orderBy('issued_at')
      .select('id');
    const active = attempts.some((a) => ['initiating', 'pending'].includes(a.status));
    const payable = order.status === 'pending_payment' && order.expires_at > order.db_now;
    const isUncertain = (a) =>
      a.status === 'initiating' &&
      order.db_now.getTime() - a.created_at.getTime() >= uncertainAfterSeconds * 1000;
    return {
      buyerId: order.buyer_id,
      dto: {
        id: order.id,
        status: order.status,
        quantity: order.quantity,
        unitPriceKes: order.unit_price_kes,
        totalKes: order.total_kes,
        expiresAt: order.expires_at.toISOString(),
        serverNow: order.db_now.toISOString(),
        event: {
          id: order.event_id,
          title: order.event_title,
          venue: order.event_venue,
          startsAt: order.event_starts_at.toISOString(),
        },
        ticketType: { id: order.ticket_type_id, name: order.ticket_type_name },
        attempts: attempts.map((a) => ({
          id: a.id,
          status: a.status,
          uncertain: isUncertain(a),
          phone: maskPhone(a.phone_number),
          message: ATTEMPT_MESSAGES[isUncertain(a) ? 'uncertain' : a.status],
          createdAt: a.created_at.toISOString(),
        })),
        paymentUncertain: attempts.some(isUncertain),
        canRetry: payable && !active && attempts.length < MAX_PROMPTS_PER_ORDER,
        ticketIds: tickets.map((t) => t.id),
      },
    };
  }

  async function ownOrder(attendeeId, orderId) {
    let view = await orderView(orderId);
    if (!view || view.buyerId !== attendeeId) throw new HttpError(404, 'not_found');
    // Never show a stale reservation: expire it now if its time is up.
    if (
      view.dto.status === 'pending_payment' &&
      new Date(view.dto.expiresAt) <= new Date(view.dto.serverNow)
    ) {
      await expireOrder(orderId);
      view = await orderView(orderId);
    }
    return view.dto;
  }

  // ---- organiser views (D4 and manual reconciliation) ------------------------------------

  async function refundsForEvent(eventId) {
    const rows = await db()('payment_attempts as a')
      .join('orders as o', 'o.id', 'a.order_id')
      .join('ticket_types as t', 't.id', 'o.ticket_type_id')
      .where({ 'o.event_id': eventId, 'a.refund_due': true })
      .orderBy('a.updated_at', 'desc')
      .select(
        'a.id',
        'a.mpesa_receipt_number',
        'a.amount_kes',
        'a.phone_number',
        'a.refund_reason',
        'a.updated_at',
        'o.quantity',
        't.name as ticket_type_name',
      );
    return rows.map((r) => ({
      id: r.id,
      receipt: r.mpesa_receipt_number,
      amountKes: r.amount_kes,
      phone: maskPhone(r.phone_number),
      reason: r.refund_reason,
      ticketTypeName: r.ticket_type_name,
      quantity: r.quantity,
      recordedAt: r.updated_at.toISOString(),
    }));
  }

  // "Payments to check": prompts whose outcome is unknown (older than 2 minutes, so the
  // prompt has expired on the handset), each with any stored callbacks that MIGHT belong to
  // it (same phone and amount, received soon after). Nothing here is linked automatically;
  // the organiser checks the account reference in their M-Pesa statement.
  async function paymentChecksForEvent(eventId) {
    const attempts = await db()('payment_attempts as a')
      .join('orders as o', 'o.id', 'a.order_id')
      .join('ticket_types as t', 't.id', 'o.ticket_type_id')
      .where({ 'o.event_id': eventId, 'a.status': 'initiating' })
      .andWhere(
        'a.created_at',
        '<=',
        db().raw('now() - make_interval(secs => ?)', [checkAfterSeconds]),
      )
      .orderBy('a.created_at', 'desc')
      .select(
        'a.id',
        'a.amount_kes',
        'a.phone_number',
        'a.created_at',
        'o.account_reference',
        'o.status as order_status',
        'o.quantity',
        't.name as ticket_type_name',
      );
    const result = [];
    for (const a of attempts) {
      const possible = await db()('mpesa_callbacks')
        .whereNull('processed_at')
        .andWhere({ result_code: 0, phone_number: a.phone_number, amount_kes: a.amount_kes })
        .andWhere('received_at', '>=', a.created_at)
        .andWhere(
          'received_at',
          '<=',
          db().raw(`?::timestamptz + ${POSSIBLE_MATCH_WINDOW}`, [a.created_at]),
        )
        .orderBy('received_at')
        .select('receipt_number', 'received_at');
      result.push({
        id: a.id,
        accountReference: a.account_reference,
        amountKes: a.amount_kes,
        phone: maskPhone(a.phone_number),
        promptedAt: a.created_at.toISOString(),
        orderStatus: a.order_status,
        ticketTypeName: a.ticket_type_name,
        quantity: a.quantity,
        possibleCallbacks: possible.map((c) => ({
          receipt: c.receipt_number,
          receivedAt: c.received_at.toISOString(),
        })),
      });
    }
    return result;
  }

  // Opens a paid order (purchase or upgrade) with its first payment attempt and sends the
  // prompt. Returns the order id. Every rule is also enforced by the database triggers.
  async function openPaidOrder({
    buyerId,
    eventId,
    ticketTypeId,
    quantity,
    phone,
    actedBy = null,
    gate = false,
    upgrade = null,
  }) {
    requireEnabled();
    const msisdn = normaliseMpesaPhone(phone);
    if (!msisdn) throw new HttpError(400, 'invalid_phone');
    let attemptId;
    let orderId;
    try {
      ({ attemptId, orderId } = await db().transaction(async (trx) => {
        await lockAccounts(trx, buyerId, msisdn);
        const unpaid = await trx('orders')
          .where({ buyer_id: buyerId, status: 'pending_payment' })
          .andWhere('expires_at', '>', trx.raw('now()'))
          .first('id');
        if (unpaid) throw new HttpError(409, 'pending_order_exists');

        const event = await trx('events')
          .where({ id: eventId })
          .forShare()
          .first('status', 'gate_sales_enabled');
        // FB-06: sales continue while an event is Ongoing.
        if (!['published', 'ongoing'].includes(event?.status))
          throw new HttpError(404, 'not_found');
        if (gate && !event.gate_sales_enabled) throw new HttpError(409, 'gate_sales_disabled');
        const type = await trx('ticket_types')
          .where({ id: ticketTypeId, event_id: eventId })
          .forUpdate()
          .first(
            'price_kes',
            'is_public',
            'gate_sale',
            'group_size',
            'quantity_total',
            'quantity_issued',
            'quantity_reserved',
          );
        if (!type) throw new HttpError(404, 'not_found');
        if (gate ? !type.gate_sale : !upgrade && (!type.is_public || type.gate_sale)) {
          throw new HttpError(404, 'not_found');
        }
        if (type.price_kes === 0) throw new HttpError(409, 'ticket_type_free');
        const unitPrice = upgrade ? type.price_kes - upgrade.paidPerTicket : type.price_kes;
        if (upgrade && unitPrice <= 0) throw new HttpError(409, 'upgrade_not_more_expensive');
        const total = unitPrice * quantity;
        if (total > MAX_ORDER_TOTAL_KES) throw new HttpError(409, 'order_total_too_high');
        const remaining = type.quantity_total - type.quantity_issued - type.quantity_reserved;
        const seats = quantity * type.group_size;
        if (remaining <= 0) throw new HttpError(409, 'sold_out');
        if (remaining < seats) throw new HttpError(409, 'not_enough_tickets');
        await enforcePromptLimits(trx, buyerId, msisdn);

        const kind = upgrade ? 'upgrade' : 'purchase';
        const [order] = await trx('orders')
          .insert({
            kind,
            buyer_id: buyerId,
            event_id: eventId,
            ticket_type_id: ticketTypeId,
            quantity,
            list_price_kes: type.price_kes,
            unit_price_kes: unitPrice,
            total_kes: total,
            account_reference: newAccountReference(),
            acted_by: actedBy,
            upgrade_from_ticket_id: upgrade?.ticketId ?? null,
            status: 'pending_payment', // set by the database trigger in any case
          })
          .returning('id');
        const [attempt] = await trx('payment_attempts')
          .insert({ order_id: order.id, order_kind: kind, amount_kes: total, phone_number: msisdn })
          .returning('id');
        return { attemptId: attempt.id, orderId: order.id };
      }));
    } catch (error) {
      if (error?.code === CHECK_VIOLATION && error.constraint === 'ticket_types_inventory') {
        throw new HttpError(409, 'not_enough_tickets');
      }
      if (error?.code === UNIQUE_VIOLATION && error.constraint === 'orders_one_live_upgrade_key') {
        throw new HttpError(409, 'upgrade_in_progress');
      }
      if (error?.code === CHECK_VIOLATION && /cannot be upgraded/.test(error.message ?? '')) {
        throw new HttpError(409, 'ticket_not_upgradable');
      }
      if (error?.code === CHECK_VIOLATION && /Gate stock|gate staff/.test(error.message ?? '')) {
        throw new HttpError(403, 'forbidden');
      }
      throw error;
    }
    await sendPrompt(attemptId);
    return orderId;
  }

  const requireEnabled = () => {
    if (!enabled) throw new HttpError(503, 'payments_unavailable');
  };

  return Object.freeze({
    enabled,

    // D1–D3: creates a pending order (reserving inventory for 5 minutes) and its first
    // payment attempt, then sends the STK prompt. Online purchases of public types.
    async createCheckout({ attendeeId, eventId, ticketTypeId, quantity, phone }) {
      const orderId = await openPaidOrder({
        buyerId: attendeeId,
        eventId,
        ticketTypeId,
        quantity,
        phone,
      });
      return ownOrder(attendeeId, orderId);
    },

    // FB-16: an assigned gate staff member sells gate stock with an M-Pesa prompt to the
    // attendee's phone. Tickets are issued only after Safaricom confirms (as online).
    async createGateCheckout({ staffId, attendeeId, eventId, ticketTypeId, quantity, phone }) {
      const orderId = await openPaidOrder({
        buyerId: attendeeId,
        eventId,
        ticketTypeId,
        quantity,
        phone,
        actedBy: staffId,
        gate: true,
      });
      return (await orderView(orderId)).dto;
    },

    // FB-12: an organiser-side account starts an upgrade of one ticket to another tier. The
    // holder is prompted for the balance (target price minus what was paid for the original,
    // per ticket); the original stays valid until that payment is confirmed.
    async createUpgrade({ actorId, eventId, ticketId, targetTypeId, phone }) {
      const source = await db()('tickets as t')
        .join('orders as o', 'o.id', 't.order_id')
        .where({ 't.id': ticketId, 't.event_id': eventId })
        .first('t.holder_id', 't.status', 'o.unit_price_kes', 'o.seats', 'o.quantity');
      if (!source) throw new HttpError(404, 'not_found');
      if (source.status !== 'valid') throw new HttpError(409, 'ticket_not_upgradable');
      const paidPerTicket = Math.floor((source.unit_price_kes * source.quantity) / source.seats);
      const orderId = await openPaidOrder({
        buyerId: source.holder_id,
        eventId,
        ticketTypeId: targetTypeId,
        quantity: 1,
        phone,
        actedBy: actorId,
        upgrade: { ticketId, paidPerTicket },
      });
      return (await orderView(orderId)).dto;
    },

    // PAY-08 retry: a new prompt for the same order while its reservation is valid. Not
    // possible while an attempt is initiating (including an uncertain one) or pending.
    async retryPayment({ attendeeId, orderId, phone }) {
      requireEnabled();
      const msisdn = normaliseMpesaPhone(phone);
      if (!msisdn) throw new HttpError(400, 'invalid_phone');
      let attemptId;
      try {
        attemptId = await db().transaction(async (trx) => {
          await lockAccounts(trx, attendeeId, msisdn);
          const order = await trx('orders')
            .where({ id: orderId, buyer_id: attendeeId })
            .forUpdate()
            .first('status', 'expires_at', trx.raw('now() AS db_now'), 'total_kes', 'kind');
          if (!order) throw new HttpError(404, 'not_found');
          if (order.status !== 'pending_payment' || order.expires_at <= order.db_now) {
            throw new HttpError(409, 'order_not_payable');
          }
          const attempts = await trx('payment_attempts')
            .where({ order_id: orderId })
            .select('status');
          if (attempts.some((a) => ['initiating', 'pending'].includes(a.status))) {
            throw new HttpError(409, 'payment_in_progress');
          }
          if (attempts.length >= MAX_PROMPTS_PER_ORDER) {
            throw new HttpError(409, 'too_many_payment_attempts');
          }
          await enforcePromptLimits(trx, attendeeId, msisdn);
          const [attempt] = await trx('payment_attempts')
            .insert({
              order_id: orderId,
              order_kind: order.kind,
              amount_kes: order.total_kes,
              phone_number: msisdn,
            })
            .returning('id');
          return attempt.id;
        });
      } catch (error) {
        if (
          error?.code === UNIQUE_VIOLATION &&
          error.constraint === 'payment_attempts_one_active_key'
        ) {
          throw new HttpError(409, 'payment_in_progress');
        }
        if (error?.code === CHECK_VIOLATION && /can no longer be paid/.test(error.message ?? '')) {
          throw new HttpError(409, 'order_not_payable');
        }
        throw error;
      }
      await sendPrompt(attemptId);
      return ownOrder(attendeeId, orderId);
    },

    getOrder: ownOrder,

    async pendingOrder(attendeeId) {
      const row = await db()('orders')
        .where({ buyer_id: attendeeId, status: 'pending_payment' })
        .andWhere('expires_at', '>', db().raw('now()'))
        .orderBy('created_at', 'desc')
        .first('id');
      return row ? ownOrder(attendeeId, row.id) : null;
    },

    // Stores the callback (awaited, so the route knows whether it is safe), then processes
    // it in the background. The whole call is tracked so settled() waits for it.
    handleCallback: (token, payload) => {
      const stored = receiveCallback(token, payload);
      track(stored);
      return stored;
    },

    reconcile,
    refundsForEvent,
    paymentChecksForEvent,

    // Waits for background work to finish (tests, graceful shutdown).
    async settled() {
      while (background.size > 0) await Promise.allSettled([...background]);
    },
  });
}
