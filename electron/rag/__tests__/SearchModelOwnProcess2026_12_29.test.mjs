// The bundled search model in a process of its own, ended when nobody uses it (2026-12-29).
//
// It ran in a thread of the main program. Measured in the app on macOS: 129 MB before it was loaded (about 20 s after a
// first start, to index the example meeting), 375 MB with it, 230 MB after the thread had been let go, 267 MB after the
// second time. What the engine took does not come back from a thread, and it stayed for 15 minutes in any case. A
// process gives everything back when it ends, and the next question has the model again in 0.4 s.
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
  const now = () => say(msg.type === 'embed'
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

const MIN = 60_000;
/** Time passes in steps: a timer set by a timer counts from when that one ran. */
const pass = (ms) => { for (let left = ms; left > 0; left -= 1_000) mock.timers.tick(Math.min(1_000, left)); };
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
let provider, says;
const real = { ...console };
beforeEach(() => {
  processes.length = 0; threads.length = 0; hold = null; says = [];
  for (const k of ['log', 'warn', 'error']) console[k] = (...a) => says.push(a.join(' '));
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  LocalEmbeddingProvider.meetingRuns = () => false;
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
    LocalEmbeddingProvider.meetingRuns = () => true;
    await provider.embed('a');
    pass(14 * MIN + 59_000); await settle();
    assert.equal(processes[0].killed, 0);
    pass(1_000); await settle();
    assert.equal(processes[0].killed, 1);
  });

  test('goes five minutes after a meeting that kept it', async () => {
    let meeting = true; LocalEmbeddingProvider.meetingRuns = () => meeting;
    await provider.embed('a');
    pass(7 * MIN); meeting = false; pass(3 * MIN); await settle();
    assert.equal(processes[0].killed, 1, 'looked at again every five minutes');
  });

  test('comes back when a meeting starts, but is not loaded for it when it never was', async () => {
    provider.wake(); await settle();
    assert.equal(processes.length, 0, 'not needed in this run so far');
    await provider.embed('a');
    provider.wake(); await settle(); assert.equal(processes.length, 1, 'it is there');
    pass(5 * MIN); await settle();
    provider.wake(); await settle();
    assert.deepEqual(processes[1].asked, ['init']);
    pass(5 * MIN); await settle();
    assert.equal(processes[1].killed, 1, 'and goes again when nobody asks');
  });

  test('says so when it does not come back, and the search goes on by words', async () => {
    await provider.embed('a');
    pass(5 * MIN); await settle();
    const start = Child.prototype.postMessage;
    Child.prototype.postMessage = function (msg) { setImmediate(() => this.emit('message', { type: 'error', requestId: msg.requestId, error: 'no such file' })); };
    try { await assert.rejects(provider.embedQuery('b'), /no such file/); } finally { Child.prototype.postMessage = start; }
    assert.equal(provider.isLoaded(), false);
    assert.equal((await provider.embedQuery('c')).length, 384, 'the next one tries again');
  });

  test('a question while it rests does not wait for a place among the models', async () => {
    await provider.embed('a');
    pass(5 * MIN); await settle();
    const { acquireOnnxSlot } = require(path.join(ROOT, 'dist-electron/electron/utils/onnxThreadConfig.js'));
    const other = await acquireOnnxSlot('normal'); let second = null; void acquireOnnxSlot('normal').then((r) => { second = r; });
    await settle(); assert.equal(second, null, 'its place is kept, as it always was');
    assert.equal((await provider.embedQuery('b')).length, 384);
    other(); await settle(); second?.();
  });

  test('a replaced provider that rests gives its place back and starts nothing', async () => {
    await provider.embed('a');
    pass(5 * MIN); await settle();
    const { describeOnnxGate } = require(path.join(ROOT, 'dist-electron/electron/utils/onnxThreadConfig.js'));
    const held = describeOnnxGate(); await provider.dispose();
    assert.notEqual(describeOnnxGate(), held);
    assert.equal(provider.isLoaded(), false);
    assert.equal(processes.length, 1);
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
    const { spawnModelWorker, SEARCH_WORKER, __resetModelWorkerHostForTests } = require(path.join(ROOT, 'dist-electron/electron/utils/modelWorkerHost.js'));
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

  test('the worker listens in either place and says hello last', () => {
    const src = fs.readFileSync(path.join(ROOT, 'electron/rag/providers/localEmbeddingWorker.ts'), 'utf8');
    assert.match(src, /hostPortFor\(threadPort, process as \{ parentPort\?: any \}\);\s*(?:\/\/[^\n]*\n)*endOnUncaughtError\(parentPort\);/);
    assert.match(src.trimEnd(), /announceToHost\(parentPort\);$/);
  });
});
