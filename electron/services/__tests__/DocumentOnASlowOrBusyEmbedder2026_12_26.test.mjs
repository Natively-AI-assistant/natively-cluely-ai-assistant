// A document of a mode whose embedder is slow or rate-limited never got its vectors (2026-12-26).
//
//   - Gemini with one key and a small quota: the provider waited a minute for the key inside a
//     call that the pipeline gives 30 s. 60 pages: 100 of 240 pieces after five minutes.
//   - Ollama on a computer without a graphics card (0.4 s a piece): a hundred pieces in a call of
//     30 s. None of 240 pieces, and what had been done was done again each time.
//
// The real retriever, pipeline and providers on a pretended service and clock; no network.
// Shared code, the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { repoRoot } from '../../utils/__tests__/_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const E = `${repoRoot}/dist-electron/electron`;
const Database = require('better-sqlite3');
const { EmbeddingPipeline } = require(`${E}/rag/EmbeddingPipeline.js`);
const { GeminiEmbeddingProvider } = require(`${E}/rag/providers/GeminiEmbeddingProvider.js`);
const { OllamaEmbeddingProvider } = require(`${E}/rag/providers/OllamaEmbeddingProvider.js`);
const { ModeHybridRetriever } = require(`${E}/services/modes/ModeHybridRetriever.js`);

const content = Array.from({ length: 640 }, (_, i) => `Clause ${i} says the harbour office keeps record ${i * 17} for ${3 + i % 40} months. The archive panel compares it with ledger ${i * 5} before review ${i % 12} closes, and the survey of valve ${i} is renewed after that. ${'It stays with the register until then. '.repeat(8)}`).join('\n\n');

/** Runs `work(at)` on a clock of its own: every wait is over at once, in order. */
async function onAClock(work) {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now, fetch: globalThis.fetch, warn: console.warn, log: console.log, error: console.error };
  let now = 1_800_000_000_000; const start = now; const timers = new Set();
  const add = (fn, ms = 0, ...args) => { const t = { at: now + Math.max(1, ms), fn: () => fn(...args), unref: () => t, ref: () => t, hasRef: () => false }; timers.add(t); return t; };
  Object.assign(globalThis, { setTimeout: add, clearTimeout: (t) => timers.delete(t) });
  Date.now = () => now; console.warn = console.log = console.error = () => {};
  try {
    let done = false;
    const result = work({ seconds: () => (now - start) / 1000, wait: (ms) => new Promise((r) => add(r, ms)) }).finally(() => { done = true; });
    while (!done && now - start < 3_600_000) {
      for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
      const next = [...timers].sort((a, b) => a.at - b.at)[0];
      if (done || !next) continue;
      timers.delete(next); now = Math.max(now, next.at); next.fn();
    }
    return done ? await result : null;
  } finally {
    Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, fetch: real.fetch });
    Date.now = real.now; Object.assign(console, { warn: real.warn, log: real.log, error: real.error });
  }
}

/** Indexes the document with `provider`; `fetch(seconds, wait)` is the service. */
const index = (provider, fetch) => onAClock(async ({ seconds, wait }) => {
  globalThis.fetch = fetch(seconds, wait);
  const db = new Database(':memory:');
  db.exec('CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value TEXT)');
  const pipeline = new EmbeddingPipeline(db, {});
  pipeline.provider = provider;
  const retriever = new ModeHybridRetriever(db, {}, pipeline);
  await retriever.indexFile({ id: 'f', modeId: 'm', fileName: 'handbook.pdf', createdAt: '', content });
  const rows = db.prepare('SELECT COUNT(*) pieces, COALESCE(SUM(embedding IS NOT NULL), 0) vectors FROM mode_reference_chunks').get();
  return { ...rows, status: retriever.getFileIndexStatus('f').status, seconds: seconds() };
});
const vector = (n) => Array.from({ length: n }, (_, i) => Math.sin(i + 1));

test('Gemini with one key that takes 100 pieces a minute: the document is finished in three to four minutes', async () => {
  let minute = -1, used = 0, billed = 0, requests = 0;
  const done = await index(new GeminiEmbeddingProvider('invented'), (seconds, wait) => async (_url, { body }) => {
    const { requests: pieces } = JSON.parse(body); const n = pieces?.length ?? 1;
    requests++;
    await wait(900);
    if (Math.floor(seconds() / 60) !== minute) { minute = Math.floor(seconds() / 60); used = 0; }
    if (used + n > 100) return new Response(JSON.stringify({ error: { code: 429, details: [{ retryDelay: `${60 - Math.floor(seconds() % 60)}s` }] } }), { status: 429 });
    used += n; billed += n;
    return new Response(JSON.stringify(pieces ? { embeddings: pieces.map(() => ({ values: vector(3072) })) } : { embedding: { values: vector(3072) } }), { status: 200 });
  });
  assert.ok(done.pieces > 200, `${done.pieces} pieces`);
  assert.deepEqual([done.vectors, done.status], [done.pieces, 'ready']);
  assert.equal(billed, done.pieces, 'and no piece is paid for twice');
  assert.ok(done.seconds < 60 * Math.ceil(done.pieces / 100) + 60, `${done.seconds} s`);
  assert.ok(requests < 12, `${requests} requests`);
});

for (const ms of [20, 400, 2_500]) {
  test(`Ollama at ${ms} ms a piece: every piece gets its vector, once`, async () => {
    let served = 0, free = Promise.resolve();
    const done = await index(new OllamaEmbeddingProvider('http://127.0.0.1:1'), (_seconds, wait) => async () => {
      // One text at a time, also when nobody waits for it any more.
      await (free = free.then(() => wait(ms)));
      served++;
      return new Response(JSON.stringify({ embedding: vector(768) }), { status: 200 });
    });
    assert.deepEqual([done.vectors, done.status], [done.pieces, 'ready']);
    assert.equal(served, done.pieces);
  });
}
