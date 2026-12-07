// FB-13 / FB-17 conversation routes (polled by the screens every few seconds):
//   /api/events/:eventId/conversation                 attendee (ticket holder) ↔ organiser team
//   /api/gate/events/:eventId/conversation            gate staff ↔ organiser team
//   /api/me/conversations[/:id/messages]             every role's inbox, threads and sending
//                                                      (attendee, gate staff, organiser side, admin)
//   /api/organiser/events/:eventId/conversations[/:id/messages]   organiser side (messages.reply)
import express from 'express';
import { z } from 'zod';
import { createConversationsService, startConversationSchema } from './conversations.service.js';
import { createMessagesService, messageSchema } from './messages.service.js';
import { requireEventOrganiser } from '../authz/event-access.js';
import { requireAuth } from '../authz/require-auth.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

const uuid = z.uuid();
const afterSchema = z.strictObject({ after: z.coerce.number().int().positive().optional() });

function idParam(req, name) {
  const parsed = uuid.safeParse(req.params[name]);
  if (!parsed.success) throw new HttpError(404, 'not_found');
  return parsed.data;
}

// Mounted twice (/events and /gate/events): the participant's own thread for one event.
export function createParticipantConversationRouter({ db }) {
  const router = express.Router();
  const messages = createMessagesService({ db });
  router.get('/:eventId/conversation', requireAuth, async (req, res) => {
    const { after } = parseBody(afterSchema, req.query);
    res.json(await messages.participantThread(req.auth, idParam(req, 'eventId'), { after }));
  });
  router.post('/:eventId/conversation', requireAuth, async (req, res) => {
    const { body } = parseBody(messageSchema, req.body);
    res
      .status(201)
      .json({ message: await messages.participantSend(req.auth, idParam(req, 'eventId'), body) });
  });
  return router;
}

// The unified inbox (round 3): list, start, read and send, for every signed-in role.
export function createInboxRouter({ db }) {
  const router = express.Router();
  const conversations = createConversationsService({ db });
  router.use(requireAuth);
  router.get('/', async (req, res) => {
    res.json({ conversations: await conversations.inbox(req.auth) });
  });
  router.post('/', async (req, res) => {
    const input = parseBody(startConversationSchema, req.body);
    res.status(201).json({ conversation: await conversations.start(req.auth, input) });
  });
  router.get('/:conversationId/messages', async (req, res) => {
    const { after } = parseBody(afterSchema, req.query);
    res.json(await conversations.thread(req.auth, idParam(req, 'conversationId'), { after }));
  });
  router.post('/:conversationId/messages', async (req, res) => {
    const { body } = parseBody(messageSchema, req.body);
    res
      .status(201)
      .json({ message: await conversations.send(req.auth, idParam(req, 'conversationId'), body) });
  });
  return router;
}

export function createOrganiserConversationsRouter({ db }) {
  const router = express.Router({ mergeParams: true });
  const messages = createMessagesService({ db });
  router.use(...requireEventOrganiser(db, 'messages.reply'));
  router.get('/', async (req, res) => {
    res.json({ conversations: await messages.organiserList(req.org, req.event.id) });
  });
  router.get('/:conversationId/messages', async (req, res) => {
    const { after } = parseBody(afterSchema, req.query);
    res.json(
      await messages.organiserThread(req.org, req.event.id, idParam(req, 'conversationId'), {
        after,
      }),
    );
  });
  router.post('/:conversationId/messages', async (req, res) => {
    const { body } = parseBody(messageSchema, req.body);
    res.status(201).json({
      message: await messages.organiserSend(
        req.org,
        req.event.id,
        idParam(req, 'conversationId'),
        body,
      ),
    });
  });
  return router;
}
