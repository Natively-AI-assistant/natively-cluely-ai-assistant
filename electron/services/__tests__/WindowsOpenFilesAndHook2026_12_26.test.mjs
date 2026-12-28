// What only Windows does (check of the whole speed round for Windows, 2026-12-26):
// - A file that is open cannot be deleted there, and libvips keeps a JPEG or WebP it opened by path open. A picture
//   attached to the notes and the smaller copies made for the AI were to be deleted after use and stayed until the next start.
// - A scanner holds a new file for a moment. A screenshot taken off the tray then stayed queued, and the next Code hint sent it.
// - The hook that guards the shortcuts ran on while a quit waited for a local model (up to 20 s), and swallowed keys.
//
// The real code, bundled once as each system runs it (process.platform is a constant in the bundle); Electron and the
// native hook are stand-ins. On a Windows computer the first test also deletes the file for real.
//
// Run: node --test electron/services/__tests__/WindowsOpenFilesAndHook2026_12_26.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const { buildSync } = require('esbuild');
const box = fs.mkdtempSync(path.join(os.tmpdir(), 'win-open-files-'));
after(() => fs.rmSync(box, { recursive: true, force: true }));

const bundle = (file, platform) => buildSync({
  entryPoints: [path.join(ROOT, file)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  packages: 'external', external: ['*/nativeModuleLoader', '*.node'], define: { 'process.platform': JSON.stringify(platform) },
}).outputFiles[0].text;
/** The exports of `file` as it runs on `platform`; `stands` replaces modules by name. */
function load(file, platform, stands = {}) {
  const m = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', bundle(file, platform))(m, m.exports, (id) => stands[id] ?? stands[path.posix.basename(id)] ?? require(id), path.dirname(path.join(ROOT, file)));
  return m.exports;
}

test('a picture is not kept open after it was read, on Windows', () => {
  // A process each: libvips has one cache per process. A WebP, whose open file every system lists (a JPEG is mapped into memory).
  const openAfterReading = (platform) => {
    const lib = path.join(box, `sharp-${platform}.cjs`);
    fs.writeFileSync(lib, bundle('electron/utils/lazySharp.ts', platform));
    const script = `
      const real = require(${JSON.stringify(require.resolve('sharp'))}), fs = require('fs'), path = require('path');
      const Module = require('module'), load = Module._load; Module._load = (id, ...rest) => id === 'sharp' ? real : load(id, ...rest);
      const sharp = require(${JSON.stringify(lib)}).default;
      (async () => {
        const bytes = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#357' } }).webp().toBuffer();
        const file = path.join(${JSON.stringify(box)}, ${JSON.stringify(`${platform}.webp`)}); fs.writeFileSync(file, bytes);
        const picture = sharp(file, { failOn: 'none' }); await picture.metadata();
        const small = await picture.resize({ width: 300 }).jpeg().toBuffer();
        // Windows says it by refusing to delete the file; elsewhere the process's open files are listed.
        const same = (fd) => { try { return fs.fstatSync(Number(fd)).ino === fs.statSync(file).ino; } catch { return false; } };
        let open = process.platform !== 'win32' && fs.readdirSync('/dev/fd').some(same);
        try { fs.unlinkSync(file); } catch { open = true; }
        console.log(JSON.stringify({ open, small: small.length > 500 }));
      })();`;
    const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout.trim());
  };
  assert.deepEqual(openAfterReading('win32'), { open: false, small: true });
  // macOS deletes an open file, and keeps the cache it had.
  if (process.platform !== 'win32') assert.deepEqual(openAfterReading('darwin'), { open: true, small: true }, 'the test sees an open file');
});

test('a screenshot taken off the tray is no longer sent, whether its file can be deleted or not', async () => {
  const userData = fs.mkdtempSync(path.join(box, 'user-'));
  const electron = { app: { getPath: () => userData }, desktopCapturer: {}, nativeImage: {}, screen: {}, systemPreferences: {} };
  for (const platform of ['win32', 'darwin']) {
    const { ScreenshotHelper } = load('electron/ScreenshotHelper.ts', platform, { electron, nativeModuleLoader: { loadNativeModule: () => null } });
    const { unlink } = fs.promises;
    const locked = async (times) => {
      const helper = new ScreenshotHelper();
      const picture = await helper.addExternalImage(Buffer.from('x'), 'png');
      const other = await helper.addExternalImage(Buffer.from('y'), 'png');
      let tries = 0;
      fs.promises.unlink = async (file) => {
        if (file === picture && ++tries <= times) throw Object.assign(new Error('EBUSY: resource busy or locked, unlink'), { code: 'EBUSY' });
        return unlink(file);
      };
      try { const result = await helper.deleteScreenshot(picture); return { helper, result, gone: !fs.existsSync(picture), queue: helper.getScreenshotQueue(), other }; }
      finally { fs.promises.unlink = unlink; }
    };
    // The path rule of the other system does not know this computer's paths (DeleteScreenshotPath2026_12_02 covers it).
    if (platform !== process.platform) continue;
    for (const [times, gone] of [[0, true], [2, true], [Infinity, false]]) {
      const r = await locked(times);
      assert.deepEqual([r.queue, r.gone, r.result.success], [[r.other], gone, gone], `locked ${times} times`);
    }
  }
});

test('the shortcut hook ends with the quit, before the wait for the local models', () => {
  const calls = [];
  class StealthKeyboardTap {
    start(_cb, chords, shortcutOnly) { calls.push(shortcutOnly ? 'guards' : 'types'); return chords.length > 0; }
    stop() { calls.push('ends'); }
  }
  const { StealthKeyboardManager } = load('electron/services/StealthKeyboardManager.ts', 'win32', {
    electron: { BrowserWindow: { getAllWindows: () => [] }, shell: {}, systemPreferences: {} },
    nativeModuleLoader: { loadNativeModule: () => ({ StealthKeyboardTap }) },
  });
  const manager = StealthKeyboardManager.getInstance();
  manager.getAppChordTable = () => [{ id: 'general:toggle-visibility', keyCode: 66, modifiers: 1 }];
  manager.setShortcutGuardEnabled(true);
  assert.deepEqual(calls, ['guards']);
  manager.stop();
  assert.deepEqual(calls, ['guards'], 'stop() is for typing: it leaves the guard on, as it should while the app runs');
  manager.stopForQuit();
  assert.deepEqual(calls, ['guards', 'ends']);
  manager.refreshShortcutGuard();
  manager.stopForQuit();
  assert.deepEqual(calls, ['guards', 'ends'], 'nothing starts it again');

  // Typing without focus holds the hook instead: that ends too, and the guard does not come back.
  Object.assign(manager, { active: true, shortcutGuardEnabled: true });
  calls.length = 0;
  manager.stopForQuit();
  assert.deepEqual([calls, manager.isActive()], [['ends'], false]);

  const main = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
  assert.match(main, /const endKeyboardHookForQuit = [^]{0,400}StealthKeyboardManager\.getInstance\(\)\.stopForQuit\(\);/);
  const wait = main.slice(main.indexOf('const deferQuitForLocalEmbeddingDrain = '), main.indexOf('app.on("before-quit", (event) => {'));
  const ends = wait.indexOf('endKeyboardHookForQuit();');
  assert.ok(ends > 0 && ends < wait.indexOf('shutdownAllForQuit('), 'before the wait for the local models');
  const quit = main.slice(main.indexOf('app.on("before-quit", (event) => {'));
  assert.ok(quit.indexOf('endKeyboardHookForQuit();') < quit.indexOf('cropperWindowHelper.dispose()'), 'and in a quit without a wait');
});
