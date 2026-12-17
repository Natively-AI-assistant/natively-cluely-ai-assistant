// electron/audio/__tests__/SharedCohereReleasedAfterMeeting2026_12_17.test.mjs
//
// The shared Cohere Transcribe copy is given back a minute after a meeting.
//
// With "One copy for both channels" on, the copy warmed at launch stayed
// loaded for the rest of the app session: about 0.8 GB with Nano and 1.3 GB
// with the 2B model (macOS, 2026-12-16), where one copy per channel falls
// back to about 0.3 GB when its meeting ends. ModelPreloader.meetingEnded()
// now keeps it for SHARED_COHERE_IDLE_RELEASE_MS and then gives it back;
// meetingStarted() inside that time keeps it.
//
// EXECUTED: the real model preloader and the real shared-worker registry,
// against a stand-in Worker, with a short wait in place of the minute. No
// model is loaded, so the memory itself is not measured here. The two calls
// from main.ts cannot be run here and are pinned in source at the end.
//
// Nothing here depends on the operating system: a timer and worker_threads
// messaging. Not executed on Windows.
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
  get model() { return this.of('init')[0]?.modelId; }
  get askedToStop() { return this.of('shutdown').length > 0; }
  /** Channels opened on this worker, in order. */
  get channels() { return this.of('init').map((m) => m.channelId); }
}
FakeWorker.instances = [];

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-cohere-release-'));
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
const { modelPreloader, SHARED_COHERE_IDLE_RELEASE_MS } = await load('audio/whisper/modelPreloader.js');
const shared = await load('audio/whisper/cohere/sharedWorker.js');
const registry = await load('audio/whisper/nemotron/sharedWorkerRegistry.js');
const gate = await load('utils/onnxThreadConfig.js');

const TINY = 'Xenova/whisper-tiny.en';
const NANO = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';
const BIG = 'onnx-community/cohere-transcribe-2.0-ONNX';
const NEMOTRON = 'onnx-community/nemotron-3.5-asr-streaming-0.6b-onnx-int4';
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
/** The wait used in place of the minute, and a pause comfortably past it. */
const WAIT = 60;
const pastWait = () => tick(WAIT + 60);

beforeEach(async () => {
  modelPreloader.meetingStarted();
  modelPreloader.retarget(null, { warm: false });
  modelPreloader.terminate();
  modelPreloader['meetingActive'] = false;
  shared.__resetSharedCohereWorkerForTests(NANO);
  shared.__resetSharedCohereWorkerForTests(BIG);
  registry.__resetSharedNemotronWorkerForTests();
  gate.__resetOnnxGateForTests();
  await tick();
  modelPreloader['nemotronWarmLoading'] = false;
  modelPreloader['recentFailures'] = new Map();
  FakeWorker.instances = [];
  process.env[SWITCH] = '1';
  process.env[MEM] = '64';
});
after(() => { delete process.env[SWITCH]; });

/** Warms a shared Cohere model as at launch and answers its load. */
async function warmShared(modelId) {
  modelPreloader.preload(modelId);
  await tick();
  const w = FakeWorker.instances.at(-1);
  assert.deepEqual(w.channels, ['preload-warm']);
  w.emit('message', { type: 'ready', channelId: 'preload-warm' });
  await tick();
  assert.equal(shared.isSharedCohereWorkerRunning(modelId), true);
  return w;
}

/** One meeting channel joins (or starts) the shared worker of `modelId`, as LocalWhisperSTT does. */
async function openChannel(modelId, channelId) {
  const pending = shared.acquireSharedCohereWorker(modelId, channelId, ['cpu'], userData, 'worker.js');
  await tick();
  const w = FakeWorker.instances.at(-1);
  w.emit('message', { type: 'ready', channelId });
  return pending;
}

/** A meeting with both channels on the shared worker; returns the function that ends their part of it. */
async function meeting(modelId) {
  modelPreloader.meetingStarted();
  const mic = await openChannel(modelId, 'user');
  const system = await openChannel(modelId, 'interviewer');
  return () => { mic.release(); system.release(); };
}

test('the wait is one minute', () => {
  assert.equal(SHARED_COHERE_IDLE_RELEASE_MS, 60_000);
});

test('before any meeting the copy warmed at launch stays, as a warm worker of one copy per channel does', async () => {
  const w = await warmShared(NANO);
  await pastWait();
  assert.equal(w.askedToStop, false);
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), true);
});

test('after a meeting the copy stays for the wait, then the worker is asked to stop', async () => {
  const w = await warmShared(NANO);
  const leave = await meeting(NANO);
  modelPreloader.meetingEnded(WAIT);
  leave();
  await tick();
  assert.equal(w.askedToStop, false, 'kept while the wait runs, with the channels gone');
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), true);
  await pastWait();
  assert.equal(w.askedToStop, true, 'given back: this is the memory that used to stay for the app session');
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false);
  assert.equal(FakeWorker.instances.length, 1, 'and nothing is loaded in its place');
});

