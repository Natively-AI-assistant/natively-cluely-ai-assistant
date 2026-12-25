// What a model thread keeps in memory besides the model (2026-12-26).
//
// Measured in the packaged app on macOS with the bundled search model (118 MB): the main process stood at 620 MB
// after a document was indexed and at 502 MB after the model had been unloaded. Two causes:
//   1. the library that loads the models read every file into memory as soon as it was looked at, also the model
//      file, of which it only passes the path on. Every on-device model pays for that, local speech too;
//   2. the leftovers of loading and indexing were never collected, because the thread then has nothing to do.
// Now 390 and 186 MB, with the same vectors.
//
// No platform branch: worker_threads, inspector and streams are the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/rag/__tests__/ModelThreadsGiveMemoryBack2026_12_26.test.mjs

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.NATIVELY_TEST_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const HELPER = path.join(ROOT, 'dist-electron/electron/utils/workerMemory.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-memory-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the library reads a model file only when somebody wants its contents', () => {
  const model = path.join(dir, 'models', 'org', 'tiny');
  fs.mkdirSync(path.join(model, 'onnx'), { recursive: true });
  const words = ['[PAD]', '[UNK]', '[CLS]', '[SEP]', '[MASK]', 'gate', 'five', 'hello'];
  fs.writeFileSync(path.join(model, 'config.json'), JSON.stringify({ model_type: 'bert', architectures: ['BertModel'] }));
  fs.writeFileSync(path.join(model, 'tokenizer_config.json'), JSON.stringify({ tokenizer_class: 'BertTokenizer', do_lower_case: true, unk_token: '[UNK]', sep_token: '[SEP]', pad_token: '[PAD]', cls_token: '[CLS]', mask_token: '[MASK]' }));
  fs.writeFileSync(path.join(model, 'tokenizer.json'), JSON.stringify({
    version: '1.0', added_tokens: [], normalizer: { type: 'BertNormalizer', lowercase: true }, pre_tokenizer: { type: 'BertPreTokenizer' }, post_processor: null, decoder: { type: 'WordPiece', prefix: '##' },
    model: { type: 'WordPiece', unk_token: '[UNK]', continuing_subword_prefix: '##', max_input_chars_per_word: 100, vocab: Object.fromEntries(words.map((w, i) => [w, i])) },
  }));
  fs.writeFileSync(path.join(model, 'onnx', 'model_quantized.onnx'), Buffer.alloc(8 * 1024 * 1024, 7)); // not a model: loading it fails, which is fine here
  const script = path.join(ROOT, `.tmp-model-memory-${process.pid}.mjs`);
  fs.writeFileSync(script, `
    import fs from 'node:fs';
    const opened = []; const real = fs.createReadStream; fs.createReadStream = (p, ...r) => { opened.push(String(p)); return real(p, ...r); };
    const { AutoModel, AutoTokenizer, env } = await import('@huggingface/transformers');
    env.allowRemoteModels = false; env.localModelPath = ${JSON.stringify(path.join(dir, 'models'))};
    let failed = ''; try { await AutoModel.from_pretrained('org/tiny', { local_files_only: true, dtype: 'q8' }); } catch (e) { failed = String(e.message); }
    const seen = opened.filter((p) => p.endsWith('.onnx')).length;
    const ids = async (o) => Array.from((await (await AutoTokenizer.from_pretrained('org/tiny', { local_files_only: true, ...o }))('hello gate five')).input_ids.data).map(Number);
    const steps = []; const plain = await ids({}); const watched = await ids({ progress_callback: (e) => { if (e.status === 'progress') steps.push([e.file, e.progress]); } });
    console.log('RESULT ' + JSON.stringify({ seen, failed, plain, watched, finished: steps.filter(([, p]) => p === 100).map(([f]) => f).sort() }));
  `);
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  fs.rmSync(script, { force: true });
  const out = JSON.parse(/RESULT (.*)/.exec(run.stdout)?.[1] ?? 'null');

  test('a model file, handed on by its path, is not read by the library', () => {
    assert.ok(out, run.stderr.slice(-800));
    assert.match(out.failed, /protobuf|model/i, 'the model file did reach the runtime');
    assert.equal(out.seen, 0);
  });
  test('files read with a progress bar still arrive whole', () => {
    assert.deepEqual(out.plain, [7, 5, 6]);
    assert.deepEqual(out.watched, out.plain);
    assert.deepEqual(out.finished, ['tokenizer.json', 'tokenizer_config.json']);
  });
});

