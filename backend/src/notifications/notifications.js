// FB-23 email notifications: templates, preferences and the background sender.
//
// Rows are queued in notification_outbox by the database (activity-log trigger) and by
// services, in the same transaction as what they describe; a unique dedupe key means a
// duplicate payment callback can never send a second email. This module renders and sends
// them asynchronously.
//
// Delivery: any SMTP server given by SMTP_URL (for example a self-hosted Mailpit for local
// testing). EventOS has NO free production delivery route today (a free relay would need a
// paid domain or a third-party service), so without SMTP_URL messages are marked
// 'not_configured' and nothing leaves the server. Emails never contain QR codes, ticket
// tokens, passwords or setup codes — they point people to EventOS instead.
import nodemailer from 'nodemailer';
import { z } from 'zod';

// Preference categories people can switch off. Account security emails cannot be disabled.
export const CATEGORIES = Object.freeze({
  messages: 'Messages from organisers, attendees and gate staff',
  tickets: 'Ticket purchases, transfers and changes',
  events: 'Your events: created, status changes and sales',
  alerts: 'Entrance load warnings',
  new_events: 'New events from organisers you follow or bought from',
  logins: 'Sign-ins by your team or to your staff account',
});

const CATEGORY_OF = {
  'ticket.purchased': 'tickets',
  'ticket.payment_refund_due': 'tickets',
  'ticket.received': 'tickets',
  'organiser.ticket_sold': 'events',
  'organiser.ticket_changed': 'events',
  'organiser.event_created': 'events',
  'organiser.event_status_changed': 'events',
  'organiser.event_started_automatically': 'events',
  'organiser.message': 'messages',
  'attendee.message': 'messages',
  'staff.message': 'messages',
  'admin.message': 'messages',
  'organiser.admin_message': 'messages',
  'organiser.top_pick_decided': 'events',
  'organiser.entrance_warning': 'alerts',
  'staff.entrance_warning': 'alerts',
  'attendee.new_event': 'new_events',
  'organiser.team_login': 'logins',
  'staff.login': 'logins',
  'account.created': null, // always sent
};

export const preferencesSchema = z.strictObject(
  Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, z.boolean().optional()])),
);

const eventTitleOf = async (knex, payload) =>
  payload.eventTitle ??
  (payload.eventId
    ? (await knex('events').where({ id: payload.eventId }).first('title'))?.title
    : null) ??
  'your event';

// Plain-text emails with no personal data beyond the recipient's own first name.
export async function render(knex, row, { appUrl }) {
  const p = row.payload;
  const title = await eventTitleOf(knex, p);
  const link = (path) => `${appUrl}${path}`;
  const t = {
    'account.created': [
      'Welcome to EventOS',
      `Your EventOS account is ready. Sign in at ${link('/login')}.`,
    ],
    'ticket.purchased': [
      `Your tickets for ${title}`,
      `Your payment was confirmed. Your tickets are in My tickets: ${link('/tickets')}. Show the QR code in EventOS at the entrance.`,
    ],
    'ticket.payment_refund_due': [
      `About your payment for ${title}`,
      `We received your M-Pesa payment, but couldn’t issue the tickets (for example, they sold out first). The organiser will refund you. Details: ${link('/tickets')}.`,
    ],
    'ticket.received': [
      `You’ve been given a ticket for ${title}`,
      `A ticket was transferred to your account. Find it in My tickets: ${link('/tickets')}.`,
    ],
    'organiser.ticket_sold': [
      `New ticket activity for ${title}`,
      `Tickets were taken for ${title}. See live activity: ${link('/organiser/events')}.`,
    ],
    'organiser.ticket_changed': [
      `Ticket change for ${title}`,
      `A ticket for ${title} was transferred, upgraded or issued. See live activity: ${link('/organiser/events')}.`,
    ],
    'organiser.event_created': [
      `Event created: ${title}`,
      `Your event “${title}” was saved as a draft. Publish it when you’re ready: ${link('/organiser/events')}.`,
    ],
    'organiser.event_status_changed': [
      `${title} is now ${p.to ?? 'updated'}`,
      `The status of “${title}” changed from ${p.from} to ${p.to}.`,
    ],
    'organiser.event_started_automatically': [
      `${title} has started`,
      `“${title}” reached its start time and is now Ongoing. Check-in is open.`,
    ],
    'organiser.message': [
      `New message about ${title}`,
      `${p.senderName ?? 'Someone'} sent you a message about “${title}”. Reply in EventOS: ${link('/messages')}.`,
    ],
    'attendee.message': [
      `The organiser replied about ${title}`,
      `${p.senderName ?? 'The organiser'} replied about “${title}”. Read it in EventOS: ${link('/messages')}.`,
    ],
    'staff.message': [
      `Message from the organiser team: ${title}`,
      `${p.senderName ?? 'The organiser team'} sent you a message. Read it in EventOS: ${link('/messages')}.`,
    ],
    'admin.message': [
      'New message from an organiser',
      `${p.senderName ?? 'An organiser'} sent the EventOS team a message. Reply in EventOS: ${link('/messages')}.`,
    ],
    'organiser.admin_message': [
      'Message from the EventOS team',
      `The EventOS team sent you a message. Read it in EventOS: ${link('/messages')}.`,
    ],
    'organiser.top_pick_decided': [
      p.accepted ? `${title} is now a Top Pick` : `Top Picks request for ${title}`,
      p.accepted
        ? `Good news: “${title}” was accepted into Top Picks and now appears on the EventOS home page.`
        : `Your request to feature “${title}” in Top Picks wasn’t accepted this time.${p.note ? ` Note from the team: ${p.note}` : ''}`,
    ],
    'organiser.entrance_warning': [
      `Entrance load warning: ${title}`,
      `${p.entrance} took a large share of arrivals in the last ${p.windowMinutes} minutes. Check entrance load: ${link('/organiser/events')}.`,
    ],
    'staff.entrance_warning': [
      `Entrance load warning at ${p.entrance}`,
      `${p.entrance} is busy. Check EventOS for suggestions: ${link('/gate')}.`,
    ],
    'attendee.new_event': [
      `New event: ${title}`,
      `An organiser you follow or bought from has a new event: ${link(`/events/${p.eventId}`)}.`,
    ],
    'organiser.team_login': [
      'A team member signed in',
      `A team member signed in to your EventOS organiser account. See live activity: ${link('/organiser/events')}.`,
    ],
    'staff.login': [
      'New sign-in to your staff account',
      'Your EventOS gate staff account was just signed in. If this wasn’t you, ask your organiser to reset your access.',
    ],
  }[row.kind];
  if (!t) return null;
  return {
    subject: t[0],
    text: `${t[1]}\n\n— EventOS (you can change which emails you get in your account settings)`,
  };
}

