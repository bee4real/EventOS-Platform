// Demo-feedback phase 5 against the TEST database (synthetic data): FB-13 attendee and FB-17
// gate staff conversations, FB-23 notification outbox, preferences and sending.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import { createNotificationSender } from '../../src/notifications/notifications.js';
import { createUserWithPassword, markAccountSetUp } from './fixtures.js';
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

async function signIn(role) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  if (role === 'gate_staff') await markAccountSetUp(db, account.id);
  return logIn(account);
}
async function logIn(account, password = PASSWORD) {
  const user = { id: account.id, email: account.email, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email: account.email, password });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

async function addMember(owner, permissions) {
  const email = `member.${Math.random().toString(36).slice(2)}@example.test`;
  const created = await send(owner, 'post', '/organiser/team', {
    email,
    fullName: 'Mumbi Member',
    permissions,
  });
  const member = { id: created.body.member.id, email, jar: new CookieJar() };
  member.csrf = (await send(member, 'get', '/auth/session')).body.csrfToken;
  const setup = await send(member, 'post', '/auth/setup', {
    email,
    setupCode: created.body.setupCode,
    newPassword: 'member phrase 22',
  });
  member.csrf = setup.body.csrfToken;
  return member;
}

async function eventWithTicketHolder(owner) {
  const event = (
    await send(owner, 'post', '/organiser/events', {
      title: 'Synthetic Chat Night',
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

const outbox = (recipientId) =>
  db('notification_outbox').where({ recipient_id: recipientId }).orderBy('id');

describe('attendee conversations (FB-13)', () => {
  it('lets ticket holders write, shows the real sender on the organiser side, and keeps others out', async () => {
    const owner = await signIn('organiser');
    await db('users').where({ id: owner.id }).update({ full_name: 'Otieno Owner' });
    const { event, holder } = await eventWithTicketHolder(owner);
    const stranger = await signIn('attendee');

    expect(
      (await send(stranger, 'post', `/events/${event.id}/conversation`, { body: 'Hello?' })).status,
    ).toBe(404);
    const first = await send(holder, 'post', `/events/${event.id}/conversation`, {
      body: 'Is there parking?',
    });
    expect(first.status).toBe(201);

    const member = await addMember(owner, ['messages.reply']);
    await db('users').where({ id: member.id }).update({ full_name: 'Mumbi Member' });
    const list = await send(member, 'get', `/organiser/events/${event.id}/conversations`);
    expect(list.body.conversations).toEqual([
      expect.objectContaining({ kind: 'attendee', unread: 1, lastMessage: 'Is there parking?' }),
    ]);
    const conversationId = list.body.conversations[0].id;
    const reply = await send(
      member,
      'post',
      `/organiser/events/${event.id}/conversations/${conversationId}/messages`,
      { body: 'Yes, free parking.' },
    );
    expect(reply.body.message.sender).toMatchObject({
      id: member.id,
      name: 'Mumbi Member',
      role: 'sub_organiser',
    });

    const thread = await send(holder, 'get', `/events/${event.id}/conversation`);
    expect(thread.body.messages.map((m) => [m.sender.name, m.body])).toEqual([
      [expect.any(String), 'Is there parking?'],
      ['Mumbi Member', 'Yes, free parking.'],
    ]);
    expect((await send(stranger, 'get', `/events/${event.id}/conversation`)).status).toBe(404);
    // Without messages.reply, a team member cannot read conversations.
    const other = await addMember(owner, ['events.edit']);
    expect((await send(other, 'get', `/organiser/events/${event.id}/conversations`)).status).toBe(
      403,
    );
    // Messages are append-only.
    await expect(db('messages').where({ conversation_id: conversationId }).del()).rejects.toThrow();

    // The organiser side was notified of the attendee's message, the attendee of the reply.
    expect((await outbox(owner.id)).map((r) => r.kind)).toContain('organiser.message');
    expect((await outbox(holder.id)).map((r) => r.kind)).toContain('attendee.message');
  });
});

describe('gate staff conversations (FB-17)', () => {
  it('works only while assigned', async () => {
    const owner = await signIn('organiser');
    const { event } = await eventWithTicketHolder(owner);
    const staff = await signIn('gate_staff');
    const account = await db('users').where({ id: staff.id }).first('email');
    expect(
      (
        await send(staff, 'post', `/gate/events/${event.id}/conversation`, {
          body: 'Need more wristbands',
        })
      ).status,
    ).toBe(404);
    const assigned = await send(owner, 'post', `/organiser/events/${event.id}/staff`, {
      email: account.email,
    });
    expect(
      (
        await send(staff, 'post', `/gate/events/${event.id}/conversation`, {
          body: 'Need more wristbands',
        })
      ).status,
    ).toBe(201);
    const conv = (await send(owner, 'get', `/organiser/events/${event.id}/conversations`)).body
      .conversations[0];
    expect(conv.kind).toBe('staff');
    await send(owner, 'post', `/organiser/events/${event.id}/conversations/${conv.id}/messages`, {
      body: 'On the way',
    });
    const thread = (await send(staff, 'get', `/gate/events/${event.id}/conversation`)).body;
    expect(thread.messages.at(-1).sender.role).toBe('organiser');
    await send(
      owner,
      'post',
      `/organiser/events/${event.id}/staff/${assigned.body.assignment.id}/revoke`,
      {},
    );
    const again = await logIn(account);
    expect((await send(again, 'get', `/gate/events/${event.id}/conversation`)).status).toBe(404);
  });
});

describe('notifications (FB-23)', () => {
  it('queues each notification once, and sends, skips or holds it as configured', async () => {
    const owner = await signIn('organiser');
    const follower = await signIn('attendee');
    await send(follower, 'post', `/organisers/${owner.id}/follow`, {});
    const { holder } = await eventWithTicketHolder(owner);
    // Publishing told the follower once; claiming told the owner.
    expect((await outbox(follower.id)).filter((r) => r.kind === 'attendee.new_event')).toHaveLength(
      1,
    );
    expect((await outbox(owner.id)).map((r) => r.kind)).toEqual(
      expect.arrayContaining([
        'organiser.event_created',
        'organiser.event_status_changed',
        'organiser.ticket_sold',
      ]),
    );
    // Duplicate keys are ignored.
    await db.raw(
      "SELECT enqueue_notification(?, 'account.created', '{}'::jsonb, 'dup-test:' || ?)",
      [holder.id, holder.id],
    );
    await db.raw(
      "SELECT enqueue_notification(?, 'account.created', '{}'::jsonb, 'dup-test:' || ?)",
      [holder.id, holder.id],
    );
    expect(
      (await outbox(holder.id)).filter((r) => r.dedupe_key.startsWith('dup-test:')),
    ).toHaveLength(1);

    // Preferences: the owner switches off "events" emails.
    const prefs = await send(owner, 'put', '/me/notifications', { events: false });
    expect(prefs.body.preferences.find((p) => p.key === 'events').enabled).toBe(false);

    const sent = [];
    const sender = createNotificationSender({
      db: () => db,
      transport: { sendMail: async (m) => sent.push(m) },
      from: 'EventOS <test@example.test>',
      appUrl: 'http://localhost:5173',
      batch: 500,
    });
    while ((await sender.flush()) > 0) {
      // drain the queue
    }
    const ownerRows = await outbox(owner.id);
    expect(
      ownerRows
        .filter((r) => r.kind.startsWith('organiser.event') || r.kind === 'organiser.ticket_sold')
        .every((r) => r.status === 'skipped'),
    ).toBe(true);
    const followerMail = sent.find((m) => m.to === follower.email);
    expect(followerMail.subject).toMatch(/^New event: Synthetic Chat Night/);
    // No QR codes or ticket tokens in any email.
    const tokens = await db('tickets').pluck('qr_token');
    for (const m of sent) for (const t of tokens.slice(-50)) expect(m.text.includes(t)).toBe(false);

    // Without SMTP, nothing leaves the server.
    await db.raw("SELECT enqueue_notification(?, 'account.created', '{}'::jsonb, 'nosmtp:' || ?)", [
      holder.id,
      holder.id,
    ]);
    const offline = createNotificationSender({
      db: () => db,
      transport: null,
      from: 'x',
      appUrl: 'http://x',
      batch: 500,
    });
    while ((await offline.flush()) > 0) {
      // drain
    }
    expect(
      (
        await db('notification_outbox')
          .where({ dedupe_key: `nosmtp:${holder.id}` })
          .first()
      ).status,
    ).toBe('not_configured');
  });
});