test('the 2B model is given back the same way', async () => {
  const w = await warmShared(BIG);
  const leave = await meeting(BIG);
  modelPreloader.meetingEnded(WAIT);
  leave();
  await pastWait();
  assert.equal(w.askedToStop, true);
});

test('a meeting started inside the wait keeps the copy, and its channels join it', async () => {
  const w = await warmShared(NANO);
  const leave = await meeting(NANO);
  modelPreloader.meetingEnded(WAIT);
  leave();
  await tick();
  const leaveSecond = await meeting(NANO);
  await pastWait();
  assert.equal(w.askedToStop, false, 'the wait ended with the new meeting');
  assert.equal(FakeWorker.instances.length, 1, 'no second load: the quick restart joined the loaded copy');
  assert.deepEqual(w.channels, ['preload-warm', 'user', 'interviewer', 'user', 'interviewer']);
  leaveSecond();
});

test('the wait running out while channels are still finishing does not stop their worker', async () => {
  const w = await warmShared(NANO);
  const leave = await meeting(NANO);
  modelPreloader.meetingEnded(WAIT);
  await pastWait();
  assert.equal(w.askedToStop, false, 'the last sentence is still being transcribed');
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), true);
  leave();
  await tick();
  assert.equal(w.askedToStop, true, 'it goes when the channels have left');
});

test('a later meeting, after the copy was given back, gets the same wait', async () => {
  const first = await warmShared(NANO);
  const leaveFirst = await meeting(NANO);
  modelPreloader.meetingEnded(WAIT);
  leaveFirst();
  await pastWait();
  assert.equal(first.askedToStop, true);

  // The preloader holds nothing now: this meeting's channels load the model.
  const leaveSecond = await meeting(NANO);
  assert.equal(FakeWorker.instances.length, 2);
  const second = FakeWorker.instances[1];
  assert.deepEqual(second.channels, ['user', 'interviewer']);

  // Stop: the hold is taken in the same turn, so channels that leave at once
  // (as here) still find the worker held.
  modelPreloader.meetingEnded(WAIT);
  leaveSecond();
  await tick();
  assert.deepEqual(second.channels, ['user', 'interviewer'], 'the hold opens no channel on the worker');
  assert.equal(second.askedToStop, false, 'kept for a quick restart, not dropped with the channels');
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), true);

  // A third meeting inside the wait joins it; after that one, the wait again.
  const leaveThird = await meeting(NANO);
  assert.equal(FakeWorker.instances.length, 2, 'no third load');
  modelPreloader.meetingEnded(WAIT);
  leaveThird();
  await pastWait();
  assert.equal(second.askedToStop, true);
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false);
  assert.equal(FakeWorker.instances.length, 2);
});

test('the hold at the end of a meeting loads nothing and asks for no free memory', async () => {
  const leave = await meeting(NANO);
  const w = FakeWorker.instances[0];
  modelPreloader.retarget(NANO, { warm: false });
  process.env[MEM] = '0.1';
  modelPreloader.meetingEnded(WAIT);
  leave();
  await tick();
  assert.equal(w.askedToStop, false, 'held although there is no room to load the model again');
  assert.equal(FakeWorker.instances.length, 1);
  await pastWait();
  assert.equal(w.askedToStop, true);
  assert.equal(FakeWorker.instances.length, 1);
});

test('the launch warm-up still loading when the meeting ends: it is given back when it arrives', async () => {
  modelPreloader.preload(NANO);
  await tick();
  const w = FakeWorker.instances[0];
  assert.deepEqual(w.channels, ['preload-warm']);
  modelPreloader.meetingStarted();
  modelPreloader.meetingEnded(WAIT);
  await pastWait();
  assert.equal(w.askedToStop, false, 'a load in flight is never cut');
  w.emit('message', { type: 'ready', channelId: 'preload-warm' });
  await tick();
  assert.equal(w.askedToStop, true);
});

test('a hold with no channel: null when there is no worker, and given back once', async () => {
  assert.equal(shared.retainSharedCohereWorker(NANO), null);
  assert.equal(FakeWorker.instances.length, 0, 'asking starts nothing');
  const mic = await openChannel(NANO, 'user');
  const w = FakeWorker.instances[0];
  assert.equal(shared.retainSharedCohereWorker(BIG), null, 'another model is not this worker');
  const release = shared.retainSharedCohereWorker(NANO);
  mic.release();
  assert.equal(w.askedToStop, false);
  assert.deepEqual(w.of('closeChannel').map((m) => m.channelId), ['user']);
  release();
  release();
  assert.equal(w.askedToStop, true);
  assert.deepEqual(w.of('closeChannel').map((m) => m.channelId), ['user'], 'a hold has no channel to close');
});

test('a hold on a worker that has since crashed and been replaced does nothing to the new one', async () => {
  const mic = await openChannel(NANO, 'user');
  const old = FakeWorker.instances[0];
  const release = shared.retainSharedCohereWorker(NANO);
  old.emit('error', new Error('worker crashed'));
  await tick();
  mic.release();
  const next = await openChannel(NANO, 'user');
  const fresh = FakeWorker.instances.at(-1);
  assert.notEqual(fresh, old);
  release();
  assert.equal(fresh.askedToStop, false);
  next.release();
});

