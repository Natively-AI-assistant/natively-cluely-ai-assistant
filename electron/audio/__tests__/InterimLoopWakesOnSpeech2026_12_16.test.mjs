// electron/audio/__tests__/InterimLoopWakesOnSpeech2026_12_16.test.mjs
//
// Interim text starts with the sentence, also after a pause.
//
// Found live on macOS, 2026-12-16 (Cohere Nano, real capture): the interim
// loop backs off to 12 s through silence, and nothing put it back when speech
// started, so the first interim pass waited for a timer armed up to 12 s
// earlier. LocalWhisperSTT.wakeStreamingLoop() re-arms it at the model's base
// interval when a segment opens after a pause.
//
// EXECUTED: a real LocalWhisperSTT, its real voice detector and its real
// timers, against a stand-in Worker. No model is loaded. The code is shared by
// every local model; Cohere Nano is used because it is the model it was found with.
//
// Nothing here depends on the operating system except the voice detector's
// tuning, which differs per platform. The channel tests run with this
// computer's tuning; the last test puts the same tone through the detector
// with the macOS and the Windows tuning. Not executed on Windows.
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
process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB = '64';
process.env.NATIVELY_COHERE_SHARED_WORKER = '0';

class FakeWorker extends EventEmitter {
  constructor() { super(); this.posted = []; FakeWorker.instances.push(this); }
  postMessage(msg) { this.posted.push({ ...msg, at: Date.now() }); }
  terminate() { return Promise.resolve(1); }
  /** Interim passes sent so far. */
  get interims() { return this.posted.filter((m) => m?.type === 'transcribe' && m.streaming === true); }
}
FakeWorker.instances = [];

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'interim-wake-'));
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
const gate = await load('utils/onnxThreadConfig.js');
const { VadProcessor } = await load('audio/whisper/vadProcessor.js');
const { localSttTuningFor } = await load('audio/whisper/localSttTuning.js');

const NANO = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';
const BASE_MS = 750; // Cohere Nano's streaming profile
const MAX_MS = 12000;
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** `ms` of a loud 220 Hz tone as 16 kHz Int16 audio: speech, to the voice detector. */
function tone(ms) {
  const n = Math.round((16000 * ms) / 1000);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 220 * i) / 16000)), i * 2);
  return buf;
}
const silence = (ms) => Buffer.alloc(Math.round((16000 * ms) / 1000) * 2);

let lws = null;
beforeEach(() => {
  try { lws?.stop(); } catch { /* already stopped */ }
  lws = null;
  FakeWorker.instances = [];
  gate.__resetOnnxGateForTests();
  LocalModelDownloadService.__resetForTests();
});

// The interim loop re-arms itself for as long as a channel is active: one left
// running after the last test keeps the process alive.
after(() => { try { lws?.stop(); } catch { /* already stopped */ } });

/** A started channel with its worker ready. */
async function ready() {
  lws = new LocalWhisperSTT(NANO);
  lws.setChannel('mic');
  lws.setSampleRate(16000);
  lws.on('error', () => {});
  lws.start();
  await tick(60);
  const w = FakeWorker.instances.at(-1);
  assert.ok(w, 'the channel started a worker');
  w.emit('message', { type: 'ready' });
  await tick();
  assert.equal(lws['workerReady'], true);
  assert.equal(lws['streamingIntervalBaseMs'], BASE_MS);
  return w;
}

/** Puts the loop where a few seconds of silence leave it: backed off to the maximum, with that tick armed. */
function backOffAsAfterSilence() {
  for (let i = 0; i < 12; i++) lws['recordStreamingStall']();
  assert.equal(lws['streamingNextDelayMs'], MAX_MS);
  clearTimeout(lws['streamingTimer']);
  lws['streamingTimer'] = null;
  lws['scheduleNextStreamingTick']();
}

test('silence does back the loop off to the maximum (the state the fix is for)', async () => {
  await ready();
  for (let i = 0; i < 2; i++) lws['recordStreamingStall']();
  assert.equal(lws['streamingNextDelayMs'], BASE_MS, 'two stalls: still the base interval');
  for (let i = 0; i < 10; i++) lws['recordStreamingStall']();
  assert.equal(lws['streamingNextDelayMs'], MAX_MS);
});

