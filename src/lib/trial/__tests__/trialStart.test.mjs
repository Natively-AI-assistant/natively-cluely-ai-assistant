// What a trial:start reply means for the Free-trial promo (toaster policy
// Phase 3, docs/superpowers/specs/2026-09-26-toaster-policy-design.md §6 rows
// 7-8). Replies are main's trial:start shapes (electron/ipcHandlers.ts) and
// the server codes the Settings card already handles (NativelyApiSettings).
//
// Run: node --experimental-strip-types --test src/lib/trial/__tests__/trialStart.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyTrialStart, startTrialWithRetry, trialRefusal } from '../trialStart.mjs';

const rows = [
  ['a stored token', { ok: true, hasToken: true, persisted: true }, 'started'],
  ['a stored token (persisted not reported)', { ok: true, hasToken: true }, 'started'],
  ['the server says the trial is used up', { ok: true, expired: true, hasToken: false }, 'unavailable'],
  ['already used on this device', { ok: true, already_used: true, expired: true }, 'unavailable'],
  ['IP limit', { ok: false, error: 'trial_ip_limit', status: 403 }, 'unavailable'],
  // Asked for by hand while the server's daily ceiling is reached: "try again later", never "already used".
  ['the day\'s ceiling on new trials', { ok: false, error: 'trial_daily_limit', status: 403 }, 'rate_limited'],
  ['already_used code', { ok: false, error: 'already_used', status: 409 }, 'unavailable'],
  ['trial_already_used code', { ok: false, error: 'trial_already_used', status: 409 }, 'unavailable'],
  ['trial_expired code', { ok: false, error: 'trial_expired', status: 410 }, 'unavailable'],
  ['rate limited by code', { ok: false, error: 'trial_start_rate_limited', status: 429 }, 'rate_limited'],
  ['rate limited by status', { ok: false, error: 'request_failed', status: 429 }, 'rate_limited'],
  ['server error', { ok: false, error: 'request_failed', status: 503 }, 'failed'],
  ['network error', { ok: false, error: 'fetch failed' }, 'failed'],
  ['timeout', { ok: false, error: 'The operation was aborted due to timeout' }, 'failed'],
  ['no device id', { ok: false, error: 'hardware_id_unavailable' }, 'failed'],
  ['ok but no token', { ok: true, hasToken: false }, 'failed'],
  // The trial runs this session (main keeps the token in memory and has
  // announced it); the start endpoint is idempotent per device, so "failed"
  // would only loop. Settings warns about the unsaved token (final review I1).
  ['token that could not be stored', { ok: true, hasToken: true, persisted: false }, 'started'],
  ['no reply at all', undefined, 'failed'],
];
for (const [name, res, want] of rows) {
  test(`classifyTrialStart: ${name} → ${want}`, () => {
    assert.equal(classifyTrialStart(res), want);
  });
}

function fakeStart(replies) {
  const calls = { n: 0 };
  const start = async () => { const r = replies[Math.min(calls.n, replies.length - 1)]; calls.n += 1; if (r instanceof Error) throw r; return r; };
  return { start, calls };
}
const waits = () => { const log = []; return { log, wait: async (ms) => { log.push(ms); } }; };

test('startTrialWithRetry: our error is retried once after 3 s', async () => {
  const { start, calls } = fakeStart([{ ok: false, error: 'fetch failed' }, { ok: true, hasToken: true }]);
  const w = waits();
  assert.equal(await startTrialWithRetry(start, w.wait), 'started');
  assert.equal(calls.n, 2);
  assert.deepEqual(w.log, [3000]);
});

test('startTrialWithRetry: a second failure is reported, never a third try', async () => {
  const { start, calls } = fakeStart([{ ok: false, error: 'request_failed', status: 502 }]);
  const w = waits();
  assert.equal(await startTrialWithRetry(start, w.wait), 'failed');
  assert.equal(calls.n, 2);
});

test('startTrialWithRetry: a thrown IPC error counts as our error', async () => {
  const { start, calls } = fakeStart([new Error('ipc gone'), { ok: true, hasToken: true }]);
  assert.equal(await startTrialWithRetry(start, waits().wait), 'started');
  assert.equal(calls.n, 2);
});

for (const [kind, reply] of [['unavailable', { ok: true, expired: true }], ['rate_limited', { ok: false, error: 'trial_start_rate_limited' }], ['started', { ok: true, hasToken: true }]]) {
  test(`startTrialWithRetry: ${kind} is final, no retry`, async () => {
    const { start, calls } = fakeStart([reply]);
    const w = waits();
    assert.equal(await startTrialWithRetry(start, w.wait), kind);
    assert.equal(calls.n, 1);
    assert.deepEqual(w.log, []);
  });
}

// The card's sentences (TRIAL_START_COPY) left with the card on 2026-10-09: the
// overlay's fallback banner says its own, translated, in src/i18n.trial.ts.

test('a refusal is worded, and only "this device has had its trial" is remembered', () => {
  // Settings used to file "too many trials from this network" and "too many
  // attempts this hour" under a used-up trial: it wrote the local claim and
  // showed a trial that had ended, for a device that had never had one and
  // would get one at home the next day.
  for (const code of ['trial_ip_limit', 'trial_start_rate_limited', 'trial_daily_limit', 'invalid_hwid', 'hardware_id_unavailable', 'credential_store_unreadable']) {
    const r = trialRefusal(code);
    assert.ok(r && r.message.length > 10, code);
    assert.equal(r.deviceUsed, false, code);
    assert.ok(!r.message.includes('_'), 'a sentence, never the code');
  }
  assert.equal(trialRefusal('trial_ip_limit').message, 'The free-trial limit for this network has been reached.');
  assert.equal(trialRefusal('trial_start_rate_limited').message, 'Too many attempts. Try again later.');
  assert.equal(trialRefusal('trial_daily_limit').message, 'Free trials are paused for the moment. Please try again later.');
  assert.equal(trialRefusal('hardware_id_unavailable').message, trialRefusal('invalid_hwid').message);
  assert.equal(trialRefusal('credential_store_unreadable').message, 'Could not read your saved keys. Restart the app and try again.');
  // Anything else gets one plain sentence, not whatever the code was.
  for (const other of ['ip_blocked', 'network_error', '', undefined, null, 42]) {
    assert.deepEqual(trialRefusal(other), { message: 'Could not start trial. Try again.', deviceUsed: false });
  }
});
