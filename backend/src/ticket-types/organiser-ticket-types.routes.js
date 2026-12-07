// /api/organiser/events/:eventId/ticket-types: an organiser manages their own event's
// ticket types (FR-05, SEC-05). Every route requires event ownership (404 otherwise), and
// ticket types are always looked up within req.event.id, never across events.
import express from 'express';
import {
  createTicketTypeSchema,
  ticketTypeIdSchema,
  updateTicketTypeSchema,
} from './ticket-types.schemas.js';
import { createTicketTypeService } from './ticket-types.service.js';
import { requireEventOrganiser } from '../authz/event-access.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

function ticketTypeIdFrom(req) {
  const parsed = ticketTypeIdSchema.safeParse(req.params.ticketTypeId);
  if (!parsed.success) throw new HttpError(404, 'not_found');
  return parsed.data;
}

export function createOrganiserTicketTypesRouter({ db }) {
  // mergeParams: the router is mounted under /organiser/events/:eventId/ticket-types.
  const router = express.Router({ mergeParams: true });
  const ticketTypes = createTicketTypeService({ db });

  router.use(...requireEventOrganiser(db, 'tickets.manage'));

  router.get('/', async (req, res) => {
    res.json({ ticketTypes: await ticketTypes.list(req.event.id) });
  });

  router.post('/', async (req, res) => {
    const input = parseBody(createTicketTypeSchema, req.body);
    res.status(201).json({ ticketType: await ticketTypes.create(req.event.id, input) });
  });

  router.patch('/:ticketTypeId', async (req, res) => {
    const id = ticketTypeIdFrom(req);
    const input = parseBody(updateTicketTypeSchema, req.body);
    res.json({ ticketType: await ticketTypes.update(req.event.id, id, input) });
  });

  router.delete('/:ticketTypeId', async (req, res) => {
    await ticketTypes.remove(req.event.id, ticketTypeIdFrom(req));
    res.status(204).end();
  });

  return router;
}
