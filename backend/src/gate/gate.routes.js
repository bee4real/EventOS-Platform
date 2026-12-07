// Stage 11 routes:
//   /api/organiser/events/:eventId/staff                       organiser: list / assign
//   /api/organiser/events/:eventId/staff/:assignmentId/revoke  organiser: revoke (+ sessions)
//   /api/gate/events                                           gate staff: my active events
//   /api/gate/events/:eventId/scans                            gate staff: scan a ticket
import express from 'express';
import { z } from 'zod';
import { createCheckInService } from './check-in.service.js';
import { advanceLifecycleQuietly } from '../events/lifecycle.js';
import { createGateSalesService } from './gate-sales.service.js';
import { createEntranceLoadService } from '../analytics/entrance-load.service.js';
import { createStaffAssignmentsService } from './staff-assignments.service.js';
import { emailSchema, fullNameSchema, phoneSchema } from '../auth/auth.schemas.js';
import { createUnusablePasswordHash } from '../auth/password.js';
import { formatSetupCode, generateSetupCode } from '../auth/setup-codes.js';
import { createRecoveryService } from '../auth/recovery.service.js';
import { requireEventOrganiser, requireEventStaff } from '../authz/event-access.js';
import { requireRole } from '../authz/require-auth.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

const assignSchema = z.strictObject({ email: emailSchema });
const emptySchema = z.strictObject({});
// The token is checked against the ticket format by the service (a malformed value is an
// "invalid ticket" scan, not a request error); this only bounds its size.
export const scanSchema = z.strictObject({
  token: z.string().min(1, { error: 'is required' }).max(512, { error: 'is too long' }),
  entranceLabel: z
    .string()
    .trim()
    .min(1, { error: 'is required' })
    .max(60, { error: 'must be at most 60 characters' }),
});

const entranceLabel = scanSchema.shape.entranceLabel;
const lookupSchema = z.strictObject({ phone: z.string().trim().min(9).max(20) });
const admitSchema = z.strictObject({ entranceLabel });
const findAttendeeSchema = z.union([
  z.strictObject({ email: emailSchema }),
  z.strictObject({ phone: z.string().trim().min(9).max(20) }),
]);
const registerAttendeeSchema = z.strictObject({
  fullName: fullNameSchema,
  email: emailSchema,
  phone: phoneSchema,
});
const saleSchema = z.strictObject({
  attendeeId: z.uuid(),
  ticketTypeId: z.uuid(),
  quantity: z.number().int().min(1).max(20),
});
const mpesaSaleSchema = saleSchema.extend({
  quantity: z.number().int().min(1).max(5),
  phone: z.string().trim().min(9).max(20),
});

function uuidParam(req, name) {
  const parsed = z.uuid().safeParse(req.params[name]);
  if (!parsed.success) throw new HttpError(404, 'not_found');
  return parsed.data;
}

export function createOrganiserStaffRouter({ db, auth }) {
  const router = express.Router({ mergeParams: true });
  const assignments = createStaffAssignmentsService({ db, auth });
  const recovery = createRecoveryService({ db, hashCode: auth.hashRecoveryCode });
  router.use(...requireEventOrganiser(db, 'staff.manage'));

  router.get('/', async (req, res) => {
    res.json({ assignments: await assignments.list(req.event.id) });
  });

  router.post('/', async (req, res) => {
    const { email } = parseBody(assignSchema, req.body);
    res.status(201).json({ assignment: await assignments.assign(req.event.id, req.org, email) });
  });

  router.post('/:assignmentId/revoke', async (req, res) => {
    parseBody(emptySchema, req.body);
    const { assignment } = await assignments.revoke(
      req.event.id,
      req.org,
      uuidParam(req, 'assignmentId'),
    );
    res.json({ assignment });
  });

  // Stage 14 phase 2 (R1, R2): a one-time recovery code for a set-up gate-staff member this
  // organiser created and who works only on this organiser's events. Shown once (responses
  // are never cached); valid for 24 hours; only its HMAC is stored.
  router.post('/:assignmentId/recovery-code', async (req, res) => {
    parseBody(emptySchema, req.body);
    const issued = await recovery.issueForStaff({
      eventId: req.event.id,
      organiserId: req.org.organiserId,
      assignmentId: uuidParam(req, 'assignmentId'),
    });
    res.status(201).json(issued);
  });

  return router;
}

