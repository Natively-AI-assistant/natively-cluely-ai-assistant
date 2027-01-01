/**
 * Long non-streaming Natively answers get a deadline the server can meet (2026-11-12).
 *
 * natively-api lets a JSON DeepSeek answer run up to 30 s (DEEPSEEK_JSON_CAP_MS),
 * but chatWithGemini (the follow-up email) and generateMeetingSummary's Natively
 * rung used generateWithNatively's 8 s default. Live, 10-12 Nov: 180 requests in
 * 50 h were cancelled at 7.8-7.9 s while DeepSeek was still writing, paid for and
 * lost; a Natively-only user has nothing to fall back to.
 *
 * The deadline that actually reaches the request is checked by intercepting
 * generateWithNatively on a real LLMHelper. Platform-neutral.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const origLoad = Module._load;
Module._load = function patchedLoad(request) {
  if (request === 'electron') return { app: { getAppPath: () => '/tmp/fake-natively-app', getPath: () => '/tmp/fake-natively-app', isPackaged: false, isReady: () => false, on() {} }, ipcMain: { handle() {}, on() {} } };
  return origLoad.apply(this, arguments);
};
const mod = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/LLMHelper.js')).href);
const { NATIVELY_LONG_TEXT_TIMEOUT_MS } = mod;

test('the long-text deadline covers the server\'s JSON DeepSeek cap', () => {
  assert.equal(NATIVELY_LONG_TEXT_TIMEOUT_MS, 30_000);
});

test('chatWithGemini: both Natively calls carry the long-text deadline', () => {
  const src = readFileSync(path.resolve(__dirname, '../../LLMHelper.ts'), 'utf8');
  const calls = src.match(/this\.generateWithNatively\(cloudUserContent,[^\n]*/g) || [];
  assert.equal(calls.length, 2, 'the direct route and the provider list');
  for (const c of calls) assert.match(c, /\{ timeoutMs: NATIVELY_LONG_TEXT_TIMEOUT_MS \}/);
});

test('generateMeetingSummary: the Natively rung defaults to the long-text deadline; a caller\'s own still wins', async () => {
  const seen = [];
  const helper = Object.create(mod.LLMHelper.prototype);
  helper.hasNatively = () => true;
  helper.generateWithNatively = async (_u, _s, _i, opts) => { seen.push(opts?.timeoutMs); return 'summary text'; };
  helper.withTimeout = async (p, ms) => { seen.push(`outer:${ms}`); return p; };
  helper.processResponse = (t) => t;
  // Every rung ahead of Natively is absent on this bare instance.
  for (const k of ['customProvider', 'activeCurlProvider', 'antigravityClient']) helper[k] = null;
  helper.isLocalOnlyMode = false;
  let out;
  try { out = await helper.generateMeetingSummary('sys', 'ctx'); } catch (e) { out = `threw: ${e.message}`; }
  assert.equal(out, 'summary text', `reached the Natively rung (${out})`);
  assert.deepEqual(seen, [30_000, 'outer:35000']);
  seen.length = 0;
  await helper.generateMeetingSummary('sys', 'ctx', 'sys', { timeoutMs: 20_000 });
  assert.deepEqual(seen, [20_000, 'outer:25000']);
});

