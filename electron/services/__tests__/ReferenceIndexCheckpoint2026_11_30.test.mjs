// A reference-file index that dies part-way must not buy its vectors again
// (customer report, Windows 3.2.1, 2026-11-30: ~29M embedding tokens across
// three keys in two days, the same batches re-embedded after relaunches).
//
// indexFileInner kept every embedded vector in memory and wrote them only when
// the whole file finished or a sub-batch failed. A quit, crash or power loss in
// between left the state row at 'indexing' with the count it STARTED with, so
// the launch sweep (RETRY_ELIGIBLE_INDEX_STATUSES has 'indexing') embedded the
// file again from chunk 0. On a large file the user paid for the same prefix on
// every relaunch until the quota ran out.
//
// The fix checkpoints each sub-batch as it lands. These tests drive a real
// ModeHybridRetriever over a real SQLite database: the first run hangs inside
// an embed call (the process "dies" there), and a NEW retriever on the same
// database stands in for the relaunch.
//
// Run with: npm run build:electron && ELECTRON_RUN_AS_NODE=1 electron --test electron/services/__tests__/ReferenceIndexCheckpoint2026_11_30.test.mjs

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Each "dead" run keeps its slot in the process-wide index gate (default 2), as
// a hung job would. Raise the limit before the module reads it so the frozen
// runs cannot starve the later tests.
process.env.NATIVELY_MODE_INDEX_MAX_CONCURRENT_FILES = '16';
const dist = (p) => pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron', p)).href;
const { ModeHybridRetriever, RETRY_ELIGIBLE_INDEX_STATUSES } = await import(dist('services/modes/ModeHybridRetriever.js'))
  .then(async (m) => ({ ...m, ...(await import(dist('services/ModeContextRetriever.js'))) }));
const Database = require('better-sqlite3');

const SPACE = 'natively:voyage-4:4';

const SECTIONS = Array.from({ length: 6 }, (_, i) => `## Section ${i + 1}\n\n` + `Microservice architecture number ${i + 1} separates responsibilities, scales each service on its own and talks through message queues and well defined APIs. `.repeat(12));
const FILE = { id: 'f1', modeId: 'm1', fileName: 'notes.pdf', createdAt: '', content: SECTIONS.join('\n\n') };

/**
 * One chunk per sub-batch. `hangAt` makes that call never settle: the run is
 * frozen exactly where a killed process would have stopped.
 */
function pipeline({ hangAt = -1 } = {}) {
  const state = { calls: 0, embeddedTexts: 0 };
  return {
    state,
    isReady: () => true,
    getActiveSpaceKey: () => SPACE,
    getActiveProviderName: () => 'natively',
    getActiveProviderMaxBatch: () => 1,
    isRunningOnStandIn: () => false,
    getEmbeddingForQuery: async () => [1, 0, 0, 0],
    getEmbeddingsWithFallback: (texts) => {
      const n = state.calls++;
      if (n === hangAt) return new Promise(() => { /* the process died here */ });
      state.embeddedTexts += texts.length;
      return Promise.resolve({ embeddings: texts.map(() => [0.5, 0.5, 0, 0]), space: SPACE });
    },
  };
}

/** Resolve once the scripted pipeline has been called `n` times. */
async function untilCalls(p, n) {
  for (let i = 0; i < 200 && p.state.calls < n; i++) await new Promise((r) => setImmediate(r));
  assert.ok(p.state.calls >= n, `expected ${n} embed calls, saw ${p.state.calls}`);
}

let db;
beforeEach(() => { db = new Database(':memory:'); });

const vectorRows = () => db.prepare("SELECT COUNT(*) AS n FROM mode_reference_chunks WHERE file_id = 'f1' AND embedding IS NOT NULL").get().n;

