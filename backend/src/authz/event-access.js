// Event-level authorisation (SEC-05, ACC-02, ACC-03, ST-02; FB-14 sub-organisers). Use on
// every route with an :eventId parameter, after the role guard these include:
//
//   router.get('/events/:eventId', ...requireEventOrganiser(db, 'events.edit'), handler)
//   router.post('/events/:eventId/check-ins', ...requireEventStaff(db), handler)
//
// "Organiser side" means the owning organiser or one of their active sub-organisers. A
// sub-organiser acts for the owner: req.org.organiserId is always the OWNER (the identity
// stored in ownership columns), req.org.actorId the account that is actually signed in (the
// one written to the activity log). The permission argument is one of MEMBER_PERMISSIONS, or
// 'owner' for owner-only operations — the default, so a route never becomes reachable by a
// sub-organiser by accident.
//
// A request for an event the caller may not access gets 404, whether the event exists or
// not, so other organisers' events are never revealed. A sub-organiser without the needed
// permission gets 403 (the event is theirs to know about). On success the guard attaches
// req.event = { id, organiserId, status } (and req.staffAssignmentId for staff). Handlers
// must then scope every query for the event's resources by req.event.id, never by an id
// taken from the request body.
import { z } from 'zod';
import { requireRole } from './require-auth.js';
import { HttpError } from '../http/errors.js';
import { MEMBER_PERMISSIONS } from './permissions.js';

export { MEMBER_PERMISSIONS };
export const ORGANISER_SIDE_ROLES = ['organiser', 'sub_organiser'];

const eventIdSchema = z.uuid();

function eventIdFrom(req) {
  const parsed = eventIdSchema.safeParse(req.params.eventId);
  if (!parsed.success) throw new HttpError(404, 'not_found');
  return parsed.data;
}

const toEvent = (row) => ({ id: row.id, organiserId: row.organiser_id, status: row.status });

// { organiserId, actorId, actorRole, isOwner, permissions } for the signed-in organiser-side
// account, or null (a sub-organiser whose grant was revoked has no organiser context).
export async function loadOrganiserContext(db, auth) {
  if (!auth) return null;
  if (auth.role === 'organiser') {
    return {
      organiserId: auth.userId,
      actorId: auth.userId,
      actorRole: 'organiser',
      isOwner: true,
      permissions: [...MEMBER_PERMISSIONS],
    };
  }
  if (auth.role !== 'sub_organiser') return null;
  const grant = await db()('organiser_members')
    .where({ member_id: auth.userId })
    .whereNull('revoked_at')
    .first('organiser_id', 'permissions');
  if (!grant) return null;
  return {
    organiserId: grant.organiser_id,
    actorId: auth.userId,
    actorRole: 'sub_organiser',
    isOwner: false,
    permissions: grant.permissions,
  };
}

// `permission` null: any organiser-side account; 'owner': the owner only.
export function hasPermission(org, permission) {
  if (!org) return false;
  if (org.isOwner || permission === null) return true;
  return permission !== 'owner' && permission !== null && org.permissions.includes(permission);
}

// The signed-in account is on an organiser's side and holds `permission`.
export function requireOrganiserSide(db, permission = 'owner') {
  return [
    requireRole(...ORGANISER_SIDE_ROLES),
    async (req, _res, next) => {
      const org = await loadOrganiserContext(db, req.auth);
      if (!org) throw new HttpError(403, 'forbidden');
      if (!hasPermission(org, permission)) {
        throw new HttpError(403, permission === 'owner' ? 'owner_only' : 'permission_denied');
      }
      req.org = org;
      next();
    },
  ];
}

// The event belongs to the signed-in account's organiser, and the account holds `permission`.
export function requireEventOrganiser(db, permission = 'owner') {
  return [
    requireRole(...ORGANISER_SIDE_ROLES),
    async (req, _res, next) => {
      const org = req.org ?? (await loadOrganiserContext(db, req.auth));
      if (!org) throw new HttpError(404, 'not_found');
      const row = await db()('events')
        .where({ id: eventIdFrom(req), organiser_id: org.organiserId })
        .first('id', 'organiser_id', 'status');
      if (!row) throw new HttpError(404, 'not_found');
      if (!hasPermission(org, permission)) {
        throw new HttpError(403, permission === 'owner' ? 'owner_only' : 'permission_denied');
      }
      req.org = org;
      req.event = toEvent(row);
      next();
    },
  ];
}

// The signed-in gate staff member has an active (unrevoked) assignment to the event.
// Checked on every request, so revoking an assignment takes effect immediately.
export function requireEventStaff(db) {
  return [
    requireRole('gate_staff'),
    async (req, _res, next) => {
      const row = await db()('event_staff as s')
        .join('events as e', 'e.id', 's.event_id')
        .where({ 's.event_id': eventIdFrom(req), 's.staff_user_id': req.auth.userId })
        .whereNull('s.revoked_at')
        .first('e.id', 'e.organiser_id', 'e.status', 's.id as assignment_id');
      if (!row) throw new HttpError(404, 'not_found');
      req.event = toEvent(row);
      req.staffAssignmentId = row.assignment_id;
      next();
    },
  ];
}
