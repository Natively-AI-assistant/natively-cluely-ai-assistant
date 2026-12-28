// 2026-12-28: the pages of all windows were ended from outside (Task Manager on Windows, every helper process at once
// on macOS) on three 3.3.3 installs, and the app ran on without them, once for 14 hours. That is not a crash, so
// nothing loads them again, which is right. But opening the app again showed the same dead windows, empty.
//
// Checked in a real Electron window: shown again a killed page stays dead, reloadIgnoringCache() brings it back.
//
// Run: node scripts/build-electron.js && node --test electron/utils/__tests__/DeadWindowsReopen2026_12_28.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { braceBlock, readSource, repoRoot } from './_sourceSlices.mjs';

const anything = () => new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : anything()), apply: () => undefined, construct: () => ({}) });
const AREA = { x: 0, y: 0, width: 1500, height: 900 };
const electron = {
  app: Object.assign(new EventEmitter(), { isPackaged: true, getAppPath: () => repoRoot, getPath: () => '/nowhere', getVersion: () => '0', getName: () => 'x', focus() {}, whenReady: () => new Promise(() => {}) }),
  BrowserWindow: class { static getAllWindows() { return []; } static getFocusedWindow() { return null; } },
  screen: { getDisplayMatching: () => ({ id: 1, workArea: AREA, bounds: AREA }), getPrimaryDisplay: () => ({ id: 1, workArea: AREA, bounds: AREA }), getAllDisplays: () => [], getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ id: 1, workArea: AREA, bounds: AREA }), on() {} },
  globalShortcut: anything(), Menu: anything(), systemPreferences: anything(), ipcMain: { on() {}, handle() {} }, nativeTheme: anything(), powerMonitor: anything(), shell: anything(), safeStorage: anything(),
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };
const require = createRequire(import.meta.url);
const { revivePages } = require(path.join(repoRoot, 'dist-electron/electron/utils/rendererLiveness.js'));
const { WindowHelper } = require(path.join(repoRoot, 'dist-electron/electron/WindowHelper.js'));
const { SettingsWindowHelper } = require(path.join(repoRoot, 'dist-electron/electron/SettingsWindowHelper.js'));

function page({ dead = false, destroyed = false } = {}) {
  const it = { reloads: 0, shown: false };
  const contents = { isDestroyed: () => destroyed, isCrashed: () => dead, reloadIgnoringCache() { it.reloads++; dead = false; }, send() {}, on() {} };
  const win = { isDestroyed: () => destroyed, webContents: contents, isVisible: () => it.shown, isMinimized: () => false, getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }), getMinimumSize: () => [1, 1],
    show() { assert.equal(contents.isCrashed(), false, 'shown while its page is dead'); it.shown = true; }, showInactive() { win.show(); }, hide() { it.shown = false; } };
  it.win = new Proxy(win, { get: (t, k) => (k in t ? t[k] : typeof k === 'string' ? () => {} : undefined) });
  return it;
}

test('revivePages: only windows that are there with a dead page', () => {
  const [dead, alive, gone] = [page({ dead: true }), page(), page({ dead: true, destroyed: true })];
  assert.equal(revivePages([dead.win, alive.win, gone.win, null, undefined]), 1);
  assert.deepEqual([dead.reloads, alive.reloads, gone.reloads], [1, 0, 0]);
  const broken = { isDestroyed: () => false, webContents: { isDestroyed: () => false, isCrashed: () => true, reloadIgnoringCache() { throw new Error('gone'); } } };
  assert.equal(revivePages([broken]), 0, 'a window torn down meanwhile stops nothing');
});

const appState = () => new Proxy({ getUndetectable: () => false, isQuitting: () => false }, { get: (t, k) => t[k] ?? (() => undefined) });
function helper(mode, dead) {
  const it = Object.create(WindowHelper.prototype);
  const w = { launcher: page({ dead }), overlay: page({ dead }), pill: page({ dead }), toggle: page({ dead }) };
  Object.assign(it, { appState: appState(), currentWindowMode: mode, isWindowVisible: false, launcherWindow: w.launcher.win, overlayWindow: w.overlay.win, pillWindow: w.pill.win, toggleWindow: w.toggle.win, pillSize: { width: 100, height: 30 } });
  return { it, w };
}

for (const mode of ['launcher', 'overlay']) {
  for (const how of ['centerAndShowWindow', 'showMainWindow']) {
    test(`${mode}, ${how}: the pages are loaded again before a window shows`, () => {
      const { it, w } = helper(mode, true);
      try { it[how](); } catch (e) { if (/shown while/.test(e.message)) throw e; /* the rest of the show needs a real window */ }
      assert.deepEqual(Object.values(w).map((p) => p.reloads), [1, 1, 1, 1]);
    });
  }
  test(`${mode}: living pages are not loaded again`, () => {
    const { it, w } = helper(mode, false);
    try { it.centerAndShowWindow(); } catch { /* as above */ }
    assert.deepEqual(Object.values(w).map((p) => p.reloads), [0, 0, 0, 0]);
  });
}

test('quick settings: a dead one is loaded again as it opens', () => {
  const it = Object.create(SettingsWindowHelper.prototype);
  const p = page({ dead: true });
  Object.assign(it, { settingsWindow: p.win, readiness: null, windowHelper: null });
  try { it.showWindow(10, 10); } catch (e) { if (/shown while/.test(e.message)) throw e; }
  assert.equal(p.reloads, 1);
});

test('the Dock icon on macOS too, where a dead window that is up counts as visible', () => {
  const main = readSource('electron/main.ts');
  const activate = braceBlock(main, main.indexOf('app.on("activate"'));
  assert.ok(activate.indexOf('reviveDeadPages()') > 0 && activate.indexOf('reviveDeadPages()') < activate.indexOf('appState.isVisible()'));
});

test('nothing brings them back on its own: a kill from outside stays one', () => {
  const main = readSource('electron/main.ts');
  const gone = braceBlock(main, main.indexOf("app.on('render-process-gone'"));
  assert.ok(!gone.includes('reviveDeadPages'));
});
