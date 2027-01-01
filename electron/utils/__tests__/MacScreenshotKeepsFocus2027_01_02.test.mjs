// A screenshot leaves the keyboard with the window in front, on macOS as well.
//
// Measured in the real app on macOS (2027-01-02), with a window in front that logs
// its own focus and blur:
//   1. Area screenshot: the picker was shown with show() + focus(), so the window in
//      front had lost the focus for as long as the area was being picked (1.6 to 3.1 s).
//   2. The first full-screen screenshot after a start: while the pill and the overlay
//      were being hidden, the overlay became the key window for about 15 ms.
//
// Windows has had its own handling since #518 and must stay as it is; Linux still opens
// the picker with the focus. All three run here: the compiled helpers are evaluated with
// their own `process.platform`, the global one is untouched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { repoRoot } from './_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const compiled = (rel) => path.join(repoRoot, 'dist-electron/electron', rel);
const { hideWithoutKeyHandover } = require(compiled('utils/overlayKeyHandover.js'));

const ipc = new EventEmitter();
const created = [];
const shortcuts = new Map();
let escapeIsFree = true;

class FakeWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.calls = [];
    this.visible = false;
    this.focusable = true;
    this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 100, height: options.height ?? 100 };
    this.webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false, isCrashed: () => false, send() {} });
    created.push(this);
    return new Proxy(this, { get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : () => undefined) });
  }
  isDestroyed() { return false; }
  isVisible() { return this.visible; }
  getBounds() { return { ...this.bounds }; }
  setBounds(b) { this.bounds = { ...b }; }
  loadURL() { return Promise.resolve(); }
  isFocusable() { return this.focusable; }
  setFocusable(v) { this.focusable = v; this.calls.push(`setFocusable(${v})`); }
  focus() { this.calls.push('focus'); }
  show() { this.visible = true; this.calls.push('show'); }
  showInactive() { this.visible = true; this.calls.push('showInactive'); }
  hide() { this.visible = false; this.calls.push('hide'); }
  destroy() {}
}

const display = { id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 1 };
const electron = {
  app: Object.assign(new EventEmitter(), { isPackaged: true, getAppPath: () => path.join(repoRoot, 'nowhere') }),
  BrowserWindow: FakeWindow,
  ipcMain: ipc,
  nativeTheme: {},
  globalShortcut: {
    isRegistered: (key) => shortcuts.has(key),
    register: (key, fn) => { if (!escapeIsFree) return false; shortcuts.set(key, fn); return true; },
    unregister: (key) => { shortcuts.delete(key); },
  },
  screen: {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getCursorScreenPoint: () => ({ x: 10, y: 10 }),
    getDisplayNearestPoint: () => display,
  },
};

function loadHelper(file, platform) {
  const filename = compiled(file);
  const localRequire = createRequire(filename);
  const load = Module._load;
  const fakeProcess = Object.create(process, { platform: { value: platform } });
  const m = { exports: {} };
  const inner = (id) => {
    if (id === 'electron') return electron;
    if (/nativeModuleLoader/.test(id)) return { loadNativeModule: () => null };
    if (/StealthKeyboardManager/.test(id)) return { StealthKeyboardManager: { getInstance: () => ({ stop() {} }) } };
    if (/preloadBridgeGuard/.test(id)) return { attachPreloadBridgeGuard() {} };
    return localRequire(id);
  };
  Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };
  try {
    new Function('exports', 'require', 'module', '__filename', '__dirname', 'process', fs.readFileSync(filename, 'utf8'))(
      m.exports, inner, m, filename, path.dirname(filename), fakeProcess,
    );
  } finally {
    Module._load = load;
  }
  return m.exports;
}

/** Opens the picker on `platform` and hands over its window; always cleaned up. */
async function withPicker(platform, run) {
  shortcuts.clear();
  const { CropperWindowHelper } = loadHelper('CropperWindowHelper.js', platform);
  const helper = new CropperWindowHelper();
  try {
    const picked = helper.showCropper(5000);
    const win = created.at(-1);
    win.emit('ready-to-show');
    ipc.emit('cropper-ready', { sender: helper.getCropperWindow().webContents });
    await run({ win, picked, helper });
  } finally {
    helper.dispose();
    escapeIsFree = true;
  }
}

