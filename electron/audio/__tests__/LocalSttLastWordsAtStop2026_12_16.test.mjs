// electron/audio/__tests__/LocalSttLastWordsAtStop2026_12_16.test.mjs
//
// The last sentence spoken before Stop is in the saved meeting, also with a
// local speech model.
//
// Found live on macOS, 2026-12-16: Cohere 2B lost the last 12 s spoken before
// Stop, on both channels. A local model answers only when its pass has run,
// seconds after Stop for the last sentence. The meeting was saved 250 ms after
// Stop, and stop() then ended the worker with that pass in flight. Nano lost
// the same sentence; only the interviewer's last interim, force-saved, hid it.
//
// The meeting now waits for a channel that reports work on its way
// (sttTailTiming.waitForPendingWork), up to LocalWhisperSTT.meetingEndWaitMs.
//
// EXECUTED: the wait with a stand-in clock, and a real LocalWhisperSTT with
// its real voice detector against a stand-in Worker, through the same calls
// endMeeting() makes: finalize(), the wait, stop(). No model is loaded; the
// real one is in whisper/cohere/__tests__/lastWordsAtStop.integration.test.mjs.
// endMeeting() itself lives in main.ts, so its order is pinned in source.
//
// Nothing here depends on the operating system. Not executed on Windows.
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
  postMessage(msg) { this.posted.push(msg); }
  terminate() { return Promise.resolve(1); }
  get finals() { return this.posted.filter((m) => m?.type === 'transcribe' && m.streaming === false); }
  get askedToStop() { return this.posted.some((m) => m?.type === 'shutdown'); }
}
FakeWorker.instances = [];

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'last-words-'));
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
const { LocalWhisperSTT } = await load('audio/LocalWhisperSTT.js');
const { LocalModelDownloadService } = await load('services/LocalModelDownloadService.js');
const gate = await load('utils/onnxThreadConfig.js');
const { waitForPendingWork } = await load('audio/sttTailTiming.js');

const BIG = 'onnx-community/cohere-transcribe-2.0-ONNX';
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function tone(ms) {
  const n = Math.round((16000 * ms) / 1000);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 220 * i) / 16000)), i * 2);
  return buf;
}

let lws = null;
beforeEach(() => {
  try { lws?.stop(); } catch { /* already stopped */ }
  lws = null;
  FakeWorker.instances = [];
  gate.__resetOnnxGateForTests();
  LocalModelDownloadService.__resetForTests();
});
after(() => { try { lws?.stop(); } catch { /* already stopped */ } });

/** A channel in a meeting, with a sentence still open when Stop is pressed. */
async function speakingAtStop() {
  lws = new LocalWhisperSTT(BIG);
  lws.setChannel('system');
  lws.setSampleRate(16000);
  const transcripts = [];
  lws.on('transcript', (t) => transcripts.push(t));
  lws.on('error', () => {});
  lws.start();
  await tick(60);
  const w = FakeWorker.instances.at(-1);
  w.emit('message', { type: 'ready' });
  await tick();
  lws.write(tone(3000)); // still talking: no silence after it, the segment is open
  assert.equal(w.finals.length, 0, 'nothing has been sent for a final pass yet');
  return { w, transcripts };
}

// ── The wait ────────────────────────────────────────────────────────────────

/** A stand-in clock: sleep() moves it, and runs `onSleep` so a provider can finish meanwhile. */
function clock(onSleep = () => {}) {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; onSleep(t); }, pollMs: 100 };
}
const provider = (pendingUntil) => ({ pendingUntil, at: 0, hasPendingWork() { return this.at < this.pendingUntil; } });

test('the wait: nothing pending costs no time', async () => {
  const r = await waitForPendingWork([{ stt: provider(0), limitMs: 15_000 }], clock());
  assert.deepEqual(r, { waitedMs: 0, timedOut: false });
  assert.deepEqual(await waitForPendingWork([], clock()), { waitedMs: 0, timedOut: false });
});

test('the wait: it ends when the provider has handed over its last work, not at the limit', async () => {
  const p = provider(2300);
  const r = await waitForPendingWork([{ stt: p, limitMs: 15_000 }], clock((t) => { p.at = t; }));
  assert.equal(r.timedOut, false);
  assert.equal(r.waitedMs, 2300);
});

test('the wait: a provider that never finishes is waited for up to its limit, then reported', async () => {
  const r = await waitForPendingWork([{ stt: provider(Infinity), limitMs: 15_000 }], clock());
  assert.deepEqual(r, { waitedMs: 15_000, timedOut: true });
});

test('the wait: two channels, each with its own limit; the slower one decides', async () => {
  const mic = provider(1000);
  const system = provider(4000);
  const r = await waitForPendingWork(
    [{ stt: mic, limitMs: 15_000 }, { stt: system, limitMs: 15_000 }],
    clock((t) => { mic.at = t; system.at = t; }),
  );
  assert.deepEqual(r, { waitedMs: 4000, timedOut: false });
  const stuck = provider(Infinity);
  const quick = provider(500);
  const r2 = await waitForPendingWork(
    [{ stt: stuck, limitMs: 2000 }, { stt: quick, limitMs: 15_000 }],
    clock((t) => { quick.at = t; }),
  );
  assert.deepEqual(r2, { waitedMs: 2000, timedOut: true }, 'a stuck channel does not hold the other one\'s longer limit open');
});

