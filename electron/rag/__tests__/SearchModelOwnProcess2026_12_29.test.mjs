// The bundled search model in a process of its own, ended when nobody uses it (2026-12-29).
//
// It ran in a thread of the main program. Measured in the app on macOS: 129 MB before it was loaded (about 20 s after a
// first start, to index the example meeting), 375 MB with it, 230 MB after the thread had been let go, 267 MB after the
// second time. What the engine took does not come back from a thread, and it stayed for 15 minutes in any case. A
// process gives everything back when it ends, and the next question has the model again in 0.4 s.
//
// The built-in reranker is the same: 20 of its 120 MB came back from its thread.
//
// The classes are the compiled ones; the process, the thread and the clock are stand-ins. No platform branch: the same
// code starts the process on macOS and Windows (utils/modelWorkerHost.ts).
//
// Run: npm run build:electron && node --test electron/rag/__tests__/SearchModelOwnProcess2026_12_29.test.mjs

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'search-process-'));
process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB = '64';
delete process.env.NATIVELY_MODEL_WORKER;

const processes = [], threads = [];
/** Set to hold an answer back until it is called. */
let hold = null;
const answer = (msg, say) => {
  const now = () => say(msg.type === 'rerank'
    ? { type: 'result', requestId: msg.requestId, scores: msg.passages.map((_, i) => i) }
    : msg.type === 'embed'
    ? { type: 'result', requestId: msg.requestId, vectors: msg.texts.map(() => new Array(msg.dimensions).fill(0.1)) }
    : { type: 'ready', requestId: msg.requestId });
  if (hold && msg.type === 'embed') hold.push(now); else setImmediate(now);
};
class Child extends EventEmitter {
  constructor(script, options) { super(); Object.assign(this, { script, options, asked: [], killed: 0, pid: 4000 + processes.length }); setImmediate(() => this.emit('message', { type: 'hello' })); }
  postMessage(msg) { this.asked.push(msg.type); answer(msg, (m) => this.emit('message', m)); }
  kill() { this.killed += 1; setImmediate(() => this.emit('exit', 0)); return true; }
}
class Thread extends EventEmitter {
  constructor() { super(); threads.push(this); }
  postMessage(msg) { if (msg.type === 'shutdown') setImmediate(() => this.emit('exit', 0)); else answer(msg, (m) => this.emit('message', m)); }
  unref() {} terminate() { return Promise.resolve(1); }
}
const fork = (script, _args, options) => { const c = new Child(script, options); processes.push(c); return c; };

const original = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { utilityProcess: { fork }, app: { getPath: () => userData, isReady: () => true, isPackaged: false, getAppPath: () => userData, on() {}, once() {} } };
  const real = original.call(this, request, ...rest);
  return request === 'worker_threads' || request === 'node:worker_threads' ? { ...real, Worker: Thread } : real;
};
const require = createRequire(import.meta.url);
const { LocalEmbeddingProvider } = require(path.join(ROOT, 'dist-electron/electron/rag/providers/LocalEmbeddingProvider.js'));
const { getLocalReranker } = require(path.join(ROOT, 'dist-electron/electron/rag/LocalReranker.js'));
const { setMeetingProbe, wakeRestingModels, spawnModelWorker, SEARCH_WORKER, __resetModelWorkerHostForTests } = require(path.join(ROOT, 'dist-electron/electron/utils/modelWorkerHost.js'));
const { acquireOnnxSlot, describeOnnxGate } = require(path.join(ROOT, 'dist-electron/electron/utils/onnxThreadConfig.js'));

const MIN = 60_000;
/** Time passes in steps: a timer set by a timer counts from when that one ran. */
const pass = (ms) => { for (let left = ms; left > 0; left -= 1_000) mock.timers.tick(Math.min(1_000, left)); };
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
let provider, says;
/** While `f` runs every process answers its first message with an error, or ends on it. */
const fails = (child, msg) => child.emit('message', { type: 'error', requestId: msg.requestId, error: 'no such file' });
const dies = (child) => child.emit('exit', 9);
const broken = async (f, how = fails) => { const was = Child.prototype.postMessage; Child.prototype.postMessage = function (msg) { this.asked.push(msg.type); if (msg.type === 'init') setImmediate(() => how(this, msg)); }; try { await f(); } finally { Child.prototype.postMessage = was; } };
const real = { ...console };
beforeEach(() => {
  processes.length = 0; threads.length = 0; hold = null; says = [];
  for (const k of ['log', 'warn', 'error']) console[k] = (...a) => says.push(a.join(' '));
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  setMeetingProbe?.(() => false);
  provider = new LocalEmbeddingProvider();
});
afterEach(async () => { hold = null; const end = provider.dispose(); await settle(); await end; mock.timers.reset(); Object.assign(console, real); });

