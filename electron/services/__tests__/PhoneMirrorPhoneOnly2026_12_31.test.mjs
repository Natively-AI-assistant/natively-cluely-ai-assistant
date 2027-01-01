// Phone-only output mode (#878): keep desktop windows hidden while Phone Mirror
// is running so live answers appear exclusively on the paired phone.
//
// Pinned here:
//   1. Pure helpers: isPhoneOnlyOutputActive (enabled, running, and a phone has
//      connected, also when it dropped off since) and shouldSuppressOverlayShowRequest.
//   2. Real compiled ipcHandlers 'show-window': automatic overlay expands
//      (inactive true/undefined) are suppressed while active; explicit Toggle
//      Visibility / Phone Show (inactive === false) and non-overlay senders
//      still work.
//   3. Real compiled PhoneMirrorService over loopback WebSocket: persists
//      phoneMirrorPhoneOnly, broadcasts to phone sockets only (not extensions),
//      replays on connect, validates incoming 'phone-only' commands, and tracks
//      isPhoneOnlyOutputActive() across 0-client and stopped states.
//   4. Compiled WindowHelper on both darwin and win32 (platform injected, not
//      process.platform): setWindowMode('overlay') stays hidden without
//      polluting overlayHeldHidden, explicit showMainWindow(true) still reveals,
//      and setWindowMode('launcher') keeps the launcher hidden when already
//      hidden.
//   5. Source contracts & phone page script syntax (no Mac-only wording).
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import vm from 'node:vm';
import Module, { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadHandlers, stub } from './ipcHandlersHarness.mjs';
import { world, screenAt, appState as windowAppState, quiet, mainSlice } from '../../utils/__tests__/_windowWorld.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../');
const require = createRequire(path.join(repoRoot, 'package.json'));
const WS = require('ws').WebSocket;
const distServices = path.resolve(repoRoot, 'dist-electron/electron/services');

const {
  isPhoneOnlyOutputActive,
  shouldSuppressOverlayShowRequest,
} = require(path.join(distServices, 'phoneOnlyOutput.js'));

const realSocketConnect = net.Socket.prototype.connect;
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

// ── 1. Pure helpers ──────────────────────────────────────────────────────────
describe('phoneOnlyOutput pure helpers', () => {
  test('active only when enabled, running, and a phone has connected', () => {
    for (const enabled of [false, true]) for (const running of [false, true]) for (const phoneSeen of [false, true]) {
      assert.equal(isPhoneOnlyOutputActive({ enabled, running, phoneSeen }), enabled && running && phoneSeen);
    }
  });

  test('suppresses automatic overlay show requests only when active', () => {
    assert.equal(shouldSuppressOverlayShowRequest({ phoneOnlyActive: true, fromOverlay: true, inactive: true }), true);
    assert.equal(shouldSuppressOverlayShowRequest({ phoneOnlyActive: true, fromOverlay: true, inactive: undefined }), true);
    assert.equal(shouldSuppressOverlayShowRequest({ phoneOnlyActive: true, fromOverlay: true, inactive: false }), false);
    assert.equal(shouldSuppressOverlayShowRequest({ phoneOnlyActive: true, fromOverlay: false, inactive: true }), false);
    assert.equal(shouldSuppressOverlayShowRequest({ phoneOnlyActive: false, fromOverlay: true, inactive: true }), false);
  });
});

// ── 2. Real compiled ipcHandlers 'show-window' ───────────────────────────────
const ipcState = { mode: 'overlay', held: false, phoneOnly: false };
const shownCalls = [];
const finished = [];
const ipcHarness = loadHandlers({
  appState: {
    getWindowHelper: () => stub({
      getOverlayWindow: () => ({ isDestroyed: () => false, webContents: { id: 7 } }),
      isOverlayHeldHidden: () => ipcState.held,
      getCurrentWindowMode: () => ipcState.mode,
      finishOverlayCollapse: () => finished.push(true),
    }),
    isPhoneOnlyOutputActive: () => ipcState.phoneOnly,
    showMainWindow: (inactive) => shownCalls.push(inactive),
    setPhoneOnlyOutput: async (enabled) => {
      ipcState.phoneOnly = !!enabled;
      return { running: true, enabled: true, exposeOnLan: false, phoneOnlyOutput: !!enabled };
    },
  },
});
ipcHarness.start();

const askShowWindow = async (senderId, inactive, nextState) => {
  Object.assign(ipcState, { mode: 'overlay', held: false, phoneOnly: false }, nextState);
  shownCalls.length = 0;
  await ipcHarness.windowOf(senderId).invoke('show-window', inactive);
  return [...shownCalls];
};

