// Public event discovery (FR-06, EVT-01, TKT-03, FB-20). Only public statuses are visible,
// and only their public ticket types. Availability is a label, never a sales count: exact
// numbers appear only when 10 or fewer remain ("Only n left").
import { z } from 'zod';
import { EVENT_CATEGORIES } from '../events/categories.js';
import { loadEventExtras } from '../events/events.service.js';
import { listSessions } from '../events/sessions.routes.js';
import { HttpError } from '../http/errors.js';
import { mediaUrl } from '../media/media.service.js';

export const LOW_AVAILABILITY_THRESHOLD = 10;

export function availabilityOf(remaining) {
  if (remaining <= 0) return { availability: 'sold_out' };
  if (remaining <= LOW_AVAILABILITY_THRESHOLD) return { availability: 'low', remaining };
  return { availability: 'available' };
}

// Events the public can see: Published and Ongoing (tickets may be on sale), and Completed
// (past events on organiser profiles and the calendar, FB-01, FB-20). Drafts and cancelled
// events are never public.
export const PUBLIC_STATUSES = ['published', 'ongoing', 'completed'];
const ON_SALE_STATUSES = ['published', 'ongoing'];

const remainingOf = (t) => t.quantity_total - t.quantity_issued - t.quantity_reserved;

const organiserOf = (row) => ({
  id: row.organiser_id,
  name: row.organiser_display_name ?? row.organiser_name,
  avatarUrl: mediaUrl(row.organiser_avatar_id, 'thumb'),
});

const publicEvent = (row, extras) => {
  const main = extras?.images.find((i) => i.isMain) ?? extras?.images[0] ?? null;
  return {
    id: row.id,
    title: row.title,
    venue: row.venue,
    venueAddress: row.venue_address ?? null,
    venueLocation:
      row.venue_lat === null || row.venue_lat === undefined
        ? null
        : { lat: Number(row.venue_lat), lon: Number(row.venue_lon) },
    startsAt: row.starts_at.toISOString(),
    endsAt: row.ends_at ? row.ends_at.toISOString() : null,
    status: row.status,
    onSale: ON_SALE_STATUSES.includes(row.status),
    categories: extras?.categories ?? [],
    mainImage: main ? { url: main.url, thumbUrl: main.thumbUrl } : null,
    organiser: organiserOf(row),
  };
};

// FB-05: remaining tickets across the event's PUBLIC ticket types, from the live inventory
// counters - only when the organiser has switched the public display on.
const REMAINING_SQL = `(SELECT COALESCE(sum(t.quantity_total - t.quantity_issued - t.quantity_reserved), 0)
    FROM ticket_types t WHERE t.event_id = events.id AND t.is_public)::int`;

const remainingFor = (row) =>
  row.show_remaining && row.status !== 'completed' ? Math.max(row.remaining, 0) : null;

export const publicEventsQuerySchema = z.strictObject({
  q: z.string().trim().max(100).optional(),
  categories: z
    .union([z.enum(EVENT_CATEGORIES), z.array(z.enum(EVENT_CATEGORIES)).max(10)])
    .transform((v) => (Array.isArray(v) ? v : [v]))
    .optional(),
  scope: z.enum(['upcoming', 'past', 'all']).default('upcoming'),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  organiserId: z.uuid().optional(),
  ids: z.array(z.uuid()).max(50).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  // D-05: keyset pagination. An opaque cursor from the previous page's `nextCursor`.
  after: z
    .string()
    .max(200)
    .transform((value, ctx) => {
      const cursor = decodeCursor(value);
      if (!cursor) ctx.addIssue({ code: 'custom', message: 'is not a valid page cursor' });
      return cursor ?? z.NEVER;
    })
    .optional(),
});

// D-05: a page cursor is the last event's exact start time (microseconds, from PostgreSQL)
// and id, the same pair the list is ordered by, so pages never skip or repeat an event even
// while new events are published. Encoded as base64url JSON; anything else is rejected.
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const encodeCursor = (row) =>
  Buffer.from(JSON.stringify({ s: row.cursor_starts_at, i: row.id })).toString('base64url');
function decodeCursor(value) {
  try {
    const { s, i } = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (typeof s !== 'string' || !CURSOR_TIME.test(s) || !z.uuid().safeParse(i).success) {
      return null;
    }
    return { startsAt: s, id: i };
  } catch {
    return null;
  }
}