// ------------------------------------------------------------- the area picker

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: the area picker opens without the focus, and Escape still cancels it`, async () => {
    await withPicker(platform, async ({ win, picked }) => {
      assert.ok(win.calls.includes('showInactive'), win.calls.join(','));
      assert.ok(!win.calls.includes('show') && !win.calls.includes('focus'), `it took the focus: ${win.calls.join(',')}`);
      assert.ok(shortcuts.has('Escape'), 'its page has no keyboard: Escape must be caught for it');
      shortcuts.get('Escape')();
      assert.equal(await picked, null);
      assert.equal(win.visible, false);
      assert.equal(shortcuts.has('Escape'), false, 'the next Escape belongs to the window in front again');
    });
  });
}

test('darwin: a click into the picker does not give it the focus either', async () => {
  await withPicker('darwin', async ({ win }) => {
    const blocked = win.calls.indexOf('setFocusable(false)');
    assert.ok(blocked !== -1 && blocked < win.calls.indexOf('showInactive'), win.calls.join(','));
  });
});

test('darwin: another app holds Escape: the picker takes the focus, so that it can be cancelled', async () => {
  await withPicker('darwin', async ({ win, picked, helper }) => {
    // The first one opened without the focus and left the window not focusable.
    ipc.emit('cropper-cancelled', {});
    assert.equal(await picked, null);
    assert.equal(win.focusable, false);
    win.calls.length = 0;
    escapeIsFree = false;
    const next = helper.showCropper(5000);
    assert.equal(shortcuts.has('Escape'), false);
    assert.deepEqual(win.calls.filter((c) => c !== 'hide'), ['setFocusable(true)', 'show', 'focus']);
    ipc.emit('cropper-cancelled', {});
    assert.equal(await next, null);
  });
});

test('linux: the picker opens as before, with the focus and without a global Escape', async () => {
  await withPicker('linux', async ({ win, picked }) => {
    assert.ok(win.calls.includes('show') && win.calls.includes('focus'), win.calls.join(','));
    assert.equal(shortcuts.has('Escape'), false);
    ipc.emit('cropper-cancelled', {});
    assert.equal(await picked, null);
  });
});

// ------------------------------------------------- hiding the pill and the overlay

function overlayFixture({ visible = true, focused = false, focusable = true, destroyed = false } = {}) {
  const log = [];
  return {
    log,
    overlay: {
      isDestroyed: () => destroyed,
      isVisible: () => visible,
      isFocused: () => focused,
      isFocusable: () => focusable,
      setFocusable: (v) => { focusable = v; log.push(`focusable=${v}`); },
    },
  };
}

test('macOS: the overlay cannot take the keyboard until everything is hidden', () => {
  const { log, overlay } = overlayFixture();
  hideWithoutKeyHandover(overlay, () => log.push('hide'), 'darwin');
  assert.deepEqual(log, ['focusable=false', 'hide', 'focusable=true']);
});

test('macOS: an overlay stays focusable when hiding fails', () => {
  const { log, overlay } = overlayFixture();
  assert.throws(() => hideWithoutKeyHandover(overlay, () => { throw new Error('gone'); }, 'darwin'), /gone/);
  assert.deepEqual(log, ['focusable=false', 'focusable=true']);
});

test('the overlay is left alone on Windows and Linux, and where there is nothing to guard', () => {
  const cases = [
    ['win32', {}], ['linux', {}],
    ['darwin', { focused: true }], ['darwin', { visible: false }], ['darwin', { focusable: false }], ['darwin', { destroyed: true }],
  ];
  for (const [platform, state] of cases) {
    const { log, overlay } = overlayFixture(state);
    hideWithoutKeyHandover(overlay, () => log.push('hide'), platform);
    assert.deepEqual(log, ['hide'], `${platform} ${JSON.stringify(state)}`);
  }
  let hidden = 0;
  hideWithoutKeyHandover(null, () => { hidden += 1; }, 'darwin');
  assert.equal(hidden, 1);
});

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: hideMainWindow, which every screenshot uses, hides the pill and then the overlay in that one step`, () => {
    const { WindowHelper } = loadHelper('WindowHelper.js', platform);
    const log = [];
    const win = (name) => ({
      visible: true,
      isDestroyed: () => false,
      isVisible() { return this.visible; },
      isFocused: () => false,
      focusable: true,
      isFocusable() { return this.focusable; },
      setFocusable(v) { this.focusable = v; log.push(`${name} focusable=${v}`); },
      setOpacity() {},
      hide() { this.visible = false; log.push(`${name} hide`); },
    });
    const overlay = win('overlay');
    const pill = win('pill');
    const helper = Object.assign(Object.create(WindowHelper.prototype), {
      stopStealthTyping() {},
      launcherWindow: null,
      overlayWindow: overlay,
      pillWindow: pill,
      toggleWindow: null,
      applyOverlayAuxVisibility: () => pill.hide(),
      setWindowVisible() {},
    });
    helper.hideMainWindow();
    assert.deepEqual(
      log,
      platform === 'darwin'
        ? ['overlay focusable=false', 'pill hide', 'overlay hide', 'overlay focusable=true']
        : ['pill hide', 'overlay hide'],
    );
  });
}
