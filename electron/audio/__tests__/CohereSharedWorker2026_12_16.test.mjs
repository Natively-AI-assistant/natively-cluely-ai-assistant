// electron/audio/__tests__/CohereSharedWorker2026_12_16.test.mjs
//
// Cohere Transcribe with one loaded model for both audio channels
// (whisper/cohere/sharedWorker.ts), against one worker each. Nano shares unless
// told otherwise (Evin, 2026-12-29); the 2B model has one copy per channel.
//
// EXECUTED, not grepped: two real LocalWhisperSTT instances (microphone and
// system audio) go through their real start(), the real shared-worker
// registry and the real model preloader, against a stand-in Worker. No model
// is loaded. What the worker itself does with two channels is covered with the
// real models in whisper/cohere/__tests__/sharedWorker.integration.test.mjs.
//
// Nothing here depends on the operating system: worker_threads messaging and
// timers. Not executed on Windows.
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
    this.terminated = 0;
    FakeWorker.instances.push(this);
  }
  postMessage(msg) { this.posted.push(msg); }
  terminate() { this.terminated++; return Promise.resolve(1); }
  of(type) { return this.posted.filter((m) => m?.type === type); }
}
FakeWorker.instances = [];

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cohere-shared-'));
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

const dist = path.resolve(__dirname, '../../../dist-electron/electron');
const load = (rel) => import(pathToFileURL(path.join(dist, rel)).href);
const { LocalWhisperSTT } = await load('audio/LocalWhisperSTT.js');
const { LocalModelDownloadService } = await load('services/LocalModelDownloadService.js');
const { modelPreloader } = await load('audio/whisper/modelPreloader.js');
const shared = await load('audio/whisper/cohere/sharedWorker.js');
const registry = await load('audio/whisper/nemotron/sharedWorkerRegistry.js');
const gate = await load('utils/onnxThreadConfig.js');
const { createWhisperTaskQueue } = await load('audio/whisper/whisperTaskQueue.js');

const NANO = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';
const BIG = 'onnx-community/cohere-transcribe-2.0-ONNX';
const NEMOTRON = 'onnx-community/nemotron-3.5-asr-streaming-0.6b-onnx-int4';
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const speech = () => new Float32Array(16000);

const live = [];
beforeEach(() => {
  for (const lws of live.splice(0)) { try { lws.stop(); } catch { /* already stopped */ } }
  modelPreloader.terminate();
  // terminate() leaves a warm hold taken through the registry; drop it so
  // every test starts with nothing warm.
  modelPreloader['releaseNemotronWarmHold']();
  modelPreloader['nemotronWarmLoading'] = false;
  FakeWorker.instances = [];
  shared.__resetSharedCohereWorkerForTests(NANO);
  shared.__resetSharedCohereWorkerForTests(BIG);
  registry.__resetSharedNemotronWorkerForTests();
  gate.__resetOnnxGateForTests();
  LocalModelDownloadService.__resetForTests();
  process.env[SWITCH] = '1';
  process.env[MEM] = '64';
  shared.setCohereSharedWorkerChoice(null);
});
after(() => { delete process.env[SWITCH]; shared.setCohereSharedWorkerChoice(null); });

function begin(modelId, channel) {
  const lws = new LocalWhisperSTT(modelId);
  lws.setChannel(channel);
  const errors = [];
  const transcripts = [];
  lws.on('error', (e) => errors.push(e));
  lws.on('transcript', (t) => transcripts.push(t));
  lws.start();
  live.push(lws);
  return { lws, errors, transcripts };
}

/** Starts both channels on `modelId` and answers each channel's init. */
async function bothReady(modelId = NANO, wait = tick) {
  const mic = begin(modelId, 'mic');
  const system = begin(modelId, 'system');
  await wait();
  const w = FakeWorker.instances.at(-1);
  w.emit('message', { type: 'ready', channelId: 'mic' });
  w.emit('message', { type: 'ready', channelId: 'system' });
  await wait();
  return { mic, system, w };
}

/**
 * Time that moves only when the test says so, for the tests of a time limit.
 * On the real clock "20 ms" is about 30 on Windows, whose timers step by some
 * 15.6 ms: seven of them took 178 to 225 ms (measured 2026-12-22), so a test
 * that must act before a 200 ms ceiling failed two runs in five. Stepped one
 * millisecond at a time, so a timer set by another timer runs when it is due.
 */
function controlledTime(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  return async (ms = 20) => {
    for (let i = 0; i < ms; i++) t.mock.timers.tick(1);
    await new Promise((r) => setImmediate(r)); // what the timers left for later
  };
}

// ── The switch ──────────────────────────────────────────────────────────────

test('the switch: Nano shares and the 2B model does not, unless the environment it is given says otherwise', () => {
  assert.equal(shared.cohereChannelsShareWorker(NANO, {}), true, 'Nano: one copy, 0.6 GB instead of 1.2 (2026-12-29)');
  assert.equal(shared.cohereChannelsShareWorker(BIG, {}), false, '2B: one worker per channel, not measured since the live passes got shorter');
  for (const id of [NANO, BIG]) {
    for (const on of ['1', 'true', 'TRUE', ' on ']) assert.equal(shared.cohereChannelsShareWorker(id, { [SWITCH]: on }), true, `${id} ${on}`);
    for (const off of ['0', 'false', 'off']) assert.equal(shared.cohereChannelsShareWorker(id, { [SWITCH]: off }), false, `${id} ${off}`);
  }
  for (const nothing of ['', 'maybe']) {
    assert.equal(shared.cohereChannelsShareWorker(NANO, { [SWITCH]: nothing }), true, `Nano, "${nothing}" says nothing`);
    assert.equal(shared.cohereChannelsShareWorker(BIG, { [SWITCH]: nothing }), false, `2B, "${nothing}" says nothing`);
  }
});

