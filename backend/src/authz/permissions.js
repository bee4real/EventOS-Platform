// Permissions an organiser can grant a sub-organiser (FB-14). Kept identical to the list
// frozen in migration 013 (its CHECK constraint), which a unit test asserts. Owner-only
// operations — creating or cancelling events, managing the team, the public profile and
// account security settings — are deliberately not grantable.
export const MEMBER_PERMISSIONS = Object.freeze([
  'events.edit',
  'events.status',
  'tickets.complimentary',
  'tickets.manage',
  'staff.manage',
  'analytics.view',
  'messages.reply',
]);
