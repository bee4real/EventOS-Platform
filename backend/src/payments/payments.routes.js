// M-Pesa checkout routes (Stage 10):
//   POST /api/events/:eventId/ticket-types/:ticketTypeId/orders   attendee: start checkout
//   GET  /api/me/orders/pending                                     attendee: their unpaid order
//   GET  /api/me/orders/:orderId                                    attendee: order status
//   POST /api/me/orders/:orderId/payment-attempts                   attendee: retry payment
//   POST /api/payments/stk/callback/:token                          Safaricom (public)
//   GET  /api/organiser/events/:eventId/refunds                     organiser: refunds due
//   GET  /api/organiser/events/:eventId/payment-checks              organiser: payments to check
import express from 'express';
import { z } from 'zod';
import { MAX_TICKETS_PER_ORDER } from './payments.service.js';
import { requireEventOrganiser } from '../authz/event-access.js';
import { requireRole } from '../authz/require-auth.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

const uuid = z.uuid();
const phone = z.string().trim().min(1, { error: 'is required' }).max(20, { error: 'is too long' });

const checkoutSchema = z.strictObject({
  quantity: z
    .number({ error: 'must be a whole number' })
    .int({ error: 'must be a whole number' })
    .min(1, { error: 'must be at least 1' })
    .max(MAX_TICKETS_PER_ORDER, { error: `must be at most ${MAX_TICKETS_PER_ORDER}` }),
  phone,
});
const retrySchema = z.strictObject({ phone });

function idParam(req, name) {
  const parsed = uuid.safeParse(req.params[name]);
  if (!parsed.success) throw new HttpError(404, 'not_found');
  return parsed.data;
}

export function createCheckoutRouter({ payments }) {
  const router = express.Router();
  router.post(
    '/:eventId/ticket-types/:ticketTypeId/orders',
    requireRole('attendee'),
    async (req, res) => {
      const { quantity, phone: number } = parseBody(checkoutSchema, req.body);
      const order = await payments.createCheckout({
        attendeeId: req.auth.userId,
        eventId: idParam(req, 'eventId'),
        ticketTypeId: idParam(req, 'ticketTypeId'),
        quantity,
        phone: number,
      });
      res.status(201).json({ order });
    },
  );
  return router;
}

export function createMyOrdersRouter({ payments }) {
  const router = express.Router();
  router.use(requireRole('attendee'));

  router.get('/pending', async (req, res) => {
    res.json({ order: await payments.pendingOrder(req.auth.userId) });
  });

  router.get('/:orderId', async (req, res) => {
    res.json({ order: await payments.getOrder(req.auth.userId, idParam(req, 'orderId')) });
  });

  router.post('/:orderId/payment-attempts', async (req, res) => {
    const { phone: number } = parseBody(retrySchema, req.body);
    const order = await payments.retryPayment({
      attendeeId: req.auth.userId,
      orderId: idParam(req, 'orderId'),
      phone: number,
    });
    res.status(201).json({ order });
  });

  return router;
}

// Public endpoint for Safaricom. It is exempt from CSRF and Origin checks (SEC-03) and is
// protected instead by the secret URL token, exact request-id matching and STK Query
// verification (D1). The callback is stored durably before it is acknowledged. If it cannot
// be stored (database unavailable) the answer is 503: claiming success would discourage any
// resend, while the callback is also kept in memory and written as soon as possible. Every
// other case gets the same acknowledgement, revealing nothing about whether it matched.
export function createStkCallbackRouter({ payments }) {
  const router = express.Router();
  router.post('/callback/:token', async (req, res) => {
    const outcome = await payments
      .handleCallback(req.params.token, req.body)
      .catch(() => 'deferred');
    if (outcome === 'deferred') {
      res.status(503).json({ ResultCode: 1, ResultDesc: 'Temporarily unavailable' });
      return;
    }
    res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
  });
  return router;
}

export function createOrganiserRefundsRouter({ db, payments }) {
  const router = express.Router({ mergeParams: true });
  router.use(...requireEventOrganiser(db, 'owner'));
  router.get('/', async (req, res) => {
    res.json({ refunds: await payments.refundsForEvent(req.event.id) });
  });
  return router;
}

// Read-only manual reconciliation list for the event's organiser (Stage 10 reliability).
export function createOrganiserPaymentChecksRouter({ db, payments }) {
  const router = express.Router({ mergeParams: true });
  router.use(...requireEventOrganiser(db, 'tickets.manage'));
  router.get('/', async (req, res) => {
    res.json({ checks: await payments.paymentChecksForEvent(req.event.id) });
  });
  return router;
}