describe("ipcHandlers 'show-window' and 'phone-mirror:set-phone-only'", () => {
  test('suppresses automatic overlay shows while Phone-only output is active', async () => {
    assert.deepEqual(await askShowWindow(7, true, { phoneOnly: true }), []);
    assert.deepEqual(await askShowWindow(7, undefined, { phoneOnly: true }), []);
  });

  test('a refused show ends a hide that is still under way', async () => {
    finished.length = 0;
    await askShowWindow(7, true, { phoneOnly: true });
    assert.equal(finished.length, 1);
    await askShowWindow(7, false, { phoneOnly: true });
    await askShowWindow(7, true, { phoneOnly: false });
    assert.equal(finished.length, 1, 'only a refused one');
  });

  test('still allows explicit overlay reveal (inactive === false) and non-overlay senders', async () => {
    assert.deepEqual(await askShowWindow(7, false, { phoneOnly: true }), [false]);
    assert.deepEqual(await askShowWindow(1, false, { phoneOnly: true }), [false]);
    assert.deepEqual(await askShowWindow(1, true, { phoneOnly: true }), [true]);
  });

  test('leaves normal overlay show requests unchanged when Phone-only output is off', async () => {
    assert.deepEqual(await askShowWindow(7, true, { phoneOnly: false }), [true]);
    assert.deepEqual(await askShowWindow(7, false, { phoneOnly: false }), [false]);
  });

  test('phone-mirror:set-phone-only delegates to appState.setPhoneOnlyOutput', async () => {
    ipcState.phoneOnly = false;
    const res = await ipcHarness.windowOf(1).invoke('phone-mirror:set-phone-only', true);
    assert.equal(res.phoneOnlyOutput, true);
    assert.equal(ipcState.phoneOnly, true);
    const off = await ipcHarness.windowOf(1).invoke('phone-mirror:set-phone-only', false);
    assert.equal(off.phoneOnlyOutput, false);
    assert.equal(ipcState.phoneOnly, false);
  });
});

// ── 3. Real compiled PhoneMirrorService over loopback WebSocket ──────────────
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-pm-phoneonly-'));
const electronStub = {
  app: { isReady: () => true, getPath: () => userDataDir, whenReady: () => Promise.resolve(), on: () => {} },
  BrowserWindow: class {
    static getFocusedWindow() { return null; }
    static getAllWindows() { return []; }
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('enc:' + s, 'utf8'),
    decryptString: (buf) => Buffer.from(buf).toString('utf8').replace(/^enc:/, ''),
  },
};
// realSocketConnect was saved before loadHandlers() overrode net.Socket.prototype.connect.
const originalLoad = Module._load;
const originalListen = http.Server.prototype.listen;
const settle = (ms) => new Promise((r) => setTimeout(r, ms));

let svc;
let port = 0;
let token = '';
let extToken = '';
const commands = [];
let offCommands = null;

async function connectPhone() {
  const ws = new WS(`ws://127.0.0.1:${port}/ws?t=${encodeURIComponent(token)}`);
  const frames = [];
  ws.on('message', (d) => frames.push(JSON.parse(String(d))));
  ws.on('error', () => {});
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  await settle(30);
  return {
    ws,
    frames,
    phoneOnly: () => frames.filter((f) => f.type === 'phone-only').map((f) => f.enabled),
  };
}