test('speech after a pause: the first interim pass goes out within about one base interval, not 12 s later', async () => {
  const w = await ready();
  backOffAsAfterSilence();
  const startedAt = Date.now();
  // One second of speech, arriving as the capture delivers it.
  for (let i = 0; i < 10; i++) { lws.write(tone(100)); await tick(100); }
  assert.equal(lws['streamingNextDelayMs'], BASE_MS, 'the back-off is undone when the segment opens');
  await tick(BASE_MS);
  assert.ok(w.interims.length >= 1, 'BUG: no interim pass was sent; the loop is still waiting on its 12 s timer');
  const waited = w.interims[0].at - startedAt;
  assert.ok(waited < BASE_MS * 2 + 400, `the first interim pass went out ${waited} ms after speech began`);
});

test('a loop that is not backed off is left alone: its waiting tick is not re-armed by speech', async () => {
  await ready();
  const armed = lws['streamingTimer'];
  assert.ok(armed);
  lws.write(tone(200));
  assert.strictEqual(lws['streamingTimer'], armed, 'no timer churn while people talk');
  assert.equal(lws['streamingNextDelayMs'], BASE_MS);
});

test('the same speech carrying on past the 14 s cut is not a new start: nothing is re-armed', async () => {
  await ready();
  lws.write(tone(13_900));
  // A slow model: its passes pile up and the loop backs off while the person is still talking.
  backOffAsAfterSilence();
  const armed = lws['streamingTimer'];
  lws.write(tone(300)); // crosses MAX_SEGMENT_MS: a final is cut and a new segment opens at once
  assert.equal(FakeWorker.instances.at(-1).posted.filter((m) => m.type === 'transcribe' && m.streaming === false).length, 1, 'the cut happened');
  assert.strictEqual(lws['streamingTimer'], armed);
  assert.equal(lws['streamingNextDelayMs'], MAX_MS, 'the back-off a slow model earned is kept');
});

test('silence after speech backs off again, and the next sentence wakes it again', async () => {
  const w = await ready();
  backOffAsAfterSilence();
  lws.write(tone(600));
  assert.equal(lws['streamingNextDelayMs'], BASE_MS);
  lws.write(silence(2500)); // the segment closes and its final goes to the worker
  const final = w.posted.find((m) => m.type === 'transcribe' && m.streaming === false);
  assert.ok(final, 'the first sentence was sent for its final pass');
  w.emit('message', { type: 'result', taskId: final.taskId, text: 'First sentence.' }); // interim passes wait for a final in flight
  await tick();
  backOffAsAfterSilence();
  const before = w.interims.length;
  for (let i = 0; i < 9; i++) { lws.write(tone(100)); await tick(100); }
  await tick(BASE_MS);
  assert.ok(w.interims.length > before, 'the second sentence gets interim passes too');
});

test('a model that took long to load: the loop is woken when its worker is ready', async () => {
  lws = new LocalWhisperSTT(NANO);
  lws.setChannel('mic');
  lws.setSampleRate(16000);
  lws.on('error', () => {});
  lws.start();
  await tick(60);
  const w = FakeWorker.instances.at(-1);
  lws.write(tone(400)); // the person is already talking while the model loads
  backOffAsAfterSilence(); // every tick during the load was a stall
  const readyAt = Date.now();
  w.emit('message', { type: 'ready' });
  await tick();
  assert.equal(lws['streamingNextDelayMs'], BASE_MS, 'ready puts the loop back on its base interval');
  for (let i = 0; i < 9; i++) { lws.write(tone(100)); await tick(100); }
  assert.ok(w.interims.length >= 1, 'BUG: after a slow load the first interim pass waited for the backed-off timer');
  assert.ok(w.interims[0].at - readyAt < BASE_MS + 400);
});

test('the tone used here is speech to the voice detector with the macOS tuning and with the Windows tuning', () => {
  for (const platform of ['darwin', 'win32']) {
    const vad = new VadProcessor(localSttTuningFor(platform).vad);
    const pcm = tone(600);
    const f32 = new Float32Array(pcm.length / 2);
    for (let i = 0; i < f32.length; i++) f32[i] = pcm.readInt16LE(i * 2) / 32768;
    const before = vad.currentSegmentId();
    vad.push(f32);
    assert.equal(vad.isInSpeech(), true, `${platform}: a segment is open`);
    assert.equal(vad.currentSegmentId(), before + 1, `${platform}: and it is a new one, which is what wakes the loop`);
  }
});
