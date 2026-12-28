/**
 * The first open of a popup card (2026-12-28). It stuttered and did not look as
 * designed: with no kept picture only the card's outline was bent, and the
 * graphics process built what it is drawn with in the middle of the movement.
 * Now the page draws a picture of the card itself, the card goes through its
 * poses unseen where that is needed, and pours out after.
 *
 * The real hook runs here (useGenieCard.ts with everything it uses) in the
 * stand-in page of mountInFakeDom.mjs, on stand-ins for the browser's drawing.
 *
 * Run: node --test src/components/onboarding/__tests__/firstOpen2026_12_28.test.mjs
 */
import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from '../../__tests__/mountInFakeDom.mjs';

let code;
before(async () => {
  code = await bundle(`
    import * as hook from './src/components/onboarding/useGenieCard';
    export { GenieModal } from './src/components/ui/GenieModal';
    export function Host({ open, snapshots, answersClick, onOpened }: any) {
      const g = hook.useGenieCard(open, 'Settings', { snapshots, answersClick, onOpened });
      (globalThis as any).genieCard = g; (globalThis as any).stillCopy = (hook as any)['stillCopy'];
      return g.shown ? <div id="wrap" ref={g.wrapRef}><div id="shadow" ref={g.shadowRef} /><div id="card" ref={g.cardRef}><p>Hello</p></div><div id="bands" ref={g.bandsRef} /></div> : null;
    }`);
});

let app, drawn, bitmaps, moves, shelf = new Map();
/** One start of the app. `draws`: this Chromium has drawElementImage. */
function boot({ platform = 'darwin', draws = true, paints = true, kept = null } = {}) {
  app = start(code, { platform, reducedMotion: false });
  drawn = []; bitmaps = [];
  const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const El = app.window.HTMLElement.prototype;
  const box = { x: 100, y: 50, left: 100, top: 50, right: 700, bottom: 450, width: 600, height: 400 };
  El.getBoundingClientRect = function () { return this.id === 'wrap' || this.id === 'card' ? box : { ...box, width: 0, height: 0 }; };
  El.animate = () => ({ finished: new Promise(() => {}), cancel() {}, commitStyles() {} });
  El.cloneNode = function (deep) {
    const copy = document.createElement(this.localName);
    for (const { name, value } of this.attributes) copy.setAttribute(name, value);
    Object.assign(copy.style, { ...this.style });
    if (deep) for (const c of this.childNodes) copy.appendChild(c.nodeType === 1 ? c.cloneNode(true) : document.createTextNode(c.data));
    return copy;
  };
  class Ctx { save() {} restore() {} beginPath() {} roundRect() {} rect() {} clip() {} drawImage() {} }
  if (draws) Ctx.prototype.drawElementImage = function (el) { drawn.push(el); };
  put('CanvasRenderingContext2D', Ctx);
  El.getContext = function () { return new Ctx(); };
  El.requestPaint = function () { if (paints) setTimeout(() => this.onpaint?.(), 16); };
  put('createImageBitmap', async (c) => { const b = { width: c.width, height: c.height, closed: false, close() { b.closed = true; } }; bitmaps.push(b); return b; });
  put('KeyframeEffect', class { constructor(a, keyframes, timing) { if (keyframes) Object.assign(this, { target: a, keyframes, timing }); else Object.assign(this, a); } });
  moves = [];
  put('Animation', class { constructor(effect) { this.target = effect.target; moves.push({ target: this.target, at: performance.now(), run: this }); } play() {} cancel() {} });
  put('CSSAnimation', class {}); put('CSSTransition', class {});
  put('requestIdleCallback', () => 0); put('cancelIdleCallback', () => {});
  Object.defineProperty(document, 'timeline', { get: () => ({ currentTime: performance.now() }), configurable: true });
  for (const [k, v] of shelf) localStorage.setItem(k, v);
  const opened = [];
  const snapshots = { forOpen: () => kept, forClose: async () => (kept ? { ...kept } : null), settled: () => true };
  const open = async (more = {}) => { await app.show('Host', { open: true, snapshots, answersClick: true, onOpened: () => opened.push(performance.now()), ...more }); };
  return { open, opened, shut: (more = {}) => app.show('Host', { open: false, snapshots, ...more }) };
}
const quit = async () => {
  shelf = new Map([['natively_drawn_before', localStorage.getItem('natively_drawn_before')]].filter(([, v]) => v));
  await app.close(); app = null;
};
afterEach(async () => { if (app) await app.close(); app = null; shelf = new Map(); });

