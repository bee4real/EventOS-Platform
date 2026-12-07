// Attendee-facing routes (FR-06, FR-08):
//   /api/events                       public: published events and their public ticket types
//   /api/events/:eventId/ticket-types/:ticketTypeId/claim   attendees: claim a free ticket
//   /api/me/tickets                   attendees: their own tickets (with QR tokens)
import express from 'express';
import { z } from 'zod';
import { createPublicEventsService, publicEventsQuerySchema } from './public-events.service.js';
import { createTicketsService } from './tickets.service.js';
import { emailSchema } from '../auth/auth.schemas.js';
import { requireRole } from '../authz/require-auth.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

const uuid = z.uuid();
const emptyBody = z.strictObject({});
const transferSchema = z.strictObject({ email: emailSchema });

// Malformed ids are treated exactly like unknown ones.
function idParam(req, name) {
  const parsed = uuid.safeParse(req.params[name]);
  if (!parsed.success) throw new HttpError(404, 'not_found');
  return parsed.data;
}

export function createPublicEventsRouter({ db }) {
  const router = express.Router();
  const events = createPublicEventsService({ db });
  const tickets = createTicketsService({ db });

  // FB-20: search, categories, upcoming/past and date window (calendar).
  router.get('/', async (req, res) => {
    const filters = publicEventsQuerySchema.safeParse(req.query);
    if (!filters.success) throw new HttpError(400, 'validation_failed');
    // D-05: { events, nextCursor }; pass nextCursor back as `after` for the next page.
    res.json(await events.page(filters.data));
  });

  router.get('/:eventId', async (req, res) => {
    // Personalised for a signed-in attendee (which free types they already hold).
    const attendeeId = req.auth?.role === 'attendee' ? req.auth.userId : undefined;
    res.json({ event: await events.get(idParam(req, 'eventId'), { attendeeId }) });
  });

  router.post(
    '/:eventId/ticket-types/:ticketTypeId/claim',
    requireRole('attendee'),
    async (req, res) => {
      parseBody(emptyBody, req.body);
      const ticket = await tickets.claimFree({
        attendeeId: req.auth.userId,
        eventId: idParam(req, 'eventId'),
        ticketTypeId: idParam(req, 'ticketTypeId'),
      });
      res.status(201).json({ ticket });
    },
  );

  return router;
}

export function createMyTicketsRouter({ db }) {
  const router = express.Router();
  const tickets = createTicketsService({ db });

  router.use(requireRole('attendee'));

  router.get('/', async (req, res) => {
    res.json({ tickets: await tickets.listOwn(req.auth.userId) });
  });

  router.get('/:ticketId', async (req, res) => {
    res.json({ ticket: await tickets.getOwn(req.auth.userId, idParam(req, 'ticketId')) });
  });

  // FB-21: transfer to another existing attendee account, identified by email.
  router.post('/:ticketId/transfer', async (req, res) => {
    const { email } = parseBody(transferSchema, req.body);
    res.json(await tickets.transfer(req.auth.userId, idParam(req, 'ticketId'), email));
  });

  return router;
}