test('each model id is its own family: the two Cohere models never share a worker with each other or with Nemotron', () => {
  const nano = shared.cohereSharedWorkerFamily(NANO);
  const big = shared.cohereSharedWorkerFamily(BIG);
  assert.notEqual(nano.stateKey, big.stateKey);
  assert.equal(nano.sessionLayout, 'cohere-transcribe');
  assert.ok(!nano.stateKey.includes('Nemotron') && !big.stateKey.includes('Nemotron'));
});

// ── Sharing on ──────────────────────────────────────────────────────────────

test('sharing on: the second channel joins the first one\'s worker; one model is loaded', async () => {
  const mic = begin(NANO, 'mic');
  await tick();
  assert.equal(FakeWorker.instances.length, 1);
  const w = FakeWorker.instances[0];
  const system = begin(NANO, 'system');
  await tick();
  assert.equal(FakeWorker.instances.length, 1, 'BUG: the second channel started its own worker and a second copy of the model');
  assert.deepEqual(w.of('init').map((m) => [m.sessionLayout, m.modelId, m.channelId]), [
    ['cohere-transcribe', NANO, 'mic'],
    ['cohere-transcribe', NANO, 'system'],
  ]);
  assert.equal(mic.lws['worker'], null, 'not usable until its own ready arrives');

  w.emit('message', { type: 'ready', channelId: 'mic' });
  await tick();
  assert.strictEqual(mic.lws['worker'], w);
  assert.equal(system.lws['worker'], null, 'one channel\'s ready does not make the other ready');
  w.emit('message', { type: 'ready', channelId: 'system' });
  await tick();
  assert.strictEqual(system.lws['worker'], w);
  assert.deepEqual([...mic.errors, ...system.errors], []);
});

test('sharing on: both channels number their tasks from t1, and each gets only its own text', async () => {
  const { mic, system, w } = await bothReady();
  mic.lws['dispatchFinal'](speech());
  system.lws['dispatchFinal'](speech());
  const sent = w.of('transcribe');
  assert.deepEqual(sent.map((m) => [m.taskId, m.channelId, m.streaming]), [['t1', 'mic', false], ['t1', 'system', false]],
    'fixture: the ids collide, so only the channel tells the two apart');
  assert.ok(sent.every((m) => m.nemotronReset === false), 'Cohere is not sent in Nemotron\'s incremental way');

  w.emit('message', { type: 'result', taskId: 't1', channelId: 'system', text: 'The other side of the call said this.' });
  w.emit('message', { type: 'result', taskId: 't1', channelId: 'mic', text: 'I said this into the microphone.' });
  await tick();
  assert.deepEqual(mic.transcripts.map((t) => t.text), ['I said this into the microphone.']);
  assert.deepEqual(system.transcripts.map((t) => t.text), ['The other side of the call said this.']);
  assert.ok(mic.transcripts[0].isFinal && system.transcripts[0].isFinal);
});

test('sharing on: an error for one channel\'s task is not reported by the other channel', async () => {
  const { mic, system, w } = await bothReady();
  mic.lws['dispatchFinal'](speech());
  system.lws['dispatchFinal'](speech());
  w.emit('message', { type: 'error', taskId: 't1', channelId: 'mic', message: 'decoder failed' });
  await tick();
  assert.equal(mic.errors.length, 1);
  assert.equal(system.errors.length, 0, 'BUG: the other channel reacted to an error that was not its own');
});

test('sharing on: stopping one channel leaves the worker, the model and the other channel\'s listeners in place', async () => {
  const { mic, system, w } = await bothReady();
  const listeners = () => ['message', 'error', 'exit'].map((e) => w.listenerCount(e));
  const before = listeners();
  mic.lws.stop();
  await tick();
  assert.deepEqual(w.of('closeChannel').map((m) => m.channelId), ['mic']);
  assert.equal(w.of('shutdown').length, 0, 'BUG: stopping one channel stopped the worker the other channel is using');
  assert.deepEqual(listeners(), before.map((n) => n - 1), 'only the stopped channel\'s own three listeners are removed');

  system.lws['dispatchFinal'](speech());
  w.emit('message', { type: 'result', taskId: 't1', channelId: 'system', text: 'Still being transcribed after the microphone stopped.' });
  await tick();
  assert.deepEqual(system.transcripts.map((t) => t.text), ['Still being transcribed after the microphone stopped.']);

  system.lws.stop();
  await tick();
  assert.equal(w.of('shutdown').length, 1, 'the last channel out asks the worker to exit');
  assert.equal(w.terminated, 0, 'asked, never terminated: it may be inside a native run');
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false);
});

