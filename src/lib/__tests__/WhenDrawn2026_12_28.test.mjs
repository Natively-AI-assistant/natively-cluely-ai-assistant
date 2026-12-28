// whenDrawn: a screen or card is drawn once, unseen, before it moves (2026-12-28).
//
// Every start the graphics process builds what the page is drawn with, and no
// frame moves meanwhile. Two things must hold: the wait ends once frames flow
// again, and it always ends, because the splash waits for it ("stuck at logo").
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { whenDrawn, CALM_MS, CALM_FRAME_MS, DRAWN_CAP_MS } from '../whenDrawn.ts';

let frames, now;
beforeEach((t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  frames = new Map(); now = 1000; let id = 0;
  globalThis.requestAnimationFrame = (f) => { frames.set(++id, f); return id; };
  globalThis.cancelAnimationFrame = (i) => { frames.delete(i); };
});
afterEach(() => { delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame; });
/** One frame, `ms` after the last one. */
const frame = (ms) => { now += ms; const f = [...frames.values()]; frames.clear(); f.forEach((g) => g(now)); };

test('done once frames have come quickly for a while, and only once', (t) => {
  let done = 0; whenDrawn(() => done++);
  for (let ms = 0; ms < CALM_MS; ms += 16) { frame(16); assert.equal(done, 0, `too early at ${ms}`); }
  frame(16); frame(16);
  assert.equal(done, 1);
  assert.equal(frames.size, 0, 'asks for no more frames');
  t.mock.timers.tick(DRAWN_CAP_MS * 2);
  assert.equal(done, 1);
});

test('the first quick frames before the drawing begins do not count', () => {
  let done = 0; whenDrawn(() => done++);
  frame(7); frame(9); frame(10); frame(560); // measured: 24, 33, 43 ms, then nothing until 615
  assert.equal(done, 0);
  for (let i = 0; i < 5; i++) frame(10);
  assert.equal(done, 0, 'calm starts again after the pause');
  for (let i = 0; i < 5; i++) frame(10);
  assert.equal(done, 1);
});

test('a 30 Hz screen is calm too', () => {
  assert.ok(CALM_FRAME_MS > 1000 / 30);
  let done = 0; whenDrawn(() => done++);
  for (let i = 0; i < 4; i++) frame(33.4);
  assert.equal(done, 1);
});

test('no frames at all (a covered window), or only slow ones: it ends with the cap', (t) => {
  let covered = 0, slow = 0; whenDrawn(() => covered++);
  whenDrawn(() => slow++, 500);
  t.mock.timers.tick(499); frame(200); assert.equal(slow, 0);
  t.mock.timers.tick(1); assert.equal(slow, 1); assert.equal(covered, 0);
  t.mock.timers.tick(DRAWN_CAP_MS - 500); assert.equal(covered, 1);
  assert.ok(DRAWN_CAP_MS <= 1500, 'the splash waits for this');
});

test('cancelled: never done, nothing left running', (t) => {
  let done = 0; const cancel = whenDrawn(() => done++);
  frame(16); cancel();
  assert.equal(frames.size, 0);
  t.mock.timers.tick(DRAWN_CAP_MS); frame(16);
  assert.equal(done, 0);
});