describe('a reference index that dies part-way', () => {
  test('keeps the sub-batches that already landed, and says so in the state row', async () => {
    const first = pipeline({ hangAt: 3 });
    const before = new ModeHybridRetriever(db, {}, first);
    before.indexFile(FILE); // never settles: the process "dies" in call 3
    await untilCalls(first, 4);

    assert.equal(vectorRows(), 3, 'the three embedded chunks are on disk before the file finishes');
    const st = before.getFileIndexStatus('f1');
    assert.equal(st.status, 'indexing');
    assert.equal(st.embeddedChunkCount, 3, 'the checkpoint count moves with every sub-batch');
    assert.ok(RETRY_ELIGIBLE_INDEX_STATUSES.has(st.status), 'the launch sweep will pick the file up');
  });

  test('the relaunch embeds only the chunks the dead run had not reached', async () => {
    const first = pipeline({ hangAt: 3 });
    new ModeHybridRetriever(db, {}, first).indexFile(FILE);
    await untilCalls(first, 4);

    // Relaunch: a new retriever on the same database.
    const second = pipeline();
    const after = new ModeHybridRetriever(db, {}, second);
    await after.indexFile(FILE);

    const total = db.prepare("SELECT COUNT(*) AS n FROM mode_reference_chunks WHERE file_id = 'f1'").get().n;
    assert.ok(total >= 5, `fixture must chunk into several pieces (got ${total})`);
    assert.equal(second.state.embeddedTexts, total - 3, 'the first three chunks are not bought again');
    assert.deepEqual(after.getFileIndexStatus('f1'), { status: 'ready', chunkCount: total, embeddedChunkCount: total });
    assert.equal(vectorRows(), total);
  });

  test('a run that completes normally still ends ready with every vector', async () => {
    const p = pipeline();
    const r = new ModeHybridRetriever(db, {}, p);
    await r.indexFile(FILE);
    const total = db.prepare("SELECT COUNT(*) AS n FROM mode_reference_chunks WHERE file_id = 'f1'").get().n;
    assert.equal(p.state.embeddedTexts, total);
    assert.deepEqual(r.getFileIndexStatus('f1'), { status: 'ready', chunkCount: total, embeddedChunkCount: total });
    assert.equal(vectorRows(), total);
  });
});

describe('an unexpected error after the vectors were saved', () => {
  test('keeps them, and the retry finishes without embedding anything again', async () => {
    const p = pipeline();
    const r = new ModeHybridRetriever(db, {}, p);
    // Every sub-batch lands and is checkpointed; then the final full write
    // throws (a bug, a locked database surfacing as an exception) and the
    // error escapes the batch loop into indexFileInner's outer catch.
    const real = r.persistChunks.bind(r);
    let thrown = false;
    r.persistChunks = (...args) => {
      if (!thrown && args[2]) { thrown = true; throw new Error('unexpected'); }
      return real(...args);
    };
    await r.indexFile(FILE);
    assert.ok(thrown, 'the fixture must reach the final write');
    const total = db.prepare("SELECT COUNT(*) AS n FROM mode_reference_chunks WHERE file_id = 'f1'").get().n;
    assert.equal(vectorRows(), total, 'the outer catch must not wipe the saved vectors');
    const st = r.getFileIndexStatus('f1');
    assert.equal(st.status, 'failed', 'still retried by the launch sweep');
    assert.equal(st.embeddedChunkCount, total);

    const retry = pipeline();
    const again = new ModeHybridRetriever(db, {}, retry);
    await again.indexFile(FILE);
    assert.equal(retry.state.embeddedTexts, 0, 'nothing is bought twice');
    assert.deepEqual(again.getFileIndexStatus('f1'), { status: 'ready', chunkCount: total, embeddedChunkCount: total });
  });
});

describe('the same file in two modes', () => {
  const COPY = { ...FILE, id: 'f2', modeId: 'm2' };
  const rowsOf = (id) => db.prepare('SELECT COUNT(*) AS n FROM mode_reference_chunks WHERE file_id = ? AND embedding IS NOT NULL').get(id).n;

  test('the second copy reuses the first copy\'s vectors instead of buying them again', async () => {
    const r = new ModeHybridRetriever(db, {}, pipeline());
    await r.indexFile(FILE);
    const total = rowsOf('f1');

    const p = pipeline();
    const r2 = new ModeHybridRetriever(db, {}, p);
    await r2.indexFile(COPY);
    assert.equal(p.state.embeddedTexts, 0);
    assert.deepEqual(r2.getFileIndexStatus('f2'), { status: 'ready', chunkCount: total, embeddedChunkCount: total });
    assert.equal(rowsOf('f2'), total);
    assert.equal(rowsOf('f1'), total, 'the donor is left as it was');
  });

  test('a copy of a half-indexed file embeds only what neither copy has', async () => {
    const first = pipeline({ hangAt: 3 });
    new ModeHybridRetriever(db, {}, first).indexFile(FILE);
    await untilCalls(first, 4);

    const p = pipeline();
    const r2 = new ModeHybridRetriever(db, {}, p);
    await r2.indexFile(COPY);
    const total = db.prepare("SELECT COUNT(*) AS n FROM mode_reference_chunks WHERE file_id = 'f2'").get().n;
    assert.equal(p.state.embeddedTexts, total - 3);
    assert.equal(r2.getFileIndexStatus('f2').status, 'ready');
  });

  test('different content is never seeded from another file', async () => {
    await new ModeHybridRetriever(db, {}, pipeline()).indexFile(FILE);
    const other = { ...COPY, content: FILE.content.replace(/Microservice/g, 'Monolith') };
    const p = pipeline();
    const r2 = new ModeHybridRetriever(db, {}, p);
    await r2.indexFile(other);
    assert.equal(p.state.embeddedTexts, rowsOf('f2'), 'every chunk embedded on its own');
  });
});
