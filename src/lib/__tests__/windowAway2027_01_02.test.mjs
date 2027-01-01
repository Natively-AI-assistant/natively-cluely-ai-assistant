// Settings > Audio kept the microphone open for as long as its window was hidden (#886).
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WINDOW_AWAY_MS, watchWindowAway } from '../windowAway.ts';

function page(visibilityState = 'visible') {
  const looks = new Set();
  return {
    visibilityState, looks,
    addEventListener: (_, f) => looks.add(f), removeEventListener: (_, f) => looks.delete(f),
    turn(state) { this.visibilityState = state; for (const f of looks) f(); },
  };
}

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());

test('away after a while hidden, back at once', () => {
  const p = page(); const told = []; watchWindowAway(p, (a) => told.push(a));
  p.turn('hidden'); mock.timers.tick(WINDOW_AWAY_MS - 1);
  assert.deepEqual(told, [false]);
  mock.timers.tick(1); assert.deepEqual(told, [false, true]);
  p.turn('visible'); assert.deepEqual(told, [false, true, false]);
});

test('a short look at another app changes nothing', () => {
  const p = page(); const told = []; watchWindowAway(p, (a) => told.push(a));
  for (let i = 0; i < 5; i++) { p.turn('hidden'); mock.timers.tick(WINDOW_AWAY_MS - 1); p.turn('visible'); mock.timers.tick(WINDOW_AWAY_MS); }
  assert.ok(!told.includes(true));
});

test('hidden from the start counts, and nothing is told after the stop', () => {
  const p = page('hidden'); const told = []; const stop = watchWindowAway(p, (a) => told.push(a));
  stop(); mock.timers.tick(WINDOW_AWAY_MS); assert.deepEqual([told, p.looks.size], [[], 0]);
  watchWindowAway(p, (a) => told.push(a)); mock.timers.tick(WINDOW_AWAY_MS); assert.deepEqual(told, [true]);
});

test('the audio test in Settings runs only while its window is not away', () => {
  const src = readFileSync(new URL('../../components/SettingsOverlay.tsx', import.meta.url), 'utf8');
  assert.match(src, /const shouldRun = isOpen && activeTab === 'audio' && !!selectedInput && !windowAway;/);
  assert.match(src, /\}, \[isOpen, activeTab, selectedInput, windowAway\]\);/);
});
