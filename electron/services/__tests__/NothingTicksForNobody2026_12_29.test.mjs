// Standing work that nobody needed (2026-12-29): one interval a second for each of the twelve
// provider rate limiters, from the start of the app until it quits; six wake-ups a second for
// the freeze watch; and every transcript update sent to the launcher, which has no listener.
// Plain Node timers and threads: the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const dist = (f) => require(path.join(root, 'dist-electron/electron', f));
const { RateLimiter, createProviderRateLimiters, runAsBackgroundLlmWork } = dist('services/RateLimiter.js');

/** Runs `fn` and says how many timers it leaves running. */
async function timersLeft(fn) {
  const real = { setInterval, setTimeout, clearInterval, clearTimeout }, on = new Set();
  globalThis.setInterval = (f, ms) => { const t = real.setInterval(f, ms); on.add(t); return t; };
  globalThis.setTimeout = (f, ms) => { const t = real.setTimeout(() => { on.delete(t); f(); }, ms); on.add(t); return t; };
  globalThis.clearInterval = globalThis.clearTimeout = (t) => { on.delete(t); real.clearTimeout(t); };
  try { await fn(); return on.size; } finally { Object.assign(globalThis, real); for (const t of on) real.clearTimeout(t); }
}

test('a rate limiter keeps no timer while nothing waits for it', async () => {
  assert.equal(await timersLeft(() => { createProviderRateLimiters(); }), 0, 'twelve providers, at rest');
  assert.equal(await timersLeft(async () => { const l = new RateLimiter(1, 20); await l.acquire(); await l.acquire(); }), 0, 'after somebody had to wait');
  assert.equal(await timersLeft(async () => { const l = new RateLimiter(1, 0.01); await l.acquire(); const w = l.acquire(); l.destroy(); await assert.rejects(w); }), 0, 'after destroy');
});

test('whoever waits goes on when the token is there, not at the next full second', async () => {
  const l = new RateLimiter(1, 10);
  await l.acquire();
  const from = performance.now();
  await l.acquire();
  const waited = performance.now() - from;
  assert.ok(waited > 80 && waited < 600, `a token takes 100 ms, waited ${waited.toFixed(0)} ms`);
});

test('a live request that comes while background work holds off for longer is not held with it', async () => {
  const l = new RateLimiter(4, 5, { liveQuietMs: 900 });
  for (let i = 0; i < 4; i++) await l.acquire();
  const background = runAsBackgroundLlmWork(() => l.acquire());
  const from = performance.now();
  await l.acquire();
  assert.ok(performance.now() - from < 600, `waited ${(performance.now() - from).toFixed(0)} ms`);
  await background;
  assert.ok(performance.now() - from > 850, 'and the background work still waited for the meeting to go quiet');
});

test('the freeze watch wakes three times a second at most, and still tells sleep from a freeze', () => {
  const w = dist('diagnostics/freezeWatch.js');
  assert.ok(1000 / w.FREEZE_BEAT_MS + 1000 / w.FREEZE_TICK_MS <= 3);
  // A computer that slept shows as a pause of the watching thread. If that had to be longer than what
  // counts as a freeze, a short sleep would be reported as one (the clock runs on during it on Windows).
  assert.ok(w.FREEZE_STALL_MS >= 2 * w.FREEZE_TICK_MS && w.FREEZE_STALL_MS + w.FREEZE_BEAT_MS + w.FREEZE_TICK_MS < w.FREEZE_REPORT_MS);
  assert.match(w.FREEZE_WORKER_SOURCE, /gap > w\.stallMs/);
});

test('transcript updates go to the windows that show them', () => {
  const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
  const body = main.slice(main.indexOf('private emitTranscriptToSurfaces('), main.indexOf('Display-only transcript IPC with partial throttling'));
  assert.match(body, /getOverlayWindow\(\), 'native-audio-transcript'/);
  assert.match(body, /notesWindowHelper\.getWindow\(\), 'native-audio-transcript'/);
  assert.doesNotMatch(body, /getLauncherWindow/);
  // The launcher draws the notes window as a preview only, which listens to nothing.
  assert.match(fs.readFileSync(path.join(root, 'src/components/NotesWindow.tsx'), 'utf8'), /if \(preview \|\| !window\.electronAPI\?\.onNativeAudioTranscript\) return;/);
});
