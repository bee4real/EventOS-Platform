// FB-25 Administrator role (an intentional addition to the Chapter 4 role model).
//
//   POST /api/organiser-applications          public: apply for an organiser account
//   GET  /api/top-picks                        public: the administrator's featured events
//   /api/admin/*                               administrators only (role checked per request):
//     GET  overview                            platform counts and the recent audit trail
//     GET  applications?status=                review queue
//     POST applications/:id/approve            create the organiser account (setup code once)
//     POST applications/:id/reject             { note }
//     GET/PUT top-picks                        { eventIds } in order (published/ongoing only)
//     POST organisers/:id/deactivate|reactivate  resolve account problems (sessions end)
//     GET/POST admins                          list administrators; invite one (setup code once)
//     POST admins/:id/deactivate|reactivate    never yourself, never the last active admin
//     GET  top-pick-requests?status=           organisers' requests to be featured
//     POST top-pick-requests/:id/accept|decline  accept adds the event to Top Picks
//
// The first administrator is created with the server-side CLI (scripts/create-admin.js);
// since 2026-11-17 administrators can also invite administrators (FB-25 revised). There is
// still no public administrator registration and no built-in password. Every administrator
// action is written to the activity log (organiser_id = the affected organiser, else NULL).
import express from 'express';
import { z } from 'zod';
import { logActivity } from '../activity/activity.service.js';
import {
  createPublicEventsService,
  publicEventsQuerySchema,
} from '../attendee/public-events.service.js';
import { emailSchema, fullNameSchema } from '../auth/auth.schemas.js';
import { createUnusablePasswordHash } from '../auth/password.js';
import { formatSetupCode, generateSetupCode } from '../auth/setup-codes.js';
import { requireRole } from '../authz/require-auth.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';
import { enqueue } from '../notifications/notifications.js';
import { insertSetupCode } from '../users/staff.service.js';
import { insertUser } from '../users/user-store.js';

const UNIQUE_VIOLATION = '23505';
const uuid = z.uuid();
const idOf = (req, name) => {
  const parsed = uuid.safeParse(req.params[name]);
  if (!parsed.success) throw new HttpError(404, 'not_found');
  return parsed.data;
};

const applicationSchema = z.strictObject({
  fullName: fullNameSchema,
  email: emailSchema,
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{9,15}$/)
    .optional(),
  organisationName: z.string().trim().min(1).max(120),
  about: z
    .string()
    .trim()
    .min(10, { error: 'tell us a little more (at least 10 characters)' })
    .max(2000),
  websiteUrl: z
    .string()
    .trim()
    .max(300)
    .regex(/^https:\/\/\S+$/, { error: 'must be a full https:// link' })
    .optional(),
  // Honeypot: real people leave it empty (bots fill every field).
  company: z.string().max(0).optional(),
});

const toApplication = (r) => ({
  id: r.id,
  fullName: r.full_name,
  email: r.email,
  phone: r.phone,
  organisationName: r.organisation_name,
  about: r.about,
  websiteUrl: r.website_url,
  status: r.status,
  reviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null,
  decisionNote: r.decision_note,
  createdAt: r.created_at.toISOString(),
});

export function createPublicPlatformRouter({ db }) {
  const router = express.Router();
  const events = createPublicEventsService({ db });

  router.post('/organiser-applications', async (req, res) => {
    const input = parseBody(applicationSchema, req.body);
    if (input.company) throw new HttpError(400, 'validation_failed');
    try {
      await db()('organiser_applications').insert({
        full_name: input.fullName,
        email: input.email,
        phone: input.phone ?? null,
        organisation_name: input.organisationName,
        about: input.about,
        website_url: input.websiteUrl ?? null,
      });
    } catch (error) {
      if (error?.code === UNIQUE_VIOLATION) throw new HttpError(409, 'application_pending');
      throw error;
    }
    res.status(201).json({ received: true });
  });

  router.get('/top-picks', async (_req, res) => {
    const ids = await db()('top_picks').orderBy('position').pluck('event_id');
    if (ids.length === 0) return res.json({ events: [] });
    const cards = await events.list(publicEventsQuerySchema.parse({ scope: 'upcoming', ids }));
    const order = new Map(ids.map((id, i) => [id, i]));
    res.json({ events: cards.sort((a, b) => order.get(a.id) - order.get(b.id)) });
  });

  return router;
}

