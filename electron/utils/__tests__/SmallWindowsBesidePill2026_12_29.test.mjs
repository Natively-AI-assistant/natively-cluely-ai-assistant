// The helpers of the small windows, built around a page the pill opened
// (2026-12-29; utils/smallWindowProcess.ts). The compiled helpers run here
// against fake windows, on macOS and on Windows (the helper gets its own
// `process`). Not executed on Windows.
//
// Run: node --test electron/utils/__tests__/SmallWindowsBesidePill2026_12_29.test.mjs  (after npm run build:electron)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { readSource, repoRoot } from './_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const compiled = (rel) => path.join(repoRoot, 'dist-electron/electron', rel);

const created = [];
const ipc = new EventEmitter();
let loads = () => Promise.resolve();
let displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 1 }];
let cursor = { x: 10, y: 10 };

// Electron keeps a given page inside the settings object it was handed, unseen
// (checked in Electron 43): the next window made with that object gets the same page.
const pageInside = new WeakMap();
class FakeWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.calls = [];
    this.visible = false;
    this.destroyed = false;
    this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width, height: options.height };
    if (options.webContents) pageInside.set(options.webPreferences, options.webContents);
    this.webContents = pageInside.get(options.webPreferences) ?? Object.assign(new EventEmitter(), {
      isDestroyed: () => this.destroyed,
      isCrashed: () => false,
      send: (channel) => this.calls.push(`send:${channel}`),
    });
    created.push(this);
    // Any other BrowserWindow method: recorded, no effect.
    return new Proxy(this, {
      get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : (...a) => { t.calls.push(k); return a.length ? undefined : null; }),
    });
  }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  getBounds() { return { ...this.bounds }; }
  setBounds(b) { this.bounds = { ...b }; this.calls.push('setBounds'); }
  setPosition(x, y) { this.bounds.x = x; this.bounds.y = y; }
  setSize(w, h) { this.bounds.width = w; this.bounds.height = h; }
  isAlwaysOnTop() { return true; }
  loadURL() { this.calls.push('loadURL'); return loads(); }
  show() { this.visible = true; this.calls.push('show'); this.emit('show'); }
  showInactive() { this.visible = true; this.calls.push('showInactive'); this.emit('show'); }
  hide() { this.visible = false; this.calls.push('hide'); }
  destroy() { if (this.destroyed) return; this.destroyed = true; this.visible = false; this.emit('closed'); }
}

const electron = {
  app: Object.assign(new EventEmitter(), { isPackaged: true, getAppPath: () => path.join(repoRoot, 'nowhere') }),
  BrowserWindow: FakeWindow,
  ipcMain: ipc,
  globalShortcut: { isRegistered: () => false, register: () => true, unregister: () => {} },
  nativeTheme: {},
  screen: {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[0],
    getCursorScreenPoint: () => cursor,
    getDisplayNearestPoint: () => displays[0],
    getDisplayMatching: () => displays[0],
  },
};

/** The compiled helper, evaluated with its own `process.platform`; the global one is untouched. */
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


/** What Electron's own handler passes on: a page that already runs in the pill's process. */
const givenPage = (own = {}) => Object.assign(new EventEmitter(), { id: 99, given: true, isDestroyed: () => false, isCrashed: () => false, send() {}, ...own });
const without = ({ webContents, ...rest }) => rest;

