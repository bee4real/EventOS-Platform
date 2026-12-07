// Migrate, then start the EventOS backend in the same process (Render free web services have
// no pre-deploy step). See src/db/start-migrations.js for the retry and safety rules.
//
// Render start command (from the repository root):  node backend/scripts/start-with-migrations.js
// Locally:                                           npm run start:migrate --workspace backend
//
// Exit 1 without starting the server when configuration, the transactional pre-check, the
// database connection or a migration fails.
import { startWithMigrations } from '../src/db/start-migrations.js';

await startWithMigrations();
