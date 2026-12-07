// QR ticket check-in (QR-01 to QR-05, ST-03; Stage 11 safeguards 1, 2, 4).
//
// The database is authoritative. Every scan is classified INSIDE a transaction that takes
// the approved lock order (event FOR SHARE -> ticket FOR UPDATE -> assignment, the last
// taken by the check_ins trigger), re-reading the ticket under its row lock. Two
// simultaneous scans of one ticket therefore serialise: the second sees 'checked_in'. If the
// check-in insert still loses a race, its transaction is rolled back and the scan is
// recorded as already_used; only the specific expected constraint failures are mapped that
// way, everything else propagates.
//
// Raw QR tokens are never stored, logged or returned: scan_attempts keeps a SHA-256 hash.
import { createHash } from 'node:crypto';
import { HttpError } from '../http/errors.js';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/; // the tickets.qr_token format
const OPEN_STATUSES = new Set(['published', 'ongoing']);
const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';

export const SCAN_RESULTS = [
  'accepted',
  'already_used',
  'ticket_cancelled',
  'invalid_token',
  'wrong_event',
  'event_not_open',
  'ticket_replaced',
];

export const tokenHash = (token) => createHash('sha256').update(token, 'utf8').digest('hex');

// Carries a rejection out of the check-in transaction so it is rolled back.
class Rejection extends Error {
  constructor(outcome, ticketId = null) {
    super(outcome);
    this.outcome = outcome;
    this.ticketId = ticketId;
  }
}

// The check-in insert lost a race (or the ticket changed meanwhile): these are the only
// failures that mean "already used". Anything else is a real error.
export function isLostRace(error) {
  if (error?.code === UNIQUE_VIOLATION && error.constraint === 'check_ins_ticket_id_key') {
    return true;
  }
  return (
    error?.code === CHECK_VIOLATION &&
    /^Ticket is checked_in and cannot be checked in/.test(error.message ?? '')
  );
}

// The assignment was revoked between the access check and the insert.
export const isRevokedDuringScan = (error) =>
  error?.code === CHECK_VIOLATION &&
  /The scanner is not actively assigned to this event/.test(error.message ?? '');

