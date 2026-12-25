// electron/rag/__tests__/GeminiKeyRotation.test.mjs
//
// Unit tests for the multi-key rotation + per-key 429 cooldown in
// GeminiEmbeddingProvider. Uses a stubbed global.fetch so no real network calls
// are made — this is plumbing/logic verification, not a live embedding test.

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const provPath = path.resolve(__dirname, '../../../dist-electron/electron/rag/providers/GeminiEmbeddingProvider.js');
const { GeminiEmbeddingProvider } = await import(pathToFileURL(provPath).href);

const DIMS = 768;
function fakeVector() { return Array.from({ length: DIMS }, () => 0.01); }

let realFetch;
beforeEach(() => { realFetch = global.fetch; });
afterEach(() => { global.fetch = realFetch; });

// Build a fetch stub that inspects the x-goog-api-key header and returns per-key
// behavior. `behavior` maps key → 'ok' | '429' | (call-count-aware fn).
function stubFetch(behavior, log) {
  return async (url, init) => {
    const key = init.headers['x-goog-api-key'];
    if (log) log.push(key);
    const b = typeof behavior[key] === 'function' ? behavior[key]() : behavior[key];
    if (b === '429') {
      return { ok: false, status: 429, statusText: 'Too Many Requests', text: async () => 'RESOURCE_EXHAUSTED' };
    }
    // single embedContent shape
    return { ok: true, status: 200, statusText: 'OK', json: async () => ({ embedding: { values: fakeVector() } }) };
  };
}

