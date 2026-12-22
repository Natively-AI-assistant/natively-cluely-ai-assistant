// 2026-12-22: quitting after a meeting took 15 seconds when the meeting had
// started on the preloaded local model (reproduced on Windows, Cohere Nano:
// "stopped for quit in 15019ms: 0/1 exited"). The preloader hands its warm
// worker over with removeAllListeners('exit'), which also removed the live-worker
// registry's own exit listener. The worker exited at the end of the meeting, the
// registry never heard, and the quit waited its whole bound for it.
//
// Real worker threads and the real registry, preloader and router host; the
// worker script is a stand-in that answers `shutdown` as the real ones do. Speech
// models now run in their own process, so the hand-off is also run on the real
// ProcessWorker over a stand-in process, for macOS and for Windows.
//
// Runs against dist-electron/. Run via: npm run build:electron && npm test

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'quit-after-handoff-'));
after(() => { try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* temp folder */ } });
const origLoad = Module._load;
Module._load = function patched(request) {
  if (request === 'electron') return { app: { getPath: () => userData, isReady: () => true, isPackaged: false, getAppPath: () => userData }, BrowserWindow: { getAllWindows: () => [] } };
  return origLoad.apply(this, arguments);
};

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const load = (rel) => import(pathToFileURL(path.join(dist, rel)).href);
const reg = await load('utils/onnxWorkerShutdown.js');
const { ProcessWorker } = await load('utils/modelWorkerHost.js');
const { modelPreloader } = await load('audio/whisper/modelPreloader.js');
const { RouterModel } = await load('llm/routing/RouterModel.js');

const MODEL = 'Xenova/whisper-tiny.en';
const WAIT_MS = 2_000;

/** A tracked, running worker, and a promise for its real exit. */
async function trackedWorker() {
  const w = reg.trackOnnxWorker(new Worker(
    "require('worker_threads').parentPort.on('message', (m) => { if (m.type === 'shutdown') process.exit(0); })", { eval: true }));
  await new Promise((r) => w.once('online', r));
  return w;
}
const exitOf = (w) => new Promise((r) => w.once('exit', r));

/** What the quit does. The timer keeps the loop alive: the registry's own is unref'd. */
async function quit() {
  const hold = setTimeout(() => {}, WAIT_MS + 1_000);
  const startedAt = Date.now();
  const result = await reg.retireAllOnnxWorkers(WAIT_MS);
  clearTimeout(hold);
  return { ...result, ms: Date.now() - startedAt };
}

async function assertNothingLeftToWaitFor() {
  assert.equal(reg.liveOnnxWorkerCount(), 0, 'a worker that has exited is not counted as alive');
  const { asked, stillAlive, ms } = await quit();
  assert.deepEqual({ asked, stillAlive }, { asked: 0, stillAlive: 0 });
  assert.ok(ms < WAIT_MS / 2, `the quit waited ${ms}ms for a worker that was gone`);
}

test('a warm worker handed to a meeting, then stopped, does not hold up the quit', async () => {
  reg.__resetOnnxWorkerRegistryForTests();
  modelPreloader.warmWorker = await trackedWorker();
  modelPreloader.warmModelId = MODEL;
  const w = modelPreloader.takeWarmWorker(MODEL);
  assert.equal(reg.liveOnnxWorkerCount(), 1, 'still tracked while the meeting uses it');
  const gone = exitOf(w);
  reg.retireOnnxWorker(w); // the meeting ends
  assert.equal(await gone, 0);
  await assertNothingLeftToWaitFor();
});

for (const platform of ['darwin', 'win32']) {
  test(`a speech process handed to a meeting, then stopped, is forgotten: quit and model reports (${platform})`, async () => {
    reg.__resetOnnxWorkerRegistryForTests();
    const child = Object.assign(new EventEmitter(), {
      stdout: null, stderr: null, pid: 1, postMessage() {},
      kill() { setImmediate(() => child.emit('exit', 0)); return true; },
    });
    const w = reg.trackOnnxWorker(new ProcessWorker('whisperWorker.js', {
      serviceName: 'Natively Speech', logTag: 'test', platform, log() {},
      fork: () => child, thread: () => assert.fail('no thread is needed'),
    }), 'stt_preload');
    child.emit('message', { type: 'hello' });
    const reports = [];
    const unsubscribe = reg.onLocalModelsChanged((kinds) => reports.push(kinds));
    modelPreloader.warmWorker = w;
    modelPreloader.warmModelId = MODEL;
    modelPreloader.takeWarmWorker(MODEL);
    assert.deepEqual(reg.liveLocalModelKinds(), ['stt_preload'], 'still loaded while the meeting uses it');
    const gone = exitOf(w);
    reg.retireOnnxWorker(w); // the meeting ends
    await gone;
    assert.deepEqual(reg.liveLocalModelKinds(), [], 'crash and freeze reports stop naming the model');
    assert.deepEqual(reports, [[]]);
    unsubscribe();
    await assertNothingLeftToWaitFor();
  });
}

test('a handed-over worker that is still running is asked to exit by the quit', async () => {
  reg.__resetOnnxWorkerRegistryForTests();
  modelPreloader.warmWorker = await trackedWorker();
  modelPreloader.warmModelId = MODEL;
  modelPreloader.takeWarmWorker(MODEL);
  const { asked, stillAlive } = await quit();
  assert.deepEqual({ asked, stillAlive }, { asked: 1, stillAlive: 0 });
});

test('a warm worker given up for a waiting channel does not hold up the quit', async () => {
  reg.__resetOnnxWorkerRegistryForTests();
  const w = await trackedWorker();
  const gone = exitOf(w);
  modelPreloader.disposeIdleWorker(w); // strips 'exit', the test's listener included
  await Promise.race([gone, new Promise((r) => setTimeout(r, 1_000))]);
  await assertNothingLeftToWaitFor();
});

test('a disposed router model does not hold up the quit', async () => {
  reg.__resetOnnxWorkerRegistryForTests();
  const w = await trackedWorker();
  const router = Object.create(RouterModel.prototype);
  Object.assign(router, { worker: w, pending: new Map(), loaded: true });
  router.dispose();
  await new Promise((r) => setTimeout(r, 1_000));
  await assertNothingLeftToWaitFor();
});

test('a worker that has already exited is not brought back to life', () => {
  reg.__resetOnnxWorkerRegistryForTests();
  reg.keepExitTracked({ once() { assert.fail('not a tracked worker'); }, postMessage() {} });
  assert.equal(reg.liveOnnxWorkerCount(), 0);
});
