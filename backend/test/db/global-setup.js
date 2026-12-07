// Before the database suite: reset the TEST database schema to the latest migrations.
// Dropping tables (rollback) is how test data is cleared, because audit tables refuse
// DELETE and TRUNCATE by design (DB-14).
import { createTestDb } from './test-db.js';

export default async function setup() {
  const db = createTestDb();
  try {
    await db.migrate.rollback(undefined, true);
    await db.migrate.latest();
  } finally {
    await db.destroy();
  }
}
