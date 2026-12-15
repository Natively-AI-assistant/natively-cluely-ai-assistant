// An upgrade on the same key ends the Natively allowance block (2026-12-16).
//
// Support case 2026-12-15: Pro's AI allowance ran out mid-meeting, the
// customer bought Ultra four minutes later, and the app kept saying "no credit"
// for the rest of the meeting. The upgrade keeps the key, and the local block
// (up to 6 h) was cleared only by a different key, so not one AI request left
// the app while transcription already ran on Ultra.
//
// The block runs compiled (llm/nativelyQuotaBlock.ts, clock injected). LLMHelper
// and ipcHandlers pull in native modules that do not load outside Electron, so
// their wiring is checked in source. Platform-independent: no OS branch here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => path.resolve(process.cwd(), 'dist-electron/electron', p);
const { NativelyQuotaBlock, usageShowsAiAllowance, NATIVELY_QUOTA_PROBE_EVERY_MS, NATIVELY_QUOTA_PROBE_LOST_MS } = require(dist('llm/nativelyQuotaBlock.js'));
const llm = readFileSync(path.resolve(__dirname, '../../LLMHelper.ts'), 'utf8');
const ipc = readFileSync(path.resolve(__dirname, '../../ipcHandlers.ts'), 'utf8');

const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
};
const PLAN = { code: 'ai_quota_exceeded', onTrial: false };
// The server's Retry-After for a used-up month: seconds to the reset, capped at 24 h.
const DAY_SEC = 86_400;

test('the 2026-12-15 case: a refusal, then an upgrade, then an answer within a minute', () => {
  const c = clock();
  const block = new NativelyQuotaBlock({ now: c.now });
  assert.equal(block.admit(), 'open');

  block.note(PLAN, DAY_SEC);              // 11:41 Pro used up
  assert.ok(block.isBlocked());
  assert.equal(block.admit(), 'blocked'); // Auto Answer's next request: held back

  c.advance(4 * 60_000);                  // 11:45 Ultra bought, same key
  // Before 2026-12-16 every request said "blocked" for up to 6 hours here.
  assert.equal(block.admit(), 'probe', 'one request asks the server again');
  assert.equal(block.admit(), 'blocked', 'the ones made at the same moment do not all go out');

  assert.equal(block.clear(), true);      // the probe was answered (Ultra)
  assert.equal(block.admit(), 'open');
  assert.equal(block.activeLimit(), null);
});

test('really used up: at most one refused request a minute, never a burst', () => {
  const c = clock();
  const block = new NativelyQuotaBlock({ now: c.now });
  block.note(PLAN, DAY_SEC);
  let outgoing = 0;
  // Ten requests every 6 seconds for an hour, each probe refused again.
  for (let i = 0; i < 600; i++) {
    for (let j = 0; j < 10; j++) {
      if (block.admit() === 'probe') { outgoing++; block.note(PLAN, DAY_SEC); }
    }
    c.advance(6_000);
  }
  assert.ok(outgoing <= 60 && outgoing >= 55, `about one a minute, got ${outgoing}`);
});

test('a probe with no HTTP answer is handed out again (review 2026-12-16)', () => {
  const c = clock();
  const block = new NativelyQuotaBlock({ now: c.now });
  block.note(PLAN, DAY_SEC);
  c.advance(60_000);
  assert.equal(block.admit(), 'probe');
  // The probe was a background request, cancelled before headers.
  block.releaseProbe();
  assert.equal(block.admit(), 'probe', 'released: the next request asks at once');
  // This one is never reported (a path that does not report): lost after probeLostMs.
  c.advance(NATIVELY_QUOTA_PROBE_LOST_MS - 1);
  assert.equal(block.admit(), 'blocked');
  c.advance(1);
  assert.equal(block.admit(), 'probe', 'an unanswered probe is taken as lost');
  assert.ok(NATIVELY_QUOTA_PROBE_LOST_MS < NATIVELY_QUOTA_PROBE_EVERY_MS);
});

test('a probe the server answered with something else (500, 401) waits the normal interval', () => {
  const c = clock();
  const block = new NativelyQuotaBlock({ now: c.now });
  block.note(PLAN, DAY_SEC);
  c.advance(60_000);
  assert.equal(block.admit(), 'probe');
  block.settleProbe();
  c.advance(NATIVELY_QUOTA_PROBE_LOST_MS + 1_000);
  assert.equal(block.admit(), 'blocked', 'not lost: it reached the server');
  c.advance(60_000);
  assert.equal(block.admit(), 'probe');
});

