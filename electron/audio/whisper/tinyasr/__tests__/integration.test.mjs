// Real language packs through the real compiled worker
// (dist-electron/.../whisperWorker.js), over the messages LocalWhisperSTT sends.
//
// Skipped when a pack is not on this computer. It is looked for where the app
// downloads it (<userData>/whisper-models/<model id>), or under
// NATIVELY_TINYASR_MODELS_DIR/<model id>. Never downloads anything. Needs the native module (npm run build:native).
//
// Runs against dist-electron/. Run via: npm run build:electron && npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (...p) => path.resolve(__dirname, '../../../../../dist-electron/electron', ...p);
const fixtures = path.resolve(__dirname, '../../__tests__/fixtures');
const { isTinyAsrModelCached, tinyAsrModelDir } = await import(pathToFileURL(dist('audio/whisper/tinyasr/packs.js')).href);
const { resolveTinyAsrBinaryPath } = await import(pathToFileURL(dist('audio/whisper/tinyasr/tinyAsrEngine.js')).href);

// Electron's default userData folder, per platform (the test has no `app`).
function defaultAppUserDataDir() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'natively');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'natively');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'natively');
}
const cacheDir = process.env.NATIVELY_TINYASR_MODELS_DIR || path.join(defaultAppUserDataDir(), 'whisper-models');
const EN = 'TelegramMessenger/TinyASR/en-ru-uk';
const FR = 'TelegramMessenger/TinyASR/fr-de';
const missing = (id) => (!fs.existsSync(resolveTinyAsrBinaryPath()) ? 'the native module is not built' : isTinyAsrModelCached(tinyAsrModelDir(cacheDir, id), id) ? false : `${id} is not in ${cacheDir}`);

/** The data chunk of a 16 kHz mono PCM16 wav. */
function readWav(name) {
  const buf = fs.readFileSync(path.join(fixtures, name));
  let offset = 12;
  while (buf.toString('ascii', offset, offset + 4) !== 'data') offset += 8 + buf.readUInt32LE(offset + 4);
  const count = Math.floor(Math.min(buf.readUInt32LE(offset + 4), buf.length - offset - 8) / 2);
  return Float32Array.from({ length: count }, (_, i) => buf.readInt16LE(offset + 8 + i * 2) / 32768);
}

async function withWorker(modelId, use) {
  const worker = new Worker(dist('audio/whisper/whisperWorker.js'));
  const waiting = new Map();
  try {
    await new Promise((resolve, reject) => {
      worker.on('error', reject);
      let ready = 0;
      worker.on('message', (m) => {
        if (m.type === 'ready') { if (++ready === 2) resolve(); }
        else if (m.taskId) waiting.get(m.taskId)?.(m);
        else if (m.type === 'error') reject(new Error(m.message));
      });
      // Both at once, as at a meeting's start: the second joins the first one's model.
      for (const channelId of ['mic', 'system']) worker.postMessage({ type: 'init', modelId, cacheDir, sessionLayout: 'tinyasr', channelId });
    });
    let n = 0;
    await use((audio, language, streaming = false, channelId = 'mic') => new Promise((resolve) => {
      const taskId = `t${n++}`;
      waiting.set(taskId, resolve);
      worker.postMessage({ type: 'transcribe', taskId, audio, language, streaming, channelId });
    }));
  } finally {
    await worker.terminate();
  }
}

test('English: Auto Detect, a pinned language, an interim pass, silence, and finals before partials', { skip: missing(EN) }, async () => {
  const audio = readWav('auto-detect-en.wav');
  await withWorker(EN, async (transcribe) => {
    for (const language of ['auto', 'english-us']) {
      const m = await transcribe(audio, language);
      assert.equal(m.type, 'result');
      assert.match(m.text, /test of the local transcription system/i);
      assert.match(m.text, /quarterly budget/i);
    }
    const partial = await transcribe(audio.slice(0, 16000 * 2), 'auto', true);
    assert.equal(partial.type, 'partial');
    assert.match(partial.text, /^hello/i);
    assert.doesNotMatch(partial.text, /(\.\.\.|…)$/, 'the mark for cut audio is not shown');

    const silence = await transcribe(new Float32Array(16000 * 2), 'auto');
    assert.deepEqual([silence.type, silence.text], ['result', '']);

    // Posted together: the first runs, then the final, and the older partial is skipped.
    const order = [];
    const note = (name) => (m) => { order.push(name + (m.skipped ? ' skipped' : '')); };
    await Promise.all([
      transcribe(audio, 'auto').then(note('final 1')),
      transcribe(audio, 'auto', true).then(note('partial 1')),
      transcribe(audio, 'auto').then(note('final 2')),
    ]);
    assert.equal(order.indexOf('partial 1 skipped') >= 0, true, order.join(', '));
    assert.ok(order.indexOf('final 1') < order.indexOf('final 2'));

    // The other channel's final does not throw this one's interim pass away.
    const [mic, system] = await Promise.all([transcribe(audio, 'auto', true, 'mic'), transcribe(audio, 'auto', false, 'system')]);
    assert.deepEqual([mic.channelId, mic.skipped, system.channelId], ['mic', undefined, 'system']);
    assert.ok(mic.passMs > 0);
    assert.equal(mic.text.slice(0, 5), system.text.slice(0, 5));
  });
});

test('French is told from German by Auto Detect', { skip: missing(FR) }, async () => {
  await withWorker(FR, async (transcribe) => {
    const m = await transcribe(readWav('auto-detect-fr.wav'), 'auto');
    assert.match(m.text, /budget trimestriel/i);
  });
});
