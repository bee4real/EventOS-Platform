// Demo-feedback phase 6 against the TEST database (synthetic data): FB-24 sessions and
// resource conflicts, FB-25 administrator, organiser applications and Top Picks.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { createUserWithPassword, markAccountSetUp } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
const HOUR = 60 * 60 * 1000;
let db;
let app;

beforeAll(() => {
  db = createTestDb();
  const auth = createAuth({ db: () => db, config: testAuthConfig() });
  app = createApp({
    auth,
    routers: createApiRouters({
      auth,
      db: () => db,
      loginLimiter: createLoginRateLimiter(),
      venueSearch: { search: vi.fn() },
    }),
    checkDatabase: vi.fn(),
  });
});
afterAll(() => db.destroy());

async function send(user, method, path, body) {
  let req = request(app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (user.jar.header()) req = req.set('Cookie', user.jar.header());
  if (user.csrf) req = req.set('X-CSRF-Token', user.csrf);
  return user.jar.store(await (body === undefined ? req : req.send(body)));
}
async function browser() {
  const user = { jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  return user;
}
async function signIn(role) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  if (role === 'gate_staff') await markAccountSetUp(db, account.id);
  const user = { id: account.id, email: account.email, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email: account.email, password: PASSWORD });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

const at = (hours) => new Date(Date.now() + hours * HOUR).toISOString();

describe('multi-session events (FB-24)', () => {
  it('schedules sessions and refuses room, staff and time conflicts', async () => {
    const owner = await signIn('organiser');
    const event = (
      await send(owner, 'post', '/organiser/events', {
        title: 'Synthetic Festival',
        venue: 'Test Grounds',
        startsAt: at(48),
        endsAt: at(96),
        capacity: 500,
      })
    ).body.event;
    const path = `/organiser/events/${event.id}/sessions`;
    const one = await send(owner, 'post', path, {
      title: 'Opening',
      room: 'Main stage',
      startsAt: at(49),
      endsAt: at(51),
      resources: ['PA system'],
    });
    expect(one.status).toBe(201);
    const clash = await send(owner, 'post', path, {
      title: 'Clash',
      room: ' main STAGE ',
      startsAt: at(50),
      endsAt: at(52),
    });
    expect(clash.body.error).toBe('room_double_booked');
    expect(
      (
        await send(owner, 'post', path, {
          title: 'Elsewhere',
          room: 'Tent B',
          startsAt: at(50),
          endsAt: at(52),
        })
      ).status,
    ).toBe(201);
    expect(
      (await send(owner, 'post', path, { title: 'Too late', startsAt: at(95), endsAt: at(100) }))
        .body.error,
    ).toBe('session_outside_event');

    const staff = await signIn('gate_staff');
    const unassigned = await signIn('gate_staff');
    await send(owner, 'post', `/organiser/events/${event.id}/staff`, { email: staff.email });
    const sessions = (await send(owner, 'get', path)).body.sessions;
    const [opening, tent] = sessions;
    expect(
      (await send(owner, 'put', `${path}/${opening.id}/staff`, { staffIds: [staff.id] })).status,
    ).toBe(200);
    expect(
      (await send(owner, 'put', `${path}/${tent.id}/staff`, { staffIds: [staff.id] })).body.error,
    ).toBe('staff_double_booked');
    expect(
      (await send(owner, 'put', `${path}/${tent.id}/staff`, { staffIds: [unassigned.id] })).body
        .error,
    ).toBe('staff_not_assigned');
    const listed = (await send(owner, 'get', path)).body.sessions;
    expect(listed[0]).toMatchObject({
      title: 'Opening',
      resources: ['PA system'],
      staff: [{ id: staff.id }],
    });

    await send(owner, 'post', `/organiser/events/${event.id}/status`, { status: 'published' });
    const publicEvent = (await request(app).get(`/api/events/${event.id}`)).body.event;
    expect(publicEvent.sessions.map((s) => s.title)).toEqual(['Opening', 'Elsewhere']);
    expect(JSON.stringify(publicEvent.sessions)).not.toContain(staff.id);
  });
});

describe('administrator and organiser applications (FB-25)', () => {
  it('turns an approved application into an organiser account with a one-time setup code', async () => {
    const anon = await browser();
    const email = `applicant.${Math.random().toString(36).slice(2)}@example.test`;
    const application = {
      fullName: 'Amani Applicant',
      email,
      organisationName: 'Synthetic Live',
      about: 'We run small synthetic gigs.',
    };
    expect((await send(anon, 'post', '/organiser-applications', application)).status).toBe(201);
    expect((await send(anon, 'post', '/organiser-applications', application)).body.error).toBe(
      'application_pending',
    );
    expect(
      (
        await send(anon, 'post', '/organiser-applications', {
          ...application,
          email: `b${email}`,
          company: 'bot',
        })
      ).status,
    ).toBe(400);

    for (const role of ['organiser', 'attendee', 'gate_staff']) {
      expect((await send(await signIn(role), 'get', '/admin/applications')).status).toBe(403);
    }
    expect((await send(anon, 'get', '/admin/applications')).status).toBe(401);

    const admin = await signIn('admin');
    const queue = (await send(admin, 'get', '/admin/applications')).body.applications;
    const app1 = queue.find((a) => a.email === email);
    expect(app1).toMatchObject({ status: 'pending', organisationName: 'Synthetic Live' });
    const approved = await send(admin, 'post', `/admin/applications/${app1.id}/approve`, {});
    expect(approved.status).toBe(200);
    expect(
      (await send(admin, 'post', `/admin/applications/${app1.id}/reject`, {})).body.error,
    ).toBe('application_reviewed');

    const fresh = await browser();
    const setup = await send(fresh, 'post', '/auth/setup', {
      email,
      setupCode: approved.body.setupCode,
      newPassword: 'new organiser phrase 7',
    });
    expect(setup.status).toBe(200);
    expect(setup.body.user.role).toBe('organiser');
    const profile = (await send(fresh, 'get', '/organiser/profile')).body.profile;
    expect(profile.displayName).toBe('Synthetic Live');
    const audit = await db('activity_log').where({
      action: 'admin.application_approved',
      actor_id: admin.id,
    });
    expect(audit).toHaveLength(1);
  });

  it('manages Top Picks (public events only) and can deactivate an organiser', async () => {
    const admin = await signIn('admin');
    const owner = await signIn('organiser');
    const event = (
      await send(owner, 'post', '/organiser/events', {
        title: 'Picked Night',
        venue: 'Test',
        startsAt: at(24),
        capacity: 10,
      })
    ).body.event;
    expect(
      (await send(admin, 'put', '/admin/top-picks', { eventIds: [event.id] })).body.error,
    ).toBe('top_pick_not_public');
    await send(owner, 'post', `/organiser/events/${event.id}/status`, { status: 'published' });
    expect((await send(admin, 'put', '/admin/top-picks', { eventIds: [event.id] })).status).toBe(
      200,
    );
    const picks = (await request(app).get('/api/top-picks')).body.events;
    expect(picks.map((e) => e.id)).toEqual([event.id]);
    expect((await send(owner, 'put', '/admin/top-picks', { eventIds: [] })).status).toBe(403);

    expect(
      (
        await send(admin, 'post', `/admin/organisers/${owner.id}/deactivate`, {
          reason: 'Synthetic test',
        })
      ).status,
    ).toBe(200);
    expect((await send(owner, 'get', '/organiser/events')).status).toBe(401);
    const overview = (await send(admin, 'get', '/admin/overview')).body;
    expect(overview.counts).toHaveProperty('pending_applications');
    expect(overview.recent.map((r) => r.action)).toContain('admin.organiser_deactivated');
    await send(admin, 'put', '/admin/top-picks', { eventIds: [] });
  });
});
