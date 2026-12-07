import { defineConfig } from 'vitest/config';

// Database integration tests. They run ONLY against TEST_DATABASE_URL (a database whose name
// ends in "_test"); see test/db/test-db.js. Files run one at a time because they share it.
export default defineConfig({
  test: {
    include: ['test/db/**/*.db.test.js'],
    globalSetup: ['test/db/global-setup.js'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