test('sharing on: after both channels stopped, the next meeting starts a fresh worker', async () => {
  const first = await bothReady();
  first.mic.lws.stop();
  first.system.lws.stop();
  await tick();
  const again = begin(NANO, 'mic');
  await tick();
  assert.equal(FakeWorker.instances.length, 2);
  assert.notStrictEqual(FakeWorker.instances[1], first.w);
  assert.deepEqual(again.errors, []);
});

test('sharing on: a different Cohere model on each channel gets a worker each, and neither is refused', async () => {
  const mic = begin(NANO, 'mic');
  const system = begin(BIG, 'system');
  await tick();
  assert.equal(FakeWorker.instances.length, 2);
  assert.deepEqual(FakeWorker.instances.map((w) => w.of('init').map((m) => [m.modelId, m.channelId])), [[[NANO, 'mic']], [[BIG, 'system']]]);
  FakeWorker.instances[0].emit('message', { type: 'ready', channelId: 'mic' });
  FakeWorker.instances[1].emit('message', { type: 'ready', channelId: 'system' });
  await tick();
  assert.deepEqual([...mic.errors, ...system.errors], []);
  assert.notStrictEqual(mic.lws['worker'], system.lws['worker']);
});

test('sharing on: a channel that joins a loaded model is not asked for free memory of its own', async () => {
  const mic = begin(NANO, 'mic');
  await tick();
  const w = FakeWorker.instances[0];
  w.emit('message', { type: 'ready', channelId: 'mic' });
  await tick();
  // The model is in memory now, and the machine has little left.
  process.env[MEM] = '0.4';
  const system = begin(NANO, 'system');
  await tick();
  assert.deepEqual(system.errors, [], 'BUG: the joining channel was refused for memory it does not need');
  assert.equal(w.of('init').length, 2);
  assert.deepEqual(mic.errors, []);
});

test('sharing on: the first channel is still refused when there is no room for the model', async () => {
  process.env[MEM] = '0.4';
  const mic = begin(NANO, 'mic');
  await tick();
  assert.equal(FakeWorker.instances.length, 0, 'nothing is loaded into memory that is not there');
  assert.equal(mic.errors.length, 1);
  assert.match(mic.errors[0].message, /memory/i);
});

test('sharing on: both channels starting in the same moment with no room are both refused, and nothing is loaded', async () => {
  // Neither has a worker yet, so each is asked for memory: the same question
  // with the same answer, since nothing has been loaded in between.
  process.env[MEM] = '0.4';
  const mic = begin(NANO, 'mic');
  const system = begin(NANO, 'system');
  await tick();
  assert.equal(FakeWorker.instances.length, 0);
  assert.equal(mic.errors.length, 1);
  assert.equal(system.errors.length, 1);
  assert.match(system.errors[0].message, /memory/i);
});

test('sharing on: a channel that arrives while the model is still loading joins it, however little memory is left', async () => {
  // How a meeting really starts: the second channel a moment after the first,
  // while the first one's model is going into memory and free memory is dropping.
  const mic = begin(NANO, 'mic');
  await tick();
  const w = FakeWorker.instances[0];
  assert.equal(w.of('init').length, 1, 'the microphone\'s load is under way and has not finished');
  process.env[MEM] = '0.4';
  const system = begin(NANO, 'system');
  await tick();
  assert.deepEqual(system.errors, [], 'BUG: refused for memory while joining a load that is already paid for');
  assert.equal(FakeWorker.instances.length, 1);
  assert.deepEqual(w.of('init').map((m) => m.channelId), ['mic', 'system']);
  w.emit('message', { type: 'ready', channelId: 'mic' });
  w.emit('message', { type: 'ready', channelId: 'system' });
  await tick();
  system.lws['dispatchFinal'](speech());
  w.emit('message', { type: 'result', taskId: 't1', channelId: 'system', text: 'Joined during the load.' });
  await tick();
  assert.deepEqual(system.transcripts.map((t) => t.text), ['Joined during the load.']);
  assert.deepEqual(mic.errors, []);
});

test('sharing on: both channels join a warm-up that is still loading, however little memory is left', async () => {
  modelPreloader.preload(NANO);
  await tick();
  const w = FakeWorker.instances[0];
  assert.deepEqual(w.of('init').map((m) => m.channelId), ['preload-warm']);
  process.env[MEM] = '0.4';
  const mic = begin(NANO, 'mic');
  const system = begin(NANO, 'system');
  await tick();
  assert.deepEqual([...mic.errors, ...system.errors], []);
  assert.equal(FakeWorker.instances.length, 1);
  assert.deepEqual(w.of('init').map((m) => m.channelId), ['preload-warm', 'mic', 'system']);
  // The load finishes for all three (and the warm-up is no longer "loading" for the next test).
  for (const channelId of ['preload-warm', 'mic', 'system']) w.emit('message', { type: 'ready', channelId });
  await tick();
  assert.deepEqual([...mic.errors, ...system.errors], []);
});

