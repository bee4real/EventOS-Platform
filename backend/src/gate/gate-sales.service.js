// FB-16 gate ticket sales and FB-18 gate staff performance.
//
// Gate stock is a private ticket type marked gate_sale; its quantity IS the gate allocation
// the organiser reserves. Only actively assigned staff can sell it, and only while the
// organiser has gate sales switched on (all enforced again by orders_before_insert).
// - M-Pesa: an STK prompt to the attendee's phone; tickets only after Safaricom confirms
//   (payments.createGateCheckout — the same trusted flow as online checkout).
// - Cash: recorded by the staff member and labelled as such. EventOS does not, and cannot,
//   verify cash; it never appears as confirmed electronic revenue.
// Statistics come only from database records (check-ins, orders), never browser counters.
import { insertSetupCode } from '../users/staff.service.js';
import { insertUser } from '../users/user-store.js';
import { newToken } from '../auth/tokens.js';
import { enqueue } from '../notifications/notifications.js';
import { HttpError } from '../http/errors.js';

const CHECK_VIOLATION = '23514';

const maskName = (fullName) => {
  const [first, ...rest] = fullName.trim().split(/\s+/);
  return rest.length ? `${first} ${rest.at(-1)[0]}.` : first;
};
const maskPhone = (phone) => (phone ? `•••• ${String(phone).replace(/\D/g, '').slice(-3)}` : null);

