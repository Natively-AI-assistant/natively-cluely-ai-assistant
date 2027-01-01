// A screenshot on Windows is a copy of the monitor made on a worker thread: desktopCapturer stood the
// whole app still for 0.6-1.3 s per picture on a laptop with two graphics adapters. Everything the copy
// cannot answer, and macOS always, goes to desktopCapturer as before.
//
// The compiled module with electron and the native copy replaced; both platforms run on any computer.
//
// Run: npm run build:electron && node --test electron/services/__tests__/ScreenSources2026_12_29.test.mjs
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const COMPILED = path.join(REPO, 'dist-electron/electron/screenSources.js');

const image = (width, height, from) => ({
  from, getSize: () => ({ width, height }), isEmpty: () => width === 0,
  resize: (to) => image(to.width, to.height, from),
});
// The second screen has 150 %, and its place in physical pixels is not its place in points. It has 2560 x 1440
// pixels: Electron rounds up to whole points and back (Chromium's ScaleToEnclosingRect), and asks for 2561.
const LEFT = { id: 11, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
const RIGHT = { id: 22, scaleFactor: 1.5, bounds: { x: 1920, y: 0, width: 1707, height: 960 } };
const PHYSICAL = new Map([[LEFT.bounds, { x: 0, y: 0, width: 1920, height: 1080 }], [RIGHT.bounds, { x: 1920, y: 0, width: 2561, height: 1440 }]]);
const OWN_SIZE = { 0: { width: 1920, height: 1080 }, 1920: { width: 2560, height: 1440 } };
const FROM_ELECTRON = [{ id: 'screen:0:0', name: 'Entire screen', display_id: '11', thumbnail: image(1920, 1080, 'electron') }];

let grabbed, asked, native, load, compiled, pngOf;
const getScreenSources = (displays, size, platform) => compiled(displays, size, platform, () => native?.grabMonitor);
before(() => {
  load = Module._load;
  Module._load = function (request, parent) {
    if (request === 'electron') {
      return {
        screen: { dipToScreenRect: (_w, bounds) => PHYSICAL.get(bounds) },
        nativeImage: { createFromBitmap: (bgra, size) => image(size.width, size.height, bgra) },
        desktopCapturer: { getSources: async (what) => { asked.push(what); return FROM_ELECTRON; } },
      };
    }
    return load.apply(this, arguments);
  };
  ({ getScreenSources: compiled, pngOf } = createRequire(import.meta.url)(COMPILED));
});
after(() => { Module._load = load; });
beforeEach(() => {
  grabbed = []; asked = [];
  native = { grabMonitor: async (...rect) => { grabbed.push(rect); return { ...OWN_SIZE[rect[0]], bgra: `picture ${grabbed.length}` }; } };
});

test('Windows: each screen is copied from its own place, and carries its own number', async () => {
  const sources = await getScreenSources([LEFT, RIGHT], { width: 2560, height: 1440 }, 'win32');
  assert.deepEqual(grabbed, [[0, 0, 1920, 1080], [1920, 0, 2561, 1440]]);
  assert.deepEqual(sources.map((s) => s.thumbnail.getSize()), [{ width: 1920, height: 1080 }, { width: 2560, height: 1440 }], 'the size the monitor has, not the one asked for');
  assert.deepEqual(sources.map((s) => [s.display_id, s.thumbnail.from]), [['11', 'picture 1'], ['22', 'picture 2']]);
  assert.equal(asked.length, 0);
});

test('Windows: the picture has the size desktopCapturer would give, and is never enlarged', async () => {
  const [scaled] = await getScreenSources([RIGHT], { width: 1707, height: 960 }, 'win32');
  assert.deepEqual(scaled.thumbnail.getSize(), { width: 1707, height: 960 });
  const [asIs] = await getScreenSources([LEFT], { width: 2560, height: 1440 }, 'win32');
  assert.deepEqual(asIs.thumbnail.getSize(), { width: 1920, height: 1080 });
});

for (const [why, module] of [
  ['one screen gives nothing', { grabMonitor: async (x) => (x === 0 ? { ...OWN_SIZE[0], bgra: 'picture' } : null) }],
  ['the copy fails', { grabMonitor: async () => { throw new Error('no'); } }],
  ['the native module is an older one', {}],
  ['there is no native module', null],
]) {
  test(`Windows: ${why}, so desktopCapturer answers for all of them`, async () => {
    native = module;
    const size = { width: 1920, height: 1080 };
    assert.equal(await getScreenSources([LEFT, RIGHT], size, 'win32'), FROM_ELECTRON);
    assert.deepEqual(asked, [{ types: ['screen'], thumbnailSize: size }]);
  });
}

test('macOS: desktopCapturer as before, the copy is never asked', async () => {
  const size = { width: 1512, height: 982 };
  assert.equal(await getScreenSources([LEFT], size, 'darwin'), FROM_ELECTRON);
  assert.deepEqual(asked, [{ types: ['screen'], thumbnailSize: size }]);
  assert.equal(grabbed.length, 0);
});

test('an area on Windows is copied only after the selection window has left the screen; macOS waits no longer than before', () => {
  const main = fs.readFileSync(path.join(REPO, 'electron/main.ts'), 'utf8');
  const body = main.slice(main.indexOf('public async takeSelectiveScreenshot('), main.indexOf('public async takeActiveWindowScreenshot('));
  const [chosen, waits, copied] = [body.indexOf('showCropper()'), body.search(/if \(process\.platform === 'win32'\) await new Promise\(resolve => setTimeout\(resolve, 40\)\)/), body.indexOf('screenshotHelper.takeSelectiveScreenshot(')];
  assert.ok(chosen > 0 && chosen < waits && waits < copied);
});

// Blue first, as Windows keeps a picture: red, green, blue and grey points.
const FOUR = { width: 2, height: 2, bgra: Buffer.from([0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 90, 90, 90, 255]) };
const picture = (over = {}) => ({ packed: 0, getSize: () => ({ width: FOUR.width, height: FOUR.height }), toBitmap: () => FOUR.bgra, toPNG() { this.packed++; return Buffer.from('from electron'); }, ...over });

test('Windows: a picture is packed off the main thread, with every point its own colour', async () => {
  const shot = picture();
  const { data, info } = await sharp(await pngOf(shot, 'win32')).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels, shot.packed], [2, 2, 3, 0]);
  assert.deepEqual([...data], [255, 0, 0, 0, 255, 0, 0, 0, 255, 90, 90, 90]);
});

test('Windows: a picture with see-through parts, or one that cannot be packed that way, is packed as before', async () => {
  const seeThrough = Buffer.from(FOUR.bgra); seeThrough[7] = 128;
  for (const over of [{ toBitmap: () => seeThrough }, { toBitmap: () => Buffer.alloc(3) }, { toBitmap() { throw new Error('no'); } }]) {
    const shot = picture(over);
    assert.equal(String(await pngOf(shot, 'win32')), 'from electron');
    assert.equal(shot.packed, 1);
  }
});

test('macOS: a picture is packed as before', async () => {
  const shot = picture({ toBitmap() { throw new Error('asked'); } });
  assert.equal(String(await pngOf(shot, 'darwin')), 'from electron');
  assert.equal(shot.packed, 1);
});
