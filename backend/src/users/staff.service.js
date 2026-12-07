// Gate-staff accounts and their one-time setup codes (FR-03, ACC-03, D4, A1, A4).
// All writes take a transaction. Account rows are locked (FOR UPDATE) so setup and reissue
// for the same account are serialised: a code can never be used and replaced at once.
import { SETUP_CODE_TTL_MS } from '../auth/setup-codes.js';
import { HttpError } from '../http/errors.js';
import { insertUser, toPublicUser } from './user-store.js';
import { enqueue } from '../notifications/notifications.js';

const expiryFrom = (at) => new Date(at.getTime() + SETUP_CODE_TTL_MS);

// Accounts that are activated with a one-time setup code: gate staff and sub-organisers
// (created by an organiser, FB-14) and organisers created by an administrator (FB-25).
// Attendees created by gate staff at the door (FB-16) set their password the same way.
export const SETUP_ROLES = ['gate_staff', 'sub_organiser', 'organiser', 'attendee', 'admin'];

export async function insertSetupCode(
  trx,
  { staffId, organiserId, codeHash, at, userRole = 'gate_staff', creatorRole = 'organiser' },
) {
  const expiresAt = expiryFrom(at);
  await trx('account_setup_codes').insert({
    user_id: staffId,
    user_role: userRole,
    created_by: organiserId,
    creator_role: creatorRole,
    code_hash: codeHash,
    created_at: at,
    expires_at: expiresAt,
  });
  return expiresAt;
}

export function createStaffService() {
  return Object.freeze({
    // An organiser creates a gate-staff account. Its password is unusable until the staff
    // member completes setup with the code. A duplicate email is 409 (A4).
    async createStaffAccount(
      trx,
      { organiserId, email, fullName, phone, passwordHash, codeHash, at, role = 'gate_staff' },
    ) {
      const staff = await insertUser(trx, {
        role,
        email,
        fullName,
        phone,
        passwordHash,
      });
      const expiresAt = await insertSetupCode(trx, {
        staffId: staff.id,
        organiserId,
        codeHash,
        at,
        userRole: role,
      });
      // FB-23: a welcome email (never the setup code: that is shared in person).
      await enqueue(trx, staff.id, 'account.created', {}, `account:${staff.id}`);
      return { staff, expiresAt };
    },

    // Replaces the outstanding code of a pending account created by this organiser.
    // Returns null when there is no such account (404, so other organisers' staff are not
    // revealed); throws 409 once setup is complete.
    async reissueSetupCode(trx, { organiserId, staffId, codeHash, at, role = 'gate_staff' }) {
      const staff = await trx('users').where({ id: staffId, role }).forUpdate().first('id');
      if (!staff) return null;

      const codes = trx('account_setup_codes').where({ user_id: staffId });
      const createdByOrganiser = await codes.clone().where({ created_by: organiserId }).first('id');
      if (!createdByOrganiser) return null;
      if (await codes.clone().whereNotNull('used_at').first('id')) {
        throw new HttpError(409, 'setup_already_completed');
      }

      // Revoke every outstanding code (expired or not) before issuing the new one.
      await codes.clone().whereNull('used_at').whereNull('revoked_at').update({ revoked_at: at });
      return insertSetupCode(trx, { staffId, organiserId, codeHash, at, userRole: role });
    },

    // Exchanges a valid code for the staff member's own password. Returns the public user,
    // or null when anything is wrong (unknown email, not gate staff, inactive, wrong,
    // expired, used or revoked code): the caller reports all of these the same way.
    async completeSetup(trx, { email, codeHash, passwordHash, at }) {
      const user = await trx('users')
        .whereRaw('lower(email) = ?', [email])
        .whereIn('role', SETUP_ROLES)
        .andWhere({ is_active: true })
        .forUpdate()
        .first('id', 'email', 'full_name', 'role');
      if (!user) return null;

      // Single statement: uses the code only if it is still outstanding and unexpired.
      const used = await trx('account_setup_codes')
        .where({ user_id: user.id, code_hash: codeHash })
        .whereNull('used_at')
        .whereNull('revoked_at')
        .andWhere('expires_at', '>', at)
        .update({ used_at: at })
        .returning('id');
      if (used.length !== 1) return null;

      await trx('users').where({ id: user.id }).update({ password_hash: passwordHash });
      return toPublicUser(user);
    },
  });
}