const el = (id) => app.find(`#${id}`);
const strips = () => app.all('.genie-band').length;
/** Goes on until `is` holds; the milliseconds it took. */
const until = async (is, most = 3000) => { const t = performance.now(); while (!is() && performance.now() - t < most) await app.pass(16); return performance.now() - t; };
const seenPassing = () => el('wrap').style.clipPath.startsWith('inset(50%');
const picture = { bitmap: { width: 1200, height: 800, close() {} }, width: 600, height: 400 };

test('the very first open pours out as strips of a picture the page has drawn itself', async () => {
  const { open, opened } = boot();
  await open();
  await until(() => strips() > 0);
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0].textContent, 'Hello', 'a copy of the card');
  assert.notEqual(drawn[0], el('card'));
  assert.equal(strips(), 50, 'one strip for every 8 px');
  await until(() => opened.length);
  assert.equal(opened.length, 1);
  assert.equal(app.all('canvas').filter((c) => c.hasAttribute('layoutsubtree')).length, 0, 'nothing of the drawing is left');
  assert.equal(el('card').style.opacity, '1');
  await app.pass(1500);
  assert.equal(strips(), 0);
});

test('a click is answered by the dim at once, and the card is not to be clicked while unseen', async () => {
  const { open } = boot();
  await open();
  await app.pass(120);
  assert.equal(globalThis.genieCard.drawing, true);
  assert.ok(globalThis.genieCard.scrim.get() > 0.3, `dim at ${globalThis.genieCard.scrim.get()}`);
});

test('a card nobody asked for: no dim before it is seen', async () => {
  const { open, opened } = boot();
  await open({ answersClick: false });
  await until(seenPassing);
  assert.ok(globalThis.genieCard.scrim.get() <= 0.001);
  await until(() => opened.length);
  assert.equal(globalThis.genieCard.scrim.get(), 1);
});

test('unseen: behind the one-pixel hole at full strength, then too faint to see, and nothing of it stays', async () => {
  const { open, opened } = boot();
  await open();
  await until(seenPassing);
  assert.equal(el('bands').style.opacity, '1');
  assert.equal(el('card').style.opacity, '0', 'the card itself stays out of sight');
  await until(() => !seenPassing());
  assert.ok(Math.round(255 * Number(el('bands').style.opacity)) === 0 && Number(el('bands').style.opacity) > 0);
  assert.ok(Math.round(255 * Number(el('shadow').style.opacity)) === 0);
  await until(() => opened.length);
  assert.equal(el('wrap').style.clipPath, '');
  assert.equal(el('bands').style.transform, '');
  assert.equal(globalThis.genieCard.drawing, false);
});

test('macOS: the next start draws the picture, but does not go through the poses again', async () => {
  let run = boot();
  await run.open(); await until(() => run.opened.length);
  await quit();
  run = boot();
  await run.open();
  let passed = false;
  await until(() => { passed ||= seenPassing(); return run.opened.length; });
  assert.equal(drawn.length, 1);
  assert.equal(passed, false);
});

test('macOS: with a kept picture it goes through them once too, and after that starts at once', async () => {
  let run = boot({ kept: picture });
  await run.open();
  assert.ok(await until(seenPassing, 300) < 100);
  await until(() => run.opened.length);
  await quit();
  run = boot({ kept: picture });
  await run.open();
  assert.equal(globalThis.genieCard.drawing, false, 'no wait at all');
  assert.equal(drawn.length, 0);
});

