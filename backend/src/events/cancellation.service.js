// Cancelled events (Stage 14 phase 3; OPEN-10 decision 3). Read-only:
//   - summary(): what a cancellation affects — valid tickets by kind, paid orders and the
//     amount collected, and payments still in progress — shown before the organiser confirms;
//   - manualRefunds(): after cancellation, the confirmed paid orders the organiser may need to
//     refund THEMSELVES through M-Pesa. EventOS never refunds automatically and takes no action
//     with the payment provider; this is a list, nothing more.
// Lifecycle changes stay manual (EVT-01); the gate already refuses tickets for a cancelled
// event (check_ins trigger: Published or Ongoing events only). No personal data beyond what
// the existing refund list (PAY-15) shows: receipt, amount and a masked phone number.
import { maskPhone } from '../payments/phone.js';

const toInt = (value) => Number(value ?? 0);
const KIND = { purchase: 'paid', free_claim: 'free', complimentary: 'complimentary' };

export function createCancellationService({ db }) {
  return Object.freeze({
    // `eventId` comes from requireEventOrganiser.
    async summary(eventId) {
      const conn = db();
      const tickets = { paid: 0, free: 0, complimentary: 0, checkedIn: 0 };
      const rows = await conn('tickets as t')
        .join('orders as o', 'o.id', 't.order_id')
        .where('t.event_id', eventId)
        .whereNot('t.status', 'cancelled')
        .select('o.kind', 't.status')
        .count({ n: '*' })
        .groupBy('o.kind', 't.status');
      for (const row of rows) {
        tickets[KIND[row.kind]] += toInt(row.n);
        if (row.status === 'checked_in') tickets.checkedIn += toInt(row.n);
      }
      const [paid] = await conn('orders')
        .where({ event_id: eventId, kind: 'purchase', status: 'confirmed' })
        .count({ orders: '*' })
        .sum({ total: 'total_kes' });
      const [pending] = await conn('orders')
        .where({ event_id: eventId, kind: 'purchase', status: 'pending_payment' })
        .count({ n: '*' });
      return {
        tickets,
        paidOrders: toInt(paid.orders),
        paidTotalKes: toInt(paid.total),
        paymentsInProgress: toInt(pending.n),
      };
    },

    // Confirmed paid orders of a CANCELLED event (an empty list otherwise). Includes payments
    // confirmed after the cancellation. Duplicate charges and late payments without tickets
    // stay in the existing "Refunds due" list (PAY-15), so nothing is listed twice.
    async manualRefunds(eventId) {
      const conn = db();
      const event = await conn('events').where({ id: eventId }).first('status');
      if (event.status !== 'cancelled') return { applies: false, orders: [], totalKes: 0 };
      const rows = await conn('orders as o')
        .join('ticket_types as t', 't.id', 'o.ticket_type_id')
        .leftJoin('payment_attempts as a', 'a.id', 'o.settled_by_attempt_id')
        .where({ 'o.event_id': eventId, 'o.kind': 'purchase', 'o.status': 'confirmed' })
        .orderBy([
          { column: 'o.confirmed_at', order: 'asc' },
          { column: 'o.id', order: 'asc' },
        ])
        .select(
          'o.id',
          'o.account_reference',
          'o.quantity',
          'o.total_kes',
          'o.confirmed_at',
          't.name as ticket_type_name',
          'a.mpesa_receipt_number',
          'a.phone_number',
        );
      const orders = rows.map((r) => ({
        id: r.id,
        reference: r.account_reference,
        ticketTypeName: r.ticket_type_name,
        quantity: r.quantity,
        amountKes: r.total_kes,
        receipt: r.mpesa_receipt_number,
        phone: r.phone_number ? maskPhone(r.phone_number) : null,
        paidAt: new Date(r.confirmed_at).toISOString(),
      }));
      return {
        applies: true,
        orders,
        totalKes: orders.reduce((sum, o) => sum + o.amountKes, 0),
      };
    },
  });
}