describe('PhoneMirrorService phone-only output', () => {
  before(async () => {
    net.Socket.prototype.connect = realSocketConnect;
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return electronStub;
      return originalLoad.call(this, request, parent, isMain);
    };
    http.Server.prototype.listen = function (...args) {
      if (typeof args[0] === 'number' && args[0] >= 4123 && args[0] < 4135) {
        process.nextTick(() => this.emit('error', Object.assign(new Error('taken (test)'), { code: 'EADDRINUSE' })));
        return this;
      }
      return originalListen.apply(this, args);
    };
    const svcUrl = pathToFileURL(path.join(distServices, 'PhoneMirrorService.js')).href;
    svc = (await import(svcUrl)).PhoneMirrorService.getInstance();
    offCommands = svc.onPhoneCommand((cmd) => commands.push(cmd));
  });

  after(async () => {
    offCommands?.();
    if (svc?.isRunning()) await svc.stop({ persist: false });
    Module._load = originalLoad;
    http.Server.prototype.listen = originalListen;
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    if (svc.isRunning()) await svc.stop({ persist: false });
    await svc.setPhoneOnlyOutput(false);
    commands.length = 0;
    const info = await svc.start({ exposeOnLan: false, persist: false });
    port = info.port;
    token = info.token;
    extToken = info.extToken;
    assert.ok(port < 4123 || port >= 4135);
  });

  test('broadcasts to phones, replays on connect, stays active with 0 clients, and stops when server stops', async () => {
    assert.equal(svc.isPhoneOnlyOutputActive(), false);
    const snapOff = await svc.snapshot();
    assert.equal(snapOff.phoneOnlyOutput, false);

    const phone = await connectPhone();
    assert.deepEqual(phone.phoneOnly(), [false], 'initial state replayed on connect');

    const updated = await svc.setPhoneOnlyOutput(true);
    await settle(30);
    assert.equal(updated.phoneOnlyOutput, true);
    assert.deepEqual(phone.phoneOnly(), [false, true]);
    assert.equal(svc.isPhoneOnlyOutputActive(), true);

    // Late-joining phone gets the persisted state in greetPhone.
    const late = await connectPhone();
    assert.deepEqual(late.phoneOnly(), [true]);

    // Closing all phones does NOT deactivate phone-only output while running.
    phone.ws.close();
    late.ws.close();
    await settle(40);
    assert.equal(svc.hasClients(), false);
    assert.equal(svc.isPhoneOnlyOutputActive(), true);

    // Stopping Phone Mirror deactivates phone-only output while preserving the setting.
    await svc.stop({ persist: false });
    assert.equal(svc.isPhoneOnlyOutputActive(), false);
    assert.equal((await svc.snapshot()).phoneOnlyOutput, true);
  });

  test('a setting that cannot be saved is reported, and the phone is told what is in force', async () => {
    const phone = await connectPhone();
    const file = path.join(process.env.NATIVELY_TEST_USERDATA || userDataDir, 'settings.json');
    const { renameSync } = fs;
    fs.renameSync = (from, to) => { if (String(to).endsWith('settings.json')) throw new Error(`no space left: ${file}`); return renameSync(from, to); };
    const { writeFileSync } = fs;
    fs.writeFileSync = (to, ...rest) => { if (/settings\.json/.test(String(to))) throw new Error('no space left'); return writeFileSync(to, ...rest); };
    try {
      await assert.rejects(() => svc.setPhoneOnlyOutput(true), /could not be saved/);
    } finally {
      Object.assign(fs, { renameSync, writeFileSync });
    }
    await settle(30);
    assert.deepEqual(phone.phoneOnly(), [false, false], 'never told it is on');
    assert.equal(svc.isPhoneOnlyOutputActive(), false);
    phone.ws.close();
  });

  test('with no phone yet the desktop stays as it is; the first phone starts it, once', async () => {
    let started = 0;
    const off = svc.onPhoneOnlyStart(() => { started += 1; });
    try {
      await svc.setPhoneOnlyOutput(true);
      assert.equal(svc.isPhoneOnlyOutputActive(), false, 'answers would be on no screen at all');

      const ext = new WS(`ws://127.0.0.1:${port}/ws?t=${encodeURIComponent(extToken)}`);
      await new Promise((resolve, reject) => { ext.once('open', resolve); ext.once('error', reject); });
      await settle(30);
      assert.equal(svc.isPhoneOnlyOutputActive(), false, 'the browser extension is not a phone');
      ext.close();

      const phone = await connectPhone();
      assert.equal(svc.isPhoneOnlyOutputActive(), true);
      assert.equal(started, 1);

      // It locks and comes back: still on, and not started again (an overlay shown meanwhile stays).
      phone.ws.close();
      await settle(40);
      assert.equal(svc.hasClients(), false);
      assert.equal(svc.isPhoneOnlyOutputActive(), true);
      const again = await connectPhone();
      assert.equal(started, 1);
      again.ws.close();
    } finally {
      off();
    }
  });

  test('a new link (Reset pairing, a restart) waits for a phone again', async () => {
    await svc.setPhoneOnlyOutput(true);
    (await connectPhone()).ws.close();
    assert.equal(svc.isPhoneOnlyOutputActive(), true);
    token = (await svc.rotateToken()).token;
    assert.equal(svc.isPhoneOnlyOutputActive(), false, 'the old phone cannot come back');

    (await connectPhone()).ws.close();
    assert.equal(svc.isPhoneOnlyOutputActive(), true);
    await svc.restart({ exposeOnLan: false, persist: false });
    assert.equal(svc.isPhoneOnlyOutputActive(), false);
  });

  test('switched off when the phone connects: nothing starts', async () => {
    let started = 0;
    const off = svc.onPhoneOnlyStart(() => { started += 1; });
    const phone = await connectPhone();
    off();
    assert.equal(started, 0);
    assert.equal(svc.isPhoneOnlyOutputActive(), false);
    await svc.setPhoneOnlyOutput(true);
    assert.equal(svc.isPhoneOnlyOutputActive(), true, 'switched on with a phone there');
    phone.ws.close();
  });

  test('validates incoming phone-only commands and drops invalid payloads', async () => {
    const phone = await connectPhone();
    phone.ws.send(JSON.stringify({ type: 'phone-only', enabled: true }));
    phone.ws.send(JSON.stringify({ type: 'phone-only', enabled: false }));
    phone.ws.send(JSON.stringify({ type: 'phone-only' }));
    phone.ws.send(JSON.stringify({ type: 'phone-only', enabled: 'yes' }));
    phone.ws.send(JSON.stringify({ type: 'phone-only', enabled: 1 }));
    await settle(60);
    assert.deepEqual(commands, [
      { type: 'phone-only', enabled: true },
      { type: 'phone-only', enabled: false },
    ]);
    phone.ws.close();
  });

  test('does not broadcast phone-only frames to extension sockets after hello', async () => {
    const ws = new WS(`ws://127.0.0.1:${port}/ws?t=${encodeURIComponent(extToken)}`);
    const frames = [];
    ws.on('message', (d) => frames.push(JSON.parse(String(d))));
    ws.on('error', () => {});
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.send(JSON.stringify({ type: 'hello', role: 'extension', v: 1 }));
    await settle(50);
    frames.length = 0;

    await svc.setPhoneOnlyOutput(true);
    await settle(40);
    assert.equal(frames.filter((f) => f.type === 'phone-only').length, 0);
    ws.close();
  });
});