test('Windows: once per start with its own picture; from a kept one a click starts it at once', async () => {
  for (let i = 0; i < 2; i++) {
    const run = boot({ platform: 'win32' });
    await run.open();
    assert.ok(await until(seenPassing) < 1000, `start ${i + 1}`);
    await until(() => run.opened.length);
    await quit();
  }
  const run = boot({ platform: 'win32', kept: picture });
  await run.open();
  assert.equal(globalThis.genieCard.drawing, false);
});

// Moved in the frame it is put up in, it was drawn squashed into the slot: by a program
// of its own (110 ms on a Mac that had not built it), and blurred once it stood.
test('an open: the shadow stands for one frame before it moves, on the clock of the strips', async () => {
  let run = boot({ kept: picture });
  await run.open(); await until(() => run.opened.length); await quit();
  run = boot({ kept: picture });
  await run.open();
  assert.equal(el('shadow').style.display, 'block');
  await until(() => moves.some((m) => m.target === el('shadow')), 200);
  const shadow = moves.find((m) => m.target === el('shadow')), strip = moves.find((m) => m.target?.className === 'genie-band');
  assert.ok(shadow.at - strip.run.startTime >= 16, `${shadow.at - strip.run.startTime} ms after the first frame`);
  assert.equal(shadow.run.startTime, strip.run.startTime);
});

test('a close: the shadow is seen from its first frame on, so it moves with the strips at once', async () => {
  const run = boot({ kept: picture });
  await run.open(); await until(() => run.opened.length); await app.pass(1500);
  moves.length = 0;
  await app.act(() => globalThis.genieCard.closeThen(() => {}));
  await until(() => moves.some((m) => m.target === el('shadow')), 400);
  const shadow = moves.filter((m) => m.target === el('shadow')).at(-1), strip = moves.filter((m) => m.target?.className === 'genie-band').at(-1);
  assert.equal(shadow.at, strip.run.startTime);
});

test('a Chromium that cannot draw it, or no frame to draw it in: the outline, as before', async () => {
  for (const over of [{ draws: false }, { paints: false }]) {
    const { open, opened } = boot(over);
    await open();
    const ms = await until(() => opened.length, 6000);
    assert.equal(opened.length, 1, JSON.stringify(over));
    assert.ok(ms < 4000, `${ms} ms`);
    assert.equal(strips(), 0);
    assert.equal(el('card').style.opacity, '1');
    await app.close(); app = null; shelf = new Map();
  }
});

test('closed before it was seen, it never pours out, and its picture is let go', async () => {
  const { open, opened } = boot();
  await open();
  await app.pass(48);
  let closed = 0;
  await app.act(() => globalThis.genieCard.closeThen(() => closed++));
  await app.pass(2500);
  assert.equal(closed, 1);
  assert.deepEqual(opened, []);
  assert.ok(bitmaps.every((b) => b.closed));
});

// The wait counted as movement already played: Escape after 0.7 s of it brought the finished
// card up, to pour it away again.
test('closed while it is still being prepared, however late: nobody ever sees the card, only the dim goes', async () => {
  for (const [genie, wait] of [[true, 100], [true, 700], [false, 100], [false, 700]]) {
    const { open, opened } = boot(); if (!genie) { localStorage.setItem('natively_genie_animation', 'off'); await app.act(() => app.window.dispatchEvent(Object.assign(new app.window.Event('storage'), { key: 'natively_genie_animation' }))); }
    const { requestAnimationFrame: raf, cancelAnimationFrame: caf } = globalThis; let n = 0; // never calm, never even: it goes on preparing
    globalThis.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), n++ % 2 ? 45 : 110); globalThis.cancelAnimationFrame = clearTimeout;
    await open(); await app.pass(wait);
    assert.deepEqual(opened, []);
    let closed = 0; const t = performance.now(), seen = []; await app.act(() => globalThis.genieCard.closeThen(() => closed++)); Object.assign(globalThis, { requestAnimationFrame: raf, cancelAnimationFrame: caf });
    while (!closed && performance.now() - t < 2500) {
      const c = el('card'); if (c && !seenPassing() && +(c.style.opacity || 1) > 0.01) seen.push(Math.round(performance.now() - t));
      await app.pass(16);
    }
    assert.deepEqual(seen, [], `genie ${genie}, closed after ${wait} ms`); assert.deepEqual(moves.filter((m) => m.at > t).map((m) => m.target?.className), [], 'nor does anything pour away');
    assert.equal(closed, 1); assert.ok(performance.now() - t < 500, 'at once');
    await app.close(); app = null; shelf = new Map();
  }
});

