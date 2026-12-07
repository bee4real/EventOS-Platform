// Issues a one-time account recovery code (Stage 14 phase 2; OPEN-16). Interactive only:
//
//   npm run user:recovery-code
//
// For the EventOS project operator, after verifying the person's identity offline. Works for
// organisers, attendees and set-up gate staff. Writes to the database named by DATABASE_URL
// in the root .env and refuses test databases. Never prints the database URL, SESSION_SECRET
// or anything stored; the code itself is shown once.
import { createInterface } from 'node:readline/promises';
import knex from 'knex';
import { loadAuthConfig } from '../src/auth/config.js';
import { deriveKeys } from '../src/auth/keys.js';
import { createSetupCodeHasher } from '../src/auth/setup-codes.js';
import { issueRecoveryCode } from '../src/cli/recovery-code.js';
import { loadDatabaseConfig } from '../src/db/config.js';
import { buildKnexConfig } from '../src/db/knex.js';

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('Error: run this script in an interactive terminal (input cannot be piped).');
    process.exitCode = 1;
    return;
  }
  const dbConfig = loadDatabaseConfig(); // validated; never printed
  const keys = deriveKeys(loadAuthConfig().sessionSecret); // validated; never printed
  const db = knex(buildKnexConfig(dbConfig));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.exitCode = await issueRecoveryCode({
      db,
      hashCode: createSetupCodeHasher(keys.recoveryCodeKey),
      databaseName: dbConfig.database,
      ask: (question) => rl.question(question),
      print: (line) => console.log(line),
    });
  } finally {
    rl.close();
    await db.destroy();
  }
}

main();
