// Strict request schemas for organiser event management (FR-04, ST-04). Times are ISO 8601
// with an explicit offset (the frontend sends Africa/Nairobi times as +03:00, DB-09).
import { z } from 'zod';
import { EVENT_CATEGORIES } from './categories.js';

export const EVENT_STATUSES = ['draft', 'published', 'ongoing', 'completed', 'cancelled'];

const title = z
  .string()
  .trim()
  .min(1, { error: 'is required' })
  .max(200, { error: 'must be at most 200 characters' });
const venue = z
  .string()
  .trim()
  .min(1, { error: 'is required' })
  .max(200, { error: 'must be at most 200 characters' });
const timestamp = z.iso
  .datetime({ offset: true, error: 'must be a date and time with a timezone offset' })
  .transform((value) => new Date(value));
const capacity = z
  .number({ error: 'must be a whole number' })
  .int({ error: 'must be a whole number' })
  .min(1, { error: 'must be at least 1' })
  .max(100_000, { error: 'must be at most 100,000' });

// FB-03: a venue chosen from OpenStreetMap search carries its address and coordinates; a
// manually typed venue has none (null).
const venueDetails = z
  .strictObject({
    address: z.string().trim().max(300).nullable(),
    lat: z.number().min(-90).max(90).nullable(),
    lon: z.number().min(-180).max(180).nullable(),
    osmRef: z
      .string()
      .regex(/^[NWR][0-9]{1,15}$/)
      .nullable(),
  })
  .refine((v) => (v.lat === null) === (v.lon === null), {
    error: 'needs both coordinates or neither',
  })
  .nullable();
const categories = z
  .array(z.enum(EVENT_CATEGORIES))
  .max(3, { error: 'choose at most 3 categories' })
  .refine((list) => new Set(list).size === list.length, { error: 'must not repeat a category' });
const showRemaining = z.boolean();
const gateSalesEnabled = z.boolean();
// FB-09: entrance-load warning rules (organiser-configurable, explainable).
const alerts = {
  alertWindowMinutes: z.number().int().min(5).max(60).optional(),
  alertSharePct: z.number().int().min(30).max(100).optional(),
  alertMinArrivals: z.number().int().min(1).max(10_000).optional(),
  alertRatePerWindow: z.number().int().min(1).max(100_000).nullable().optional(),
};

const endsAfterStart = (v) => !v.endsAt || !v.startsAt || v.endsAt > v.startsAt;

export const createEventSchema = z
  .strictObject({
    title,
    venue,
    startsAt: timestamp,
    endsAt: timestamp.nullable().optional(),
    capacity,
    venueDetails: venueDetails.optional(),
    categories: categories.optional(),
    showRemaining: showRemaining.optional(),
    gateSalesEnabled: gateSalesEnabled.optional(),
  })
  .refine(endsAfterStart, { error: 'must be after the start time', path: ['endsAt'] });

export const updateEventSchema = z
  .strictObject({
    title: title.optional(),
    venue: venue.optional(),
    startsAt: timestamp.optional(),
    endsAt: timestamp.nullable().optional(),
    capacity: capacity.optional(),
    venueDetails: venueDetails.optional(),
    categories: categories.optional(),
    showRemaining: showRemaining.optional(),
    gateSalesEnabled: gateSalesEnabled.optional(),
    ...alerts,
  })
  .refine((v) => Object.keys(v).length > 0, { error: 'must change at least one field' })
  .refine(endsAfterStart, { error: 'must be after the start time', path: ['endsAt'] });

// Draft is only ever the starting state, so it is not a target.
export const statusChangeSchema = z.strictObject({
  status: z.enum(['published', 'ongoing', 'completed', 'cancelled'], {
    error: 'must be published, ongoing, completed or cancelled',
  }),
});