describe('leftovers are collected in a quiet moment', () => {
  const { collectWhenQuiet, collectGarbageHere } = fs.existsSync(HELPER) ? require(HELPER) : {};
  test('only after work that leaves much behind, once, and not while work goes on', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let collected = 0; const c = collectWhenQuiet(5_000, () => { collected += 1; });
    c.idle(false); t.mock.timers.tick(60_000); assert.equal(collected, 0, 'a single question leaves little');
    c.idle(true); t.mock.timers.tick(4_000); c.busy(); t.mock.timers.tick(60_000); assert.equal(collected, 0, 'a long piece of work holds it back');
    c.idle(false); t.mock.timers.tick(4_999); assert.equal(collected, 0); t.mock.timers.tick(1); assert.equal(collected, 1, 'and it is made up for afterwards');
    c.idle(false); t.mock.timers.tick(60_000); assert.equal(collected, 1);
  });
  test('it really frees memory, on the thread that asks for it', async () => {
    const w = new Worker(`const { parentPort } = require('worker_threads'); const { collectGarbageHere } = require(${JSON.stringify(HELPER)});
      let big = Array.from({ length: 300000 }, (_, i) => ({ i })); const ref = new WeakRef(big); big = null;
      setTimeout(async () => { const done = await collectGarbageHere(); setTimeout(() => parentPort.postMessage({ done, gone: ref.deref() === undefined }), 20); }, 20);`, { eval: true });
    const answer = await new Promise((resolve, reject) => { w.once('message', resolve); w.once('error', reject); }).finally(() => w.terminate());
    assert.deepEqual(answer, { done: true, gone: true });
    assert.equal(await collectGarbageHere(), true);
  });
});

const models = [process.env.NATIVELY_LOCAL_MODELS_PATH ?? '', path.join(ROOT, 'resources/models')].find((m) => fs.existsSync(path.join(m, 'Xenova/multilingual-e5-small/onnx/model_quantized.onnx')));
describe('the search model thread', { skip: !models && 'the bundled model is not in this checkout' }, () => {
  test('collects after loading, after a long file and after the unload; not after a question', { timeout: 60_000 }, async (t) => {
    // The real worker and model; only its clock runs faster (5 s of quiet = 60 ms, 15 idle minutes = 700 ms).
    const w = new Worker(`const { parentPort } = require('worker_threads'); const { Session } = require('inspector'); const post = Session.prototype.post;
      Session.prototype.post = function (m, ...r) { if (m === 'HeapProfiler.collectGarbage') parentPort.postMessage({ collected: true }); return post.call(this, m, ...r); };
      const wait = globalThis.setTimeout; globalThis.setTimeout = (f, ms, ...r) => wait(f, ms === 5000 ? 60 : ms === 900000 ? 700 : ms, ...r);
      require(${JSON.stringify(path.join(ROOT, 'dist-electron/electron/rag/providers/localEmbeddingWorker.js'))});`, { eval: true, stdout: true });
    let gone = false; w.once('exit', () => { gone = true; });
    t.after(() => gone || new Promise((resolve) => { w.once('exit', resolve); w.postMessage({ type: 'shutdown' }); })); // asked to go, also when a check fails
    let collected = 0; let id = 0; const waiting = new Map();
    w.on('message', (m) => { if (m.collected) collected += 1; else waiting.get(m.requestId)?.(m); });
    const cfg = { modelId: 'multilingual-e5-small', hfModelId: 'Xenova/multilingual-e5-small', modelPath: models, runtime: 'onnx', dimensions: 384, pooling: 'mean' };
    const ask = (m) => new Promise((resolve) => { const n = ++id; waiting.set(n, resolve); w.postMessage({ ...cfg, ...m, requestId: n }); });
    const quiet = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));
    await ask({ type: 'init' }); await quiet(); assert.equal(collected, 1, 'after loading');
    const first = await ask({ type: 'embed', texts: ['query: which gate'] }); await quiet(); assert.equal(collected, 1, 'not after a question');
    for (let i = 0; i < 2; i++) await ask({ type: 'embed', texts: Array.from({ length: 8 }, (_, k) => `passage: gate ${i * 8 + k}`) });
    await quiet(); assert.equal(collected, 2, 'after a long file');
    await quiet(1200); assert.equal(collected, 3, 'after the unload');
    const again = await ask({ type: 'embed', texts: ['query: which gate'] });
    assert.deepEqual(again.vectors, first.vectors, 'the next question loads the model again and finds the same');
    await quiet(); assert.equal(collected, 4);
  });
});
