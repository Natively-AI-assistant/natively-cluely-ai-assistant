// The worker of an on-device search model dies after its model was ready (2026-12-25).
//
// "Did the model ever get ready?" was asked after that mark had been cleared, so every death counted as a file
// that cannot be loaded. One uncaught error in the worker, such as a full JavaScript heap, ended on-device search
// (and the built-in reranker) until a restart, and the app said "Natively local embedding fallback assets are
// missing or corrupted. Please reinstall Natively." Reproduced with the real workers and the bundled models.
//
// The classes are the compiled ones, the worker is a stand-in. No platform branch: worker_threads are the same on
// macOS and Windows.
//
// Run: npm run build:electron && node --test electron/rag/__tests__/WorkerDiesAfterItsModelWasReady2026_12_25.test.mjs

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-dies-'));
process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB = '64';

/** Every worker that was started, newest last. `behaviour(message, worker)` answers for it. */
const started = [];
let behaviour;
const good = (msg, worker) => {
  if (msg.type === 'init' || msg.type === 'dispose') worker.emit('message', { type: 'ready', requestId: msg.requestId });
  else if (msg.type === 'rerank') worker.emit('message', { type: 'result', requestId: msg.requestId, scores: msg.passages.map((_, i) => -i) });
  else worker.emit('message', { type: 'result', requestId: msg.requestId, vectors: msg.texts.map(() => new Array(msg.dimensions).fill(0.1)) });
};
const fails = (worker) => { worker.emit('error', new Error('Worker terminated due to reaching memory limit: JS heap out of memory')); worker.emit('exit', 1); };
const exits = (worker) => worker.emit('exit', 1);
class StandInWorker extends EventEmitter {
  constructor() { super(); started.push(this); }
  postMessage(msg) { setImmediate(() => (msg.type === 'shutdown' ? this.emit('exit', 0) : behaviour(msg, this))); }
  unref() {}
  terminate() { this.emit('exit', 1); return Promise.resolve(1); }
}

const original = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { app: { getPath: () => userData, isReady: () => true, isPackaged: false, getAppPath: () => userData, on() {}, once() {} } };
  const real = original.call(this, request, ...rest);
  return request === 'worker_threads' || request === 'node:worker_threads' ? { ...real, Worker: StandInWorker } : real;
};
const require = createRequire(import.meta.url);
const dist = (p) => require(path.resolve(__dirname, '../../../dist-electron/electron', p));
const { LocalEmbeddingProvider } = dist('rag/providers/LocalEmbeddingProvider.js');
const { getLocalReranker } = dist('rag/LocalReranker.js');
const quiet = () => { for (const k of ['log', 'warn', 'error']) console[k] = () => {}; };

let end = () => {};
const KINDS = [
  {
    name: 'on-device search',
    make: () => {
      const p = new LocalEmbeddingProvider({ modelPath: userData });
      end = () => p.dispose();
      return () => p.embed('hello').then((v) => v.length === p.dimensions, () => false);
    },
  },
  {
    name: 'the built-in reranker',
    make: () => {
      end = () => getLocalReranker().__resetForTests();
      return () => getLocalReranker().rerank('which gate', ['gate 5', 'the weather']).then((r) => r !== null);
    },
  },
];

beforeEach(() => { quiet(); behaviour = good; started.length = 0; });
// A model that is loaded holds one of the few places for models: give it back, and wait until its worker is gone.
afterEach(async () => { behaviour = good; await end(); await new Promise((resolve) => setTimeout(resolve, 60)); });

for (const { name, make } of KINDS) describe(`a worker of ${name}`, { timeout: 20_000 }, () => {
  for (const [how, die] of [['with an error', fails], ['without one', exits]]) {
    test(`that dies ${how} when its model was ready is started again`, async () => {
      const ask = make();
      assert.equal(await ask(), true);
      for (let round = 0; round < 5; round++) {
        die(started.at(-1));
        assert.equal(await ask(), true, `after death ${round + 1}`);
      }
      assert.equal(started.length, 6, 'one worker for each death, no more');
    });

    test(`that dies ${how} in the middle of a request fails that request only`, async () => {
      const ask = make();
      assert.equal(await ask(), true);
      behaviour = (msg, worker) => (msg.type === 'init' ? good(msg, worker) : die(worker));
      assert.equal(await ask(), false);
      behaviour = good;
      assert.equal(await ask(), true);
    });

    test(`that dies ${how} at every request is not started for ever`, async () => {
      const ask = make();
      behaviour = (msg, worker) => (msg.type === 'init' ? good(msg, worker) : die(worker));
      for (let i = 0; i < 10; i++) assert.equal(await ask(), false);
      assert.equal(started.length, 3);
    });

    test(`that dies ${how} while it loads the model is not started again`, async () => {
      const ask = make();
      behaviour = (msg, worker) => die(worker);
      for (let i = 0; i < 4; i++) assert.equal(await ask(), false);
      assert.equal(started.length, 1);
    });
  }
});