describe('the bundled search model', () => {
  test('runs in a process of its own and answers from there', async () => {
    assert.equal((await provider.embedQuery('which gate')).length, 384);
    assert.equal(threads.length, 0, 'nothing of it in the main program');
    assert.equal(processes.length, 1);
    assert.equal(processes[0].options.serviceName, 'Natively Search');
    assert.match(processes[0].script, /localEmbeddingWorker\.js$/);
  });

  test('ends after five minutes without a question, and only then', async () => {
    await provider.embed('a');
    pass(4 * MIN); await provider.embedQuery('b');
    pass(4 * MIN + 59_000); await settle();
    assert.equal(processes[0].killed, 0, 'the wait starts over with every text');
    pass(1_000); await settle();
    assert.equal(processes[0].killed, 1);
  });

  test('is still counted as ready while it rests, and the next question has it again', async () => {
    await provider.embed('a');
    pass(5 * MIN); await settle();
    assert.equal(provider.isLoaded(), true, 'else the question would be searched by its words only');
    const both = await Promise.all([provider.embedQuery('b'), provider.embedQuery('c')]);
    assert.deepEqual(both.map((v) => v.length), [384, 384]);
    assert.equal(processes.length, 2, 'one start for both');
    assert.deepEqual(processes[1].asked, ['init', 'embed', 'embed']);
    pass(5 * MIN); await settle();
    assert.equal(processes[1].killed, 1, 'and it rests again');
  });

  test('is not ended while a text is being worked on', async () => {
    await provider.embed('a');
    hold = []; const long = provider.embed('a long file').catch((e) => e.message);
    await settle(); pass(20_000); await settle();
    assert.equal(processes[0].killed, 0);
    hold.shift()(); hold = null;
    assert.equal((await long).length, 384);
  });

  test('stays fifteen minutes during a meeting', async () => {
    setMeetingProbe(() => true);
    await provider.embed('a');
    pass(14 * MIN + 59_000); await settle();
    assert.equal(processes[0].killed, 0);
    pass(1_000); await settle();
    assert.equal(processes[0].killed, 1);
  });

  test('goes five minutes after a meeting that kept it', async () => {
    let meeting = true; setMeetingProbe(() => meeting);
    await provider.embed('a');
    pass(7 * MIN); meeting = false; pass(3 * MIN); await settle();
    assert.equal(processes[0].killed, 1, 'looked at again every five minutes');
  });

  test('comes back when a meeting starts, but is not loaded for it when it never was', async () => {
    wakeRestingModels(); await settle();
    assert.equal(processes.length, 0, 'not needed in this run so far');
    await provider.embed('a');
    wakeRestingModels(); await settle(); assert.equal(processes.length, 1, 'it is there');
    pass(5 * MIN); await settle();
    wakeRestingModels(); await settle();
    assert.deepEqual(processes[1].asked, ['init']);
    pass(5 * MIN); await settle();
    assert.equal(processes[1].killed, 1, 'and goes again when nobody asks');
  });

  // Asked by isLoaded() first, as the app does (EmbeddingPipeline.isReady): with a no there, no question would try again.
  test('one that does not come back once is tried again by the next question, in a new process', async () => {
    await provider.embed('a');
    pass(5 * MIN); await settle(); const held = describeOnnxGate();
    await broken(() => assert.rejects(provider.embedQuery('b'), /no such file/)); await settle();
    assert.equal(processes[1].killed, 1, 'nothing is left running that has no model');
    assert.equal(provider.isLoaded(), true);
    assert.equal(describeOnnxGate(), held, 'its place is kept');
    assert.equal((await provider.embedQuery('c')).length, 384);
    assert.equal(processes.length, 3);
    pass(5 * MIN); await settle();
    assert.equal(processes[2].killed, 1, 'and it rests again');
  });

  test('after three times in a row the search goes on by words, and its place is free', async () => {
    const free = describeOnnxGate(); await provider.embed('a');
    pass(5 * MIN); await settle();
    await broken(async () => { for (let i = 0; i < 3; i++) { assert.equal(provider.isLoaded(), true); await assert.rejects(provider.embedQuery('b'), /no such file/); } });
    assert.equal(provider.isLoaded(), false);
    assert.equal(describeOnnxGate(), free);
    assert.equal((await provider.embedQuery('c')).length, 384, 'what asks all the same, as an indexing does, still gets it');
  });

  test('a process that dies while it comes back says nothing about the files: the next question starts another', async () => {
    await provider.embed('a');
    pass(5 * MIN); await settle(); const held = describeOnnxGate();
    await broken(() => assert.rejects(provider.embedQuery('b'), /exited with code 9/), dies);
    assert.equal(provider.__getNonRecoverableLoadError(), null, 'it had worked in this run');
    assert.equal(provider.isLoaded(), true); assert.equal(describeOnnxGate(), held);
    assert.equal((await provider.embedQuery('c')).length, 384);
  });

  test('one that dies each time it comes back is left alone after the third', async () => {
    const free = describeOnnxGate(); await provider.embed('a');
    pass(5 * MIN); await settle();
    await broken(async () => { for (let i = 0; i < 3; i++) await assert.rejects(provider.embedQuery('b'), /exited with code 9/); }, dies);
    assert.equal(provider.isLoaded(), false); assert.equal(describeOnnxGate(), free);
    await assert.rejects(provider.embedQuery('c')); assert.equal(processes.length, 4);
  });

  test('a question while it rests does not wait for a place among the models', async () => {
    await provider.embed('a');
    pass(5 * MIN); await settle();
    const other = await acquireOnnxSlot('normal'); let second = null; void acquireOnnxSlot('normal').then((r) => { second = r; });
    await settle(); assert.equal(second, null, 'its place is kept, as it always was');
    assert.equal((await provider.embedQuery('b')).length, 384);
    other(); await settle(); second?.();
  });

  test('a replaced provider that rests gives its place back and starts nothing', async () => {
    await provider.embed('a');
    pass(5 * MIN); await settle();
    const held = describeOnnxGate(); await provider.dispose();
    assert.notEqual(describeOnnxGate(), held);
    assert.equal(provider.isLoaded(), false);
    assert.equal(processes.length, 1);
  });
});

