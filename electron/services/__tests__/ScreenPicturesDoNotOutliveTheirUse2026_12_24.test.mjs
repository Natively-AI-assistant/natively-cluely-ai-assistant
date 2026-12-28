// Review 2026-12-24. Screenshots were used and kept longer than they should be:
//   · Code hint and Brainstorm read the screenshot queue when nothing is
//     attached. It was only emptied at quit, so a screenshot taken off the tray,
//     one from before a reset and those of the last meeting were all sent.
//   · the smaller copies made for the AI were never deleted (413 on one Mac), nor
//     was a refused answer's crop or a picture attached to the notes.
//   · "Restart now" skips before-quit, and a crash skips everything: the
//     screenshots of that run stayed for good.
// The compiled handlers run here with a stand-in Electron. The rule is the same
// on macOS and Windows; only the folders differ, and they come from the system.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadHandlers, compiled, sleep, stub, ROOT } from './ipcHandlersHarness.mjs';

const calls = [];
const meta = {};
const h = loadHandlers({
  appState: {
    getIntelligenceManager: () => stub({
      getContextEpoch: () => 0, reset: () => {}, liveMeetingMetadata: () => meta,
      runBrainstorm: async (images) => { calls.push(images ?? []); return 'ideas'; },
      runCodeHint: async (images) => { calls.push(images ?? []); return 'hint'; },
    }),
    processingHelper: { getLLMHelper: () => stub({ isUsingOllama: () => false }) },
  },
});
const sharp = h.require('sharp');
const png = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#336699' } }).png().toBuffer();
const { ScreenshotHelper } = h.require(compiled('ScreenshotHelper.js'));
const helper = new ScreenshotHelper('queue');
const { getImageOptimizer, ImageOptimizer } = h.require(compiled('services/screen/ImageOptimizer.js'));
const shotsDir = path.join(h.userData, 'screenshots');
const copiesDir = path.join(h.temp, 'natively-vision-optimized');
const list = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
Object.assign(h.state, {
  getScreenshotHelper: () => helper,
  getScreenshotQueue: () => helper.getScreenshotQueue(),
  getScreenshotDirectories: () => helper.getScreenshotDirectories(),
  deleteScreenshot: (p) => helper.deleteScreenshot(p),
  // As AppState.clearQueues does (pinned to main.ts below); each compiled file has its own optimizer.
  clearQueues: () => { helper.clearQueues(); getImageOptimizer().cleanupAll(); },
});
h.start();
const overlay = h.windowOf(21);
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref?.(); });

test('a screenshot taken off the tray is not sent by the next Code hint', async () => {
  const kept = await helper.addExternalImage(png, 'png');
  const removed = await helper.addExternalImage(png, 'png');
  assert.deepEqual(await overlay.invoke('delete-screenshot', removed), { success: true });
  assert.equal(fs.existsSync(removed), false);
  await overlay.invoke('generate-code-hint', undefined, undefined);
  assert.equal(calls.pop().length, 1, 'only the one still on the tray');
  assert.equal(fs.existsSync(kept), true);
});

test('after a reset nothing of the old conversation is sent', async () => {
  await helper.addExternalImage(png, 'png');
  assert.deepEqual(await overlay.invoke('reset-intelligence'), { success: true });
  await overlay.invoke('generate-brainstorm', undefined, 'How would you design a rate limiter?');
  assert.deepEqual(calls.pop(), []);
  assert.deepEqual(list(shotsDir), []);
});

test('"Restart now" deletes the screenshots before the process ends', async () => {
  await helper.addExternalImage(png, 'png');
  let left = null;
  h.electron.app.exit = () => { left = list(shotsDir).length; };
  overlay.invoke('restart-app');
  assert.equal(left, 0, 'gone by the time app.exit runs, not some time after');
});

test('a crop made from a screenshot goes with it', async () => {
  const shot = await helper.addExternalImage(png, 'png');
  const crop = shot.replace(/\.png$/, '-page.png');
  fs.copyFileSync(shot, crop);
  helper.noteDerivedImage(crop);
  helper.clearQueues();
  assert.deepEqual(list(shotsDir), []);
});

test('every copy the optimizer wrote is deleted, with a cache key or without, and is made again when asked', async () => {
  const optimizer = new ImageOptimizer(copiesDir);
  const src = path.join(h.userData, 'source.png');
  fs.writeFileSync(src, png);
  const keyed = await optimizer.optimize(src, { cacheKey: src });
  const plain = await optimizer.optimize(src);
  optimizer.cleanupAll();
  assert.equal(fs.existsSync(keyed.path) || fs.existsSync(plain.path), false);
  // Another Natively sharing the temp folder may delete a copy this one still remembers.
  const first = await optimizer.optimize(src, { cacheKey: src });
  assert.equal((await optimizer.optimize(src, { cacheKey: src })).path, first.path, 'reused while it is there');
  fs.unlinkSync(first.path);
  const again = await optimizer.optimize(src, { cacheKey: src });
  assert.equal(fs.existsSync(again.path), true, 'never the path of a file that is gone');
  optimizer.cleanupAll();
});