test('the dim takes a second click while the card is unseen, and it closes nothing; a card nobody asked for leaves the app usable', async () => {
  for (const answersClick of [true, false]) {
    boot();
    let closes = 0;
    await app.show('GenieModal', { open: true, label: 'Settings', backdropId: 'dim', answersClick, onBackdropClick: () => closes++, children: 'Hello' });
    await app.pass(32);
    assert.equal(el('dim').style.pointerEvents === 'none', !answersClick);
    await app.click(el('dim'));
    assert.equal(closes, 0);
    await app.pass(3500);
    assert.notEqual(el('dim').style.pointerEvents, 'none');
    await app.click(el('dim'));
    assert.equal(closes, 1);
    await app.close(); app = null; shelf = new Map();
  }
});

test('the launcher window, and only it, is given drawElementImage, on both systems', async () => {
  const helper = (await import('node:fs')).readFileSync(new URL('../../../../electron/WindowHelper.ts', import.meta.url), 'utf8');
  const [, launcher] = helper.match(/const launcherSettings[^=]*= \{([\s\S]*?)\n    \};?\n/) ?? [];
  assert.match(launcher, /\n        enableBlinkFeatures: 'CanvasDrawElement',\n      \},/, 'under no condition');
  assert.equal(helper.match(/enableBlinkFeatures:/g).length, 1);
});

test('the copy that is drawn stands where the card is going: arrivals at their end, only the card\'s own id', async () => {
  boot();
  await app.show('Host', { open: false });
  const card = document.createElement('div'); card.id = 'settings'; card.style.opacity = '0';
  card.appendChild(document.createElement('h3'));
  const row = card.appendChild(document.createElement('p')); row.id = 'row'; row.style.opacity = '0';
  const run = (iterations, end) => ({ playState: 'running', effect: { target: row, getTiming: () => ({ iterations }), getKeyframes: () => [{ opacity: '0', offset: 0 }, { opacity: end, offset: 1, easing: 'linear' }] } });
  card.getAnimations = () => [run(1, '0.9'), run(Infinity, '0.2')];
  const copy = globalThis.stillCopy(card, { top: 50, bottom: 450, width: 600, slotY: 794 });
  assert.equal(copy.children[1].style.opacity, '0.9', 'a row fading in is there; an endless loop does not count');
  assert.equal(row.style.opacity, '0', 'the card itself is left alone');
  assert.equal(copy.id, 'settings', 'styles hang on it');
  assert.equal(copy.children[1].id, '');
  assert.ok(copy.classList.contains('genie-still'), 'the style sheet stops what would start anew in it');
  assert.ok(/height:400px;visibility:visible;transform:none;clip-path:none;opacity:1;/.test(copy.style.cssText));
});

test('the copy shows what the card shows: scrolled as far, the same entry chosen; and the keyboard cannot reach it', async () => {
  const { open } = boot();
  let laid = null;
  await open();
  const list = el('card').appendChild(document.createElement('div')); list.scrollTop = 120;
  const select = el('card').appendChild(document.createElement('select')); select.selectedIndex = 2;
  await until(() => { laid ??= app.all('canvas').find((c) => c.hasAttribute('layoutsubtree')) ?? null; return laid; });
  const [copy] = laid.children;
  assert.equal(copy.children[1].scrollTop, 120);
  assert.equal(copy.children[2].selectedIndex, 2);
  assert.ok(laid.hasAttribute('inert') && laid.getAttribute('aria-hidden') === 'true');
});

test('the style sheet stops everything in a still copy', async () => {
  const css = (await import('node:fs')).readFileSync(new URL('../../../index.css', import.meta.url), 'utf8');
  assert.match(css, /\.genie-still, \.genie-still \*, \.genie-still \*::before, \.genie-still \*::after \{\s*animation: none !important;\s*transition: none !important;/);
});
