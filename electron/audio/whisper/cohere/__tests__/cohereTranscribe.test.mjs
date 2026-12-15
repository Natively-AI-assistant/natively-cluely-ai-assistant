// Cohere Transcribe 2 and Transcribe 2 Nano: everything that can be checked
// without the model files. The real-model check is integration.test.mjs.
//
// Nothing here depends on the operating system running the test: paths go
// through path.join, sizes through an injected reader, downloads through
// injected fetchers, and the execution-provider lists are the ones
// resolveInferenceConfig() returns on Apple Silicon and on Windows.
//
// Runs against dist-electron/. Run via: npm run build:electron && npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import Module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (...p) => pathToFileURL(path.resolve(__dirname, '../../../../../dist-electron/electron', ...p)).href;

// modelManager and inferenceConfig reach `electron` through getModelsDir().
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cohere-transcribe-'));
const origLoad = Module._load;
Module._load = function patched(request, _p, _m) {
  if (request === 'electron') {
    return { app: { getPath: () => userData, isReady: () => true } };
  }
  return origLoad.apply(this, arguments);
};

const { CohereTokenizer } = await import(dist('audio/whisper/cohere/tokenizer.js'));
const {
  COHERE_TRANSCRIBE_LANGUAGES,
  resolveCohereLanguage,
  cohereLanguageUsesNoSpaces,
} = await import(dist('audio/whisper/cohere/languages.js'));
const {
  COHERE_TRANSCRIBE_2_ID,
  COHERE_TRANSCRIBE_2_NANO_ID,
  COHERE_TRANSCRIBE_MODELS,
  cohereModelBytes,
  cohereModelFileSet,
  firstIncompleteCohereFile,
  isCohereModelCached,
} = await import(dist('audio/whisper/cohere/modelFiles.js'));
const { cohereModelDir, downloadCohereFiles } = await import(dist('audio/whisper/cohere/downloadFiles.js'));
const {
  COHERE_MAX_CLIP_SECONDS,
  cohereMaxNewTokens,
  nameFetchedOutputs,
  splitCohereAudio,
} = await import(dist('audio/whisper/cohere/cohereTranscribeEngine.js'));
const { applyCohereDither, cohereFrameCount } = await import(dist('audio/whisper/cohere/melFrontend.js'));
const { MODEL_CATALOG, getResumableDownloadFiles, isModelCached, getModelsDir } = await import(dist('audio/whisper/modelManager.js'));
const { getLocalModelLanguageSupport, isEnglishOnlyLocalModel } = await import(dist('audio/whisper/modelLanguageSupport.js'));
const { buildWorkerInitMessage, resolveCohereExecutionProviders } = await import(dist('audio/whisper/inferenceConfig.js'));
const { downloadModelFilesResumable } = await import(dist('audio/whisper/resumableDownload.js'));
const { RECOGNITION_LANGUAGES } = await import(dist('config/languages.js'));
const { agreedPrefix } = await import(dist('audio/whisper/agreementPrefix.js'));

const BOTH = [COHERE_TRANSCRIBE_2_NANO_ID, COHERE_TRANSCRIBE_2_ID];

// ── Tokenizer ───────────────────────────────────────────────────────────────

/** The shape of the real tokenizer.json, with a vocabulary small enough to read. */
function tinyTokenizer() {
  const special = ['<unk>', '<|nospeech|>', '<pad>', '<|endoftext|>', '<|startoftranscript|>', '<|pnc|>', '<|startofcontext|>',
    '<|verbatim|>', '<|clean|>', '<|unklang|>', '<|en|>', '<|ja|>'];
  const vocab = {};
  special.forEach((t, i) => { vocab[t] = i; });
  ['▁', '▁Hello', '▁world', 's', '.', '<0xC3>', '<0xA9>', '▁caf', '日本', '語'].forEach((t) => { vocab[t] = Object.keys(vocab).length; });
  const tok = new CohereTokenizer({
    model: { vocab },
    added_tokens: special.map((content) => ({ id: vocab[content], content, special: true })),
  });
  return { tok, id: (token) => vocab[token] };
}

