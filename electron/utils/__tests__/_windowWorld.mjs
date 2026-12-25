// WindowHelper (and what else asks Electron for windows) over stand-in windows and screens.
//
//   const w = world({ platform: 'win32', displays: [screenAt(1, 0, 1280, 720)] });
//   const { WindowHelper } = w.load('WindowHelper.js');   // from dist-electron/electron
//
// `created` holds every window made; each keeps its bounds, visibility and calls.
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { repoRoot } from './_sourceSlices.mjs';

const DIR = path.join(repoRoot, 'no-such-folder');
/** Another built tree, for a comparison with an older version. */
const ROOT = process.env.NATIVELY_TEST_ROOT || repoRoot;

export function world({ platform, displays, tail = '' }) {
  const created = [];
  const nearest = (r) => displays.find((d) => r.x >= d.bounds.x && r.x < d.bounds.x + d.bounds.width) ?? displays[0];
  class FakeWindow extends EventEmitter {
    constructor(options = {}) {
      super();
      this.options = options; this.calls = []; this.visible = false; this.destroyed = false; this.minimum = [options.minWidth ?? 0, options.minHeight ?? 0];
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 600, height: options.height ?? 300 };
      this.webContents = new Proxy(Object.assign(new EventEmitter(), { id: created.length + 1, isDestroyed: () => this.destroyed, isLoading: () => false, isCrashed: () => false, getURL: () => 'x', send: (...a) => this.calls.push(['send', ...a]) }),
        { get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : () => undefined) });
      created.push(this);
      const proxy = new Proxy(this, { get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : (...a) => { t.calls.push([k, ...a]); return undefined; }) });
      this.proxy = proxy;
      return proxy;
    }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    isMinimized() { return false; }
    isMaximized() { return false; }
    isFullScreen() { return false; }
    isFocused() { return false; }
    getMinimumSize() { return this.minimum; }
    setMinimumSize(w, h) { this.minimum = [w, h]; this.calls.push(['setMinimumSize', w, h]); }
    getBounds() { return { ...this.bounds }; }
    getSize() { return [this.bounds.width, this.bounds.height]; }
    getPosition() { return [this.bounds.x, this.bounds.y]; }
    getContentSize() { return this.getSize(); }
    setBounds(b) { this.bounds = { ...this.bounds, ...b }; this.calls.push(['setBounds', b]); }
    setPosition(x, y) { Object.assign(this.bounds, { x, y }); }
    setSize(width, height) { Object.assign(this.bounds, { width, height }); }
    center() { const w = nearest(this.bounds).workArea; this.bounds.x = Math.round(w.x + (w.width - this.bounds.width) / 2); this.bounds.y = Math.round(w.y + (w.height - this.bounds.height) / 2); this.calls.push(['center']); }
    loadURL(u) { this.url = u; return Promise.resolve(); }
    loadFile() { return Promise.resolve(); }
    setFocusable(v) { this.calls.push(['setFocusable', v]); }
    show() { this.visible = true; this.calls.push(['show']); this.emit('show'); }
    showInactive() { this.visible = true; this.calls.push(['showInactive']); this.emit('show'); }
    hide() { if (!this.visible) return; this.visible = false; this.emit('hide'); }
    close() { let stop = false; this.emit('close', { preventDefault() { stop = true; } }); if (!stop) this.destroy(); }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.visible = false; this.emit('closed'); }
    static getFocusedWindow() { return null; }
    static getAllWindows() { return created.filter((w) => !w.destroyed); }
    static fromWebContents() { return null; }
  }
  const forgiving = (o) => new Proxy(o, { get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : () => undefined) });
  const electron = {
    app: forgiving(Object.assign(new EventEmitter(), { isPackaged: true, isReady: () => true, getAppPath: () => DIR, getPath: () => DIR + '/profile', getVersion: () => '0.0.0', whenReady: () => new Promise(() => {}), getName: () => 'Natively' })),
    BrowserWindow: FakeWindow, Menu: forgiving({}), Tray: FakeWindow, nativeTheme: forgiving({}), nativeImage: forgiving({}), systemPreferences: forgiving({}), shell: forgiving({}), dialog: forgiving({}), clipboard: forgiving({}), powerMonitor: new EventEmitter(), session: forgiving({}), safeStorage: forgiving({ isEncryptionAvailable: () => false }), contentTracing: forgiving({}), crashReporter: forgiving({}), net: forgiving({}), protocol: forgiving({}), desktopCapturer: forgiving({}), webContents: forgiving({ getAllWebContents: () => [] }),
    ipcMain: forgiving(new EventEmitter()),
    globalShortcut: forgiving({ isRegistered: () => false, register: () => true }),
    screen: Object.assign(new EventEmitter(), {
      getAllDisplays: () => displays, getPrimaryDisplay: () => displays[0], getCursorScreenPoint: () => ({ x: 5, y: 5 }),
      getDisplayNearestPoint: (p) => nearest(p), getDisplayMatching: (r) => nearest(r),
    }),
  };
  function load(rel) {
    const filename = path.join(ROOT, 'dist-electron/electron', rel);
    const localRequire = createRequire(filename);
    const m = { exports: {} };
    const inner = (id) => {
      if (id === 'electron') return electron;
      if (/\.node$|natively-audio|better-sqlite3|sqlite-vec|sharp|onnx|keytar|electron-updater/.test(id)) return forgiving({});
      return localRequire(id);
    };
    const original = Module._load;
    Module._load = function (request, ...rest) { return request === 'electron' ? electron : original.call(this, request, ...rest); };
    try {
      new Function('exports', 'require', 'module', '__filename', '__dirname', 'process', fs.readFileSync(filename, 'utf8') + tail)(
        m.exports, inner, m, filename, path.dirname(filename), Object.create(process, { platform: { value: platform }, resourcesPath: { value: DIR + '/resources' } }));
    } finally { Module._load = original; }
    return m.exports;
  }
  return { created, electron, load, FakeWindow };
}
export const screenAt = (id, x, width, height, taskbar = 48, scaleFactor = 1) => ({ id, bounds: { x, y: 0, width, height }, workArea: { x, y: 0, width, height: height - taskbar }, scaleFactor });
export const quiet = async (run) => { const { log, warn, error, info } = console; console.log = console.warn = console.error = console.info = () => {}; try { return await run(); } finally { Object.assign(console, { log, warn, error, info }); } };

/** An AppState that answers what WindowHelper asks, and nothing to the rest. */
export const appState = (over = {}) => forgivingState({
  getUndetectable: () => false, getIsMeetingActive: () => false, getDisguise: () => 'none', isQuitting: () => false, hasTray: () => true, getHideDockIcon: () => true, overlayCompanions: null,
  settingsWindowHelper: { getSettingsWindow: () => null, reposition() {} }, modelSelectorWindowHelper: { getWindow: () => null }, ...over,
});
const forgivingState = (o) => new Proxy(o, { get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : () => undefined) });

/** Text of a compiled method or run of methods of main.js, to be run with other neighbours. */
export function mainSlice(fromText, toText) {
  const text = fs.readFileSync(path.join(ROOT, 'dist-electron/electron/main.js'), 'utf8');
  const from = text.lastIndexOf(fromText);
  return text.slice(from, text.indexOf(toText, from));
}
