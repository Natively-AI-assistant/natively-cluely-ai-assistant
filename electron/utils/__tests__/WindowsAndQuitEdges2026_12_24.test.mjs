// Windows and quitting, at their edges (2026-12-24): a notepad meeting's hidden
// overlay, a meeting started from a notification with no windows open, a second
// Quit while the first is still finishing, and the notepad window while it is
// loading or after its screen is gone.
//
// Compiled classes and code cut out of main.ts run on fake windows. The notepad
// is driven for macOS and Windows; not executed on Windows.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { blockFrom, braceBlock, readSource, repoRoot } from './_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const compiled = (rel) => path.join(repoRoot, 'dist-electron/electron', rel);
const main = readSource('electron/main.ts');
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-windows-'));
after(() => fs.rmSync(userData, { recursive: true, force: true }));

let displays = [];
const screenAt = (x, width = 1440) => ({ id: x + 1, bounds: { x, y: 0, width, height: 900 }, workArea: { x, y: 0, width, height: 900 }, scaleFactor: 1 });
const created = [];

class FakeWindow extends EventEmitter {
  constructor(options = {}) {
    super();
    this.calls = [];
    this.visible = false;
    this.destroyed = false;
    this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 600, height: options.height ?? 300 };
    this.webContents = Object.assign(new EventEmitter(), { id: created.length, isDestroyed: () => this.destroyed, send: (...a) => this.calls.push(['send', ...a]) });
    created.push(this);
    return new Proxy(this, {
      get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : (...a) => { t.calls.push([k, ...a]); return undefined; }),
    });
  }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  isMinimized() { return false; }
  getBounds() { return { ...this.bounds }; }
  setBounds(b) { this.bounds = { ...this.bounds, ...b }; }
  loadURL() { return FakeWindow.load(); }
  show() { this.visible = true; this.emit('show'); }
  showInactive() { this.visible = true; this.emit('show'); }
  hide() { this.visible = false; this.emit('hide'); }
  destroy() { if (this.destroyed) return; this.destroyed = true; this.visible = false; this.emit('closed'); }
  static load = () => Promise.resolve();
}

/** `object`, with every method it does not have as a no-op. */
const forgiving = (object) => new Proxy(object, { get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : () => undefined) });

const electron = {
  app: forgiving(Object.assign(new EventEmitter(), { isPackaged: true, isReady: () => true, getAppPath: () => path.join(repoRoot, 'nowhere'), getPath: () => userData, getVersion: () => '0.0.0' })),
  BrowserWindow: FakeWindow,
  Menu: forgiving({}),
  nativeTheme: forgiving({}),
  systemPreferences: forgiving({}),
  ipcMain: new EventEmitter(),
  globalShortcut: forgiving({ isRegistered: () => false, register: () => true }),
  screen: Object.assign(new EventEmitter(), {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[0],
    getCursorScreenPoint: () => ({ x: 5, y: 5 }),
    getDisplayNearestPoint: () => displays[0],
    getDisplayMatching: () => displays[0],
  }),
};

function load(file, platform = process.platform) {
  const filename = compiled(file);
  const localRequire = createRequire(filename);
  const original = Module._load;
  const m = { exports: {} };
  const inner = (id) => {
    if (id === 'electron') return electron;
    if (/preloadBridgeGuard/.test(id)) return { attachPreloadBridgeGuard() {} };
    if (/StealthKeyboardManager/.test(id)) return { StealthKeyboardManager: { getInstance: () => ({ stop() {}, isActive: () => false, stopIfTarget() {}, setNotesWindow() {} }) } };
    if (/nativeModuleLoader/.test(id)) return { loadNativeModule: () => null };
    return localRequire(id);
  };
  Module._load = function (request, ...rest) { return request === 'electron' ? electron : original.call(this, request, ...rest); };
  try {
    new Function('exports', 'require', 'module', '__filename', '__dirname', 'process', fs.readFileSync(filename, 'utf8'))(
      m.exports, inner, m, filename, path.dirname(filename), Object.create(process, { platform: { value: platform } }),
    );
  } finally {
    Module._load = original;
  }
  return m.exports;
}

const quietly = async (run) => {
  const { log, warn, error } = console;
  console.log = console.warn = console.error = () => {};
  try { return await run(); } finally { Object.assign(console, { log, warn, error }); }
};

