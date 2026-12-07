// Integration tests for Stage 6 authorisation (SEC-05, ACC-02, ACC-03, ST-02): role guards,
// organiser event ownership and active gate-staff assignments, through the real app against
// the TEST database. The /api/test routes are stand-ins for the event routes built next;
// they use the same guards those routes will use. All data is synthetic.
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { requireEventOrganiser, requireEventStaff } from '../../src/authz/event-access.js';
import { requireRole } from '../../src/authz/require-auth.js';
import { createEvent, createUserWithPassword, markAccountSetUp } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';

let db;
let app;

function testRouter() {
  const getDb = () => db;
  const router = express.Router();
  const ok = (req, res) =>
    res.json({ event: req.event ?? null, assignmentId: req.staffAssignmentId ?? null });
  router.get('/attendee-only', requireRole('attendee'), ok);
  router.get('/events/:eventId/manage', ...requireEventOrganiser(getDb), ok);
  router.post('/events/:eventId/manage', ...requireEventOrganiser(getDb), ok);
  router.get('/events/:eventId/scan', ...requireEventStaff(getDb), ok);
  return router;
}

beforeAll(() => {
  db = createTestDb();
  const auth = createAuth({ db: () => db, config: testAuthConfig() });
  app = createApp({
    auth,
    routers: [...createApiRouters({ auth, db: () => db }), ['/test', testRouter()]],
    checkDatabase: vi.fn(),
  });
});
afterAll(() => db.destroy());

async function call(jar, method, path, { csrf } = {}) {
  let req = request(app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (jar.header()) req = req.set('Cookie', jar.header());
  if (csrf) req = req.set('X-CSRF-Token', csrf);
  return jar.store(await req.send({}));
}

// Signs in a new synthetic user of `role` and returns { id, jar, csrf }.
async function signIn(role) {
  const user = await createUserWithPassword(db, role, PASSWORD);
  if (role === 'gate_staff') await markAccountSetUp(db, user.id);
  const jar = new CookieJar();
  const pre = (await call(jar, 'get', '/auth/session')).body.csrfToken;
  const res = await request(app)
    .post('/api/auth/login')
    .set('Origin', TEST_FRONTEND_ORIGIN)
    .set('Cookie', jar.header())
    .set('X-CSRF-Token', pre)
    .send({ email: user.email, password: PASSWORD });
  jar.store(res);
  expect(res.status).toBe(200);
  return { id: user.id, jar, csrf: res.body.csrfToken };
}

const assign = async (eventId, staffId, organiserId) =>
  (
    await db('event_staff')
      .insert({ event_id: eventId, staff_user_id: staffId, assigned_by: organiserId })
      .returning('id')
  )[0].id;

const revoke = (assignmentId, organiserId) =>
  db('event_staff').where({ id: assignmentId }).update({ revoked_by: organiserId });

let owner;
let otherOrganiser;
let attendee;
let staff;
let event;
let otherEvent;

beforeEach(async () => {
  [owner, otherOrganiser, attendee, staff] = await Promise.all([
    signIn('organiser'),
    signIn('organiser'),
    signIn('attendee'),
    signIn('gate_staff'),
  ]);
  event = await createEvent(db, owner.id);
  otherEvent = await createEvent(db, otherOrganiser.id);
});

describe('role guards (FR-02, ST-02)', () => {
  it('allow the right role and refuse the others', async () => {
    expect((await call(attendee.jar, 'get', '/test/attendee-only')).status).toBe(200);
    for (const user of [owner, staff]) {
      const res = await call(user.jar, 'get', '/test/attendee-only');
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: 'forbidden' });
    }
  });

  it('refuse unauthenticated requests with 401', async () => {
    for (const path of [
      '/test/attendee-only',
      `/test/events/${event}/manage`,
      `/test/events/${event}/scan`,
    ]) {
      const res = await call(new CookieJar(), 'get', path);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'unauthenticated' });
    }
  });
});

