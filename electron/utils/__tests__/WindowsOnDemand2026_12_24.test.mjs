// The model picker, the quick settings popup and the cropper are created when
// the overlay first comes up, or on first use, not at launch (2026-12-24).
//
// What that must not break: a window asked for while it is still loading is
// shown once, only when it is painted, has its platform attributes and its page
// is up, at the place it was asked for; and not at all if the user changed
// their mind. Before, all three had seconds of launch to load, so a too-early
// show was unreachable in practice.
//
// The compiled helpers run here against fake windows. The cropper has a Windows
// arm (showInactive, never focus) and a macOS one: both are driven, by giving
// the helper module its own `process`. Not executed on Windows.

import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { methodBody, readSource, repoRoot } from './_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const compiled = (rel) => path.join(repoRoot, 'dist-electron/electron', rel);
const { WindowReadiness } = require(compiled('utils/windowReadiness.js'));
const { OverlayCompanions } = require(compiled('utils/overlayCompanions.js'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- the gate

test('a window is shown only when it is painted AND its page is up, in either order', () => {
  for (const order of [['markPainted', 'markPageReady'], ['markPageReady', 'markPainted']]) {
    const r = new WindowReadiness();
    let shown = 0;
    r.whenReady(() => shown++);
    r[order[0]]();
    assert.equal(shown, 0, `${order[0]} alone must not show it`);
    r[order[1]]();
    assert.equal(shown, 1);
    r.markPageReady();
    r.markPainted();
    assert.equal(shown, 1, 'later reports must not show it again');
    r.dispose();
  }
});

test('a ready window is shown at once; the last ask wins; a cancelled one never comes up', () => {
  const r = new WindowReadiness();
  const calls = [];
  r.whenReady(() => calls.push('first'));
  r.whenReady(() => calls.push('second'));
  r.markPainted();
  r.markPageReady();
  assert.deepEqual(calls, ['second']);
  r.whenReady(() => calls.push('now'));
  assert.deepEqual(calls, ['second', 'now']);

  const c = new WindowReadiness();
  c.whenReady(() => calls.push('cancelled'));
  assert.equal(c.cancelPending(), true);
  assert.equal(c.cancelPending(), false);
  c.markPainted();
  c.markPageReady();
  assert.deepEqual(calls, ['second', 'now']);
});

test('a page that never reports is shown a moment after it loaded and painted; one that did not load, or closed, never', async () => {
  const shown = { silent: 0, late: 0, failed: 0, gone: 0 };
  const gate = Object.fromEntries(Object.keys(shown).map((k) => [k, new WindowReadiness(20)]));
  for (const k of Object.keys(shown)) gate[k].whenReady(() => shown[k]++);
  gate.silent.markPainted();
  gate.silent.markLoaded();
  gate.late.markLoaded(); // loaded before its first paint
  gate.late.markPainted();
  gate.failed.markPainted(); // an error page paints too
  gate.gone.markPainted();
  gate.gone.markLoaded();
  gate.gone.dispose();
  assert.deepEqual(shown, { silent: 0, late: 0, failed: 0, gone: 0 });
  await sleep(60);
  assert.deepEqual(shown, { silent: 1, late: 1, failed: 0, gone: 0 });
});

// ------------------------------------------------------- when they are built

function companions(quitting = () => false) {
  const built = [];
  const c = new OverlayCompanions(
    { popups: [() => built.push('picker'), () => built.push('settings')], cropper: () => built.push('cropper'), quitting },
    10,
    5,
  );
  return { c, built };
}

test('nothing is built at launch; the overlay coming up builds each window once, one at a time', async () => {
  const { c, built } = companions();
  await sleep(30);
  assert.deepEqual(built, []);
  c.overlayComingUp();
  assert.deepEqual(built, [], 'not in the same moment as the overlay');
  c.overlayComingUp();
  await sleep(80);
  assert.deepEqual(built, ['picker', 'settings', 'cropper']);
  c.overlayComingUp();
  await sleep(40);
  assert.equal(built.length, 3);
});

test('a notepad meeting builds the cropper only; the popups follow when the overlay shows', async () => {
  const { c, built } = companions();
  c.overlayComingUp({ hidden: true });
  await sleep(50);
  assert.deepEqual(built, ['cropper']);
  c.overlayComingUp({ hidden: false });
  await sleep(60);
  assert.deepEqual(built, ['cropper', 'picker', 'settings']);
});

test('nothing is built while quitting, and a failing one does not stop the others', async () => {
  const q = companions(() => true);
  q.c.overlayComingUp();
  await sleep(50);
  assert.deepEqual(q.built, []);

  const built = [];
  const error = console.error;
  console.error = () => {};
  try {
    const c = new OverlayCompanions(
      { popups: [() => { throw new Error('no window'); }, () => built.push('settings')], cropper: () => built.push('cropper'), quitting: () => false },
      5,
      5,
    );
    c.overlayComingUp();
    await sleep(60);
  } finally {
    console.error = error;
  }
  assert.deepEqual(built, ['settings', 'cropper']);
});

// -------------------------------------------------------- the three helpers

const created = [];
const ipc = new EventEmitter();
let loads = () => Promise.resolve();
let displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 1 }];
let cursor = { x: 10, y: 10 };

