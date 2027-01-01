// Loads the COMPILED ipcHandlers with a stand-in Electron, no network and no
// child processes, so a test can call a handler the way a window does.
// Not a test file itself (no `.test.` in the name), so the runner skips it.
// NATIVELY_TEST_IPC_ROOT points a run at another build (the code before a fix).
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const compiled = (rel) => path.join(process.env.NATIVELY_TEST_IPC_ROOT || ROOT, 'dist-electron/electron', rel);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** An object that answers every method it does not define with undefined. */
export const stub = (target = {}) => new Proxy(target, {
  get: (t, key) => (key in t ? t[key] : key === 'then' ? undefined : () => undefined),
  set: (t, key, value) => { t[key] = value; return true; },
});

const noop = () => {};

/**
 * `appState` is what the handlers are given; anything it leaves out answers
 * undefined. `fetch` is the network (refused unless given). `inside` names
 * classes to hand out as `h.inside.<name>`: the compiled handlers carry their
 * own copy of every singleton, which a `require` of the service's file misses.
 */
export function loadHandlers({ appState = {}, fetch, electron = {}, inside = [] } = {}) {
  // The temp folder and the profile are this test's own.
  const userData = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'natively-ipc-')));
  const temp = path.join(userData, 'tmp');
  fs.mkdirSync(temp);
  Object.assign(process.env, { NATIVELY_TEST_USERDATA: userData, TMPDIR: temp, TEMP: temp, TMP: temp });
  net.Socket.prototype.connect = function refused() {
    process.nextTick(() => this.destroy(Object.assign(new Error('no network in this test'), { code: 'ECONNREFUSED' })));
    return this;
  };
  globalThis.fetch = fetch ?? (async () => { throw Object.assign(new Error('no network in this test'), { code: 'ECONNREFUSED' }); });

  const handlers = new Map();
  const listeners = new Map();
  const sends = [];
  const win = {
    id: 1, isDestroyed: () => false, isVisible: () => true,
    webContents: { id: 1, isDestroyed: () => false, send: (channel, data) => sends.push({ channel, data }) },
  };
  const fakeElectron = {
    app: {
      getPath: (name) => (name === 'temp' ? temp : userData), getAppPath: () => ROOT, isPackaged: false,
      getVersion: () => '0.0.0-test', getName: () => 'natively', getLocale: () => 'en',
      on: noop, once: noop, off: noop, removeAllListeners: noop,
      whenReady: () => Promise.resolve(), isReady: () => true, relaunch: noop, exit: noop, quit: noop,
      setLoginItemSettings: noop, getLoginItemSettings: () => ({}),
    },
    BrowserWindow: Object.assign(function BrowserWindow() {}, { getAllWindows: () => [win], getFocusedWindow: () => win, fromWebContents: () => win }),
    ipcMain: {
      handle: (channel, fn) => handlers.set(channel, fn), handleOnce: (channel, fn) => handlers.set(channel, fn),
      on: (channel, fn) => listeners.set(channel, fn), once: noop, off: noop, removeHandler: noop,
      removeListener: noop, removeAllListeners: noop, listenerCount: () => 0, emit: noop,
    },
    dialog: {}, desktopCapturer: {}, session: {}, Menu: {}, Tray: {}, clipboard: {}, utilityProcess: {},
    shell: { openExternal: async () => {}, openPath: async () => '', showItemInFolder: noop },
    systemPreferences: { getMediaAccessStatus: () => 'granted' },
    safeStorage: {
      isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'), getSelectedStorageBackend: () => 'basic_text',
    },
    nativeTheme: { on: noop, shouldUseDarkColors: true, themeSource: 'system' },
    screen: { on: noop, getAllDisplays: () => [], getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 10, height: 10 }, scaleFactor: 1 }) },
    globalShortcut: { register: () => true, unregister: noop, isRegistered: () => false },
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
    powerMonitor: { on: noop }, net: { request: () => { throw new Error('no network in this test'); } },
    ...electron,
  };
  const fakeNative = new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : function nativeStub() {}) });
  const originalLoad = Module._load;
  Module._load = function load(request, ...rest) {
    if (request === 'electron') return fakeElectron;
    if (/[\\/]native-module[\\/]index\.[^\\/]+\.node$/.test(request)) return fakeNative;
    return originalLoad.call(this, request, ...rest);
  };
  const state = stub(appState);
  const handed = {};
  // Built after the stand-ins are in place: a test's own app state may need compiled classes.
  const start = () => {
    const file = compiled('ipcHandlers.js');
    const loadJs = Module._extensions['.js'];
    if (inside.length) {
      Module._extensions['.js'] = (m, name) => (name === file
        ? m._compile(`${fs.readFileSync(name, 'utf8')}\n;${inside.map((n) => `init_${n}();`).join('')} module.exports.__inside = { ${inside.join(', ')} };`, name)
        : loadJs(m, name));
    }
    const loaded = require(file);
    Module._extensions['.js'] = loadJs;
    Object.assign(handed, loaded.__inside);
    loaded.initializeIpcHandlers(state);
  };
  const windowOf = (id) => {
    const sent = [];
    const sender = { id, send: (channel, data, meta) => sent.push(meta === undefined ? { channel, data } : { channel, data, meta }), isDestroyed: () => false, once: noop, on: noop, removeListener: noop, getURL: () => 'http://127.0.0.1/?window=overlay' };
    return { sent, event: { sender }, invoke: (channel, ...args) => handlers.get(channel)({ sender }, ...args), send: (channel, ...args) => listeners.get(channel)?.({ sender }, ...args) };
  };
  return {
    userData, temp, handlers, listeners, sends, win, electron: fakeElectron, state, start, windowOf, require, inside: handed,
    /** Remove the profile (the timers the handlers started are the caller's to outlive: end with process.exit). */
    remove: () => { try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ } },
  };
}