export function createPublicEventsService({ db }) {
  const baseQuery = (knex) =>
    knex('events')
      .join('users as o', 'o.id', 'events.organiser_id')
      .leftJoin('organiser_profiles as p', 'p.organiser_id', 'events.organiser_id')
      .whereIn('events.status', PUBLIC_STATUSES)
      .select(
        'events.id',
        'events.title',
        'events.venue',
        'events.venue_address',
        'events.venue_lat',
        'events.venue_lon',
        'events.starts_at',
        'events.ends_at',
        'events.status',
        'events.show_remaining',
        'events.organiser_id',
        'o.full_name as organiser_name',
        'p.display_name as organiser_display_name',
        'p.avatar_media_id as organiser_avatar_id',
      );

  return Object.freeze({
    // FB-20 discovery: search (title, venue, organiser), categories (events matching ANY
    // selected category), upcoming or past, an optional date window (calendar), organiser.
    async list(filters = publicEventsQuerySchema.parse({}), { withCursor = false } = {}) {
      const knex = db();
      const query = baseQuery(knex)
        .select(
          knex.raw(
            `(SELECT min(price_kes) FROM ticket_types t
               WHERE t.event_id = events.id AND t.is_public) AS price_from`,
          ),
          knex.raw(
            `(SELECT count(*) FROM ticket_types t WHERE t.event_id = events.id AND t.is_public)::int
               AS ticket_type_count`,
          ),
          knex.raw(
            `(SELECT count(*) FROM ticket_types t WHERE t.event_id = events.id AND t.is_public
                AND t.quantity_total - t.quantity_issued - t.quantity_reserved >= t.group_size)::int
               AS available_type_count`,
          ),
          knex.raw(`${REMAINING_SQL} AS remaining`),
          knex.raw(
            `to_char(events.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
               AS cursor_starts_at`,
          ),
        )
        .limit(filters.limit);
      if (filters.scope === 'upcoming') query.whereIn('events.status', ON_SALE_STATUSES);
      if (filters.scope === 'past') query.where('events.status', 'completed');
      if (filters.organiserId) query.where('events.organiser_id', filters.organiserId);
      if (filters.ids) query.whereIn('events.id', filters.ids);
      if (filters.from) query.where('events.starts_at', '>=', new Date(filters.from));
      if (filters.to) query.where('events.starts_at', '<', new Date(filters.to));
      if (filters.q) {
        const like = `%${filters.q.replace(/[%_\\]/g, '\\$&').toLowerCase()}%`;
        query.where((q) =>
          q
            .whereRaw('lower(events.title) LIKE ?', [like])
            .orWhereRaw('lower(events.venue) LIKE ?', [like])
            .orWhereRaw('lower(COALESCE(p.display_name, o.full_name)) LIKE ?', [like]),
        );
      }
      if (filters.categories?.length) {
        query.whereExists(
          knex('event_categories as c')
            .select(knex.raw('1'))
            .whereRaw('c.event_id = events.id')
            .whereIn('c.category', filters.categories),
        );
      }
      const descending = filters.scope === 'past';
      if (filters.after) {
        const { startsAt, id } = filters.after;
        query.where((q) =>
          q
            .where('events.starts_at', descending ? '<' : '>', startsAt)
            .orWhere((same) =>
              same.where('events.starts_at', '=', startsAt).andWhere('events.id', '>', id),
            ),
        );
      }
      query.orderBy([
        { column: 'events.starts_at', order: descending ? 'desc' : 'asc' },
        { column: 'events.id', order: 'asc' },
      ]);
      const rows = await query;
      const extras = await loadEventExtras(
        knex,
        rows.map((r) => r.id),
      );
      return rows.map((row) => ({
        ...publicEvent(row, extras.get(row.id)),
        priceFrom: row.price_from,
        hasTickets: row.ticket_type_count > 0,
        soldOut: row.ticket_type_count > 0 && row.available_type_count === 0,
        remainingTickets: remainingFor(row),
        ...(withCursor ? { cursor: encodeCursor(row) } : {}),
      }));
    },

    // D-05: one page of the public list, plus the cursor for the next page (null when this
    // is the last page). One extra row is read to know whether another page exists.
    async page(filters = publicEventsQuerySchema.parse({})) {
      const rows = await this.list({ ...filters, limit: filters.limit + 1 }, { withCursor: true });
      const events = rows.slice(0, filters.limit);
      return {
        events: events.map(({ cursor: _cursor, ...event }) => event),
        nextCursor: rows.length > filters.limit ? events.at(-1).cursor : null,
      };
    },

    // One published event with its public ticket types. `attendeeId` (optional) marks the
    // free types this attendee has already claimed. Anything not published is 404.
    async get(eventId, { attendeeId } = {}) {
      const knex = db();
      const event = await baseQuery(knex)
        .where('events.id', eventId)
        .first(knex.raw(`${REMAINING_SQL} AS remaining`));
      if (!event) throw new HttpError(404, 'not_found');
      const extras = (await loadEventExtras(knex, [eventId])).get(eventId);

      const types = await db()('ticket_types')
        .where({ event_id: eventId, is_public: true })
        .orderBy([
          { column: 'price_kes', order: 'asc' },
          { column: 'name', order: 'asc' },
        ])
        .select(
          'id',
          'name',
          'description',
          'price_kes',
          'quantity_total',
          'quantity_issued',
          'quantity_reserved',
          'group_size',
        );

      const claimed = new Map();
      if (attendeeId) {
        const rows = await db()('tickets')
          .join('orders', 'orders.id', 'tickets.order_id')
          .where({
            'orders.kind': 'free_claim',
            'orders.buyer_id': attendeeId,
            'orders.event_id': eventId,
            'tickets.holder_id': attendeeId, // not one they have since transferred away
          })
          .select('orders.ticket_type_id', 'tickets.id as ticket_id');
        for (const row of rows) claimed.set(row.ticket_type_id, row.ticket_id);
      }

      // FB-24: the public schedule (no staff names).
      const sessions = (await listSessions(knex, eventId)).map(
        ({ staff: _staff, ...rest }) => rest,
      );
      return {
        ...publicEvent(event, extras),
        images: extras.images,
        sessions,
        remainingTickets: remainingFor(event),
        ticketTypes: types.map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          priceKes: t.price_kes,
          isFree: t.price_kes === 0,
          // FB-03: a group ticket admits groupSize people; availability counts whole tickets.
          groupSize: t.group_size,
          ...availabilityOf(Math.floor(remainingOf(t) / t.group_size)),
          claimedTicketId: claimed.get(t.id) ?? null,
        })),
      };
    },
  });
}
