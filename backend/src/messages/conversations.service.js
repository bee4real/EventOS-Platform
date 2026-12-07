// One inbox for every role (demo-feedback round 3, 2026-11-17). Conversation kinds:
//   attendee — a ticket holder ↔ the event's organiser team (FB-13)
//   staff    — an assigned gate staff member ↔ the event's organiser team (FB-17)
//   admin    — an organiser (owner) ↔ the EventOS administrators (no event)
//
// Who sees a conversation (checked on every request; anyone else gets 404):
//   its participant (the attendee, staff member or organiser of an 'admin' conversation);
//   for attendee/staff kinds, the event's organiser side (owner, or a sub-organiser with
//   messages.reply); for the admin kind, every administrator.
// Attendee conversations close (read-only, both sides) once the event is Completed.
//
// Ticks: "sent" once stored; "delivered" once the other side's app has fetched its inbox or
// the thread (conversation_reads.last_delivered_id); "seen" once the other side opened the
// thread (last_read_id). On the organiser and admin side, any member counts.
import { z } from 'zod';
import { hasPermission, loadOrganiserContext } from '../authz/event-access.js';
import { HttpError } from '../http/errors.js';

const PAGE = 100;
const ORGANISER_SIDE = new Set(['organiser', 'sub_organiser']);

export const startConversationSchema = z.union([
  z.strictObject({ eventId: z.uuid() }),
  z.strictObject({ withAdmins: z.literal(true) }),
  z.strictObject({ organiserId: z.uuid() }),
]);

async function enqueue(trx, recipientId, kind, payload, dedupe) {
  await trx.raw('SELECT enqueue_notification(?, ?, ?::jsonb, ?)', [
    recipientId,
    kind,
    JSON.stringify(payload),
    dedupe,
  ]);
}

const statusOf = (id, other) =>
  id <= other.read ? 'seen' : id <= other.delivered ? 'delivered' : 'sent';

