// FB-12 ticket upgrades, organiser side (permission tickets.manage):
//   GET  /api/organiser/events/:eventId/tickets?email=   the attendee's tickets for this event,
//                                                         with the tiers each can be upgraded to
//   POST /api/organiser/events/:eventId/upgrades          { ticketId, targetTypeId, phone }
//   GET  /api/organiser/events/:eventId/upgrades/:orderId status of an upgrade payment
// The balance is charged through the existing M-Pesa flow; the upgraded ticket (and its new
// QR code) is issued, and the original retired, only when Safaricom confirms the payment.
import express from 'express';
import { z } from 'zod';
import { logActivity, orgActor } from '../activity/activity.service.js';
import { emailSchema } from '../auth/auth.schemas.js';
import { requireEventOrganiser } from '../authz/event-access.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

const startSchema = z.strictObject({
  ticketId: z.uuid(),
  targetTypeId: z.uuid(),
  phone: z.string().trim().min(9).max(20),
});
const uuid = z.uuid();

export function createUpgradesRouter({ db, payments }) {
  const router = express.Router({ mergeParams: true });
  // Mounted at /organiser/events/:eventId, so the guard is per route: a router-wide guard
  // would also run for every other event route.
  const guard = requireEventOrganiser(db, 'tickets.manage');

  router.get('/tickets', ...guard, async (req, res) => {
    const { email } = parseBody(z.strictObject({ email: emailSchema }), req.query);
    const knex = db();
    const holder = await knex('users')
      .whereRaw('lower(email) = ?', [email])
      .where({ role: 'attendee' })
      .first('id', 'full_name');
    if (!holder) return res.json({ holder: null, tickets: [] });
    const rows = await knex('tickets as t')
      .join('orders as o', 'o.id', 't.order_id')
      .join('ticket_types as tt', 'tt.id', 't.ticket_type_id')
      .where({ 't.event_id': req.event.id, 't.holder_id': holder.id })
      .orderBy('t.issued_at')
      .select(
        't.id',
        't.status',
        'tt.id as type_id',
        'tt.name as type_name',
        'tt.group_size',
        'o.kind',
        'o.unit_price_kes',
        'o.quantity',
        'o.seats',
      );
    const types = await knex('ticket_types')
      .where({ event_id: req.event.id, group_size: 1 })
      .select('id', 'name', 'price_kes', 'quantity_total', 'quantity_issued', 'quantity_reserved');
    res.json({
      holder: { id: holder.id, name: holder.full_name },
      tickets: rows.map((t) => {
        const paid = Math.floor((t.unit_price_kes * t.quantity) / t.seats);
        return {
          id: t.id,
          status: t.status,
          ticketType: { id: t.type_id, name: t.type_name },
          kind: t.kind,
          paidKes: paid,
          upgradeOptions:
            t.status === 'valid'
              ? types
                  .filter((x) => x.id !== t.type_id && x.price_kes > paid)
                  .map((x) => ({
                    id: x.id,
                    name: x.name,
                    priceKes: x.price_kes,
                    balanceKes: x.price_kes - paid,
                    available: x.quantity_total - x.quantity_issued - x.quantity_reserved > 0,
                  }))
              : [],
        };
      }),
    });
  });

  router.post('/upgrades', ...guard, async (req, res) => {
    const input = parseBody(startSchema, req.body);
    const order = await payments.createUpgrade({
      actorId: req.org.actorId,
      eventId: req.event.id,
      ticketId: input.ticketId,
      targetTypeId: input.targetTypeId,
      phone: input.phone,
    });
    await db().transaction((trx) =>
      logActivity(trx, {
        ...orgActor(req.org),
        eventId: req.event.id,
        action: 'ticket.upgrade_started',
        details: { ticketId: input.ticketId, orderId: order.id, balanceKes: order.totalKes },
      }),
    );
    res.status(201).json({ order });
  });

  router.get('/upgrades/:orderId', ...guard, async (req, res) => {
    const parsed = uuid.safeParse(req.params.orderId);
    if (!parsed.success) throw new HttpError(404, 'not_found');
    const row = await db()('orders')
      .where({ id: parsed.data, event_id: req.event.id, kind: 'upgrade' })
      .first('id', 'status', 'total_kes', 'expires_at', 'upgrade_from_ticket_id');
    if (!row) throw new HttpError(404, 'not_found');
    const replacement =
      row.status === 'confirmed'
        ? await db()('tickets').where({ order_id: row.id }).first('id')
        : null;
    res.json({
      order: {
        id: row.id,
        status: row.status,
        balanceKes: row.total_kes,
        expiresAt: row.expires_at.toISOString(),
        originalTicketId: row.upgrade_from_ticket_id,
        upgradedTicketId: replacement?.id ?? null,
      },
    });
  });

  return router;
}
