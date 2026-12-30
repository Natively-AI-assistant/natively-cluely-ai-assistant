// TinyASR: everything that can be checked without a language pack on disk. The
// real-model check is integration.test.mjs.
//
// Nothing here depends on the operating system running the test, and the WASM
// file is compiled and called for real, so a run on Windows x64 (build-smoke.yml)
// shows that the one file the app ships works there too.
//
// Runs against dist-electron/. Run via: npm run build:electron && npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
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
const origLoad = Module._load;
Module._load = function patched(request, _p, _m) {
  if (request === 'electron') return { app: { getPath: () => userData, isReady: () => true } };
  return origLoad.apply(this, arguments);
};

const {
  isTinyAsrModelCached, resolveTinyAsrLanguage, tinyAsrFiles, tinyAsrModelDir,
  TINYASR_LID_FILE, TINYASR_PACKS, TINYASR_REVISION, TINYASR_VAD_FILE,
} = await load('audio/whisper/tinyasr/packs.js');
const { TinyAsrEngine, acceptsTinyAsrLanguage, joinTinyAsrWords, resolveTinyAsrWasmPath } = await load('audio/whisper/tinyasr/tinyAsrEngine.js');
const { MODEL_CATALOG, getModelsDir, getResumableDownloadFiles, isModelCached, deleteModel } = await load('audio/whisper/modelManager.js');
const { getLocalModelLanguageSupport, isEnglishOnlyLocalModel } = await load('audio/whisper/modelLanguageSupport.js');
const { buildWorkerInitMessage } = await load('audio/whisper/inferenceConfig.js');
const { classifyLocalModelLoadFailure } = await load('audio/whisper/loadFailure.js');
const { speechModelAbout } = await load('audio/whisper/speechModelAbout.js');
const { RECOGNITION_LANGUAGES } = await load('config/languages.js');
const { LocalWhisperSTT } = await load('audio/LocalWhisperSTT.js');

const EN = 'TelegramMessenger/TinyASR/en-ru-uk';
const JA = 'TelegramMessenger/TinyASR/ja';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The pack's files at their real sizes, without real content (sparse where the disk can). */
function layOut(dir, pack) {
  for (const f of tinyAsrFiles(pack)) {
    const p = path.join(dir, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '');
    fs.truncateSync(p, f.bytes);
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

  const lid = path.join(tinyAsrModelDir(cache, EN), ...TINYASR_LID_FILE.path.split('/'));
  fs.truncateSync(lid, TINYASR_LID_FILE.bytes - 1);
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
  assert.equal(speechModelAbout(EN, () => init).runtime, 'wasm');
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

test('the shipped WASM file compiles here, needs only a clock, and has the functions the engine calls', () => {
  const wasm = new WebAssembly.Module(fs.readFileSync(dist('audio/whisper/tinyasr/tinyasr.wasm')));
  assert.deepEqual(WebAssembly.Module.imports(wasm).map((i) => `${i.module}.${i.name}`), ['env.now']);
  const names = new Set(WebAssembly.Module.exports(wasm).map((e) => e.name));
  for (const name of ['memory', 'tinyasr_alloc', 'tinyasr_dealloc', 'tinyasr_load', 'tinyasr_file_new', 'tinyasr_file_push',
    'tinyasr_file_finish', 'tinyasr_file_next', 'tinyasr_file_free', 'tinylid_load', 'tinylid_set_vad', 'tinylid_detect']) {
    assert.ok(names.has(name), name);
  }
});

test('the committed WASM file names no folder of the computer that built it', () => {
  const bytes = fs.readFileSync(path.resolve(__dirname, '../tinyasr.wasm')).toString('latin1');
  assert.doesNotMatch(bytes, /\/Users\/|\/home\/|\/private\/|[A-Z]:\\/);
});

test('the WASM file is found from the worker bundle and from the module itself', () => {
  const beside = path.join('tinyasr', 'tinyasr.wasm');
  assert.ok(resolveTinyAsrWasmPath(() => true).endsWith(beside));
  assert.equal(path.basename(resolveTinyAsrWasmPath((p) => !p.endsWith(beside))), 'tinyasr.wasm');
  // What the worker does: its own bundle sits one folder above.
  assert.ok(fs.existsSync(path.join(path.dirname(dist('audio/whisper/whisperWorker.js')), beside)));
});

test('damaged files are reported as damaged on macOS and Windows, so that they are fetched again', () => {
  const dir = tinyAsrModelDir(path.join(userData, 'damaged'), JA);
  const write = (content) => {
    for (const f of tinyAsrFiles(TINYASR_PACKS.find((p) => p.id === JA))) {
      const p = path.join(dir, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    }
  };
  // Not gzip at all; gzip cut short; and good gzip around something else.
  const good = zlib.gzipSync(Buffer.alloc(4096, 7));
  for (const content of [Buffer.from('<html>proxy</html>'), good.subarray(0, good.length - 9), good]) {
    write(content);
    let message;
    assert.throws(() => TinyAsrEngine.create(dir, JA), (e) => { message = `Failed to load model: ${e.message}`; return true; });
    for (const platform of ['darwin', 'win32']) {
      assert.equal(classifyLocalModelLoadFailure(message, { platform }), 'corrupt-files', message);
    }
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

test('interim text: every 500 ms, with the two-pass agreement', () => {
  for (const p of TINYASR_PACKS) {
    assert.deepEqual(LocalWhisperSTT.resolveStreamingProfile(p.id), { intervalMs: 500, minAudioMs: 400, skipAgreement: false });
  }
});
