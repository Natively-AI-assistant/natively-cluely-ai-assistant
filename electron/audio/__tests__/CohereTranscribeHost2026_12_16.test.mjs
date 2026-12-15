// electron/audio/__tests__/CohereTranscribeHost2026_12_16.test.mjs
//
// The host side of Cohere Transcribe 2 and Transcribe 2 Nano: what the real
// LocalWhisperSTT class does with these two model ids before any worker runs.
// (The engine and the worker route are covered in
// electron/audio/whisper/cohere/__tests__/.)
//
//   - a recognition language outside the model's 14 is reported and replaced
//     by Auto Detect, one tick later: createSTTProvider() calls
//     setRecognitionLanguage() before it attaches its 'error' listener, and an
//     'error' emitted with no listener throws.
//   - interim text goes through the two-pass agreement, on the model's tick.
//
// Same compiled-JS / private-field access as
// NemotronLanguageFailClosed2026_08_12.test.mjs. Nothing here is specific to
// the operating system running it.
//
// Run: npm test (globs electron/audio/__tests__/**/*.test.mjs)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import fs from 'fs';
import os from 'os';
import Module from 'module';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cohere-host-'));
const origLoad = Module._load;
Module._load = function patched(request, _p, _m) {
  if (request === 'electron') {
    return { app: { getPath: (k) => (k === 'userData' ? userData : os.tmpdir()), isReady: () => true } };
  }
  return origLoad.apply(this, arguments);
};

const { LocalWhisperSTT } = await import(
  pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/audio/LocalWhisperSTT.js')).href
);

const NANO = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';
const BIG = 'onnx-community/cohere-transcribe-2.0-ONNX';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const id of [NANO, BIG]) {
  test(`${id}: a language the model has is passed on as set`, async () => {
    const stt = new LocalWhisperSTT(id);
    const errors = [];
    stt.on('error', (e) => errors.push(e.message));
    for (const key of ['japanese', 'english-uk', 'portuguese', 'auto']) {
      stt.setRecognitionLanguage(key);
      assert.equal(stt['language'], key);
    }
    await sleep(50);
    assert.deepEqual(errors, []);
  });

  test(`${id}: a language outside the 14 is reported one tick later and replaced by Auto Detect`, async () => {
    const stt = new LocalWhisperSTT(id);
    // No listener yet, as in createSTTProvider(): must not throw.
    assert.doesNotThrow(() => stt.setRecognitionLanguage('hindi'));
    assert.equal(stt['language'], 'auto');
    const message = await new Promise((resolve) => {
      stt.on('error', (err) => resolve(err.message));
      setTimeout(() => resolve(null), 500);
    });
    assert.ok(message, 'the user is told, not silently switched');
    assert.match(message, /"hindi"/);
    assert.match(message, /14 languages/);
    assert.match(message, /automatic language detection/);
  });

  test(`${id}: an empty language is Auto Detect, with no error`, async () => {
    const stt = new LocalWhisperSTT(id);
    let errored = false;
    stt.on('error', () => { errored = true; });
    stt.setRecognitionLanguage('');
    await sleep(50);
    assert.equal(stt['language'], 'auto');
    assert.equal(errored, false);
  });
}

test('interim text: the two-pass agreement, 750 ms for Nano and 1500 ms for the 2B model', () => {
  assert.deepEqual(LocalWhisperSTT.resolveStreamingProfile(NANO), { intervalMs: 750, minAudioMs: 500, skipAgreement: false });
  assert.deepEqual(LocalWhisperSTT.resolveStreamingProfile(BIG), { intervalMs: 1500, minAudioMs: 800, skipAgreement: false });
  const nano = new LocalWhisperSTT(NANO);
  assert.equal(nano['skipAgreement'], false);
  assert.equal(nano['isCohereModel'], true);
  assert.equal(nano['isParakeetModel'], false);
  assert.equal(nano['isNemotronModel'], false);
});

test('other local models never take the Cohere language path', async () => {
  for (const id of ['Xenova/whisper-small', 'istupakov/parakeet-tdt-0.6b-v3-onnx']) {
    const stt = new LocalWhisperSTT(id);
    assert.equal(stt['isCohereModel'], false);
    const errors = [];
    stt.on('error', (e) => errors.push(e.message));
    stt.setRecognitionLanguage('english-us');
    await sleep(50);
    assert.equal(stt['language'], 'english-us');
    assert.ok(errors.every((m) => !/Cohere/.test(m)), errors.join(' | '));
  }
});
