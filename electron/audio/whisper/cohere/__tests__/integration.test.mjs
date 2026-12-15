// Real-model check for Cohere Transcribe 2 and Transcribe 2 Nano.
//
// Skipped when the model is not on this computer. It is looked for where the
// app downloads it (<userData>/whisper-models/<model id>), or under
// COHERE_TEST_MODELS_DIR/<model id>.
//
// Two parts:
//
//   1. A sentence from this repo's own fixtures, and silence.
//   2. Cohere's reference set, when COHERE_TEST_REFERENCE_DIR points at a
//      folder holding the two `tests/samples.json` files and their audio:
//
//        <dir>/nano/samples.json   from CohereLabs/cohere-transcribe-2.0-nano
//        <dir>/2b/samples.json     from CohereLabs/cohere-transcribe-2.0
//        <dir>/audio/*.wav         the 28 clips both files name (16 kHz mono)
//
//      The audio is not in this repo (28 FLEURS clips, 16 MB). The limits below
//      are what the pinned files measured on 2026-12-16 (see modelFiles.ts),
//      with room for a different CPU's rounding: Nano 0.91% of words differing
//      from Cohere's reference output, the 2B model 0.55%.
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
const built = fs.existsSync(dist('audio/whisper/cohere/cohereTranscribeEngine.js'));
const { CohereTranscribeEngine } = built
  ? await import(pathToFileURL(dist('audio/whisper/cohere/cohereTranscribeEngine.js')).href)
  : { CohereTranscribeEngine: null };
const { COHERE_TRANSCRIBE_2_ID, COHERE_TRANSCRIBE_2_NANO_ID, isCohereModelCached } = built
  ? await import(pathToFileURL(dist('audio/whisper/cohere/modelFiles.js')).href)
  : {};

// Electron's default userData folder, per platform (the test has no `app`).
function defaultAppUserDataDir() {
  const appName = 'natively';
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', appName);
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), appName);
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), appName);
}

function modelDirFor(modelId) {
  const root = process.env.COHERE_TEST_MODELS_DIR || path.join(defaultAppUserDataDir(), 'whisper-models');
  return path.join(root, ...modelId.split('/'));
}

/** PCM16 mono WAV -> Float32, walking the chunks to the real `data` one. */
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

