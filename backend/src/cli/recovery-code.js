// Operator-issued account recovery codes (Stage 14 phase 2; OPEN-16; R2, R4). The logic of
// scripts/issue-recovery-code.js, separated from the terminal so it can be tested.
//
// The operator confirms they verified the person's identity OFFLINE (the procedure is the
// project operator's; this only records the confirmation and the operator's label). The code
// is printed once, with its expiry (1 hour); only its HMAC is stored. Nothing secret — the
// code's hash, passwords or the database URL — is ever printed or logged.
import { createRecoveryService } from '../auth/recovery.service.js';

export const CONFIRMATION_WORD = 'VERIFIED';

const MESSAGES = {
  account_inactive: 'There is no active account with that email. No code was issued.',
  staff_setup_incomplete:
    'This gate staff account has not finished setup. Ask their organiser for a new setup code instead.',
  try_again: 'The account is busy. Please try again in a moment.',
  recovery_code_conflict: 'Another code was being issued at the same time. Please try again.',
};

// ask(question) -> answer; print(line). Returns an exit code (0 success, 1 refused or failed).
export async function issueRecoveryCode({ db, hashCode, databaseName, ask, print }) {
  if (databaseName.endsWith('_test')) {
    print('Error: refusing to issue recovery codes in a test database.');
    return 1;
  }
  print(`Issue a one-time account recovery code in database "${databaseName}".`);
  const email = (await ask('Account email: ')).trim();
  const operatorLabel = (await ask('Your name (recorded with the code): ')).trim();
  if (!email || operatorLabel.length < 1 || operatorLabel.length > 80) {
    print('Error: an email and a name of 1–80 characters are required. Nothing was issued.');
    return 1;
  }
  const confirmation = await ask(
    `Have you verified this person's identity offline? Type ${CONFIRMATION_WORD} to continue: `,
  );
  if (confirmation.trim() !== CONFIRMATION_WORD) {
    print('Not confirmed. Nothing was issued.');
    return 1;
  }

  const recovery = createRecoveryService({ db: () => db, hashCode });
  try {
    const issued = await recovery.issueByOperator({ email, operatorLabel });
    print('');
    print(`Recovery code for this ${issued.role.replace('_', ' ')} account (shown only once):`);
    print(`  ${issued.code}`);
    print(`It expires at ${issued.expiresAt} (UTC), in 1 hour.`);
    print('Give it to the person privately. They use it on the "Reset your password" page.');
    return 0;
  } catch (error) {
    print(
      `Error: ${MESSAGES[error?.code] ?? `the code could not be issued (${error?.code ?? error?.name ?? 'error'}).`}`,
    );
    return 1;
  }
}