describe('the built-in reranker', () => {
  const rank = async () => (await getLocalReranker().rerank('which gate', ['gate 5', 'the weather', 'gate 7']))?.map((r) => r.index);
  afterEach(async () => { getLocalReranker().dispose(); for (let i = 0; i < 3; i++) await settle(); });

  test('has a process of its own, which ends when unused and is back for the next question', async () => {
    assert.deepEqual(await rank(), [2, 1, 0]);
    assert.deepEqual([processes.length, threads.length], [1, 0]);
    assert.deepEqual([processes[0].options.serviceName, path.basename(processes[0].script)], ['Natively Search', 'localRerankerWorker.js']);
    pass(4 * MIN); await rank(); pass(4 * MIN); await settle();
    assert.equal(processes[0].killed, 0);
    pass(1 * MIN); await settle();
    assert.equal(processes[0].killed, 1);
    assert.equal(getLocalReranker().isLoaded(), true);
    assert.deepEqual(await rank(), [2, 1, 0]);
    assert.deepEqual(processes[1].asked, ['init', 'rerank']);
  });

  test('an old process that ends late does not take the new one with it', async () => {
    await rank(); const kill = Child.prototype.kill; let end; Child.prototype.kill = function () { this.killed += 1; end = () => this.emit('exit', 0); return true; };
    try { pass(5 * MIN); await settle(); } finally { Child.prototype.kill = kill; }
    assert.deepEqual(await rank(), [2, 1, 0]);
    end(); await settle();
    assert.deepEqual(await rank(), [2, 1, 0]);
    assert.equal(processes.length, 2);
  });

  test('one that fails or dies while it comes back is tried again, and given up after the third time', async () => {
    for (const how of [fails, dies]) {
      processes.length = 0; await rank(); const held = describeOnnxGate();
      pass(5 * MIN); await settle();
      await broken(async () => assert.equal(await rank(), undefined), how); await settle();
      assert.equal(getLocalReranker().isLoaded(), true); assert.equal(describeOnnxGate(), held);
      assert.deepEqual(await rank(), [2, 1, 0]); assert.equal(processes.length, 3);
      pass(5 * MIN); await settle();
      await broken(async () => { for (let i = 0; i < 3; i++) await rank(); }, how);
      assert.equal(getLocalReranker().isLoaded(), false);
      getLocalReranker().dispose(); await settle();
    }
  });

  test('keeps its place while it rests, gives it back when another model is chosen, and is back at a meeting', async () => {
    const free = describeOnnxGate(); await rank(); const held = describeOnnxGate(); assert.notEqual(held, free);
    pass(5 * MIN); await settle(); assert.equal(describeOnnxGate(), held);
    wakeRestingModels(); await settle();
    assert.deepEqual(processes[1].asked, ['init']);
    pass(5 * MIN); await settle(); getLocalReranker().dispose('model changed'); await settle();
    assert.equal(describeOnnxGate(), free);
    wakeRestingModels(); await settle(); assert.equal(processes.length, 2, 'nothing to bring back');
  });
});

