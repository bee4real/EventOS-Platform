// Organiser ticket-type management (FR-05, DB-06, TKT-01, TKT-03).
//
// The database stays the authority on inventory: capacity (ticket_types_guard locks the
// event row), the issued/reserved counters (changed only by the database) and
// quantity_total >= issued + reserved (ticket_types_inventory). This layer adds the
// editability rule, then maps the database's refusals to stable error codes.
import { HttpError } from '../http/errors.js';

// TKT-05 (revised 2026-11-17): ticket types stay editable while the event is Ongoing; only
// Completed and Cancelled events are locked. Every inventory safeguard still applies.
export const TICKET_TYPE_EDITABLE_STATUSES = new Set(['draft', 'published', 'ongoing']);

const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

const COLUMNS = [
  'id',
  'name',
  'description',
  'price_kes',
  'is_public',
  'quantity_total',
  'quantity_issued',
  'quantity_reserved',
  'group_size',
  'gate_sale',
  'created_at',
  'updated_at',
];

export const toTicketTypeDto = (row) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  priceKes: row.price_kes,
  isFree: row.price_kes === 0,
  isPublic: row.is_public,
  // FB-03: quantities in tickets (groups for a group type); seats are people.
  groupSize: row.group_size,
  gateSale: row.gate_sale,
  quantityTotal: row.quantity_total / row.group_size,
  seatsTotal: row.quantity_total,
  quantityIssued: row.quantity_issued,
  quantityReserved: row.quantity_reserved,
  // Approved definition of availability (Stage 8, option 1), in whole tickets.
  remaining: Math.floor(
    (row.quantity_total - row.quantity_issued - row.quantity_reserved) / row.group_size,
  ),
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

function mapDatabaseError(error) {
  if (error?.code === UNIQUE_VIOLATION && error.constraint === 'ticket_types_event_name_key') {
    return new HttpError(409, 'ticket_type_name_taken');
  }
  if (error?.code === CHECK_VIOLATION && /exceed the event capacity/.test(error.message ?? '')) {
    return new HttpError(409, 'exceeds_event_capacity');
  }
  if (error?.code === CHECK_VIOLATION && error.constraint === 'ticket_types_inventory') {
    return new HttpError(409, 'quantity_below_allocated');
  }
  if (error?.code === FOREIGN_KEY_VIOLATION) return new HttpError(409, 'ticket_type_in_use');
  if (error?.code === CHECK_VIOLATION && /group size cannot change/.test(error.message ?? '')) {
    return new HttpError(409, 'group_size_locked');
  }
  return error;
}

// `groupSize` is the size to apply (the new one, or the type's current one when unchanged).
const toColumns = (input, groupSize = input.groupSize ?? 1) => {
  const columns = {};
  if (input.groupSize !== undefined) columns.group_size = input.groupSize;
  if (input.gateSale !== undefined) columns.gate_sale = input.gateSale;
  if (input.groupSize !== undefined && input.quantityTotal === undefined) {
    throw new HttpError(400, 'validation_failed', {
      issues: [
        {
          path: 'quantityTotal',
          code: 'custom',
          message: 'is required when the group size changes',
        },
      ],
    });
  }
  if (input.name !== undefined) columns.name = input.name;
  if (input.description !== undefined) columns.description = input.description;
  if (input.priceKes !== undefined) columns.price_kes = input.priceKes;
  if (input.isPublic !== undefined) columns.is_public = input.isPublic;
  if (input.quantityTotal !== undefined) columns.quantity_total = input.quantityTotal * groupSize;
  return columns;
};

export function createTicketTypeService({ db }) {
  // Locks the event (the same lock the capacity trigger takes, in the same order) and
  // checks ticket types can still be changed.
  async function lockEditableEvent(trx, eventId) {
    const event = await trx('events').where({ id: eventId }).forUpdate().first('status');
    if (!TICKET_TYPE_EDITABLE_STATUSES.has(event.status)) {
      throw new HttpError(409, 'ticket_types_locked');
    }
  }

  async function run(eventId, work) {
    try {
      return await db().transaction(async (trx) => {
        await lockEditableEvent(trx, eventId);
        return work(trx);
      });
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  return Object.freeze({
    // `eventId` must already be authorised (requireEventOrganiser).
    async list(eventId) {
      const rows = await db()('ticket_types')
        .where({ event_id: eventId })
        .orderBy([
          { column: 'created_at', order: 'asc' },
          { column: 'name', order: 'asc' },
        ])
        .select(COLUMNS);
      return rows.map(toTicketTypeDto);
    },

    create(eventId, input) {
      return run(eventId, async (trx) => {
        const [row] = await trx('ticket_types')
          .insert({ event_id: eventId, description: null, ...toColumns(input) })
          .returning(COLUMNS);
        return toTicketTypeDto(row);
      });
    },

    // Prices are snapshotted on orders (DB-03), so a later price change never alters
    // existing orders.
    update(eventId, ticketTypeId, input) {
      return run(eventId, async (trx) => {
        const current = await trx('ticket_types')
          .where({ id: ticketTypeId, event_id: eventId })
          .forUpdate()
          .first('group_size');
        if (!current) throw new HttpError(404, 'not_found');
        const [row] = await trx('ticket_types')
          .where({ id: ticketTypeId, event_id: eventId })
          .update(toColumns(input, input.groupSize ?? current.group_size))
          .returning(COLUMNS);
        if (!row) throw new HttpError(404, 'not_found');
        return toTicketTypeDto(row);
      });
    },

    // Only while nothing has been issued or reserved; orders reference ticket types with
    // ON DELETE RESTRICT, so a type with any order can never be deleted.
    remove(eventId, ticketTypeId) {
      return run(eventId, async (trx) => {
        const row = await trx('ticket_types')
          .where({ id: ticketTypeId, event_id: eventId })
          .forUpdate()
          .first('quantity_issued', 'quantity_reserved');
        if (!row) throw new HttpError(404, 'not_found');
        if (row.quantity_issued + row.quantity_reserved > 0) {
          throw new HttpError(409, 'ticket_type_in_use');
        }
        await trx('ticket_types').where({ id: ticketTypeId, event_id: eventId }).del();
      });
    },
  });
}
