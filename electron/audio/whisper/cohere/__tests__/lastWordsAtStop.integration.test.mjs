// Real-model check that the last sentence spoken before Stop reaches the
// meeting: a real LocalWhisperSTT, its real worker thread and the real Cohere
// Transcribe model, driven through the calls endMeeting() makes.
//
// Skipped when the model is not on this computer. It is looked for where the
// app downloads it (<userData>/whisper-models/<model id>), or under
// COHERE_TEST_MODELS_DIR/<model id>, the same as integration.test.mjs. The
// app's own settings folder is never written to: the test runs on a temporary
// one that links to the models.
//
// What it shows that the stand-in-worker test
// (audio/__tests__/LocalSttLastWordsAtStop2026_12_16.test.mjs) cannot: how
// long the last pass really takes on this computer, that it is longer than
// the 250 ms the meeting used to wait, and that the text which arrives is the
// sentence that was spoken.
//
// Runs against dist-electron/. Run via: npm run build:electron && npm test

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { removeTreeWithLinks } from '../../../../services/__tests__/isolatedDistTree.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (...p) => path.resolve(__dirname, '../../../../../dist-electron/electron', ...p);
const built = fs.existsSync(dist('audio/whisper/whisperWorker.js')) && fs.existsSync(dist('audio/LocalWhisperSTT.js'));

// Electron's default userData folder, per platform (the test has no `app`).
function defaultAppUserDataDir() {
  const appName = 'natively';
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', appName);
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), appName);
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), appName);
}
const modelsDir = process.env.COHERE_TEST_MODELS_DIR || path.join(defaultAppUserDataDir(), 'whisper-models');

// A settings folder of the test's own whose whisper-models is the real one
// ('junction' so Windows needs no extra rights; ignored elsewhere).
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'last-words-real-'));
let linked = false;
try {
  if (fs.existsSync(modelsDir)) { fs.symlinkSync(modelsDir, path.join(userData, 'whisper-models'), 'junction'); linked = true; }
} catch { /* reported as a skip below */ }
// The link goes first: under Electron on Windows a recursive delete follows it
// and removes the person's downloaded models.
after(() => { try { removeTreeWithLinks(userData, ['whisper-models']); } catch { /* temp folder */ } });

const origLoad = Module._load;
Module._load = function patched(request) {
  if (request === 'electron') {
    return {
      app: { getPath: (k) => (k === 'userData' ? userData : os.tmpdir()), isReady: () => true },
      BrowserWindow: { getAllWindows: () => [] },
    };
  }
  return origLoad.apply(this, arguments);
};

const load = (rel) => import(pathToFileURL(dist(rel)).href);
const files = built ? await load('audio/whisper/cohere/modelFiles.js') : null;
const { LocalWhisperSTT } = built ? await load('audio/LocalWhisperSTT.js') : {};
const { waitForPendingWork } = built ? await load('audio/sttTailTiming.js') : {};
const gate = built ? await load('utils/onnxThreadConfig.js') : null;

// About ten seconds of speech with no pause between the two clips; the known
// phrase ("the quick brown fox...") is the end of it, the part Stop cuts into.
const OPENING_WAV = path.resolve(__dirname, '../../__tests__/fixtures/auto-detect-en.wav');
const KNOWN_PHRASE_WAV = path.resolve(__dirname, '../../nemotron/__tests__/fixtures/known-phrase-16k-mono.wav');
const words = (s) => s.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean);
const saysTheKnownPhrase = (text) => ['quick', 'brown', 'fox'].every((w) => words(text).includes(w));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The data chunk of a 16 kHz mono PCM16 wav, as the capture would deliver it. */
function pcm16(wavPath) {
  const buf = fs.readFileSync(wavPath);
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') return buf.subarray(offset + 8, offset + 8 + Math.min(size, buf.length - offset - 8));
    offset += 8 + size + (size % 2);
  }
  throw new Error(`${wavPath}: no data chunk`);
}

const live = [];
after(() => { for (const c of live) { try { c.stop(); } catch { /* already stopped */ } } });

