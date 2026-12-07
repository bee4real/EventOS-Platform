// Demo-feedback phases 0–1 through the real app against the TEST database (all synthetic):
// FB-14 sub-organisers and permissions, FB-15 the server-side activity log, FB-01 organiser
// profiles and follows, FB-02 event images, FB-05 public remaining capacity, FB-20 discovery.
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiRouters } from '../../src/api.js';
import { createApp } from '../../src/app.js';
import { createAuth } from '../../src/auth/index.js';
import { createLoginRateLimiter } from '../../src/auth/rate-limit.js';
import {
  createTicketType,
  createUserWithPassword,
  markAccountSetUp,
  expectDbError,
} from './fixtures.js';
import { createTestDb } from './test-db.js';
import { CookieJar, testAuthConfig, TEST_FRONTEND_ORIGIN } from '../support/auth.js';

const PASSWORD = 'synthetic pass phrase 1';
const MEMBER_PASSWORD = 'synthetic member phrase 2';
const DAY = 24 * 60 * 60 * 1000;

let db;
let app;
const venueSearch = { search: vi.fn() };

beforeAll(() => {
  db = createTestDb();
});
afterAll(() => db.destroy());

beforeEach(() => {
  const auth = createAuth({ db: () => db, config: testAuthConfig() });
  app = createApp({
    auth,
    routers: createApiRouters({
      auth,
      db: () => db,
      loginLimiter: createLoginRateLimiter(),
      venueSearch,
    }),
    checkDatabase: vi.fn(),
  });
});

async function send(user, method, path, body, { type } = {}) {
  let req = request(app)[method](`/api${path}`).set('Origin', TEST_FRONTEND_ORIGIN);
  if (user.jar.header()) req = req.set('Cookie', user.jar.header());
  if (user.csrf) req = req.set('X-CSRF-Token', user.csrf);
  if (type) req = req.set('Content-Type', type);
  return user.jar.store(await (body === undefined ? req : req.send(body)));
}

