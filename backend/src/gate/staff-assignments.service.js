// Organiser-managed gate-staff assignments (FR-03, ACC-03, SEC-05; Stage 11 D1, D5).
// The database keeps the full history in event_staff: a new row per assignment, at most
// one active row per event and staff member, never deleted, revoked exactly once, and only
// by the event's own organiser (event_staff_guard + foreign keys).
import { logActivity, orgActor } from '../activity/activity.service.js';
import { HttpError } from '../http/errors.js';

const UNIQUE_VIOLATION = '23505';
// Staff can be assigned while the event can still happen.
const ASSIGNABLE_STATUSES = new Set(['draft', 'published', 'ongoing']);

const toAssignmentDto = (row) => ({
  id: row.id,
  staff: {
    id: row.staff_user_id,
    fullName: row.full_name,
    email: row.email,
    setupComplete: row.setup_complete,
    isActive: row.is_active,
  },
  assignedAt: row.assigned_at.toISOString(),
  revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
  active: row.revoked_at === null,
});

export function createStaffAssignmentsService({ db, auth }) {
  const assignmentRows = (knex) =>
    knex('event_staff as s')
      .join('users as u', 'u.id', 's.staff_user_id')
      .select(
        's.id',
        's.staff_user_id',
        's.assigned_at',
        's.revoked_at',
        'u.full_name',
        'u.email',
        'u.is_active',
        knex.raw(
          `EXISTS (SELECT 1 FROM account_setup_codes c
                    WHERE c.user_id = u.id AND c.used_at IS NOT NULL) AS setup_complete`,
        ),
      );

  return Object.freeze({
    // `eventId` must already be authorised (requireEventOrganiser). Active first, then
    // history, newest first.
    async list(eventId) {
      const rows = await assignmentRows(db())
        .where('s.event_id', eventId)
        .orderByRaw('(s.revoked_at IS NULL) DESC, s.assigned_at DESC');
      return rows.map(toAssignmentDto);
    },

    // D5: any active gate-staff account, found by email, including accounts awaiting setup
    // (they can scan once setup is complete).
    // `org` is req.org (event-access.js): the owner is stored, the acting account logged.
    async assign(eventId, org, email) {
      try {
        return await db().transaction(async (trx) => {
          const event = await trx('events').where({ id: eventId }).forShare().first('status');
          if (!ASSIGNABLE_STATUSES.has(event.status)) {
            throw new HttpError(409, 'event_not_assignable');
          }
          // FOR SHARE on the staff account (Stage 14 phase 2): serialises with recovery-code
          // issuance and redemption, which lock the same row FOR UPDATE, so R1 cannot be
          // bypassed by a concurrent assignment. Lock order: event (share) -> staff user (share).
          const staff = await trx('users')
            .whereRaw('lower(email) = ?', [email])
            .andWhere({ role: 'gate_staff', is_active: true })
            .forShare()
            .first('id');
          if (!staff) throw new HttpError(404, 'staff_not_found');
          const [row] = await trx('event_staff')
            .insert({ event_id: eventId, staff_user_id: staff.id, assigned_by: org.organiserId })
            .returning('id');
          const assignment = await assignmentRows(trx).where('s.id', row.id).first();
          await logActivity(trx, {
            ...orgActor(org),
            eventId,
            action: 'staff.assigned',
            details: { staffId: staff.id, staffName: assignment.full_name },
          });
          return toAssignmentDto(assignment);
        });
      } catch (error) {
        if (error?.code === UNIQUE_VIOLATION && error.constraint === 'event_staff_one_active_key') {
          throw new HttpError(409, 'already_assigned');
        }
        throw error;
      }
    },

    // ACC-03 / D1: revoking ends the staff member's access to this event AND every one of
    // their sessions, in the same transaction, so the change takes effect at once.
    async revoke(eventId, org, assignmentId) {
      return db().transaction(async (trx) => {
        const current = await trx('event_staff')
          .where({ id: assignmentId, event_id: eventId })
          .forUpdate()
          .first('staff_user_id', 'revoked_at');
        if (!current) throw new HttpError(404, 'not_found');
        if (current.revoked_at) throw new HttpError(409, 'assignment_already_revoked');
        await trx('event_staff')
          .where({ id: assignmentId })
          .update({ revoked_by: org.organiserId }); // the guard trigger sets revoked_at
        const sessionsEnded = await auth.revokeAllSessions(current.staff_user_id, { trx });
        const row = await assignmentRows(trx).where('s.id', assignmentId).first();
        await logActivity(trx, {
          ...orgActor(org),
          eventId,
          action: 'staff.revoked',
          details: { staffId: current.staff_user_id, staffName: row.full_name },
        });
        return { assignment: toAssignmentDto(row), sessionsEnded };
      });
    },

    // The signed-in staff member's active assignments.
    async eventsForStaff(staffId) {
      const rows = await db()('event_staff as s')
        .join('events as e', 'e.id', 's.event_id')
        .where({ 's.staff_user_id': staffId })
        .whereNull('s.revoked_at')
        .orderBy('e.starts_at', 'asc')
        .select(
          'e.id',
          'e.title',
          'e.venue',
          'e.starts_at',
          'e.ends_at',
          'e.status',
          's.assigned_at',
        );
      return rows.map((r) => ({
        id: r.id,
        title: r.title,
        venue: r.venue,
        startsAt: r.starts_at.toISOString(),
        endsAt: r.ends_at ? r.ends_at.toISOString() : null,
        status: r.status,
        scanningOpen: r.status === 'published' || r.status === 'ongoing',
        assignedAt: r.assigned_at.toISOString(),
      }));
    },
  });
}
