// electron/audio/__tests__/RestartDuringDrain2026_12_26.test.mjs
//
// 3.3.3, two Windows PCs: the other side's channel had no speech slot and gave
// up after 20 s, in meetings started soon after another one had stopped.
//
// stop() keeps a channel's own worker for its last sentence (up to 15 s). The
// channels are kept between meetings, so a meeting started inside those seconds
// started the same channel again, and start() put the new worker and its slot
// over the old ones. Nothing pointed at the old worker any more: the drain limit
// compared workers and left, so the model stayed loaded and one of the two
// speech slots stayed taken until the app was restarted. In every later meeting
// the microphone took the other slot and the system-audio channel got none.
//
// The real class and the real gate; only the worker is a stand-in. No OS call
// on this path: macOS and Windows run the same code.
// Run: npm run build:electron, then node --test on this file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../../../dist-electron/electron');
const origLoad = Module._load;
Module._load = function patched(request) {
  if (request === 'electron') return { app: { isPackaged: false, getAppPath: () => os.tmpdir(), isReady: () => false, getPath: () => os.tmpdir() } };
  return origLoad.apply(this, arguments);
};
const { LocalWhisperSTT } = await import(pathToFileURL(path.join(dist, 'audio/LocalWhisperSTT.js')).href);
const gate = await import(pathToFileURL(path.join(dist, 'utils/onnxThreadConfig.js')).href);

function fakeWorker() {
  const w = new EventEmitter();
  w.sent = []; w.postMessage = (m) => w.sent.push(m?.type);
  w.terminate = () => assert.fail('an ONNX worker is never terminated');
  return w;
}
/** The channel with a loaded worker of its own and a real slot, as a meeting leaves it. */
async function channelInMeeting(spawned) {
  const stt = new LocalWhisperSTT('Xenova/whisper-tiny');
  stt.on('error', () => {});
  // What the cold start does: a slot from the gate, then a worker.
  stt.spawnWorker = async function () { this.slotRelease = await gate.acquireOnnxSlot('high', 1); this.worker = fakeWorker(); spawned.push(this.worker); this.workerReady = true; };
  stt.start(); await new Promise((r) => setTimeout(r, 5));
  return stt;
}
/** Free speech slots, asked of the gate itself. */
async function freeSlots() {
  const got = [];
  while (!gate.isHighPriorityOnnxBudgetExhausted()) got.push(await gate.acquireOnnxSlot('high', 1));
  got.forEach((release) => release());
  return got.length;
}

test('a channel started again during its last sentence lets the old worker and its slot go', async (t) => {
  gate.__resetOnnxGateForTests();
  const spawned = [];
  const stt = await channelInMeeting(spawned);
  t.after(() => { stt.vad = null; stt.stop(); }); // its timers would keep a failed run open
  assert.equal(await freeSlots(), 1);

  stt.vad = { flush: () => [{ samples: new Float32Array(16000) }] }; // a sentence still open at Stop
  stt.stop();
  assert.equal(spawned[0].sent.at(-1), 'transcribe', 'the last sentence is being written');
  assert.equal(await freeSlots(), 1, 'its worker is kept for it');

  stt.start(); await new Promise((r) => setTimeout(r, 5)); // the next meeting, seconds later
  assert.equal(spawned.length, 2);
  assert.equal(spawned[0].sent.at(-1), 'shutdown', 'the old model is asked to go');
  assert.equal(await freeSlots(), 1, 'one slot in use, not two');
  assert.equal(stt.worker, spawned[1]);

  stt.vad = { flush: () => [] };
  stt.stop();
  assert.equal(await freeSlots(), 2, 'both are free after the meeting');
});

test('a channel waiting for a preload that is still loading waits as long as a load may take', () => {
  // The preload keeps its slot until its load is over (never ended mid-load),
  // which on a slow computer is longer than the 20 s an ordinary wait gets.
  const src = fs.readFileSync(path.resolve(here, '../LocalWhisperSTT.ts'), 'utf8');
  assert.match(src, /yieldUnclaimedWorkerIfStarving\(\) === 'deferred'\s*\? WORKER_READY_TIMEOUT_MS\s*: LocalWhisperSTT\.ONNX_SLOT_WAIT_MS/);
});
