// Organiser event management (FR-04, EVT-01). The database also enforces the lifecycle
// (events_guard_update) and capacity rules; this layer checks first so callers get clear,
// stable error codes, and locks the event row so concurrent changes are serialised.
import { logActivity, orgActor } from '../activity/activity.service.js';
import { advanceLifecycleQuietly } from './lifecycle.js';
import { lockEventReports } from '../forecasts/forecasts.service.js';
import { HttpError } from '../http/errors.js';
import { mediaUrl } from '../media/media.service.js';
import { TICKET_TYPE_EDITABLE_STATUSES } from '../ticket-types/ticket-types.service.js';

// EVT-01: Draft -> Published -> Ongoing -> Completed; Cancelled is terminal.
// FB-06: Published -> Ongoing also happens automatically at the start time (lifecycle.js);
// Ongoing -> Completed is ALWAYS confirmed by an organiser-side account (completionDue flags
// it once the end time has passed). FB-08: confirming revokes the event's gate access.
export const NEXT_STATUSES = Object.freeze({
  draft: ['published', 'cancelled'],
  published: ['ongoing', 'cancelled'],
  ongoing: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
});

// Details can be edited until the event starts.
const EDITABLE_STATUSES = new Set(['draft', 'published']);
// Settings that may change while the event is Ongoing (FB-05, FB-16; FB-06 the end time).
const LIVE_SETTINGS = new Set([
  'showRemaining',
  'gateSalesEnabled',
  'endsAt',
  'alertWindowMinutes',
  'alertSharePct',
  'alertMinArrivals',
  'alertRatePerWindow',
]);
const ALERT_COLUMNS = {
  alertWindowMinutes: 'alert_window_minutes',
  alertSharePct: 'alert_share_pct',
  alertMinArrivals: 'alert_min_arrivals',
  alertRatePerWindow: 'alert_rate_per_window',
};

const CHECK_VIOLATION = '23514';

const toVenueDetails = (row) =>
  row.venue_address || row.venue_lat !== null
    ? {
        address: row.venue_address ?? null,
        lat: row.venue_lat === null ? null : Number(row.venue_lat),
        lon: row.venue_lon === null ? null : Number(row.venue_lon),
        osmRef: row.venue_osm_ref ?? null,
      }
    : null;