test('a launch removes what an earlier run left, and nothing else', async () => {
  const old = new Date(Date.now() - 86_400_000);
  const put = (dir, name, at) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, name); fs.writeFileSync(f, png); if (at) fs.utimesSync(f, at, at); return f; };
  const extraDir = path.join(h.userData, 'extra_screenshots');
  const leftovers = [
    put(shotsDir, `${randomUUID()}.png`, old), put(shotsDir, `selective-${randomUUID()}.png`, old),
    put(shotsDir, `${randomUUID()}-page.png`, old), put(extraDir, `phone-${randomUUID()}.jpg`, old),
  ];
  const copy = put(copiesDir, `${randomUUID()}.jpg`, old);
  const fresh = put(shotsDir, `${randomUUID()}.png`);
  const notOurs = put(shotsDir, 'whiteboard.png', old);
  fs.mkdirSync(path.join(shotsDir, `${randomUUID()}.png`));
  assert.equal(await helper.removeLeftovers(), 4);
  assert.equal(await new ImageOptimizer(copiesDir).removeLeftovers(), 1);
  assert.equal([...leftovers, copy].some((f) => fs.existsSync(f)), false);
  assert.equal(fs.existsSync(fresh) && fs.existsSync(notOurs), true);
  assert.equal(await new ImageOptimizer(path.join(h.temp, 'not there')).removeLeftovers(), 0);
});

// 2026-12-25: 3.3.3 kept such a copy for good, also after the meeting was deleted.
test('a launch removes the copies of attached pictures an older version kept', async () => {
  const { removeLeftoverAttachedCopies } = h.require(compiled('utils/leftoverPictures.js'));
  const dir = path.join(h.userData, 'meeting-attachments');
  assert.equal(await removeLeftoverAttachedCopies(h.userData), 0, 'no such folder yet');
  const old = new Date(Date.now() - 86_400_000);
  const put = (name, at) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), png); if (at) fs.utimesSync(path.join(dir, name), at, at); };
  for (const name of ['1791118297000-whiteboard_photo.png', '1791118297001-IMG_2041.HEIC', '1791118297002-_.gif']) put(name, old);
  put('not ours.png', old);
  put(`${Date.now()}-being_read.png`);
  put(`${Date.now()}-old_photo.png`, old); // Windows gives a copy the file time of its source (2026-12-28)
  assert.equal(await removeLeftoverAttachedCopies(h.userData), 3);
  assert.deepEqual(list(dir).map((n) => n.replace(/^\d{13}/, 'now')).sort(), ['not ours.png', 'now-being_read.png', 'now-old_photo.png']);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8'), /removeLeftoverAttachedCopies\(app\.getPath\('userData'\)\)/);
  fs.rmSync(dir, { recursive: true });
});

test('a picture attached to the notes is not kept once it was described', async () => {
  const picked = path.join(h.userData, 'whiteboard photo.png');
  fs.writeFileSync(picked, png);
  h.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  assert.deepEqual(await overlay.invoke('live-notes:attach-image'), { count: 1 });
  for (let i = 0; i < 100 && list(path.join(h.userData, 'meeting-attachments')).length; i += 1) await sleep(20);
  assert.deepEqual(list(path.join(h.userData, 'meeting-attachments')), []);
  assert.equal(fs.existsSync(picked), true, "the user's own file is never touched");
  assert.match(meta.attachedImages[0].description, /whiteboard photo\.png/);
});

// 2026-12-25: the picture joined the meeting only once it was read (up to 6 s), and a meeting started
// from a notification, which has no details yet, refused it without a word.
test('an attached picture is with the meeting at once, also when that has no details yet', async () => {
  const picked = path.join(h.userData, 'slide.png');
  fs.writeFileSync(picked, png);
  h.electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  let details = null, running = true;
  const before = h.state.getIntelligenceManager;
  h.state.getIsMeetingActive = () => running;
  h.state.getIntelligenceManager = () => stub({ liveMeetingMetadata: () => details, setMeetingMetadata: (m) => { details = m; } });
  try {
    const attaching = overlay.invoke('live-notes:attach-image');
    for (let i = 0; i < 100 && !details?.attachedImages; i += 1) await sleep(2);
    const atStop = details.attachedImages;
    assert.equal(atStop.length, 1, 'there before it was read, so a Stop now takes it along');
    assert.deepEqual(Object.keys(atStop[0]).sort(), ['at', 'description', 'name'], 'no path to a file that will be gone');
    assert.deepEqual(await attaching, { count: 1 });
    // The meeting ends while the file dialog is open: no picture is said to be added.
    h.electron.dialog.showOpenDialog = async () => { details = null; running = false; return { canceled: false, filePaths: [picked] }; };
    assert.equal((await overlay.invoke('live-notes:attach-image')).count, 0);
    assert.equal((await overlay.invoke('live-notes:attach-image')).count, 0, 'and none without a meeting');
  } finally { h.state.getIntelligenceManager = before; }
});

test('main.ts: a meeting starts without the last one\'s screenshots; quit and launch clean up too', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8').replace(/\r\n/g, '\n');
  const clear = main.slice(main.indexOf('public clearQueues(): void {'), main.indexOf('public clearQueues(): void {') + 300);
  assert.match(clear, /this\.screenshotHelper\.clearQueues\(\)\s+getImageOptimizer\(\)\.cleanupAll\(\)/);
  const reset = main.indexOf("'session-reset', resumeBase");
  const before = main.slice(reset - 900, reset);
  assert.match(before, /this\.clearQueues\(\)/, 'cleared with the tray, at the start of every meeting');
  const quit = main.slice(main.indexOf('app.on("before-quit"'));
  assert.match(quit, /getScreenshotHelper\(\)\?\.clearQueues\(\);\s+getImageOptimizer\(\)\.cleanupAll\(\);/);
  assert.match(main, /getScreenshotHelper\(\)\.removeLeftovers\(\), getImageOptimizer\(\)\.removeLeftovers\(\)/);
  const tray = fs.readFileSync(path.join(ROOT, 'src/components/NativelyInterface.tsx'), 'utf8');
  assert.equal(tray.match(/discardShots\(/g).length, 2, 'one shot removed, and Clear');
});