class FakeWindow extends EventEmitter {
  constructor(options) {
    super();
    this.calls = [];
    this.visible = false;
    this.destroyed = false;
    this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width, height: options.height };
    this.webContents = Object.assign(new EventEmitter(), {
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

const shows = (w) => w.calls.filter((c) => c === 'show' || c === 'showInactive').length;

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: quick settings opened while loading comes up once, sized, where it was asked for`, () => {
    const { SettingsWindowHelper } = loadHelper('SettingsWindowHelper.js', platform);
    const helper = new SettingsWindowHelper();
    helper.preloadWindow();
    const win = created.at(-1);
    helper.toggleWindow(300, 200);
    assert.equal(shows(win), 0, 'not before it is painted');
    win.emit('ready-to-show');
    assert.equal(shows(win), 0, 'not before the page is up');
    helper.setWindowDimensions(helper.getSettingsWindow(), 180, 235);
    assert.equal(shows(win), 1);
    assert.deepEqual(win.getBounds(), { x: 300, y: 200, width: 180, height: 235 });
    helper.setWindowDimensions(helper.getSettingsWindow(), 180, 260);
    assert.equal(shows(win), 1);
    helper.toggleWindow(300, 200);
    assert.equal(win.isVisible(), false, 'a warm window toggles as before');
  });

  test(`${platform}: quick settings with no window yet is built by the click, and a second click cancels it`, () => {
    const { SettingsWindowHelper } = loadHelper('SettingsWindowHelper.js', platform);
    const helper = new SettingsWindowHelper();
    const before = created.length;
    helper.toggleWindow(50, 60);
    assert.equal(created.length, before + 1);
    const win = created.at(-1);
    helper.toggleWindow(50, 60);
    win.emit('ready-to-show');
    helper.setWindowDimensions(helper.getSettingsWindow(), 180, 235);
    assert.equal(shows(win), 0);
    helper.toggleWindow(50, 60);
    assert.equal(shows(win), 1);
  });

  test(`${platform}: the model picker behaves the same, and closing it while loading ends the open`, () => {
    const { ModelSelectorWindowHelper } = loadHelper('ModelSelectorWindowHelper.js', platform);
    const helper = new ModelSelectorWindowHelper();
    helper.toggleWindow(400, 300, { activate: false });
    const win = created.at(-1);
    win.emit('ready-to-show');
    assert.equal(shows(win), 0);
    helper.setContentSize(141, 120);
    assert.deepEqual(win.calls.filter((c) => /^show/.test(c)), ['showInactive'], 'the overlay asks for it without focus');
    assert.equal(win.getBounds().x, 400);
    assert.equal(win.getBounds().y, 300);

    const other = new ModelSelectorWindowHelper();
    other.toggleWindow(400, 300, { activate: false });
    const late = created.at(-1);
    other.hideWindow();
    late.emit('ready-to-show');
    other.setContentSize(141, 120);
    assert.equal(shows(late), 0);
  });

  test(`${platform}: the first area screenshot places its hint, then shows, once the page is listening`, async () => {
    const { CropperWindowHelper } = loadHelper('CropperWindowHelper.js', platform);
    const helper = new CropperWindowHelper();
    try {
      const picked = helper.showCropper(5000);
      const win = created.at(-1);
      win.emit('ready-to-show');
      assert.equal(shows(win), 0, 'a page that is not listening cannot take a selection');
      ipc.emit('cropper-ready', { sender: { other: true } });
      assert.equal(shows(win), 0, 'only the cropper itself counts');
      ipc.emit('cropper-ready', { sender: helper.getCropperWindow().webContents });
      assert.equal(shows(win), 1);
      assert.ok(win.calls.indexOf('send:reset-cropper') < win.calls.findIndex((c) => /^show/.test(c)), 'the hint is placed before the window shows');
      if (platform === 'win32') {
        assert.ok(win.calls.includes('showInactive') && !win.calls.includes('focus'), 'Windows: never activates (#518)');
      } else {
        assert.ok(win.calls.includes('show') && win.calls.includes('focus'));
      }
      ipc.emit('cropper-cancelled', {});
      assert.equal(await picked, null);
    } finally {
      helper.dispose();
    }
  });

  test(`${platform}: an area screenshot cancelled while loading never comes up`, async () => {
    const { CropperWindowHelper } = loadHelper('CropperWindowHelper.js', platform);
    const helper = new CropperWindowHelper();
    try {
      const picked = helper.showCropper(5000);
      const win = created.at(-1);
      ipc.emit('cropper-cancelled', {});
      assert.equal(await picked, null);
      win.emit('ready-to-show');
      ipc.emit('cropper-ready', { sender: helper.getCropperWindow().webContents });
      assert.equal(shows(win), 0);
    } finally {
      helper.dispose();
    }
  });
}

const tick = async (ms) => { mock.timers.tick(ms); for (let i = 0; i < 5; i++) await Promise.resolve(); };
const quietly = async (run) => {
  const { error, warn } = console;
  console.error = console.warn = () => {};
  try { return await run(); } finally { console.error = error; console.warn = warn; }
};

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: a popup whose page cannot be loaded is not shown empty, and the next open builds a new one`, () => quietly(async () => {
    for (const [file, name, get] of [
      ['SettingsWindowHelper.js', 'SettingsWindowHelper', 'getSettingsWindow'],
      ['ModelSelectorWindowHelper.js', 'ModelSelectorWindowHelper', 'getWindow'],
    ]) {
      const helper = new (loadHelper(file, platform)[name])();
      loads = () => Promise.reject(Object.assign(new Error('ERR_FILE_NOT_FOUND'), { code: 'ERR_FILE_NOT_FOUND' }));
      try {
        helper.toggleWindow(300, 200);
        const dead = created.at(-1);
        dead.emit('ready-to-show'); // the error page paints
        await sleep(0);
        assert.equal(dead.isDestroyed(), true, name);
        assert.equal(shows(dead), 0, name);
        assert.ok(!helper[get](), `${name} forgets it`);

        // A reload that took over is not a failure.
        loads = () => Promise.reject(Object.assign(new Error('ERR_ABORTED'), { code: 'ERR_ABORTED' }));
        helper.toggleWindow(300, 200);
        const next = created.at(-1);
        assert.notEqual(next, dead);
        await sleep(0);
        assert.equal(next.isDestroyed(), false, name);
      } finally {
        loads = () => Promise.resolve();
      }
    }
  }));

  test(`${platform}: a cropper whose page cannot be loaded ends the screenshot and is replaced by the next one`, () => quietly(async () => {
    const { CropperWindowHelper } = loadHelper('CropperWindowHelper.js', platform);
    mock.timers.enable({ apis: ['setTimeout'] });
    loads = () => Promise.reject(new Error('ERR_FILE_NOT_FOUND'));
    const helper = new CropperWindowHelper();
    try {
      let picked = 'waiting';
      helper.showCropper(30_000).then((b) => { picked = b; });
      const dead = created.at(-1);
      dead.emit('ready-to-show');
      await tick(0);
      await tick(1000);
      assert.equal(picked, 'waiting', 'three tries first');
      await tick(2000);
      assert.equal(dead.calls.filter((c) => c === 'loadURL').length, 3);
      assert.equal(picked, null, 'a cancelled screenshot, long before its 30 s limit');
      assert.equal(shows(dead), 0);
      assert.equal(dead.isDestroyed(), true);

      loads = () => Promise.resolve();
      helper.showCropper(30_000).then((b) => { picked = b; });
      const win = created.at(-1);
      assert.notEqual(win, dead);
      win.emit('ready-to-show');
      ipc.emit('cropper-ready', { sender: helper.getCropperWindow().webContents });
      assert.equal(shows(win), 1);
    } finally {
      loads = () => Promise.resolve();
      helper.dispose();
      mock.timers.reset();
    }
  }));

  test(`${platform}: a slow crop page: the second screenshot has its own 8 seconds, not what the first one left`, () => quietly(async () => {
    const { CropperWindowHelper } = loadHelper('CropperWindowHelper.js', platform);
    mock.timers.enable({ apis: ['setTimeout'] });
    const helper = new CropperWindowHelper();
    try {
      let first = 'waiting'; let second = 'waiting';
      helper.showCropper(30_000).then((b) => { first = b; });
      const win = created.at(-1);
      await tick(5_000);
      ipc.emit('cropper-cancelled', { sender: win.webContents });
      await tick(0);
      assert.equal(first, null, 'cancelled with Escape');
      await tick(1_000);
      helper.showCropper(30_000).then((b) => { second = b; });
      assert.equal(created.at(-1), win, 'the same window, still loading');
      await tick(7_000);
      assert.equal(second, 'waiting', "the first one's limit is not this one's");
      await tick(1_000);
      assert.equal(second, null, 'its own limit still holds');
    } finally {
      helper.dispose();
      mock.timers.reset();
    }
  }));

  test(`${platform}: a load that outlives its cropper window does not touch the one that replaced it`, () => quietly(async () => {
    const { CropperWindowHelper } = loadHelper('CropperWindowHelper.js', platform);
    mock.timers.enable({ apis: ['setTimeout'] });
    loads = () => Promise.reject(new Error('ERR_FAILED'));
    const helper = new CropperWindowHelper();
    try {
      helper.preload();
      const old = created.at(-1);
      await tick(0);
      old.destroy();
      loads = () => Promise.resolve();
      helper.preload();
      const win = created.at(-1);
      assert.notEqual(win, old);
      await tick(1000);
      await tick(2000);
      assert.equal(old.calls.filter((c) => c === 'loadURL').length, 1);
      assert.equal(win.calls.filter((c) => c === 'loadURL').length, 1);
      assert.equal(win.isDestroyed(), false);
    } finally {
      loads = () => Promise.resolve();
      helper.dispose();
      mock.timers.reset();
    }
  }));

  test(`${platform}: a cropper that is only slow cancels the first screenshot after 8 s and serves the next`, () => quietly(async () => {
    const { CropperWindowHelper } = loadHelper('CropperWindowHelper.js', platform);
    mock.timers.enable({ apis: ['setTimeout'] });
    loads = () => new Promise(() => {});
    const helper = new CropperWindowHelper();
    try {
      let picked = 'waiting';
      helper.showCropper(30_000).then((b) => { picked = b; });
      const win = created.at(-1);
      await tick(7999);
      assert.equal(picked, 'waiting');
      await tick(1);
      assert.equal(picked, null);
      win.emit('ready-to-show');
      ipc.emit('cropper-ready', { sender: helper.getCropperWindow().webContents });
      assert.equal(shows(win), 0, 'the cancelled one does not come up');
      helper.showCropper(30_000).catch(() => {});
      assert.equal(created.at(-1), win, 'the same window, ready by now');
      assert.equal(shows(win), 1);
      await tick(8000);
      assert.equal(win.isVisible(), true, 'the limit is for loading, not for choosing');
    } finally {
      loads = () => Promise.resolve();
      helper.dispose();
      mock.timers.reset();
    }
  }));
}

test('win32, screens with different scaling: a first area screenshot follows the mouse, as later ones do', async () => {
  const { CropperWindowHelper } = loadHelper('CropperWindowHelper.js', 'win32');
  const saved = displays;
  displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.5 },
    { id: 2, bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, workArea: { x: 1920, y: 0, width: 2560, height: 1440 }, scaleFactor: 1 },
  ];
  cursor = { x: 10, y: 10 };
  const helper = new CropperWindowHelper();
  try {
    const picked = helper.showCropper(5000);
    const win = created.at(-1);
    win.emit('ready-to-show');
    ipc.emit('cropper-ready', { sender: helper.getCropperWindow().webContents });
    assert.equal(win.getBounds().x, 0);
    cursor = { x: 2500, y: 100 };
    await sleep(300);
    assert.equal(win.getBounds().x, 1920, 'every screen stays selectable');
    ipc.emit('cropper-cancelled', {});
    await picked;
  } finally {
    helper.dispose();
    displays = saved;
    cursor = { x: 10, y: 10 };
  }
});

