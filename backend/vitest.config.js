import { defineConfig } from 'vitest/config';

// Unit tests: no database. Database integration tests use vitest.db.config.js (npm run test:db).
export default defineConfig({
  test: {
    include: ['src/**/*.test.js'],
    exclude: ['**/node_modules/**', '**/*.db.test.js'],
  },
});
