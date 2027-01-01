// TinyASR: everything that can be checked without a language pack on disk. The
// real-model check is integration.test.mjs.
//
// Nothing here depends on the operating system running the test. The checks that
// call the native module are skipped where it has not been built
// (npm run build:native).
//
// Runs against dist-electron/. Run via: npm run build:electron && npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (...p) => path.resolve(__dirname, '../../../../../dist-electron/electron', ...p);
const load = (rel) => import(pathToFileURL(dist(rel)).href);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny asr é-'));
test.after(() => fs.rmSync(userData, { recursive: true, force: true }));
const workers = [];
class FakeWorker extends EventEmitter {
  constructor() { super(); this.posted = []; workers.push(this); }
  postMessage(msg) { this.posted.push(msg); }
  terminate() { return Promise.resolve(1); }
}
const origLoad = Module._load;
Module._load = function patched(request, _p, _m) {
  if (request === 'electron') return { app: { getPath: () => userData, isReady: () => true } };
  if (request === 'worker_threads') return { ...origLoad.apply(this, arguments), Worker: FakeWorker };
  return origLoad.apply(this, arguments);
};

const {
  isTinyAsrModelCached, resolveTinyAsrLanguage, tinyAsrFiles, tinyAsrInstalledPath, tinyAsrModelDir,
  TINYASR_LID_FILE, TINYASR_MEMORY_MARGIN_GB, TINYASR_PACKS, TINYASR_REVISION, TINYASR_VAD_FILE,
} = await load('audio/whisper/tinyasr/packs.js');
const { TinyAsrEngine, acceptsTinyAsrLanguage, joinTinyAsrWords, resolveTinyAsrBinaryPath } = await load('audio/whisper/tinyasr/tinyAsrEngine.js');
const { installTinyAsrFiles } = await load('audio/whisper/tinyasr/install.js');
const { modelPreloader } = await load('audio/whisper/modelPreloader.js');
const { MODEL_CATALOG, getModelsDir, getResumableDownloadFiles, isModelCached, deleteModel } = await load('audio/whisper/modelManager.js');
const { getLocalModelLanguageSupport, isEnglishOnlyLocalModel } = await load('audio/whisper/modelLanguageSupport.js');
const { buildWorkerInitMessage } = await load('audio/whisper/inferenceConfig.js');
const { classifyLocalModelLoadFailure } = await load('audio/whisper/loadFailure.js');
const { speechModelAbout } = await load('audio/whisper/speechModelAbout.js');
const { RECOGNITION_LANGUAGES } = await load('config/languages.js');
const { LocalWhisperSTT } = await load('audio/LocalWhisperSTT.js');
const { VadProcessor } = await load('audio/whisper/vadProcessor.js');
const { DARWIN_TUNING } = await load('audio/whisper/localSttTuning.js');
const { acquireOnnxSlot, getMinFreeGBForModelSize } = await load('utils/onnxThreadConfig.js');

const EN = 'TelegramMessenger/TinyASR/en-ru-uk';
const JA = 'TelegramMessenger/TinyASR/ja';
const NORDIC = 'TelegramMessenger/TinyASR/nl-sv-no-da-is-af';
const binary = resolveTinyAsrBinaryPath();
const notBuilt = fs.existsSync(binary) ? false : `${binary} is not built`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The pack's files at their real sizes, without real content (sparse where the disk can). */
function layOut(dir, pack) {
  for (const f of tinyAsrFiles(pack)) {
    const p = tinyAsrInstalledPath(dir, f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '');
    fs.truncateSync(p, f.unpackedBytes);
  }
}

// ── The pack table ──────────────────────────────────────────────────────────

test('every pack is in the catalog once, and every language of a pack is one the app offers', () => {
  const rows = MODEL_CATALOG.filter((m) => m.sessionLayout === 'tinyasr');
  assert.deepEqual(rows.map((m) => m.id), TINYASR_PACKS.map((p) => p.id));
  assert.equal(new Set(rows.map((m) => m.id)).size, rows.length);
  const offered = new Set(Object.values(RECOGNITION_LANGUAGES).map((l) => l.iso639));
  for (const p of TINYASR_PACKS) {
    assert.match(p.name, /^TinyASR /, 'the panel groups by this name');
    assert.ok(p.languages.length > 0);
    // The library's own codes; the file name lists every language the pack knows.
    const known = p.id.split('/').at(-1).split('-');
    for (const l of p.languages) {
      assert.ok(offered.has(l), `${p.id}: ${l} is not an app language`);
      assert.ok(known.includes(l), `${p.id}: ${l} is not in this pack`);
    }
  }
  assert.match(TINYASR_REVISION, /^[0-9a-f]{40}$/, 'pinned to a commit, not a branch');
});

