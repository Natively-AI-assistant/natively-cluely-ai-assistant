// A screenshot must always reach the model (2026-12-02). When sharp cannot
// encode a capture, the upload JPEG is made with Electron's own image encoder
// (nativeImage: macOS and Windows, no native module of ours) instead of the old
// "send the raw PNG if under 500 KB, else skip it", which dropped every retina
// capture and sent the question without its screenshot.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const mod = await import(pathToFileURL(path.join(root, 'dist-electron/electron/services/screen/preparedJpeg.js')).href);
const { preparedJpeg, jpegEncoderWithFallback, encodeWithNativeImage, __resetPreparedJpegForTests } = mod;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prepared-jpeg-fb-'));
const file = (name = 'shot.png') => { const p = path.join(dir, name); fs.writeFileSync(p, Buffer.from('not decoded by the fakes')); return p; };

// nativeImage-shaped fake: records the resize it was asked for and what toJPEG got.
function fakeNativeImage({ width = 2940, height = 1912, empty = false } = {}) {
  const log = [];
  const img = (w, h) => ({
    isEmpty: () => empty,
    getSize: () => ({ width: w, height: h }),
    resize: (o) => { log.push(['resize', o.width, o.height]); return img(o.width, o.height); },
    toJPEG: (q) => { log.push(['toJPEG', q, w, h]); return Buffer.from(`jpeg ${w}x${h} q${q}`); },
  });
  return { log, impl: { createFromBuffer: () => img(width, height) } };
}
const sharpFails = async () => { throw new Error('VipsJpeg: premature end of input file'); };

beforeEach(() => __resetPreparedJpegForTests());

test('sharp fails → the nativeImage encoder makes the JPEG at the same edge and quality', async () => {
  const ni = fakeNativeImage();
  const enc = jpegEncoderWithFallback(sharpFails, (p, spec) => encodeWithNativeImage(p, spec, ni.impl));
  const out = await preparedJpeg(file(), { edge: 1920, quality: 85 }, enc);
  assert.equal(out.toString(), 'jpeg 1920x1249 q85');
  assert.deepEqual(ni.log[0], ['resize', 1920, 1249], 'longest edge scaled to 1920, aspect kept');
});

test('nativeImage never enlarges a small capture', async () => {
  const ni = fakeNativeImage({ width: 800, height: 600 });
  const out = await encodeWithNativeImage(file(), { edge: 1920, quality: 85 }, ni.impl);
  assert.equal(out.toString(), 'jpeg 800x600 q85');
  assert.equal(ni.log.filter((l) => l[0] === 'resize').length, 0);
});

test('sharp works → nativeImage is never touched', async () => {
  const ni = fakeNativeImage();
  const enc = jpegEncoderWithFallback(async () => Buffer.from('sharp jpeg'), (p, spec) => encodeWithNativeImage(p, spec, ni.impl));
  assert.equal((await preparedJpeg(file(), { edge: 1920, quality: 85 }, enc)).toString(), 'sharp jpeg');
  assert.equal(ni.log.length, 0);
});

test('both fail → rejects with sharp\'s error, so callers keep their own fallback', async () => {
  const ni = fakeNativeImage({ empty: true });
  const enc = jpegEncoderWithFallback(sharpFails, (p, spec) => encodeWithNativeImage(p, spec, ni.impl));
  await assert.rejects(preparedJpeg(file(), { edge: 1920, quality: 85 }, enc), /premature end/);
});

test('no Electron (plain Node) → nativeImage encoder rejects instead of throwing synchronously', async () => {
  await assert.rejects(encodeWithNativeImage(file(), { edge: 1920, quality: 85 }, null), /nativeImage/);
});
