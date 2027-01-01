// "Your allowance is used up" is an answer, not a hiccup (production, 28 Dec
// 2026: one free trial put a long document in, used its search allowance up, and
// the app sent 102 more requests in the next four minutes, all refused).
//
// The same request to the same provider cannot succeed until the allowance is
// renewed, so neither the indexing path nor a question waits for it. A provider
// that is only busy (429 without that verdict) is still asked again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { EmbeddingPipeline } = require(path.join(root, 'dist-electron/electron/rag/EmbeddingPipeline.js'));

const VEC = [0.1, 0.2, 0.3];
const usedUp = () => Object.assign(new Error('Natively embedding failed: 429 (embedding_quota_exceeded)'), { status: 429, retryAfter: '3600', quotaExhausted: true });
const busy = () => Object.assign(new Error('429 Too Many Requests'), { status: 429, retryAfter: 0 });

function setUp(error) {
  const calls = { batch: 0, query: 0 };
  const primary = {
    name: 'natively', space: 'natively:voyage-4:2048', dimensions: 3,
    async embed() { return VEC; },
    async embedBatch() { calls.batch++; throw error(); },
    async embedQuery() { calls.query++; throw error(); },
  };
  const p = Object.create(EmbeddingPipeline.prototype);
  p.provider = primary;
  p.fallbackProvider = { name: 'local', space: 'local:minilm:384', dimensions: 3, async embedBatch(t) { return t.map(() => VEC); }, async embedQuery() { return VEC; }, async embed() { return VEC; } };
  p.db = { prepare: () => ({ run: () => {} }) };
  p.queryFailureHistory = [];
  p.primaryReprobeTimer = null;
  p.queryRetryBackoffMs = [0, 0];
  return { p, primary, calls };
}

test('indexing: a used-up allowance is asked once, at once, and the space stays', { timeout: 10_000 }, async () => {
  const { p, primary, calls } = setUp(usedUp);
  await assert.rejects(() => p.getEmbeddingsWithFallback(['a', 'b']), /embedding_quota_exceeded/);
  assert.equal(calls.batch, 1);
  assert.equal(p.provider, primary);
});

test('a question: a used-up allowance is asked once, and the answer does not wait for it', { timeout: 10_000 }, async () => {
  const { p, primary, calls } = setUp(usedUp);
  await assert.rejects(() => p.getEmbeddingForQuery('q'));
  assert.equal(calls.query, 1);
  assert.equal(p.provider, primary);
});

test('a provider that is only busy is still asked again', { timeout: 10_000 }, async () => {
  const { p, calls } = setUp(busy);
  await assert.rejects(() => p.getEmbeddingsWithFallback(['a']));
  await assert.rejects(() => p.getEmbeddingForQuery('q'));
  assert.deepEqual(calls, { batch: 3, query: 3 });
});