async function browser() {
  const user = { jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  return user;
}

async function logIn({ id, email }, password = PASSWORD) {
  const user = { id, email, jar: new CookieJar() };
  user.csrf = (await send(user, 'get', '/auth/session')).body.csrfToken;
  const res = await send(user, 'post', '/auth/login', { email, password });
  expect(res.status).toBe(200);
  user.csrf = res.body.csrfToken;
  return user;
}

async function signIn(role) {
  const account = await createUserWithPassword(db, role, PASSWORD);
  if (role === 'gate_staff') await markAccountSetUp(db, account.id);
  return logIn(account);
}

const inDays = (days) => new Date(Date.now() + days * DAY).toISOString();

async function createEvent(owner, overrides = {}) {
  const res = await send(owner, 'post', '/organiser/events', {
    title: 'Synthetic Garden Sessions',
    venue: 'Test Gardens',
    startsAt: inDays(10),
    capacity: 300,
    ...overrides,
  });
  expect(res.status).toBe(201);
  return res.body.event;
}

// The owner creates a sub-organiser; the member completes one-time setup and is signed in.
async function addMember(owner, permissions) {
  const email = `member.${Math.random().toString(36).slice(2)}@example.test`;
  const created = await send(owner, 'post', '/organiser/team', {
    email,
    fullName: 'Synthetic Team Member',
    permissions,
  });
  expect(created.status).toBe(201);
  const member = { id: created.body.member.id, email, jar: new CookieJar() };
  member.csrf = (await send(member, 'get', '/auth/session')).body.csrfToken;
  const setup = await send(member, 'post', '/auth/setup', {
    email,
    setupCode: created.body.setupCode,
    newPassword: MEMBER_PASSWORD,
  });
  expect(setup.status).toBe(200);
  member.csrf = setup.body.csrfToken;
  return member;
}

const activity = (organiserId) =>
  db('activity_log').where({ organiser_id: organiserId }).orderBy('id');

describe('sub-organisers (FB-14)', () => {
  let owner;
  beforeAll(async () => {
    owner = null;
  });
  beforeEach(async () => {
    if (!owner) owner = await signIn('organiser');
  });

  it('act for their organiser with exactly the permissions granted', async () => {
    const event = await createEvent(owner);
    const member = await addMember(owner, ['events.edit']);

    const context = await send(member, 'get', '/organiser/context');
    expect(context.status).toBe(200);
    expect(context.body.context).toMatchObject({
      organiserId: owner.id,
      isOwner: false,
      permissions: ['events.edit'],
    });

    expect((await send(member, 'get', '/organiser/events')).body.events.map((e) => e.id)).toContain(
      event.id,
    );
    const edit = await send(member, 'patch', `/organiser/events/${event.id}`, { title: 'Renamed' });
    expect(edit.status).toBe(200);
    // Without the permission: 403, not 404 (the event is theirs to know about).
    expect(
      (await send(member, 'post', `/organiser/events/${event.id}/status`, { status: 'published' }))
        .status,
    ).toBe(403);
    expect((await send(member, 'get', `/organiser/events/${event.id}/complimentary`)).status).toBe(
      403,
    );

    const logged = (await activity(owner.id)).find((a) => a.action === 'event.updated');
    expect(logged).toMatchObject({
      actor_id: member.id,
      actor_role: 'sub_organiser',
      event_id: event.id,
    });
  });

  it('can never create or cancel events, manage the team or edit the public profile', async () => {
    const event = await createEvent(owner);
    const member = await addMember(owner, [
      'events.edit',
      'events.status',
      'tickets.complimentary',
      'tickets.manage',
      'staff.manage',
      'analytics.view',
      'messages.reply',
    ]);
    const create = await send(member, 'post', '/organiser/events', {
      title: 'Not allowed',
      venue: 'Nowhere',
      startsAt: inDays(5),
      capacity: 10,
    });
    expect(create.status).toBe(403);
    expect(create.body.error).toBe('owner_only');
    const cancel = await send(member, 'post', `/organiser/events/${event.id}/status`, {
      status: 'cancelled',
    });
    expect(cancel.status).toBe(403);
    expect((await send(member, 'get', '/organiser/team')).status).toBe(403);
    expect(
      (await send(member, 'put', '/organiser/profile', { displayName: 'Hijack' })).status,
    ).toBe(403);
    expect((await send(member, 'get', `/organiser/events/${event.id}/manual-refunds`)).status).toBe(
      403,
    );
    // With events.status the member may publish.
    expect(
      (await send(member, 'post', `/organiser/events/${event.id}/status`, { status: 'published' }))
        .status,
    ).toBe(200);
  });

  it("never see another organiser's events", async () => {
    const other = await signIn('organiser');
    const foreign = await createEvent(other);
    const member = await addMember(owner, ['events.edit']);
    expect((await send(member, 'get', `/organiser/events/${foreign.id}`)).status).toBe(404);
    expect(
      (await send(member, 'get', '/organiser/events')).body.events.map((e) => e.id),
    ).not.toContain(foreign.id);
  });

  it('assign gate staff for the owner: the owner is stored, the member is logged', async () => {
    const event = await createEvent(owner);
    const member = await addMember(owner, ['staff.manage']);
    const staff = await createUserWithPassword(db, 'gate_staff', PASSWORD);
    const res = await send(member, 'post', `/organiser/events/${event.id}/staff`, {
      email: staff.email,
    });
    expect(res.status).toBe(201);
    const row = await db('event_staff').where({ event_id: event.id }).first();
    expect(row.assigned_by).toBe(owner.id);
    const logged = (await activity(owner.id)).find((a) => a.action === 'staff.assigned');
    expect(logged).toMatchObject({ actor_id: member.id, event_id: event.id });
  });

  it('lose access immediately when revoked, and can be reinstated', async () => {
    const member = await addMember(owner, ['events.edit']);
    const revoke = await send(owner, 'post', `/organiser/team/${member.id}/revoke`, {});
    expect(revoke.status).toBe(200);
    expect(revoke.body.member).toMatchObject({ active: false, permissions: [] });
    // Every session of the member ended.
    expect((await send(member, 'get', '/organiser/events')).status).toBe(401);
    // Signing in again gives no organiser access.
    const again = await logIn(member, MEMBER_PASSWORD);
    expect((await send(again, 'get', '/organiser/events')).status).toBe(403);

    const reinstate = await send(owner, 'post', `/organiser/team/${member.id}/reinstate`, {
      permissions: ['analytics.view'],
    });
    expect(reinstate.status).toBe(200);
    expect((await send(again, 'get', '/organiser/context')).body.context.permissions).toEqual([
      'analytics.view',
    ]);
    const actions = (await activity(owner.id)).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'team.member_added',
        'team.member_revoked',
        'team.member_reinstated',
      ]),
    );
    // The grant history is preserved (never deleted).
    expect(await db('organiser_members').where({ member_id: member.id })).toHaveLength(2);
  });

  it('accept only known permissions, and a member belongs to one organiser', async () => {
    const bad = await send(owner, 'post', '/organiser/team', {
      email: 'x.member@example.test',
      fullName: 'X',
      permissions: ['events.create'],
    });
    expect(bad.status).toBe(400);
    const member = await addMember(owner, ['events.edit']);
    const other = await createUserWithPassword(db, 'organiser', PASSWORD);
    await expectDbError(
      db('organiser_members').insert({
        organiser_id: other.id,
        member_id: member.id,
        permissions: ['events.edit'],
      }),
      '23514',
    );
    await expectDbError(
      db('organiser_members').insert({
        organiser_id: owner.id,
        member_id: member.id,
        permissions: ['events.create'],
      }),
      '23514',
    );
  });
});