export function createConversationsService({ db }) {
  // The viewer's relationship to a conversation, or null when they may not see it.
  async function accessTo(knex, auth, conversation) {
    if (!conversation) return null;
    const event = conversation.event_id
      ? await knex('events').where({ id: conversation.event_id }).first('organiser_id', 'status')
      : null;
    const closed = conversation.kind === 'attendee' && event?.status === 'completed';
    if (conversation.participant_id === auth.userId) {
      if (conversation.kind === 'attendee') {
        const holds = await knex('tickets')
          .where({ event_id: conversation.event_id, holder_id: auth.userId })
          .whereIn('status', ['valid', 'checked_in'])
          .first('id');
        if (!holds) return null;
      } else if (conversation.kind === 'staff') {
        const assigned = await knex('event_staff')
          .where({ event_id: conversation.event_id, staff_user_id: auth.userId })
          .whereNull('revoked_at')
          .first('id');
        if (!assigned) return null;
      }
      return { side: 'participant', closed };
    }
    if (conversation.kind === 'admin') return auth.role === 'admin' ? { side: 'admin' } : null;
    if (!ORGANISER_SIDE.has(auth.role)) return null;
    const org = await loadOrganiserContext(() => knex, auth);
    if (!org || org.organiserId !== event.organiser_id) return null;
    if (!hasPermission(org, 'messages.reply')) return null;
    return { side: 'organiser', closed, org };
  }

  async function load(knex, auth, conversationId) {
    const conversation = await knex('conversations').where({ id: conversationId }).first();
    const access = await accessTo(knex, auth, conversation);
    if (!access) throw new HttpError(404, 'not_found');
    return { conversation, access };
  }

  // How far the OTHER side has fetched and read (any member of that side counts).
  async function otherSide(knex, conversation, access) {
    const query = knex('conversation_reads').where({ conversation_id: conversation.id });
    if (access.side === 'participant') query.whereNot({ user_id: conversation.participant_id });
    else query.where({ user_id: conversation.participant_id });
    const row = await query.max({ read: 'last_read_id', delivered: 'last_delivered_id' }).first();
    return { read: Number(row?.read ?? 0), delivered: Number(row?.delivered ?? 0) };
  }

  async function advance(knex, conversationId, userId, { read, delivered }) {
    const at = Math.max(read ?? 0, delivered ?? 0);
    if (!at) return;
    await knex('conversation_reads')
      .insert({
        conversation_id: conversationId,
        user_id: userId,
        last_read_id: read ?? 0,
        last_delivered_id: at,
      })
      .onConflict(['conversation_id', 'user_id'])
      .merge({
        last_read_id: knex.raw('GREATEST(conversation_reads.last_read_id, EXCLUDED.last_read_id)'),
        last_delivered_id: knex.raw(
          'GREATEST(conversation_reads.last_delivered_id, EXCLUDED.last_delivered_id, EXCLUDED.last_read_id)',
        ),
      });
  }

  // Who the viewer is talking to, as a name and a short label.
  function counterpart(row, auth) {
    if (row.participant_id === auth.userId) {
      if (row.kind === 'admin') return { name: 'EventOS team', label: 'Administrators' };
      return {
        name: row.organiser_name ?? 'The organiser',
        label: row.kind === 'staff' ? 'Organiser team' : 'Organiser',
      };
    }
    if (row.kind === 'admin') {
      return { name: row.organiser_name ?? row.participant_name, label: row.participant_name };
    }
    return {
      name: row.participant_name,
      label: row.kind === 'staff' ? 'Gate staff' : 'Ticket holder',
    };
  }

  // The viewer's conversations (newest first), with unread counts and the last message.
  async function inbox(auth) {
    const knex = db();
    const query = knex('conversations as c')
      .leftJoin('events as e', 'e.id', 'c.event_id')
      .join('users as p', 'p.id', 'c.participant_id')
      .leftJoin('organiser_profiles as op', function joinProfile() {
        this.on('op.organiser_id', knex.raw('COALESCE(e.organiser_id, c.participant_id)'));
      })
      .leftJoin('users as ou', 'ou.id', knex.raw('COALESCE(e.organiser_id, c.participant_id)'))
      .leftJoin('conversation_reads as r', function joinReads() {
        this.on('r.conversation_id', 'c.id').andOn('r.user_id', knex.raw('?', [auth.userId]));
      })
      .orderBy('c.last_message_at', 'desc')
      .limit(200)
      .select(
        'c.id',
        'c.kind',
        'c.participant_id',
        'c.last_message_at',
        'e.id as event_id',
        'e.title as event_title',
        'e.status as event_status',
        'p.full_name as participant_name',
        knex.raw('COALESCE(op.display_name, ou.full_name) AS organiser_name'),
        knex.raw(
          `(SELECT count(*) FROM messages m WHERE m.conversation_id = c.id
             AND m.id > COALESCE(r.last_read_id, 0)
             AND (CASE WHEN c.participant_id = ? THEN m.sender_id <> c.participant_id
                       ELSE m.sender_id = c.participant_id END))::int AS unread`,
          [auth.userId],
        ),
        knex.raw(
          `(SELECT row_to_json(x) FROM (SELECT m.id, m.body, m.created_at, m.sender_id
              FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) x) AS last`,
        ),
      );

    if (auth.role === 'attendee')
      query.where({ 'c.participant_id': auth.userId, 'c.kind': 'attendee' });
    else if (auth.role === 'gate_staff') {
      query.where({ 'c.participant_id': auth.userId, 'c.kind': 'staff' });
    } else if (auth.role === 'admin') query.where('c.kind', 'admin');
    else if (ORGANISER_SIDE.has(auth.role)) {
      const org = await loadOrganiserContext(db, auth);
      if (!org) throw new HttpError(403, 'forbidden');
      const canReply = hasPermission(org, 'messages.reply');
      if (!canReply && !org.isOwner) throw new HttpError(403, 'permission_denied');
      query.where((q) => {
        if (canReply) {
          q.where((w) =>
            w.whereIn('c.kind', ['attendee', 'staff']).where('e.organiser_id', org.organiserId),
          );
        }
        if (org.isOwner)
          q.orWhere((w) => w.where({ 'c.kind': 'admin', 'c.participant_id': auth.userId }));
      });
    } else throw new HttpError(403, 'forbidden');

    const rows = await query;
    // Fetching the inbox delivers everything in it to this account.
    for (const row of rows) {
      if (row.last) await advance(knex, row.id, auth.userId, { delivered: Number(row.last.id) });
    }
    const results = [];
    for (const row of rows) {
      const mineSide =
        row.participant_id === auth.userId
          ? row.last?.sender_id === auth.userId
          : row.last && row.last.sender_id !== row.participant_id;
      let status = null;
      if (row.last && mineSide) {
        const access = { side: row.participant_id === auth.userId ? 'participant' : 'other' };
        status = statusOf(Number(row.last.id), await otherSide(knex, row, access));
      }
      results.push({
        id: row.id,
        kind: row.kind,
        event: row.event_id ? { id: row.event_id, title: row.event_title } : null,
        with: counterpart(row, auth),
        closed: row.kind === 'attendee' && row.event_status === 'completed',
        lastMessageAt: row.last_message_at.toISOString(),
        lastMessage: row.last
          ? {
              body: row.last.body.slice(0, 140),
              fromMe: Boolean(mineSide),
              status,
            }
          : null,
        unread: row.unread,
      });
    }
    return results;
  }

  async function thread(auth, conversationId, { after } = {}) {
    const knex = db();
    const { conversation, access } = await load(knex, auth, conversationId);
    const query = knex('messages as m')
      .join('users as u', 'u.id', 'm.sender_id')
      .where('m.conversation_id', conversationId)
      .orderBy('m.id', 'asc')
      .limit(PAGE)
      .select('m.id', 'm.body', 'm.created_at', 'm.sender_id', 'm.sender_role', 'u.full_name');
    if (after) query.where('m.id', '>', after);
    else {
      const latest = await knex('messages')
        .where({ conversation_id: conversationId })
        .max({ id: 'id' })
        .first();
      if (latest?.id) query.where('m.id', '>', Number(latest.id) - PAGE);
    }
    const rows = await query;
    const lastId = rows.length ? Number(rows.at(-1).id) : 0;
    await advance(knex, conversationId, auth.userId, { read: lastId });
    const other = await otherSide(knex, conversation, access);
    const fromMySide = (row) =>
      access.side === 'participant'
        ? row.sender_id === auth.userId
        : row.sender_id !== conversation.participant_id;
    const [row] = await knex('conversations as c')
      .leftJoin('events as e', 'e.id', 'c.event_id')
      .join('users as p', 'p.id', 'c.participant_id')
      .leftJoin('organiser_profiles as op', function joinProfile() {
        this.on('op.organiser_id', knex.raw('COALESCE(e.organiser_id, c.participant_id)'));
      })
      .leftJoin('users as ou', 'ou.id', knex.raw('COALESCE(e.organiser_id, c.participant_id)'))
      .where('c.id', conversationId)
      .select(
        'c.kind',
        'c.participant_id',
        'e.id as event_id',
        'e.title as event_title',
        'p.full_name as participant_name',
        knex.raw('COALESCE(op.display_name, ou.full_name) AS organiser_name'),
      );
    return {
      conversation: {
        id: conversationId,
        kind: conversation.kind,
        event: row.event_id ? { id: row.event_id, title: row.event_title } : null,
        with: counterpart(row, auth),
        closed: Boolean(access.closed),
      },
      messages: rows.map((m) => {
        const mine = fromMySide(m);
        return {
          id: Number(m.id),
          body: m.body,
          sentAt: m.created_at.toISOString(),
          sender: { id: m.sender_id, name: m.full_name, role: m.sender_role },
          mine,
          status: mine ? statusOf(Number(m.id), other) : null,
        };
      }),
    };
  }

  async function notify(trx, conversation, senderId, messageId) {
    const sender = await trx('users').where({ id: senderId }).first('full_name');
    const event = conversation.event_id
      ? await trx('events').where({ id: conversation.event_id }).first('organiser_id', 'title')
      : null;
    const payload = {
      eventId: conversation.event_id,
      eventTitle: event?.title ?? null,
      conversationKind: conversation.kind,
      senderName: sender.full_name,
    };
    let targets;
    let kind;
    if (senderId !== conversation.participant_id) {
      targets = [conversation.participant_id];
      kind = {
        attendee: 'attendee.message',
        staff: 'staff.message',
        admin: 'organiser.admin_message',
      }[conversation.kind];
    } else if (conversation.kind === 'admin') {
      targets = await trx('users').where({ role: 'admin', is_active: true }).pluck('id');
      kind = 'admin.message';
    } else {
      const members = await trx('organiser_members')
        .where({ organiser_id: event.organiser_id })
        .whereNull('revoked_at')
        .whereRaw("'messages.reply' = ANY (permissions)")
        .pluck('member_id');
      targets = [event.organiser_id, ...members];
      kind = 'organiser.message';
    }
    for (const recipient of targets) {
      if (recipient === senderId) continue;
      await enqueue(trx, recipient, kind, payload, `message:${messageId}:${recipient}`);
    }
  }

  async function sendIn(trx, auth, conversation, access, body) {
    if (access.closed) throw new HttpError(409, 'conversation_closed');
    const [row] = await trx('messages')
      .insert({
        conversation_id: conversation.id,
        sender_id: auth.userId,
        sender_role: auth.role,
        body,
      })
      .returning(['id', 'body', 'created_at', 'sender_id', 'sender_role']);
    await notify(trx, conversation, auth.userId, row.id);
    await advance(trx, conversation.id, auth.userId, { read: Number(row.id) });
    const sender = await trx('users').where({ id: auth.userId }).first('full_name');
    return {
      id: Number(row.id),
      body: row.body,
      sentAt: row.created_at.toISOString(),
      sender: { id: row.sender_id, name: sender.full_name, role: row.sender_role },
      mine: true,
      status: 'sent',
    };
  }

  async function send(auth, conversationId, body) {
    return db().transaction(async (trx) => {
      const conversation = await trx('conversations')
        .where({ id: conversationId })
        .forUpdate()
        .first();
      const access = await accessTo(trx, auth, conversation);
      if (!access) throw new HttpError(404, 'not_found');
      return sendIn(trx, auth, conversation, access, body);
    });
  }

  // Opens (or finds) the viewer's conversation: an attendee or staff member about an event,
  // an organiser with the administrators, or an administrator with an organiser.
  async function start(auth, input) {
    return db().transaction(async (trx) => {
      let key;
      if ('eventId' in input) {
        const kind = { attendee: 'attendee', gate_staff: 'staff' }[auth.role];
        if (!kind) throw new HttpError(403, 'forbidden');
        key = { event_id: input.eventId, kind, participant_id: auth.userId };
      } else if ('withAdmins' in input) {
        if (auth.role !== 'organiser') throw new HttpError(403, 'owner_only');
        key = { event_id: null, kind: 'admin', participant_id: auth.userId };
      } else {
        if (auth.role !== 'admin') throw new HttpError(403, 'forbidden');
        const organiser = await trx('users')
          .where({ id: input.organiserId, role: 'organiser' })
          .first('id');
        if (!organiser) throw new HttpError(404, 'not_found');
        key = { event_id: null, kind: 'admin', participant_id: organiser.id };
      }
      let conversation = await trx('conversations').where(key).first();
      if (!conversation) {
        // Check access before creating, so nobody can create a conversation they can't see.
        const probe = { ...key, id: null };
        if (!(await accessTo(trx, auth, probe))) throw new HttpError(404, 'not_found');
        // A concurrent start may have created it: then use that one.
        await trx.raw('SAVEPOINT start_conversation');
        try {
          [conversation] = await trx('conversations').insert(key).returning('*');
          await trx.raw('RELEASE SAVEPOINT start_conversation');
        } catch (error) {
          if (error?.code !== '23505') throw error;
          await trx.raw('ROLLBACK TO SAVEPOINT start_conversation');
          conversation = await trx('conversations').where(key).first();
        }
      } else if (!(await accessTo(trx, auth, conversation))) {
        throw new HttpError(404, 'not_found');
      }
      return { id: conversation.id };
    });
  }

  return Object.freeze({ inbox, thread, send, start });
}