test('the prompt is the model card template, ending in the language or <|unklang|>', () => {
  const { tok, id } = tinyTokenizer();
  assert.deepEqual(tok.promptIds('en'), ['▁', '<|startofcontext|>', '<|startoftranscript|>', '<|pnc|>', '<|verbatim|>', '<|en|>'].map(id));
  assert.deepEqual(tok.promptIds(null).slice(-1), [id('<|unklang|>')], 'auto = the model detects the language');
  assert.deepEqual(tok.promptIds('ja', 'clean').slice(-2), [id('<|clean|>'), id('<|ja|>')]);
  assert.equal(tok.eosId, id('<|endoftext|>'));
});

test('a language with no token is an error, never a silent fallback', () => {
  assert.throws(() => tinyTokenizer().tok.promptIds('hi'), /no token <\|hi\|>/);
});

test('decode joins pieces, turns the word mark into a space and rebuilds bytes', () => {
  const { tok, id } = tinyTokenizer();
  assert.equal(tok.decode(['▁Hello', '▁world', 's', '.'].map(id)), 'Hello worlds.');
  // "é" arrives as its two UTF-8 bytes.
  assert.equal(tok.decode(['▁caf', '<0xC3>', '<0xA9>', '.'].map(id)), 'café.');
  assert.equal(tok.decode(['日本', '語'].map(id)), '日本語');
  // Special tokens never reach the text; only ONE leading space is dropped.
  assert.equal(tok.decode([id('<|en|>'), id('▁Hello'), id('<|endoftext|>')]), 'Hello');
  assert.equal(tok.decode([id('▁'), id('▁Hello')]), ' Hello');
  assert.equal(tok.decode([]), '');
});

// ── Languages ───────────────────────────────────────────────────────────────

test('the 14 trained languages, from the model card', () => {
  assert.deepEqual([...COHERE_TRANSCRIBE_LANGUAGES].sort(),
    ['ar', 'de', 'el', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'vi', 'zh']);
});

test('the app language setting resolves to a model language, auto, or unsupported', () => {
  assert.equal(resolveCohereLanguage('auto'), null);
  assert.equal(resolveCohereLanguage(''), null);
  assert.equal(resolveCohereLanguage(undefined), null);
  assert.equal(resolveCohereLanguage('english-us'), 'en');
  assert.equal(resolveCohereLanguage('english-uk'), 'en', 'every English variant is the one English token');
  assert.equal(resolveCohereLanguage('japanese'), 'ja');
  assert.equal(resolveCohereLanguage('pt-BR'), 'pt');
  assert.equal(resolveCohereLanguage('EN'), 'en');
  assert.equal(resolveCohereLanguage('hindi'), undefined, 'not trained: the caller reports it, never English by default');
  assert.equal(resolveCohereLanguage('russian'), undefined);
});

test('every one of the 14 languages can be picked in Settings', () => {
  const offered = new Set(Object.keys(RECOGNITION_LANGUAGES).map((key) => resolveCohereLanguage(key)).filter(Boolean));
  assert.deepEqual([...offered].sort(), [...COHERE_TRANSCRIBE_LANGUAGES].sort());
});

test('Japanese and Chinese chunks join without a space', () => {
  assert.equal(cohereLanguageUsesNoSpaces('ja', ''), true);
  assert.equal(cohereLanguageUsesNoSpaces('zh', ''), true);
  assert.equal(cohereLanguageUsesNoSpaces('ko', '안녕하세요'), false, 'Korean is written with spaces');
  assert.equal(cohereLanguageUsesNoSpaces('en', '日本語'), false, 'a set language wins over the text');
  assert.equal(cohereLanguageUsesNoSpaces(null, '星の活性が低下するわけです。'), true);
  assert.equal(cohereLanguageUsesNoSpaces(null, 'Hello there.'), false);
  assert.equal(cohereLanguageUsesNoSpaces(null, ''), false);
});

// ── Engine helpers ──────────────────────────────────────────────────────────

