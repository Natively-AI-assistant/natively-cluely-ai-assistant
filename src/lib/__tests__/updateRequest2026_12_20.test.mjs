// A request for the update card (a server notice's "Update" button,
// src/lib/updateRequest.mjs): honoured only by the next update check's answer,
// and only while recent; with no release, its fallback runs once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpdateRequestLatch, UPDATE_REQUEST_WINDOW_MS, UPDATE_REQUEST_FALLBACK_MS } from '../updateRequest.mjs';

function fakeClock() {
  let t = 1_000_000;
  const timers = new Map();
  let nextId = 1;
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: t + ms }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    advance(ms) {
      t += ms;
      for (const [id, tm] of [...timers]) if (tm.at <= t) { timers.delete(id); tm.fn(); }
    },
    pendingTimers: () => timers.size,
  };
}
const make = (clock) => createUpdateRequestLatch({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });

test('the window is about two minutes and the fallback comes well inside it', () => {
  assert.equal(UPDATE_REQUEST_WINDOW_MS, 120_000);
  assert.ok(UPDATE_REQUEST_FALLBACK_MS > 0 && UPDATE_REQUEST_FALLBACK_MS < UPDATE_REQUEST_WINDOW_MS);
});

test('without a request, update-available is not "asked for"', () => {
  const latch = make(fakeClock());
  assert.equal(latch.available(), false);
});

test('a recent request makes the next update-available "asked for", once', () => {
  const clock = fakeClock();
  const latch = make(clock);
  let fallbacks = 0;
  latch.request(() => { fallbacks++; });
  clock.advance(3_000);
  assert.equal(latch.available(), true);
  assert.equal(latch.available(), false, 'consumed');
  clock.advance(UPDATE_REQUEST_FALLBACK_MS * 2);
  assert.equal(fallbacks, 0, 'a found release cancels the fallback');
  assert.equal(clock.pendingTimers(), 0);
});

test('no release: the request ends, the fallback runs once, and a later update-available is ordinary', () => {
  const clock = fakeClock();
  const latch = make(clock);
  let fallbacks = 0;
  latch.request(() => { fallbacks++; });
  clock.advance(2_000);
  latch.noRelease();
  assert.equal(fallbacks, 1);
  clock.advance(UPDATE_REQUEST_FALLBACK_MS * 2);
  assert.equal(fallbacks, 1, 'the timer was cleared');
  clock.advance(3 * 24 * 3600 * 1000);
  assert.equal(latch.available(), false, 'days later an automatic update-available keeps every gate');
});

test('no answer at all: the fallback runs after the timeout and the request is over', () => {
  const clock = fakeClock();
  const latch = make(clock);
  let fallbacks = 0;
  latch.request(() => { fallbacks++; });
  clock.advance(UPDATE_REQUEST_FALLBACK_MS);
  assert.equal(fallbacks, 1);
  assert.equal(latch.available(), false);
  latch.noRelease();
  assert.equal(fallbacks, 1);
});

test('a request older than the window is never honoured, even if its timer never fired (throttled)', () => {
  const t = { v: 0 };
  const latch = createUpdateRequestLatch({ now: () => t.v, setTimer: () => 1, clearTimer: () => {} });
  let fallbacks = 0;
  latch.request(() => { fallbacks++; });
  t.v = UPDATE_REQUEST_WINDOW_MS + 1;
  assert.equal(latch.available(), false);
  latch.request(() => { fallbacks++; });
  t.v += UPDATE_REQUEST_WINDOW_MS + 1;
  latch.noRelease();
  assert.equal(fallbacks, 0, 'a stale request does not open anything');
});

test('a new request replaces the old one (one fallback, the newest)', () => {
  const clock = fakeClock();
  const latch = make(clock);
  const seen = [];
  latch.request(() => seen.push('first'));
  latch.request(() => seen.push('second'));
  latch.noRelease();
  clock.advance(UPDATE_REQUEST_FALLBACK_MS * 2);
  assert.deepEqual(seen, ['second']);
});

test('a request with no fallback is fine', () => {
  const clock = fakeClock();
  const latch = make(clock);
  latch.request();
  latch.noRelease();
  latch.request();
  clock.advance(UPDATE_REQUEST_FALLBACK_MS);
  assert.equal(latch.available(), false);
});