test('the wait: a provider that cannot say, or throws, is not waited for', async () => {
  const r = await waitForPendingWork(
    [{ stt: {}, limitMs: 15_000 }, { stt: null, limitMs: 15_000 }, { stt: { hasPendingWork() { throw new Error('gone'); } }, limitMs: 15_000 }],
    clock(),
  );
  assert.deepEqual(r, { waitedMs: 0, timedOut: false });
});

// ── A real channel, through the calls endMeeting() makes ────────────────────

test('a local channel says how long the meeting may wait for it: the limit its own drain uses', () => {
  assert.equal(new LocalWhisperSTT(BIG).meetingEndWaitMs, 15_000);
  assert.equal(new LocalWhisperSTT('Xenova/whisper-tiny.en').meetingEndWaitMs, 15_000);
});

test('on a shared Cohere worker the limit is two passes: this channel\'s last pass runs after the other channel\'s', () => {
  process.env.NATIVELY_COHERE_SHARED_WORKER = '1';
  try {
    assert.equal(new LocalWhisperSTT(BIG).meetingEndWaitMs, 30_000);
    assert.equal(new LocalWhisperSTT('Xenova/whisper-tiny.en').meetingEndWaitMs, 15_000, 'only where two channels take turns on one model');
  } finally {
    process.env.NATIVELY_COHERE_SHARED_WORKER = '0';
  }
});

test('before: saved 250 ms after Stop, the sentence being transcribed is lost and its worker is ended mid-pass', async () => {
  const { w, transcripts } = await speakingAtStop();
  lws.finalize();
  assert.equal(w.finals.length, 1, 'Stop sends the open sentence for its final pass');
  assert.equal(lws.hasPendingWork(), true);
  await tick(250); // the only wait endMeeting() had for a local model
  assert.deepEqual(transcripts.filter((t) => t.isFinal), [], 'this is what the meeting was saved with');
  lws.stop();
  assert.equal(w.askedToStop, true, 'and stop() ends the worker that is still on the sentence');
  w.emit('message', { type: 'result', taskId: w.finals[0].taskId, text: 'The last thing said before Stop.' });
  await tick();
  assert.deepEqual(transcripts.filter((t) => t.isFinal), [], 'so it never arrives, however long anyone waits');
});

test('after: the meeting waits for the channel, and the last sentence is there before the channel is stopped', async () => {
  const { w, transcripts } = await speakingAtStop();
  lws.finalize();
  // A slow model: the final pass takes 1.2 s.
  setTimeout(() => w.emit('message', { type: 'result', taskId: w.finals[0].taskId, text: 'The last thing said before Stop.' }), 1200);
  const startedAt = Date.now();
  const r = await waitForPendingWork([{ stt: lws, limitMs: lws.meetingEndWaitMs }]);
  const took = Date.now() - startedAt;
  assert.equal(r.timedOut, false);
  assert.ok(took >= 1100 && took < 2500, `waited ${took} ms: for the pass, not for the 15 s limit`);
  assert.deepEqual(transcripts.filter((t) => t.isFinal).map((t) => t.text), ['The last thing said before Stop.']);
  assert.equal(w.askedToStop, false, 'the worker was left to finish');
  lws.stop();
  assert.equal(w.askedToStop, true, 'and is ended once the sentence is in');
});

test('after: a channel with nothing on its way holds the save up for no time at all', async () => {
  const { w } = await speakingAtStop();
  lws.finalize();
  w.emit('message', { type: 'result', taskId: w.finals[0].taskId, text: 'Done already.' });
  await tick();
  // "No time at all" means the wait never sleeps a single poll. Counted on the
  // stand-in clock: with the real clock, waitedMs is Date.now() taken twice,
  // and a slow runner can cross a millisecond between the two reads (CI macOS
  // saw waitedMs 1), which says nothing about the wait.
  let polls = 0;
  const c = clock(() => { polls++; });
  const r = await waitForPendingWork([{ stt: lws, limitMs: lws.meetingEndWaitMs }], c);
  assert.deepEqual(r, { waitedMs: 0, timedOut: false });
  assert.equal(polls, 0, 'not one poll');
  // And the real clock, as endMeeting() calls it: back before a first poll (100 ms) could end.
  const real = await waitForPendingWork([{ stt: lws, limitMs: lws.meetingEndWaitMs }]);
  assert.equal(real.timedOut, false);
  assert.ok(real.waitedMs < 100, `waited ${real.waitedMs} ms`);
});

// ── endMeeting() ────────────────────────────────────────────────────────────

test('wiring: endMeeting waits for the local channels after the 250 ms grace and before it stops them and saves', () => {
  const main = fs.readFileSync(path.join(repoRoot, 'electron/main.ts'), 'utf8');
  const grace = main.indexOf('await new Promise(resolve => setTimeout(resolve, 250));');
  const wait = main.indexOf('const localLastWords = await waitForPendingWork(');
  const stop = main.indexOf('this.googleSTT?.stop();\n        this.googleSTT_User?.stop();');
  const save = main.indexOf('const stopResult = await this.intelligenceManager.stopMeeting();');
  assert.ok(grace > 0 && wait > grace, 'the wait is missing or comes before the grace window');
  assert.ok(stop > wait, 'the channels are stopped only after the wait');
  assert.ok(save > stop, 'and the transcript is saved after that');
  const block = main.slice(wait, stop);
  assert.match(block, /\[this\.googleSTT, this\.googleSTT_User\]\.flatMap/, 'both channels');
  assert.match(block, /meetingEndWaitMs/, 'each for the limit it declares');
  // Trailing finals are accepted for as long as the teardown runs.
  const drainOff = main.indexOf('this._isDraining = false;', save);
  assert.ok(drainOff > save);
});
