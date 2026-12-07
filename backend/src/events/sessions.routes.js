// FB-24 multi-session and multi-day events. /api/organiser/events/:eventId/sessions
//   GET                list the schedule with allocated gate staff
//   POST / PATCH /:id  create or change a session (events.edit)
//   DELETE /:id        remove a session (events.edit)
//   PUT /:id/staff     allocate assigned gate staff ({ staffIds }) (staff.manage)
// The database rejects sessions outside the event, room double-bookings and staff allocated to
// two overlapping sessions; those refusals become 409 with a clear code.
import express from 'express';
import { z } from 'zod';
import { logActivity, orgActor } from '../activity/activity.service.js';
import { requireEventOrganiser } from '../authz/event-access.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

const CHECK_VIOLATION = '23514';
const timestamp = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const base = {
  title: z.string().trim().min(1).max(120),
  room: z
    .string()
    .trim()
    .max(80)
    .transform((v) => v || null)
    .nullable(),
  startsAt: timestamp,
  endsAt: timestamp,
  resources: z.array(z.string().trim().min(1).max(60)).max(10),
};
const createSchema = z
  .strictObject({ ...base, room: base.room.optional(), resources: base.resources.default([]) })
  .refine((v) => v.endsAt > v.startsAt, { error: 'must be after the start', path: ['endsAt'] });
const updateSchema = z
  .strictObject(Object.fromEntries(Object.entries(base).map(([k, v]) => [k, v.optional()])))
  .refine((v) => Object.keys(v).length > 0, { error: 'must change at least one field' });
const staffSchema = z.strictObject({ staffIds: z.array(z.uuid()).max(50) });
const uuid = z.uuid();

const toSession = (row, staff = []) => ({
  id: row.id,
  title: row.title,
  room: row.room,
  startsAt: row.starts_at.toISOString(),
  endsAt: row.ends_at.toISOString(),
  resources: row.resources,
  staff,
});

function mapConflict(error) {
  if (error?.code !== CHECK_VIOLATION) return error;
  const message = error.message ?? '';
  if (/within the event/.test(message)) return new HttpError(409, 'session_outside_event');
  if (/already in use/.test(message)) return new HttpError(409, 'room_double_booked');
  if (/two sessions at once/.test(message)) return new HttpError(409, 'staff_double_booked');
  if (/Only gate staff assigned/.test(message)) return new HttpError(409, 'staff_not_assigned');
  if (error.constraint === 'event_sessions_order') return new HttpError(400, 'validation_failed');
  return error;
}

export async function listSessions(knex, eventId) {
  const rows = await knex('event_sessions')
    .where({ event_id: eventId })
    .orderBy(['starts_at', 'title'])
    .select('*');
  const staff = await knex('session_staff as ss')
    .join('users as u', 'u.id', 'ss.staff_user_id')
    .whereIn(
      'ss.session_id',
      rows.map((r) => r.id),
    )
    .select('ss.session_id', 'u.id', 'u.full_name');
  const bySession = new Map();
  for (const s of staff) {
    if (!bySession.has(s.session_id)) bySession.set(s.session_id, []);
    bySession.get(s.session_id).push({ id: s.id, name: s.full_name });
  }
  return rows.map((r) => toSession(r, bySession.get(r.id) ?? []));
}

export function createSessionsRouter({ db }) {
  const router = express.Router({ mergeParams: true });
  const view = requireEventOrganiser(db, null);
  const edit = requireEventOrganiser(db, 'events.edit');
  const staffGuard = requireEventOrganiser(db, 'staff.manage');
  const sessionId = (req) => {
    const parsed = uuid.safeParse(req.params.sessionId);
    if (!parsed.success) throw new HttpError(404, 'not_found');
    return parsed.data;
  };
  const run = async (work) => {
    try {
      return await db().transaction(work);
    } catch (error) {
      throw mapConflict(error);
    }
  };

  router.get('/', ...view, async (req, res) => {
    res.json({ sessions: await listSessions(db(), req.event.id) });
  });

  router.post('/', ...edit, async (req, res) => {
    const input = parseBody(createSchema, req.body);
    await run(async (trx) => {
      await trx('event_sessions').insert({
        event_id: req.event.id,
        title: input.title,
        room: input.room ?? null,
        starts_at: input.startsAt,
        ends_at: input.endsAt,
        resources: input.resources,
      });
      await logActivity(trx, {
        ...orgActor(req.org),
        eventId: req.event.id,
        action: 'event.session_added',
        details: { title: input.title },
      });
    });
    res.status(201).json({ sessions: await listSessions(db(), req.event.id) });
  });

  router.patch('/:sessionId', ...edit, async (req, res) => {
    const input = parseBody(updateSchema, req.body);
    const changes = {};
    if (input.title !== undefined) changes.title = input.title;
    if (input.room !== undefined) changes.room = input.room;
    if (input.startsAt !== undefined) changes.starts_at = input.startsAt;
    if (input.endsAt !== undefined) changes.ends_at = input.endsAt;
    if (input.resources !== undefined) changes.resources = input.resources;
    await run(async (trx) => {
      const updated = await trx('event_sessions')
        .where({ id: sessionId(req), event_id: req.event.id })
        .update(changes);
      if (!updated) throw new HttpError(404, 'not_found');
      await logActivity(trx, {
        ...orgActor(req.org),
        eventId: req.event.id,
        action: 'event.session_changed',
        details: { fields: Object.keys(input) },
      });
    });
    res.json({ sessions: await listSessions(db(), req.event.id) });
  });

  router.delete('/:sessionId', ...edit, async (req, res) => {
    await run(async (trx) => {
      const deleted = await trx('event_sessions')
        .where({ id: sessionId(req), event_id: req.event.id })
        .del();
      if (!deleted) throw new HttpError(404, 'not_found');
      await logActivity(trx, {
        ...orgActor(req.org),
        eventId: req.event.id,
        action: 'event.session_removed',
      });
    });
    res.json({ sessions: await listSessions(db(), req.event.id) });
  });

  router.put('/:sessionId/staff', ...staffGuard, async (req, res) => {
    const { staffIds } = parseBody(staffSchema, req.body);
    await run(async (trx) => {
      const session = await trx('event_sessions')
        .where({ id: sessionId(req), event_id: req.event.id })
        .first('id');
      if (!session) throw new HttpError(404, 'not_found');
      await trx('session_staff').where({ session_id: session.id }).del();
      for (const staffId of [...new Set(staffIds)]) {
        await trx('session_staff').insert({ session_id: session.id, staff_user_id: staffId });
      }
      await logActivity(trx, {
        ...orgActor(req.org),
        eventId: req.event.id,
        action: 'staff.sessions_allocated',
        details: { count: staffIds.length },
      });
    });
    res.json({ sessions: await listSessions(db(), req.event.id) });
  });

  return router;
}
