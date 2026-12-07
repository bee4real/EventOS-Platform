// Stage 14 final fix (DECISIONS.md OPEN-17): the production-build guard that fails a build
// containing more than one copy of React. The real builds are checked by the Vite plugin
// itself; these tests pin the detection rules on small synthetic outputs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkReactBundle,
  countDevelopmentReact,
  countReactCopies,
} from '../scripts/react-bundle-check.js';

// What React's own module creates once, in minified and unminified form.
const MINIFIED =
  'var T={H:null,A:null,T:null,S:null};e.useState=function(e){return T.H.useState(e)}';
const UNMINIFIED =
  'const ReactSharedInternals = {\n\tH: null,\n\tA: null,\n\tT: null,\n\tS: null\n};';

let dirs = [];
function build(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'eventos-bundle-'));
  dirs.push(dir);
  for (const [name, code] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), code);
  }
  return dir;
}
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

describe('countReactCopies', () => {
  it('recognises React’s internals whether or not the output is minified', () => {
    expect(countReactCopies(MINIFIED)).toBe(1);
    expect(countReactCopies(UNMINIFIED)).toBe(1);
    expect(countReactCopies(`${MINIFIED}\n${MINIFIED}`)).toBe(2);
    expect(countReactCopies('const state = { H: null, A: null };')).toBe(0);
  });
});

describe('checkReactBundle', () => {
  it('passes when React is bundled exactly once', () => {
    const dir = build({
      'assets/react-abc.js': MINIFIED,
      'assets/index-def.js': 'import{o as e}from"./react-abc.js";',
      'assets/style.css': '{H:null,A:null,T:null,S:null}', // CSS is not script output
    });
    expect(checkReactBundle(dir)).toEqual({
      copies: 1,
      files: [path.join('assets', 'react-abc.js')],
    });
  });

  it('fails when two copies are in one chunk (the OPEN-17 blank-page build)', () => {
    const dir = build({ 'assets/react-abc.js': `${MINIFIED};${MINIFIED}` });
    expect(() => checkReactBundle(dir)).toThrow(/2 copies of React/);
  });

  it('fails when copies are spread across chunks', () => {
    const dir = build({ 'assets/index-a.js': MINIFIED, 'assets/charts-b.js': UNMINIFIED });
    expect(() => checkReactBundle(dir)).toThrow(/2 copies of React/);
    expect(() => checkReactBundle(dir)).toThrow(/index-a\.js \(1\)/);
    expect(() => checkReactBundle(dir)).toThrow(/charts-b\.js \(1\)/);
  });

  it('fails when React’s development build is in the output, even beside a production copy', () => {
    const DEV = 'var T={H:null,A:null,T:null,S:null,actQueue:null,isBatchingLegacy:!1};';
    expect(countDevelopmentReact(DEV)).toBe(1);
    expect(countReactCopies(DEV)).toBe(0); // the production marker never matches it
    const dir = build({ 'assets/react-a.js': MINIFIED, 'assets/dev-b.js': DEV });
    expect(() => checkReactBundle(dir)).toThrow(/DEVELOPMENT build is in the output.*dev-b\.js/);
  });

  it('fails closed when React cannot be found at all', () => {
    const dir = build({ 'assets/index-a.js': 'console.log("no react here")' });
    expect(() => checkReactBundle(dir)).toThrow(/internals were not found/);
  });
});