export function createGateSalesService({ db }) {
  async function gateStock(knex, eventId) {
    const rows = await knex('ticket_types')
      .where({ event_id: eventId, gate_sale: true })
      .orderBy('price_kes')
      .select(
        'id',
        'name',
        'price_kes',
        'group_size',
        'quantity_total',
        'quantity_issued',
        'quantity_reserved',
      );
    return rows.map((t) => ({
      id: t.id,
      name: t.name,
      priceKes: t.price_kes,
      groupSize: t.group_size,
      allocation: t.quantity_total / t.group_size,
      remaining: Math.floor(
        (t.quantity_total - t.quantity_issued - t.quantity_reserved) / t.group_size,
      ),
    }));
  }

  return Object.freeze({
    // What the staff member can sell, and their own record (FB-16, FB-18).
    async overview(eventId, staffId) {
      const knex = db();
      const event = await knex('events')
        .where({ id: eventId })
        .first('gate_sales_enabled', 'status');
      const [stats] = (
        await knex.raw(
          `WITH p AS (SELECT ?::uuid AS e, ?::uuid AS s)
           SELECT
             (SELECT count(*) FROM check_ins, p WHERE event_id = p.e)::int AS total_admitted,
             (SELECT count(*) FROM check_ins, p WHERE event_id = p.e AND gate_staff_id = p.s)::int AS my_admitted,
             (SELECT count(*) FROM check_ins, p WHERE event_id = p.e AND gate_staff_id = p.s
                AND method = 'lookup')::int AS my_lookup_admitted,
             (SELECT COALESCE(sum(seats), 0) FROM orders, p WHERE event_id = p.e AND acted_by = p.s
                AND kind = 'gate_cash')::int AS my_cash_tickets,
             (SELECT COALESCE(sum(total_kes), 0) FROM orders, p WHERE event_id = p.e AND acted_by = p.s
                AND kind = 'gate_cash')::int AS my_cash_kes,
             (SELECT COALESCE(sum(seats), 0) FROM orders, p WHERE event_id = p.e AND acted_by = p.s
                AND kind = 'purchase' AND status = 'confirmed')::int AS my_mpesa_tickets,
             (SELECT COALESCE(sum(total_kes), 0) FROM orders, p WHERE event_id = p.e AND acted_by = p.s
                AND kind = 'purchase' AND status = 'confirmed')::int AS my_mpesa_kes`,
          [eventId, staffId],
        )
      ).rows;
      return {
        gateSalesEnabled: event.gate_sales_enabled,
        stock: await gateStock(knex, eventId),
        me: {
          admitted: stats.my_admitted,
          admittedByLookup: stats.my_lookup_admitted,
          shareOfAdmissions: stats.total_admitted ? stats.my_admitted / stats.total_admitted : null,
          cash: { tickets: stats.my_cash_tickets, amountKes: stats.my_cash_kes },
          mpesa: { tickets: stats.my_mpesa_tickets, amountKes: stats.my_mpesa_kes },
        },
        totalAdmitted: stats.total_admitted,
      };
    },

    // Exact match only (an email, or a phone's last 9 digits), so staff can identify the
    // person in front of them but cannot browse accounts. Masked results.
    async findAttendee({ email, phone }) {
      const query = db()('users').where({ role: 'attendee', is_active: true }).limit(5);
      if (email) query.whereRaw('lower(email) = ?', [email]);
      else {
        const last9 = phone.replace(/\D/g, '').slice(-9);
        if (last9.length < 9) throw new HttpError(400, 'invalid_phone');
        query.whereRaw("right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 9) = ?", [
          last9,
        ]);
      }
      const rows = await query.select('id', 'full_name', 'phone');
      return rows.map((r) => ({
        id: r.id,
        name: maskName(r.full_name),
        phone: maskPhone(r.phone),
      }));
    },

    // A walk-in without an account: staff create an attendee account; the attendee sets
    // their own password later with the one-time setup code shown once to the staff member.
    async registerAttendee(staffId, { fullName, email, phone }, { passwordHash, codeHash, at }) {
      return db().transaction(async (trx) => {
        const user = await insertUser(trx, {
          role: 'attendee',
          email,
          fullName,
          phone,
          passwordHash,
        });
        const expiresAt = await insertSetupCode(trx, {
          staffId: user.id,
          organiserId: staffId,
          codeHash,
          at,
          userRole: 'attendee',
          creatorRole: 'gate_staff',
        });
        await enqueue(trx, user.id, 'account.created', {}, `account:${user.id}`);
        return { attendee: { id: user.id, name: maskName(fullName) }, expiresAt };
      });
    },

    // Cash recorded by the staff member (FB-16). Tickets are issued at once — the staff
    // member is responsible for having received the money; EventOS records who it was.
    async sellCash({ eventId, staffId, attendeeId, ticketTypeId, quantity }) {
      try {
        return await db().transaction(async (trx) => {
          const event = await trx('events')
            .where({ id: eventId })
            .forShare()
            .first('status', 'gate_sales_enabled');
          if (!['published', 'ongoing'].includes(event.status))
            throw new HttpError(409, 'event_not_open');
          if (!event.gate_sales_enabled) throw new HttpError(409, 'gate_sales_disabled');
          const type = await trx('ticket_types')
            .where({ id: ticketTypeId, event_id: eventId, gate_sale: true })
            .forUpdate()
            .first(
              'price_kes',
              'group_size',
              'quantity_total',
              'quantity_issued',
              'quantity_reserved',
            );
          if (!type) throw new HttpError(404, 'ticket_type_not_found');
          if (type.price_kes === 0) throw new HttpError(409, 'ticket_type_free');
          const seats = quantity * type.group_size;
          if (type.quantity_total - type.quantity_issued - type.quantity_reserved < seats) {
            throw new HttpError(409, 'not_enough_tickets');
          }
          const attendee = await trx('users')
            .where({ id: attendeeId, role: 'attendee', is_active: true })
            .first('id');
          if (!attendee) throw new HttpError(404, 'attendee_not_found');
          const [order] = await trx('orders')
            .insert({
              kind: 'gate_cash',
              buyer_id: attendeeId,
              event_id: eventId,
              ticket_type_id: ticketTypeId,
              quantity,
              list_price_kes: type.price_kes,
              unit_price_kes: type.price_kes,
              total_kes: type.price_kes * quantity,
              acted_by: staffId,
              status: 'confirmed', // set by the database trigger in any case
            })
            .returning(['id', 'total_kes', 'seats']);
          const tickets = await trx('tickets')
            .insert(
              Array.from({ length: order.seats }, () => ({
                order_id: order.id,
                event_id: eventId,
                ticket_type_id: ticketTypeId,
                attendee_id: attendeeId,
                qr_token: newToken(),
              })),
            )
            .returning('id');
          return {
            orderId: order.id,
            paymentMethod: 'cash',
            amountKes: order.total_kes,
            ticketIds: tickets.map((t) => t.id),
            note: 'Cash recorded by gate staff; not verified by EventOS.',
          };
        });
      } catch (error) {
        if (error?.code === CHECK_VIOLATION && error.constraint === 'ticket_types_inventory') {
          throw new HttpError(409, 'not_enough_tickets');
        }
        if (error?.code === CHECK_VIOLATION && /Cash sales|gate staff/.test(error.message ?? '')) {
          throw new HttpError(403, 'forbidden');
        }
        throw error;
      }
    },

    // A gate M-Pesa order started by this staff member (status polling at the gate).
    async ownGateOrder(eventId, staffId, orderId) {
      const row = await db()('orders')
        .where({ id: orderId, event_id: eventId, acted_by: staffId })
        .first('id', 'status', 'total_kes', 'seats', 'expires_at');
      if (!row) throw new HttpError(404, 'not_found');
      const tickets =
        row.status === 'confirmed'
          ? await db()('tickets').where({ order_id: orderId }).pluck('id')
          : [];
      return {
        id: row.id,
        status: row.status,
        amountKes: row.total_kes,
        seats: row.seats,
        expiresAt: row.expires_at?.toISOString() ?? null,
        ticketIds: tickets,
      };
    },
  });
}