test('only a pack with something to detect downloads the language identifier', () => {
  for (const p of TINYASR_PACKS) {
    const files = tinyAsrFiles(p);
    assert.ok(files.includes(TINYASR_VAD_FILE));
    assert.equal(files.includes(TINYASR_LID_FILE), p.languages.length > 1, p.id);
  }
});

test('the picker gets the languages of the pack and Auto Detect, and no accent', () => {
  for (const p of TINYASR_PACKS) {
    const s = getLocalModelLanguageSupport(p.id);
    assert.equal(s.languageSelectable, true);
    assert.equal(s.accentSelectable, false);
    assert.ok(s.allowedLanguageKeys.includes('auto'));
    const isos = new Set(s.allowedLanguageKeys.filter((k) => k !== 'auto').map((k) => RECOGNITION_LANGUAGES[k].iso639));
    assert.deepEqual([...isos].sort(), [...p.languages].sort(), p.id);
    assert.equal(isEnglishOnlyLocalModel(p.id), false);
  }
});

test('a recognition language: settings key, tag or code; auto; and one the pack does not have', () => {
  assert.equal(resolveTinyAsrLanguage(EN, 'english-uk'), 'en');
  assert.equal(resolveTinyAsrLanguage(EN, 'russian'), 'ru');
  assert.equal(resolveTinyAsrLanguage(EN, 'uk-UA'), 'uk');
  for (const auto of ['auto', '', null, undefined]) assert.equal(resolveTinyAsrLanguage(EN, auto), null);
  assert.equal(resolveTinyAsrLanguage(EN, 'french'), undefined);
  assert.equal(resolveTinyAsrLanguage('Xenova/whisper-small', 'english-us'), undefined);
});

// ── On disk ─────────────────────────────────────────────────────────────────

test('installed means every file at its exact size; deleting one pack leaves the others', () => {
  const cache = getModelsDir();
  const [en, ja] = [EN, JA].map((id) => TINYASR_PACKS.find((p) => p.id === id));
  layOut(tinyAsrModelDir(cache, EN), en);
  layOut(tinyAsrModelDir(cache, JA), ja);
  assert.equal(isModelCached(EN), true);
  assert.equal(isModelCached(JA), true);

  const lid = tinyAsrInstalledPath(tinyAsrModelDir(cache, EN), TINYASR_LID_FILE);
  fs.truncateSync(lid, TINYASR_LID_FILE.unpackedBytes - 1);
  assert.equal(isTinyAsrModelCached(tinyAsrModelDir(cache, EN), EN), false, 'a short file');
  fs.rmSync(lid);
  assert.equal(isModelCached(EN), false, 'a missing file');

  deleteModel(EN);
  assert.equal(fs.existsSync(tinyAsrModelDir(cache, EN)), false);
  assert.equal(isModelCached(JA), true);
  assert.deepEqual(getResumableDownloadFiles(EN), [], 'transformers.js downloads nothing for it');
});

test('the worker is told to use the TinyASR engine on the CPU, on every platform', () => {
  const init = buildWorkerInitMessage(EN);
  assert.equal(init.sessionLayout, 'tinyasr');
  assert.deepEqual(init.executionProviders, ['cpu']);
  assert.equal(speechModelAbout(EN, () => init).runtime, 'native');
});

// ── The engine ──────────────────────────────────────────────────────────────

test('words are joined the way each language is written, and the mark for cut audio is left out', () => {
  const w = (text, join) => ({ text, ...(join ? { join } : {}) });
  assert.equal(joinTinyAsrWords([w('How'), w('are'), w('you?')]), 'How are you?');
  assert.equal(joinTinyAsrWords([w('前の'), w('会社', true), w('で', true)]), '前の会社で');
  assert.equal(joinTinyAsrWords([w('Tell'), w('me'), w('about...')]), 'Tell me about');
  assert.equal(joinTinyAsrWords([w('Tell'), w('me…')]), 'Tell me');
  assert.equal(joinTinyAsrWords([w('Wait...'), w('what?')]), 'Wait... what?', 'only at the end');
  assert.equal(joinTinyAsrWords([w('...')]), '');
  assert.equal(joinTinyAsrWords([]), '');
});