test('a meeting whose worker is already gone: nothing is loaded just to be dropped', async () => {
  modelPreloader.retarget(NANO, { warm: false });
  modelPreloader.meetingStarted();
  modelPreloader.meetingEnded(WAIT);
  await pastWait();
  assert.equal(FakeWorker.instances.length, 0);
});

test('another model picked during the wait: the wait is over and the pick is warmed and kept', async () => {
  const nano = await warmShared(NANO);
  const leave = await meeting(NANO);
  modelPreloader.meetingEnded(WAIT);
  leave();
  modelPreloader.retarget(BIG, { warm: true });
  await tick();
  assert.equal(nano.askedToStop, true);
  const big = FakeWorker.instances.at(-1);
  assert.equal(big.model, BIG);
  big.emit('message', { type: 'ready', channelId: 'preload-warm' });
  await pastWait();
  assert.equal(big.askedToStop, false, 'warmed as at launch, and no meeting has ended on it');
});

test('sharing switched off during the wait: the shared copy goes at once', async () => {
  const w = await warmShared(NANO);
  const leave = await meeting(NANO);
  modelPreloader.meetingEnded(WAIT);
  leave();
  process.env[SWITCH] = '0';
  modelPreloader.retarget(NANO, { warm: false });
  await tick();
  assert.equal(w.askedToStop, true);
});

test('Nemotron is held between meetings as before', async () => {
  modelPreloader.preload(NEMOTRON);
  await tick();
  const w = FakeWorker.instances.at(-1);
  assert.equal(w.model, NEMOTRON);
  w.emit('message', { type: 'ready', channelId: 'preload-warm' });
  await tick();
  modelPreloader.meetingStarted();
  modelPreloader.meetingEnded(WAIT);
  await pastWait();
  assert.equal(w.askedToStop, false, 'its copy between meetings is by design and was not part of this change');
});

test('Cohere with one copy per channel: nothing is taken or given back', async () => {
  process.env[SWITCH] = '0';
  modelPreloader.preload(NANO);
  await tick();
  const w = FakeWorker.instances.at(-1);
  w.emit('message', { type: 'ready' });
  await tick();
  assert.equal(modelPreloader.isWarm(NANO), true);
  modelPreloader.meetingStarted();
  modelPreloader.meetingEnded(WAIT);
  await pastWait();
  assert.equal(w.askedToStop, false);
  assert.equal(modelPreloader.isWarm(NANO), true);
  assert.equal(FakeWorker.instances.length, 1);
});

test('a Whisper model: nothing changes', async () => {
  modelPreloader.preload(TINY);
  await tick();
  const w = FakeWorker.instances.at(-1);
  w.emit('message', { type: 'ready' });
  await tick();
  modelPreloader.meetingStarted();
  modelPreloader.meetingEnded(WAIT);
  await pastWait();
  assert.equal(w.askedToStop, false);
  assert.equal(modelPreloader.isWarm(TINY), true);
});

test('the wait does not keep the process open', () => {
  modelPreloader.retarget(NANO, { warm: false });
  modelPreloader['nemotronWarmModelId'] = NANO;
  modelPreloader['nemotronWarmRelease'] = () => {};
  modelPreloader.meetingEnded(3_600_000);
  const timer = modelPreloader['sharedCohereIdleTimer'];
  assert.ok(timer, 'a wait is running');
  assert.equal(timer.hasRef(), false);
  modelPreloader.meetingStarted();
  assert.equal(modelPreloader['sharedCohereIdleTimer'], null);
  modelPreloader['nemotronWarmModelId'] = null;
  modelPreloader['nemotronWarmRelease'] = null;
});

// ── Wiring that cannot be executed here ─────────────────────────────────────

test('wiring: main.ts tells the preloader at the two places the meeting flag changes', () => {
  const main = fs.readFileSync(path.join(repoRoot, 'electron/main.ts'), 'utf8');
  const started = main.indexOf('this.isMeetingActive = true;');
  const ended = main.indexOf('this.isMeetingActive = false;');
  assert.ok(started > 0 && ended > 0);
  assert.equal(main.indexOf('this.isMeetingActive = true;', started + 1), -1, 'one place a meeting starts');
  assert.equal(main.indexOf('this.isMeetingActive = false;', ended + 1), -1, 'one place a meeting ends');
  assert.match(main.slice(started, started + 400), /this\.tellSpeechPreloader\('meetingStarted'\)/);
  assert.match(main.slice(ended, ended + 400), /this\.tellSpeechPreloader\('meetingEnded'\)/);
  const helper = main.slice(main.indexOf('private tellSpeechPreloader('), main.indexOf('private async endMeetingTransition('));
  assert.match(helper, /try \{[\s\S]*modelPreloader\[event\]\(\)[\s\S]*\} catch/, 'a fault in the preloader never reaches the meeting');
});
