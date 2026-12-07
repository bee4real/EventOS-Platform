// Creates an ADMINISTRATOR account (FB-25). Interactive only, on the server:
//
//   npm run user:create-admin
//
// This is the only way an administrator account can exist: there is no public administrator
// registration and no built-in or shared password. Use it sparingly (one account per person).
//
// Email and name are asked for normally; the password is read without echo and entered
// twice. Nothing secret is passed on the command line, so nothing reaches shell history,
// and the script never prints the password, its hash or the database URL.
//
// It writes to the database named by DATABASE_URL in the root .env and refuses to run
// against a test database (name ending in "_test").
import { createInterface } from 'node:readline/promises';
import knex from 'knex';
import { promptHidden, PromptAbortedError } from '../src/cli/hidden-prompt.js';
import { loadDatabaseConfig } from '../src/db/config.js';
import { buildKnexConfig } from '../src/db/knex.js';
import { createAccount, organiserAccountSchema } from '../src/users/organisers.js';

function fail(message) {
  console.error(`Error: ${message}`);
  process.exitCode = 1;
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return fail('run this script in an interactive terminal (input cannot be piped).');
  }

  const dbConfig = loadDatabaseConfig(); // validated; never printed
  if (dbConfig.database.endsWith('_test')) {
    return fail('refusing to create administrators in a test database.');
  }
  console.log(`Create an ADMINISTRATOR account in database "${dbConfig.database}".`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const email = await rl.question('Email: ');
  const fullName = await rl.question('Full name: ');
  rl.close();

  const password = await promptHidden('Password (12–128 characters, not shown): ');
  const confirmation = await promptHidden('Repeat password: ');
  if (password !== confirmation) return fail('the passwords do not match. Nothing was created.');

  const parsed = organiserAccountSchema.safeParse({ email, fullName, password });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')} ${i.message}`);
    return fail(`the account details are not valid:\n${problems.join('\n')}`);
  }

  const db = knex(buildKnexConfig(dbConfig));
  try {
    const admin = await createAccount(db, parsed.data, 'admin');
    console.log(`Administrator account created for ${admin.email} (id ${admin.id}).`);
    return undefined;
  } catch (error) {
    if (error?.code === 'email_taken') return fail('an account with this email already exists.');
    return fail(`the account could not be created (${error?.code ?? error?.name ?? 'error'}).`);
  } finally {
    await db.destroy();
  }
}

main().catch((error) => {
  if (error instanceof PromptAbortedError) fail('cancelled. Nothing was created.');
  else fail(`unexpected failure (${error?.code ?? error?.name ?? 'error'}).`);
});
