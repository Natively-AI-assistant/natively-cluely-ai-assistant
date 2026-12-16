// electron/audio/__tests__/WarmupFollowsSelection2026_12_16.test.mjs
//
// The local speech model kept warm between meetings follows the selection.
//
// Found live on macOS, 2026-12-16: the model warmed at launch stayed loaded
// after another was picked in Settings (785 MB of Cohere Nano beside the 2B
// that replaced it) until the app was restarted. Nothing re-aimed the
// warm-up; ModelPreloader.retarget() now does, called from the model-change
// handler in ipcHandlers.ts.
//
// EXECUTED: the real model preloader and the real shared-worker registry,
// against a stand-in Worker. No model is loaded. The handler itself lives in
// the IPC closure, so its call is pinned in source at the end.
//
// Nothing here depends on the operating system: worker_threads messaging.
// Not executed on Windows.
//
// Run: npm run build:electron && npm test

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';
import Module from 'module';
import { EventEmitter } from 'events';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SWITCH = 'NATIVELY_COHERE_SHARED_WORKER';
const MEM = 'NATIVELY_ONNX_AVAILABLE_MEM_GB';
process.env[MEM] = '64';

class FakeWorker extends EventEmitter {
  constructor(file) {
    super();
    this.file = file;
    this.posted = [];
    FakeWorker.instances.push(this);
  }
  postMessage(msg) { this.posted.push(msg); }
  terminate() { return Promise.resolve(1); }
  of(type) { return this.posted.filter((m) => m?.type === type); }
  /** The model this worker was told to load. */
  get model() { return this.of('init')[0]?.modelId; }
  get askedToStop() { return this.of('shutdown').length > 0; }
}
FakeWorker.instances = [];

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'warmup-follows-'));
const origLoad = Module._load;
Module._load = function patched(request) {
  if (request === 'electron') {
    return {
      app: { getPath: (k) => (k === 'userData' ? userData : os.tmpdir()), isReady: () => true },
      BrowserWindow: { getAllWindows: () => [] },
    };
  }
  if (request === 'worker_threads') return { ...origLoad.apply(this, arguments), Worker: FakeWorker };
  return origLoad.apply(this, arguments);
};

const repoRoot = path.resolve(__dirname, '../../..');
const dist = path.join(repoRoot, 'dist-electron/electron');
const load = (rel) => import(pathToFileURL(path.join(dist, rel)).href);
const { modelPreloader } = await load('audio/whisper/modelPreloader.js');
const { localSttWarmupModelId } = await load('audio/whisper/modelManager.js');
const shared = await load('audio/whisper/cohere/sharedWorker.js');
const registry = await load('audio/whisper/nemotron/sharedWorkerRegistry.js');
const gate = await load('utils/onnxThreadConfig.js');

const TINY = 'Xenova/whisper-tiny.en';
const BASE = 'Xenova/whisper-base.en';
const NANO = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';
const BIG = 'onnx-community/cohere-transcribe-2.0-ONNX';
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  modelPreloader.terminate();
  modelPreloader['releaseNemotronWarmHold']();
  shared.__resetSharedCohereWorkerForTests(NANO);
  shared.__resetSharedCohereWorkerForTests(BIG);
  registry.__resetSharedNemotronWorkerForTests();
  gate.__resetOnnxGateForTests();
  // A warm-up the test before left loading is refused by the reset above, and
  // its refusal is recorded as a failed load a moment later: let that land
  // before the record is cleared, or the next warm-up of that model is skipped.
  await tick();
  modelPreloader['nemotronWarmLoading'] = false;
  modelPreloader['recentFailures'] = new Map();
  FakeWorker.instances = [];
  process.env[SWITCH] = '0';
  process.env[MEM] = '64';
});
after(() => { delete process.env[SWITCH]; });

/** Warms `modelId` through a worker of the preloader's own and answers its load. */
async function warmOwn(modelId) {
  modelPreloader.preload(modelId);
  await tick();
  const w = FakeWorker.instances.at(-1);
  assert.equal(w.model, modelId);
  w.emit('message', { type: 'ready' });
  await tick();
  assert.equal(modelPreloader.isWarm(modelId), true);
  return w;
}