test('the token budget grows with the clip and never passes the decoder limit', () => {
  assert.equal(cohereMaxNewTokens(16000, 6), 24 + 25);
  assert.equal(cohereMaxNewTokens(16000 * 10, 6), 24 + 250);
  assert.equal(cohereMaxNewTokens(16000 * 35, 6), 512 - 6, 'capped at the 512-token decoder, prompt included');
  assert.equal(cohereMaxNewTokens(0, 6), 24);
  assert.equal(cohereMaxNewTokens(Number.NaN, 6), 24);
});

test('a clip within the model limit is one chunk, the same samples', () => {
  const pcm = new Float32Array(16000 * COHERE_MAX_CLIP_SECONDS);
  const chunks = splitCohereAudio(pcm);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0], pcm);
});

test('a longer clip is cut at the quietest 100 ms of the last 5 s before the limit', () => {
  const sr = 16000;
  const pcm = new Float32Array(sr * 80).fill(0.25);
  // Quiet windows at 32.0 s (first chunk) and, 35 s after it, none: the
  // second cut falls back to the first window of its search range.
  pcm.fill(0, sr * 32, sr * 32 + 1600);
  const chunks = splitCohereAudio(pcm);
  assert.equal(chunks[0].length, sr * 32, 'cut where the audio is quiet, not at 35 s');
  assert.equal(chunks.reduce((n, c) => n + c.length, 0), pcm.length, 'no sample dropped or repeated');
  for (const c of chunks) assert.ok(c.length <= sr * COHERE_MAX_CLIP_SECONDS, `${c.length / sr} s chunk`);
  assert.ok(chunks.length >= 3);
});

test('outputs of a partial run are named by position when the runtime mislabels them', () => {
  const asked = ['logits', 'present.0.decoder.key', 'present.1.decoder.key'];
  // onnxruntime-node 1.22.0: the right tensors, in the order asked for, under
  // the session's first output names.
  const mislabelled = { logits: 'L', 'present.0.decoder.key': 'K0', 'present.0.decoder.value': 'K1' };
  assert.deepEqual(nameFetchedOutputs(asked, mislabelled), { logits: 'L', 'present.0.decoder.key': 'K0', 'present.1.decoder.key': 'K1' });
  // A runtime that labels them correctly is read by name, whatever the order.
  const correct = { 'present.1.decoder.key': 'K1', logits: 'L', 'present.0.decoder.key': 'K0' };
  assert.equal(nameFetchedOutputs(asked, correct), correct);
  assert.throws(() => nameFetchedOutputs(asked, { logits: 'L' }), /asked the decoder for 3 outputs and got 1/);
});

test('dither is the same for the same clip and far below speech level', () => {
  const a = new Float64Array(1600);
  const b = new Float64Array(1600);
  applyCohereDither(a, 1e-5);
  applyCohereDither(b, 1e-5);
  assert.deepEqual(a, b, 'seeded by the length: one clip always gives one transcript');
  assert.ok(a.some((v) => v !== 0), 'digital silence does not stay all zeros');
  assert.ok(a.every((v) => Math.abs(v) < 1e-3));
  assert.equal(cohereFrameCount(16000), 100, 'one frame per 10 ms');
});

// ── Interim text ────────────────────────────────────────────────────────────

test('interim text is what two passes agree on, cut at a word boundary', () => {
  // The decoder finishes a cut-off sentence by itself; the invented end is not shown.
  assert.equal(agreedPrefix('Congress began funding the upstairs.', 'Congress began funding the Obscenity Initiative and fiscal'),
    'Congress began funding the ');
  assert.equal(agreedPrefix('Congress.', 'Congress began'), '', 'a word the next pass continues differently is held back');
  assert.equal(agreedPrefix('Hello wor', 'Hello world'), 'Hello wor', 'the first pass is a whole prefix of the second');
  assert.equal(agreedPrefix('Hello there', 'Hello then'), 'Hello ', 'never half a word');
  assert.equal(agreedPrefix('', 'x'), '');
  assert.equal(agreedPrefix('abc', 'xyz'), '');
});