for (const platform of ['darwin', 'win32']) {
  for (const [file, name, live] of [
    ['SettingsWindowHelper.js', 'SettingsWindowHelper', (h) => h.getSettingsWindow()],
    ['ModelSelectorWindowHelper.js', 'ModelSelectorWindowHelper', (h) => h.getWindow()],
    ['CropperWindowHelper.js', 'CropperWindowHelper', null],
  ]) {
    test(`${platform}: ${name} builds the same window around a given page as with a process of its own`, () => {
      const Helper = loadHelper(file, platform)[name];
      const alone = new Helper(); alone.ahead().build(); const own = created.at(-1).options;
      const helper = new Helper(); const spec = helper.ahead(); const page = givenPage();
      assert.equal(spec.needed(), true);
      assert.deepEqual(spec.webPreferences, own.webPreferences, 'the page is made with the very settings the window asks for');
      const before = created.length;
      spec.build(page);
      assert.equal(created.length, before + 1);
      const { options } = created.at(-1);
      assert.equal(options.webContents, page);
      assert.deepEqual(without(options), own);
      assert.equal(options.show, false);
      assert.ok(created.at(-1).calls.includes('loadURL'), 'it loads its own page as always');
      assert.equal(spec.needed(), false, 'it is there now');
      if (live) assert.equal(live(helper).options, options);
      assert.equal(created.at(-1).webContents, page);
      created.at(-1).destroy();
      assert.equal(spec.needed(), true, 'and missing again once it is gone');
      spec.build(); // the replacement after a crash
      assert.notEqual(created.at(-1).webContents, page, 'the next window gets a page of its own, not the dead one');
    });
  }

  // ------------------------------------------------ pill and width toggle
  const url = 'file:///app/index.html';
  function overlay({ toggleHasContent = true } = {}) {
    const { WindowHelper } = loadHelper('WindowHelper.js', platform);
    const self = Object.create(WindowHelper.prototype); const order = []; const opened = [];
    const main = new FakeWindow({ width: 732, height: 300 });
    Object.assign(self, {
      overlayWindow: main, pillWindow: null, toggleWindow: null, contentProtection: true, toggleHasContent, pillSize: { width: 100, height: 40 }, togglePanelRight: 700,
      attachRendererDiagnostics: (w, tag) => order.push(`diagnostics:${tag}`), overlayPages: null,
      appState: { getOverlayMousePassthrough: () => true }, smallWindows: { open: (spec) => opened.push(spec) },
    });
    self.createOverlayAuxWindows(url);
    return { self, main, order, opened, pill: self.pillWindow };
  }

  test(`${platform}: the width toggle waits for the pill's page, then comes up beside it, complete`, () => {
    const { self, main, order, opened, pill } = overlay();
    assert.ok(pill); assert.equal(self.toggleWindow, null, 'the pill has no page yet that could open it'); assert.equal(opened.length, 0);
    main.visible = true;
    pill.webContents.emit('did-stop-loading');
    assert.equal(opened.length, 1); const [spec] = opened;
    assert.equal(spec.name, 'overlay-toggle'); assert.equal(spec.needed(), true);
    assert.deepEqual(spec.webPreferences, pill.options.webPreferences);
    const page = givenPage(); spec.build(page); const toggle = self.toggleWindow;
    assert.equal(toggle.options.webContents, page); assert.equal(spec.needed(), false);
    assert.deepEqual({ ...without(toggle.options), movable: true }, pill.options, 'as the pill, only not movable'); assert.equal(toggle.options.movable, false);
    assert.deepEqual(order, ['diagnostics:overlay-pill', 'diagnostics:overlay-toggle']);
    for (const call of ['setContentProtection', 'setAlwaysOnTop', 'loadURL', ...(platform === 'darwin' ? ['setParentWindow'] : [])]) assert.ok(toggle.calls.includes(call), call);
    assert.ok(toggle.calls.includes('setIgnoreMouseEvents'), 'a click-through overlay has a click-through toggle');
    assert.equal(toggle.isVisible(), true, 'the overlay is already up, so it shows at once');
    pill.webContents.emit('did-stop-loading'); assert.equal(opened.length, 1, 'a later reload of the pill asks for nothing');
  });

  test(`${platform}: a toggle that comes up before the meeting stays hidden, as does one with nothing to resize`, () => {
    const idle = overlay(); idle.pill.webContents.emit('did-stop-loading'); idle.opened[0].build(); assert.equal(idle.self.toggleWindow.isVisible(), false);
    const empty = overlay({ toggleHasContent: false }); empty.main.visible = true; empty.pill.webContents.emit('did-stop-loading'); empty.opened[0].build(); assert.equal(empty.self.toggleWindow.isVisible(), false);
  });

  test(`${platform}: the overlay closed before the toggle was there: none is built for it`, () => {
    const { self, main, opened, pill } = overlay(); pill.webContents.emit('did-stop-loading');
    main.destroy(); assert.equal(self.pillWindow, null); assert.equal(opened[0].needed(), false);
  });
}