const normalise = (s) => s.toLowerCase().normalize('NFKC').replace(/[\p{P}\p{S}]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Edit distance between two transcripts, in words, or characters where words are not spaced. */
function differingUnits(reference, text, byCharacter) {
  const units = (s) => (byCharacter ? [...normalise(s).replace(/ /g, '')] : normalise(s).split(' '));
  const a = units(reference);
  const b = units(text);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return { differing: prev[b.length], total: a.length };
}

const KNOWN_PHRASE_WAV = path.resolve(__dirname, '../../nemotron/__tests__/fixtures/known-phrase-16k-mono.wav');
const KNOWN_PHRASE = 'the quick brown fox jumps over the lazy dog';
const REFERENCE_DIR = process.env.COHERE_TEST_REFERENCE_DIR || '';

const MODELS = built ? [
  { name: 'Nano', id: COHERE_TRANSCRIBE_2_NANO_ID, reference: 'nano', maxDifferingShare: 0.02 },
  { name: '2B', id: COHERE_TRANSCRIBE_2_ID, reference: '2b', maxDifferingShare: 0.015 },
] : [];

if (!built) {
  test('Cohere Transcribe real-model check', { skip: 'dist-electron is not built' }, () => {});
}

for (const model of MODELS) {
  const modelDir = modelDirFor(model.id);
  const installed = isCohereModelCached(modelDir, model.id);
  const skipModel = installed ? false : `${model.id} is not installed at ${modelDir}`;
  let enginePromise = null;
  const engine = () => (enginePromise ??= CohereTranscribeEngine.create(modelDir, model.id));

  test(`Cohere Transcribe 2 ${model.name}: transcribes a known sentence`, { skip: skipModel || !fs.existsSync(KNOWN_PHRASE_WAV) }, async () => {
    const e = await engine();
    const pcm = readPcm16Mono(KNOWN_PHRASE_WAV);
    for (const language of ['en', null]) {
      const { text } = await e.transcribe(pcm, language);
      const { differing } = differingUnits(KNOWN_PHRASE, text, false);
      assert.ok(differing <= 1, `${language ?? 'auto'}: "${text}"`);
    }
  });

  test(`Cohere Transcribe 2 ${model.name}: silence and clips too short to hold speech give no text`, { skip: skipModel }, async () => {
    const e = await engine();
    assert.equal((await e.transcribe(new Float32Array(16000 * 3), 'en')).text, '');
    assert.equal((await e.transcribe(new Float32Array(16000 * 3), null)).text, '');
    assert.equal((await e.transcribe(new Float32Array(800), 'en')).text, '');
    assert.equal((await e.transcribe(new Float32Array(0), null)).text, '');
  });

  const samplesPath = path.join(REFERENCE_DIR, model.reference, 'samples.json');
  const skipReference = skipModel || (REFERENCE_DIR && fs.existsSync(samplesPath) ? false : 'COHERE_TEST_REFERENCE_DIR is not set');

  test(`Cohere Transcribe 2 ${model.name}: matches Cohere's reference transcripts in all 14 languages`, { skip: skipReference }, async () => {
    const e = await engine();
    const { samples } = JSON.parse(fs.readFileSync(samplesPath, 'utf8'));
    assert.equal(samples.length, 28);
    let differing = 0;
    let total = 0;
    const wrongLanguage = [];
    for (const sample of samples) {
      const pcm = readPcm16Mono(path.join(REFERENCE_DIR, 'audio', path.basename(sample.audio)));
      const byCharacter = ['ja', 'ko', 'zh'].includes(sample.language);
      const reference = sample.outputs.verbatim.transcript;
      const set = await e.transcribe(pcm, sample.language);
      const d = differingUnits(reference, set.text, byCharacter);
      differing += d.differing;
      total += d.total;
      // Auto: every clip here is over 4 s, so the model names the language.
      const auto = await e.transcribe(pcm, null);
      if (e.autoLanguage !== sample.language) wrongLanguage.push(`${sample.language} heard as ${e.autoLanguage}`);
      const dAuto = differingUnits(reference, auto.text, byCharacter);
      assert.ok(dAuto.differing <= Math.max(3, 0.15 * dAuto.total), `${sample.language} in auto: "${auto.text}"`);
    }
    assert.deepEqual(wrongLanguage, []);
    assert.ok(differing / total <= model.maxDifferingShare,
      `${(100 * differing / total).toFixed(2)}% of ${total} words differ from the reference (limit ${100 * model.maxDifferingShare}%)`);
  });

  test(`Cohere Transcribe 2 ${model.name}: after a long clip, a short clip in auto keeps its language`, { skip: skipReference }, async () => {
    const e = await CohereTranscribeEngine.create(modelDir, model.id, (await engine()).getSharedResources());
    const { samples } = JSON.parse(fs.readFileSync(samplesPath, 'utf8'));
    const spanish = samples.find((s) => s.language === 'es');
    const pcm = readPcm16Mono(path.join(REFERENCE_DIR, 'audio', path.basename(spanish.audio)));
    assert.equal(e.autoLanguage, null);
    await e.transcribe(pcm, null);
    assert.equal(e.autoLanguage, 'es');
    // Two seconds: under the length the model detects reliably at.
    const short = await e.transcribe(pcm.subarray(0, 32000), null);
    assert.equal(e.autoLanguage, 'es');
    assert.ok(/^[\p{Script=Latin}\p{P}\p{Zs}\d]+$/u.test(short.text), `"${short.text}"`);
    // Silence names a language too; it must not replace the one heard.
    await e.transcribe(new Float32Array(16000 * 5), null);
    assert.equal(e.autoLanguage, 'es');
    // A set language ends auto mode's memory.
    await e.transcribe(pcm.subarray(0, 32000), 'es');
    assert.equal(e.autoLanguage, null);
  });
}
