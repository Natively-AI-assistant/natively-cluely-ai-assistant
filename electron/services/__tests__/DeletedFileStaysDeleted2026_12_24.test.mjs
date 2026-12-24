// A mode file deleted while it is being indexed: the job went on, sent the rest
// of the document to the embedding provider and wrote its text back into the
// database, where nothing lists it and nothing removes it (2026-12-24).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
process.env.NATIVELY_MODE_INDEX_MAX_CONCURRENT_FILES = '1';
const { ModeHybridRetriever } = await import(pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)),
  '../../../dist-electron/electron/services/modes/ModeHybridRetriever.js')).href);
const Database = require('better-sqlite3');

const SPACE = 'natively:voyage-4:4';
const text = (n) => Array.from({ length: n }, (_, i) => `## Part ${i + 1}\n\n` + `The salary of person ${i + 1} is a private figure that is written down in this part of the document. `.repeat(12)).join('\n\n');
const file = (id, parts = 6) => ({ id, modeId: 'm1', fileName: `${id}.pdf`, createdAt: '', content: text(parts) });

/** Every call waits until the test answers it. */
function pipeline(maxBatch = 1) {
  const calls = [];
  return {
    calls,
    isReady: () => true, getActiveSpaceKey: () => SPACE, getActiveProviderName: () => 'natively',
    getActiveProviderMaxBatch: () => maxBatch, isRunningOnStandIn: () => false,
    getEmbeddingsWithFallback: (texts) => new Promise((resolve, reject) => calls.push({
      texts, answer: () => resolve({ embeddings: texts.map(() => [0.5, 0.5, 0, 0]), space: SPACE }), fail: reject,
    })),
  };
}
const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 2)); assert.ok(ok()); };

let db;
beforeEach(() => { db = new Database(':memory:'); });
const kept = (id) => db.prepare('SELECT COUNT(*) n FROM mode_reference_chunks WHERE file_id = ?').get(id).n
  + db.prepare('SELECT COUNT(*) n FROM mode_reference_index_state WHERE file_id = ?').get(id).n;

test('deleted between two batches: nothing is written back and nothing more is sent', async () => {
  const pipe = pipeline(); const r = new ModeHybridRetriever(db, {}, pipe);
  const job = r.indexFile(file('ref_a'));
  await until(() => pipe.calls.length === 1); pipe.calls[0].answer();
  await until(() => pipe.calls.length === 2);
  assert.ok(kept('ref_a') > 0, 'precondition: the first batch was stored');
  r.removeFileIndex('ref_a');
  pipe.calls[1].answer(); await job;
  assert.equal(kept('ref_a'), 0);
  assert.equal(pipe.calls.length, 2);
});

test('deleted while its only batch is out, and while a failed one waits to be sent again', async () => {
  const pipe = pipeline(64); const r = new ModeHybridRetriever(db, {}, pipe);
  let job = r.indexFile(file('ref_b', 2));
  await until(() => pipe.calls.length === 1);
  r.removeFileIndex('ref_b'); pipe.calls[0].answer(); await job;
  assert.equal(kept('ref_b'), 0);

  job = r.indexFile(file('ref_c', 2));
  await until(() => pipe.calls.length === 2);
  pipe.calls[1].fail(Object.assign(new Error('busy'), { retryAfter: 0.05 }));
  await new Promise((done) => setTimeout(done, 10));
  r.removeFileIndex('ref_c'); await job;
  assert.equal(pipe.calls.length, 2, 'the deleted text is not sent a second time');
  assert.equal(kept('ref_c'), 0);
});

test('deleted while it waits its turn, or before a pass that had listed it reaches it', async () => {
  const pipe = pipeline(64); const r = new ModeHybridRetriever(db, {}, pipe);
  const first = r.indexFile(file('ref_d', 2)); const second = r.indexFile(file('ref_e', 2));
  await until(() => pipe.calls.length === 1);
  r.removeFileIndex('ref_e'); pipe.calls[0].answer(); await first; await second;
  await r.indexFile(file('ref_e', 2));
  assert.equal(pipe.calls.length, 1);
  assert.equal(kept('ref_e'), 0);
  assert.ok(kept('ref_d') > 0, 'the other file is indexed as before');
});

test('a profile document replaced while it is indexed stops; the same one uploaded again is indexed', async () => {
  const pipe = pipeline(64); const r = new ModeHybridRetriever(db, {}, pipe);
  const old = r.indexFile(file('profile:resume:v1', 2));
  await until(() => pipe.calls.length === 1);
  r.pruneFileIndexesByPrefix('profile:resume:', 'profile:resume:v2');
  const again = r.indexFile(file('profile:resume:v1', 2));
  const written = () => db.prepare("SELECT COUNT(*) n FROM mode_reference_chunks WHERE file_id = 'profile:resume:v1'").get().n;
  pipe.calls[0].answer(); await old;
  assert.equal(written(), 0);
  await until(() => pipe.calls.length === 2); pipe.calls[1].answer(); await again;
  assert.ok(written() > 0);
});

test('what earlier versions left behind goes at the launch pass, and only that', () => {
  const r = new ModeHybridRetriever(db, {}, pipeline());
  const add = (id) => {
    db.prepare('INSERT INTO mode_reference_chunks (file_id, chunk_index, text, created_at) VALUES (?, 0, ?, 0)').run(id, 'text');
    db.prepare("INSERT INTO mode_reference_index_state (file_id, file_hash, indexed_at) VALUES (?, 'h', 0)").run(id);
  };
  for (const id of ['ref_gone', 'ref_here', 'profile:resume:v1', 'refund.pdf']) add(id);
  assert.equal(r.dropIndexesOfMissingFiles(), 0, 'without a list of files nothing is touched');
  assert.equal(kept('ref_gone'), 2);
  db.exec("CREATE TABLE mode_reference_files (id TEXT PRIMARY KEY); INSERT INTO mode_reference_files VALUES ('ref_here')");
  assert.equal(r.dropIndexesOfMissingFiles(), 1);
  assert.deepEqual(['ref_gone', 'ref_here', 'profile:resume:v1', 'refund.pdf'].map(kept), [0, 2, 2, 2]);
});
