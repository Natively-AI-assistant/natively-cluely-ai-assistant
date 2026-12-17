// Real-model check for two audio channels on ONE loaded Cohere Transcribe
// model: the real shared-worker registry (cohere/sharedWorker.ts) starting
// the real compiled worker (dist-electron/.../whisperWorker.js), driven over
// the worker's own messages the way two LocalWhisperSTT instances drive it.
//
// Skipped when the model is not on this computer. It is looked for where the
// app downloads it (<userData>/whisper-models/<model id>), or under
// COHERE_TEST_MODELS_DIR/<model id>, the same as integration.test.mjs.
//
// What it shows that the stand-in-worker test
// (audio/__tests__/CohereSharedWorker2026_12_16.test.mjs) cannot:
//   - the second channel really loads nothing (it is ready in a fraction of
//     the first channel's time, on one ONNX slot),
//   - two tasks with the same id, sent at once, come back to the right
//     channel with the right text,
//   - one channel leaving does not disturb the other, and the last one out
//     really ends the worker thread.
//
// Runs against dist-electron/. Run via: npm run build:electron && npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (...p) => path.resolve(__dirname, '../../../../../dist-electron/electron', ...p);
const workerPath = dist('audio/whisper/whisperWorker.js');
const built = fs.existsSync(workerPath) && fs.existsSync(dist('audio/whisper/cohere/sharedWorker.js'));
const load = (rel) => import(pathToFileURL(dist(rel)).href);
const shared = built ? await load('audio/whisper/cohere/sharedWorker.js') : null;
const files = built ? await load('audio/whisper/cohere/modelFiles.js') : null;
const gate = built ? await load('utils/onnxThreadConfig.js') : null;

// Electron's default userData folder, per platform (the test has no `app`).
function defaultAppUserDataDir() {
  const appName = 'natively';
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', appName);
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), appName);
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), appName);
}
const cacheDir = process.env.COHERE_TEST_MODELS_DIR || path.join(defaultAppUserDataDir(), 'whisper-models');

function readPcm16Mono(wavPath) {
  const buf = fs.readFileSync(wavPath);
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') {
      const count = Math.floor(Math.min(size, buf.length - offset - 8) / 2);
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = buf.readInt16LE(offset + 8 + i * 2) / 32768;
      return out;
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error(`${wavPath}: no data chunk`);
}

const KNOWN_PHRASE_WAV = path.resolve(__dirname, '../../nemotron/__tests__/fixtures/known-phrase-16k-mono.wav');
const words = (s) => s.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean);
const saysTheKnownPhrase = (text) => ['quick', 'brown', 'fox', 'lazy', 'dog'].every((w) => words(text).includes(w));

/** One channel on a worker, as LocalWhisperSTT is: it sees only messages that carry its channel id. */
function channelOn(worker, channelId) {
  const seen = [];
  const waiting = [];
  const handler = (m) => {
    if (m.channelId !== undefined && m.channelId !== channelId) return;
    seen.push(m);
    for (const w of [...waiting]) if (w.test(m)) { waiting.splice(waiting.indexOf(w), 1); w.resolve(m); }
  };
  worker.on('message', handler);
  return {
    seen,
    off: () => worker.off('message', handler),
    answerTo: (taskId) => new Promise((resolve) => {
      const hit = seen.find((m) => m.taskId === taskId);
      if (hit) resolve(hit); else waiting.push({ test: (m) => m.taskId === taskId, resolve });
    }),
    send: (taskId, pcm, streaming, language = 'english-us') => {
      const audio = pcm.slice();
      worker.postMessage({ type: 'transcribe', taskId, audio, language, streaming, nemotronReset: false, channelId }, [audio.buffer]);
    },
  };
}

if (!built) {
  test('Cohere Transcribe shared worker, real model', { skip: 'dist-electron is not built' }, () => {});
}

const MODELS = built ? [
  { name: 'Nano', id: files.COHERE_TRANSCRIBE_2_NANO_ID },
  { name: '2B', id: files.COHERE_TRANSCRIBE_2_ID },
] : [];

