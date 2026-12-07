// FB-13 attendee ↔ organiser and FB-17 gate staff ↔ organiser conversations.
//
// Access (checked on every request; unrelated users get 404):
//   attendee   — a conversation about an event where they hold a ticket (current holder);
//   gate staff — while actively assigned to the event;
//   organiser side — the event's owner, or an active sub-organiser with messages.reply.
// Every message stores its ACTUAL sender, so the participant always sees which account on the
// organiser side wrote. Messages are append-only. Recipients are notified by email (outbox).
import { z } from 'zod';
import { HttpError } from '../http/errors.js';

export const messageSchema = z.strictObject({
  body: z
    .string()
    .trim()
    .min(1, { error: 'is required' })
    .max(2000, { error: 'must be at most 2,000 characters' }),
});

const PAGE = 100;

async function enqueue(trx, recipientId, kind, payload, dedupe) {
  await trx.raw('SELECT enqueue_notification(?, ?, ?::jsonb, ?)', [
    recipientId,
    kind,
    JSON.stringify(payload),
    dedupe,
  ]);
}

export function createMessagesService({ db }) {
  const toMessage = (row) => ({
    id: Number(row.id),
    body: row.body,
    sentAt: row.created_at.toISOString(),
    sender: { id: row.sender_id, name: row.sender_name, role: row.sender_role },
  });

  async function messagesOf(knex, conversationId, after) {
    const query = knex('messages as m')
      .join('users as u', 'u.id', 'm.sender_id')
      .where('m.conversation_id', conversationId)
      .orderBy('m.id', 'asc')
      .limit(PAGE)
      .select(
        'm.id',
        'm.body',
        'm.created_at',
        'm.sender_id',
        'm.sender_role',
        'u.full_name as sender_name',
      );
    if (after) query.where('m.id', '>', after);
    else {
      // Without `after`, the latest PAGE messages (oldest first).
      const latest = await knex('messages')
        .where({ conversation_id: conversationId })
        .max({ id: 'id' })
        .first();
      if (latest?.id) query.where('m.id', '>', Number(latest.id) - PAGE * 4);
    }
    return (await query).map(toMessage);
  }

  async function markRead(knex, conversationId, userId, messages) {
    const last = messages.at(-1)?.id;
    if (!last) return;
    await knex('conversation_reads')
      .insert({
        conversation_id: conversationId,
        user_id: userId,
        last_read_id: last,
        last_delivered_id: last,
      })
      .onConflict(['conversation_id', 'user_id'])
      .merge({
        last_read_id: knex.raw('GREATEST(conversation_reads.last_read_id, EXCLUDED.last_read_id)'),
        last_delivered_id: knex.raw(
          'GREATEST(conversation_reads.last_delivered_id, EXCLUDED.last_delivered_id)',
        ),
      });
  }

  // The organiser-side accounts to notify: the owner and active members with messages.reply.
  async function organiserSide(trx, eventId) {
    const event = await trx('events').where({ id: eventId }).first('organiser_id', 'title');
    const members = await trx('organiser_members')
      .where({ organiser_id: event.organiser_id })
      .whereNull('revoked_at')
      .whereRaw("'messages.reply' = ANY (permissions)")
      .pluck('member_id');
    return { event, recipients: [event.organiser_id, ...members] };
  }

  async function send(trx, { conversation, senderId, senderRole, body, fromOrganiserSide }) {
    // Attendee conversations close once the event is Completed (round 3, 2026-11-17).
    if (conversation.kind === 'attendee') {
      const event = await trx('events').where({ id: conversation.event_id }).first('status');
      if (event.status === 'completed') throw new HttpError(409, 'conversation_closed');
    }
    const [row] = await trx('messages')
      .insert({
        conversation_id: conversation.id,
        sender_id: senderId,
        sender_role: senderRole,
        body,
      })
      .returning(['id', 'body', 'created_at', 'sender_id', 'sender_role']);
    const sender = await trx('users').where({ id: senderId }).first('full_name');
    const { event, recipients } = await organiserSide(trx, conversation.event_id);
    const payload = {
      eventId: conversation.event_id,
      eventTitle: event.title,
      conversationKind: conversation.kind,
      senderName: sender.full_name,
    };
    const targets = fromOrganiserSide ? [conversation.participant_id] : recipients;
    for (const recipient of targets) {
      if (recipient === senderId) continue;
      const kind = fromOrganiserSide
        ? conversation.kind === 'staff'
          ? 'staff.message'
          : 'attendee.message'
        : 'organiser.message';
      await enqueue(trx, recipient, kind, payload, `message:${row.id}:${recipient}`);
    }
    await markRead(trx, conversation.id, senderId, [{ id: Number(row.id) }]);
    return toMessage({ ...row, sender_name: sender.full_name });
  }

  // ---- participant side (attendee or gate staff) ----------------------------------------

  async function participantAccess(knex, auth, eventId) {
    if (auth.role === 'attendee') {
      const holds = await knex('tickets')
        .where({ event_id: eventId, holder_id: auth.userId })
        .whereIn('status', ['valid', 'checked_in'])
        .first('id');
      if (!holds) throw new HttpError(404, 'not_found');
      return 'attendee';
    }
    if (auth.role === 'gate_staff') {
      const assigned = await knex('event_staff')
        .where({ event_id: eventId, staff_user_id: auth.userId })
        .whereNull('revoked_at')
        .first('id');
      if (!assigned) throw new HttpError(404, 'not_found');
      return 'staff';
    }
    throw new HttpError(403, 'forbidden');
  }

  return Object.freeze({
    async participantThread(auth, eventId, { after } = {}) {
      const knex = db();
      const kind = await participantAccess(knex, auth, eventId);
      const conversation = await knex('conversations')
        .where({ event_id: eventId, kind, participant_id: auth.userId })
        .first();
      if (!conversation) return { conversationId: null, messages: [] };
      const messages = await messagesOf(knex, conversation.id, after);
      await markRead(knex, conversation.id, auth.userId, messages);
      return { conversationId: conversation.id, messages };
    },

    async participantSend(auth, eventId, body) {
      return db().transaction(async (trx) => {
        const kind = await participantAccess(trx, auth, eventId);
        await trx('conversations')
          .insert({ event_id: eventId, kind, participant_id: auth.userId })
          .onConflict(['event_id', 'kind', 'participant_id'])
          .ignore();
        const conversation = await trx('conversations')
          .where({ event_id: eventId, kind, participant_id: auth.userId })
          .forUpdate()
          .first();
        return send(trx, {
          conversation,
          senderId: auth.userId,
          senderRole: auth.role,
          body,
          fromOrganiserSide: false,
        });
      });
    },

    // The attendee's conversations, newest first (inbox).
    async participantInbox(auth) {
      const rows = await db()('conversations as c')
        .join('events as e', 'e.id', 'c.event_id')
        .leftJoin('conversation_reads as r', function joinReads() {
          this.on('r.conversation_id', 'c.id').andOn('r.user_id', db().raw('?', [auth.userId]));
        })
        .where('c.participant_id', auth.userId)
        .orderBy('c.last_message_at', 'desc')
        .select(
          'c.id',
          'c.event_id',
          'c.kind',
          'c.last_message_at',
          'e.title',
          db().raw(
            '(SELECT count(*) FROM messages m WHERE m.conversation_id = c.id AND m.id > COALESCE(r.last_read_id, 0) AND m.sender_id <> ?)::int AS unread',
            [auth.userId],
          ),
        );
      return rows.map((r) => ({
        id: r.id,
        event: { id: r.event_id, title: r.title },
        kind: r.kind,
        lastMessageAt: r.last_message_at.toISOString(),
        unread: r.unread,
      }));
    },

    // ---- organiser side ------------------------------------------------------------------

    // One event's conversations, or (eventId omitted) every conversation on the organiser's
    // events: the organiser-wide inbox behind the header's Messages tab.
    async organiserList(org, eventId) {
      const knex = db();
      const query = knex('conversations as c')
        .join('events as e', 'e.id', 'c.event_id')
        .join('users as u', 'u.id', 'c.participant_id')
        .leftJoin('conversation_reads as r', function joinReads() {
          this.on('r.conversation_id', 'c.id').andOn('r.user_id', knex.raw('?', [org.actorId]));
        })
        .where('e.organiser_id', org.organiserId)
        .orderBy('c.last_message_at', 'desc')
        .limit(200)
        .select(
          'c.id',
          'c.kind',
          'c.last_message_at',
          'e.id as event_id',
          'e.title as event_title',
          'u.full_name',
          knex.raw(
            `(SELECT count(*) FROM messages m WHERE m.conversation_id = c.id
               AND m.id > COALESCE(r.last_read_id, 0)
               AND m.sender_role IN ('attendee', 'gate_staff'))::int AS unread`,
          ),
          knex.raw(
            '(SELECT body FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_body',
          ),
        );
      if (eventId) query.where('c.event_id', eventId);
      const rows = await query;
      return rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        event: { id: r.event_id, title: r.event_title },
        participantName: r.full_name,
        lastMessageAt: r.last_message_at.toISOString(),
        lastMessage: r.last_body ? r.last_body.slice(0, 120) : '',
        unread: r.unread,
      }));
    },

    async organiserThread(org, eventId, conversationId, { after } = {}) {
      const knex = db();
      const conversation = await knex('conversations')
        .where({ id: conversationId, event_id: eventId })
        .first();
      if (!conversation) throw new HttpError(404, 'not_found');
      const participant = await knex('users')
        .where({ id: conversation.participant_id })
        .first('full_name');
      const messages = await messagesOf(knex, conversationId, after);
      await markRead(knex, conversationId, org.actorId, messages);
      return {
        conversation: {
          id: conversation.id,
          kind: conversation.kind,
          participantName: participant.full_name,
        },
        messages,
      };
    },

    async organiserSend(org, eventId, conversationId, body) {
      return db().transaction(async (trx) => {
        const conversation = await trx('conversations')
          .where({ id: conversationId, event_id: eventId })
          .forUpdate()
          .first();
        if (!conversation) throw new HttpError(404, 'not_found');
        return send(trx, {
          conversation,
          senderId: org.actorId,
          senderRole: org.actorRole,
          body,
          fromOrganiserSide: true,
        });
      });
    },
  });
}
