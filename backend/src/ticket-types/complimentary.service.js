// Complimentary tickets (TKT-02, TKT-03; Stage 14 phase 1). An event's organiser issues 1–5
// tickets of any of the event's ticket types (public or private) to a registered attendee,
// identified by email. They are confirmed immediately, never charged and never revenue
// (unit price 0; the list price is recorded for reporting), and appear in the attendee's
// My Tickets.
//
// The database is the final authority, even under simultaneous requests: the issuer must be
// this event's organiser (orders_issued_by_fk), the recipient an attendee (orders_buyer_fk),
// the event Draft, Published or Ongoing (orders_before_insert), the list price the type's
// current price, and inventory/capacity are never exceeded (ticket-type row lock plus the
// ticket_types_inventory CHECK). The lock order matches the triggers: event, then ticket type.
import { logActivity, orgActor } from '../activity/activity.service.js';
import { newToken } from '../auth/tokens.js';
import { HttpError } from '../http/errors.js';

const CHECK_VIOLATION = '23514';
export const ISSUABLE_STATUSES = new Set(['draft', 'published', 'ongoing']);

function mapIssueError(error) {
  if (error?.code === CHECK_VIOLATION && error.constraint === 'ticket_types_inventory') {
    return new HttpError(409, 'not_enough_tickets');
  }
  return error;
}

// Only what the organiser needs: the email they entered, the type, quantity and when.
const toIssueDto = (row) => ({
  id: row.id,
  attendeeEmail: row.email,
  ticketTypeId: row.ticket_type_id,
  ticketTypeName: row.ticket_type_name,
  quantity: row.quantity,
  listPriceKes: row.list_price_kes,
  issuedAt: new Date(row.confirmed_at).toISOString(),
});

export function createComplimentaryService({ db }) {
  const issued = (conn, eventId) =>
    conn('orders')
      .join('users', 'users.id', 'orders.buyer_id')
      .join('ticket_types', 'ticket_types.id', 'orders.ticket_type_id')
      .where({ 'orders.event_id': eventId, 'orders.kind': 'complimentary' })
      .select(
        'orders.id',
        'users.email',
        'orders.ticket_type_id',
        'ticket_types.name as ticket_type_name',
        'orders.quantity',
        'orders.list_price_kes',
        'orders.confirmed_at',
      );

  return Object.freeze({
    // `eventId` and `organiserId` come from requireEventOrganiser (req.event).
    async list(eventId) {
      const rows = await issued(db(), eventId).orderBy([
        { column: 'orders.confirmed_at', order: 'desc' },
        { column: 'orders.id', order: 'desc' },
      ]);
      return rows.map(toIssueDto);
    },

    // `org` is req.org: the owner is stored as issued_by, the acting account logged (FB-14).
    async issue({ eventId, org, ticketTypeId, email, quantity }) {
      let orderId;
      try {
        orderId = await db().transaction(async (trx) => {
          const event = await trx('events').where({ id: eventId }).forShare().first('status');
          if (!event || !ISSUABLE_STATUSES.has(event.status)) {
            throw new HttpError(409, 'event_not_issuable');
          }
          const type = await trx('ticket_types')
            .where({ id: ticketTypeId, event_id: eventId })
            .forUpdate()
            .first(
              'price_kes',
              'quantity_total',
              'quantity_issued',
              'quantity_reserved',
              'group_size',
            );
          if (!type) throw new HttpError(404, 'ticket_type_not_found');
          if (
            type.quantity_total - type.quantity_issued - type.quantity_reserved <
            quantity * type.group_size
          ) {
            throw new HttpError(409, 'not_enough_tickets');
          }
          const attendee = await trx('users')
            .whereRaw('lower(email) = ?', [email])
            .where({ role: 'attendee', is_active: true })
            .first('id');
          if (!attendee) throw new HttpError(404, 'attendee_not_found');

          const [order] = await trx('orders')
            .insert({
              kind: 'complimentary',
              buyer_id: attendee.id,
              event_id: eventId,
              ticket_type_id: ticketTypeId,
              quantity,
              list_price_kes: type.price_kes,
              unit_price_kes: 0,
              total_kes: 0,
              issued_by: org.organiserId,
              acted_by: org.actorId, // FB-04/FB-14: the account that actually issued them
              status: 'confirmed', // set by the database trigger in any case
            })
            .returning('id');
          await trx('tickets').insert(
            Array.from({ length: quantity * type.group_size }, () => ({
              order_id: order.id,
              event_id: eventId,
              ticket_type_id: ticketTypeId,
              attendee_id: attendee.id,
              qr_token: newToken(),
            })),
          );
          await logActivity(trx, {
            ...orgActor(org),
            eventId,
            action: 'tickets.complimentary_issued',
            details: {
              orderId: order.id,
              recipientEmail: email,
              ticketTypeId,
              quantity,
              faceValueKes: type.price_kes * quantity,
            },
          });
          return order.id;
        });
      } catch (error) {
        throw mapIssueError(error);
      }
      return toIssueDto(await issued(db(), eventId).where('orders.id', orderId).first());
    },
  });
}