export function createCheckInService({ db }) {
  async function recordAttempt(
    { eventId, assignmentId, staffId, entranceLabel, hash, ticketId, outcome },
    knex = db(),
  ) {
    await knex('scan_attempts').insert({
      event_id: eventId,
      assignment_id: assignmentId,
      gate_staff_id: staffId,
      entrance_label: entranceLabel,
      ticket_id: outcome === 'invalid_token' ? null : ticketId,
      token_sha256: hash,
      outcome,
    });
  }

  async function firstCheckIn(ticketId) {
    const row = await db()('check_ins')
      .where({ ticket_id: ticketId })
      .first('checked_in_at', 'entrance_label');
    return row ? { at: row.checked_in_at.toISOString(), entranceLabel: row.entrance_label } : null;
  }

  return Object.freeze({
    // `eventId` and `assignmentId` come from requireEventStaff (active assignment checked).
    async scan({ eventId, assignmentId, staffId, entranceLabel, token }) {
      const hash = tokenHash(token);
      const base = { eventId, assignmentId, staffId, entranceLabel, hash };
      let ticketTypeName = null;

      try {
        const checkIn = await db().transaction(async (trx) => {
          const event = await trx('events').where({ id: eventId }).forShare().first('status');
          if (!TOKEN_PATTERN.test(token)) throw new Rejection('invalid_token');

          // Which event does this token belong to? (No lock needed to classify another
          // event's ticket; this event's ticket is re-read under its lock below.)
          const found = await trx('tickets').where({ qr_token: token }).first('id', 'event_id');
          if (!found) throw new Rejection('invalid_token');
          if (found.event_id !== eventId) throw new Rejection('wrong_event', found.id);
          if (!OPEN_STATUSES.has(event.status)) throw new Rejection('event_not_open', found.id);

          const ticket = (
            await trx.raw(
              `SELECT t.id, t.status, tt.name AS ticket_type_name
                 FROM tickets t JOIN ticket_types tt ON tt.id = t.ticket_type_id
                WHERE t.id = ? AND t.event_id = ?
                FOR UPDATE OF t`,
              [found.id, eventId],
            )
          ).rows[0];
          ticketTypeName = ticket.ticket_type_name;
          if (ticket.status === 'cancelled') throw new Rejection('ticket_cancelled', ticket.id);
          if (ticket.status === 'checked_in') throw new Rejection('already_used', ticket.id);
          if (ticket.status === 'upgraded') throw new Rejection('ticket_replaced', ticket.id);

          const [row] = await trx('check_ins')
            .insert({
              ticket_id: ticket.id,
              event_id: eventId,
              assignment_id: assignmentId,
              gate_staff_id: staffId,
              entrance_label: entranceLabel,
            })
            .returning(['id', 'checked_in_at']);
          await recordAttempt({ ...base, ticketId: ticket.id, outcome: 'accepted' }, trx);
          return row;
        });
        return {
          result: 'accepted',
          ticketTypeName,
          checkedInAt: checkIn.checked_in_at.toISOString(),
        };
      } catch (error) {
        let rejection = error instanceof Rejection ? error : null;
        if (!rejection && isLostRace(error)) {
          const found = await db()('tickets').where({ qr_token: token }).first('id');
          rejection = new Rejection('already_used', found?.id ?? null);
        }
        if (!rejection) {
          if (isRevokedDuringScan(error)) throw new HttpError(404, 'not_found');
          throw error;
        }
        // The check-in transaction was rolled back; record the rejected scan on its own.
        try {
          await recordAttempt({
            ...base,
            ticketId: rejection.ticketId,
            outcome: rejection.outcome,
          });
        } catch (recordError) {
          if (isRevokedDuringScan(recordError)) throw new HttpError(404, 'not_found');
          throw recordError;
        }
        const response = { result: rejection.outcome };
        if (rejection.outcome === 'already_used' || rejection.outcome === 'ticket_cancelled') {
          if (ticketTypeName === null && rejection.ticketId) {
            const type = await db()('tickets as t')
              .join('ticket_types as tt', 'tt.id', 't.ticket_type_id')
              .where('t.id', rejection.ticketId)
              .first('tt.name');
            ticketTypeName = type?.name ?? null;
          }
          response.ticketTypeName = ticketTypeName;
        }
        if (rejection.outcome === 'already_used') {
          response.firstCheckIn = await firstCheckIn(rejection.ticketId);
        }
        return response;
      }
    },

    // FB-19: find this event's tickets held by an attendee with this phone number (matched
    // on its last 9 digits, so 07…, 2547… and +2547… all match). Only what the gate needs:
    // first name and initial, masked phone, tier and whether the ticket can be admitted.
    // Every lookup is in the activity log (who searched, how many results; never the number).
    async lookup({ eventId, staffId, phone }) {
      const digits = phone.replace(/\D/g, '');
      if (digits.length < 9) throw new HttpError(400, 'invalid_phone');
      const last9 = digits.slice(-9);
      const knex = db();
      const event = await knex('events').where({ id: eventId }).first('status');
      const rows = await knex('tickets as t')
        .join('users as u', 'u.id', 't.holder_id')
        .join('ticket_types as tt', 'tt.id', 't.ticket_type_id')
        .leftJoin('check_ins as c', 'c.ticket_id', 't.id')
        .where('t.event_id', eventId)
        .whereRaw("right(regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g'), 9) = ?", [last9])
        .orderBy([{ column: 'tt.name' }, { column: 't.issued_at' }])
        .limit(20)
        .select(
          't.id',
          't.status',
          'u.full_name',
          'u.phone',
          'tt.name as ticket_type_name',
          'c.checked_in_at',
          'c.entrance_label',
        );
      await knex.raw('SELECT log_event_activity(?, ?, ?, ?, ?::jsonb)', [
        eventId,
        staffId,
        'gate_staff',
        'guest.looked_up',
        JSON.stringify({ results: rows.length }),
      ]);
      const open = OPEN_STATUSES.has(event.status);
      return rows.map((r) => {
        const [first, ...rest] = r.full_name.trim().split(/\s+/);
        return {
          ticketId: r.id,
          holder: rest.length ? `${first} ${rest.at(-1)[0]}.` : first,
          phone: `•••• ${String(r.phone).replace(/\D/g, '').slice(-3)}`,
          ticketTypeName: r.ticket_type_name,
          status: r.status,
          checkedIn: r.checked_in_at
            ? { at: r.checked_in_at.toISOString(), entranceLabel: r.entrance_label }
            : null,
          eligible: open && r.status === 'valid',
          reason: !open ? 'event_not_open' : r.status === 'valid' ? null : r.status,
        };
      });
    },

    // FB-19: admit a ticket found by lookup. The same database rules as a QR scan apply
    // (event open, ticket valid, single check-in, active assignment); the check-in is
    // recorded with method 'lookup' so final reports can tell the routes apart.
    async admitByLookup({ eventId, assignmentId, staffId, entranceLabel, ticketId }) {
      try {
        const row = await db().transaction(async (trx) => {
          const event = await trx('events').where({ id: eventId }).forShare().first('status');
          if (!OPEN_STATUSES.has(event.status)) throw new Rejection('event_not_open', ticketId);
          const ticket = await trx('tickets')
            .where({ id: ticketId, event_id: eventId })
            .forUpdate()
            .first('id', 'status');
          if (!ticket) throw new HttpError(404, 'not_found');
          if (ticket.status === 'checked_in') throw new Rejection('already_used', ticketId);
          if (ticket.status === 'cancelled') throw new Rejection('ticket_cancelled', ticketId);
          if (ticket.status === 'upgraded') throw new Rejection('ticket_replaced', ticketId);
          const [inserted] = await trx('check_ins')
            .insert({
              ticket_id: ticket.id,
              event_id: eventId,
              assignment_id: assignmentId,
              gate_staff_id: staffId,
              entrance_label: entranceLabel,
              method: 'lookup',
            })
            .returning(['checked_in_at']);
          return inserted;
        });
        return { result: 'accepted', checkedInAt: row.checked_in_at.toISOString() };
      } catch (error) {
        if (error instanceof Rejection) {
          const response = { result: error.outcome };
          if (error.outcome === 'already_used')
            response.firstCheckIn = await firstCheckIn(ticketId);
          return response;
        }
        if (isLostRace(error))
          return { result: 'already_used', firstCheckIn: await firstCheckIn(ticketId) };
        if (isRevokedDuringScan(error)) throw new HttpError(404, 'not_found');
        throw error;
      }
    },
  });
}