test('Auto Detect: the first final decides, later ones need to be sure, short ones surer', () => {
  assert.equal(acceptsTinyAsrLanguage(0.2, 8000, false), true);
  assert.equal(acceptsTinyAsrLanguage(0.6, 16000, true), false);
  assert.equal(acceptsTinyAsrLanguage(0.85, 16000, true), true);
  assert.equal(acceptsTinyAsrLanguage(0.6, 48000, true), true);
  assert.equal(acceptsTinyAsrLanguage(0.4, 48000, true), false);
});

/** Stands in for the native class: notes what is asked of it. */
function fakeNative(guesses = [], lost = false) {
  const calls = [];
  return Object.assign(class {
    constructor(...files) { calls.push(['load', ...files.map((f) => path.basename(f))]); }
    loadLanguageId(file) { calls.push(['loadLanguageId', path.basename(file)]); }
    detectLanguage(_audio, candidates) { calls.push(['detect', candidates.join()]); return guesses.shift() ?? null; }
    transcribe(_audio, language, beam) { calls.push(['transcribe', language, beam]); return [{ text: 'word', join: false }]; }
    transcribeLive(channel, _audio, from, language) { calls.push(['live', channel, from, language]); return lost ? null : [{ text: 'live', join: false }]; }
    endLive(channel) { calls.push(['endLive', channel]); }
  }, { calls });
}
const guess = (language, probability) => ({ language, probability });
const clip = new Float32Array(16000 * 3);

test('the language identifier is loaded only when Auto Detect needs it', () => {
  const Native = fakeNative([guess('ru', 0.9)]);
  const engine = TinyAsrEngine.create('/models', EN, Native);
  engine.transcribe(clip, 'uk', { channel: 'mic' });
  engine.transcribe(clip, 'uk', { channel: 'mic', partial: true });
  assert.deepEqual(Native.calls, [['load', 'en-ru-uk.tzf', 'silero_vad.onnx'], ['endLive', 'mic'], ['transcribe', 'uk', 4], ['live', 'mic', 0, 'uk']]);
  assert.equal(engine.transcribe(clip, null, { channel: 'mic' }).language, 'ru');
  assert.deepEqual(Native.calls.slice(4), [['loadLanguageId', 'tinylid.bin'], ['detect', 'en,ru,uk'], ['endLive', 'mic'], ['transcribe', 'ru', 4]]);

  const One = fakeNative();
  assert.equal(TinyAsrEngine.create('/models', JA, One).transcribe(clip, null, { channel: 'mic' }).language, 'ja');
  assert.ok(!One.calls.some(([name]) => /detect|LanguageId/.test(name)), 'a pack with one language has nothing to detect');
});

test('live text streams with the packs that can, and reads the segment again with the others', () => {
  const Ja = fakeNative();
  const ja = TinyAsrEngine.create('/models', JA, Ja);
  assert.equal(ja.transcribe(clip, null, { channel: 'mic', partial: true }).text, 'word');
  assert.deepEqual(Ja.calls.slice(1), [['transcribe', 'ja', 1]]);

  const En = fakeNative();
  const en = TinyAsrEngine.create('/models', EN, En);
  assert.equal(en.transcribe(clip, 'en', { channel: 'mic', partial: true }).text, 'live');
  assert.equal(en.transcribe(clip, 'en', { channel: 'mic' }).text, 'word', 'a final reads the whole segment');
  en.forgetChannel('mic');
  assert.deepEqual(En.calls.at(-1), ['endLive', 'mic']);
});