/** Warms a shared Cohere model through the registry and answers its load. */
async function warmShared(modelId) {
  process.env[SWITCH] = '1';
  modelPreloader.preload(modelId);
  await tick();
  const w = FakeWorker.instances.at(-1);
  assert.deepEqual(w.of('init').map((m) => [m.modelId, m.channelId]), [[modelId, 'preload-warm']]);
  w.emit('message', { type: 'ready', channelId: 'preload-warm' });
  await tick();
  assert.equal(shared.isSharedCohereWorkerRunning(modelId), true);
  return w;
}

// ── A worker of the preloader's own ─────────────────────────────────────────

test('another model is picked: the warm one is asked to stop and the new one is warmed', async () => {
  const old = await warmOwn(TINY);
  modelPreloader.retarget(BASE, { warm: true });
  await tick();
  assert.equal(old.askedToStop, true, 'the model that was warm at launch is let go');
  assert.equal(modelPreloader.isWarm(TINY), false);
  assert.equal(FakeWorker.instances.length, 2);
  assert.equal(FakeWorker.instances[1].model, BASE, 'the one that was picked is warmed in its place');
});

test('the same model again: nothing is stopped and nothing is loaded twice', async () => {
  const w = await warmOwn(TINY);
  modelPreloader.retarget(TINY, { warm: true });
  await tick();
  assert.equal(w.askedToStop, false);
  assert.equal(FakeWorker.instances.length, 1);
  assert.equal(modelPreloader.isWarm(TINY), true);
});

test('the same model while it is still loading: the load is left alone', async () => {
  modelPreloader.preload(TINY);
  await tick();
  modelPreloader.retarget(TINY, { warm: true });
  await tick();
  assert.equal(FakeWorker.instances.length, 1);
  assert.equal(FakeWorker.instances[0].askedToStop, false);
});

test('during a meeting the old one is let go and nothing is warmed beside the channels', async () => {
  const old = await warmOwn(TINY);
  modelPreloader.retarget(BASE, { warm: false });
  await tick();
  assert.equal(old.askedToStop, true);
  assert.equal(FakeWorker.instances.length, 1, 'no third copy next to the two the meeting loads');
});

test('no installed model to warm: everything warm is let go', async () => {
  const old = await warmOwn(TINY);
  modelPreloader.retarget(null, { warm: true });
  await tick();
  assert.equal(old.askedToStop, true);
  assert.equal(FakeWorker.instances.length, 1);
});

// ── A model held through the registry ───────────────────────────────────────

test('shared Cohere Nano to shared 2B: the Nano worker is given back and 2B is warmed', async () => {
  await warmShared(NANO);
  modelPreloader.retarget(BIG, { warm: true });
  await tick();
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false, 'the case found live: Nano stayed loaded beside 2B');
  const w = FakeWorker.instances.at(-1);
  assert.deepEqual(w.of('init').map((m) => [m.modelId, m.channelId]), [[BIG, 'preload-warm']]);
});

test('shared Cohere to a model with a worker of its own: the shared hold is given back', async () => {
  await warmShared(NANO);
  modelPreloader.retarget(TINY, { warm: true });
  await tick();
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false);
  assert.equal(FakeWorker.instances.at(-1).model, TINY);
});

test('a model with a worker of its own to shared Cohere: that worker is asked to stop', async () => {
  const old = await warmOwn(TINY);
  process.env[SWITCH] = '1';
  modelPreloader.retarget(NANO, { warm: true });
  await tick();
  assert.equal(old.askedToStop, true, 'the registry branch used to return before anything was stopped');
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), true);
});

test('preload() by itself does the same when the new model is warmed through the registry', async () => {
  const old = await warmOwn(TINY);
  process.env[SWITCH] = '1';
  modelPreloader.preload(NANO);
  await tick();
  assert.equal(old.askedToStop, true);
});

test('a second pick while the first shared model is still loading: the first is given back when it arrives', async () => {
  process.env[SWITCH] = '1';
  modelPreloader.preload(NANO);
  await tick();
  const first = FakeWorker.instances[0];
  modelPreloader.retarget(BIG, { warm: true });
  await tick();
  assert.equal(FakeWorker.instances.length, 1, 'a load in flight is not cancelled');
  first.emit('message', { type: 'ready', channelId: 'preload-warm' });
  await tick();
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false, 'it used to stay held for the rest of the session');
  const second = FakeWorker.instances.at(-1);
  assert.deepEqual(second.of('init').map((m) => [m.modelId, m.channelId]), [[BIG, 'preload-warm']], 'and the model that was chosen was never warmed');
});