export function createAdminRouter({ db, auth, now = () => new Date() }) {
  const router = express.Router();
  router.use(requireRole('admin'));
  const actor = (req, organiserId = null) => ({
    organiserId,
    actorId: req.auth.userId,
    actorRole: 'admin',
  });

  router.get('/overview', async (_req, res) => {
    const knex = db();
    const [counts] = (
      await knex.raw(`SELECT
        (SELECT count(*) FROM users WHERE role = 'organiser' AND is_active)::int AS organisers,
        (SELECT count(*) FROM users WHERE role = 'attendee')::int AS attendees,
        (SELECT count(*) FROM events WHERE status IN ('published', 'ongoing'))::int AS live_events,
        (SELECT count(*) FROM organiser_applications WHERE status = 'pending')::int AS pending_applications,
        (SELECT count(*) FROM payment_attempts WHERE refund_due)::int AS refund_obligations,
        (SELECT count(*) FROM orders WHERE status = 'pending_payment' AND expires_at < now())::int AS stale_payments,
        (SELECT count(*) FROM notification_outbox WHERE status = 'failed')::int AS failed_notifications`)
    ).rows;
    const recent = await knex('activity_log as a')
      .leftJoin('users as u', 'u.id', 'a.actor_id')
      .leftJoin('events as e', 'e.id', 'a.event_id')
      .orderBy('a.id', 'desc')
      .limit(50)
      .select('a.id', 'a.occurred_at', 'a.action', 'a.actor_role', 'u.full_name', 'e.title');
    res.json({
      counts,
      recent: recent.map((r) => ({
        id: Number(r.id),
        occurredAt: r.occurred_at.toISOString(),
        action: r.action,
        actor: { name: r.full_name, role: r.actor_role ?? 'system' },
        eventTitle: r.title,
      })),
    });
  });

  router.get('/applications', async (req, res) => {
    const { status } = parseBody(
      z.strictObject({ status: z.enum(['pending', 'approved', 'rejected']).default('pending') }),
      req.query,
    );
    const rows = await db()('organiser_applications')
      .where({ status })
      .orderBy('created_at', 'asc')
      .limit(200);
    res.json({ applications: rows.map(toApplication) });
  });

  router.post('/applications/:id/approve', async (req, res) => {
    parseBody(z.strictObject({ note: z.string().trim().max(1000).optional() }), req.body);
    const code = generateSetupCode();
    const passwordHash = await createUnusablePasswordHash();
    const result = await db().transaction(async (trx) => {
      const app = await trx('organiser_applications')
        .where({ id: idOf(req, 'id') })
        .forUpdate()
        .first();
      if (!app) throw new HttpError(404, 'not_found');
      if (app.status !== 'pending') throw new HttpError(409, 'application_reviewed');
      const organiser = await insertUser(trx, {
        role: 'organiser',
        email: app.email.trim().toLowerCase(),
        fullName: app.full_name,
        phone: app.phone,
        passwordHash,
      });
      const expiresAt = await insertSetupCode(trx, {
        staffId: organiser.id,
        organiserId: req.auth.userId,
        codeHash: auth.hashSetupCode(code),
        at: now(),
        userRole: 'organiser',
        creatorRole: 'admin',
      });
      await trx('organiser_profiles').insert({
        organiser_id: organiser.id,
        display_name: app.organisation_name,
        website_url: app.website_url,
      });
      await trx('organiser_applications')
        .where({ id: app.id })
        .update({
          status: 'approved',
          reviewed_by: req.auth.userId,
          reviewer_role: 'admin',
          organiser_id: organiser.id,
          decision_note: req.body?.note ?? null,
        });
      await enqueue(trx, organiser.id, 'account.created', {}, `account:${organiser.id}`);
      await logActivity(trx, {
        ...actor(req, organiser.id),
        action: 'admin.application_approved',
        details: { applicationId: app.id },
      });
      return { organiser, expiresAt };
    });
    res.json({
      organiser: result.organiser,
      setupCode: formatSetupCode(code),
      setupCodeExpiresAt: result.expiresAt.toISOString(),
    });
  });

  router.post('/applications/:id/reject', async (req, res) => {
    const { note } = parseBody(
      z.strictObject({ note: z.string().trim().max(1000).optional() }),
      req.body,
    );
    await db().transaction(async (trx) => {
      const app = await trx('organiser_applications')
        .where({ id: idOf(req, 'id') })
        .forUpdate()
        .first('id', 'status');
      if (!app) throw new HttpError(404, 'not_found');
      if (app.status !== 'pending') throw new HttpError(409, 'application_reviewed');
      await trx('organiser_applications')
        .where({ id: app.id })
        .update({
          status: 'rejected',
          reviewed_by: req.auth.userId,
          reviewer_role: 'admin',
          decision_note: note ?? null,
        });
      await logActivity(trx, {
        ...actor(req),
        action: 'admin.application_rejected',
        details: { applicationId: app.id },
      });
    });
    res.json({ rejected: true });
  });

  router.get('/top-picks', async (_req, res) => {
    const rows = await db()('top_picks as t')
      .join('events as e', 'e.id', 't.event_id')
      .orderBy('t.position')
      .select('e.id', 'e.title', 'e.status', 'e.starts_at');
    const candidates = await db()('events')
      .whereIn('status', ['published', 'ongoing'])
      .orderBy('starts_at')
      .limit(200)
      .select('id', 'title', 'status', 'starts_at');
    const dto = (r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      startsAt: r.starts_at.toISOString(),
    });
    res.json({ picks: rows.map(dto), candidates: candidates.map(dto) });
  });

  router.put('/top-picks', async (req, res) => {
    const { eventIds } = parseBody(
      z.strictObject({ eventIds: z.array(z.uuid()).max(12) }),
      req.body,
    );
    const unique = [...new Set(eventIds)];
    await db().transaction(async (trx) => {
      const live = await trx('events')
        .whereIn('id', unique)
        .whereIn('status', ['published', 'ongoing'])
        .pluck('id');
      if (live.length !== unique.length) throw new HttpError(409, 'top_pick_not_public');
      await trx('top_picks').del();
      if (unique.length) {
        await trx('top_picks').insert(
          unique.map((id, i) => ({ event_id: id, position: i + 1, added_by: req.auth.userId })),
        );
      }
      await logActivity(trx, {
        ...actor(req),
        action: 'admin.top_picks_changed',
        details: { count: unique.length },
      });
    });
    res.json({ updated: true });
  });

  for (const [path, active] of [
    ['deactivate', false],
    ['reactivate', true],
  ]) {
    router.post(`/organisers/:id/${path}`, async (req, res) => {
      const { reason } = parseBody(
        z.strictObject({ reason: z.string().trim().min(3).max(500) }),
        req.body,
      );
      const id = idOf(req, 'id');
      await db().transaction(async (trx) => {
        const updated = await trx('users')
          .where({ id, role: 'organiser' })
          .update({ is_active: active });
        if (!updated) throw new HttpError(404, 'not_found');
        if (!active) await auth.revokeAllSessions(id, { trx });
        await logActivity(trx, {
          ...actor(req, id),
          action: `admin.organiser_${path}d`,
          details: { reason },
        });
      });
      res.json({ active });
    });
  }

  // ---- administrators (FB-25 revised 2026-11-17) -----------------------------------------
  router.get('/admins', async (req, res) => {
    const rows = await db()('users')
      .where({ role: 'admin' })
      .orderBy('created_at')
      .select('id', 'email', 'full_name', 'is_active', 'created_at');
    res.json({
      admins: rows.map((r) => ({
        id: r.id,
        email: r.email,
        fullName: r.full_name,
        active: r.is_active,
        isYou: r.id === req.auth.userId,
        createdAt: r.created_at.toISOString(),
      })),
    });
  });

  router.post('/admins', async (req, res) => {
    const input = parseBody(
      z.strictObject({ fullName: fullNameSchema, email: emailSchema }),
      req.body,
    );
    const code = generateSetupCode();
    const passwordHash = await createUnusablePasswordHash();
    const result = await db().transaction(async (trx) => {
      let admin;
      try {
        admin = await insertUser(trx, {
          role: 'admin',
          email: input.email,
          fullName: input.fullName,
          phone: null,
          passwordHash,
        });
      } catch (error) {
        if (error?.code === UNIQUE_VIOLATION) throw new HttpError(409, 'email_taken');
        throw error;
      }
      const expiresAt = await insertSetupCode(trx, {
        staffId: admin.id,
        organiserId: req.auth.userId,
        codeHash: auth.hashSetupCode(code),
        at: now(),
        userRole: 'admin',
        creatorRole: 'admin',
      });
      await logActivity(trx, {
        ...actor(req),
        action: 'admin.admin_invited',
        details: { adminId: admin.id },
      });
      return { admin, expiresAt };
    });
    res.status(201).json({
      admin: { id: result.admin.id, email: input.email, fullName: input.fullName },
      setupCode: formatSetupCode(code),
      setupCodeExpiresAt: result.expiresAt.toISOString(),
    });
  });

  for (const [path, active] of [
    ['deactivate', false],
    ['reactivate', true],
  ]) {
    router.post(`/admins/:id/${path}`, async (req, res) => {
      parseBody(z.strictObject({}), req.body);
      const id = idOf(req, 'id');
      if (!active && id === req.auth.userId) throw new HttpError(409, 'cannot_deactivate_self');
      await db().transaction(async (trx) => {
        // Serialise admin changes so two admins cannot deactivate each other at once.
        await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', ['eventos.admin_accounts']);
        const target = await trx('users').where({ id, role: 'admin' }).first('id', 'is_active');
        if (!target) throw new HttpError(404, 'not_found');
        if (!active) {
          const [{ n }] = await trx('users')
            .where({ role: 'admin', is_active: true })
            .count({ n: '*' });
          if (target.is_active && Number(n) <= 1) throw new HttpError(409, 'last_admin');
        }
        await trx('users').where({ id }).update({ is_active: active });
        if (!active) await auth.revokeAllSessions(id, { trx });
        await logActivity(trx, {
          ...actor(req),
          action: `admin.admin_${path}d`,
          details: { adminId: id },
        });
      });
      res.json({ active });
    });
  }

  // ---- Top Picks requests ------------------------------------------------------------------
  router.get('/top-pick-requests', async (req, res) => {
    const { status } = parseBody(
      z.strictObject({
        status: z.enum(['pending', 'accepted', 'declined']).default('pending'),
      }),
      req.query,
    );
    const rows = await db()('top_pick_requests as r')
      .join('events as e', 'e.id', 'r.event_id')
      .join('users as u', 'u.id', 'r.organiser_id')
      .leftJoin('organiser_profiles as p', 'p.organiser_id', 'r.organiser_id')
      .where('r.status', status)
      .orderBy('r.created_at', status === 'pending' ? 'asc' : 'desc')
      .limit(200)
      .select(
        'r.id',
        'r.note',
        'r.status',
        'r.decision_note',
        'r.created_at',
        'e.id as event_id',
        'e.title',
        'e.status as event_status',
        'e.starts_at',
        db().raw('COALESCE(p.display_name, u.full_name) AS organiser_name'),
      );
    res.json({
      requests: rows.map((r) => ({
        id: r.id,
        note: r.note,
        status: r.status,
        decisionNote: r.decision_note,
        createdAt: r.created_at.toISOString(),
        organiserName: r.organiser_name,
        event: {
          id: r.event_id,
          title: r.title,
          status: r.event_status,
          startsAt: r.starts_at.toISOString(),
        },
      })),
    });
  });

  router.post('/top-pick-requests/:id/:decision', async (req, res) => {
    const decision = { accept: 'accepted', decline: 'declined' }[req.params.decision];
    if (!decision) throw new HttpError(404, 'not_found');
    const { note } = parseBody(
      z.strictObject({ note: z.string().trim().min(1).max(1000).optional() }),
      req.body,
    );
    await db().transaction(async (trx) => {
      const request = await trx('top_pick_requests')
        .where({ id: idOf(req, 'id') })
        .forUpdate()
        .first();
      if (!request) throw new HttpError(404, 'not_found');
      if (request.status !== 'pending') throw new HttpError(409, 'request_reviewed');
      if (decision === 'accepted') {
        const event = await trx('events').where({ id: request.event_id }).first('status');
        if (!['published', 'ongoing'].includes(event.status)) {
          throw new HttpError(409, 'top_pick_not_public');
        }
        await trx.raw('LOCK TABLE top_picks IN SHARE ROW EXCLUSIVE MODE');
        const already = await trx('top_picks').where({ event_id: request.event_id }).first();
        if (!already) {
          const [{ n }] = await trx('top_picks').count({ n: '*' });
          if (Number(n) >= 12) throw new HttpError(409, 'top_picks_full');
          await trx('top_picks').insert({
            event_id: request.event_id,
            position: Number(n) + 1,
            added_by: req.auth.userId,
          });
        }
      }
      await trx('top_pick_requests')
        .where({ id: request.id })
        .update({
          status: decision,
          reviewed_by: req.auth.userId,
          reviewer_role: 'admin',
          decision_note: note ?? null,
        });
      await enqueue(
        trx,
        request.organiser_id,
        'organiser.top_pick_decided',
        { eventId: request.event_id, accepted: decision === 'accepted', note: note ?? null },
        `top-pick:${request.id}`,
      );
      await logActivity(trx, {
        ...actor(req, request.organiser_id),
        eventId: request.event_id,
        action: `admin.top_pick_request_${decision}`,
        details: { requestId: request.id },
      });
    });
    res.json({ status: decision });
  });

  router.get('/organisers', async (_req, res) => {
    const rows = await db()('users as u')
      .leftJoin('organiser_profiles as p', 'p.organiser_id', 'u.id')
      .where('u.role', 'organiser')
      .orderBy('u.created_at', 'desc')
      .limit(200)
      .select('u.id', 'u.email', 'u.full_name', 'u.is_active', 'p.display_name');
    res.json({
      organisers: rows.map((r) => ({
        id: r.id,
        email: r.email,
        name: r.display_name ?? r.full_name,
        active: r.is_active,
      })),
    });
  });

  return router;
}