test('releasing when no probe is out changes nothing', () => {
  const c = clock();
  const block = new NativelyQuotaBlock({ now: c.now });
  block.note(PLAN, DAY_SEC);
  block.releaseProbe();
  assert.equal(block.admit(), 'blocked');
});

test('the block is bounded: min 60 s, max 6 h, and lapses on its own', () => {
  const c = clock();
  const block = new NativelyQuotaBlock({ now: c.now });
  assert.equal(block.note(PLAN, 0), 60_000, 'no Retry-After: one minute');
  assert.equal(block.note(PLAN, DAY_SEC), 6 * 60 * 60_000, 'a day: six hours');
  c.advance(6 * 60 * 60_000);
  assert.equal(block.isBlocked(), false);
  assert.equal(block.admit(), 'open');
});

test('a short block is not out-probed: the first probe waits for min(block, probe interval)', () => {
  const c = clock();
  const block = new NativelyQuotaBlock({ now: c.now, minMs: 10_000 });
  block.note(PLAN, 20);                   // 20 s block, shorter than the probe interval
  assert.equal(block.admit(), 'blocked');
  c.advance(20_000);
  assert.equal(block.admit(), 'open');
  assert.ok(NATIVELY_QUOTA_PROBE_EVERY_MS <= 120_000);
});

test('the last refusal is kept for the error while it holds, and the trial flag with it', () => {
  const c = clock();
  const block = new NativelyQuotaBlock({ now: c.now });
  block.note({ code: 'ai_quota_exceeded', onTrial: true }, 120);
  assert.deepEqual(block.activeLimit(), { code: 'ai_quota_exceeded', onTrial: true });
  assert.deepEqual(block.lastLimit(), { code: 'ai_quota_exceeded', onTrial: true });
  c.advance(121_000);
  assert.equal(block.activeLimit(), null, 'not after it lapsed');
  assert.deepEqual(block.lastLimit(), { code: 'ai_quota_exceeded', onTrial: true }, 'still known for wording');
  block.clear();
  assert.equal(block.lastLimit(), null);
});

test('usageShowsAiAllowance: only a clear yes counts', () => {
  // The /v1/usage shape (natively-api lib/resourceUsage.js meter()).
  assert.equal(usageShowsAiAllowance({ quota: { ai: { used: 0, limit: 28_000_000, remaining: 28_000_000 } } }), true, 'Ultra after the upgrade');
  assert.equal(usageShowsAiAllowance({ quota: { ai: { used: 8_000_000, limit: 8_000_000, remaining: 0 } } }), false, 'Pro used up');
  assert.equal(usageShowsAiAllowance({ quota: { ai: { used: 9_000_000, limit: 8_000_000 } } }), false, 'no remaining: worked out from used');
  assert.equal(usageShowsAiAllowance({ quota: { ai: { used: 1, limit: 8_000_000 } } }), true);
  assert.equal(usageShowsAiAllowance({ quota: { ai: { used: 5, limit: null, remaining: null } } }), true, 'unmetered is allowance left (server isResourceExhausted)');
  for (const v of [null, undefined, {}, { quota: {} }, { quota: { ai: null } }, { quota: { ai: { limit: 'x' } } }, { quota: { ai: { limit: 8 } } }]) {
    assert.equal(usageShowsAiAllowance(v), false, JSON.stringify(v));
  }
});