test('sharing on: a channel whose last sentence never comes back gives up alone, and the other keeps the worker', async (t) => {
  const wait = controlledTime(t);
  // After stop() a channel waits for its last sentence, for a bounded time.
  // On a shared worker that wait includes the other channel's passes. When
  // the time runs out the channel leaves; the worker and the other channel stay.
  const { mic, system, w } = await bothReady(NANO, wait);
  const original = LocalWhisperSTT.DRAIN_WATCHDOG_MS;
  LocalWhisperSTT.DRAIN_WATCHDOG_MS = 60;
  try {
    mic.lws['vad'] = { flush: () => [{ samples: speech() }] };
    mic.lws.stop();
    await wait();
    assert.equal(w.of('transcribe').filter((m) => m.channelId === 'mic' && m.streaming === false).length, 1, 'the last sentence was sent');
    assert.equal(w.of('closeChannel').length, 0, 'the channel is still waiting for it');
    await wait(200);
    assert.deepEqual(w.of('closeChannel').map((m) => m.channelId), ['mic']);
    assert.equal(w.of('shutdown').length, 0, 'BUG: one channel running out of time stopped the worker the other is using');
    assert.equal(w.terminated, 0);

    system.lws['dispatchFinal'](speech());
    w.emit('message', { type: 'result', taskId: 't1', channelId: 'system', text: 'Unaffected.' });
    await wait();
    assert.deepEqual(system.transcripts.map((t) => t.text), ['Unaffected.']);
    assert.deepEqual(system.errors, []);
  } finally {
    LocalWhisperSTT.DRAIN_WATCHDOG_MS = original;
  }
});

/** Shortens one of LocalWhisperSTT's time limits for the length of `body`. */
async function withLimit(name, ms, body) {
  const original = LocalWhisperSTT[name];
  LocalWhisperSTT[name] = ms;
  try { await body(); } finally { LocalWhisperSTT[name] = original; }
}
/** The worker answers `channelId` every `everyMs`, `times` times: it is alive and busy with that channel. */
async function workerKeepsAnswering(w, channelId, times, everyMs, wait) {
  for (let i = 0; i < times; i++) {
    await wait(everyMs);
    w.emit('message', { type: 'partial', taskId: `other-${i}`, channelId, text: '' });
  }
}

test('sharing on: a stopped channel keeps waiting for its last sentence while the worker is answering the other channel', async (t) => {
  const wait = controlledTime(t);
  // The limit on that wait was sized for a worker of the channel's own. On a
  // shared worker the sentence also waits for the other channel's passes
  // (17.6 s measured on a busy Mac against a 15 s limit), and leaving at the
  // limit threw away the last sentence of the meeting from a working worker.
  const { mic, w } = await bothReady(NANO, wait);
  await withLimit('DRAIN_WATCHDOG_MS', 80, async () => {
    mic.lws['vad'] = { flush: () => [{ samples: speech() }] };
    mic.lws.stop();
    await workerKeepsAnswering(w, 'system', 8, 30, wait); // three times the limit
    assert.equal(w.of('closeChannel').length, 0, 'BUG: left a worker that was working, and lost the last sentence');
    const last = w.of('transcribe').find((m) => m.channelId === 'mic' && m.streaming === false);
    w.emit('message', { type: 'result', taskId: last.taskId, channelId: 'mic', text: 'The last sentence of the meeting.' });
    await wait();
    assert.deepEqual(mic.transcripts.map((t) => t.text), ['The last sentence of the meeting.']);
    assert.deepEqual(w.of('closeChannel').map((m) => m.channelId), ['mic'], 'and then it leaves, as it always did');
    assert.equal(w.of('shutdown').length, 0);
  });
});

test('sharing on: that wait has a ceiling, however long the other channel keeps the worker busy', async (t) => {
  const wait = controlledTime(t);
  const { mic, system, w } = await bothReady(NANO, wait);
  await withLimit('DRAIN_WATCHDOG_MS', 50, async () => {
    mic.lws['vad'] = { flush: () => [{ samples: speech() }] };
    mic.lws.stop();
    await workerKeepsAnswering(w, 'system', 9, 20, wait); // 180 ms: past the limit, inside four times it
    await wait(19);
    assert.equal(w.of('closeChannel').length, 0, 'BUG: gave up before four times the limit');
    await wait(1); // 200 ms: four times the limit, 20 ms after the worker last answered
    assert.deepEqual(w.of('closeChannel').map((m) => m.channelId), ['mic'], 'BUG: a reply that never comes held the channel for good');
    assert.equal(w.of('shutdown').length, 0);
    assert.deepEqual(system.errors, []);
  });
});

test('sharing on: an interim pass waiting behind the other channel is not reported as a stuck worker; a silent worker is', async (t) => {
  const wait = controlledTime(t);
  const { mic, w } = await bothReady(NANO, wait);
  await withLimit('STREAMING_WATCHDOG_MS', 80, async () => {
    mic.lws['streamingTaskInFlight'] = true;
    mic.lws['streamingTaskId'] = 's1';
    mic.lws['armStreamingWatchdog']();
    await workerKeepsAnswering(w, 'system', 8, 30, wait); // three times the limit
    assert.deepEqual(mic.errors, [], 'BUG: a busy shared worker was reported as stuck');
    assert.equal(mic.lws['streamingTaskInFlight'], true);
    await wait(160); // now nobody hears from it
    assert.equal(mic.errors.length, 1);
    assert.match(mic.errors[0].message, /did not return/);
    assert.equal(mic.lws['streamingTaskInFlight'], false);
  });
});

