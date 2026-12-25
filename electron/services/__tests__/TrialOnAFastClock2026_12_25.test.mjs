// The free trial on a computer whose clock runs ahead (2026-12-25).
//
// A trial is 30 minutes of the server's time and was judged by the computer's: 45 minutes
// ahead (the wrong time zone, the time set by hand) and a new user's only trial was over the
// moment it began, "That was the trial", with 30 minutes left on the server. 20 minutes ahead
// left ten. The times are moved onto the computer's clock now when the trial starts.
//
// The compiled handlers with a stand-in server that keeps the right time. No platform branch:
// the same on macOS and Windows.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadIpcHandlers, ROOT } from './autoTrialHarness.mjs';

const require = createRequire(import.meta.url);
const { onThisClock, createTrialClock, trialIsOver } = require(path.join(ROOT, 'dist-electron/electron/services/trialClock.js'));
const MIN = 60_000;
const RealDate = Date;
const realPerformanceNow = performance.now.bind(performance);
let ahead = 0; let passed = 0;
const serverNow = () => RealDate.now() + passed;

let h; let row = null;
before(() => {
  h = loadIpcHandlers('trial-fast-clock');
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(serverNow() + ahead); }
    static now() { return serverNow() + ahead; }
  };
  performance.now = () => realPerformanceNow() + passed;
  globalThis.fetch = async (url) => {
    const answer = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', date: new RealDate(serverNow()).toUTCString() } });
    const times = () => ({ started_at: new RealDate(row).toISOString(), expires_at: new RealDate(row + 30 * MIN).toISOString() });
    const left = () => Math.max(0, row + 30 * MIN - serverNow());
    if (String(url).endsWith('/v1/trial/start')) {
      const again = row !== null;
      row ??= serverNow();
      return answer({ ok: true, trial_token: 'tok', ...times(), expired: left() === 0, already_used: again, usage: {}, limits: { duration_ms: 30 * MIN } });
    }
    if (String(url).endsWith('/v1/trial/status')) return answer({ ok: true, ...times(), remaining_ms: left(), expired: left() === 0, usage: {}, limits: {} });
    return new Response('{}', { status: 503 });
  };
});
after(() => { globalThis.Date = RealDate; performance.now = realPerformanceNow; });

const call = (channel, ...args) => h.handlers.get(channel)({ sender: {} }, ...args);
const minutesLeft = (iso) => Math.round((RealDate.parse(iso) - Date.now()) / MIN);

for (const minutes of [0, 2, 20, 45, 300]) {
  test(`${minutes} minutes ahead: 30 minutes of trial, no less and no more`, async () => {
    ahead = minutes * MIN; passed = 0; row = null; h.sends.length = 0;
    const started = await call('trial:start', 'settings');
    assert.equal(minutesLeft(started.expires_at), 30);
    assert.equal(minutesLeft(h.sends.find((s) => s.channel === 'trial-started').data.expiresAt), 30, 'what every window hears');

    const status = await call('trial:status');
    assert.deepEqual([status.expired, minutesLeft(status.expires_at)], [false, 30]);
    passed = 10 * MIN;
    const later = await call('trial:status');
    assert.equal(later.expires_at, started.expires_at, 'one end time throughout: a card closed for this trial stays closed');
    const local = await call('trial:get-local');
    assert.deepEqual([local.hasToken, local.expired, minutesLeft(local.expiresAt)], [true, false, 20]);

    // Asked for again: the same trial with the 20 minutes it has left.
    assert.equal(minutesLeft((await call('trial:start', 'settings')).expires_at), 20);
    passed = 29 * MIN;
    assert.equal((await call('trial:get-local')).expired, false);
    passed = 31 * MIN;
    assert.equal((await call('trial:get-local')).expired, true);
  });
}

test('the clock put right during the trial: it still ends after its 30 minutes', () => {
  const start = RealDate.parse('2026-12-25T10:00:00Z');
  let wall = start + 45 * MIN; let mono = 0; let saved;
  const mine = onThisClock({ started_at: '2026-12-25T10:00:00.000Z', expires_at: '2026-12-25T10:30:00.000Z' }, 'Fri, 25 Dec 2026 10:00:00 GMT', wall);
  assert.deepEqual(mine, { started_at: '2026-12-25T10:45:00.000Z', expires_at: '2026-12-25T11:15:00.000Z' });
  const clock = createTrialClock({ startedAt: () => mine.started_at, load: () => saved, save: (ms) => { saved = ms; } }, { wallNow: () => wall, monoNow: () => mono });
  const over = () => trialIsOver({ token: 't', expiresAt: mine.expires_at }, clock.now());
  assert.equal(over(), false);
  wall = start + 5 * MIN; mono = 5 * MIN;   // the time was corrected
  assert.equal(over(), false);
  wall = start + 29 * MIN; mono = 29 * MIN;
  assert.equal(over(), false);
  wall = start + 31 * MIN; mono = 31 * MIN;
  assert.equal(over(), true);
});

test('an answer without a readable Date, a clock behind, and seconds on the way change nothing', () => {
  const data = { started_at: '2026-12-25T10:00:00.000Z', expires_at: '2026-12-25T10:30:00.000Z', ok: true };
  const at = RealDate.parse('2026-12-25T10:00:00Z');
  for (const [date, now] of [[null, at + 45 * MIN], [undefined, at], ['soon', at + 45 * MIN], ['Fri, 25 Dec 2026 10:00:00 GMT', at - 45 * MIN], ['Fri, 25 Dec 2026 10:00:00 GMT', at + 12_000]]) {
    assert.equal(onThisClock(data, date, now), data);
  }
  assert.equal(onThisClock(null, 'Fri, 25 Dec 2026 10:00:00 GMT', at + 45 * MIN), null);
  assert.deepEqual(onThisClock({ ok: false }, 'Fri, 25 Dec 2026 10:00:00 GMT', at + 45 * MIN), { ok: false, started_at: undefined, expires_at: undefined });
});
