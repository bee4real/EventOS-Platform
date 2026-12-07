// The server-side activity log (FB-15, FB-18, FB-25). Rows are written only here and by
// database triggers (admissions, rejected scans, payment outcomes, free claims: migration
// 013), always inside the transaction of the change they describe, so an entry exists if and
// only if the change committed. Clients can never write an entry.
import { z } from 'zod';

// Groups for the live-activity filter. Each maps to action prefixes.
export const ACTIVITY_GROUPS = Object.freeze({
  access: ['account.', 'team.'],
  events: ['event.'],
  tickets: ['ticket.', 'tickets.', 'order.'],
  payments: ['payment.'],
  staff: ['staff.'],
  gate: ['ticket.admitted', 'scan.'],
});

export const activityQuerySchema = z.strictObject({
  eventId: z.uuid().optional(),
  group: z.enum(Object.keys(ACTIVITY_GROUPS)).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export async function logActivity(
  trx,
  { organiserId = null, eventId = null, actorId = null, actorRole = null, action, details = {} },
) {
  await trx('activity_log').insert({
    organiser_id: organiserId,
    event_id: eventId,
    actor_id: actorId,
    actor_role: actorRole,
    action,
    details,
  });
}

// Shorthand for an organiser-side actor (req.org from event-access.js).
export const orgActor = (org) => ({
  organiserId: org.organiserId,
  actorId: org.actorId,
  actorRole: org.actorRole,
});

const toEntry = (row) => ({
  id: Number(row.id),
  occurredAt: row.occurred_at.toISOString(),
  action: row.action,
  actor: row.actor_id
    ? { id: row.actor_id, name: row.actor_name, role: row.actor_role }
    : { id: null, name: null, role: row.actor_role ?? 'system' },
  event: row.event_id ? { id: row.event_id, title: row.event_title } : null,
  details: row.details,
});

export function createActivityService({ db }) {
  return Object.freeze({
    // Newest first, `before` an entry id for incremental loading.
    async feed(organiserId, { eventId, group, before, limit }) {
      const query = db()('activity_log as a')
        .leftJoin('users as u', 'u.id', 'a.actor_id')
        .leftJoin('events as e', 'e.id', 'a.event_id')
        .where('a.organiser_id', organiserId)
        .orderBy('a.id', 'desc')
        .limit(limit + 1)
        .select(
          'a.id',
          'a.occurred_at',
          'a.action',
          'a.actor_id',
          'a.actor_role',
          'a.event_id',
          'a.details',
          'u.full_name as actor_name',
          'e.title as event_title',
        );
      if (eventId) query.where('a.event_id', eventId);
      if (before) query.where('a.id', '<', before);
      if (group) {
        query.where((q) => {
          for (const prefix of ACTIVITY_GROUPS[group]) {
            q.orWhere('a.action', 'like', `${prefix.replace(/[%_\\]/g, '\\$&')}%`);
          }
        });
      }
      const rows = await query;
      const entries = rows.slice(0, limit).map(toEntry);
      return { entries, nextBefore: rows.length > limit ? entries.at(-1).id : null };
    },
  });
}
