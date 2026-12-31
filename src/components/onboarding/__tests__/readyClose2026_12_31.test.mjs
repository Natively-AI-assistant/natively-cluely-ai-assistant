/**
 * A card opened while the start screen still settles (2026-12-31). For the last
 * moments of its landing the start screen is a touch larger than it will be
 * (scale 1.0015), and a card opened by a quick click was measured so: 821.2 px
 * for one of 820. Its close was made ready at that size, fitted nothing, and was
 * worked out at the click: 36 ms, two frames; so was the next open.
 *
 * The real hook runs here (useGenieCard.ts with everything it uses) in the
 * stand-in page of mountInFakeDom.mjs. No platform input.
 *
 * Run: node --test src/components/onboarding/__tests__/readyClose2026_12_31.test.mjs
 */
import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from '../../__tests__/mountInFakeDom.mjs';

let code, app, parsed, waiting, scale;
before(async () => {
  code = await bundle(`
    import { useGenieCard } from './src/components/onboarding/useGenieCard';
    export function Host({ open, snapshots, onOpened }: any) {
      const g = useGenieCard(open, 'Card', { snapshots, onOpened });
      (globalThis as any).genieCard = g;
      return g.shown ? <div id="wrap" ref={g.wrapRef}><div id="shadow" ref={g.shadowRef} /><div id="card" ref={g.cardRef}><p>Hello</p></div><div id="bands" ref={g.bandsRef} /></div> : null;
    }`);
});
afterEach(async () => { if (app) await app.close(); app = null; });

function boot(platform) {
  app = start(code, { platform, reducedMotion: false });
  parsed = 0; waiting = new Map();
  const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const El = app.window.HTMLElement.prototype;
  // A card of 600 x 400 in the middle of the window, drawn at `scale`.
  const box = () => { const w = 600 * scale, h = 400 * scale, x = 400 - w / 2, y = 250 - h / 2; return { x, y, left: x, top: y, right: x + w, bottom: y + h, width: w, height: h }; };
  El.getBoundingClientRect = function () { return this.id === 'wrap' || this.id === 'card' ? box() : { ...box(), width: 0, height: 0 }; };
  El.animate = () => ({ finished: new Promise(() => {}), cancel() {}, commitStyles() {} });
  El.cloneNode = function (deep) {
    const copy = document.createElement(this.localName);
    for (const { name, value } of this.attributes) copy.setAttribute(name, value);
    Object.assign(copy.style, { ...this.style });
    if (deep) for (const c of this.childNodes) copy.appendChild(c.nodeType === 1 ? c.cloneNode(true) : document.createTextNode(c.data));
    return copy;
  };
  put('KeyframeEffect', class { constructor(a, keyframes, timing) { if (keyframes) { parsed++; Object.assign(this, { target: a, keyframes, timing }); } else Object.assign(this, a); } });
  put('Animation', class { constructor(effect) { this.target = effect.target; } play() {} cancel() {} });
  class Ctx { save() {} restore() {} beginPath() {} roundRect() {} rect() {} clip() {} drawImage() {} }
  put('CanvasRenderingContext2D', Ctx);
  El.getContext = function () { return new Ctx(); };
  put('CSSAnimation', class {}); put('CSSTransition', class {});
  let id = 0;
  put('requestIdleCallback', (fn) => { waiting.set(++id, fn); return id; });
  put('cancelIdleCallback', (n) => { waiting.delete(n); });
  Object.defineProperty(document, 'timeline', { get: () => ({ currentTime: performance.now() }), configurable: true });
}
const beIdle = () => { for (let i = 0; waiting.size && i < 5000; i++) { const [[n, fn]] = waiting; waiting.delete(n); fn({ timeRemaining: () => 50 }); } };
const until = async (is, most = 3000) => { const t = performance.now(); while (!is() && performance.now() - t < most) await app.pass(16); assert.ok(is()); };
const strips = () => app.find('#bands').children.length;
const picture = { bitmap: { width: 1200, height: 800, close() {} }, width: 600, height: 400 };
const snapshots = { forOpen: () => picture, forClose: async () => ({ ...picture }), settled: () => true };

for (const platform of ['darwin', 'win32']) {
  for (const [name, at] of [['opened at its own size', 1], ['opened while the start screen still settles', 1.0015]]) {
    test(`${platform}: a card ${name} closes, and opens again, on what was made ready while it stood`, async () => {
      scale = at;
      boot(platform);
      let opened = 0;
      const show = (open) => app.show('Host', { open, snapshots, onOpened: () => { opened++; } });
      await show(true);
      await until(() => strips() > 10);
      scale = 1; // the start screen stands before the card has poured out
      await until(() => opened === 1);
      await app.pass(50);
      beIdle();
      const made = parsed;
      let reported = 0;
      await app.act(async () => { globalThis.genieCard.closeThen(() => { reported++; }); });
      await until(() => strips() > 10);
      assert.equal(parsed - made, 0, 'effects worked out at the click that closes it');
      await until(() => reported);
      await show(false);
      await show(true);
      await until(() => strips() > 10);
      assert.equal(parsed - made, 0, 'effects worked out at the click that opens it again');
    });
  }
}
