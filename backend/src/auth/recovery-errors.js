// SQLSTATEs raised by migration 012's account_recovery_codes_guard() for business-rule
// refusals (class RC, implementation-defined and unused by PostgreSQL). Callers map on these
// codes and on structured constraint names, never on message text.
export const RECOVERY_SQLSTATE = Object.freeze({
  ACCOUNT_INACTIVE: 'RC001',
  STAFF_SETUP_INCOMPLETE: 'RC002',
  NOT_CREATOR: 'RC003',
  NOT_EXCLUSIVE: 'RC004',
  CODE_EXPIRED: 'RC005',
});

export const UNIQUE_VIOLATION = '23505';
export const LOCK_NOT_AVAILABLE = '55P03';
export const ONE_ACTIVE_KEY = 'account_recovery_codes_one_active_key';
export const CODE_HASH_KEY = 'account_recovery_codes_code_hash_key';