describe('activity log (FB-15)', () => {
  it('is append-only and timestamped by the database', async () => {
    const owner = await signIn('organiser');
    const [row] = await db('activity_log')
      .insert({
        organiser_id: owner.id,
        action: 'event.updated',
        occurred_at: new Date('2000-01-01T00:00:00Z'),
      })
      .returning(['id', 'occurred_at']);
    expect(row.occurred_at.getFullYear()).toBeGreaterThan(2020);
    await expectDbError(
      db('activity_log').where({ id: row.id }).update({ action: 'x.y' }),
      '23001',
    );
    await expectDbError(db('activity_log').where({ id: row.id }).del(), '23001');
  });

  it('records logins and trigger-logged claims, scoped to the organiser, readable only by the organiser side', async () => {
    const owner = await signIn('organiser');
    const event = await createEvent(owner);
    await send(owner, 'post', `/organiser/events/${event.id}/status`, { status: 'published' });
    const free = await createTicketType(db, event.id, {
      name: 'Free entry',
      priceKes: 0,
      total: 50,
    });
    const attendee = await signIn('attendee');
    expect(
      (await send(attendee, 'post', `/events/${event.id}/ticket-types/${free.id}/claim`, {}))
        .status,
    ).toBe(201);

    const feed = await send(owner, 'get', '/organiser/activity?limit=50');
    expect(feed.status).toBe(200);
    const actions = feed.body.entries.map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(['ticket.claimed', 'event.status_changed', 'event.created']),
    );
    const claim = feed.body.entries.find((e) => e.action === 'ticket.claimed');
    expect(claim).toMatchObject({
      actor: { id: attendee.id, role: 'attendee' },
      event: { id: event.id },
    });

    // Logins: the second sign-in of the owner is in the feed.
    await logIn(owner);
    expect((await activity(owner.id)).some((a) => a.action === 'account.login')).toBe(true);

    // Filtering and incremental loading.
    const tickets = await send(owner, 'get', '/organiser/activity?group=tickets');
    expect(tickets.body.entries.every((e) => /^ticket|^order/.test(e.action))).toBe(true);
    const page = await send(owner, 'get', '/organiser/activity?limit=1');
    expect(page.body.entries).toHaveLength(1);
    const next = await send(
      owner,
      'get',
      `/organiser/activity?limit=1&before=${page.body.nextBefore}`,
    );
    expect(next.body.entries[0].id).toBeLessThan(page.body.entries[0].id);

    const other = await signIn('organiser');
    const otherFeed = await send(other, 'get', '/organiser/activity');
    expect(otherFeed.body.entries.map((e) => e.event?.id)).not.toContain(event.id);
    for (const role of ['attendee', 'gate_staff']) {
      expect((await send(await signIn(role), 'get', '/organiser/activity')).status).toBe(403);
    }
  });
});