test('a pass says from where the next one may start: not before the language is known, nor when it lost its place', () => {
  const partial = { channel: 'mic', partial: true };
  const Native = fakeNative([guess('ru', 0.4), guess('ru', 0.9)]);
  const engine = TinyAsrEngine.create('/models', EN, Native);
  assert.equal(engine.transcribe(clip, null, partial).heard, 0, 'unsure: the whole segment again');
  assert.deepEqual(engine.transcribe(clip, null, partial), { text: 'live', language: 'ru', heard: clip.length });
  assert.equal(engine.transcribe(clip, null, { ...partial, from: clip.length }).heard, 2 * clip.length);
  assert.deepEqual(Native.calls.at(-1), ['live', 'mic', clip.length, 'ru']);
  assert.equal(engine.transcribe(clip, null, { channel: 'system', partial: true, from: 480 }).heard, 0, 'no language to go on with');
  assert.equal(engine.transcribe(clip, 'uk', partial).heard, clip.length, 'a chosen language is known');

  const Lost = fakeNative([], true);
  const other = TinyAsrEngine.create('/models', EN, Lost);
  assert.deepEqual(other.transcribe(clip, 'en', { ...partial, from: 480 }), { text: '', language: 'en', heard: 0 });
  assert.ok(!Lost.calls.some(([name]) => name === 'transcribe'), 'a piece of a segment is never read as a whole one');
});

test('the host sends only what the pack has not read, and all of a new segment', () => {
  const stt = new LocalWhisperSTT(EN);
  const sent = [];
  let id = 1, length = 16000;
  stt['vad'] = {
    isInSpeech: () => true, currentSegmentId: () => id,
    peekOpenSegment: (from) => ({ samples: new Float32Array(length - from), durationMs: length / 16 }),
  };
  stt['worker'] = Object.assign(new EventEmitter(), { postMessage: (m) => sent.push(m) });
  stt['isActive'] = stt['workerReady'] = true;
  stt['attachWorkerListeners']();
  const tick = (heard) => {
    stt['streamingTick']();
    const m = sent.at(-1);
    stt['worker'].emit('message', { type: 'partial', taskId: m.taskId, channelId: m.channelId, text: 'word', heard });
    return [m.from, m.audio.length];
  };
  try {
    assert.deepEqual(tick(0), [0, 16000], 'Auto Detect unsure');
    assert.deepEqual(tick(16000), [0, 16000]);
    length = 24000;
    assert.deepEqual(tick(24000), [16000, 8000]);
    id = 2;
    assert.deepEqual(tick(undefined), [0, 24000], 'the next segment');
    assert.deepEqual(tick(undefined), [0, 24000], 'a model that does not say how much it has read');
  } finally {
    stt['isActive'] = false;
    stt['worker'] = null;
    stt['stopStreamingLoop']();
  }
});

test('the open segment can be read from any sample on', () => {
  const vad = new VadProcessor(DARWIN_TUNING.vad);
  const sound = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 5) / 2);
  vad.push(sound);
  const whole = vad.peekOpenSegment();
  for (const from of [0, 480, 700, 4800, 9999]) {
    const part = vad.peekOpenSegment(from);
    assert.deepEqual([...part.samples], [...whole.samples.slice(from)], String(from));
    assert.equal(part.durationMs, whole.durationMs);
  }
});

test('Auto Detect keeps a language per channel, and asks again only while it is unsure', () => {
  const Native = fakeNative([guess('ru', 0.4), guess('ru', 0.9), guess('ru', 0.9), guess('en', 0.9)]);
  const engine = TinyAsrEngine.create('/models', EN, Native);
  const detections = () => Native.calls.filter(([name]) => name === 'detect').length;
  const partial = { channel: 'system', partial: true };
  engine.transcribe(clip, null, partial);
  engine.transcribe(clip, null, partial);
  assert.equal(detections(), 2, 'unsure the first time');
  assert.equal(engine.transcribe(clip, null, partial).language, 'ru');
  assert.equal(detections(), 2, 'sure now');
  engine.transcribe(clip, null, { channel: 'system' });
  assert.equal(detections(), 3, 'a final always checks');
  assert.equal(engine.transcribe(clip, null, { channel: 'mic' }).language, 'en');
  assert.deepEqual([engine.autoLanguage('system'), engine.autoLanguage('mic')], ['ru', 'en']);
  engine.forgetChannel('mic');
  assert.deepEqual([engine.autoLanguage('system'), engine.autoLanguage('mic')], ['ru', null]);
});

test('every file has the hash it is published with, and no two are the same', () => {
  const files = new Map(TINYASR_PACKS.flatMap(tinyAsrFiles).map((f) => [f.path, f.sha256]));
  assert.equal(files.size, TINYASR_PACKS.length + 2);
  for (const [file, hash] of files) assert.match(hash, /^[0-9a-f]{64}$/, file);
  assert.equal(new Set(files.values()).size, files.size);
});

