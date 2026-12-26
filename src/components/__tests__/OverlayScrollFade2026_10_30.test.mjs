// src/components/__tests__/OverlayScrollFade2026_10_30.test.mjs
//
// The overlay's answer area fades out where it scrolls instead of slicing a
// bubble with a straight line above the buttons (the owner, 2026-10-30). A
// mask on the scroller, its two lengths set from the scroll position: up to
// 24px at the head and 32px at the foot, each growing with the distance to its
// end, so the newest answer at the bottom is whole and an answer that fits
// gets no fade.
//
// The lengths came from scroll-driven animations until 2026-12-26. In Electron
// 43.7.7 a window crashes when an area with one appears while the window has a
// caret or a selection and the mouse moves: six renderer crashes on five of the
// first 241 installs of 3.3.3, all in a meeting, macOS and Windows alike. So no
// scroll timeline anywhere in the app's styles.
// tests/overlay/scroll-fade-selection.check.mjs shows the crash and its absence.
//
// Run: node --experimental-strip-types --test src/components/__tests__/OverlayScrollFade2026_10_30.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachScrollFade, scrollFadeLengths } from '../../lib/scrollFade.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const css = read('src/index.css');

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === '__tests__' || e.name === 'node_modules') return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.(css|tsx?|mjs|html)$/.test(e.name) ? [p] : [];
  });
}

test('no scroll-driven animation in any window: one that appears beside a caret crashes the window', () => {
  const dirs = ['src', 'premium/src', 'electron'].map((d) => path.join(root, d)).filter((d) => fs.existsSync(d));
  const found = dirs.flatMap(files).filter((f) =>
    /(animation|scroll|view)-timeline\s*:|animationTimeline|\b(Scroll|View)Timeline\s*\(|\buseScroll\s*\(/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(found.map((f) => path.relative(root, f)), []);
});

test('each fade follows the distance to its end, over the first 24px and last 32px', () => {
  const at = (scrollTop) => scrollFadeLengths({ scrollTop, scrollHeight: 1000, clientHeight: 300 }, 24, 32);
  assert.deepEqual(at(700), { top: 24, bottom: 0 }, 'at the bottom the last line is whole');
  assert.deepEqual(at(350), { top: 24, bottom: 32 });
  assert.deepEqual(at(0), { top: 0, bottom: 32 });
  assert.deepEqual(at(690), { top: 24, bottom: 10 });
  assert.deepEqual(at(5), { top: 5, bottom: 32 });
});

test('an answer that fits has no fade; overscroll and half pixels stay in range', () => {
  assert.deepEqual(scrollFadeLengths({ scrollTop: 0, scrollHeight: 300, clientHeight: 300 }, 24, 32), { top: 0, bottom: 0 });
  assert.deepEqual(scrollFadeLengths({ scrollTop: -40, scrollHeight: 1000, clientHeight: 300 }, 24, 32), { top: 0, bottom: 32 });
  assert.deepEqual(scrollFadeLengths({ scrollTop: 699.6, scrollHeight: 1000, clientHeight: 300 }, 24, 32), { top: 24, bottom: 0 });
  assert.deepEqual(scrollFadeLengths({ scrollTop: 760, scrollHeight: 1000, clientHeight: 300 }, 24, 32), { top: 24, bottom: 0 });
});

test('it follows scrolling, growing content and new rows, writes only what changed, and lets go', () => {
  const observed = new Set(); let resized; let mutated; let disconnected = 0;
  class RO { constructor(cb) { resized = cb; } observe(e) { observed.add(e); } unobserve(e) { observed.delete(e); } disconnect() { disconnected++; } }
  class MO { constructor(cb) { mutated = cb; } observe(_e, o) { assert.deepEqual(o, { childList: true }); } disconnect() { disconnected++; } }
  const old = [globalThis.ResizeObserver, globalThis.MutationObserver, globalThis.Element];
  class El {}
  Object.assign(globalThis, { ResizeObserver: RO, MutationObserver: MO, Element: El });
  try {
    const writes = []; const listeners = new Map();
    const row = new El();
    const el = Object.assign(new El(), {
      scrollTop: 0, scrollHeight: 300, clientHeight: 300, children: [row],
      style: { setProperty: (k, v) => writes.push(`${k}=${v}`), removeProperty: (k) => writes.push(`${k} gone`) },
      addEventListener: (t, f) => listeners.set(t, f), removeEventListener: (t) => listeners.delete(t),
    });
    const detach = attachScrollFade(el, { top: 24, bottom: 32, name: '--ov-fade' });
    assert.deepEqual(writes, [], 'nothing to fade: the initial 0px stands');
    assert.deepEqual([...observed], [el, row]);
    el.scrollHeight = 500; resized();
    assert.deepEqual(writes.splice(0), ['--ov-fade-bottom=32px']);
    resized(); assert.deepEqual(writes, [], 'no write when nothing changed');
    el.scrollTop = 200; listeners.get('scroll')();
    assert.deepEqual(writes.splice(0), ['--ov-fade-top=24px', '--ov-fade-bottom=0px']);
    const next = new El();
    mutated([{ addedNodes: [next, {}], removedNodes: [row] }]);
    assert.deepEqual([...observed], [el, next]);
    detach();
    assert.equal(listeners.size, 0); assert.equal(disconnected, 2);
    // Attached again, it starts from 0px: a length left behind would stay.
    assert.deepEqual(writes, ['--ov-fade-top gone', '--ov-fade-bottom gone']);
  } finally { [globalThis.ResizeObserver, globalThis.MutationObserver, globalThis.Element] = old; }
});

test('the three fading areas use it, and both lengths start at 0', () => {
  const overlay = read('src/components/NativelyInterface.tsx');
  assert.match(overlay, /ref=\{scrollContainerRef\}\s*className=\{`overlay-scroll-fade /);
  assert.match(overlay, /attachScrollFade\(scroller, \{ top: 24, bottom: 32, name: '--ov-fade' \}\)/);
  assert.equal(read('src/components/overlay/TabPicker.tsx').match(/ref=\{fadeTabList\} className="tp-list"/g)?.length, 2);
  assert.match(read('src/components/MeetingDetails.tsx'), /ref=\{fadeFollowUpMessage\} className="mn-fu-msg /);
  for (const side of ['top', 'bottom']) {
    assert.ok(css.includes(`@property --ov-fade-${side} { syntax: "<length>"; inherits: false; initial-value: 0px; }`));
  }
  const rule = css.slice(css.indexOf('\n.overlay-scroll-fade {'));
  assert.match(rule.slice(0, 500), /mask-image: linear-gradient\(to bottom, transparent 0, #000 var\(--ov-fade-top\), #000 calc\(100% - var\(--ov-fade-bottom\)\), transparent 100%\);/);
});