describe('organiser event ownership (ACC-02, SEC-05)', () => {
  it('lets the owner in and attaches the event', async () => {
    const res = await call(owner.jar, 'get', `/test/events/${event}/manage`);
    expect(res.status).toBe(200);
    expect(res.body.event).toEqual({ id: event, organiserId: owner.id, status: 'published' });
  });

  it("returns 404 for another organiser's event, exactly as for a missing one", async () => {
    const foreign = await call(owner.jar, 'get', `/test/events/${otherEvent}/manage`);
    const missing = await call(owner.jar, 'get', `/test/events/${randomUUID()}/manage`);
    for (const res of [foreign, missing]) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'not_found' });
    }
  });

  it('returns 404 for malformed and injection-style event ids', async () => {
    for (const id of ['not-a-uuid', "1' OR '1'='1", `${event}x`]) {
      const res = await call(owner.jar, 'get', `/test/events/${encodeURIComponent(id)}/manage`);
      expect(res.status).toBe(404);
    }
  });

  it('refuses attendees and gate staff with 403, even when staff are assigned', async () => {
    await assign(event, staff.id, owner.id);
    for (const user of [attendee, staff]) {
      expect((await call(user.jar, 'get', `/test/events/${event}/manage`)).status).toBe(403);
    }
  });

  it('still requires CSRF on state-changing event routes', async () => {
    const path = `/test/events/${event}/manage`;
    expect((await call(owner.jar, 'post', path)).status).toBe(403);
    expect((await call(owner.jar, 'post', path, { csrf: owner.csrf })).status).toBe(200);
  });
});

describe('gate staff assignments (ACC-03)', () => {
  it('lets assigned staff in and attaches the event and assignment', async () => {
    const assignmentId = await assign(event, staff.id, owner.id);
    const res = await call(staff.jar, 'get', `/test/events/${event}/scan`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      event: { id: event, organiserId: owner.id, status: 'published' },
      assignmentId,
    });
  });

  it('returns 404 for events the staff member is not assigned to', async () => {
    await assign(event, staff.id, owner.id);
    for (const id of [otherEvent, randomUUID(), 'not-a-uuid']) {
      const res = await call(staff.jar, 'get', `/test/events/${id}/scan`);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'not_found' });
    }
  });

  it('stops access immediately when the assignment is revoked, and restores it on reassignment', async () => {
    const assignmentId = await assign(event, staff.id, owner.id);
    expect((await call(staff.jar, 'get', `/test/events/${event}/scan`)).status).toBe(200);
    await revoke(assignmentId, owner.id);
    expect((await call(staff.jar, 'get', `/test/events/${event}/scan`)).status).toBe(404);

    const reassigned = await assign(event, staff.id, owner.id);
    const res = await call(staff.jar, 'get', `/test/events/${event}/scan`);
    expect(res.status).toBe(200);
    expect(res.body.assignmentId).toBe(reassigned);
  });

  it('lets one staff member work for several organisers, per assignment', async () => {
    await assign(event, staff.id, owner.id);
    expect((await call(staff.jar, 'get', `/test/events/${otherEvent}/scan`)).status).toBe(404);
    await assign(otherEvent, staff.id, otherOrganiser.id);
    expect((await call(staff.jar, 'get', `/test/events/${otherEvent}/scan`)).status).toBe(200);
  });

  it("refuses another staff member's assignment", async () => {
    const colleague = await signIn('gate_staff');
    await assign(event, colleague.id, owner.id);
    expect((await call(staff.jar, 'get', `/test/events/${event}/scan`)).status).toBe(404);
  });

  it('refuses organisers (even the owner) and attendees with 403', async () => {
    await assign(event, staff.id, owner.id);
    for (const user of [owner, attendee]) {
      expect((await call(user.jar, 'get', `/test/events/${event}/scan`)).status).toBe(403);
    }
  });

  it('refuses a deactivated staff member with 401, despite an active assignment', async () => {
    await assign(event, staff.id, owner.id);
    await db('users').where({ id: staff.id }).update({ is_active: false });
    const res = await call(staff.jar, 'get', `/test/events/${event}/scan`);
    expect(res.status).toBe(401);
  });
});
