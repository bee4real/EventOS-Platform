// FB-15: a short sentence for each activity-log action.
import { formatKes } from '@/lib/money.js';

const SCAN_OUTCOMES = {
  invalid_token: 'not a valid ticket',
  wrong_event: 'ticket for another event',
  already_used: 'already used',
  ticket_cancelled: 'cancelled ticket',
  event_not_open: 'event not open',
};

// A sentence for each action. Unknown actions fall back to their code, never hidden.
export function describeActivity(entry) {
  const d = entry.details ?? {};
  switch (entry.action) {
    case 'account.login':
      return 'signed in';
    case 'account.profile_updated':
      return 'updated the public profile';
    case 'account.avatar_updated':
      return 'changed the profile picture';
    case 'account.cover_updated':
      return 'changed the cover image';
    case 'team.member_added':
      return `added team member ${d.memberName ?? ''}`.trim();
    case 'team.permissions_changed':
      return `changed ${d.memberName ?? 'a team member'}’s permissions`;
    case 'team.member_revoked':
      return `removed ${d.memberName ?? 'a team member'}’s access`;
    case 'team.member_reinstated':
      return `restored ${d.memberName ?? 'a team member'}’s access`;
    case 'event.created':
      return 'created the event';
    case 'event.updated':
      return `edited ${d.fields?.length ? d.fields.join(', ') : 'the event'}`;
    case 'event.status_changed':
      return `changed the status from ${d.from} to ${d.to}`;
    case 'event.image_added':
      return 'added a photo';
    case 'event.image_removed':
      return 'removed a photo';
    case 'event.main_image_changed':
      return 'changed the main photo';
    case 'staff.assigned':
      return `assigned ${d.staffName ?? 'a gate staff member'} to the gate`;
    case 'staff.revoked':
      return `removed ${d.staffName ?? 'a gate staff member'} from the gate`;
    case 'tickets.complimentary_issued':
      return `issued ${d.quantity} complimentary ticket${d.quantity === 1 ? '' : 's'} to ${d.recipientEmail}`;
    case 'ticket.claimed':
      return 'claimed a free ticket';
    case 'ticket.admitted':
      return `admitted a guest at ${d.entrance}`;
    case 'scan.rejected':
      return `rejected a scan at ${d.entrance} (${SCAN_OUTCOMES[d.outcome] ?? d.outcome})`;
    case 'payment.succeeded':
      return `paid ${formatKes(d.amountKes)} for ${d.quantity} ticket${d.quantity === 1 ? '' : 's'}${d.refundDue ? ' (refund due)' : ''}`;
    case 'payment.failed':
    case 'payment.cancelled':
    case 'payment.timed_out':
      return `M-Pesa payment ${entry.action.split('.')[1].replace('_', ' ')}`;
    default:
      return entry.action;
  }
}