export function loadMailConfig(env = process.env) {
  const url = env.SMTP_URL?.trim();
  return {
    transport: url ? nodemailer.createTransport(url) : null,
    from: env.MAIL_FROM?.trim() || 'EventOS <no-reply@eventos.invalid>',
    appUrl: (env.FRONTEND_ORIGIN ?? 'http://localhost:5173').replace(/\/$/, ''),
  };
}

export function createNotificationSender({
  db,
  transport,
  from,
  appUrl,
  logger = console,
  batch = 20,
}) {
  let running = false;
  return Object.freeze({
    // Sends up to `batch` pending notifications. Returns the number processed.
    async flush() {
      if (running) return 0;
      running = true;
      try {
        const knex = db();
        const rows = await knex('notification_outbox as n')
          .join('users as u', 'u.id', 'n.recipient_id')
          .where('n.status', 'pending')
          .orderBy('n.id')
          .limit(batch)
          .select(
            'n.id',
            'n.kind',
            'n.payload',
            'n.attempts',
            'u.email',
            'u.is_active',
            'n.recipient_id',
          );
        for (const row of rows) {
          const category = CATEGORY_OF[row.kind];
          const pref =
            category &&
            (await knex('notification_preferences')
              .where({ user_id: row.recipient_id, kind: category })
              .first('enabled'));
          const mark = (fields) => knex('notification_outbox').where({ id: row.id }).update(fields);
          if (!row.is_active || pref?.enabled === false) {
            await mark({ status: 'skipped' });
            continue;
          }
          const message = await render(knex, row, { appUrl });
          if (!message) {
            await mark({ status: 'skipped', last_error: 'unknown_kind' });
            continue;
          }
          if (!transport) {
            await mark({ status: 'not_configured' });
            continue;
          }
          try {
            await transport.sendMail({
              from,
              to: row.email,
              subject: message.subject,
              text: message.text,
            });
            await mark({ status: 'sent', sent_at: knex.fn.now(), attempts: row.attempts + 1 });
          } catch (error) {
            const attempts = row.attempts + 1;
            await mark({
              status: attempts >= 5 ? 'failed' : 'pending',
              attempts,
              last_error: String(error?.code ?? error?.name ?? 'error').slice(0, 100),
            });
            logger.warn(
              `Notification ${row.id} not sent (${error?.code ?? error?.name ?? 'error'}).`,
            );
          }
        }
        return rows.length;
      } finally {
        running = false;
      }
    },
  });
}

export async function enqueue(trx, recipientId, kind, payload, dedupeKey) {
  await trx.raw('SELECT enqueue_notification(?, ?, ?::jsonb, ?)', [
    recipientId,
    kind,
    JSON.stringify(payload ?? {}),
    dedupeKey,
  ]);
}
