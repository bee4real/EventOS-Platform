// Account recovery codes (Stage 14 phase 2; OPEN-16; R1–R5; migration 012).
//
// Issuing (organiser route and operator script share issue()): one READ COMMITTED
// transaction that locks the account's users row (FOR UPDATE), checks the rules, revokes any
// outstanding code and inserts the new one. Only an HMAC of the code is stored; the code is
// returned once to the caller and never logged. The database trigger checks every rule again
// and raises dedicated SQLSTATEs (recovery-errors.js), mapped here to controlled responses.
//
// Redemption (redeemInTransaction(), used by POST /auth/reset): locks the account, uses the
// code in one UPDATE that also checks expiry against the database clock, re-checks R1 for
// organiser-issued codes, and returns the account — or null for ANY failure, so the caller
// answers with one generic 401.
//
// Lock order everywhere: the account's users row first (staff assignment holds FOR SHARE on
// the same row, so issuance, redemption and assignment are serialised per account).
import { HttpError } from '../http/errors.js';
import {
  CODE_HASH_KEY,
  LOCK_NOT_AVAILABLE,
  ONE_ACTIVE_KEY,
  RECOVERY_SQLSTATE,
  UNIQUE_VIOLATION,
} from './recovery-errors.js';
import { formatSetupCode, generateSetupCode } from './setup-codes.js';
import { toPublicUser } from '../users/user-store.js';

const LOCK_TIMEOUT = "SET LOCAL lock_timeout = '5s'";

// Thrown inside a redemption transaction to roll it back and answer generically.
class RedemptionRefused extends Error {}

// R1, evaluated under the account lock: the organiser created this gate-staff account, and
// every active assignment of it is to that organiser's events (at least one).
async function r1Allows(trx, staffId, organiserId) {
  const created = await trx('account_setup_codes')
    .where({ user_id: staffId, created_by: organiserId })
    .first('id');
  if (!created) return false;
  const assignments = await trx('event_staff as s')
    .join('events as e', 'e.id', 's.event_id')
    .where('s.staff_user_id', staffId)
    .whereNull('s.revoked_at')
    .select('e.organiser_id');
  return assignments.length > 0 && assignments.every((a) => a.organiser_id === organiserId);
}

const setupComplete = async (trx, userId) =>
  Boolean(
    await trx('account_setup_codes').where({ user_id: userId }).whereNotNull('used_at').first('id'),
  );

// Database refusals -> controlled responses (never message parsing).
function mapIssueError(error) {
  switch (error?.code) {
    case RECOVERY_SQLSTATE.ACCOUNT_INACTIVE:
      return new HttpError(409, 'account_inactive');
    case RECOVERY_SQLSTATE.STAFF_SETUP_INCOMPLETE:
      return new HttpError(409, 'staff_setup_incomplete');
    case RECOVERY_SQLSTATE.NOT_CREATOR:
    case RECOVERY_SQLSTATE.NOT_EXCLUSIVE:
      return new HttpError(409, 'recovery_not_allowed');
    case LOCK_NOT_AVAILABLE:
      return new HttpError(409, 'try_again');
    case UNIQUE_VIOLATION:
      if (error.constraint === ONE_ACTIVE_KEY) return new HttpError(409, 'recovery_code_conflict');
      if (error.constraint === CODE_HASH_KEY) return new HttpError(409, 'try_again');
      return error;
    default:
      return error;
  }
}

