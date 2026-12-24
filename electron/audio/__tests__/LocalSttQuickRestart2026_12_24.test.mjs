// A meeting started while a local model still worked on the last sentence of the one
// before (2026-12-24). stop() keeps the worker for that sentence; start() then put a new
// worker in its place, so nothing ever stopped the old one or gave its ONNX slot back, and
// the old sentence came out in the new meeting. Speech that was still waiting for the old
// worker to load was sent to the new one.
//
// EXECUTED: the built LocalWhisperSTT with its real voice detector against a stand-in
// Worker, so no model is loaded. Nothing here depends on the operating system. Not
// executed on Windows.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { EventEmitter } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB = '64';

class FakeWorker extends EventEmitter {
  constructor() { super(); this.posted = []; FakeWorker.instances.push(this); }
  postMessage(msg) { this.posted.push(msg); }
  terminate() { return Promise.resolve(1); }
  get finals() { return this.posted.filter((m) => m?.type === 'transcribe' && m.streaming === false); }
  get askedToStop() { return this.posted.some((m) => m?.type === 'shutdown'); }
  ready() { this.emit('message', { type: 'ready' }); }
  answers(text, n = this.finals.length - 1) { this.emit('message', { type: 'result', taskId: this.finals[n].taskId, text }); }
}
FakeWorker.instances = [];

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-restart-'));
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

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const load = (rel) => import(pathToFileURL(path.join(dist, rel)).href);
const { LocalWhisperSTT } = await load('audio/LocalWhisperSTT.js');
const { LocalModelDownloadService } = await load('services/LocalModelDownloadService.js');
const gate = await load('utils/onnxThreadConfig.js');

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const slotsInUse = () => Number(/and (\d+)\/\d+ high-priority/.exec(gate.describeOnnxGate())[1]);
function tone(ms) {
  const n = Math.round((16000 * ms) / 1000);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 220 * i) / 16000)), i * 2);
  return buf;
}

let lws = null;
beforeEach(() => {
  FakeWorker.instances = [];
  gate.__resetOnnxGateForTests();
  LocalModelDownloadService.__resetForTests();
  lws = new LocalWhisperSTT('Xenova/whisper-tiny');
  lws.setChannel('mic');
  lws.setSampleRate(16000);
  lws.said = [];
  lws.on('transcript', (t) => { if (t.isFinal) lws.said.push(t.text); });
  lws.on('error', (e) => lws.said.push(`error: ${e.message}`));
});
afterEach(() => lws.stop()); // its timers would keep the test process alive

test('the next meeting starts while the last sentence is being transcribed: one worker, one slot, no old text', async () => {
  lws.start();
  await tick();
  const [first] = FakeWorker.instances;
  first.ready();
  lws.write(tone(2000));
  lws.stop();
  assert.equal(first.finals.length, 1, 'the last sentence is with the worker');
  assert.equal(first.askedToStop, false, 'which may finish it');

  lws.start();
  await tick();
  assert.equal(first.askedToStop, true, 'the old worker is stopped');
  assert.equal(FakeWorker.instances.length, 2);
  assert.equal(slotsInUse(), 1, 'and its slot is back');
  first.answers('Last words of the meeting before.');

  const second = FakeWorker.instances[1];
  second.ready();
  lws.write(tone(2000));
  lws.finalize();
  second.answers('First words of this one.');
  assert.deepEqual(lws.said, ['First words of this one.']);

  lws.stop();
  assert.equal(second.askedToStop, true);
  assert.equal(slotsInUse(), 0);
});

test('stopped and started while the model loads: nothing from the first meeting reaches the second', async () => {
  lws.start();
  await tick();
  const [first] = FakeWorker.instances;
  lws.write(tone(2000));
  lws.stop();
  lws.start();
  await tick();
  first.ready(); // its load ends now
  const second = FakeWorker.instances[1];
  second.ready();
  assert.equal(first.finals.length + second.finals.length, 0, 'the old speech is not transcribed any more');
  assert.equal(first.askedToStop, true);
  assert.equal(slotsInUse(), 1);
});

test('without a new meeting the last sentence still comes, then the worker goes', async () => {
  lws.start();
  await tick();
  const [first] = FakeWorker.instances;
  first.ready();
  lws.write(tone(2000));
  lws.stop();
  first.answers('Last words.');
  assert.deepEqual(lws.said, ['Last words.']);
  assert.equal(first.askedToStop, true);
  assert.equal(slotsInUse(), 0);
});

test('many quick restarts leave a slot for the next meeting', async () => {
  for (let i = 0; i < 6; i++) {
    lws.start();
    await tick();
    FakeWorker.instances.at(-1).ready();
    lws.write(tone(1500));
    lws.stop();
  }
  lws.start();
  await tick();
  assert.equal(FakeWorker.instances.length, 7, 'the seventh meeting got its worker at once');
  assert.equal(slotsInUse(), 1);
  assert.equal(FakeWorker.instances.filter((w) => !w.askedToStop).length, 1, 'and is the only one that runs');
});