test('the native module is found from the worker, in development and unpacked in the packaged app', () => {
  const root = path.resolve('/apps/Natively é/resources');
  const whisper = ['dist-electron', 'electron', 'audio', 'whisper'];
  for (const [base, home] of [['repo', 'repo'], ['app.asar', 'app.asar.unpacked'], ['app.asar.unpacked', 'app.asar.unpacked']]) {
    const folder = path.join(root, home, 'native-module');
    const exists = (p) => path.dirname(p) === folder;
    for (const from of [whisper, [...whisper, 'tinyasr']]) {
      assert.equal(path.dirname(resolveTinyAsrBinaryPath(path.join(root, base, ...from), exists)), folder, `${base} ${from.at(-1)}`);
    }
  }
});

test('a pack is unpacked once, the gzipped files go, and a stopped or damaged install is finished later', async () => {
  const dir = tinyAsrModelDir(path.join(userData, 'install é'), JA);
  const good = (f) => zlib.gzipSync(Buffer.alloc(f.unpackedBytes), { level: 1 });
  const files = tinyAsrFiles(TINYASR_PACKS.find((p) => p.id === JA)).map((f) => ({ ...f, sha256: createHash('sha256').update(good(f)).digest('hex') }));
  const gz = (f) => path.join(dir, ...f.path.split('/'));
  const asked = [];
  const download = (content) => async (_dir, set) => {
    asked.push(set.files.map((f) => f.path));
    assert.equal(set.revision, TINYASR_REVISION);
    for (const f of files.filter((x) => set.files.some((y) => y.path === x.path))) {
      fs.mkdirSync(path.dirname(gz(f)), { recursive: true });
      fs.writeFileSync(gz(f), content(f));
    }
  };
  const [vad, model] = files;
  const install = (content) => installTinyAsrFiles(dir, JA, () => {}, download(content), files);

  // The model arrives damaged: cut short, not gzip, gzip around something else, or another file of the same size.
  for (const bad of [good(vad).subarray(0, 900), Buffer.from('<html>proxy</html>'), zlib.gzipSync('x'), zlib.gzipSync(Buffer.alloc(model.unpackedBytes, 1), { level: 1 })]) {
    await assert.rejects(install((f) => (f === model ? bad : good(f))), (e) => {
      for (const platform of ['darwin', 'win32']) {
        assert.equal(classifyLocalModelLoadFailure(`Failed to load model: ${e.message}`, { platform }), 'corrupt-files', e.message);
      }
      return true;
    });
    assert.equal(isTinyAsrModelCached(dir, JA), false);
    assert.equal(fs.existsSync(gz(model)), false, 'so that it is fetched again');
  }
  assert.deepEqual(asked, [files.map((f) => f.path), [model.path], [model.path], [model.path]], 'only what is missing');

  await install(good);
  assert.equal(isTinyAsrModelCached(dir, JA), true);
  assert.deepEqual(fs.readdirSync(path.dirname(gz(model))).sort(), ['ja.tzf', 'silero_vad.onnx']);
  asked.length = 0;
  await install(good);
  assert.deepEqual(asked, [], 'a complete install asks for nothing');
});

test('the native module loads here, and calls damaged files damaged on macOS and Windows', { skip: notBuilt }, () => {
  const dir = tinyAsrModelDir(path.join(userData, 'damaged'), JA);
  layOut(dir, TINYASR_PACKS.find((p) => p.id === JA));
  let message;
  assert.throws(() => TinyAsrEngine.create(dir, JA), (e) => { message = `Failed to load model: ${e.message}`; return true; });
  for (const platform of ['darwin', 'win32']) {
    assert.equal(classifyLocalModelLoadFailure(message, { platform }), 'corrupt-files', message);
  }
});

// ── The host ────────────────────────────────────────────────────────────────

test('a language of the pack is kept; another one is reported and becomes Auto Detect', async () => {
  const stt = new LocalWhisperSTT(EN);
  const errors = [];
  stt.on('error', (e) => errors.push(e.message));
  for (const key of ['ukrainian', 'english-us', 'auto']) {
    stt.setRecognitionLanguage(key);
    assert.equal(stt['language'], key);
  }
  await sleep(30);
  assert.deepEqual(errors, []);

  stt.setRecognitionLanguage('japanese');
  assert.equal(stt['language'], 'auto');
  await sleep(30);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /TinyASR.*"japanese".*automatic language detection/);
});

