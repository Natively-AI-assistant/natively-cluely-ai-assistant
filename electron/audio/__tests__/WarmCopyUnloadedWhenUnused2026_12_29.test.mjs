// The speech model warmed at launch is unloaded when nobody uses it.
//
// It stayed loaded until the first meeting, for days with "Open Natively when
// you log in": 262 MB with Moonshine Base, 539 MB with Cohere Nano (macOS,
// 2026-12-29; the model has a process of its own, so all of it comes back).
// Every later meeting loaded its model at the start anyway. Now it goes after
// WARM_IDLE_RELEASE_MS and is loaded again when a meeting looks near: a call is
// detected, or the user comes back to the app.
//
// EXECUTED: the real preloader and the real shared-worker registry against a
// stand-in Worker, on a simulated clock. The calls from main.ts are pinned in
// source. Nothing here depends on the operating system. Not executed on Windows.

import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';
import Module from 'module';
import { EventEmitter } from 'events';
import { pathToFileURL } from 'url';

process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB = '64';
class FakeWorker extends EventEmitter {
  constructor() { super(); this.posted = []; FakeWorker.all.push(this); }
  postMessage(m) { this.posted.push(m); }
  terminate() { return Promise.resolve(1); }
  get model() { return this.posted.find((m) => m?.type === 'init')?.modelId; }
  get stopped() { return this.posted.some((m) => m?.type === 'shutdown'); }
}
FakeWorker.all = [];
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-copy-'));
const origLoad = Module._load;
Module._load = function patched(request) {
  if (request === 'electron') return { app: { getPath: () => userData, isReady: () => true }, BrowserWindow: { getAllWindows: () => [] } };
  if (request === 'worker_threads') return { ...origLoad.apply(this, arguments), Worker: FakeWorker };
  return origLoad.apply(this, arguments);
};
const root = path.resolve(import.meta.dirname, '../../..');
const load = (rel) => import(pathToFileURL(path.join(root, 'dist-electron/electron', rel)).href);
const { modelPreloader, WARM_IDLE_RELEASE_MS } = await load('audio/whisper/modelPreloader.js');
const shared = await load('audio/whisper/cohere/sharedWorker.js');
const registry = await load('audio/whisper/nemotron/sharedWorkerRegistry.js');
const gate = await load('utils/onnxThreadConfig.js');

const TINY = 'Xenova/whisper-tiny.en';
const NANO = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';
const NEMOTRON = 'onnx-community/nemotron-3.5-asr-streaming-0.6b-onnx-int4';
const realSetTimeout = setTimeout;
const settle = () => new Promise((r) => realSetTimeout(r, 20));
const wait = async (ms) => { mock.timers.tick(ms); await settle(); };
const last = () => FakeWorker.all.at(-1);

beforeEach(async () => {
  delete process.env.NATIVELY_COHERE_SHARED_WORKER;
  modelPreloader.meetingEnded(0);
  modelPreloader.retarget(null, { warm: false });
  modelPreloader.terminate();
  shared.__resetSharedCohereWorkerForTests(NANO);
  registry.__resetSharedNemotronWorkerForTests();
  gate.__resetOnnxGateForTests();
  await settle();
  modelPreloader['recentFailures'] = new Map();
  modelPreloader['nemotronWarmLoading'] = false;
  FakeWorker.all = [];
  mock.timers.enable({ apis: ['setTimeout'] });
});
afterEach(() => mock.timers.reset());

/** Loads `id` as at launch. */
async function warm(id, message = { type: 'ready' }) {
  modelPreloader.preload(id);
  await settle();
  const w = last();
  w.emit('message', message);
  await settle();
  return w;
}

test('a copy nobody used for a quarter of an hour is unloaded', async () => {
  assert.equal(WARM_IDLE_RELEASE_MS, 15 * 60_000);
  const w = await warm(TINY);
  await wait(WARM_IDLE_RELEASE_MS - 1000);
  assert.equal(w.stopped, false);
  assert.equal(modelPreloader.isWarm(TINY), true);
  await wait(1000);
  assert.equal(w.stopped, true);
  assert.equal(modelPreloader.isWarm(TINY), false);
});