// ------------------------------------------------ the click beside an open menu
for (const platform of ['darwin', 'win32']) {
  function menu() {
    const { WindowHelper } = loadHelper('WindowHelper.js', platform); const self = Object.create(WindowHelper.prototype); const opened = [];
    const main = new FakeWindow({ width: 732, height: 300 }); main.visible = true;
    Object.assign(self, { overlayWindow: main, pillWindow: null, toggleWindow: null, popoverCatcher: null, contentProtection: true, overlayPopoversOpen: new Set(['model']), appState: {}, smallWindows: { open: (spec) => opened.push(spec) } });
    self.syncPopoverCatcher();
    return { self, main, opened };
  }
  /** The blank page of the pill's process: runs what it is given, as the real one does. */
  const blankPage = (works = true) => givenPage({ ran: [], executeJavaScript(code) { this.ran.push(code); return works ? Promise.resolve(1) : Promise.reject(new Error('gone')); } });

  test(`${platform}: the window that waits for a click beside an open menu uses the pill's process, loads nothing and closes the menu`, async () => {
    const { self, opened } = menu(); assert.equal(self.popoverCatcher, null); assert.equal(opened.length, 1);
    const [spec] = opened; assert.equal(spec.name, 'popover-catcher'); assert.equal(spec.needed(), true);
    const page = blankPage(); const before = created.length; spec.build(page); const catcher = self.popoverCatcher;
    assert.equal(created.length, before + 1); assert.equal(catcher.options.webContents, page); assert.deepEqual(catcher.options.webPreferences, spec.webPreferences); assert.equal(spec.needed(), false);
    assert.equal(catcher.options.focusable, false); assert.ok(catcher.isVisible(), 'the menu is open, so it comes up at once'); assert.ok(!catcher.calls.includes('loadURL')); assert.ok(catcher.calls.includes('setContentProtection'));
    const heard = {}; let closed = 0; const body = { style: {} };
    new Function('window', 'document', page.ran.join(';'))({ addEventListener: (type, f, capture) => { heard[type] = [f, capture]; }, electronAPI: { dismissOverlayPopovers: () => { closed++; } } }, { body });
    heard.mousedown[0](); assert.equal(closed, 1); assert.equal(heard.mousedown[1], true); assert.match(body.style.cssText, /background:\s*transparent/);
    self.syncPopoverCatcher(); assert.equal(opened.length, 1, 'there already: not asked for again');
  });

  test(`${platform}: closed again before it was there: it stays hidden`, () => {
    const { self, opened } = menu(); self.overlayPopoversOpen.clear(); opened[0].build(blankPage()); assert.equal(self.popoverCatcher.isVisible(), false);
  });

  test(`${platform}: in a process of its own it loads its one line as before`, () => {
    const { self, opened } = menu(); opened[0].build(); assert.ok(self.popoverCatcher.calls.includes('loadURL')); assert.equal('webContents' in self.popoverCatcher.options, false); assert.ok(self.popoverCatcher.isVisible());
  });

  test(`${platform}: its page is gone, or never heard the line: it does not stay to swallow clicks`, async () => {
    // Not a fixed wait: on a busy computer 10 ms are over before the window is taken away.
    const gone = async (self) => { for (let i = 0; i < 500 && self.popoverCatcher; i++) await new Promise((r) => setTimeout(r, 10)); };
    const crash = menu(); const page = blankPage(); crash.opened[0].build(page); page.emit('render-process-gone', {}, { reason: 'crashed' }); await gone(crash.self); assert.equal(crash.self.popoverCatcher, null);
    crash.self.syncPopoverCatcher(); assert.equal(crash.opened.length, 2, 'the next menu gets a new one');
    const deaf = menu(); deaf.opened[0].build(blankPage(false)); await gone(deaf.self); assert.equal(deaf.self.popoverCatcher, null);
  });
}

