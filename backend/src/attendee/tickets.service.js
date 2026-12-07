// Free ticket claims and the attendee's own tickets (FR-08, TKT-01, TKT-03, TKT-04,
// ACC-05, SEC-07).
//
// A claim is one transaction: a confirmed free_claim order for exactly 1 ticket, then that
// ticket with a fresh random QR token. The database enforces the rules even under
// simultaneous requests: the partial unique index orders_one_free_claim_key (one claim per
// attendee per ticket type), the ticket-type row lock plus the inventory CHECK (no
// overselling), public types and published/ongoing events only, and the deferred check
// that a confirmed order has exactly its tickets.
import { HttpError } from '../http/errors.js';
import { newToken } from '../auth/tokens.js';

const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';

const TICKET_COLUMNS = [
  'tickets.id',
  'tickets.qr_token',
  'tickets.status',
  'tickets.issued_at',
  'events.id as event_id',
  'events.title as event_title',
  'events.venue as event_venue',
  'events.starts_at as event_starts_at',
  'events.ends_at as event_ends_at',
  'events.status as event_status',
  'ticket_types.name as ticket_type_name',
  'orders.kind as order_kind',
];

export const toTicketDto = (row) => ({
  id: row.id,
  // The QR code encodes only this random token (SEC-07); it is returned to its holder only.
  // An upgraded ticket's token no longer admits anyone, so it is not returned (FB-12).
  qrToken: row.status === 'upgraded' ? null : row.qr_token,
  status: row.status,
  issuedAt: row.issued_at.toISOString(),
  kind: row.order_kind,
  ticketTypeName: row.ticket_type_name,
  event: {
    id: row.event_id,
    title: row.event_title,
    venue: row.event_venue,
    startsAt: row.event_starts_at.toISOString(),
    endsAt: row.event_ends_at ? row.event_ends_at.toISOString() : null,
    status: row.event_status,
  },
});

function mapClaimError(error) {
  if (error?.code === UNIQUE_VIOLATION && error.constraint === 'orders_one_free_claim_key') {
    return new HttpError(409, 'already_claimed');
  }
  if (error?.code === CHECK_VIOLATION && error.constraint === 'ticket_types_inventory') {
    return new HttpError(409, 'sold_out');
  }
  return error;
}

export function createTicketsService({ db }) {
  const ownTickets = (attendeeId) =>
    db()('tickets')
      .join('events', 'events.id', 'tickets.event_id')
      .join('ticket_types', 'ticket_types.id', 'tickets.ticket_type_id')
      .join('orders', 'orders.id', 'tickets.order_id')
      // FB-21: the CURRENT holder (after a transfer, the previous holder loses access).
      .where('tickets.holder_id', attendeeId);

  // 404 unless the ticket belongs to this attendee: other people's tickets are never
  // revealed, not even their existence.
  async function getOwn(attendeeId, ticketId) {
    const row = await ownTickets(attendeeId).where('tickets.id', ticketId).first(TICKET_COLUMNS);
    if (!row) throw new HttpError(404, 'not_found');
    return toTicketDto(row);
  }

  return Object.freeze({
    getOwn,

    async claimFree({ attendeeId, eventId, ticketTypeId }) {
      let ticketId;
      try {
        ticketId = await db().transaction(async (trx) => {
          // Same lock order as the database triggers: event (share) -> ticket type.
          const event = await trx('events').where({ id: eventId }).forShare().first('status');
          // Only public, on-sale events are claimable (EVT-01; FB-06 adds Ongoing).
          if (!event || !['published', 'ongoing'].includes(event.status)) {
            throw new HttpError(404, 'not_found');
          }
          const type = await trx('ticket_types')
            .where({ id: ticketTypeId, event_id: eventId })
            .forUpdate()
            .first(
              'price_kes',
              'is_public',
              'quantity_total',
              'quantity_issued',
              'quantity_reserved',
              'group_size',
              'gate_sale',
            );
          // Private types are invisible to the public interface (TKT-03).
          if (!type || !type.is_public || type.gate_sale) throw new HttpError(404, 'not_found');
          if (type.price_kes !== 0) throw new HttpError(409, 'ticket_type_not_free');
          if (
            type.quantity_total - type.quantity_issued - type.quantity_reserved <
            type.group_size
          ) {
            throw new HttpError(409, 'sold_out');
          }

          const [order] = await trx('orders')
            .insert({
              kind: 'free_claim',
              buyer_id: attendeeId,
              event_id: eventId,
              ticket_type_id: ticketTypeId,
              quantity: 1,
              list_price_kes: 0,
              unit_price_kes: 0,
              total_kes: 0,
              status: 'confirmed', // set by the database trigger in any case
            })
            .returning('id');
          // A free group ticket (FB-03) gives one ticket per person.
          const [ticket] = await trx('tickets')
            .insert(
              Array.from({ length: type.group_size }, () => ({
                order_id: order.id,
                event_id: eventId,
                ticket_type_id: ticketTypeId,
                attendee_id: attendeeId,
                qr_token: newToken(),
              })),
            )
            .returning('id');
          return ticket.id;
        });
      } catch (error) {
        throw mapClaimError(error);
      }
      return getOwn(attendeeId, ticketId);
    },

    // FB-21: give a valid ticket to another existing attendee account. Ownership and the QR
    // token change together in the database (transfer_ticket); the previous holder loses
    // access at once and cannot take it back — only the new holder can transfer it again.
    async transfer(attendeeId, ticketId, recipientEmail) {
      try {
        await db().transaction(async (trx) => {
          const ticket = await trx('tickets')
            .where({ id: ticketId, holder_id: attendeeId })
            .forUpdate()
            .first('status');
          if (!ticket) throw new HttpError(404, 'not_found');
          if (ticket.status !== 'valid') throw new HttpError(409, 'ticket_not_transferable');
          const recipient = await trx('users')
            .whereRaw('lower(email) = ?', [recipientEmail])
            .where({ role: 'attendee', is_active: true })
            .first('id');
          if (!recipient) throw new HttpError(404, 'attendee_not_found');
          if (recipient.id === attendeeId) throw new HttpError(409, 'transfer_to_self');
          await trx.raw('SELECT transfer_ticket(?, ?, ?, ?)', [
            ticketId,
            attendeeId,
            recipient.id,
            newToken(),
          ]);
        });
      } catch (error) {
        if (
          error?.code === CHECK_VIOLATION &&
          /upgrade payment in progress/.test(error.message ?? '')
        ) {
          throw new HttpError(409, 'upgrade_in_progress');
        }
        if (
          error?.code === CHECK_VIOLATION &&
          /cannot be transferred|current holder/.test(error.message ?? '')
        ) {
          throw new HttpError(409, 'ticket_not_transferable');
        }
        throw error;
      }
      return { transferred: true };
    },

    // The attendee's tickets, soonest event first.
    async listOwn(attendeeId) {
      const rows = await ownTickets(attendeeId)
        .orderBy([
          { column: 'events.starts_at', order: 'asc' },
          { column: 'tickets.issued_at', order: 'asc' },
        ])
        .select(TICKET_COLUMNS);
      return rows.map(toTicketDto);
    },
  });
}
