// Production-build guard against duplicate React copies (Stage 14 final fix; DECISIONS.md
// OPEN-17). A bundle with two copies of React renders a blank page in production only:
// hooks from one copy run while the other copy is rendering ("Cannot read properties of null
// (reading 'useState')"). The dev server doesn't bundle, so only the built output shows it.
//
// The check reads the files the build actually WROTE and counts React's shared-internals
// object, which React's own module creates exactly once: `{H: null, A: null, T: null, S:
// null}`. Exactly one copy passes. Two or more fail. Zero also fails, so that a future React
// release with a different shape can't make the check pass silently; update the marker then.
// React's DEVELOPMENT build creates a longer object (`{H: null, A: null, T: null, S: null,
// actQueue: null, ...}`); any trace of it fails the build too, even next to a production copy.
//
// Used two ways:
//   - as a Vite plugin in vite.config.js, so every `vite build` (local, Vercel, the
//     production-build e2e run) fails on a duplicate;
//   - from the command line for an existing build:  node scripts/react-bundle-check.js [dir]
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REACT_INTERNALS =
  /\{\s*H\s*:\s*null\s*,\s*A\s*:\s*null\s*,\s*T\s*:\s*null\s*,\s*S\s*:\s*null\s*\}/g;

// React's development build only (checked with react 19.3.1, 2026-11-15).
const DEV_REACT_INTERNALS =
  /\{\s*H\s*:\s*null\s*,\s*A\s*:\s*null\s*,\s*T\s*:\s*null\s*,\s*S\s*:\s*null\s*,\s*actQueue\s*:/g;

export function countReactCopies(code) {
  return code.match(REACT_INTERNALS)?.length ?? 0;
}

export function countDevelopmentReact(code) {
  return code.match(DEV_REACT_INTERNALS)?.length ?? 0;
}

// Every .js file under `dir`, recursively, as [relativePath, code].
function scripts(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      return [path.relative(dir, file), readFileSync(file, 'utf8')];
    });
}

// Returns { copies, files } and throws if React isn't bundled exactly once.
export function checkReactBundle(dir) {
  const all = scripts(dir);
  const development = all.filter(([, code]) => countDevelopmentReact(code) > 0).map(([f]) => f);
  if (development.length) {
    throw new Error(
      `React bundle check failed: React's DEVELOPMENT build is in the output (${development.join(', ')}). ` +
        'A production build needs NODE_ENV unset or "production". See DECISIONS.md OPEN-17.',
    );
  }
  const found = all
    .map(([file, code]) => [file, countReactCopies(code)])
    .filter(([, count]) => count > 0);
  const copies = found.reduce((sum, [, count]) => sum + count, 0);
  const where = found.map(([file, count]) => `${file} (${count})`).join(', ');
  if (copies === 0) {
    throw new Error(
      `React bundle check: React's production internals were not found in ${dir}. The ` +
        'marker in frontend/scripts/react-bundle-check.js may need updating for this React ' +
        'version; until then the check fails closed.',
    );
  }
  if (copies > 1) {
    throw new Error(
      `React bundle check failed: ${copies} copies of React in the production build (${where}). ` +
        'The app would render a blank page. See DECISIONS.md OPEN-17.',
    );
  }
  return { copies, files: found.map(([file]) => file) };
}

// Vite plugin: runs after the bundle has been written to disk, on production builds only.
export function reactBundleCheck() {
  let outDir;
  return {
    name: 'eventos-react-bundle-check',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const { files } = checkReactBundle(outDir);
      this.info?.(`React bundled once (${files.join(', ')}).`);
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(process.argv[2] ?? 'dist');
  try {
    const { files } = checkReactBundle(dir);
    console.log(`React bundled once (${files.join(', ')}).`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