test("the app's one window.open rule asks the small windows first and still denies the rest", () => {
  const main = readSource('electron/main.ts');
  const rule = main.slice(main.indexOf('contents.setWindowOpenHandler('), main.indexOf("contents.on('will-navigate'"));
  assert.match(rule, /smallWindows\.answer\(contents, details\)[\s\S]*sendLinkOutside\(details\.url, 'window\.open'\);\s*return \{ action: 'deny' \};/);
});

// The area picker covers every screen, and a window that waits unseen keeps its
// pictures (three of the window, one of the page's canvas): 84 MB reserved on a
// 13 inch Retina Mac, some 20 MB really in use. On macOS it waits at one pixel. Windows
// keeps its size: a resize there is not always placed where asked (mixed scale
// factors) and what it would save has not been measured.
const FULL = { x: 0, y: 0, width: 1440, height: 900 };
const ONE_PIXEL = { ...FULL, width: 1, height: 1 };
function picker(platform) {
  const helper = new (loadHelper('CropperWindowHelper.js', platform).CropperWindowHelper)();
  helper.preload();
  const win = created.at(-1);
  const ready = () => { win.emit('ready-to-show'); ipc.emit('cropper-ready', { sender: win.webContents }); };
  return { helper, win, ready };
}
// The size it had at each step that can be seen from outside.
function sizes(win) {
  const seen = [];
  for (const step of ['show', 'showInactive', 'hide']) {
    const real = win[step].bind(win);
    win[step] = () => { seen.push([step, win.getBounds()]); real(); };
  }
  return seen;
}

test('macOS: the area picker waits at one pixel, is full size when it is shown and small again once hidden', async () => {
  const { helper, win, ready } = picker('darwin');
  assert.deepEqual(win.getBounds(), ONE_PIXEL);
  const seen = sizes(win);
  ready();
  assert.deepEqual(win.getBounds(), ONE_PIXEL, 'being ready is no reason to grow');
  for (let time = 1; time <= 2; time++) {
    const selection = helper.showCropper(5000);
    assert.deepEqual(win.getBounds(), FULL, `selection ${time}`);
    ipc.emit('cropper-confirmed', { sender: win.webContents }, { x: 100, y: 50, width: 300, height: 200 });
    assert.deepEqual(await selection, { x: 100, y: 50, width: 300, height: 200 });
    assert.deepEqual(win.getBounds(), ONE_PIXEL, `after selection ${time}`);
  }
  assert.deepEqual(seen, [['showInactive', FULL], ['hide', FULL], ['showInactive', FULL], ['hide', FULL]], 'never resized while it can be seen');
  helper.dispose();
});

test('macOS: an area picker asked for while it still loads comes up full size', async () => {
  const { helper, win, ready } = picker('darwin');
  const seen = sizes(win);
  const selection = helper.showCropper(5000);
  assert.deepEqual(seen, []);
  ready();
  assert.deepEqual(seen, [['showInactive', FULL]]);
  ipc.emit('cropper-cancelled', { sender: win.webContents });
  assert.equal(await selection, null);
  assert.deepEqual(win.getBounds(), ONE_PIXEL);
  helper.dispose();
});

test('Windows: the area picker keeps its full size while it waits', async () => {
  const { helper, win, ready } = picker('win32');
  assert.deepEqual(win.getBounds(), FULL);
  ready();
  const seen = sizes(win);
  const selection = helper.showCropper(5000);
  win.calls.length = 0;
  ipc.emit('cropper-cancelled', { sender: win.webContents });
  assert.equal(await selection, null);
  assert.deepEqual(seen, [['showInactive', FULL], ['hide', FULL]]);
  assert.deepEqual(win.getBounds(), FULL);
  assert.ok(!win.calls.includes('setBounds'));
  helper.dispose();
});
