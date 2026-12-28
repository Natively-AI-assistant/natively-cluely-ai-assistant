/**
 * The launcher panel's change of slides (2026-12-28). It moved with `scale`, which
 * framer sets frame by frame, so the slide was drawn anew 30 times; and the gold
 * light of the premium slide was built by the graphics process in the middle of it
 * (130 ms without a new frame, once per computer on a Mac).
 *
 * Run: node --test src/components/__tests__/FeatureSpotlightTurn2026_12_28.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

let app, played = [];
before(async () => {
  app = start(await bundle(`export { FeatureSpotlight } from './src/components/FeatureSpotlight';`), { reducedMotion: false });
  // The browser's own animations, as framer asks for them.
  app.window.HTMLElement.prototype.animate = function (keyframes, timing) {
    played.push({ el: this, keyframes });
    const a = { finished: null, cancel() {}, pause() {}, play() {}, commitStyles() {}, playState: 'running', currentTime: 0, effect: { getTiming: () => timing, getComputedTiming: () => timing } };
    a.finished = new Promise((r) => { setTimeout(() => { a.playState = 'finished'; r(a); a.onfinish?.(); }, timing?.duration ?? 0); });
    return a;
  };
  await app.show('FeatureSpotlight');
});
after(() => app.close());

const glows = () => app.all('div').filter((d) => d.className.includes('blur-[60px]')).map((d) => d.parentElement);
const slides = () => app.all('div').filter((d) => d.className.includes('px-7') && d.className.includes('z-10'));

test('the first slide stands there with the light behind it, too faint to see and on a layer of its own', () => {
  assert.equal(slides().length, 1);
  const [glow] = glows();
  assert.equal(glows().length, 1);
  assert.ok(Number(glow.style.opacity) > 0 && Math.round(255 * Number(glow.style.opacity)) === 0);
  assert.equal(glow.style.willChange, 'opacity', 'drawn into the slide itself it is built with other programs, and the turn builds its own again');
  assert.ok(glow.className.includes('pointer-events-none'));
});

// With the pointer near one at the start, it came in during the landing: three stops of 117 to
// 150 ms. Too faint to be seen does not do for glass (what lies behind it is left out then), so
// the launcher shows both once while it is drawn under the splash (App.tsx, index.css).
test('the glass arrows can be shown without the pointer, all at once', () => {
  for (const l of ['Previous card', 'Next card']) {
    const c = app.find(`button[aria-label="${l}"]`).className.split(/\s+/);
    assert.ok(c.includes('near-pointer-only') && c.includes('opacity-0'), c.join(' '));
  }
});

test('a turn moves the slides as one transform the compositor can play, and never sets their scale by hand', async () => {
  played = [];
  for (let ms = 0; ms < 12000 && slides().length < 2; ms += 100) await app.pass(100); // the first slide stands 10 s at most
  assert.equal(slides().length, 2, 'one going, one coming');
  await app.pass(32);
  const moved = played.filter((p) => p.keyframes.transform);
  assert.deepEqual(moved.map((m) => m.keyframes.transform.join(' to ')).sort(), ['scale(0.95) to scale(1)', 'scale(1) to scale(1.05)']);
});

test('the light comes up to one step below full: solid it is drawn by another program, built as it gets there', async () => {
  for (let ms = 0; ms < 3000; ms += 100) await app.pass(100);
  const lit = glows().filter((g) => Number(g.style.opacity) > 0.5);
  assert.equal(lit.length, 1);
  assert.equal(Math.round(255 * Number(lit[0].style.opacity)), 254, `${lit[0].style.opacity}`);
});