export function createRecoveryService({ db, hashCode, generateCode = generateSetupCode }) {
  // Inserts a fresh code, retrying once (in a savepoint) if its hash happens to collide.
  async function insertCode(trx, row) {
    for (let attempt = 1; ; attempt += 1) {
      const canonical = generateCode();
      try {
        const [stored] = await trx.transaction((sp) =>
          sp('account_recovery_codes')
            .insert({ ...row, code_hash: hashCode(canonical) })
            .returning(['expires_at']),
        );
        return { code: formatSetupCode(canonical), expiresAt: stored.expires_at.toISOString() };
      } catch (error) {
        const collision = error?.code === UNIQUE_VIOLATION && error.constraint === CODE_HASH_KEY;
        if (!collision || attempt >= 2) throw error;
      }
    }
  }

  const revokeOutstanding = (trx, userId) =>
    trx('account_recovery_codes')
      .where({ user_id: userId })
      .whereNull('used_at')
      .whereNull('revoked_at')
      .update({ revoked_at: trx.raw('clock_timestamp()') }); // re-stamped by the trigger

  return Object.freeze({
    // Organiser-issued code for a gate-staff member (R1). `eventId` and `organiserId` come
    // from requireEventOrganiser and the session; only the assignment id comes from the URL.
    async issueForStaff({ eventId, organiserId, assignmentId }) {
      try {
        return await db().transaction(async (trx) => {
          await trx.raw(LOCK_TIMEOUT);
          const assignment = await trx('event_staff')
            .where({ id: assignmentId, event_id: eventId })
            .whereNull('revoked_at')
            .first('staff_user_id');
          if (!assignment) throw new HttpError(404, 'not_found');
          const staffId = assignment.staff_user_id;
          const staff = await trx('users')
            .where({ id: staffId, role: 'gate_staff', is_active: true })
            .forUpdate()
            .first('id');
          if (!staff) throw new HttpError(409, 'account_inactive');
          if (!(await setupComplete(trx, staffId))) {
            throw new HttpError(409, 'staff_setup_incomplete');
          }
          if (!(await r1Allows(trx, staffId, organiserId))) {
            throw new HttpError(409, 'recovery_not_allowed');
          }
          await revokeOutstanding(trx, staffId);
          return insertCode(trx, {
            user_id: staffId,
            user_role: 'gate_staff',
            issued_by_kind: 'organiser',
            issued_by: organiserId,
            issuer_role: 'organiser',
            expires_at: trx.raw('clock_timestamp()'), // replaced by the trigger (R2)
          });
        });
      } catch (error) {
        throw mapIssueError(error);
      }
    },

    // Operator-issued code (CLI), after offline identity verification. Any active account.
    async issueByOperator({ email, operatorLabel }) {
      try {
        return await db().transaction(async (trx) => {
          await trx.raw(LOCK_TIMEOUT);
          const user = await trx('users')
            .whereRaw('lower(email) = ?', [email.trim().toLowerCase()])
            .andWhere({ is_active: true })
            .forUpdate()
            .first('id', 'email', 'full_name', 'role');
          if (!user) throw new HttpError(409, 'account_inactive');
          if (
            ['gate_staff', 'sub_organiser'].includes(user.role) &&
            !(await setupComplete(trx, user.id))
          ) {
            throw new HttpError(409, 'staff_setup_incomplete');
          }
          await revokeOutstanding(trx, user.id);
          const issued = await insertCode(trx, {
            user_id: user.id,
            user_role: user.role,
            issued_by_kind: 'operator',
            operator_label: operatorLabel,
            expires_at: trx.raw('clock_timestamp()'),
          });
          return { ...issued, role: user.role };
        });
      } catch (error) {
        throw mapIssueError(error);
      }
    },

    // Inside the caller's transaction. Returns the public user, or null for any failure.
    async redeemInTransaction(trx, { email, codeHash }) {
      try {
        return await trx.transaction(async (sp) => {
          await sp.raw(LOCK_TIMEOUT);
          const user = await sp('users')
            .whereRaw('lower(email) = ?', [email])
            .andWhere({ is_active: true })
            .forUpdate()
            .first('id', 'email', 'full_name', 'role');
          if (!user) throw new RedemptionRefused();
          // Expiry is checked against the database's real clock in the same statement.
          const [used] = await sp('account_recovery_codes')
            .where({ user_id: user.id, code_hash: codeHash })
            .whereNull('used_at')
            .whereNull('revoked_at')
            .andWhereRaw('expires_at > clock_timestamp()')
            .update({ used_at: sp.raw('clock_timestamp()') })
            .returning(['issued_by_kind', 'issued_by']);
          if (!used) throw new RedemptionRefused();
          // R1 again at redemption, under the account lock.
          if (
            used.issued_by_kind === 'organiser' &&
            !(await r1Allows(sp, user.id, used.issued_by))
          ) {
            throw new RedemptionRefused();
          }
          return toPublicUser(user);
        });
      } catch (error) {
        if (error instanceof RedemptionRefused) return null;
        if (
          error?.code === RECOVERY_SQLSTATE.CODE_EXPIRED ||
          error?.code === RECOVERY_SQLSTATE.ACCOUNT_INACTIVE ||
          error?.code === LOCK_NOT_AVAILABLE
        ) {
          return null;
        }
        throw error;
      }
    },
  });
}