test('a worker per channel, and Nemotron on its shared worker, keep the limits exactly as they were', async () => {
  // Sharing off: the worker is this channel's alone, so a late answer is its own.
  process.env[SWITCH] = '0';
  const alone = begin(NANO, 'mic');
  await tick();
  const own = FakeWorker.instances.at(-1);
  own.emit('message', { type: 'ready' });
  await tick();
  // Nemotron: shares a worker, deliberately left out of the change.
  const { mic: nemotronMic, w: nemotronWorker } = await bothReady(NEMOTRON);
  await withLimit('STREAMING_WATCHDOG_MS', 80, async () => {
    for (const lws of [alone.lws, nemotronMic.lws]) {
      lws['streamingTaskInFlight'] = true;
      lws['streamingTaskId'] = 's1';
      lws['armStreamingWatchdog']();
    }
    for (let i = 0; i < 5; i++) {
      await tick(30);
      own.emit('message', { type: 'progress' });
      nemotronWorker.emit('message', { type: 'partial', taskId: `other-${i}`, channelId: 'system', text: '' });
    }
    assert.equal(alone.errors.length, 1, 'a worker of its own: reported at the limit');
    assert.equal(nemotronMic.errors.length, 1, 'Nemotron: reported at the limit');
  });
});

test('sharing on: "transcription is behind" is reported by the channel whose sentence waited, not by both', async () => {
  const { mic, system, w } = await bothReady();
  w.emit('message', { type: 'behind', waitedMs: 31_000, channelId: 'mic' });
  await tick();
  assert.equal(mic.errors.length, 1);
  assert.match(mic.errors[0].message, /31 seconds behind/);
  assert.deepEqual(system.errors, []);
});

test('a channel restarted while its last sentence is still awaited keeps its place on the shared worker (Cohere and Nemotron)', async (t) => {
  const wait = controlledTime(t);
  // stop() keeps the worker for the sentence in flight and arms a limit on
  // that wait. A start() before the sentence came back used to join the
  // worker a second time and leave the old wait running: when its limit came
  // up it closed the channel the NEW meeting was using, and the first hold
  // was never given back, so the worker outlived every meeting.
  for (const modelId of [NANO, NEMOTRON]) {
    FakeWorker.instances = [];
    const { mic, system, w } = await bothReady(modelId, wait);
    await withLimit('DRAIN_WATCHDOG_MS', 60, async () => {
      mic.lws['vad'] = { flush: () => [{ samples: speech() }] };
      mic.lws.stop();
      await wait();
      assert.equal(w.of('closeChannel').length, 0, `${modelId}: waiting for its last sentence`);
      mic.lws.start();
      await wait();
      w.emit('message', { type: 'ready', channelId: 'mic' });
      await wait(200); // the old limit comes up, on a worker that says nothing more

      const forMic = w.posted.filter((m) => m.channelId === 'mic' && (m.type === 'init' || m.type === 'closeChannel')).map((m) => m.type);
      assert.deepEqual(forMic, ['init', 'closeChannel', 'init'], `${modelId}: BUG: the old wait closed the restarted channel, or its hold was never given back`);
      assert.deepEqual(mic.errors, [], modelId);
    });
    // The restarted channel works, and the worker is let go when both have stopped.
    assert.equal(mic.lws['worker'], w, modelId);
    mic.lws.stop();
    system.lws.stop();
    await wait();
    assert.equal(w.of('shutdown').length, 1, `${modelId}: BUG: a hold was left on the worker`);
    assert.equal(w.terminated, 0);
  }
});

test('sharing on: a load that fails is reported with the same sentence as with a worker of its own', async () => {
  const mic = begin(NANO, 'mic');
  await tick();
  const w = FakeWorker.instances[0];
  w.emit('message', {
    type: 'error',
    channelId: 'mic',
    message: 'Failed to load model: model files are no longer published: onnx-community/cohere-transcribe-2.0-nano-ONNX answered HTTP 401',
  });
  await tick();
  assert.equal(mic.errors.length, 1);
  assert.match(mic.errors[0].message, /can no longer be downloaded by this version of Natively/);
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false, 'the failed worker is not kept for the next start to join');
  assert.equal(w.of('shutdown').length, 1);
});

test('sharing on: the warm-up before a meeting holds the shared worker, and the channels join it', async () => {
  modelPreloader.preload(NANO);
  await tick();
  assert.equal(FakeWorker.instances.length, 1);
  const w = FakeWorker.instances[0];
  assert.deepEqual(w.of('init').map((m) => [m.sessionLayout, m.channelId]), [['cohere-transcribe', 'preload-warm']]);
  w.emit('message', { type: 'ready', channelId: 'preload-warm' });
  await tick();

  const mic = begin(NANO, 'mic');
  const system = begin(NANO, 'system');
  await tick();
  assert.equal(FakeWorker.instances.length, 1, 'BUG: a warm copy plus a shared copy is the memory sharing was meant to save');
  w.emit('message', { type: 'ready', channelId: 'mic' });
  w.emit('message', { type: 'ready', channelId: 'system' });
  await tick();
  mic.lws.stop();
  system.lws.stop();
  await tick();
  assert.equal(w.of('shutdown').length, 0, 'the warm hold keeps the model loaded between meetings');
  assert.deepEqual([...mic.errors, ...system.errors], []);
});

// ── Sharing off (the default) ───────────────────────────────────────────────

