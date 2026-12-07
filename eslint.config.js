// ESLint flat config for the EventOS JavaScript workspaces (frontend + backend).
// Python in analytics/ is linted by Ruff, not ESLint.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig([
  globalIgnores(['**/dist', '**/node_modules', '**/coverage', 'analytics', 'docs']),

  // All JavaScript: modern ES modules + recommended rules.
  {
    files: ['**/*.{js,jsx,mjs}'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      // Capitalised names are allowed unused because core ESLint can't see JSX usage.
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]', argsIgnorePattern: '^_' }],
    },
  },

  // Frontend React code (browser).
  {
    files: ['frontend/src/**/*.{js,jsx}'],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },

  // Node.js code: backend and tooling config files.
  {
    files: [
      'backend/**/*.js',
      '*.config.js',
      'frontend/*.config.js',
      'frontend/e2e/**/*.js',
      'frontend/scripts/**/*.js',
    ],
    languageOptions: {
      globals: globals.node,
    },
  },

  // Playwright tests also pass functions to page.evaluate(), which run in the browser.
  {
    files: ['frontend/e2e/**/*.js'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
]);
