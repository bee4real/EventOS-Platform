// Knex CLI configuration (npm run db:migrate / db:rollback / db:status / db:make / db:seed).
// Loads the repository-root .env when it exists. Variables already set in the environment
// (e.g. on a hosting platform) always take precedence over the file.
import { buildKnexConfig } from './src/db/knex.js';
import { loadDatabaseConfig } from './src/db/config.js';

try {
  process.loadEnvFile(new URL('../.env', import.meta.url));
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

export default buildKnexConfig(loadDatabaseConfig());