test('sharing off: each channel has its own worker and no channel id, exactly as before', async () => {
  process.env[SWITCH] = '0';
  const mic = begin(NANO, 'mic');
  const system = begin(NANO, 'system');
  await tick(60);
  assert.equal(FakeWorker.instances.length, 2);
  for (const w of FakeWorker.instances) {
    const init = w.of('init');
    assert.equal(init.length, 1);
    assert.equal(init[0].sessionLayout, 'cohere-transcribe');
    assert.equal(init[0].channelId, undefined);
    w.emit('message', { type: 'ready' });
  }
  await tick();
  mic.lws['dispatchFinal'](speech());
  const own = mic.lws['worker'];
  assert.ok(own && own !== system.lws['worker']);
  assert.equal(own.of('transcribe')[0].channelId, null);
  own.emit('message', { type: 'result', taskId: 't1', text: 'Two workers, as before.' });
  await tick();
  assert.deepEqual(mic.transcripts.map((t) => t.text), ['Two workers, as before.']);
  mic.lws.stop();
  await tick();
  assert.equal(own.of('shutdown').length, 1, 'its own worker stops with it');
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false);
  assert.deepEqual([...mic.errors, ...system.errors], []);
});

test('sharing off: the warm-up loads a worker of its own, as for Whisper', async () => {
  process.env[SWITCH] = '0';
  modelPreloader.preload(NANO);
  await tick(60);
  assert.equal(FakeWorker.instances.length, 1);
  assert.equal(FakeWorker.instances[0].of('init')[0].channelId, undefined);
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false);
});

test('the switch does not touch Nemotron: it shares its worker either way', async () => {
  for (const value of ['0', '1']) {
    process.env[SWITCH] = value;
    FakeWorker.instances = [];
    registry.__resetSharedNemotronWorkerForTests();
    gate.__resetOnnxGateForTests();
    const mic = begin(NEMOTRON, 'mic');
    const system = begin(NEMOTRON, 'system');
    await tick();
    assert.equal(FakeWorker.instances.length, 1, `switch=${value}`);
    assert.deepEqual(FakeWorker.instances[0].of('init').map((m) => [m.sessionLayout, m.channelId]), [['nemotron-rnnt', 'mic'], ['nemotron-rnnt', 'system']]);
    mic.lws.stop();
    system.lws.stop();
    await tick();
  }
});

// ── The worker's queue with two channels ────────────────────────────────────

function queueHarness() {
  const log = [];
  const gates = [];
  const q = createWhisperTaskQueue({
    channelOf: (t) => t.channelId,
    run: (t) => new Promise((resolve) => { log.push(`run ${t.channelId}:${t.taskId}`); gates.push(resolve); }),
    skip: (t) => log.push(`skip ${t.channelId}:${t.taskId}`),
  });
  const finish = async () => { gates.shift()(); await tick(1); };
  const task = (channelId, taskId) => ({ channelId, taskId, streaming: taskId.startsWith('s') });
  return { q, log, finish, task };
}

test('queue: one channel\'s newer partial or final does not throw away the other channel\'s waiting partial', async () => {
  const { q, log, finish, task } = queueHarness();
  q.push(task('mic', 's1'));       // runs
  q.push(task('system', 's1'));    // waits
  q.push(task('mic', 's2'));       // waits; replaces nothing of system's
  q.push(task('mic', 's3'));       // replaces mic's own s2
  assert.deepEqual(log, ['run mic:s1', 'skip mic:s2']);
  q.push(task('mic', 't1'));       // mic's final closes mic's waiting partial only
  assert.deepEqual(log, ['run mic:s1', 'skip mic:s2', 'skip mic:s3']);
  assert.equal(q.waiting, 2);
  await finish();
  assert.equal(log.at(-1), 'run mic:t1', 'finals first, from either channel');
  await finish();
  assert.equal(log.at(-1), 'run system:s1', 'BUG: the other channel\'s interim text was lost');
  await finish();
  assert.equal(q.waiting, 0);
});

test('queue: two channels that both keep talking take turns', async () => {
  const { q, log, finish, task } = queueHarness();
  q.push(task('mic', 's1'));
  q.push(task('system', 's1'));
  for (let i = 2; i <= 4; i++) {
    await finish();                     // the running pass ends,
    const justRan = log.filter((l) => l.startsWith('run')).at(-2).split(' ')[1].split(':')[0];
    q.push(task(justRan, `s${i}`));     // and its channel sends its next one, as the host does
  }
  const order = log.filter((l) => l.startsWith('run')).map((l) => l.split(' ')[1].split(':')[0]);
  assert.deepEqual(order.slice(0, 4), ['mic', 'system', 'mic', 'system']);
  assert.equal(log.some((l) => l.startsWith('skip')), false);
});

test('queue: a final that waited too long is reported together with the task, so the worker can name its channel', async () => {
  let clock = 0;
  const late = [];
  const gates = [];
  const q = createWhisperTaskQueue({
    channelOf: (t) => t.channelId,
    run: () => new Promise((resolve) => gates.push(resolve)),
    skip: () => {},
    now: () => clock,
    behindAfterMs: 30_000,
    behind: (waitedMs, t) => late.push([waitedMs, t.channelId, t.taskId]),
  });
  q.push({ channelId: 'system', taskId: 't1', streaming: false }); // runs
  q.push({ channelId: 'mic', taskId: 't1', streaming: false });    // waits
  clock = 31_000;
  gates.shift()();
  await tick(1);
  assert.deepEqual(late, [[31_000, 'mic', 't1']]);
  gates.shift()();
});