export const toEventDto = (row, extras = {}) => ({
  id: row.id,
  title: row.title,
  venue: row.venue,
  venueDetails: toVenueDetails(row),
  showRemaining: row.show_remaining,
  gateSalesEnabled: row.gate_sales_enabled,
  entranceAlerts: {
    windowMinutes: row.alert_window_minutes,
    sharePct: row.alert_share_pct,
    minArrivals: row.alert_min_arrivals,
    ratePerWindow: row.alert_rate_per_window,
  },
  categories: extras.categories ?? [],
  images: extras.images ?? [],
  startsAt: row.starts_at.toISOString(),
  endsAt: row.ends_at ? row.ends_at.toISOString() : null,
  capacity: row.capacity,
  status: row.status,
  editable: EDITABLE_STATUSES.has(row.status),
  ticketTypesEditable: TICKET_TYPE_EDITABLE_STATUSES.has(row.status),
  // FB-06: the end time has passed; the organiser should confirm completion.
  completionDue:
    row.status === 'ongoing' && row.ends_at !== null && row.ends_at.getTime() <= Date.now(),
  nextStatuses: NEXT_STATUSES[row.status],
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

export const COLUMNS = [
  'id',
  'title',
  'venue',
  'venue_address',
  'venue_lat',
  'venue_lon',
  'venue_osm_ref',
  'show_remaining',
  'gate_sales_enabled',
  'alert_window_minutes',
  'alert_share_pct',
  'alert_min_arrivals',
  'alert_rate_per_window',
  'starts_at',
  'ends_at',
  'capacity',
  'status',
  'created_at',
  'updated_at',
];

function assertStartsInFuture(startsAt, at) {
  if (startsAt.getTime() <= at.getTime()) throw new HttpError(409, 'event_start_in_past');
}

// The capacity trigger refuses a capacity below the event's ticket-type total.
function mapCapacityError(error) {
  if (error?.code === CHECK_VIOLATION && /cannot be lower than/.test(error.message ?? '')) {
    return new HttpError(409, 'capacity_below_ticket_types');
  }
  return error;
}

// Categories and images of the given events, keyed by event id.
export async function loadEventExtras(knex, eventIds) {
  const extras = new Map(eventIds.map((id) => [id, { categories: [], images: [] }]));
  if (eventIds.length === 0) return extras;
  const [categories, images] = await Promise.all([
    knex('event_categories').whereIn('event_id', eventIds).orderBy('category').select('*'),
    knex('event_images')
      .whereIn('event_id', eventIds)
      .orderBy([{ column: 'is_main', order: 'desc' }, { column: 'created_at' }])
      .select('id', 'event_id', 'media_id', 'is_main'),
  ]);
  for (const c of categories) extras.get(c.event_id).categories.push(c.category);
  for (const i of images) {
    extras.get(i.event_id).images.push({
      id: i.id,
      isMain: i.is_main,
      url: mediaUrl(i.media_id),
      thumbUrl: mediaUrl(i.media_id, 'thumb'),
    });
  }
  return extras;
}

const venueColumns = (details) =>
  details === undefined
    ? {}
    : {
        venue_address: details?.address ?? null,
        venue_lat: details?.lat ?? null,
        venue_lon: details?.lon ?? null,
        venue_osm_ref: details?.osmRef ?? null,
      };

async function replaceCategories(trx, eventId, categories) {
  if (categories === undefined) return;
  await trx('event_categories').where({ event_id: eventId }).del();
  if (categories.length > 0) {
    await trx('event_categories').insert(
      categories.map((category) => ({ event_id: eventId, category })),
    );
  }
}

// FB-08: once completion is confirmed, every active gate assignment for the event is revoked
// (by the owner, as ownership columns require; the acting account is logged). History —
// assignments, check-ins and rejected scans — is never deleted. A staff member's sessions
// end only if they have no other active assignment, so other events are not disrupted.
async function endGateAccess(trx, org, eventId) {
  const revoked = await trx('event_staff')
    .where({ event_id: eventId })
    .whereNull('revoked_at')
    .update({ revoked_by: org.organiserId })
    .returning('staff_user_id');
  for (const { staff_user_id: staffId } of revoked) {
    const elsewhere = await trx('event_staff')
      .where({ staff_user_id: staffId })
      .whereNull('revoked_at')
      .first('id');
    if (!elsewhere) await trx('sessions').where({ user_id: staffId }).del();
  }
  if (revoked.length > 0) {
    await logActivity(trx, {
      ...orgActor(org),
      eventId,
      action: 'staff.revoked_on_completion',
      details: { count: revoked.length },
    });
  }
}

// `forecasts` (optional): when an event is marked Completed, its forecast-vs-actual report is
// written in the same transaction (Stage 13, AN-04), if a frozen forecast exists.
// `org` arguments are req.org (event-access.js): the acting account is logged (FB-15).
export function createEventService({ db, now = () => new Date(), forecasts = null }) {
  const lockOwnEvent = async (trx, eventId) => {
    const row = await trx('events').where({ id: eventId }).forUpdate().first(COLUMNS);
    if (!row) throw new HttpError(404, 'not_found');
    return row;
  };

  const withExtras = async (knex, rows) => {
    const extras = await loadEventExtras(
      knex,
      rows.map((r) => r.id),
    );
    return rows.map((row) => toEventDto(row, extras.get(row.id)));
  };
  const one = async (knex, row) => (await withExtras(knex, [row]))[0];

  return Object.freeze({
    async list(organiserId) {
      await advanceLifecycleQuietly(db);
      const rows = await db()('events')
        .where({ organiser_id: organiserId })
        .orderBy([
          { column: 'starts_at', order: 'asc' },
          { column: 'created_at', order: 'asc' },
        ])
        .select(COLUMNS);
      return withExtras(db(), rows);
    },

    // `eventId` must already be authorised (requireEventOrganiser).
    async get(eventId) {
      await advanceLifecycleQuietly(db);
      return one(db(), await db()('events').where({ id: eventId }).first(COLUMNS));
    },

    // New events always start as drafts. Owner only (FB-14).
    async create(org, input) {
      assertStartsInFuture(input.startsAt, now());
      return db().transaction(async (trx) => {
        const [row] = await trx('events')
          .insert({
            organiser_id: org.organiserId,
            title: input.title,
            venue: input.venue,
            ...venueColumns(input.venueDetails ?? null),
            starts_at: input.startsAt,
            ends_at: input.endsAt ?? null,
            capacity: input.capacity,
            show_remaining: input.showRemaining ?? false,
            gate_sales_enabled: input.gateSalesEnabled ?? false,
          })
          .returning(COLUMNS);
        await replaceCategories(trx, row.id, input.categories ?? []);
        await logActivity(trx, {
          ...orgActor(org),
          eventId: row.id,
          action: 'event.created',
          details: { title: row.title },
        });
        return one(trx, row);
      });
    },

    async update(org, eventId, input) {
      return db().transaction(async (trx) => {
        const current = await lockOwnEvent(trx, eventId);
        // Live settings (FB-05 public remaining tickets, FB-16 gate sales) can change while the
        // event runs; everything else only until it starts.
        const liveOnly = Object.keys(input).every((k) => LIVE_SETTINGS.has(k));
        if (!EDITABLE_STATUSES.has(current.status) && !(liveOnly && current.status === 'ongoing')) {
          throw new HttpError(409, 'event_not_editable');
        }

        if (input.startsAt) assertStartsInFuture(input.startsAt, now());
        const startsAt = input.startsAt ?? current.starts_at;
        const endsAt = input.endsAt === undefined ? current.ends_at : input.endsAt;
        if (endsAt && endsAt <= startsAt) {
          throw new HttpError(400, 'validation_failed', {
            issues: [{ path: 'endsAt', code: 'custom', message: 'must be after the start time' }],
          });
        }

        const changes = { ...venueColumns(input.venueDetails) };
        if (input.title !== undefined) changes.title = input.title;
        if (input.venue !== undefined) changes.venue = input.venue;
        if (input.startsAt !== undefined) changes.starts_at = input.startsAt;
        if (input.endsAt !== undefined) changes.ends_at = input.endsAt;
        if (input.capacity !== undefined) changes.capacity = input.capacity;
        if (input.showRemaining !== undefined) changes.show_remaining = input.showRemaining;
        if (input.gateSalesEnabled !== undefined)
          changes.gate_sales_enabled = input.gateSalesEnabled;
        for (const [key, column] of Object.entries(ALERT_COLUMNS)) {
          if (input[key] !== undefined) changes[column] = input[key];
        }
        let row = current;
        try {
          if (Object.keys(changes).length > 0) {
            [row] = await trx('events').where({ id: eventId }).update(changes).returning(COLUMNS);
          }
        } catch (error) {
          throw mapCapacityError(error);
        }
        await replaceCategories(trx, eventId, input.categories);
        await logActivity(trx, {
          ...orgActor(org),
          eventId,
          action: 'event.updated',
          details: { fields: Object.keys(input) },
        });
        return one(trx, row);
      });
    },

    async changeStatus(org, eventId, status) {
      return db().transaction(async (trx) => {
        // Lock order (Stage 13): the per-event report lock before the event row lock.
        if (status === 'completed' && forecasts) await lockEventReports(trx, eventId);
        const current = await lockOwnEvent(trx, eventId);
        if (!NEXT_STATUSES[current.status].includes(status)) {
          throw new HttpError(409, 'invalid_status_transition');
        }
        if (status === 'published') assertStartsInFuture(current.starts_at, now());
        const [row] = await trx('events')
          .where({ id: eventId })
          .update({ status })
          .returning(COLUMNS);
        if (status === 'completed' && forecasts) await forecasts.recordPostEvent(trx, eventId);
        if (status === 'completed') await endGateAccess(trx, org, eventId);
        await logActivity(trx, {
          ...orgActor(org),
          eventId,
          action: 'event.status_changed',
          details: { from: current.status, to: status },
        });
        return one(trx, row);
      });
    },
  });
}