describe('the meeting', () => {
  /** The real manager and pipeline over a database that holds nothing. */
  const manager = async () => {
    const { RAGManager } = require(path.join(ROOT, 'dist-electron/electron/rag/RAGManager.js'));
    const statement = { get: () => ({ c: 0, count: 0 }), all: () => [], run: () => ({ changes: 0 }), pluck: () => statement, iterate: () => [][Symbol.iterator]() };
    const db = { open: true, prepare: () => statement, exec() {}, pragma: () => [], transaction: (f) => f, loadExtension() {} };
    const rag = new RAGManager({ db, dbPath: path.join(userData, 'x.db'), extPath: '', embeddingMode: 'manual', embeddingProvider: 'local' });
    await settle();
    return rag;
  };
  test('keeps the model of the running app longer, and has it back at its start', async () => {
    const rag = await manager(); let meeting = false; rag.setMeetingActiveProbe(() => meeting);
    const p = rag.embeddingPipeline.provider;
    try {
      assert.equal(p?.name, 'local');
      await p.embed('a');
      pass(5 * MIN); await settle();
      assert.equal(processes[0].killed, 1);
      meeting = true; rag.startLiveIndexing('live-meeting-current'); await settle();
      assert.deepEqual(processes[1]?.asked, ['init'], 'brought back');
      pass(14 * MIN); await settle();
      assert.equal(processes[1].killed, 0, 'and kept');
    } finally { meeting = false; await rag.stopLiveIndexing(); const end = p?.dispose(); await settle(); await end; }
  });
});

describe('what stays as it was', () => {
  test('a GGUF model the user installed runs in a thread, and its thread lets go of it itself', async () => {
    const gguf = new LocalEmbeddingProvider({ modelPath: userData, runtime: 'gguf', dimensions: 384 });
    try {
      assert.equal((await gguf.embed('a')).length, 384);
      assert.deepEqual([processes.length, threads.length], [0, 1]);
      pass(20 * MIN); await settle();
      assert.equal((await gguf.embed('b')).length, 384);
      assert.equal(threads.length, 1, 'not ended from outside');
    } finally { const end = gguf.dispose(); await settle(); await end; }
  });

  test('a computer that does not start the process gets the thread, and keeps it', async () => {
    const blocked = () => { const c = new EventEmitter(); c.kill = () => true; c.postMessage = () => {}; setImmediate(() => c.emit('exit', 1)); return c; };
    const w = spawnModelWorker('/app/localEmbeddingWorker.js', { ...SEARCH_WORKER, fork: blocked, log: () => {} });
    await settle();
    try {
      assert.equal(w.host, 'thread');
      await provider.embed('a');
      assert.equal(threads.length, 2, 'the rest of the run uses threads');
      pass(20 * MIN); await settle();
      assert.equal((await provider.embed('b')).length, 384);
      assert.equal(threads.length, 2, 'a thread does not give its memory back, so it is not ended');
    } finally { __resetModelWorkerHostForTests(); }
  });

  for (const file of ['providers/localEmbeddingWorker.ts', 'localRerankerWorker.ts']) test(`${file} listens in either place and says hello last`, () => {
    const src = fs.readFileSync(path.join(ROOT, 'electron/rag', file), 'utf8');
    assert.match(src, /hostPortFor\(threadPort, process as \{ parentPort\?: any \}\);\s*(?:\/\/[^\n]*\n)*endOnUncaughtError\(parentPort\);/);
    assert.match(src.trimEnd(), /announceToHost\(parentPort\);$/);
  });
});

test('opening the question field brings the resting models back: the question comes seconds later', () => {
  const ipc = fs.readFileSync(path.join(ROOT, 'electron/ipcHandlers.ts'), 'utf8');
  const at = ipc.indexOf("safeHandle('prepare-first-answer'");
  assert.match(ipc.slice(at, ipc.indexOf('\n  });', at)), /\.wakeRestingModels\(\);/);
});