async function jpegWithExif(width = 1200, height = 800) {
  return sharp({ create: { width, height, channels: 3, background: '#335577' } })
    .jpeg()
    .withExif({ IFD0: { Copyright: 'synthetic secret location', ImageDescription: 'GPS here' } })
    .toBuffer();
}

describe('organiser profiles and follows (FB-01, FB-13)', () => {
  it('show the account name until a profile is saved, then the saved public details', async () => {
    const owner = await signIn('organiser');
    const anon = await browser();
    const before = await send(anon, 'get', `/organisers/${owner.id}`);
    expect(before.status).toBe(200);
    expect(before.body.profile).toMatchObject({
      displayName: 'Test organiser',
      saved: false,
      contactEmail: null,
    });

    const save = await send(owner, 'put', '/organiser/profile', {
      displayName: 'Synthetic Sound Collective',
      bio: 'We host synthetic test events.',
      contactEmail: 'hello@example.test',
      contactPhone: '+254700000001',
      websiteUrl: 'https://example.test',
      socialLinks: {
        instagram: 'https://www.instagram.com/synthetic',
        x: 'https://x.com/synthetic',
      },
    });
    expect(save.status).toBe(200);
    const after = (await send(anon, 'get', `/organisers/${owner.id}`)).body;
    expect(after.profile).toMatchObject({
      displayName: 'Synthetic Sound Collective',
      contactEmail: 'hello@example.test',
      socialLinks: {
        instagram: 'https://www.instagram.com/synthetic',
        x: 'https://x.com/synthetic',
      },
      saved: true,
    });
    expect(after).toHaveProperty('upcoming');
    expect(after).toHaveProperty('past');
  });

  it('reject links to the wrong platform, non-https and script links', async () => {
    const owner = await signIn('organiser');
    for (const socialLinks of [
      { instagram: 'https://evil.example/instagram.com' },
      { tiktok: 'http://tiktok.com/@x' },
      { youtube: 'javascript:alert(1)' },
    ]) {
      const res = await send(owner, 'put', '/organiser/profile', { displayName: 'X', socialLinks });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body.issues)).toContain('socialLinks');
    }
    expect(
      (
        await send(owner, 'put', '/organiser/profile', {
          displayName: 'X',
          websiteUrl: 'javascript:x',
        })
      ).status,
    ).toBe(400);
  });

  it('can be followed and unfollowed by attendees only', async () => {
    const owner = await signIn('organiser');
    const attendee = await signIn('attendee');
    expect((await send(attendee, 'post', `/organisers/${owner.id}/follow`, {})).body).toEqual({
      followers: 1,
      isFollowing: true,
    });
    // Idempotent.
    expect(
      (await send(attendee, 'post', `/organisers/${owner.id}/follow`, {})).body.followers,
    ).toBe(1);
    expect((await send(attendee, 'get', '/me/following')).body.organisers.map((o) => o.id)).toEqual(
      [owner.id],
    );
    expect((await send(attendee, 'delete', `/organisers/${owner.id}/follow`)).body).toEqual({
      followers: 0,
      isFollowing: false,
    });
    expect((await send(owner, 'post', `/organisers/${owner.id}/follow`, {})).status).toBe(403);
    const anon = await browser();
    expect((await send(anon, 'post', `/organisers/${owner.id}/follow`, {})).status).toBe(401);
  });

  it('store profile pictures re-encoded as WebP without metadata, served publicly', async () => {
    const owner = await signIn('organiser');
    const upload = await send(owner, 'put', '/organiser/profile/avatar', await jpegWithExif(), {
      type: 'image/jpeg',
    });
    expect(upload.status).toBe(200);
    const url = upload.body.profile.avatarUrl;
    const image = await request(app)
      .get(url)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(image.status).toBe(200);
    expect(image.headers['content-type']).toBe('image/webp');
    expect(image.headers['cache-control']).toContain('immutable');
    const meta = await sharp(image.body).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 512, height: 512 });
    expect(meta.exif).toBeUndefined();
    expect(image.body.includes(Buffer.from('synthetic secret location'))).toBe(false);

    // Replacing deletes the previous image.
    const previousId = url.split('/').pop();
    await send(owner, 'put', '/organiser/profile/avatar', await jpegWithExif(), {
      type: 'image/jpeg',
    });
    expect(await db('media').where({ id: previousId }).first()).toBeUndefined();
  });

  it('refuse files that are not images, tiny images and unsupported types', async () => {
    const owner = await signIn('organiser');
    const fake = await send(owner, 'put', '/organiser/profile/cover', Buffer.from('<svg></svg>'), {
      type: 'image/png',
    });
    expect(fake.status).toBe(400);
    const tiny = await sharp({ create: { width: 50, height: 50, channels: 3, background: '#000' } })
      .png()
      .toBuffer();
    expect(
      (await send(owner, 'put', '/organiser/profile/cover', tiny, { type: 'image/png' })).status,
    ).toBe(400);
    expect(
      (
        await send(owner, 'put', '/organiser/profile/cover', Buffer.from('x'), {
          type: 'image/svg+xml',
        })
      ).status,
    ).toBe(415);
  });
});

