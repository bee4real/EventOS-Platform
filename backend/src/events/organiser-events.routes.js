// /api/organiser/events: an organiser's own events (FR-04, ACC-02, SEC-05, SEC-11).
// Every route is organiser-only; routes with :eventId also require ownership (404 otherwise).
import express from 'express';
import { createEventSchema, statusChangeSchema, updateEventSchema } from './events.schemas.js';
import { createCancellationService } from './cancellation.service.js';
import { createEventService } from './events.service.js';
import { requireEventOrganiser, requireOrganiserSide } from '../authz/event-access.js';
import { z } from 'zod';
import { logActivity, orgActor } from '../activity/activity.service.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

export function createOrganiserEventsRouter({ db, now, forecasts }) {
  const router = express.Router();
  const events = createEventService({ db, now, forecasts });
  const cancellation = createCancellationService({ db });
  // FB-14: sub-organisers see and manage existing events with the matching permission;
  // creating and cancelling events and the refund list stay owner-only.
  const viewEvent = requireEventOrganiser(db, null);
  const ownEvent = requireEventOrganiser(db, 'owner');

  router.get('/', ...requireOrganiserSide(db, null), async (req, res) => {
    res.json({ events: await events.list(req.org.organiserId) });
  });

  router.post('/', ...requireOrganiserSide(db, 'owner'), async (req, res) => {
    const input = parseBody(createEventSchema, req.body);
    res.status(201).json({ event: await events.create(req.org, input) });
  });

  router.get('/:eventId', ...viewEvent, async (req, res) => {
    res.json({ event: await events.get(req.event.id) });
  });

  router.patch('/:eventId', ...requireEventOrganiser(db, 'events.edit'), async (req, res) => {
    const input = parseBody(updateEventSchema, req.body);
    res.json({ event: await events.update(req.org, req.event.id, input) });
  });

  // Stage 14 phase 3 (read-only): what cancelling would affect, and — once cancelled — the
  // paid orders to refund manually through M-Pesa. No refund is ever made by EventOS.
  router.get('/:eventId/cancellation-summary', ...ownEvent, async (req, res) => {
    res.json({ summary: await cancellation.summary(req.event.id) });
  });

  router.get('/:eventId/manual-refunds', ...ownEvent, async (req, res) => {
    res.json(await cancellation.manualRefunds(req.event.id));
  });

  // Top Picks requests (round 3, 2026-11-17): the owner asks the administrators to feature a
  // Published or Ongoing event. One pending request per event; the latest decision is shown.
  router.get('/:eventId/top-pick-request', ...viewEvent, async (req, res) => {
    const knex = db();
    const latest = await knex('top_pick_requests')
      .where({ event_id: req.event.id })
      .orderBy('created_at', 'desc')
      .first('id', 'status', 'note', 'decision_note', 'created_at', 'reviewed_at');
    const featured = Boolean(await knex('top_picks').where({ event_id: req.event.id }).first());
    res.json({
      featured,
      request: latest
        ? {
            id: latest.id,
            status: latest.status,
            note: latest.note,
            decisionNote: latest.decision_note,
            createdAt: latest.created_at.toISOString(),
            reviewedAt: latest.reviewed_at ? latest.reviewed_at.toISOString() : null,
          }
        : null,
    });
  });

  router.post('/:eventId/top-pick-request', ...ownEvent, async (req, res) => {
    const { note } = parseBody(
      z.strictObject({ note: z.string().trim().min(1).max(1000).optional() }),
      req.body,
    );
    const request = await db().transaction(async (trx) => {
      const event = await trx('events').where({ id: req.event.id }).forUpdate().first('status');
      if (!['published', 'ongoing'].includes(event.status)) {
        throw new HttpError(409, 'top_pick_not_public');
      }
      if (await trx('top_picks').where({ event_id: req.event.id }).first()) {
        throw new HttpError(409, 'already_top_pick');
      }
      if (
        await trx('top_pick_requests').where({ event_id: req.event.id, status: 'pending' }).first()
      ) {
        throw new HttpError(409, 'request_pending');
      }
      const [row] = await trx('top_pick_requests')
        .insert({
          event_id: req.event.id,
          organiser_id: req.org.organiserId,
          requested_by: req.org.actorId,
          note: note ?? null,
        })
        .returning(['id', 'status', 'created_at']);
      await logActivity(trx, {
        ...orgActor(req.org),
        eventId: req.event.id,
        action: 'event.top_pick_requested',
      });
      return row;
    });
    res.status(201).json({
      request: {
        id: request.id,
        status: request.status,
        createdAt: request.created_at.toISOString(),
      },
    });
  });

  router.post(
    '/:eventId/status',
    ...requireEventOrganiser(db, 'events.status'),
    async (req, res) => {
      const { status } = parseBody(statusChangeSchema, req.body);
      if (status === 'cancelled' && !req.org.isOwner) throw new HttpError(403, 'owner_only');
      res.json({ event: await events.changeStatus(req.org, req.event.id, status) });
    },
  );

  return router;
}