test('Japanese and Chinese interim text is not held back until the final', () => {
  // No spaces: the sentence is not one long word.
  assert.equal(agreedPrefix('今日は天気が。', '今日は天気がいいですね。'), '今日は天気が');
  assert.equal(agreedPrefix('很多人认为它们。', '很多人认为它们并非恐龙'), '很多人认为它们');
  // A Latin word inside Japanese text is still kept whole.
  assert.equal(agreedPrefix('東京でMicrosの', '東京でMicrosoftの'), '東京で');
  // Korean is written with spaces and keeps the word rule.
  assert.equal(agreedPrefix('안녕하세요 반갑', '안녕하세요 반갑습니다'), '안녕하세요 반갑');
  assert.equal(agreedPrefix('안녕하세요 반가워', '안녕하세요 반갑습니다'), '안녕하세요 ');
});

// ── Pinned files and the install check ──────────────────────────────────────

test('each model names an encoder and a decoder among its pinned files, with their weights', () => {
  for (const id of BOTH) {
    const set = cohereModelFileSet(id);
    assert.match(set.revision, /^[0-9a-f]{40}$/, 'pinned to a commit, not a branch');
    const paths = set.files.map((f) => f.path);
    assert.equal(new Set(paths).size, paths.length);
    for (const graph of [set.encoder, set.decoder]) {
      assert.ok(paths.includes(graph), `${id}: ${graph}`);
      assert.ok(paths.includes(`${graph}_data`), `${id}: ${graph}_data`);
    }
    assert.ok(paths.includes('config.json') && paths.includes('tokenizer.json'));
    for (const f of set.files) assert.ok(Number.isInteger(f.bytes) && f.bytes > 0, f.path);
  }
  // The 2B encoder's weights are split in two files; both must be pinned.
  const big = cohereModelFileSet(COHERE_TRANSCRIBE_2_ID);
  assert.ok(big.files.some((f) => f.path === `${big.encoder}_data_1`));
  // Nano: the 4-bit encoder with the full-precision decoder (see modelFiles.ts).
  const nano = cohereModelFileSet(COHERE_TRANSCRIBE_2_NANO_ID);
  assert.equal(nano.encoder, 'onnx/encoder_model_q4.onnx');
  assert.equal(nano.decoder, 'onnx/decoder_model_merged.onnx');
  assert.throws(() => cohereModelFileSet('Xenova/whisper-tiny'), /Unknown Cohere Transcribe model/);
});

test('installed means every file at its exact size, under the platform path', () => {
  for (const id of BOTH) {
    const set = cohereModelFileSet(id);
    const modelDir = path.join('models root', 'with spaces', ...id.split('/'));
    const sizes = new Map(set.files.map((f) => [path.join(modelDir, ...f.path.split('/')), f.bytes]));
    const sizeOf = (p) => sizes.get(p) ?? -1;
    assert.equal(isCohereModelCached(modelDir, id, sizeOf), true);

    // One byte short on the last weights file: an unfinished download.
    const last = set.files[set.files.length - 1];
    const lastPath = path.join(modelDir, ...last.path.split('/'));
    sizes.set(lastPath, last.bytes - 1);
    assert.equal(isCohereModelCached(modelDir, id, sizeOf), false);
    assert.equal(firstIncompleteCohereFile(modelDir, id, sizeOf).path, last.path);

    sizes.delete(lastPath);
    assert.equal(isCohereModelCached(modelDir, id, sizeOf), false, 'a missing file');
  }
  assert.equal(isCohereModelCached('anywhere', 'Xenova/whisper-tiny', () => 1), false);
});