// ── 4. Compiled WindowHelper on both darwin and win32 ────────────────────────
for (const platform of ['darwin', 'win32']) {
  describe(`WindowHelper phone-only mode (${platform} branch)`, () => {
    test('setWindowMode(overlay) stays hidden without setting overlayHeldHidden; explicit showMainWindow reveals', () => quiet(async () => {
      let phoneOnly = true;
      const w = world({ platform, displays: [screenAt(1, 0, 1440, 900)] });
      const { WindowHelper } = w.load('WindowHelper.js');
      const helper = new WindowHelper(windowAppState({
        getIsMeetingActive: () => true,
        isPhoneOnlyOutputActive: () => phoneOnly,
      }));
      helper.createWindow();
      const raw = (win) => w.created.find((f) => f.proxy === win);
      const launcher = raw(helper.getLauncherWindow());
      const overlay = raw(helper.getOverlayWindow());

      launcher.show();
      helper.setWindowMode('overlay');
      assert.equal(helper.getCurrentWindowMode(), 'overlay');
      assert.equal(overlay.isVisible(), false, 'overlay must stay hidden');
      assert.equal(launcher.isVisible(), false, 'launcher must hide');
      assert.equal(helper.isVisible(), false, 'reported as hidden');
      assert.equal(helper.isOverlayHeldHidden(), false, 'must not pollute notepad overlayHeldHidden');

      // Ending the meeting while still hidden keeps the launcher hidden.
      helper.setWindowMode('launcher');
      assert.equal(launcher.isVisible(), false, 'launcher must stay hidden when stopping in phone-only mode');
      assert.equal(helper.isVisible(), false);

      // Re-enter overlay hidden, then explicit showMainWindow(true) reveals it.
      helper.setWindowMode('overlay');
      assert.equal(overlay.isVisible(), false);
      helper.showMainWindow(true);
      assert.equal(overlay.isVisible(), true, 'explicit show reveals overlay');
      assert.equal(helper.isVisible(), true);
      clearTimeout(helper.opacityTimeout);

      // With Phone-only off, setWindowMode('overlay') shows normally.
      phoneOnly = false;
      helper.hideMainWindow();
      helper.setWindowMode('overlay', true);
      assert.equal(overlay.isVisible(), true);
      clearTimeout(helper.opacityTimeout);
    }));
  });
}