// --------------------------------------------------------------- the wiring

test('launch builds none of them, and every way the overlay comes up asks for them', () => {
  const main = readSource('electron/main.ts');
  assert.equal((main.match(/\bsmallWindows\.open\(/g) ?? []).length, 3, 'only the three builders handed to OverlayCompanions');
  for (const helper of ['modelSelectorWindowHelper', 'settingsWindowHelper', 'cropperWindowHelper']) assert.equal((main.match(new RegExp(`${helper}\\.ahead\\(\\)`, 'g')) ?? []).length, 1, helper);
  assert.doesNotMatch(main, /\bpreloadWindow\(|cropperWindowHelper\.preload\(/);
  assert.match(methodBody(readSource('electron/WindowHelper.ts'), 'switchToOverlay'), /overlayCompanions\?\.overlayComingUp\(\{ hidden: !!opts\?\.hidden \}\)/);
});

test('a popup still loading cannot come up in a screenshot, or after the overlay dismissed it', () => {
  const hide = methodBody(readSource('electron/main.ts'), 'hideWindowsForScreenshot');
  assert.match(hide, /modelSelectorWindowHelper\.cancelPendingOpen\(\)/);
  assert.match(hide, /settingsWindowHelper\.cancelPendingOpen\(\)/);
  const dismiss = methodBody(readSource('electron/WindowHelper.ts'), 'dismissOverlayPopovers');
  assert.equal((dismiss.match(/cancelPendingOpen/g) ?? []).length, 2);
});

test('nor over stealth typing: the tap cancels both before it looks for open ones', () => {
  const stealth = methodBody(readSource('electron/services/StealthKeyboardManager.ts'), 'hideAuxWindowsForStealth');
  for (const helper of ['settingsWindowHelper', 'modelSelectorWindowHelper']) {
    const cancel = stealth.indexOf(`${helper}?.cancelPendingOpen?.()`);
    assert.ok(cancel !== -1 && cancel < stealth.indexOf('isVisible()'), helper);
  }
});

test('the picker only reads the Ollama list; a restart belongs to launch and to the user', () => {
  assert.doesNotMatch(readSource('src/components/ModelSelectorWindow.tsx'), /forceRestartOllama/);
  assert.match(readSource('electron/main.ts'), /ensureRunning\(\{[\s\S]{0,260}?\}\)\.then\(\(\) => OllamaManager\.getInstance\(\)\.replaceIfDeafAfterLaunch\(appState\.processingHelper\.getLLMHelper\(\)\)\)/);
});

test('quick settings takes Fast Response from main when it loads, and sends its copy only if main has none', () => {
  // It loads when the overlay comes up now: sending its copy, as it did on
  // load, would undo a change made in Settings (or by a pack) since launch.
  const popup = readSource('src/components/SettingsPopup.tsx');
  const sync = popup.slice(popup.indexOf('const syncFastResponse'), popup.indexOf('const changeFastResponse'));
  assert.match(sync, /typeof state\.saved === 'boolean'[\s\S]*setUseGroqFastText\(state\.saved\)[\s\S]*else \{[\s\S]*setGroqFastTextMode/);
  assert.equal((popup.match(/setGroqFastTextMode\?\.\(/g) ?? []).length, 2, 'the never-saved case and the switch itself, nothing else');
  assert.match(readSource('electron/ipcHandlers.ts'), /saved: typeof saved === 'boolean' \? saved : null/);
});

test('the picker reads the current model on its own when it loads, not after every list', () => {
  const picker = readSource('src/components/ModelSelectorWindow.tsx');
  const own = picker.slice(picker.indexOf('let modelHeard = false'), picker.indexOf('onModelChanged?.('));
  assert.match(own, /getCurrentLlmConfig\?\.\(\)\s*\.then\([\s\S]*cancelled \|\| modelHeard/);
});