test('the install check reads real files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cohere files '));
  try {
    assert.equal(isCohereModelCached(dir, COHERE_TRANSCRIBE_2_NANO_ID), false, 'an empty folder');
    assert.equal(firstIncompleteCohereFile(dir, COHERE_TRANSCRIBE_2_NANO_ID).path, 'config.json');
    const cfg = cohereModelFileSet(COHERE_TRANSCRIBE_2_NANO_ID).files[0];
    fs.writeFileSync(path.join(dir, cfg.path), Buffer.alloc(cfg.bytes));
    assert.notEqual(firstIncompleteCohereFile(dir, COHERE_TRANSCRIBE_2_NANO_ID).path, 'config.json');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── Download ────────────────────────────────────────────────────────────────

test('a complete install downloads nothing', async () => {
  const calls = [];
  const pcts = [];
  const dir = await downloadCohereFiles('cache', COHERE_TRANSCRIBE_2_NANO_ID, (p) => pcts.push(p), {
    sizeOf: (p) => cohereModelFileSet(COHERE_TRANSCRIBE_2_NANO_ID).files.find((f) => p.endsWith(path.join(...f.path.split('/'))))?.bytes ?? -1,
    downloadSmallFiles: async () => { calls.push('small'); },
    downloadLargeFiles: async () => { calls.push('large'); },
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(pcts, [100]);
  assert.equal(dir, path.join('cache', 'onnx-community', 'cohere-transcribe-2.0-nano-ONNX'));
});

test('a download fetches the pinned commit: JSON files whole, ONNX files resumably', async () => {
  for (const id of BOTH) {
    const set = cohereModelFileSet(id);
    const onDisk = new Map();
    const modelDir = cohereModelDir('cache', id);
    const put = (rel, bytes) => onDisk.set(path.join(modelDir, ...rel.split('/')), bytes);
    const seen = {};
    const pcts = [];
    await downloadCohereFiles('cache', id, (p) => pcts.push(p), {
      sizeOf: (p) => onDisk.get(p) ?? -1,
      downloadSmallFiles: async (destDir, fileSet) => {
        seen.small = { destDir, fileSet };
        for (const f of fileSet.files) put(f.path, f.bytes);
      },
      downloadLargeFiles: async (opts) => {
        seen.large = opts;
        for (const file of opts.files) {
          const bytes = set.files.find((f) => f.path === file).bytes;
          opts.onProgress({ status: 'progress', file, loaded: bytes / 2, total: bytes });
          opts.onProgress({ status: 'done', file, loaded: bytes, total: bytes });
          put(file, bytes);
        }
      },
    });
    assert.equal(seen.small.destDir, modelDir);
    assert.equal(seen.small.fileSet.revision, set.revision);
    assert.deepEqual(seen.small.fileSet.files.map((f) => f.path), ['config.json', 'tokenizer.json']);
    for (const f of seen.small.fileSet.files) assert.equal(f.bytes, set.files.find((x) => x.path === f.path).bytes);
    assert.equal(seen.large.repo, id);
    assert.equal(seen.large.revision, set.revision);
    assert.equal(seen.large.cacheDir, 'cache');
    assert.deepEqual([...seen.large.files].sort(), set.files.map((f) => f.path).filter((p) => p.startsWith('onnx/')).sort());
    assert.equal(pcts[pcts.length - 1], 100);
    assert.ok(pcts.slice(0, -1).every((p) => p >= 0 && p <= 99), '100 only once everything is on disk');
    for (let i = 1; i < pcts.length; i++) assert.ok(pcts[i] >= pcts[i - 1], 'progress never goes back');
  }
});

test('a file that did not arrive whole fails as a download failure, which keeps the part files', async () => {
  await assert.rejects(
    downloadCohereFiles('cache', COHERE_TRANSCRIBE_2_ID, () => {}, {
      sizeOf: () => -1,
      downloadSmallFiles: async () => {},
      downloadLargeFiles: async () => {},
    }),
    // loadFailure.ts reads "truncated" as download-failed, not as damaged files.
    /config\.json is missing or was truncated: expected 2314 bytes/,
  );
});

test('the resumable downloader asks for the pinned commit when one is given', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cohere-rev-'));
  try {
    for (const [revision, expected] of [['0123abc', '/resolve/0123abc/'], [undefined, '/resolve/main/']]) {
      const urls = [];
      await downloadModelFilesResumable({
        cacheDir,
        repo: 'onnx-community/cohere-transcribe-2.0-nano-ONNX',
        revision,
        files: ['onnx/encoder_model_q4.onnx'],
        // 404: "not in this repo", the downloader returns without writing.
        fetchImpl: async (url) => { urls.push(String(url)); return new Response(null, { status: 404 }); },
        sleep: async () => {},
      });
      assert.equal(urls.length, 1);
      assert.ok(urls[0].includes(expected), urls[0]);
      assert.ok(urls[0].endsWith('/onnx/encoder_model_q4.onnx'));
    }
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

// ── Catalog, language support, worker settings ──────────────────────────────

test('both models are in the catalog, shown, with the size of their download', () => {
  for (const id of BOTH) {
    const entry = MODEL_CATALOG.find((m) => m.id === id);
    assert.ok(entry, id);
    assert.equal(entry.sessionLayout, 'cohere-transcribe');
    assert.equal(entry.multilingual, true);
    assert.ok(!entry.hidden);
    assert.match(entry.name, /^Cohere Transcribe 2/, 'Settings groups the family by this prefix');
    const mib = cohereModelBytes(id) / (1024 * 1024);
    assert.ok(Math.abs(entry.sizeMb - mib) < 1, `${id}: catalog ${entry.sizeMb} MB, files ${mib.toFixed(1)} MiB`);
    assert.ok(COHERE_TRANSCRIBE_MODELS[id]);
  }
  assert.equal(MODEL_CATALOG.filter((m) => m.sessionLayout === 'cohere-transcribe').length, 2);
});

test('Settings lists the two models as their own group, ahead of the Whisper catch-all', () => {
  const panel = fs.readFileSync(path.resolve(__dirname, '../../../../../src/components/LocalWhisperModelPanel.tsx'), 'utf8');
  const cohereRule = panel.indexOf("id: 'cohere'");
  const catchAll = panel.indexOf("id: 'whisper'");
  assert.ok(cohereRule > -1 && catchAll > cohereRule, 'the first matching rule wins, and the Whisper rule matches everything');
  assert.match(panel.slice(cohereRule, panel.indexOf('\n', cohereRule)), /\/\^cohere\/i/);
});

test('nothing installed: the catalog check says missing, and the engine downloads its own files', () => {
  for (const id of BOTH) {
    assert.equal(isModelCached(id, 'q8'), false);
    assert.equal(isModelCached(id, 'fp32'), false);
    assert.deepEqual(getResumableDownloadFiles(id, 'q8'), [], 'not the transformers.js file list');
  }
  assert.ok(getModelsDir().startsWith(userData));
});

test('Settings offers the 14 languages and Auto Detect, with no accent choice', () => {
  for (const id of BOTH) {
    assert.equal(isEnglishOnlyLocalModel(id), false);
    const support = getLocalModelLanguageSupport(id);
    assert.equal(support.languageSelectable, true);
    assert.equal(support.accentSelectable, false);
    const keys = new Set(support.allowedLanguageKeys);
    for (const key of ['auto', 'english-us', 'spanish', 'french', 'german', 'italian', 'portuguese', 'japanese',
      'korean', 'chinese', 'polish', 'dutch', 'arabic', 'vietnamese', 'greek']) {
      assert.ok(keys.has(key), `${id}: ${key}`);
    }
    for (const key of ['hindi', 'russian', 'turkish']) assert.ok(!keys.has(key), `${id}: ${key} is not trained`);
    for (const key of keys) {
      assert.notEqual(resolveCohereLanguage(key), undefined, `${key} is offered, so the engine must take it`);
    }
  }
});

test('CPU only on the Apple Silicon and the Windows provider lists', () => {
  assert.deepEqual(resolveCohereExecutionProviders(['coreml', 'cpu']), ['cpu'], 'Apple Silicon');
  assert.deepEqual(resolveCohereExecutionProviders(['dml', 'cpu']), ['cpu'], 'Windows');
  assert.deepEqual(resolveCohereExecutionProviders(['cpu']), ['cpu'], 'Intel Mac');
  assert.deepEqual(resolveCohereExecutionProviders([]), ['cpu']);
});

test('the worker init message routes to the Cohere engine and asks transformers.js for nothing', () => {
  for (const id of BOTH) {
    for (const forDownload of [false, true]) {
      const msg = buildWorkerInitMessage(id, { forDownload });
      assert.equal(msg.type, 'init');
      assert.equal(msg.modelId, id);
      assert.equal(msg.sessionLayout, 'cohere-transcribe');
      assert.deepEqual(msg.executionProviders, ['cpu']);
      assert.deepEqual(msg.resumableFiles ?? [], []);
      assert.ok(String(msg.cacheDir).startsWith(userData));
    }
  }
});
