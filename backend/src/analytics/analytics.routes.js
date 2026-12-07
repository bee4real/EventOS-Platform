// Organiser analytics routes (Stage 12; FR-11 to FR-14, SEC-05, ST-02, ST-04).
//
//   GET /api/organiser/events/:eventId/analytics?interval=5|15|30|60   one event (owner only)
//   GET /api/organiser/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD           the organiser's events
//   GET /api/organiser/analytics/past-month                             dashboard: last 30 days
//
// Ownership is checked on the server before anything is read: the event route goes through
// requireEventOrganiser (404 for any event the organiser does not own), and the overview
// is built only from events owned by the session's organiser. Responses are aggregates only.
import express from 'express';
import { eventAnalyticsQuerySchema, overviewQuerySchema } from './analytics.schemas.js';
import { createAnalyticsService } from './analytics.service.js';
import { createEntranceLoadService } from './entrance-load.service.js';
import { createReportService } from './report.service.js';
import { requireEventOrganiser, requireOrganiserSide } from '../authz/event-access.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

export function createEventAnalyticsRouter({ db }) {
  // mergeParams: mounted under /organiser/events/:eventId/analytics.
  const router = express.Router({ mergeParams: true });
  const analytics = createAnalyticsService({ db });
  const entranceLoad = createEntranceLoadService({ db });
  const reports = createReportService({ db });
  router.use(...requireEventOrganiser(db, 'analytics.view'));

  // FB-10: printable report header, file name and financial reconciliation.
  router.get('/report', async (req, res) => {
    res.json({ report: await reports.report(req.event.id) });
  });

  // FB-09: live entrance load and warnings (polled by the dashboard).
  router.get('/entrance-load', async (req, res) => {
    res.json({ load: await entranceLoad.current(req.event.id) });
  });

  router.get('/', async (req, res) => {
    const query = parseBody(eventAnalyticsQuerySchema, req.query);
    const report = await analytics.eventReport(req.event.id, query);
    if (!report) throw new HttpError(404, 'not_found');
    res.json({ report, generatedAt: new Date().toISOString() });
  });

  return router;
}

export function createAnalyticsOverviewRouter({ db, forecasts }) {
  const router = express.Router();
  const analytics = createAnalyticsService({ db });
  router.use(...requireOrganiserSide(db, 'analytics.view'));

  // The organiser dashboard's last-30-days summary.
  router.get('/past-month', async (req, res) => {
    res.json({ summary: await analytics.pastMonth(req.org.organiserId) });
  });

  router.get('/', async (req, res) => {
    const range = parseBody(overviewQuerySchema, req.query);
    const overview = await analytics.overview(req.org.organiserId, range);
    // Stage 13: forecast accuracy over the same server-chosen (owned) events.
    const forecastAccuracy = await forecasts.accuracy(overview.events.map((e) => e.id));
    res.json({
      overview: { ...overview, forecastAccuracy },
      range: { from: range.from ?? null, to: range.to ?? null },
    });
  });

  return router;
}