// ----------------------------------------------- a notepad meeting's overlay

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: a hidden overlay counts as hidden, so the first Toggle Visibility shows it`, () => quietly(async () => {
    displays = [screenAt(0)];
    const { WindowHelper } = load('WindowHelper.js', platform);
    const helper = new WindowHelper({ getUndetectable: () => false, recordNativeOomOutboundIpc() {}, getIsMeetingActive: () => true });
    helper.launcherWindow = new FakeWindow();
    helper.overlayWindow = new FakeWindow();
    const heard = [];
    helper.onVisibilityChange((v) => heard.push(v));
    helper.switchToOverlay(true);
    assert.equal(helper.isVisible(), true);
    helper.hideMainWindow();
    heard.length = 0;

    helper.switchToOverlay(undefined, { hidden: true });
    assert.equal(helper.overlayWindow.isVisible(), false);
    assert.equal(helper.isVisible(), false);
    assert.deepEqual(heard, [], 'and nobody is told it came up');
    helper.toggleMainWindow();
    assert.equal(helper.overlayWindow.isVisible(), true, 'one press');
    assert.equal(helper.isVisible(), true);
    clearTimeout(helper.opacityTimeout);
  }));
}

// --------------------------- a meeting started from a notification (macOS)

function requestStart({ launcher, start }) {
  const calls = [];
  const appState = {
    getWindowHelper: () => ({ getLauncherWindow: () => launcher, switchToLauncher: (inactive) => calls.push(['launcher', inactive]) }),
    createWindow: (opts) => calls.push(['create', opts]),
    startMeeting: (meta) => { calls.push(['start', meta?.title]); return start(); },
  };
  const src = `(${main.slice(main.indexOf('(req: MeetingStartRequest) => {'), main.indexOf('(req: MeetingStartRequest) => {'))}${blockFrom(main, '(req: MeetingStartRequest) => {')})`;
  const { code } = transformSync(src, { loader: 'ts', target: 'es2022' });
  const run = new Function('appState', 'hasLiveRenderer', 'console', `return ${code}`)(appState, () => true, { error() {} });
  return { run, calls };
}

test('with every window closed, the windows are built before the meeting starts, and the launcher stays back', async () => {
  const none = requestStart({ launcher: null, start: async () => {} });
  none.run({ title: 'Standup', calendarEventId: 'e1' });
  await flush();
  assert.deepEqual(none.calls, [['create', { forMeeting: true }], ['start', 'Standup']]);

  const failed = requestStart({ launcher: null, start: async () => { throw new Error('no'); } });
  failed.run({});
  await flush();
  assert.deepEqual(failed.calls.at(-1), ['launcher', true], 'a start that fails leaves something on screen, without taking focus');

  const sent = [];
  const open = requestStart({ launcher: { webContents: { send: (...a) => sent.push(a) } }, start: async () => {} });
  open.run({ title: 'Standup' });
  await flush();
  assert.deepEqual(open.calls, []);
  assert.equal(sent[0][0], 'meeting:start-request');

  const create = readSource('electron/WindowHelper.ts');
  const ready = braceBlock(create, create.indexOf("this.launcherWindow.once('ready-to-show'"));
  assert.match(ready, /if \(opts\?\.forMeeting\) return;\s*this\.switchToLauncher\(opts\?\.inactive\);/);
});

// ------------------------------------------------------------------- quitting

test('Quit asked for twice: the second waits for the first, and the app quits once the models have stopped', async () => {
  let finish;
  const done = [];
  const source = main.slice(main.indexOf('let localEmbeddingQuitDrainStarted = false;'), main.indexOf('app.on("before-quit"'));
  const { code } = transformSync(source, { loader: 'ts', target: 'es2022' });
  const fakes = {
    './rag/providers/LocalEmbeddingProvider': { LocalEmbeddingProvider: { hasInFlightWorkForQuit: () => true, shutdownAllForQuit: () => new Promise((r) => { finish = () => r(['idle']); }) } },
    './utils/onnxWorkerShutdown': { liveOnnxWorkerCount: () => 1, retireAllOnnxWorkers: async () => ({ asked: 1, stillAlive: 0 }) },
    './services/StealthKeyboardManager': { StealthKeyboardManager: { getInstance: () => ({ stopForQuit: () => hookEnds++ }) } },
  };
  let hookEnds = 0;
  const defer = new Function('require', 'app', 'appState', 'console', `${code}; return deferQuitForLocalEmbeddingDrain;`)(
    (id) => fakes[id], { quit: () => done.push(defer(event())) }, { setQuitting() {} }, { log() {}, warn() {} },
  );
  const event = () => ({ prevented: 0, preventDefault() { this.prevented++; } });
  const first = event();
  const second = event();
  assert.equal(defer(first), true);
  assert.equal(defer(second), true);
  assert.deepEqual([first.prevented, second.prevented], [1, 1]);
  assert.deepEqual(done, []);
  assert.equal(hookEnds, 1, 'the keyboard is free while it waits');
  finish();
  await flush();
  assert.deepEqual(done, [false], 'the quit it asks for itself goes through');
});

test('the shutdown is recorded while the database is still open', () => {
  const quit = blockFrom(main, 'app.on("before-quit"');
  const record = quit.indexOf('recordAppShutdown()');
  assert.ok(record !== -1 && record < quit.indexOf('dbMgr.close?.()'));
  assert.equal(main.split('recordAppShutdown();').length - 1, 1, 'and once');
});

// ---------------------------------------------------------------- the notepad

for (const platform of ['darwin', 'win32']) {
  const notes = () => {
    const { NotesWindowHelper } = load('NotesWindowHelper.js', platform);
    return new NotesWindowHelper();
  };

  test(`${platform}: the notepad comes up once painted; a second click or a screenshot meanwhile takes it back`, () => quietly(async () => {
    displays = [screenAt(0)];
    const helper = notes();
    assert.equal(helper.toggle(), true);
    const win = created.at(-1);
    assert.equal(win.isVisible(), false);
    assert.equal(helper.isOpening(), true);
    assert.equal(helper.toggle(), false, 'the second click');
    win.emit('ready-to-show');
    assert.equal(win.isVisible(), false);

    const again = notes();
    again.open({ activate: false });
    const late = created.at(-1);
    again.hide(false); // a screenshot starts
    late.emit('ready-to-show');
    assert.equal(late.isVisible(), false);
    again.open({ activate: false }); // and is over
    assert.equal(late.isVisible(), true);
    assert.equal(again.isOpening(), false);
    assert.equal(again.toggle(), false);
    assert.equal(late.isVisible(), false);
  }));

  test(`${platform}: a notepad hidden on a screen that is gone comes back on one that is there`, () => quietly(async () => {
    displays = [screenAt(0), screenAt(1440)];
    const helper = notes();
    helper.open({ activate: false });
    const win = created.at(-1);
    win.emit('ready-to-show');
    win.setBounds({ x: 2000, y: 100, width: 380, height: 500 });
    helper.hide(false);
    helper.open({ activate: false });
    assert.equal(win.getBounds().x, 2000, 'left where it was while its screen is there');
    win.setBounds({ x: -200, y: 100, width: 380, height: 500 });
    helper.hide(false);
    helper.open({ activate: false });
    assert.equal(win.getBounds().x, -200, 'and half off the edge, if the user put it there');

    win.setBounds({ x: 2000, y: 100, width: 380, height: 500 });
    helper.hide(false);
    displays = [screenAt(0)];
    helper.open({ activate: false });
    const { x, width } = win.getBounds();
    assert.ok(x >= 0 && x + width <= 1440, `x ${x}`);
    assert.equal(win.isVisible(), true);
  }));

  test(`${platform}: a notepad whose page cannot be loaded is not kept`, () => quietly(async () => {
    displays = [screenAt(0)];
    FakeWindow.load = () => Promise.reject(Object.assign(new Error('x'), { code: 'ERR_FILE_NOT_FOUND' }));
    try {
      const helper = notes();
      helper.open({ activate: false });
      const dead = created.at(-1);
      await flush();
      assert.equal(dead.isDestroyed(), true);
      assert.equal(helper.getWindow(), null);
      FakeWindow.load = () => Promise.resolve();
      helper.open({ activate: false });
      created.at(-1).emit('ready-to-show');
      assert.notEqual(created.at(-1), dead);
      assert.equal(helper.isVisible(), true);
    } finally {
      FakeWindow.load = () => Promise.resolve();
    }
  }));
}