// A résumé of five pages takes the service 10 s to read, and it answers in one piece. Each try was hung up on after
// 8 s, so all six were, the rule-based parser took over and made one job out of fifteen (3.3.3, live, 2026-12-26).
// The next try still comes after 8 s, for a request that got lost; the first one is no longer given up for it.
test('a structured answer: the first to come, without hanging up on a long one', { timeout: 60_000, concurrency: true }, async (t) => {
  const { LLMHelper } = mod; const real = globalThis.fetch;
  /** plan: per request, after how many seconds the service answers it (null: never). */
  const service = new Map();
  globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
    const s = service.get(JSON.parse(init.body).messages[0].content); const n = s.asked.push(Date.now()) - 1; const after = s.plan[Math.min(n, s.plan.length - 1)];
    let done = false;
    const timer = after === null ? null : setTimeout(() => { done = true; s.answered++; const refused = s.status?.[n]; resolve(new Response(JSON.stringify(refused ? { error: 'ai_unavailable' } : { content: s.empty ? '' : `answer ${n + 1}`, model: 'm' }), { status: refused ?? 200, headers: { 'content-type': 'application/json' } })); }, after * 1000);
    init.signal.addEventListener('abort', () => { if (done) return; clearTimeout(timer); s.ended++; reject(init.signal.reason); });
  });
  const ask = async (name, plan, { spare, status, empty, ...opts } = {}) => {
    const s = { plan, status, empty, asked: [], answered: 0, ended: 0 }; service.set(name, s);
    const helper = Object.assign(Object.create(LLMHelper.prototype), {
      nativelyKey: 'natively_sk_test', isProviderDisabled: () => false, isCodexAvailable: () => false, hasAgentRouterCredential: () => false,
      structuredSelectedModelRung: () => (spare ? { name: 'Spare', execute: spare } : null), assertNativelyNotBlocked: () => false, noteNativelyNoAnswer() {}, callFastModel: async () => null, aiResponseLanguage: '',
    });
    const t0 = Date.now(); const got = await helper.generateContentStructured(name, opts).catch((e) => e);
    const seconds = (Date.now() - t0) / 1000; await new Promise((r) => setTimeout(r, 20));
    return { got, seconds, requests: s.asked.length, open: s.asked.length - s.answered - s.ended };
  };
  const near = (r, seconds) => assert.ok(Math.abs(r.seconds - seconds) < 0.9, `${r.seconds} s, not ${seconds}`);
  try {
    await Promise.all([
      t.test('10 s, as for five pages', async () => { const r = await ask('five pages', [10]); assert.equal(r.got, 'answer 1'); near(r, 10); assert.deepEqual([r.requests, r.open], [2, 0], 'the second is let go'); }),
      t.test('20 s', async () => { const r = await ask('ten pages', [20]); assert.equal(r.got, 'answer 1'); near(r, 20); assert.equal(r.open, 0); }),
      t.test('a lost request: the next one answers as soon as before', async () => { const r = await ask('lost', [null, 1]); assert.equal(r.got, 'answer 2'); near(r, 10); assert.equal(r.open, 0); }),
      t.test('silent: the user\'s other key is asked after 8 s', async () => { const r = await ask('silent, spare', [null], { spare: async () => 'the other key' }); assert.equal(r.got, 'the other key'); near(r, 8); assert.equal(r.open, 0); }),
      t.test('an answer while the other key is still at it', async () => { const r = await ask('late, slow spare', [9], { spare: () => new Promise((d) => setTimeout(d, 6000, 'the other key')) }); assert.equal(r.got, 'answer 1'); near(r, 9); assert.equal(r.requests, 1); }),
      t.test('silent for good: three requests, over after 30 s', async () => { const r = await ask('silent', [null]); assert.match(String(r.got), /failed before response.*Timeout/s); near(r, 30); assert.deepEqual([r.requests, r.open], [3, 0]); }),
      t.test('the reason at the end: the refusal that came, not the wait for the lost one', async () => { const r = await ask('lost, then refused', [null, 0.2], { status: [0, 503, 503] }); assert.match(String(r.got), /HTTP 503/); assert.doesNotMatch(String(r.got), /keeps running|Timeout/); }),
      t.test('and empty answers are called empty', async () => { const r = await ask('empty', [9], { empty: true }); assert.ok(r.got instanceof Error); assert.doesNotMatch(String(r.got), /keeps running/); near(r, 28); }),
      t.test('cancelled while the first still runs', async () => { const c = new AbortController(); setTimeout(() => c.abort(), 9_500); const r = await ask('cancelled', [12], { signal: c.signal }); assert.equal(r.got.name, 'AbortError'); near(r, 9.5); assert.equal(r.open, 0); }),
      t.test('a short answer keeps its three tries of 8 s', async () => { const r = await ask('short', [9], { preferFast: true }); assert.ok(r.got instanceof Error); near(r, 27); }),
    ]);
  } finally { globalThis.fetch = real; }
});
