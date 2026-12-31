// The built-in reranker works only for a search, and only while somebody waits for it (2026-12-29).
//
// Measured: it was loaded at every switch to a mode with files (13 -> 129 MB) and kept until quit, although a
// pack of up to 24,000 tokens is handed over whole and never searched. And past its 1.2 s limit it went on
// through all five batches, 0.8 s of CPU for a ranking that had been given up already.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import workers from 'node:worker_threads';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const compiled = (file) => require(path.join(root, 'dist-electron/electron', file));
const { Worker } = workers;
const settle = (ms = 150) => new Promise((done) => setTimeout(done, ms));
const settings = {};
globalThis.__nativelySettingsManagerV1__ = { get: (key) => settings[key], set: (key, value) => { settings[key] = value; return true; } };
process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB = '16'; // whatever this machine has free
process.env.NATIVELY_RAG_LOCAL_RERANK = '1';

test('a mode switch loads it for a pack that is searched, not for one that is read whole', async () => {
  const started = [];
  workers.Worker = class { constructor(file) { started.push(path.basename(String(file))); } on() { return this; } once() { return this; } off() { return this; } removeListener() { return this; } postMessage() {} unref() {} ref() {} };
  try {
    const { ModesManager } = compiled('services/ModesManager.js');
    const { isWholePackCorpus } = compiled('context-intelligence/retrieval/mode-retrieval-port.js');
    const switchTo = async (content) => {
      const manager = Object.create(ModesManager.prototype), file = { id: 'f', modeId: 'm', fileName: 'f.txt', content, createdAt: '' };
      Object.assign(manager, { getReferenceFiles: () => [file], reportReferenceIndexStatus() {}, modeContextRetriever: { getReferenceFileIndexStatus: () => ({ status: 'ready' }), referenceFileNeedsReindex: () => false } });
      await manager.prewarmModeReferenceIndex('m'); await settle();
    };
    const small = 'The harbour opens at nine. '.repeat(40), large = 'The harbour opens at nine. '.repeat(8000);
    assert.equal(isWholePackCorpus([{ content: small }]), true); assert.equal(isWholePackCorpus([{ content: large }]), false);
    await switchTo(small);
    assert.deepEqual(started, [], 'nothing searches a small pack');
    await switchTo(large);
    assert.deepEqual(started, ['localRerankerWorker.js'], 'a large one is searched, and the first question must not wait for the model');
  } finally { workers.Worker = Worker; }
});

test('once its time is up no further batch is started', async () => {
  const { ModeHybridRetriever } = compiled('services/modes/ModeHybridRetriever.js');
  const none = () => null, db = { prepare: () => ({ get: none, all: () => [], run() {} }), exec() {}, transaction: (fn) => fn };
  const retriever = new ModeHybridRetriever(db, { searchSimilar: async () => [], hasEmbeddings: () => false }, { isReady: () => false, getEmbedding: async () => [0.1], getEmbeddingForQuery: async () => [0.1], getActiveProviderName: () => 'test', getActiveSpaceKey: none });
  let asked = 0, sizes = 0;
  retriever.__setRerankerForTests({ rerank: async (_q, passages) => { asked++; sizes += passages.length; await settle(700); return passages.map((_, index) => ({ index, score: -index })); } });
  const content = Array.from({ length: 40 }, (_, i) => `${i + 1}. Section payload ${i}\n${`payload${i}. `.repeat(400)}`).join('\n');
  const result = await retriever.retrieve({ query: 'payload section', modeId: 'mode1', files: [{ id: 'a', modeId: 'mode1', fileName: 'doc.txt', content, createdAt: new Date().toISOString() }], tokenBudget: 4000, topK: 6, allowRerank: true, forceDocumentGrounding: true });
  assert.ok(result.chunks.length > 0, 'the answer has its passages');
  assert.ok(sizes > 6, 'more than one batch was needed');
  const atTheLimit = asked;
  await settle(1500);
  assert.equal(asked, atTheLimit, 'the rest would be ranked for nobody');
});

const model = path.join(root, 'resources/models/Xenova/ms-marco-MiniLM-L-6-v2');
test('unused for a while the model leaves memory, and is back for the next question with the same ranking', { skip: !fs.existsSync(path.join(model, 'tokenizer.json')) && 'the bundled model is not in this checkout' }, async () => {
  const worker = new Worker(path.join(root, 'dist-electron/electron/rag/localRerankerWorker.js'), { stdout: true, env: { ...process.env, NATIVELY_RERANK_IDLE_UNLOAD_MS: '400' } });
  let said = ''; worker.stdout.on('data', (d) => { said += d; });
  let id = 0; const ask = (message) => new Promise((resolve, reject) => { const requestId = ++id; const hear = (m) => { if (m.requestId !== requestId) return; worker.off('message', hear); m.type === 'error' ? reject(new Error(m.error)) : resolve(m); }; worker.on('message', hear); worker.postMessage({ ...message, requestId, modelId: 'Xenova/ms-marco-MiniLM-L-6-v2', modelPath: path.join(root, 'resources/models'), isPackaged: true, dtype: 'q8' }); });
  try {
    const question = { type: 'rerank', query: 'When does the harbour open?', passages: ['The harbour opens at nine.', 'Bread is baked at night.'] };
    await ask({ type: 'init' });
    const first = await ask(question);
    assert.ok(first.scores[0] > first.scores[1]);
    // Questions that keep coming hold it.
    for (let i = 0; i < 3; i++) { await settle(250); await ask(question); }
    assert.equal(said.match(/loaded successfully/g).length, 1, 'still the first load');
    assert.doesNotMatch(said, /Unloading/);
    await settle(1200);
    assert.match(said, /Unloading/);
    const again = await ask(question);
    assert.deepEqual(again.scores, first.scores);
    assert.equal(said.match(/loaded successfully/g).length, 2);
  } finally { worker.postMessage({ type: 'shutdown' }); await new Promise((r) => worker.once('exit', r)); }
});