test('queue: without channelOf it is one channel, as Whisper uses it', async () => {
  const log = [];
  const gates = [];
  const q = createWhisperTaskQueue({
    run: (t) => new Promise((resolve) => { log.push(`run ${t.taskId}`); gates.push(resolve); }),
    skip: (t) => log.push(`skip ${t.taskId}`),
  });
  q.push({ taskId: 's1', streaming: true });
  q.push({ taskId: 's2', streaming: true, channelId: 'mic' });
  q.push({ taskId: 's3', streaming: true, channelId: 'system' });
  assert.deepEqual(log, ['run s1', 'skip s2'], 'the newest partial replaces the waiting one whatever its channel');
  gates.shift()();
  await tick(1);
  assert.equal(log.at(-1), 'run s3');
});

// ── The choice in Settings ──────────────────────────────────────────────────
//
// Settings > Audio > Local Models, "One copy for both channels" (setting
// `localCohereSharedWorker`). The main process pushes the saved choice into
// sharedWorker.ts at launch and on every change; the environment variable
// still overrides it.

test('the setting: the user\'s choice decides for every Cohere model when the environment variable is unset, and the variable wins when it is set', () => {
  assert.equal(shared.cohereChannelsShareWorker(NANO, {}, null), true, 'nothing chosen: Nano shares');
  assert.equal(shared.cohereChannelsShareWorker(BIG, {}, null), false, 'nothing chosen: 2B has one worker per channel');
  for (const id of [NANO, BIG]) {
    assert.equal(shared.cohereChannelsShareWorker(id, {}, true), true);
    assert.equal(shared.cohereChannelsShareWorker(id, {}, false), false, 'whoever switched it off keeps it off, Nano too');
    assert.equal(shared.cohereChannelsShareWorker(id, { [SWITCH]: '0' }, true), false, 'the variable overrides a choice of on');
    assert.equal(shared.cohereChannelsShareWorker(id, { [SWITCH]: '1' }, false), true, 'and a choice of off');
    assert.equal(shared.cohereChannelsShareWorker(id, { [SWITCH]: 'maybe' }, true), true, 'a value that says nothing leaves the choice in charge');
  }
  assert.equal(shared.cohereSharedWorkerEnvOverride({}), null);
  assert.equal(shared.cohereSharedWorkerEnvOverride({ [SWITCH]: 'on' }), true);
  assert.equal(shared.cohereSharedWorkerEnvOverride({ [SWITCH]: 'off' }), false);
});

test('the setting: what Settings is told is the decision for every model, or null while the model\'s own default applies', () => {
  assert.equal(shared.cohereSharedWorkerDecision({}, null), null);
  assert.equal(shared.cohereSharedWorkerDecision({}, false), false);
  assert.equal(shared.cohereSharedWorkerDecision({ [SWITCH]: '1' }, false), true);
  assert.deepEqual([...shared.COHERE_SHARED_BY_DEFAULT], [NANO]);
});

test('the setting: what is pushed in is what the default arguments read, and anything but a boolean forgets it', () => {
  delete process.env[SWITCH];
  shared.setCohereSharedWorkerChoice(true);
  assert.equal(shared.cohereChannelsShareWorker(BIG), true);
  shared.setCohereSharedWorkerChoice(false);
  assert.equal(shared.cohereChannelsShareWorker(NANO), false);
  shared.setCohereSharedWorkerChoice(true);
  shared.setCohereSharedWorkerChoice(undefined);
  assert.equal(shared.cohereChannelsShareWorker(BIG), false, 'a settings file without the key is the default, not the last value');
  assert.equal(shared.cohereChannelsShareWorker(NANO), true, 'and the default is the model\'s own');
});

test('nothing chosen, no environment variable: the two channels of a Nano meeting load one model between them', async () => {
  delete process.env[SWITCH];
  const { mic, system, w } = await bothReady(NANO);
  assert.equal(FakeWorker.instances.length, 1);
  assert.strictEqual(mic.lws['worker'], w);
  assert.strictEqual(system.lws['worker'], w);
  assert.deepEqual([...mic.errors, ...system.errors], []);
});

test('nothing chosen, no environment variable: each channel of a 2B meeting loads its own copy, as before', async () => {
  delete process.env[SWITCH];
  begin(BIG, 'mic');
  begin(BIG, 'system');
  await tick(60);
  assert.equal(FakeWorker.instances.length, 2);
  assert.equal(shared.isSharedCohereWorkerRunning(BIG), false);
});

test('nothing chosen, no environment variable: Nano warmed at launch is the copy the meeting then uses', async () => {
  delete process.env[SWITCH];
  modelPreloader.preload(NANO);
  await tick();
  assert.equal(FakeWorker.instances.length, 1);
  FakeWorker.instances[0].emit('message', { type: 'ready', channelId: 'preload-warm' });
  await tick();
  const { mic, system } = await bothReady(NANO);
  assert.equal(FakeWorker.instances.length, 1, 'no second copy beside the warm one');
  assert.strictEqual(mic.lws['worker'], system.lws['worker']);
});