for (const model of MODELS) {
  const modelDir = path.join(cacheDir, ...model.id.split('/'));
  const skip = !files.isCohereModelCached(modelDir, model.id)
    ? `${model.id} is not installed at ${modelDir}`
    : (!fs.existsSync(KNOWN_PHRASE_WAV) ? 'the known-phrase fixture is missing' : false);

  test(`Cohere Transcribe 2 ${model.name}: two channels on one loaded model`, { skip, timeout: 240_000 }, async () => {
    shared.__resetSharedCohereWorkerForTests(model.id);
    gate.__resetOnnxGateForTests();
    const phrase = readPcm16Mono(KNOWN_PHRASE_WAV);
    const silence = new Float32Array(16000 * 3);

    // The microphone starts the worker; system audio joins it.
    const t0 = Date.now();
    const mic = await shared.acquireSharedCohereWorker(model.id, 'mic', ['cpu'], cacheDir, workerPath);
    const loadMs = Date.now() - t0;
    assert.equal(shared.isSharedCohereWorkerRunning(model.id), true);
    const t1 = Date.now();
    const system = await shared.acquireSharedCohereWorker(model.id, 'system', ['cpu'], cacheDir, workerPath);
    const joinMs = Date.now() - t1;
    assert.strictEqual(system.worker, mic.worker, 'one worker for both channels');
    assert.ok(joinMs < Math.max(250, loadMs / 3), `the second channel loaded a model of its own? load ${loadMs} ms, join ${joinMs} ms`);
    let exited = null;
    mic.worker.on('exit', (code) => { exited = code; });

    const micCh = channelOn(mic.worker, 'mic');
    const sysCh = channelOn(mic.worker, 'system');

    // Same task id on both channels, sent together. Speech on one, silence on the other.
    micCh.send('t1', phrase, false);
    sysCh.send('t1', silence, false);
    const [micT1, sysT1] = await Promise.all([micCh.answerTo('t1'), sysCh.answerTo('t1')]);
    assert.equal(micT1.type, 'result');
    assert.ok(saysTheKnownPhrase(micT1.text), `mic: "${micT1.text}"`);
    assert.equal(sysT1.type, 'result');
    assert.equal(sysT1.text, '', `system heard silence and must not get the microphone's text: "${sysT1.text}"`);

    // The other way round, so neither result is an accident of order.
    micCh.send('t2', silence, false);
    sysCh.send('t2', phrase, false);
    const [micT2, sysT2] = await Promise.all([micCh.answerTo('t2'), sysCh.answerTo('t2')]);
    assert.equal(micT2.text, '');
    assert.ok(saysTheKnownPhrase(sysT2.text), `system: "${sysT2.text}"`);

    // One queue for both: an interim pass of each channel waits its turn, and
    // a final from either goes ahead of a waiting interim. Nothing is dropped
    // because the OTHER channel sent something.
    micCh.send('s3', phrase, true);   // starts running
    sysCh.send('s3', phrase, true);   // waits
    micCh.send('t4', phrase, false);  // goes ahead of system's waiting interim
    const order = [];
    const done = (ch, name, id) => ch.answerTo(id).then((m) => { order.push(name); return m; });
    const [micS3, sysS3, micT4] = await Promise.all([done(micCh, 'mic s3', 's3'), done(sysCh, 'system s3', 's3'), done(micCh, 'mic t4', 't4')]);
    assert.equal(micS3.type, 'partial');
    assert.equal(sysS3.type, 'partial');
    assert.notEqual(sysS3.skipped, true, 'BUG: the microphone\'s final threw away system audio\'s interim pass');
    assert.ok(saysTheKnownPhrase(sysS3.text), `system interim: "${sysS3.text}"`);
    assert.ok(saysTheKnownPhrase(micT4.text));
    assert.deepEqual(order, ['mic s3', 'mic t4', 'system s3'], 'one pass at a time, finals first');

    // The microphone stops. System audio is untouched.
    micCh.off();
    mic.release();
    assert.equal(shared.isSharedCohereWorkerRunning(model.id), true, 'the worker stays for the other channel');
    sysCh.send('t5', phrase, false);
    assert.ok(saysTheKnownPhrase((await sysCh.answerTo('t5')).text));
    assert.equal(exited, null);

    // A channel can still join the worker that lost one (the registry's own listener is intact).
    const again = await shared.acquireSharedCohereWorker(model.id, 'mic', ['cpu'], cacheDir, workerPath);
    assert.strictEqual(again.worker, mic.worker);
    const againCh = channelOn(again.worker, 'mic');
    againCh.send('t1', phrase, false);
    assert.ok(saysTheKnownPhrase((await againCh.answerTo('t1')).text));

    // Last ones out: the worker is asked to exit and does.
    againCh.off();
    sysCh.off();
    again.release();
    system.release();
    assert.equal(shared.isSharedCohereWorkerRunning(model.id), false);
    for (let i = 0; i < 100 && exited === null; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(exited, 0, 'the worker thread ended on its own, with a clean exit');
  });
}

// The copy kept for a minute after a meeting (ModelPreloader.meetingEnded):
// a hold with no channel open. What makes the quick restart instant is that
// the worker still has the model when every channel has closed, so this is
// run against the real worker and the real model, once for each. The 2B model
// goes through the same lines; it costs 2 GB more to load, so it is the one to
// leave out (--test-name-pattern) when memory is short.
for (const held of [
  { name: 'Nano', id: built ? files.COHERE_TRANSCRIBE_2_NANO_ID : '' },
  { name: '2B', id: built ? files.COHERE_TRANSCRIBE_2_ID : '' },
]) {
  const id = held.id;
  const label = held.name === 'Nano' ? 'Cohere Transcribe 2 Nano' : 'Cohere Transcribe 2 (2B)';
  const modelDir = built ? path.join(cacheDir, ...id.split('/')) : '';
  const skip = !built
    ? 'dist-electron is not built'
    : (!files.isCohereModelCached(modelDir, id)
      ? `${id} is not installed at ${modelDir}`
      : (!fs.existsSync(KNOWN_PHRASE_WAV) ? 'the known-phrase fixture is missing' : false));

  test(`${label}: held with no channel open, the model stays loaded for the next meeting`, { skip, timeout: 240_000 }, async () => {
    shared.__resetSharedCohereWorkerForTests(id);
    gate.__resetOnnxGateForTests();
    const phrase = readPcm16Mono(KNOWN_PHRASE_WAV);

    // A meeting: both channels on the worker.
    const t0 = Date.now();
    const mic = await shared.acquireSharedCohereWorker(id, 'mic', ['cpu'], cacheDir, workerPath);
    const loadMs = Date.now() - t0;
    const system = await shared.acquireSharedCohereWorker(id, 'system', ['cpu'], cacheDir, workerPath);
    let exited = null;
    mic.worker.on('exit', (code) => { exited = code; });

    // Stop: the hold is taken, then both channels leave.
    const letGo = shared.retainSharedCohereWorker(id);
    assert.equal(typeof letGo, 'function');
    mic.release();
    system.release();
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(shared.isSharedCohereWorkerRunning(id), true, 'kept with no channel open');
    assert.equal(exited, null);

    // The next meeting inside the minute joins the loaded model and is heard.
    const t1 = Date.now();
    const mic2 = await shared.acquireSharedCohereWorker(id, 'mic', ['cpu'], cacheDir, workerPath);
    const joinMs = Date.now() - t1;
    assert.strictEqual(mic2.worker, mic.worker);
    assert.ok(joinMs < Math.max(250, loadMs / 3), `the model was loaded again? first load ${loadMs} ms, this join ${joinMs} ms`);
    const ch = channelOn(mic2.worker, 'mic');
    ch.send('t1', phrase, false);
    assert.ok(saysTheKnownPhrase((await ch.answerTo('t1')).text));
    console.log(`[held-with-no-channel ${held.name}] first load ${loadMs} ms, join after every channel had closed ${joinMs} ms`);

    // That meeting ends and the minute runs out: the worker goes.
    ch.off();
    mic2.release();
    assert.equal(shared.isSharedCohereWorkerRunning(id), true, 'still held');
    letGo();
    assert.equal(shared.isSharedCohereWorkerRunning(id), false);
    for (let i = 0; i < 100 && exited === null; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(exited, 0, 'the worker thread ended on its own, with a clean exit');
  });
}