export function createGateRouter({ db, auth, payments, now = () => new Date() }) {
  const router = express.Router();
  const assignments = createStaffAssignmentsService({ db, auth });
  const checkIns = createCheckInService({ db });
  const sales = createGateSalesService({ db });
  const entranceLoad = createEntranceLoadService({ db });
  const staffOnEvent = requireEventStaff(db);

  router.get('/events', requireRole('gate_staff'), async (req, res) => {
    await advanceLifecycleQuietly(db); // FB-06: started events show as open at once
    res.json({ events: await assignments.eventsForStaff(req.auth.userId) });
  });

  router.post('/events/:eventId/scans', ...requireEventStaff(db), async (req, res) => {
    const { token, entranceLabel } = parseBody(scanSchema, req.body);
    const scan = await checkIns.scan({
      eventId: req.event.id,
      assignmentId: req.staffAssignmentId,
      staffId: req.auth.userId,
      entranceLabel,
      token,
    });
    res.json({ scan });
  });

  // FB-09: the gate team sees the same entrance load and warnings as the organiser.
  router.get('/events/:eventId/entrance-load', ...staffOnEvent, async (req, res) => {
    res.json({ load: await entranceLoad.current(req.event.id) });
  });

  // FB-16 / FB-18: what this staff member can sell, and their own verified record.
  router.get('/events/:eventId/overview', ...staffOnEvent, async (req, res) => {
    res.json(await sales.overview(req.event.id, req.auth.userId));
  });

  // FB-19: guest lookup by phone, and admission through it.
  router.get('/events/:eventId/lookup', ...staffOnEvent, async (req, res) => {
    const { phone } = parseBody(lookupSchema, req.query);
    res.json({
      results: await checkIns.lookup({ eventId: req.event.id, staffId: req.auth.userId, phone }),
    });
  });

  router.post('/events/:eventId/lookup/:ticketId/admit', ...staffOnEvent, async (req, res) => {
    const input = parseBody(admitSchema, req.body);
    res.json({
      scan: await checkIns.admitByLookup({
        eventId: req.event.id,
        assignmentId: req.staffAssignmentId,
        staffId: req.auth.userId,
        entranceLabel: input.entranceLabel,
        ticketId: uuidParam(req, 'ticketId'),
      }),
    });
  });

  // FB-16: identify (or register) the attendee a gate sale is for.
  router.get('/events/:eventId/attendees', ...staffOnEvent, async (req, res) => {
    const query = parseBody(findAttendeeSchema, req.query);
    res.json({ attendees: await sales.findAttendee(query) });
  });

  router.post('/events/:eventId/attendees', ...staffOnEvent, async (req, res) => {
    const input = parseBody(registerAttendeeSchema, req.body);
    const code = generateSetupCode();
    const { attendee, expiresAt } = await sales.registerAttendee(req.auth.userId, input, {
      passwordHash: await createUnusablePasswordHash(),
      codeHash: auth.hashSetupCode(code),
      at: now(),
    });
    res.status(201).json({
      attendee,
      setupCode: formatSetupCode(code),
      setupCodeExpiresAt: expiresAt.toISOString(),
    });
  });

  router.post('/events/:eventId/sales/cash', ...staffOnEvent, async (req, res) => {
    const input = parseBody(saleSchema, req.body);
    res.status(201).json({
      sale: await sales.sellCash({ ...input, eventId: req.event.id, staffId: req.auth.userId }),
    });
  });

  router.post('/events/:eventId/sales/mpesa', ...staffOnEvent, async (req, res) => {
    const input = parseBody(mpesaSaleSchema, req.body);
    const order = await payments.createGateCheckout({
      ...input,
      eventId: req.event.id,
      staffId: req.auth.userId,
    });
    res
      .status(201)
      .json({ order: await sales.ownGateOrder(req.event.id, req.auth.userId, order.id) });
  });

  router.get('/events/:eventId/sales/orders/:orderId', ...staffOnEvent, async (req, res) => {
    res.json({
      order: await sales.ownGateOrder(req.event.id, req.auth.userId, uuidParam(req, 'orderId')),
    });
  });

  return router;
}
