// Production-build end-to-end run (npm run test:e2e:production; Stage 14, OPEN-17): the full
// suite against a fresh `vite build` served by `vite preview`, instead of the dev server. It
// selects E2E_TARGET=production and otherwise reuses playwright.config.js unchanged, so the npm
// script needs no shell-specific environment syntax (works from PowerShell and POSIX shells).
process.env.E2E_TARGET = 'production';

const { default: config } = await import('./playwright.config.js');

export default config;
