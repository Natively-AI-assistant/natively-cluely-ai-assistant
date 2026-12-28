// The overlay loads hidden, a second after the launcher has landed. A notice that is there
// from the beginning ("Transcription Not Configured") played its entrance where nobody saw
// it, and its blurred lines had drawing programs built, other ones at every start, 100 to
// 150 ms each. All windows share the process that builds them: the launcher stood still.
//
// Run: node --test src/lib/__tests__/OverlayJustLoaded2026_12_28.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JUST_LOADED_MS, markJustLoaded } from '../justLoaded.ts';

const page = () => { const has = new Set(); return { has, root: { setAttribute: (n) => has.add(n), removeAttribute: (n) => has.delete(n) } }; };
const read = (f) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');

test('the page says that it has just loaded, for a while', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { has, root } = page(); let off = 0;
  markJustLoaded(root, () => () => off++);
  assert.ok(has.has('data-just-loaded'));
  t.mock.timers.tick(JUST_LOADED_MS - 1); assert.ok(has.has('data-just-loaded'));
  t.mock.timers.tick(1); assert.equal(has.size, 0); assert.equal(off, 1);
});

test('a meeting that starts ends it at once: from then on somebody sees it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { has, root } = page(); let begin;
  markJustLoaded(root, (cb) => { begin = cb; return () => {}; });
  begin(); assert.equal(has.size, 0);
  root.setAttribute('other'); t.mock.timers.tick(JUST_LOADED_MS); assert.ok(has.has('other'));
});

test('without the bridge it still ends', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { has, root } = page(); markJustLoaded(root, undefined);
  t.mock.timers.tick(JUST_LOADED_MS); assert.equal(has.size, 0);
});

test('only the overlay does it, before its interface is there; its banners then stand there at once', () => {
  assert.match(read('OverlayRoot.tsx'), /^markJustLoaded\(document\.documentElement, window\.electronAPI\?\.onSessionReset\);\s*void loadNativelyInterface\(\)/m);
  for (const f of ['App.tsx', 'AuxRoot.tsx']) assert.doesNotMatch(read(f), /markJustLoaded/, f);
  const css = read('components/ui/OverlayBanner.css');
  const [, rule] = css.match(/\[data-just-loaded\] :is\(\.ov-banner, \.ov-banner \*\) \{([^}]*)\}/) ?? [];
  assert.match(rule, /transition: none !important;/);
  for (const f of ['ui/OverlayBanner.tsx', 'ui/SwapText.tsx', 'overlay/ChromeFold.tsx']) assert.doesNotMatch(read(`components/${f}`), /onTransitionEnd|'transitionend'/, `${f} would wait for ever`);
});