/** A started channel with the model loaded, in the middle of a sentence about ten seconds long. */
async function midSentence(modelId) {
  gate.__resetOnnxGateForTests();
  const lws = new LocalWhisperSTT(modelId);
  live.push(lws);
  lws.setChannel('system');
  lws.setSampleRate(16000);
  lws.setRecognitionLanguage?.('english-us');
  const finals = [];
  const errors = [];
  lws.on('transcript', (t) => { if (t.isFinal) finals.push(t.text); });
  lws.on('error', (e) => errors.push(e));
  lws.start();
  for (const deadline = Date.now() + 120_000; Date.now() < deadline && !lws['workerReady'];) {
    assert.deepEqual(errors, [], 'the model loads');
    await sleep(100);
  }
  assert.equal(lws['workerReady'], true, 'the model is loaded');
  for (const wav of [OPENING_WAV, KNOWN_PHRASE_WAV]) {
    const pcm = pcm16(wav);
    for (let o = 0; o < pcm.length; o += 3200) lws.write(pcm.subarray(o, Math.min(pcm.length, o + 3200)));
  }
  assert.equal(lws['vad'].isInSpeech(), true, 'the end of it is still an open sentence when Stop is pressed');
  return { lws, finals, errors };
}

/** Waits until the channel's worker thread has gone, so the next load starts clean. */
async function gone(lws) {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline && lws['worker'];) await sleep(100);
  await sleep(300);
}

if (!built) {
  test('last sentence at Stop, real model', { skip: 'dist-electron is not built' }, () => {});
}

const MODELS = built ? [
  { name: 'Nano', id: files.COHERE_TRANSCRIBE_2_NANO_ID },
  { name: '2B', id: files.COHERE_TRANSCRIBE_2_ID },
] : [];

for (const model of MODELS) {
  const modelDir = path.join(modelsDir, ...model.id.split('/'));
  const skip = !linked ? `no models folder at ${modelsDir}`
    : !files.isCohereModelCached(modelDir, model.id) ? `${model.id} is not installed at ${modelDir}`
    : (!fs.existsSync(KNOWN_PHRASE_WAV) || !fs.existsSync(OPENING_WAV) ? 'a speech fixture is missing' : false);

  test(`Cohere Transcribe 2 ${model.name}: the sentence open at Stop is transcribed before the channel is stopped`, { skip, timeout: 300_000 }, async (t) => {
    // The fixed order: finalize(), wait while the channel has work on its way, stop().
    const fixed = await midSentence(model.id);
    fixed.lws.finalize();
    assert.equal(fixed.lws.hasPendingWork(), true);
    const startedAt = Date.now();
    const r = await waitForPendingWork([{ stt: fixed.lws, limitMs: fixed.lws.meetingEndWaitMs }]);
    const passMs = Date.now() - startedAt;
    assert.equal(r.timedOut, false, `the last pass took more than ${fixed.lws.meetingEndWaitMs} ms`);
    assert.ok(fixed.finals.length >= 1, 'the sentence arrived before the channel was stopped');
    assert.ok(saysTheKnownPhrase(fixed.finals.join(' ')), `it ends with what was said last: "${fixed.finals.join(' | ')}"`);
    fixed.lws.stop();
    await gone(fixed.lws);
    t.diagnostic(`${model.name}: the last pass took ${passMs} ms after Stop (the meeting used to wait 250 ms)`);

    // The old order on the same audio: 250 ms, then stop(). Only meaningful
    // on a computer where the pass takes clearly longer than that.
    if (passMs < 600) {
      t.diagnostic(`${model.name}: the pass is too quick here (${passMs} ms) to show the loss; old order not checked`);
      return;
    }
    const old = await midSentence(model.id);
    old.lws.finalize();
    await sleep(250);
    const savedWith = old.finals.join(' ');
    old.lws.stop();
    await sleep(Math.min(15_000, passMs * 2 + 1000));
    await gone(old.lws);
    assert.ok(!saysTheKnownPhrase(savedWith), `saved 250 ms after Stop, the meeting did not have what was said last: "${savedWith}"`);
    assert.ok(!saysTheKnownPhrase(old.finals.join(' ')), 'and it never arrived afterwards: the worker was ended with the pass in flight');
  });
}