describe('event images (FB-02)', () => {
  it('keep one main image, which the public card shows', async () => {
    const owner = await signIn('organiser');
    const event = await createEvent(owner);
    const path = `/organiser/events/${event.id}/images`;
    const first = await send(owner, 'post', path, await jpegWithExif(), { type: 'image/jpeg' });
    expect(first.status).toBe(201);
    expect(first.body.images).toHaveLength(1);
    expect(first.body.images[0].isMain).toBe(true);
    const second = await send(owner, 'post', path, await jpegWithExif(900, 1400), {
      type: 'image/jpeg',
    });
    const newer = second.body.images.find((i) => !i.isMain);
    const main = await send(owner, 'post', `${path}/${newer.id}/main`, {});
    expect(main.body.images[0]).toMatchObject({ id: newer.id, isMain: true });

    await send(owner, 'post', `/organiser/events/${event.id}/status`, { status: 'published' });
    const card = (await request(app).get(`/api/events?organiserId=${owner.id}`)).body.events.find(
      (e) => e.id === event.id,
    );
    expect(card.mainImage.url).toBe(main.body.images[0].url);

    // Deleting the main image promotes the remaining one.
    const removed = await send(owner, 'delete', `${path}/${newer.id}`);
    expect(removed.body.images).toHaveLength(1);
    expect(removed.body.images[0].isMain).toBe(true);
  });

  it('allow at most 8 images, and only to the owner side with events.edit', async () => {
    const owner = await signIn('organiser');
    const event = await createEvent(owner);
    const path = `/organiser/events/${event.id}/images`;
    const body = await jpegWithExif(600, 600);
    for (let i = 0; i < 8; i += 1) {
      expect((await send(owner, 'post', path, body, { type: 'image/jpeg' })).status).toBe(201);
    }
    expect((await send(owner, 'post', path, body, { type: 'image/jpeg' })).status).toBe(409);
    const stranger = await signIn('organiser');
    expect((await send(stranger, 'post', path, body, { type: 'image/jpeg' })).status).toBe(404);
    const member = await addMember(owner, ['analytics.view']);
    expect((await send(member, 'get', path)).status).toBe(403);
  });
});

