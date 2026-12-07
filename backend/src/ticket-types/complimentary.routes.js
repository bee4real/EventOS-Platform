// /api/organiser/events/:eventId/complimentary (TKT-02; Stage 14 phase 1). Owner only (404
// for anyone else's event); the event id comes from the URL after the ownership check, the
// issuer from the session, never from the request body.
//
//   GET  — complimentary tickets issued for the event (email entered, type, quantity, time)
//   POST — { ticketTypeId, email, quantity 1-5 }: issue them to a registered attendee
import express from 'express';
import { z } from 'zod';
import { createComplimentaryService } from './complimentary.service.js';
import { requireEventOrganiser } from '../authz/event-access.js';
import { parseBody } from '../http/validate.js';

export const issueComplimentarySchema = z.strictObject({
  ticketTypeId: z.uuid({ error: 'must be a ticket type' }),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ error: 'must be an email address' }).max(254)),
  quantity: z
    .number({ error: 'must be a number' })
    .int({ error: 'must be a whole number' })
    .min(1, { error: 'must be at least 1' })
    // FB-04: no longer 5; capacity is the real limit (1,000 per issue keeps one request bounded).
    .max(1000, { error: 'must be at most 1,000 per issue' }),
});

export function createComplimentaryRouter({ db }) {
  const router = express.Router({ mergeParams: true });
  const complimentary = createComplimentaryService({ db });
  router.use(...requireEventOrganiser(db, 'tickets.complimentary'));

  router.get('/', async (req, res) => {
    res.json({ issued: await complimentary.list(req.event.id) });
  });

  router.post('/', async (req, res) => {
    const input = parseBody(issueComplimentarySchema, req.body);
    const issued = await complimentary.issue({
      ...input,
      eventId: req.event.id,
      org: req.org,
    });
    res.status(201).json({ issued });
  });

  return router;
}
