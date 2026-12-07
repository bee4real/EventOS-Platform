// Checks that the backend can reach PostgreSQL with DATABASE_URL from the root .env.
// Run from the repository root: npm run db:check
// Prints only non-secret details; never the connection string or password.
import { DatabaseConfigError } from '../src/db/config.js';
import { closeDb, getDb } from '../src/db/knex.js';

try {
  const db = getDb();
  const { rows } = await db.raw(
    'select current_user as "user", current_database() as database, ' +
      'current_setting($$search_path$$) as search_path, ' +
      'current_setting($$server_version$$) as server_version',
  );
  const [completed, pending] = await db.migrate.list();
  const { user, database, search_path: searchPath, server_version: version } = rows[0];
  console.log(
    `OK: connected to ${database} as ${user} (PostgreSQL ${version}, search_path ${searchPath}). ` +
      `Migrations: ${completed.length} completed, ${pending.length} pending.`,
  );
} catch (error) {
  if (error instanceof DatabaseConfigError) {
    console.error(`FAILED: ${error.message}`);
  } else {
    // Driver errors can include connection details, so only the type and code are shown.
    console.error(
      `FAILED: could not query the database (${error?.code ?? error?.name ?? 'error'}).`,
    );
  }
  process.exitCode = 1;
} finally {
  await closeDb();
}
