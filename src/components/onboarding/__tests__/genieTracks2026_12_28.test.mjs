// 2026-12-28: a card's pour is worked out once and kept. Every open and close
// used to work out some 6,300 matrices and have the browser parse them, about
// 35 ms of the main thread right after the click, always with the same result.
// The real genieTracks.ts runs here (bundled by esbuild) on stand-ins for the
// browser's animation classes. No platform input.

import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { genieBandRows, genieTrack } from '../genieMotion.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const linear = (t) => t;
const GEOM = { top: 100, bottom: 700, width: 820, slotY: 794 };
const ROWS = genieBandRows(600, 75);
const OPEN = { from: 1, to: 0, durationMs: 650, ease: linear };
const CLOSE = { from: 0, to: 1, durationMs: 600, ease: linear };

let parsed = 0; // effects made from keyframes: the slow way
class KeyframeEffect {
  constructor(a, keyframes, timing) {
    if (a instanceof KeyframeEffect) { this.keyframes = a.keyframes; this.timing = a.timing; this.target = a.target; return; }
    parsed++;
    Object.assign(this, { target: a, keyframes, timing });
  }
}
class Animation {
  constructor(effect, timeline) { Object.assign(this, { effect, timeline, played: false }); }
  play() { this.played = true; }
}

let load, m;
let timer = null; // the one timer that is running
let idle = null, clock = 0; // the one idle callback that waits, and a clock that runs 1 ms at every look
/** The browser is idle once, for `left` ms. */
const beIdle = (left = 50) => { const run = idle; idle = null; run?.({ timeRemaining: () => left }); };
before(async () => {
  const out = await build({
    stdin: { contents: `export * from './src/components/onboarding/genieTracks';`, resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'cjs', platform: 'neutral', write: false, logLevel: 'silent',
  });
  load = () => {
    const module = { exports: {} };
    new Function('module', 'exports', 'KeyframeEffect', 'Animation', 'document', 'setTimeout', 'clearTimeout',
      'requestIdleCallback', 'cancelIdleCallback', 'performance', out.outputFiles[0].text)(
      module, module.exports, KeyframeEffect, Animation, { timeline: 'the page' },
      (fn, ms) => { timer = { fn, ms }; return timer; }, (t) => { if (t && t === timer) timer = null; },
      (fn) => { idle = fn; return fn; }, (fn) => { if (fn === idle) idle = null; }, { now: () => clock++ });
    return module.exports;
  };
});
beforeEach(() => { m = load(); parsed = 0; timer = null; idle = null; clock = 0; });

test('the keyframes are the track itself: every band, the band layer, then the shadow', () => {
  const track = genieTrack(1, 0, linear, 650, GEOM, ROWS);
  const effects = m.genieEffects(OPEN, GEOM, ROWS);
  assert.equal(effects.length, ROWS.length + 2);
  ROWS.forEach((_, b) => assert.deepEqual(effects[b].keyframes, track.bands[b].map((t, i) => ({ transform: t, offset: track.offsets[i] }))));
  assert.deepEqual(effects.at(-2).keyframes, track.layerOpacity.map((o, i) => ({ opacity: String(o), offset: track.offsets[i] })));
  assert.deepEqual(effects.at(-1).keyframes,
    track.shadowTransform.map((t, i) => ({ transform: t, opacity: String(track.shadowOpacity[i]), offset: track.offsets[i] })));
  for (const e of effects) {
    assert.deepEqual(e.timing, { duration: 650, fill: 'both' });
    assert.ok(e.keyframes.every((k) => !k.easing), 'blended linearly between samples');
  }
});

test('the same card again: nothing is worked out a second time', () => {
  const first = m.genieEffects(OPEN, GEOM, ROWS);
  const made = parsed;
  assert.equal(m.genieEffects({ ...OPEN, ease: (t) => t }, { ...GEOM }, genieBandRows(600, 75)), first);
  assert.equal(parsed, made);
});

test('another direction, size, place or window height is another track', () => {
  const first = m.genieEffects(OPEN, GEOM, ROWS);
  assert.notEqual(m.genieEffects(CLOSE, GEOM, ROWS), first);
  for (const change of [{ top: 101 }, { bottom: 701 }, { width: 821 }, { slotY: 795 }]) {
    assert.notEqual(m.genieEffects(OPEN, { ...GEOM, ...change }, ROWS), first, JSON.stringify(change));
  }
});

test('a close that takes over mid-open is worked out for that moment, and pushes nothing out', () => {
  const kept = m.genieEffects(CLOSE, GEOM, ROWS);
  for (let i = 1; i <= 10; i++) {
    const own = m.genieEffects({ ...CLOSE, from: i / 20 }, GEOM, ROWS);
    assert.notEqual(own, kept);
    assert.deepEqual(own[0].keyframes[0].transform, genieTrack(i / 20, 1, linear, 600, GEOM, ROWS).bands[0][0]);
  }
  assert.equal(m.genieEffects(CLOSE, GEOM, ROWS), kept);
});

test('only a few are kept, the ones used last', () => {
  const at = (top) => m.genieEffects(OPEN, { ...GEOM, top }, ROWS);
  const first = at(0), second = at(1);
  for (let i = 2; i < m.KEPT_TRACKS; i++) at(i);
  assert.equal(at(0), first);
  at(99);
  assert.equal(at(0), first, 'used again: still there');
  assert.notEqual(at(1), second, 'the one unused longest had to go');
});

test('let go a minute after the last use, but never while a card is up', () => {
  const first = m.genieEffects(OPEN, GEOM, ROWS);
  assert.equal(timer.ms, 60_000);
  const before = timer;
  assert.equal(m.genieEffects(OPEN, GEOM, ROWS), first);
  assert.notEqual(timer, before, 'every use starts the minute anew');

  const one = m.holdTracks(), two = m.holdTracks();
  m.genieEffects(CLOSE, GEOM, ROWS);
  assert.equal(timer, null, 'a card is up');
  one(); one();
  assert.equal(timer, null, 'the other card is still up');
  two();
  assert.equal(m.genieEffects(OPEN, GEOM, ROWS), first);
  timer.fn();
  assert.notEqual(m.genieEffects(OPEN, GEOM, ROWS), first, 'worked out again');
});

test('a run plays copies: the kept effect never gets a target', () => {
  const [kept] = m.genieEffects(OPEN, GEOM, ROWS);
  const band = {}, other = {};
  const a = m.playEffect(kept, band), b = m.playEffect(kept, other);
  assert.equal(kept.target, null);
  assert.notEqual(a.effect, b.effect);
  assert.equal(a.effect.target, band);
  assert.equal(b.effect.target, other);
  assert.equal(a.effect.keyframes, kept.keyframes);
  assert.ok(a.played && b.played);
  assert.equal(a.timeline, 'the page');
});

// In one go a run was 19 ms of the main thread on an M4, longer than a frame, right
// after a card had landed: a picture the page draws itself (the fireworks) stood still.
test('made ready at rest a little at a time, never more than fits between two frames', () => {
  m.readyEffects([CLOSE, OPEN], GEOM, ROWS);
  assert.equal(parsed, 0, 'nothing yet: the card has just landed');
  let slices = 0, most = 0;
  while (idle) {
    const before = parsed, began = clock;
    beIdle();
    slices++;
    most = Math.max(most, parsed - before);
    assert.ok(clock - began <= 8, `${clock - began} ms at a stretch`);
  }
  assert.ok(slices > 40, `${slices} slices`);
  assert.ok(most <= 8, `${most} effects in one slice`);
  assert.equal(parsed, 2 * (ROWS.length + 2));
});

test('what was made ready is what the click takes, and the same as worked out in one go', () => {
  m.readyEffects([CLOSE, OPEN], GEOM, ROWS);
  while (idle) beIdle();
  const made = parsed;
  const close = m.genieEffects(CLOSE, GEOM, ROWS), open = m.genieEffects(OPEN, GEOM, ROWS);
  assert.equal(parsed, made, 'nothing is worked out at the click');
  const fresh = load();
  assert.deepEqual(close.map((e) => [e.keyframes, e.timing]), fresh.genieEffects(CLOSE, GEOM, ROWS).map((e) => [e.keyframes, e.timing]));
  assert.deepEqual(open.map((e) => [e.keyframes, e.timing]), fresh.genieEffects(OPEN, GEOM, ROWS).map((e) => [e.keyframes, e.timing]));
});

test('a page that is never idle for long still gets there', () => {
  m.readyEffects([CLOSE], GEOM, ROWS);
  for (let i = 0; idle && i < 1000; i++) beIdle(0);
  assert.equal(idle, null);
  assert.equal(parsed, ROWS.length + 2);
});

test('called off when the card goes: nothing more is worked out, and nothing half-made is kept', () => {
  const callOff = m.readyEffects([CLOSE, OPEN], GEOM, ROWS);
  for (let i = 0; i < 25; i++) beIdle();
  callOff();
  assert.equal(idle, null);
  const before = parsed;
  assert.equal(m.genieEffects(CLOSE, GEOM, ROWS).length, ROWS.length + 2);
  assert.equal(parsed - before, ROWS.length + 2);
});

test('a run that is kept already is not worked out again', () => {
  m.genieEffects(OPEN, GEOM, ROWS); m.genieEffects(CLOSE, GEOM, ROWS);
  const made = parsed;
  m.readyEffects([CLOSE, OPEN], GEOM, ROWS);
  while (idle) beIdle();
  assert.equal(parsed, made);
});

test('at rest the close and the next open are made ready, and called off when the card goes', () => {
  const hook = fs.readFileSync(path.join(ROOT, 'src/components/onboarding/useGenieCard.ts'), 'utf8');
  assert.ok(hook.includes("if (motion === 'genie') callOff = readyTracks();"));
  assert.ok(hook.includes('return readyEffects([closeRun(0), openRun()], geom, imageRows('));
  assert.ok(hook.includes('stop = () => { a.stop(); b.stop(); callOff(); };'));
  assert.ok(hook.includes("const letTracksGo = motion === 'genie' ? holdTracks() : () => {};"));
  assert.ok(hook.includes('return () => { live = false; stop(); letTracksGo(); clearBands();'));
});