describe('discovery, categories and remaining capacity (FB-05, FB-20)', () => {
  it('filters by category and searches title, venue and organiser name', async () => {
    const owner = await signIn('organiser');
    await send(owner, 'put', '/organiser/profile', { displayName: 'Zebra Synthetic Promotions' });
    const music = await createEvent(owner, {
      title: 'Quokka Night',
      categories: ['live_music', 'nightlife'],
    });
    const food = await createEvent(owner, { title: 'Market Day', categories: ['food_drink'] });
    for (const e of [music, food]) {
      await send(owner, 'post', `/organiser/events/${e.id}/status`, { status: 'published' });
    }
    const ids = async (qs) =>
      (await request(app).get(`/api/events?${qs}`)).body.events.map((e) => e.id);
    expect(await ids('categories=live_music')).toContain(music.id);
    expect(await ids('categories=live_music')).not.toContain(food.id);
    expect(await ids('categories=food_drink&categories=nightlife')).toEqual(
      expect.arrayContaining([music.id, food.id]),
    );
    expect(await ids('q=quokka')).toEqual([music.id]);
    expect(await ids('q=zebra%20synthetic')).toEqual(expect.arrayContaining([music.id, food.id]));
    expect((await request(app).get('/api/events?categories=not_a_category')).status).toBe(400);
  });

  it('pages through the public list with a cursor, never skipping or repeating an event (D-05)', async () => {
    const owner = await signIn('organiser');
    // 7 events, two pairs sharing a start time (ordered by id within the same time).
    const sameTime = inDays(40);
    const starts = [inDays(41), sameTime, inDays(42), sameTime, inDays(43), inDays(44), inDays(44)];
    const created = [];
    for (const [i, startsAt] of starts.entries()) {
      const e = await createEvent(owner, { title: `Paging ${i}`, startsAt });
      await send(owner, 'post', `/organiser/events/${e.id}/status`, { status: 'published' });
      created.push(e.id);
    }
    const all = (await request(app).get(`/api/events?organiserId=${owner.id}`)).body;
    expect(all.events.map((e) => e.id).sort()).toEqual([...created].sort());
    expect(all.nextCursor).toBeNull();

    const seen = [];
    let after = null;
    let pages = 0;
    do {
      const qs = `organiserId=${owner.id}&limit=3${after ? `&after=${after}` : ''}`;
      const res = await request(app).get(`/api/events?${qs}`);
      expect(res.status).toBe(200);
      expect(res.body.events.length).toBeLessThanOrEqual(3);
      expect(res.body.events[0]).not.toHaveProperty('cursor');
      seen.push(...res.body.events.map((e) => e.id));
      after = res.body.nextCursor;
      pages += 1;
    } while (after && pages < 10);
    expect(pages).toBe(3); // 3 + 3 + 1
    expect(seen).toEqual(all.events.map((e) => e.id)); // same order, no gaps or repeats

    // A page boundary between two events with the same start time loses neither.
    const twoFirst = await request(app).get(`/api/events?organiserId=${owner.id}&limit=1`);
    const next = await request(app).get(
      `/api/events?organiserId=${owner.id}&limit=1&after=${twoFirst.body.nextCursor}`,
    );
    expect([twoFirst.body.events[0].id, next.body.events[0].id]).toEqual(seen.slice(0, 2));

    // Past events page newest first.
    for (const id of created.slice(0, 3)) {
      await db('events').where({ id }).update({ status: 'ongoing' });
      await db('events').where({ id }).update({ status: 'completed' });
    }
    const past1 = await request(app).get(`/api/events?scope=past&organiserId=${owner.id}&limit=2`);
    const past2 = await request(app).get(
      `/api/events?scope=past&organiserId=${owner.id}&limit=2&after=${past1.body.nextCursor}`,
    );
    const pastIds = [...past1.body.events, ...past2.body.events].map((e) => e.id);
    expect(new Set(pastIds).size).toBe(3);
    expect(past2.body.nextCursor).toBeNull();

    // A forged or malformed cursor is refused.
    for (const bad of ['nonsense', Buffer.from('{"s":"x","i":"y"}').toString('base64url')]) {
      expect((await request(app).get(`/api/events?after=${bad}`)).status).toBe(400);
    }
  });

  it('accepts at most three distinct categories (API and database)', async () => {
    const owner = await signIn('organiser');
    const res = await send(owner, 'post', '/organiser/events', {
      title: 'Too many',
      venue: 'V',
      startsAt: inDays(3),
      capacity: 10,
      categories: ['live_music', 'food_drink', 'educational', 'other'],
    });
    expect(res.status).toBe(400);
    const event = await createEvent(owner, {
      categories: ['live_music', 'food_drink', 'educational'],
    });
    expect(event.categories).toHaveLength(3);
    await expectDbError(
      db('event_categories').insert({ event_id: event.id, category: 'other' }),
      '23514',
    );
  });

  it('shows remaining public tickets live only when the organiser enables it', async () => {
    const owner = await signIn('organiser');
    const event = await createEvent(owner);
    await createTicketType(db, event.id, { name: 'General', priceKes: 0, total: 40 });
    await createTicketType(db, event.id, {
      name: 'Guest list',
      priceKes: 0,
      total: 25,
      isPublic: false,
    });
    await send(owner, 'post', `/organiser/events/${event.id}/status`, { status: 'published' });
    const card = async () =>
      (await request(app).get(`/api/events?organiserId=${owner.id}`)).body.events.find(
        (e) => e.id === event.id,
      );
    expect((await card()).remainingTickets).toBeNull();
    expect((await request(app).get(`/api/events/${event.id}`)).text).not.toMatch(/capacity/i);

    await send(owner, 'patch', `/organiser/events/${event.id}`, { showRemaining: true });
    expect((await card()).remainingTickets).toBe(40); // public types only, never capacity
    const free = await db('ticket_types').where({ event_id: event.id, name: 'General' }).first();
    const attendee = await signIn('attendee');
    await send(attendee, 'post', `/events/${event.id}/ticket-types/${free.id}/claim`, {});
    expect((await card()).remainingTickets).toBe(39);
    expect((await request(app).get(`/api/events/${event.id}`)).body.event.remainingTickets).toBe(
      39,
    );
  });

  it('stores a venue picked from OpenStreetMap search, and proxies the search for the organiser side only', async () => {
    venueSearch.search.mockResolvedValueOnce([
      {
        name: 'Synthetic Hall',
        address: 'Synthetic Road, Nairobi',
        lat: -1.28,
        lon: 36.82,
        osmRef: 'N123',
      },
    ]);
    const owner = await signIn('organiser');
    const found = await send(owner, 'get', '/organiser/venues/search?q=synthetic%20hall');
    expect(found.status).toBe(200);
    expect(found.body.attribution).toMatch(/OpenStreetMap/);
    const event = await createEvent(owner, {
      venue: 'Synthetic Hall',
      venueDetails: { address: 'Synthetic Road, Nairobi', lat: -1.28, lon: 36.82, osmRef: 'N123' },
    });
    expect(event.venueDetails).toEqual({
      address: 'Synthetic Road, Nairobi',
      lat: -1.28,
      lon: 36.82,
      osmRef: 'N123',
    });
    expect((await send(owner, 'get', '/organiser/venues/search?q=ab')).status).toBe(400);
    expect(
      (await send(await signIn('attendee'), 'get', '/organiser/venues/search?q=hall')).status,
    ).toBe(403);
    venueSearch.search.mockRejectedValueOnce(new Error('down'));
    expect((await send(owner, 'get', '/organiser/venues/search?q=anything')).status).toBe(503);
  });
});