test('LLMHelper: both Natively paths ask the block, and an answered request clears it', () => {
  assert.match(llm, /import \{ NativelyQuotaBlock \} from '\.\/llm\/nativelyQuotaBlock';/);
  assert.match(llm, /private get nativelyQuota\(\): NativelyQuotaBlock \{/, 'lazy: fixtures skip initialisers');
  assert.ok(!/nativelyQuotaBlockedUntil/.test(llm), 'the blind timestamp is gone');
  const guard = llm.slice(llm.indexOf('private assertNativelyNotBlocked('), llm.indexOf('private withNativelyLimit<'));
  assert.match(guard, /this\.nativelyQuota\.admit\(\)/);
  assert.match(guard, /admission === 'probe'/);
  // JSON path: cleared after the !response.ok branch, before the body is parsed.
  const jsonAt = llm.indexOf("makeRequestId('nat_json')");
  const json = llm.slice(jsonAt, llm.indexOf('\n  private ', jsonAt)); // to the next method
  assert.ok(json.indexOf('this.noteNativelyAnswered();') > json.indexOf('if (!response.ok) {'), 'JSON path clears on success');
  assert.ok(json.indexOf('this.noteNativelyAnswered();') < json.indexOf('data = await response.json();'));
  // Stream path: cleared after the !response.ok branch, before the SSE read.
  const stream = llm.slice(llm.indexOf("makeRequestId('nat_stream')"));
  const notOk = stream.indexOf('const planLimit = this.noteNativelyPlanLimit(');
  const answered = stream.indexOf('this.noteNativelyAnswered();');
  assert.ok(notOk > 0 && answered > notOk, 'stream path clears on success');
  assert.ok(answered < stream.indexOf('const reader = response.body!.getReader();'));
});

test('LLMHelper: when the block clears, Natively leads the vision and text races again', () => {
  const reset = llm.slice(llm.indexOf('private resetNativelyRouteHealth(): void {'), llm.indexOf('private resetNativelyRouteHealth(): void {') + 500);
  for (const id of ["'natively'", "'natively#hedge'"]) assert.ok(reset.includes(id), id);
  assert.match(reset, /this\.visionHealth\?\.delete\(id\)/);
  assert.match(reset, /this\.textHealth\?\.delete\(id\)/);
  assert.match(reset, /this\.providerBreakerFor\(\)\.recordSuccess\(id\)/);
  const answered = llm.slice(llm.indexOf('private noteNativelyAnswered(): void {'), llm.indexOf('private noteNativelyAnswered(): void {') + 600);
  assert.match(answered, /if \(cleared \|\| hadLimit\) this\.resetNativelyRouteHealth\(\);/);
  const usage = llm.slice(llm.indexOf('public noteNativelyAllowanceAvailable('), llm.indexOf('public noteNativelyAllowanceAvailable(') + 600);
  assert.match(usage, /if \(cleared \|\| hadLimit\) this\.resetNativelyRouteHealth\(\);/);
  const set = llm.slice(llm.indexOf('public setNativelyKey(key: string | null): void {'), llm.indexOf('public setNativelyKey(key: string | null): void {') + 800);
  assert.match(set, /this\.resetNativelyRouteHealth\(\);/);
});

test('LLMHelper: route health resets after an upgrade even when the block had already lapsed (review 2026-12-16)', () => {
  const { LLMHelper } = require(dist('LLMHelper.js'));
  let t = 1_000_000;
  const h = Object.create(LLMHelper.prototype);
  h.nativelyKey = 'nat_key';
  h._nativelyQuota = new NativelyQuotaBlock({ now: () => t });
  h.visionHealth = new Map([['natively', { failures: 3 }]]);
  h.textHealth = new Map([['natively#hedge', { failures: 1 }]]);
  h.providerBreakerFor = () => ({ recordSuccess() {} });
  h._nativelyQuota.note({ code: 'ai_quota_exceeded' }, null);   // 60 s block
  t += 10 * 60_000;                                              // lapsed: nothing re-armed it
  assert.equal(h._nativelyQuota.isBlocked(), false);
  assert.equal(h.noteNativelyAllowanceAvailable('nat_key'), false, 'no block was holding');
  assert.equal(h.visionHealth.has('natively'), false, 'Natively no longer parked in the vision race');
  assert.equal(h.textHealth.has('natively#hedge'), false);
  // Once reset, an ordinary answer does not reset again.
  h.visionHealth.set('natively', { failures: 1 });
  h.noteNativelyAnswered();
  assert.equal(h.visionHealth.has('natively'), true, 'no limit recorded since: health left as it is');
});

test('LLMHelper: the probe is settled by any HTTP answer and released by none', () => {
  const note = llm.slice(llm.indexOf('private noteNativelyPlanLimit('), llm.indexOf('private noteNativelyPlanLimit(') + 1500);
  assert.ok(note.indexOf('this.nativelyQuota.settleProbe();') < note.indexOf('if (status !== 429) return false;'), 'settled before the status filter');
  assert.equal((llm.match(/const nativelyProbe = this\.assertNativelyNotBlocked\(requestId\);/g) || []).length, 2);
  // JSON path: the trial-token throw and the pre-response failure.
  const jsonAt = llm.indexOf("makeRequestId('nat_json')");
  const json = llm.slice(jsonAt, llm.indexOf('\n  private ', jsonAt));
  assert.match(json, /if \(!trialToken\) \{ this\.noteNativelyNoAnswer\(nativelyProbe, false\);/, 'never left: released');
  assert.match(json, /this\.noteNativelyNoAnswer\(nativelyProbe, true\);\s*throw new Error\(`Natively API request failed before response/, 'may have reached the server: settled');
  // Stream path: trial-token throw, early abort, and no response after the connect loop.
  const streamAt = llm.indexOf("makeRequestId('nat_stream')");
  const stream = llm.slice(streamAt, llm.indexOf('const planLimit = this.noteNativelyPlanLimit(', streamAt));
  assert.match(stream, /if \(abortSignal\?\.aborted\) \{ this\.noteNativelyNoAnswer\(nativelyProbe, false\); return; \}/);
  assert.match(stream, /if \(!response\) this\.noteNativelyNoAnswer\(nativelyProbe, true\);/, 'a cancelled or superseded stream keeps the interval');
  const no = llm.slice(llm.indexOf('private noteNativelyNoAnswer('), llm.indexOf('private noteNativelyNoAnswer(') + 300);
  assert.match(no, /if \(sent\) this\.nativelyQuota\.settleProbe\(\);\s*else this\.nativelyQuota\.releaseProbe\(\);/);
});

test('LLMHelper: a usage read clears the block only for the key it sends', () => {
  const fn = llm.slice(llm.indexOf('public noteNativelyAllowanceAvailable('), llm.indexOf('public noteNativelyAllowanceAvailable(') + 500);
  assert.match(fn, /if \(!key \|\| key !== this\.nativelyKey\) return false;/);
  assert.match(fn, /this\.nativelyQuota\.clear\(\)/);
});

test('ipcHandlers: get-natively-usage tells LLMHelper when the key has AI allowance left', () => {
  const h = ipc.slice(ipc.indexOf("safeHandle('get-natively-usage'"), ipc.indexOf("safeHandle('get-natively-upgrade-link'"));
  assert.ok(h.length > 500);
  const read = h.indexOf('const data = (await res.json()) as any;');
  const call = h.indexOf('noteNativelyAllowanceAvailable(key)');
  assert.ok(read > 0 && call > read, 'after a successful usage read');
  assert.match(h, /if \(usageShowsAiAllowance\(data\)\)/);
  assert.ok(call < h.indexOf('_usageCache.set(key'), 'on the fresh answer, not a cached one');
});

// ── The same "used up survives an upgrade" class, elsewhere (review sweep 2026-12-16) ──

test('Fast Response ranking: a Natively plan limit is the account, not a provider failure', () => {
  const fn = llm.slice(llm.indexOf('private noteFastPickFailure('), llm.indexOf('private fastPickProviderId('));
  const skip = fn.indexOf('if (this.isNativelyPlanLimitFailure(error)) return;');
  assert.ok(skip > 0 && skip < fn.indexOf('recordStreamObservation('), 'skipped before it is recorded');
  const is = llm.slice(llm.indexOf('private isNativelyPlanLimitFailure('), llm.indexOf('private isNativelyPlanLimitFailure(') + 500);
  assert.match(is, /e\.nativelyLimit/);
  assert.match(is, /LLMHelper\.PLAN_LIMIT_RE\.test\(msg\)/);
});

test('pack fallback: a plan read with allowance while the pack stands in looks again now', () => {
  const h = ipc.slice(ipc.indexOf("safeHandle('get-natively-usage'"), ipc.indexOf("safeHandle('get-natively-upgrade-link'"));
  assert.match(h, /const cameBack = !!prev && \[\.\.\.prev\]\.some\(\(r\) => !out\.has\(r\)\);/);
  assert.match(h, /void fb\.check\('plan allowance back'\);/);
  assert.match(h, /if \(cameBack\) \{ leftRecheckAt\.clear\(\); reconcilePackSwitchNow\(\); \}/);
});

test('pack switch host: an entered key skips the quiet period; finishing asks at most every 15 minutes', () => {
  const ks = ipc.slice(ipc.indexOf('keyState: async (keyId, ask) => {'), ipc.indexOf('keyState: async (keyId, ask) => {') + 1800);
  assert.match(ks, /const quiet = ask\?\.entered \? undefined : keyStateQuietUntil\.get\(keyId\);/);
  assert.match(ks, /leftRecheckAt\.set\(keyId, Date\.now\(\) \+ 15 \* 60_000\)/);
  assert.match(ks, /keyStateQuietUntil\.delete\(keyId\)/);
});

test('quota banner: while up, a return to the window can close it after an upgrade', () => {
  const banner = readFileSync(path.resolve(__dirname, '../../../src/components/NativelyQuotaBanner.tsx'), 'utf8');
  assert.match(banner, /export function nearLimitFromUsage\(/);
  assert.match(banner, /window\.addEventListener\('focus', recheck\)/);
  assert.match(banner, /if \(near && near\.length === 0\) setVisible\(false\);/);
});