test('the user comes back to the app: it is loaded again, once', async () => {
  await warm(TINY);
  await wait(WARM_IDLE_RELEASE_MS);
  modelPreloader.meetingLooksNear('focus', () => TINY);
  modelPreloader.meetingLooksNear('focus', () => TINY);
  await settle();
  assert.equal(FakeWorker.all.length, 2);
  assert.equal(last().model, TINY);
  last().emit('message', { type: 'ready' });
  assert.equal(modelPreloader.isWarm(TINY), true);
});

test('using the app keeps a loaded copy for another quarter of an hour', async () => {
  const w = await warm(TINY);
  await wait(WARM_IDLE_RELEASE_MS - 1000);
  modelPreloader.meetingLooksNear('focus', () => { throw new Error('nothing to look up while it is loaded'); });
  await wait(WARM_IDLE_RELEASE_MS - 1000);
  assert.equal(w.stopped, false);
  await wait(1000);
  assert.equal(w.stopped, true);
});

test('a call is detected: loaded, also for the second meeting of the day; coming back to the app alone is not enough then', async () => {
  await warm(TINY);
  const mine = modelPreloader.takeWarmWorker(TINY);
  modelPreloader.meetingStarted();
  modelPreloader.meetingEnded();
  modelPreloader.meetingLooksNear('focus', () => TINY);
  await settle();
  assert.equal(FakeWorker.all.length, 1, 'as before: nothing is loaded to read the notes of a meeting');
  modelPreloader.meetingLooksNear('call', () => TINY);
  await settle();
  assert.equal(FakeWorker.all.length, 2);
  assert.equal(mine.stopped, false, 'the meeting\'s own copy is not this timer\'s');
});

test('never in a meeting: neither unloaded nor loaded', async () => {
  const w = await warm(TINY);
  modelPreloader.meetingStarted();
  await wait(3 * WARM_IDLE_RELEASE_MS);
  assert.equal(w.stopped, false);
  modelPreloader.meetingLooksNear('call', () => 'Xenova/whisper-base.en');
  await settle();
  assert.equal(FakeWorker.all.length, 1);
});

test('no timer runs once the copy is gone, whichever way it went', async () => {
  const ways = { taken: () => modelPreloader.takeWarmWorker(TINY), 'another choice': () => modelPreloader.retarget(null, { warm: false }), stopped: () => modelPreloader.terminate() };
  for (const [name, go] of Object.entries(ways)) {
    await warm(TINY);
    assert.ok(modelPreloader['unusedTimer'], name);
    go();
    assert.equal(modelPreloader['unusedTimer'], null, name);
  }
});

test('a copy a meeting took is not stopped by the old timer', async () => {
  await warm(TINY);
  const w = modelPreloader.takeWarmWorker(TINY);
  await wait(2 * WARM_IDLE_RELEASE_MS);
  assert.equal(w.stopped, false);
});

test('speech no longer runs on this computer: nothing is loaded again', async () => {
  await warm(TINY);
  await wait(WARM_IDLE_RELEASE_MS);
  modelPreloader.retarget(null, { warm: false });
  modelPreloader.meetingLooksNear('focus', () => TINY);
  modelPreloader.meetingLooksNear('call', () => null);
  await settle();
  assert.equal(FakeWorker.all.length, 1);
});

test('one Cohere copy for both channels goes the same way; Nemotron stays, its load takes seconds', async () => {
  process.env.NATIVELY_COHERE_SHARED_WORKER = '1';
  await warm(NANO, { type: 'ready', channelId: 'preload-warm' });
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), true);
  await wait(WARM_IDLE_RELEASE_MS);
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false);
  const n = await warm(NEMOTRON, { type: 'ready', channelId: 'preload-warm' });
  await wait(3 * WARM_IDLE_RELEASE_MS);
  assert.equal(n.stopped, false);
});

test('the main process says when a meeting looks near', () => {
  const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
  assert.match(main, /onCallSeen: \(\) => appState\.speechModelMayBeNeeded\('call'\)/);
  assert.match(main, /app\.on\('browser-window-focus', \(\) => appState\.speechModelMayBeNeeded\('focus'\)\)/);
  const body = /speechModelMayBeNeeded\(why: 'call' \| 'focus'\): void \{([\s\S]*?)\n  \}/.exec(main)?.[1] ?? '';
  assert.match(body, /getSttProvider\(\) !== 'local-whisper'\) return;/, 'nothing is looked up for a user of an online service');
  assert.match(body, /localSttWarmupModelId/);
});
