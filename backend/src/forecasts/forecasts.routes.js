// /api/organiser/events/:eventId/forecast (Stage 13; AN-01, AN-04, U4). Owner only.
//
//   GET  — the stored forecast (or the frozen one) and any forecast-vs-actual comparison.
//   POST — called once when the organiser opens a Published event's analytics page:
//          generates a forecast only if the inputs changed (max once per 60 s per event).
//
// Both answer with aggregates only. Ownership is checked before anything is read.
import express from 'express';
import { z } from 'zod';
import { requireEventOrganiser } from '../authz/event-access.js';
import { parseBody } from '../http/validate.js';

const emptyBody = z.strictObject({});
const emptyQuery = z.strictObject({});

export function createEventForecastRouter({ db, forecasts }) {
  // mergeParams: mounted under /organiser/events/:eventId/forecast.
  const router = express.Router({ mergeParams: true });
  router.use(...requireEventOrganiser(db, 'analytics.view'));

  router.get('/', async (req, res) => {
    parseBody(emptyQuery, req.query);
    res.json(await forecasts.view(req.event.id));
  });

  router.post('/', async (req, res) => {
    parseBody(emptyBody, req.body);
    const outcome = await forecasts.generate(req.event.id);
    res.json({ ...(await forecasts.view(req.event.id)), ...outcome });
  });

  return router;
}