for (const platform of ['darwin', 'win32']) {
  test(`an answer within the 400 ms of a hide does not leave the overlay on screen (${platform})`, () => quiet(async () => {
    const w = world({ platform, displays: [screenAt(1, 0, 1440, 900)] });
    const { WindowHelper } = w.load('WindowHelper.js');
    const helper = new WindowHelper(windowAppState({ getIsMeetingActive: () => true, isPhoneOnlyOutputActive: () => true }));
    helper.createWindow();
    const overlay = w.created.find((f) => f.proxy === helper.getOverlayWindow());
    helper.setWindowMode('overlay');
    helper.showMainWindow(true);
    clearTimeout(helper.opacityTimeout);

    // Shown by the user, nothing being hidden: a refused show changes nothing.
    helper.finishOverlayCollapse();
    assert.equal(overlay.isVisible(), true);

    // Cmd/Ctrl+B collapses the page; the answer opens it again before its window is hidden.
    helper.setOverlayUiState({ expanded: false });
    helper.setOverlayUiState({ expanded: true });
    helper.finishOverlayCollapse();
    assert.equal(overlay.isVisible(), false);
    assert.equal(helper.isVisible(), false, 'one Cmd/Ctrl+B brings it back');

    // The tray's Show during a collapse: the page's own request, refused, must not hide it.
    helper.showMainWindow(true);
    helper.setOverlayUiState({ expanded: false });
    helper.showMainWindow(true);
    helper.finishOverlayCollapse();
    assert.equal(overlay.isVisible(), true);
    clearTimeout(helper.opacityTimeout);
  }));
}

test('the first phone, and the switch, hide an overlay that is on screen and nothing else', async () => {
  const Main = new Function(`return class { ${mainSlice('hideOverlayForPhoneOnly() {', 'revealAfterMirrorHide(show) {')} }`)();
  const hides = (mode, visible, active = true) => {
    let hidden = 0;
    const app = Object.assign(new Main(), {
      windowHelper: { getCurrentWindowMode: () => mode, isVisible: () => visible },
      isPhoneOnlyOutputActive: () => active,
      hideMainWindow: () => { hidden += 1; },
    });
    app.hideOverlayForPhoneOnly();
    return hidden;
  };
  assert.equal(hides('overlay', true), 1);
  assert.equal(hides('overlay', false), 0);
  assert.equal(hides('launcher', true), 0, 'Settings, where the code is scanned, stays');
  assert.equal(hides('overlay', true, false), 0, 'switched on with no phone yet');
  const main = read('electron/main.ts');
  assert.match(main, /onPhoneOnlyStart\(\(\) => this\.hideOverlayForPhoneOnly\(\)\)/);
  assert.match(main, /const info = await svc\.setPhoneOnlyOutput\(enabled\);\s*this\.hideOverlayForPhoneOnly\(\);/);
});

// ── 5. Source contracts & phone page script syntax ───────────────────────────
describe('Phone-only output wiring and cross-platform wording', () => {
  test('main.ts guards captureScreenAndProcess and stillListeningToast', () => {
    const main = read('electron/main.ts');
    const cap = main.slice(
      main.indexOf('private async captureScreenAndProcess'),
      main.indexOf('private async captureScreenAndProcess') + 1500,
    );
    assert.match(cap, /if \(!this\.isPhoneOnlyOutputActive\(\)\) \{[\s\S]*?this\.showMainWindow\(true\);/);
    assert.match(main, /blocked: \(\) => nativePromptsBlocked\(\(\) => this\.isUndetectable\) \|\| this\.getDisguise\(\) !== 'none' \|\| this\.isPhoneOnlyOutputActive\(\)/);
  });

  test('PhoneMirrorSettings wires phoneMirrorSetPhoneOnly without Mac-only wording', () => {
    const ui = read('src/components/settings/PhoneMirrorSettings.tsx');
    assert.match(ui, /window\.electronAPI\.phoneMirrorSetPhoneOnly/);
    assert.match(ui, /title=\{t\('Phone-only output'\)\}/);
    assert.doesNotMatch(ui, /Desktop windows stay hidden[\s\S]{0,160}(?:Cmd|⌘|macOS)/);
  });

  test('phoneMirrorClient handles phone-only frame/command, compiles cleanly, and uses no Mac-only wording', () => {
    const { PHONE_MIRROR_HTML } = require(path.join(distServices, 'phoneMirrorClient.js'));
    assert.match(PHONE_MIRROR_HTML, /id="menuPhoneOnly"/);
    assert.match(PHONE_MIRROR_HTML, /case 'phone-only': onPhoneOnly\(ev\); break;/);
    assert.match(PHONE_MIRROR_HTML, /type: 'phone-only', enabled: next/);
    const phoneOnlyIdx = PHONE_MIRROR_HTML.indexOf('Phone-only output');
    assert.ok(phoneOnlyIdx >= 0);
    const snippet = PHONE_MIRROR_HTML.slice(Math.max(0, phoneOnlyIdx - 200), phoneOnlyIdx + 400);
    assert.doesNotMatch(snippet, /Cmd|⌘|macOS/);

    const m = /<script>([\s\S]*?)<\/script>/.exec(PHONE_MIRROR_HTML);
    assert.ok(m, 'inline script found');
    new vm.Script(m[1]);
  });
});

after(() => {
  ipcHarness.remove();
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
});
