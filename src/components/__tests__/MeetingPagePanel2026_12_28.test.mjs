// 2026-12-28: the first meeting page after a start came in with a stop of 125
// to 180 ms, because the graphics process built its 37 small programs while it
// moved. It is now drawn on the grey surface first, too faint to see, and moves
// in after that. The real component runs here on stand-ins for React's two
// hooks, framer's div and the frames. No platform input.

import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
let source, page, list, presence, timers, drawn;

before(async () => {
  const out = await build({
    entryPoints: [path.join(ROOT, 'src/components/MeetingPagePanel.tsx')],
    bundle: true, format: 'cjs', platform: 'neutral', write: false, logLevel: 'silent', tsconfigRaw: { compilerOptions: { jsx: 'react' } }, target: 'es2022',
    plugins: [{ name: 'stand-ins', setup(b) {
      b.onResolve({ filter: /^(react|framer-motion)$|whenDrawn$/ }, (a) => ({ path: a.path, external: true }));
    } }],
  });
  source = out.outputFiles[0].text;
});

/** A freshly started app: the module remembers its first page. */
beforeEach(() => {
  timers = []; drawn = [];
  presence = { here: true, removed: 0, remove: () => { presence.removed++; } };
  let hooks = null;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState: (init) => {
      const h = hooks; const i = h.at++;
      if (!(i in h.cells)) h.cells[i] = typeof init === 'function' ? init() : init;
      return [h.cells[i], (v) => { if (h.cells[i] === v) return; h.cells[i] = v; h.render(); }];
    },
    useEffect: (fn, deps) => {
      const h = hooks; const i = h.at++;
      if (h.cells[i] && h.cells[i].deps.every((d, k) => d === deps[k])) return;
      h.after = () => { h.cells[i]?.undo?.(); h.cells[i] = { deps, undo: fn() }; };
    },
  };
  const module = { exports: {} };
  new Function('module', 'exports', 'require', 'setTimeout', 'clearTimeout', source)(
    module, module.exports,
    (id) => id === 'react' ? React : id === 'framer-motion' ? { motion: { div: 'motion.div' }, usePresence: () => [presence.here, presence.remove], useIsPresent: () => presence.here }
      : { whenDrawn: (done, cap) => { const d = { done, cap, called: false }; drawn.push(d); return () => { d.called = true; }; } },
    (fn, ms) => { const t = { fn, ms, off: false }; timers.push(t); return t; }, (t) => { t.off = true; });
  const drive = (draw) => {
    const h = { cells: {}, at: 0, after: null, seen: [], render() {
      h.at = 0; h.after = null; hooks = h;
      h.last = draw();
      h.seen.push(h.last.props.animate);
      h.after?.();
    }, close() { Object.values(h.cells).forEach((c) => c?.undo?.()); } };
    h.render();
    return h;
  };
  page = (still = false) => drive(() => module.exports.MeetingPagePanel({ still, variants: 'v', children: 'the page' }));
  list = (still = false) => drive(() => module.exports.MeetingListPanel({ still, recede: 'recede', settle: 'settle', children: 'the list' }));
});

test('the first page: the surface lands, the page is drawn unseen, then it moves in', () => {
  const p = page();
  assert.deepEqual(p.seen, ['covered']);
  assert.equal(drawn.length, 0, 'nothing is drawn while the surface still moves');
  assert.equal(p.last.props.style.visibility, 'hidden', 'and nothing is prepared for the screen');
  assert.equal(timers[0].ms, 170);
  timers[0].fn();
  assert.deepEqual(p.seen, ['covered', 'drawing']);
  assert.equal(p.last.props.style, undefined);
  assert.equal(drawn[0].cap, 800, 'never waits longer');
  drawn[0].done();
  assert.deepEqual(p.seen, ['covered', 'drawing', 'arrived']);
  assert.equal(p.last.props.exit, 'gone');
  assert.equal(p.last.props.variants, 'v');
});

test('every later page moves in at once', () => {
  page(); timers[0].fn(); drawn[0].done();
  assert.deepEqual(page().seen, ['shown']);
});

test('closed before it was drawn: everything is called off, and the next page is drawn first again', () => {
  const p = page();
  p.close();
  assert.ok(timers[0].off);
  const q = page(); timers[1].fn(); q.close();
  assert.ok(drawn[0].called);
  assert.deepEqual(page().seen, ['covered']);
});