test('the setting on, no environment variable: the two channels of a meeting load one model between them', async () => {
  delete process.env[SWITCH];
  shared.setCohereSharedWorkerChoice(true);
  const { mic, system, w } = await bothReady(NANO);
  assert.equal(FakeWorker.instances.length, 1);
  assert.strictEqual(mic.lws['worker'], w);
  assert.strictEqual(system.lws['worker'], w);
  assert.deepEqual([...mic.errors, ...system.errors], []);
});

test('the setting off, no environment variable: each channel loads its own copy, as before the option existed', async () => {
  delete process.env[SWITCH];
  shared.setCohereSharedWorkerChoice(false);
  begin(NANO, 'mic');
  begin(NANO, 'system');
  await tick(60);
  assert.equal(FakeWorker.instances.length, 2);
  assert.equal(shared.isSharedCohereWorkerRunning(NANO), false);
});

test('the setting: a channel keeps the arrangement it was built with; the change reaches the next one built', async () => {
  delete process.env[SWITCH];
  shared.setCohereSharedWorkerChoice(false);
  const before = new LocalWhisperSTT(NANO);
  shared.setCohereSharedWorkerChoice(true);
  const afterChange = new LocalWhisperSTT(NANO);
  assert.equal(before['sharesWorker'], false, 'which is why a change in Settings rebuilds the channels');
  assert.equal(afterChange['sharesWorker'], true);
});

test('the setting, wiring: saved, pushed to the running process, and part of what makes a change rebuild the channels', () => {
  const repoRoot = path.resolve(__dirname, '../../..');
  const ipc = fs.readFileSync(path.join(repoRoot, 'electron/ipcHandlers.ts'), 'utf8');
  const effective = ipc.slice(ipc.indexOf('const effectiveLocalSttModels'), ipc.indexOf('const applyLocalSttModelChange'));
  assert.match(effective, /cohereChannelsShareWorker\(id\) \? 'shared' : 'own'/, 'a flip alone changes the key, so the channels are rebuilt and the warm-up re-aimed');
  const set = ipc.slice(ipc.indexOf("'local-whisper-set-channel-config'"), ipc.indexOf("safeHandle('local-whisper-delete-model'"));
  assert.match(set, /sm\.set\('localCohereSharedWorker', cfg\.cohereShared\)/);
  assert.match(set, /setCohereSharedWorkerChoice\(cfg\.cohereShared\)/);
  assert.ok(set.indexOf('setCohereSharedWorkerChoice(cfg.cohereShared)') < set.indexOf('applyLocalSttModelChange(before)'), 'pushed before the rebuild reads it');
  assert.ok(set.indexOf('const before = effectiveLocalSttModels()') < set.indexOf("sm.set('localCohereSharedWorker'"), 'the "before" key is taken before the choice changes');
  const get = ipc.slice(ipc.indexOf("safeHandle('local-whisper-get-channel-config'"), ipc.indexOf("'local-whisper-set-channel-config'"));
  assert.match(get, /cohereShared: cohereSharedWorkerDecision\(\)/, 'the panel shows what is in effect');
  assert.match(get, /cohereSharedByDefault: \[\.\.\.COHERE_SHARED_BY_DEFAULT\]/, 'and knows each model\'s own default while nothing is chosen');
  assert.match(get, /cohereSharedForced: cohereSharedWorkerEnvOverride\(\) !== null/);

  const main = fs.readFileSync(path.join(repoRoot, 'electron/main.ts'), 'utf8');
  const ctor = main.slice(main.indexOf('  constructor() {\n    // 1. Load boot-critical settings first'));
  const pushed = ctor.indexOf("setCohereSharedWorkerChoice(settingsManager.get('localCohereSharedWorker'))");
  assert.ok(pushed > 0 && pushed < 2000, 'pushed at the top of the app state constructor, before any channel is built or warmed');

  const preload = fs.readFileSync(path.join(repoRoot, 'electron/preload.ts'), 'utf8');
  assert.equal(preload.match(/cohereShared\?: boolean;/g)?.length, 2, 'the bridge type and its implementation both carry the field');
});

test('the setting, panel: the row is for both channels on one Cohere model, and opening the panel saves no choice', () => {
  const repoRoot = path.resolve(__dirname, '../../..');
  const panel = fs.readFileSync(path.join(repoRoot, 'src/components/LocalWhisperModelPanel.tsx'), 'utf8');
  assert.match(panel, /micModelInUse === systemModelInUse\s*\n?\s*&& \/cohere-transcribe\/i\.test\(micModelInUse\)/);
  assert.match(panel, /\{showCohereShared && \(/);
  assert.match(panel, /checked=\{cohereSharedInEffect\(config, micModelInUse\)\}/, 'what the switch shows follows the model, also right after another one is picked');
  assert.match(panel, /disabled=\{config\.cohereSharedForced === true\}/, 'a choice the environment variable overrides is shown as unavailable');
  const autoSelect = panel.slice(panel.indexOf('if (needsUpdate) {'), panel.indexOf('} finally {'));
  assert.ok(!/localWhisperSetChannelConfig\?\.\(newCfg\)/.test(autoSelect), 'the whole config, with the arrangement in effect, is not sent back');
  assert.ok(!autoSelect.includes('cohereShared:'), 'filling in default models does not touch the arrangement');
});
