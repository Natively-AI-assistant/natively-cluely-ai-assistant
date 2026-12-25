// "Restart and update" on macOS (2026-12-25).
//
// Electron closes every window first and sends before-quit after that; it says
// before-quit-for-update when it begins. The notes window only hides when it is
// closed, and learned of the quit from before-quit alone. So once it had been
// opened, the button closed the other windows and the app neither quit nor
// updated. In real Electron with the real updater: reached after 5 ms without
// the notes window, never with it. An overlay that is up refused the same way.
//
// On Windows the updater says it right before app.quit(): nothing changes there.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { braceBlock, readSource, repoRoot } from './_sourceSlices.mjs';

const AREA = { x: 0, y: 0, width: 1500, height: 900 };
class FakeWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.webContents = Object.assign(new EventEmitter(), { isCrashed: () => false, isDestroyed: () => false, send() {}, setWindowOpenHandler() {}, session: {} });
    return new Proxy(this, { get: (target, name) => (name in target ? target[name] : typeof name === 'string' && /^(set|move|focus|blur|hide|show)/.test(name) ? () => {} : undefined) });
  }
  isDestroyed() { return !!this.destroyed; }
  isVisible() { return false; }
  getBounds() { return { x: 40, y: 40, width: 300, height: 400 }; }
  loadURL() { return Promise.resolve(); }
  getNativeWindowHandle() { return Buffer.alloc(8); }
  /** As Electron does it: closed, unless a listener refuses. */
  close() {
    let refused = false;
    this.emit('close', { preventDefault() { refused = true; } });
    if (!refused) { this.destroyed = true; this.emit('closed'); }
  }
}
const electron = {
  app: Object.assign(new EventEmitter(), { isPackaged: true, getAppPath: () => repoRoot, getPath: () => '/nowhere', getVersion: () => '0' }),
  autoUpdater: new EventEmitter(),
  BrowserWindow: FakeWindow,
  screen: { getAllDisplays: () => [{ id: 1, workArea: AREA, bounds: AREA }], getPrimaryDisplay: () => ({ workArea: AREA }), on() {} },
  ipcMain: { on() {}, handle() {} }, nativeTheme: { on() {} }, systemPreferences: {},
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };
const { NotesWindowHelper } = createRequire(import.meta.url)(path.join(repoRoot, 'dist-electron/electron/NotesWindowHelper.js'));
Module._load = load;

function notesWindow() {
  const it = new NotesWindowHelper();
  it.readState = () => null;
  it.saveState = () => {};
  it.stealthTyping = () => null;
  return it.createWindow();
}

test('the user closes it: it hides', () => {
  const win = notesWindow();
  win.close();
  assert.equal(win.isDestroyed(), false);
});

for (const [what, say] of [['an update begins', () => electron.autoUpdater.emit('before-quit-for-update')], ['the app quits', () => electron.app.emit('before-quit')]]) {
  test(`${what}: it closes`, () => {
    const win = notesWindow();
    say();
    win.close();
    assert.equal(win.isDestroyed(), true);
  });
}

test('main counts the update as quitting from its beginning, and the overlay closes then', () => {
  const main = readSource('electron/main.ts');
  assert.match(main, /nativeUpdater\?\.once\('before-quit-for-update', \(\) => appState\.setQuitting\(true\)\);/);
  const helper = readSource('electron/WindowHelper.ts');
  const close = braceBlock(helper, helper.indexOf("this.overlayWindow.on('close'"));
  assert.ok(close.indexOf('this.appState.isQuitting()') < close.indexOf('e.preventDefault()'));
});

test('no other window refuses to close', () => {
  // Whoever adds one: it has to let an update close it (see above).
  const refusing = ['electron/WindowHelper.ts', 'electron/NotesWindowHelper.ts', 'electron/SettingsWindowHelper.ts', 'electron/ModelSelectorWindowHelper.ts', 'electron/CropperWindowHelper.ts', 'electron/main.ts']
    .flatMap((file) => [...readSource(file).matchAll(/(\w+)\.on\('close'/g)].map((m) => `${path.basename(file)} ${m[1]}`));
  assert.deepEqual(refusing.sort(), ['NotesWindowHelper.ts win', 'WindowHelper.ts launcherWindow', 'WindowHelper.ts overlayWindow']);
});
