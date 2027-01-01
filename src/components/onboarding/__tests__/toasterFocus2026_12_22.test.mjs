// 2026-12-22: a focus moved by a script (the notice card focusing its button
// when it opens) never gives the shared CTA its hover look, even in an engine
// that ignores focus({ focusVisible: false }) and still matches :focus-visible.
// The real helpers from toasterActions.tsx run (bundled by esbuild) on a
// stand-in element; the wiring is checked in source. No platform input.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { removeTreeWithLinks } from '../../../../electron/services/__tests__/isolatedDistTree.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let h;
let dir;
before(async () => {
  const out = await build({
    stdin: { contents: `export * from './src/components/onboarding/toasterActions';`, resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', jsx: 'automatic',
    external: ['react', 'react-dom', 'framer-motion', 'lucide-react'],
  });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toaster-focus-'));
  const file = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(file, out.outputFiles[0].text);
  // The bundle resolves react from the repo. A junction needs no rights on Windows.
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  h = require(file);
});
after(() => removeTreeWithLinks(dir, ['node_modules']));

/** A button stand-in. `honoursOption` false: the engine ignores focusVisible. */
function button({ honoursOption }) {
  const attrs = new Map();
  const el = {
    focusVisible: false, focusedWith: null,
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
    hasAttribute: (k) => attrs.has(k),
    matches: (sel) => sel === ':focus-visible' && el.focusVisible,
    focus(opts) { el.focusedWith = opts; el.focusVisible = !(honoursOption && opts?.focusVisible === false); },
  };
  return el;
}

test('a scripted focus shows no hover look, whether or not the engine honours focusVisible:false', () => {
  for (const honoursOption of [true, false]) {
    const el = button({ honoursOption });
    h.focusFromScript(el);
    assert.deepEqual(el.focusedWith, { preventScroll: true, focusVisible: false }, 'the option is still asked for');
    assert.equal(el.matches(':focus-visible'), !honoursOption);
    assert.equal(h.focusShowsLook(el), false, `honoursOption=${honoursOption}`);
  }
});

test('the mark lasts one focus: after blur a keyboard focus shows the look again', () => {
  const el = button({ honoursOption: false });
  h.focusFromScript(el);
  assert.equal(el.hasAttribute(h.SCRIPTED_FOCUS_ATTR), true);
  h.clearScriptedFocus(el); // blur
  assert.equal(el.hasAttribute(h.SCRIPTED_FOCUS_ATTR), false);
  el.focusVisible = true; // Tab back onto it
  assert.equal(h.focusShowsLook(el), true);
});

test('a pointer focus (not :focus-visible) shows no look either; the hover handlers own that', () => {
  const el = button({ honoursOption: true });
  el.focusVisible = false;
  assert.equal(h.focusShowsLook(el), false);
});

test('wiring: ToasterCta reads and clears the mark; the notice card focuses its button through focusFromScript', () => {
  const actions = read('src/components/onboarding/toasterActions.tsx');
  assert.match(actions, /export const SCRIPTED_FOCUS_ATTR = 'data-scripted-focus';/);
  assert.match(actions, /onFocus=\{e => \{ if \(focusShowsLook\(e\.currentTarget\)\) setCtaActive\(true\); \}\}/);
  assert.match(actions, /onBlur=\{e => \{ clearScriptedFocus\(e\.currentTarget\); setCtaActive\(false\); \}\}/);
  const card = read('src/components/notices/ServerNoticeCard.tsx');
  assert.match(card, /import \{ focusFromScript \} from '\.\.\/onboarding\/toasterActions';/);
  assert.match(card, /if \(target === card\) target\.focus\(\{ preventScroll: true \}\);\s*else focusFromScript\(target\);/);
});