test('interim text: the first words come early, and passes are spaced by what they cost', () => {
  assert.equal(TINYASR_PACKS.filter((p) => p.streams).length, 9);
  for (const p of TINYASR_PACKS) {
    assert.deepEqual(LocalWhisperSTT.resolveStreamingProfile(p.id), p.streams
      ? { intervalMs: 320, minAudioMs: 400, skipAgreement: true }
      : { intervalMs: 500, minAudioMs: 400, skipAgreement: false });
  }
  assert.equal(LocalWhisperSTT.interimPauseMs(30, 500, true), 500);
  assert.equal(LocalWhisperSTT.interimPauseMs(200, 500, true), 1600);
  assert.equal(LocalWhisperSTT.interimPauseMs(200, 500, false), 800, 'half as long while nothing is on screen');
  for (const shown of [true, false]) assert.equal(LocalWhisperSTT.interimPauseMs(2000, 500, shown), 3000, 'live text never stops');
});

test('a slow pass puts the next one off; speech after a pause does not wait for that', () => {
  const stt = new LocalWhisperSTT(JA);
  stt['isActive'] = true;
  stt['startStreamingLoop']();
  try {
    stt['pauseStreamingLoop'](1600);
    assert.equal(stt['streamingNextDelayMs'], 1600);
    stt['wakeStreamingLoop']();
    assert.equal(stt['streamingNextDelayMs'], 500);
  } finally {
    stt['isActive'] = false;
    stt['stopStreamingLoop']();
  }
});

test('both channels share one loaded pack, and nothing is loaded before a meeting', () => {
  const stt = new LocalWhisperSTT(EN);
  assert.equal(stt['sharesWorker'], true);
  assert.equal(stt['waitsBehindOtherChannel'], true, 'its time limits allow for the other channel');
  modelPreloader.preload(EN);
  assert.equal(modelPreloader.isWarm(EN), false);
  assert.equal(modelPreloader['loading'], false);
});

test('a pack starts while other speech models hold every ONNX slot: it opens no ONNX session', async () => {
  const held = [await acquireOnnxSlot('high', 1), await acquireOnnxSlot('high', 1)];
  layOut(tinyAsrModelDir(getModelsDir(), NORDIC), TINYASR_PACKS.find((p) => p.id === NORDIC));
  process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB = '4';
  const before = workers.length;
  const stt = new LocalWhisperSTT(NORDIC);
  stt.on('error', () => {});
  stt.setChannel('system');
  try {
    stt.start();
    await sleep(50);
    assert.equal(workers.length, before + 1, 'not waiting for a slot');
  } finally {
    stt.stop();
    held.forEach((release) => release());
    workers.length = before;
    delete process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB;
    deleteModel(NORDIC);
  }
});

// The reading is forced through the documented override, so this is the same on
// macOS (vm_stat) and Windows (os.freemem()); how each is read has its own tests.
test('a full 8 GB computer: 0.4 GB free is enough for a pack, 0.2 GB is not', async () => {
  for (const m of MODEL_CATALOG.filter((x) => x.id.startsWith('TelegramMessenger/TinyASR/'))) {
    const floor = getMinFreeGBForModelSize(m.sizeMb, TINYASR_MEMORY_MARGIN_GB);
    assert.ok(floor > 0.3 && floor < 0.4, `${m.id}: ${floor}`);
  }
  assert.equal(getMinFreeGBForModelSize(60), 0.62, 'other models keep their margin');

  const pack = TINYASR_PACKS.find((p) => p.id === JA);
  layOut(tinyAsrModelDir(getModelsDir(), JA), pack);
  const start = async (gb) => {
    process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB = gb;
    const stt = new LocalWhisperSTT(JA);
    const errors = [];
    stt.on('error', (e) => errors.push(e.message));
    stt.setChannel('mic');
    stt.start();
    await sleep(50);
    stt.stop();
    return errors;
  };
  try {
    const refused = await start('0.2');
    assert.equal(refused.length, 1);
    assert.match(refused[0], /insufficient available memory/);
    assert.equal(workers.length, 0, 'nothing is started');

    assert.deepEqual(await start('0.4'), []);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].posted[0].type, 'init');
  } finally {
    delete process.env.NATIVELY_ONNX_AVAILABLE_MEM_GB;
    deleteModel(JA);
  }
});