test('closed again while it is still on its way out: it is not drawn for nothing, and does not count', () => {
  for (const stage of ['covered', 'drawing']) {
    const p = page();
    const landed = timers.at(-1);
    if (stage === 'drawing') landed.fn();
    presence.here = false; p.render();
    if (stage === 'covered') assert.ok(landed.off, 'the page is not drawn any more');
    else assert.ok(drawn.at(-1).called, 'no longer waited for');
    assert.equal(p.last.props.animate, stage);
    presence.here = true; p.close();
  }
  assert.deepEqual(page().seen, ['covered'], 'the next page is still the first');
});

test('before the first page the list goes once the surface has landed, and is drawn behind it', () => {
  const l = list();
  assert.equal(l.last.props.animate, 'settle');
  assert.equal(l.last.props.exit, undefined, 'it sees to its own way out');
  presence.here = false; l.render();
  assert.equal(l.last.props.animate, 'settle', 'still while the surface comes down');
  assert.equal(timers[0].ms, 170);
  timers[0].fn();
  assert.equal(l.last.props.animate, 'recede');
  assert.equal(presence.removed, 0);
  l.last.props.onAnimationComplete();
  assert.equal(presence.removed, 1);
});

test('back before the surface had landed: the list stays', () => {
  const l = list();
  presence.here = false; l.render();
  presence.here = true; l.render();
  assert.ok(timers[0].off);
  assert.equal(l.last.props.animate, 'settle');
  l.last.props.onAnimationComplete();
  assert.equal(presence.removed, 0);
});

test('back while it was going: it returns, and is not taken away', () => {
  const l = list();
  presence.here = false; l.render(); timers[0].fn();
  presence.here = true; l.render();
  assert.equal(l.last.props.animate, 'settle');
  l.last.props.onAnimationComplete();
  assert.equal(presence.removed, 0);
});

test('after the first page, and with less motion, the list goes with the surface as it always did', () => {
  const quiet = list(true);
  assert.equal(quiet.last.props.exit, 'recede');
  page(); timers[0].fn(); drawn[0].done();
  const l = list();
  assert.equal(l.last.props.initial, 'recede');
  assert.equal(l.last.props.exit, 'recede');
  presence.here = false; l.render();
  assert.equal(presence.removed, 1, 'only its own exit holds it');
  assert.equal(l.last.props.animate, 'settle');
});

test('with less motion there is nothing to wait for', () => {
  assert.deepEqual(page(true).seen, ['shown']);
});

test('the launcher has a pose for every stage, and nothing shows before the page moves', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/Launcher.tsx'), 'utf8');
  const part = (from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
  const veil = part('const veilVariants: Variants', '// The notes. This is where');
  const content = part('const contentVariants: Variants', '// The list keeps opacity 1');
  const veilMs = Number(/covered: \{ opacity: 1, transition: \{ duration: ([\d.]+)/.exec(veil)[1]) * 1000;
  assert.ok(src.includes('className={`visible absolute inset-0 ${NOTES_SURFACE}`}'), 'the surface shows in a hidden layer');
  assert.ok(veilMs < 170, 'the surface has landed before the page is drawn');
  assert.ok(/drawing: \{ opacity: 0\.999, transition: \{ duration: 0 \} \},\s+arrived: \{ opacity: 1 \},/.test(veil), 'what an opaque layer covers is not drawn');
  const hidden = /hidden: \{ opacity: 0, transform: '([^']+)' \},\s+covered: \{ opacity: 0, transform: '([^']+)' \}/.exec(content);
  assert.equal(hidden[1], hidden[2]);
  assert.ok(/drawing: \{ opacity: 0\.001, transform: 'translateX\(0px\) scale\(1\)', willChange: 'transform, opacity', transition: \{ duration: 0 \} \}/.test(content),
    'drawn in its own layer, at the size it arrives at');
  const arrived = /arrived: \{\s+opacity: 1,\s+transform: \['([^']+)', 'translateX\(0px\) scale\(1\)'\],\s+transition: \{ opacity: \{ duration: 0\.34, ease: 'easeOut' \}, transform: SETTLE \},\s+transitionEnd: \{ willChange: 'auto' \},/.exec(content);
  assert.equal(arrived[1], hidden[1], 'the same way in as every other page');
  assert.ok(/<MeetingListPanel\s+key="launcher"/.test(src) && /still=\{!!prefersReducedMotion\}\s+recede=\{listRecede\}\s+settle=\{listSettle\}/.test(src));
  assert.ok(/<MeetingPagePanel\s+key="details"\s+still=\{!!prefersReducedMotion\}/.test(src));
});
