// Demo-feedback round 3 (2026-11-17) against the TEST database (synthetic data): the unified
// inbox with delivered/seen ticks, attendee conversations closing after the event, organiser ↔
// administrator messaging, administrators inviting administrators and Top Picks requests.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { createUserWithPassword } from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
const DAY = 24 * 60 * 60 * 1000;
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

async function logIn(account, password = PASSWORD) {
  const user = { id: account.id, email: account.email, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email: account.email, password });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}
const signIn = async (role) => logIn(await createUserWithPassword(db, role, PASSWORD));

async function eventWithTicketHolder(owner) {
  const event = (
    await send(owner, 'post', '/organiser/events', {
      title: 'Synthetic Round Three',
      venue: 'Test Hall',
      startsAt: new Date(Date.now() + 3 * DAY).toISOString(),
      capacity: 50,
    })
  ).body.event;
  const type = (
    await send(owner, 'post', `/organiser/events/${event.id}/ticket-types`, {
      name: 'Free',
      priceKes: 0,
      isPublic: true,
      quantityTotal: 20,
    })
  ).body.ticketType;
  await send(owner, 'post', `/organiser/events/${event.id}/status`, { status: 'published' });
  const holder = await signIn('attendee');
  await send(holder, 'post', `/events/${event.id}/ticket-types/${type.id}/claim`, {});
  return { event, holder };
}

describe('unified inbox and message ticks', () => {
  it('moves a message from sent to delivered to seen, and groups by kind', async () => {
    const owner = await signIn('organiser');
    const { event, holder } = await eventWithTicketHolder(owner);

    const started = await send(holder, 'post', '/me/conversations', { eventId: event.id });
    expect(started.status).toBe(201);
    const id = started.body.conversation.id;
    // Starting again finds the same conversation.
    expect((await send(holder, 'post', '/me/conversations', { eventId: event.id })).body).toEqual({
      conversation: { id },
    });

    const sent = await send(holder, 'post', `/me/conversations/${id}/messages`, {
      body: 'Is there parking?',
    });
    expect(sent.status).toBe(201);
    expect(sent.body.message).toMatchObject({ mine: true, status: 'sent' });
    const status = async () =>
      (await send(holder, 'get', `/me/conversations/${id}/messages`)).body.messages.at(-1).status;
    expect(await status()).toBe('sent');

    // The organiser's app fetches its inbox: delivered.
    const inbox = await send(owner, 'get', '/me/conversations');
    expect(inbox.body.conversations).toEqual([
      expect.objectContaining({
        id,
        kind: 'attendee',
        event: { id: event.id, title: event.title },
        with: expect.objectContaining({ label: 'Ticket holder' }),
        unread: 1,
        closed: false,
        lastMessage: { body: 'Is there parking?', fromMe: false, status: null },
      }),
    ]);
    expect(await status()).toBe('delivered');

    // The organiser opens the thread: seen.
    const thread = await send(owner, 'get', `/me/conversations/${id}/messages`);
    expect(thread.body.messages).toEqual([expect.objectContaining({ mine: false, status: null })]);
    expect(await status()).toBe('seen');

    // Strangers can neither read nor write.
    const stranger = await signIn('attendee');
    expect((await send(stranger, 'get', `/me/conversations/${id}/messages`)).status).toBe(404);
    const other = await signIn('organiser');
    expect(
      (await send(other, 'post', `/me/conversations/${id}/messages`, { body: 'Hi' })).status,
    ).toBe(404);
    expect((await send(other, 'get', '/me/conversations')).body.conversations).toEqual([]);
  });

  it('closes attendee conversations once the event is completed, on both sides', async () => {
    const owner = await signIn('organiser');
    const { event, holder } = await eventWithTicketHolder(owner);
    const id = (await send(holder, 'post', '/me/conversations', { eventId: event.id })).body
      .conversation.id;
    await send(holder, 'post', `/me/conversations/${id}/messages`, { body: 'See you there' });
    await db('events').where({ id: event.id }).update({ status: 'ongoing' });
    await db('events').where({ id: event.id }).update({ status: 'completed' });

    for (const user of [holder, owner]) {
      const res = await send(user, 'post', `/me/conversations/${id}/messages`, { body: 'Thanks!' });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'conversation_closed' });
    }
    // The old per-event route is closed too, but history stays readable.
    expect(
      (await send(holder, 'post', `/events/${event.id}/conversation`, { body: 'Hello?' })).status,
    ).toBe(409);
    const thread = await send(holder, 'get', `/me/conversations/${id}/messages`);
    expect(thread.body.conversation.closed).toBe(true);
    expect(thread.body.messages).toHaveLength(1);
  });
});

