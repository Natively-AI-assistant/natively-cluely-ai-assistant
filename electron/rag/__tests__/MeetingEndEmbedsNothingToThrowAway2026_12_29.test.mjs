// At the end of a meeting the live index is deleted a moment later, and the whole transcript is indexed anew under
// the meeting's own id. Its last lines were embedded all the same (2026-12-29): one paid request per meeting, and
// with a slow provider up to a minute before the real indexing began.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const { LiveRAGIndexer } = require(path.join(root, 'dist-electron/electron/rag/LiveRAGIndexer.js'));
const { RAGManager } = require(path.join(root, 'dist-electron/electron/rag/RAGManager.js'));
const settle = (ms = 20) => new Promise((done) => setTimeout(done, ms));
const said = (word, n) => Array.from({ length: n }, (_, i) => ({ text: `${word} sentence number ${i} with enough words in it to make a chunk`, speaker: 'them', timestamp: 1000 * i }));

function meeting() {
  const asked = [], stored = [], answers = [];
  let saved = 0;
  const indexer = new LiveRAGIndexer(
    { saveChunks: (chunks) => chunks.map(() => ++saved), storeEmbedding: (id) => { stored.push(id); }, stampMeetingSpaceIfUnset() {} },
    { isReady: () => true, getEmbeddingsWithFallback: (texts) => { asked.push(texts.join(' ')); return new Promise((resolve) => answers.push(() => resolve({ embeddings: texts.map(() => [1, 0, 0]), provider: 'test', space: 'test:space:3', dimensions: 3 }))); } },
  );
  const manager = Object.create(RAGManager.prototype);
  manager.liveIndexer = indexer;
  return { asked, stored, answers, indexer, end: () => manager.stopLiveIndexing() };
}
const inTime = (work, what) => Promise.race([work, settle(500).then(() => { throw new Error(what); })]);

test('the last lines of a meeting are not embedded to be deleted', async () => {
  const m = meeting();
  m.indexer.start('live-meeting-current');
  m.indexer.feedSegments(said('last', 6));
  await inTime(m.end(), 'the end of the meeting waited for the provider');
  assert.deepEqual(m.asked, []);
  assert.equal(m.indexer.isRunning(), false);
});

test('a request on its way does not hold the end up, and leaves nothing behind', async () => {
  const m = meeting();
  m.indexer.start('live-meeting-current');
  m.indexer.feedSegments(said('early', 6));
  void m.indexer.tick(); await settle();
  assert.equal(m.asked.length, 1);
  await inTime(m.end(), 'the end of the meeting waited for the provider');
  m.answers.forEach((answer) => answer()); await settle();
  assert.deepEqual(m.stored, [], 'its rows are gone by then');
  assert.equal(m.asked.length, 1, 'and nothing more is asked for');
});

test('the next meeting is indexed as ever while the answer for the one before is still out', async () => {
  const m = meeting();
  m.indexer.start('live-meeting-current');
  m.indexer.feedSegments(said('first', 6));
  void m.indexer.tick(); await settle();
  await inTime(m.end(), 'the end of the meeting waited for the provider');
  m.indexer.start('live-meeting-current');
  m.indexer.feedSegments(said('second', 6));
  void m.indexer.tick(); await settle();
  assert.equal(m.asked.length, 2);
  m.answers[0](); await settle();
  // The late one must not open the door to a second round beside the one that is running.
  void m.indexer.tick(); await settle();
  assert.equal(m.asked.length, 2, 'one round at a time');
  m.answers[1](); await settle();
  assert.ok(m.indexer.hasIndexedChunks());
  assert.ok(m.stored.length > 0);
  await m.end();
});
