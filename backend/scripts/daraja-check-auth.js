// Checks that the Daraja SANDBOX credentials in the root .env can obtain an OAuth token.
// Run from the repository root: npm run daraja:check-auth
// Prints only success/failure and non-secret details; never the credentials or the token.
import { DarajaConfigError, loadDarajaConfig } from '../src/payments/daraja/config.js';
import { DarajaAuthError, createDarajaAuth } from '../src/payments/daraja/auth.js';

try {
  const config = loadDarajaConfig();
  const auth = createDarajaAuth(config);
  await auth.getAccessToken();
  console.log(
    `OK: Daraja ${config.environment} OAuth succeeded. Access token received (not shown); ` +
      `cached for about ${auth.secondsUntilRefresh()} seconds.`,
  );
} catch (error) {
  if (error instanceof DarajaConfigError || error instanceof DarajaAuthError) {
    console.error(`FAILED: ${error.message}`);
  } else {
    console.error(`FAILED: unexpected ${error?.name ?? 'error'}.`);
  }
  process.exitCode = 1;
}
