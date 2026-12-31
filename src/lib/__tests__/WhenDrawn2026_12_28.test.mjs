// whenDrawn: a screen or card is drawn once, unseen, before it moves (2026-12-28).
//
// Every start the graphics process builds what the page is drawn with, and no
// frame moves meanwhile. Two things must hold: the wait ends once frames flow
// again, and it always ends, because the splash waits for it ("stuck at logo").
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { whenDrawn, CALM_MS, CALM_FRAME_MS, DRAWN_CAP_MS, STOPPED_FRAME_MS } from '../whenDrawn.ts';

let frames, now;
beforeEach((t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  frames = new Map(); now = 1000; let id = 0;
  t.mock.method(performance, 'now', () => now);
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

// A PC that needs 45 ms for every frame waited for the whole cap at each card, with the click answered by nothing but the dim.
test('a PC that is slow all the time does not wait for quick frames that never come', () => {
  let done = [], not = 0; whenDrawn((d) => done.push(d), 900, { evenlySlow: true, shown: () => false }); whenDrawn(() => not++, 900);
  frame(16); for (let i = 0; i < 6; i++) { assert.deepEqual(done, []); frame(45 + (i % 2) * 5); }
  assert.deepEqual(done, [false], 'and it does not count as drawn'); assert.equal(not, 0, 'only where it is asked for');
});
test('building is not a slow PC: it comes unevenly, or stands still', () => {
  let done = 0; whenDrawn(() => done++, 5000, { evenlySlow: true });
  for (const ms of [45, 110, 50, 45, 90, 45, 44, 16, 45, 46, 45, 47, 46, 150, 45, 46, 45, 44, 45]) frame(ms);
  assert.equal(done, 0);
});

// On the first start on a computer everything is built from nothing: 2.5 s for the
// launcher (M4). Going on at the cap put its landing right into that.
const busy = { busyCapMs: 4500 };

test('while the graphics process stands still the wait goes on past the cap, and ends once frames flow', (t) => {
  let done = 0; whenDrawn(() => done++, 1200, busy);
  const pass = (ms) => { t.mock.timers.tick(ms); frame(ms); };
  for (const ms of [16, 16, 420, 380, 450]) pass(ms);
  assert.equal(done, 0, 'frames 400 ms apart at the cap: still building');
  for (const ms of [300, 500]) pass(ms);
  assert.equal(done, 0);
  for (let ms = 0; ms < CALM_MS; ms += 16) pass(16);
  assert.equal(done, 0, 'between two pieces of work frames are quick for a moment too');
  for (let ms = 0; ms < 2 * CALM_MS; ms += 16) pass(16);
  assert.equal(done, 1);
});

test('one long standstill that is not over at the cap counts as well', (t) => {
  // measured: a frame after 60 ms, then none for 2.4 s
  let done = 0; whenDrawn(() => done++, 1200, busy);
  frame(16); frame(16); frame(30);
  now += 1138; t.mock.timers.tick(1200);
  assert.equal(done, 0);
  now += 1200; t.mock.timers.tick(1200); frame(0);
  assert.equal(done, 0);
  for (let ms = 0; ms <= CALM_MS; ms += 16) frame(16);
  assert.equal(done, 1);
});

test('that longer wait ends as well', (t) => {
  let done = 0; whenDrawn(() => done++, 1200, busy);
  for (let ms = 0; ms < 4400; ms += 400) { t.mock.timers.tick(400); frame(400); }
  assert.equal(done, 0);
  t.mock.timers.tick(200);
  assert.equal(done, 1);
});

test('a slow PC, whose frames come evenly but late, waits no longer than before', (t) => {
  assert.ok(STOPPED_FRAME_MS >= 100, 'ten frames a second is slow, not stopped');
  let done = 0; whenDrawn(() => done++, 1200, busy);
  for (let ms = 0; ms < 1200; ms += 80) { t.mock.timers.tick(80); frame(80); }
  assert.equal(done, 1);
});

// Measured: the launcher was put up, and the first frame came 2.4 s later. Taken for a
// covered window, whose frames never come, it was shown at 1.2 s, and landed blind.
test('no frame at all since the start: it may be building all the time, so it gets the longer wait; that ends too', (t) => {
  let done = 0; whenDrawn(() => done++, 1200, busy);
  now += 1200; t.mock.timers.tick(1200);
  assert.equal(done, 0);
  now += 1200; t.mock.timers.tick(1200); frame(0);
  for (let ms = 0; ms < CALM_MS; ms += 16) { assert.equal(done, 0); frame(16); }
  assert.equal(done, 1);
  let covered = 0; whenDrawn(() => covered++, 1200, busy); // nobody sees that window
  now += 1200; t.mock.timers.tick(1200); assert.equal(covered, 0); t.mock.timers.tick(3300);
  assert.equal(covered, 1);
});

// A page on which nothing changes sends no pictures on, so nothing holds its frames
// back: 40 of them came quickly while the graphics process stood still three times.
test('on a page that stands still every frame of the wait changes something, so that frames are held back while pictures are', () => {
  const kids = new Set(), dot = () => [...kids][0];
  globalThis.document = { body: { append: (e) => kids.add(e) }, createElement: () => { const e = { style: {}, setAttribute() {}, remove: () => kids.delete(e) }; return e; } };
  try {
    const cards = whenDrawn(() => {}); assert.equal(kids.size, 0, 'a card is moved by its poses'); cards();
    let done = 0; whenDrawn(() => done++, 1200, { still: true });
    assert.equal(kids.size, 1);
    assert.match(dot().style.cssText, /opacity:\s*0\.001/, 'not to be seen');
    assert.match(dot().style.cssText, /pointer-events:\s*none/);
    frame(16); const one = dot().style.transform; frame(16);
    assert.notEqual(dot().style.transform, one);
    frame(16); assert.equal(dot().style.transform, one);
    for (let ms = 0; ms <= CALM_MS; ms += 16) frame(16);
    assert.equal(done, 1); assert.equal(kids.size, 0, 'gone with the wait');
    const cancel = whenDrawn(() => {}, 1200, { still: true }); assert.equal(kids.size, 1); cancel(); assert.equal(kids.size, 0);
  } finally { delete globalThis.document; }
});

test('a short calm can be asked for', () => {
  let done = 0; whenDrawn(() => done++, 1200, { calmMs: 40 });
  for (let i = 0; i < 4; i++) frame(16);
  assert.equal(done, 1);
});

test('quiet frames count only once everything has been put on the page; the cap holds all the same', (t) => {
  let shown = false, done = 0; whenDrawn(() => done++, 1200, { shown: () => shown });
  for (let ms = 0; ms < 3 * CALM_MS; ms += 16) frame(16);
  assert.equal(done, 0);
  shown = true;
  for (let ms = 0; ms < CALM_MS; ms += 16) { assert.equal(done, 0); frame(16); }
  frame(16);
  assert.equal(done, 1);
  let never = 0; whenDrawn(() => never++, 1200, { shown: () => false });
  t.mock.timers.tick(1200);
  assert.equal(never, 1);
});

// Pictures are decoded on the side and drawn after everything else: on the launcher's
// first start quick frames came for 100 ms, the landing began, and then the program for
// its photos (150 + 135 ms) was built right in it.
test('after a standstill a longer calm can be asked for; a page that never stood still does not wait for it', () => {
  let built = 0; whenDrawn(() => built++, 1200, { ...busy, settleMs: 250 });
  frame(16); frame(400);
  for (let ms = 0; ms < 160; ms += 16) frame(16);
  assert.equal(built, 0, 'the photos are still to come');
  frame(150);
  for (let ms = 0; ms < 240; ms += 16) { frame(16); assert.equal(built, 0); }
  frame(16); frame(16);
  assert.equal(built, 1);
  let late = 0; whenDrawn(() => late++, 1200, { ...busy, settleMs: 250 });
  frame(400); // the first frame itself came late: that was a standstill as well
  for (let ms = 0; ms < 240; ms += 16) { frame(16); assert.equal(late, 0); }
  frame(16); assert.equal(late, 1);
  let known = 0; whenDrawn(() => known++, 1200, { ...busy, settleMs: 250 });
  for (let ms = 0; ms <= CALM_MS + 16; ms += 16) frame(16);
  assert.equal(known, 1);
});

test('it says whether the page has been drawn, or the wait ran out', (t) => {
  const said = []; whenDrawn((drawn) => said.push(drawn));
  for (let ms = 0; ms <= CALM_MS + 16; ms += 16) frame(16);
  whenDrawn((drawn) => said.push(drawn));
  t.mock.timers.tick(DRAWN_CAP_MS);
  assert.deepEqual(said, [true, false]);
});

test('cancelled: never done, nothing left running', (t) => {
  let done = 0; const cancel = whenDrawn(() => done++);
  frame(16); cancel();
  assert.equal(frames.size, 0);
  t.mock.timers.tick(DRAWN_CAP_MS); frame(16);
  assert.equal(done, 0);
});