describe('organiser ↔ administrator messaging', () => {
  it('lets an organiser message the administrators and any administrator reply', async () => {
    const owner = await signIn('organiser');
    const admin = await signIn('admin');
    const id = (await send(owner, 'post', '/me/conversations', { withAdmins: true })).body
      .conversation.id;
    await send(owner, 'post', `/me/conversations/${id}/messages`, { body: 'Can we be featured?' });

    const adminInbox = await send(admin, 'get', '/me/conversations');
    expect(adminInbox.body.conversations).toContainEqual(
      expect.objectContaining({ id, kind: 'admin', event: null, unread: 1 }),
    );
    const reply = await send(admin, 'post', `/me/conversations/${id}/messages`, {
      body: 'Send a Top Picks request from the event page.',
    });
    expect(reply.status).toBe(201);

    const ownerInbox = await send(owner, 'get', '/me/conversations');
    expect(ownerInbox.body.conversations).toContainEqual(
      expect.objectContaining({
        id,
        kind: 'admin',
        with: expect.objectContaining({ name: 'EventOS team' }),
      }),
    );
    // Admins can also start one with an organiser; attendees and sub-roles can't reach it.
    expect(
      (await send(admin, 'post', '/me/conversations', { organiserId: owner.id })).body.conversation,
    ).toEqual({ id });
    const attendee = await signIn('attendee');
    expect((await send(attendee, 'post', '/me/conversations', { withAdmins: true })).status).toBe(
      403,
    );
    expect((await send(attendee, 'get', `/me/conversations/${id}/messages`)).status).toBe(404);
  });
});

describe('administrators invite administrators (FB-25 revised)', () => {
  it('creates an admin with a one-time setup code and protects the last active admin', async () => {
    const admin = await signIn('admin');
    const email = `admin.${Math.random().toString(36).slice(2)}@example.test`;
    const created = await send(admin, 'post', '/admin/admins', { fullName: 'New Admin', email });
    expect(created.status).toBe(201);
    expect(created.body.setupCode).toMatch(/\S/);

    const fresh = { email, jar: new CookieJar() };
    fresh.csrf = (await send(fresh, 'get', '/auth/session')).body.csrfToken;
    const setup = await send(fresh, 'post', '/auth/setup', {
      email,
      setupCode: created.body.setupCode,
      newPassword: 'new admin phrase 1',
    });
    expect(setup.status).toBe(200);
    expect(setup.body.user.role).toBe('admin');

    // Never yourself; the other admin can be deactivated and reactivated.
    expect((await send(admin, 'post', `/admin/admins/${admin.id}/deactivate`, {})).status).toBe(
      409,
    );
    const newId = created.body.admin.id;
    expect((await send(admin, 'post', `/admin/admins/${newId}/deactivate`, {})).status).toBe(200);
    expect((await db('users').where({ id: newId }).first('is_active')).is_active).toBe(false);
    expect((await send(admin, 'post', `/admin/admins/${newId}/reactivate`, {})).status).toBe(200);

    // Non-admins cannot invite.
    const organiser = await signIn('organiser');
    expect(
      (await send(organiser, 'post', '/admin/admins', { fullName: 'X', email: 'x@example.test' }))
        .status,
    ).toBe(403);
  });
});

describe('Top Picks requests', () => {
  it('lets the owner request, the admin accept into Top Picks, and blocks duplicates', async () => {
    const owner = await signIn('organiser');
    const admin = await signIn('admin');
    const { event } = await eventWithTicketHolder(owner);
    const path = `/organiser/events/${event.id}/top-pick-request`;

    const requested = await send(owner, 'post', path, { note: 'Our biggest night of the year.' });
    expect(requested.status).toBe(201);
    expect((await send(owner, 'post', path, {})).body).toEqual({ error: 'request_pending' });

    const pending = await send(admin, 'get', '/admin/top-pick-requests');
    const request = pending.body.requests.find((r) => r.event.id === event.id);
    expect(request).toMatchObject({ status: 'pending', note: 'Our biggest night of the year.' });

    await db('top_picks').del();
    const accepted = await send(admin, 'post', `/admin/top-pick-requests/${request.id}/accept`, {});
    expect(accepted.status).toBe(200);
    expect(await db('top_picks').where({ event_id: event.id }).first()).toBeTruthy();
    expect((await send(owner, 'get', path)).body).toMatchObject({
      featured: true,
      request: { status: 'accepted' },
    });
    expect((await send(owner, 'post', path, {})).body).toEqual({ error: 'already_top_pick' });
    expect(
      (await send(admin, 'post', `/admin/top-pick-requests/${request.id}/decline`, {})).status,
    ).toBe(409);
    // Reviewed requests never change.
    await expect(
      db('top_pick_requests').where({ id: request.id }).update({ note: 'changed' }),
    ).rejects.toThrow();
  });

  it('declines with a note, and refuses drafts and other organisers', async () => {
    const owner = await signIn('organiser');
    const admin = await signIn('admin');
    const draft = (
      await send(owner, 'post', '/organiser/events', {
        title: 'Synthetic Draft',
        venue: 'Test Hall',
        startsAt: new Date(Date.now() + 5 * DAY).toISOString(),
        capacity: 10,
      })
    ).body.event;
    expect(
      (await send(owner, 'post', `/organiser/events/${draft.id}/top-pick-request`, {})).body,
    ).toEqual({ error: 'top_pick_not_public' });

    const { event } = await eventWithTicketHolder(owner);
    const other = await signIn('organiser');
    expect(
      (await send(other, 'post', `/organiser/events/${event.id}/top-pick-request`, {})).status,
    ).toBe(404);
    await send(owner, 'post', `/organiser/events/${event.id}/top-pick-request`, {});
    const request = (await send(admin, 'get', '/admin/top-pick-requests')).body.requests.find(
      (r) => r.event.id === event.id,
    );
    await send(admin, 'post', `/admin/top-pick-requests/${request.id}/decline`, {
      note: 'Full this month.',
    });
    expect(
      (await send(owner, 'get', `/organiser/events/${event.id}/top-pick-request`)).body,
    ).toMatchObject({
      featured: false,
      request: { status: 'declined', decisionNote: 'Full this month.' },
    });
  });
});
