// Query-string validation for the analytics routes (ST-04). Strict: unknown or repeated
// parameters are rejected rather than ignored.
import { z } from 'zod';
import { DEFAULT_INTERVAL_MINUTES, INTERVAL_MINUTES } from './analytics.metrics.js';

const INTERVAL_VALUES = INTERVAL_MINUTES.map(String);

// GET /api/organiser/events/:eventId/analytics?interval=15
export const eventAnalyticsQuerySchema = z
  .strictObject({
    interval: z
      .enum(INTERVAL_VALUES, { error: `must be one of ${INTERVAL_VALUES.join(', ')} minutes` })
      .optional(),
  })
  .transform(({ interval }) => ({
    intervalMinutes: interval ? Number(interval) : DEFAULT_INTERVAL_MINUTES,
  }));

// Calendar dates in Nairobi time (YYYY-MM-DD), both inclusive, matched against event start.
const nairobiDate = z.iso.date({ error: 'must be a date (YYYY-MM-DD)' });

// GET /api/organiser/analytics?from=2026-01-01&to=2026-12-31
export const overviewQuerySchema = z
  .strictObject({ from: nairobiDate.optional(), to: nairobiDate.optional() })
  .refine(({ from, to }) => !from || !to || from <= to, {
    error: 'must be on or after the start date',
    path: ['to'],
  });