test('a pick of a model with its own worker while a shared one is loading: the shared one is given back', async () => {
  process.env[SWITCH] = '1';
  modelPreloader.preload(NANO);
  await tick();
  const first = FakeWorker.instances[0];
  modelPreloader.retarget(TINY, { warm: true });
  await tick();
  first.emit('message', { type: 'ready', channelId: 'preload-warm' });
  await tick();
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false);
  assert.deepEqual(FakeWorker.instances.map((w) => w.model), [NANO, TINY]);
});

// ── The same model, the other arrangement (the Settings switch) ─────────────

test('sharing turned on for the warm Cohere model: its own worker is replaced by the shared one', async () => {
  const own = await warmOwn(NANO);
  process.env[SWITCH] = '1';
  modelPreloader.retarget(NANO, { warm: true });
  await tick();
  assert.equal(own.askedToStop, true);
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), true);
});

test('sharing turned off for the warm Cohere model: the shared hold is replaced by a worker of its own', async () => {
  await warmShared(NANO);
  process.env[SWITCH] = '0';
  modelPreloader.retarget(NANO, { warm: true });
  await tick();
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false);
  const w = FakeWorker.instances.at(-1);
  assert.equal(w.model, NANO);
  assert.equal(w.of('init')[0].channelId, undefined, 'a worker of the preloader\'s own, not a registry channel');
});

// ── Which model is the one to warm ──────────────────────────────────────────

test('the model to warm: the microphone\'s when the channels are split, else the one both use', () => {
  const settings = (o) => (key) => o[key];
  const all = () => true;
  assert.equal(localSttWarmupModelId(settings({ localWhisperModel: NANO }), all), NANO);
  assert.equal(localSttWarmupModelId(settings({}), all), TINY, 'nothing saved: the default model');
  assert.equal(
    localSttWarmupModelId(settings({ localWhisperModel: NANO, localWhisperPerChannelEnabled: true, localWhisperModelMic: TINY, localWhisperModelSystem: BIG }), all),
    TINY,
  );
  assert.equal(
    localSttWarmupModelId(settings({ localWhisperModel: NANO, localWhisperPerChannelEnabled: false, localWhisperModelMic: TINY }), all),
    NANO,
    'a microphone model saved from an earlier split is ignored while the split is off',
  );
});

test('the model to warm: only an installed one, and never an id outside the catalog', () => {
  const settings = (o) => (key) => o[key];
  const split = { localWhisperModel: NANO, localWhisperPerChannelEnabled: true, localWhisperModelMic: TINY };
  assert.equal(localSttWarmupModelId(settings(split), (id) => id === NANO), NANO, 'the microphone model is not installed: the next candidate');
  assert.equal(localSttWarmupModelId(settings(split), () => false), null);
  assert.equal(localSttWarmupModelId(settings({ localWhisperModel: 'not/a-model' }), () => true), null);
  assert.equal(
    localSttWarmupModelId(settings({ localWhisperModel: NANO, localWhisperPerChannelEnabled: true, localWhisperModelMic: 'not/a-model' }), () => true),
    NANO,
  );
});

// ── Wiring that cannot be executed here ─────────────────────────────────────

test('wiring: a model change in Settings re-aims the warm-up before the channels are rebuilt, and launch uses the same rule', () => {
  const ipc = fs.readFileSync(path.join(repoRoot, 'electron/ipcHandlers.ts'), 'utf8');
  const apply = ipc.slice(ipc.indexOf('const applyLocalSttModelChange'), ipc.indexOf('const retargetLocalSttWarmup'));
  assert.ok(apply.indexOf('retargetLocalSttWarmup()') > 0, 'the model-change handler re-aims the warm-up');
  assert.ok(apply.indexOf('retargetLocalSttWarmup()') < apply.indexOf('reconfigureSttProvider()'), 'before the rebuild, so the old copy goes first');
  const retarget = ipc.slice(ipc.indexOf('const retargetLocalSttWarmup'), ipc.indexOf("safeHandle('local-whisper-set-model'"));
  assert.match(retarget, /localSttWarmupModelId\(/);
  assert.match(retarget, /modelPreloader\.retarget\(target, \{ warm: appState\.getIsMeetingActive\?\.\(\) !== true \}\)/);
  const main = fs.readFileSync(path.join(repoRoot, 'electron/main.ts'), 'utf8');
  assert.match(main, /const primaryPreloadId: string = localSttWarmupModelId\(/);
});
