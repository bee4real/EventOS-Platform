// FB-14: an organiser's sub-organiser accounts. Owner-only: routes use
// requireOrganiserSide(db, 'owner'). A sub-organiser account is created by its organiser,
// activated with a one-time setup code (like gate staff), and can be revoked (every session
// ends at once) and later granted access again. Every change is in the activity log.
import { logActivity, orgActor } from '../activity/activity.service.js';
import { HttpError } from '../http/errors.js';
import { createStaffService } from '../users/staff.service.js';

const toMember = (row) => ({
  id: row.member_id,
  email: row.email,
  fullName: row.full_name,
  permissions: row.revoked_at ? [] : row.permissions,
  active: !row.revoked_at,
  setupComplete: row.setup_complete,
  grantedAt: row.granted_at.toISOString(),
  revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
});

export function createTeamService({ db, auth }) {
  const staff = createStaffService();

  // The latest grant of each member account belonging to this organiser.
  const membersQuery = (knex, organiserId) =>
    knex('organiser_members as m')
      .join('users as u', 'u.id', 'm.member_id')
      .where('m.organiser_id', organiserId)
      .distinctOn('m.member_id')
      .orderBy([{ column: 'm.member_id' }, { column: 'm.created_at', order: 'desc' }])
      .select(
        'm.id as grant_id',
        'm.member_id',
        'm.permissions',
        'm.granted_at',
        'm.revoked_at',
        'u.email',
        'u.full_name',
        knex.raw(
          'EXISTS (SELECT 1 FROM account_setup_codes c WHERE c.user_id = u.id AND c.used_at IS NOT NULL) AS setup_complete',
        ),
      );

  async function findMember(trx, organiserId, memberId) {
    const row = await membersQuery(trx, organiserId).where('m.member_id', memberId).first();
    if (!row) throw new HttpError(404, 'not_found');
    return row;
  }

  return Object.freeze({
    async list(organiserId) {
      const rows = await membersQuery(db(), organiserId);
      return rows.map(toMember).sort((a, b) => a.fullName.localeCompare(b.fullName));
    },

    async create(org, { email, fullName, phone, permissions }, { passwordHash, codeHash, at }) {
      return db().transaction(async (trx) => {
        const { staff: account, expiresAt } = await staff.createStaffAccount(trx, {
          organiserId: org.organiserId,
          email,
          fullName,
          phone,
          passwordHash,
          codeHash,
          at,
          role: 'sub_organiser',
        });
        await trx('organiser_members').insert({
          organiser_id: org.organiserId,
          member_id: account.id,
          permissions,
        });
        await logActivity(trx, {
          ...orgActor(org),
          action: 'team.member_added',
          details: { memberId: account.id, memberName: fullName, permissions },
        });
        return { member: toMember(await findMember(trx, org.organiserId, account.id)), expiresAt };
      });
    },

    async updatePermissions(org, memberId, permissions) {
      return db().transaction(async (trx) => {
        const current = await findMember(trx, org.organiserId, memberId);
        if (current.revoked_at) throw new HttpError(409, 'member_revoked');
        await trx('organiser_members').where({ id: current.grant_id }).update({ permissions });
        await logActivity(trx, {
          ...orgActor(org),
          action: 'team.permissions_changed',
          details: { memberId, memberName: current.full_name, permissions },
        });
        return toMember(await findMember(trx, org.organiserId, memberId));
      });
    },

    // Revocation takes effect immediately: the grant ends and every session is deleted.
    async revoke(org, memberId) {
      return db().transaction(async (trx) => {
        const current = await findMember(trx, org.organiserId, memberId);
        if (current.revoked_at) throw new HttpError(409, 'member_revoked');
        await trx('organiser_members')
          .where({ id: current.grant_id })
          .update({ revoked_at: trx.fn.now() });
        await auth.revokeAllSessions(memberId, { trx });
        await logActivity(trx, {
          ...orgActor(org),
          action: 'team.member_revoked',
          details: { memberId, memberName: current.full_name },
        });
        return toMember(await findMember(trx, org.organiserId, memberId));
      });
    },

    async reinstate(org, memberId, permissions) {
      return db().transaction(async (trx) => {
        const current = await findMember(trx, org.organiserId, memberId);
        if (!current.revoked_at) throw new HttpError(409, 'member_active');
        await trx('organiser_members').insert({
          organiser_id: org.organiserId,
          member_id: memberId,
          permissions,
        });
        await logActivity(trx, {
          ...orgActor(org),
          action: 'team.member_reinstated',
          details: { memberId, memberName: current.full_name, permissions },
        });
        return toMember(await findMember(trx, org.organiserId, memberId));
      });
    },

    async reissueSetupCode(org, memberId, { codeHash, at }) {
      return db().transaction(async (trx) => {
        await findMember(trx, org.organiserId, memberId);
        const expiresAt = await staff.reissueSetupCode(trx, {
          organiserId: org.organiserId,
          staffId: memberId,
          codeHash,
          at,
          role: 'sub_organiser',
        });
        if (!expiresAt) throw new HttpError(404, 'not_found');
        return expiresAt;
      });
    },
  });
}