describe('GeminiEmbeddingProvider — key rotation', () => {
  test('single string key still works (backward compatible)', async () => {
    global.fetch = stubFetch({ k1: 'ok' });
    const p = new GeminiEmbeddingProvider('k1', 'gemini-embedding-2', DIMS);
    const v = await p.embed('hello');
    assert.equal(v.length, DIMS);
  });

  test('array of keys is accepted and de-duped', async () => {
    const log = [];
    global.fetch = stubFetch({ k1: 'ok', k2: 'ok' }, log);
    const p = new GeminiEmbeddingProvider(['k1', 'k1', 'k2', ''], 'gemini-embedding-2', DIMS);
    await p.embed('a');
    await p.embed('b');
    // round-robin: first call k1, second k2 (dedup dropped the duplicate k1 + blank)
    assert.deepEqual([...new Set(log)].sort(), ['k1', 'k2']);
  });

  test('429 on one key rotates to the next healthy key within the same call', async () => {
    const log = [];
    global.fetch = stubFetch({ k1: '429', k2: 'ok' }, log);
    const p = new GeminiEmbeddingProvider(['k1', 'k2'], 'gemini-embedding-2', DIMS);
    const v = await p.embed('x');
    assert.equal(v.length, DIMS, 'succeeds via the healthy key');
    assert.ok(log.includes('k1') && log.includes('k2'), 'tried the 429 key then rotated to the healthy one');
  });

  test('a rate-limited key is skipped (cooling) on subsequent calls', async () => {
    const log = [];
    global.fetch = stubFetch({ k1: '429', k2: 'ok' }, log);
    const p = new GeminiEmbeddingProvider(['k1', 'k2'], 'gemini-embedding-2', DIMS);
    await p.embed('first');   // k1 429 → cools → k2 ok
    log.length = 0;
    await p.embed('second');  // k1 is cooling → should go straight to k2
    assert.ok(!log.includes('k1'), 'cooling key k1 is skipped');
    assert.ok(log.includes('k2'), 'healthy key k2 used');
  });

  test('all keys 429: said at once, with how long to wait; not one request more (2026-12-26)', async () => {
    const log = [];
    global.fetch = async (url, init) => {
      log.push(init.headers['x-goog-api-key']);
      return { ok: false, status: 429, statusText: 'Too Many Requests', text: async () => '{"details":[{"retryDelay":"70s"}]}' };
    };
    const p = new GeminiEmbeddingProvider(['k1', 'k2'], 'gemini-embedding-2', DIMS);
    const started = Date.now();
    for (const ask of [() => p.embedBatch(['a', 'b', 'c']), () => p.embed('x'), () => p.embedBatch(['a'])]) {
      await assert.rejects(ask, (e) => e.status === 429 && e.retryAfter >= 60 && e.retryAfter <= 71 && /429/.test(e.message));
    }
    assert.ok(Date.now() - started < 2_000, 'it waited in here');
    assert.deepEqual(log, ['k1', 'k2'], 'resting keys are not asked, one by one or otherwise');
    // A question cannot wait a minute: the pipeline tries again shortly, and searches by words then.
    await assert.rejects(() => p.embedQuery('q'), (e) => e.status === 429 && !('retryAfter' in e));
  });

  test('the check at startup still waits for the key', async () => {
    let now = 1_000_000; const real = { now: Date.now, setTimeout: globalThis.setTimeout };
    let asked = 0;
    global.fetch = async () => (++asked === 1
      ? { ok: false, status: 429, statusText: '', text: async () => '' }
      : { ok: true, status: 200, statusText: 'OK', json: async () => ({ embedding: { values: fakeVector() } }) });
    Date.now = () => now; globalThis.setTimeout = (fn, ms) => { now += ms; queueMicrotask(fn); return 0; };
    try {
      assert.equal(await new GeminiEmbeddingProvider('k1', 'gemini-embedding-2', DIMS).isAvailable(), true);
    } finally { Date.now = real.now; globalThis.setTimeout = real.setTimeout; }
    assert.equal(asked, 2);
    assert.ok(now >= 1_060_000);
  });

  test('refused keys are not taken for resting ones: the same error again', async () => {
    global.fetch = async () => ({ ok: false, status: 403, statusText: 'Forbidden', text: async () => 'PERMISSION_DENIED' });
    const p = new GeminiEmbeddingProvider(['k1', 'k2'], 'gemini-embedding-2', DIMS);
    for (let i = 0; i < 2; i++) await assert.rejects(() => p.embed('x'), (e) => e.permanentAuthFailure === true && e.status === 403);
  });

  test('embedBatch rotates keys on a 429 sub-batch before serial fallback', async () => {
    const log = [];
    // batchEmbedContents returns the right shape; k1 429s, k2 succeeds.
    global.fetch = async (url, init) => {
      const key = init.headers['x-goog-api-key'];
      log.push(key);
      if (key === 'k1') return { ok: false, status: 429, statusText: 'Too Many Requests', text: async () => 'RESOURCE_EXHAUSTED' };
      const body = JSON.parse(init.body);
      const n = body.requests ? body.requests.length : 1;
      return { ok: true, status: 200, statusText: 'OK', json: async () => ({ embeddings: Array.from({ length: n }, () => ({ values: fakeVector() })) }) };
    };
    const p = new GeminiEmbeddingProvider(['k1', 'k2'], 'gemini-embedding-2', DIMS);
    const out = await p.embedBatch(['a', 'b', 'c']);
    assert.equal(out.length, 3);
    assert.ok(out.every((v) => v.length === DIMS));
    assert.ok(log.includes('k2'), 'rotated to healthy key for the batch');
  });

  test('healthyKeyCount/keyPoolSize reflect cooling state', async () => {
    const p = new GeminiEmbeddingProvider(['k1', 'k2', 'k3'], 'gemini-embedding-2', DIMS);
    assert.equal(p.keyPoolSize(), 3);
    assert.equal(p.healthyKeyCount(), 3, 'all keys start healthy');

    global.fetch = stubFetch({ k1: '429', k2: 'ok', k3: 'ok' });
    await p.embed('x'); // k1 429s and cools, rotates to k2
    assert.equal(p.healthyKeyCount(), 2, 'one key now cooling');
    assert.equal(p.keyPoolSize(), 3, 'pool size unchanged');
  });
});
