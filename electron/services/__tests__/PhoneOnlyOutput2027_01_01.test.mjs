// Phone-only output (#878): with the setting on and a phone connected, answer
// triggers (shortcuts, Auto Answer, phone buttons/chat, capture-and-process)
// must not bring the desktop overlay back on screen. The user's own Toggle
// Visibility / phone Show still reveals it.
//
// Pinned here:
//   1. ipcHandlers 'show-window' keeps the overlay down in phone-only mode,
//      hides it if it is still in its collapse grace, answers the launcher and
//      other windows as before, and lets one explicitly granted show through.
//   2. WindowHelper's one-shot show permission is single-use and expires.
//   3. The phone-mirror:set-keep-desktop-hidden IPC persists the setting and
//      the full snapshot reflects it.
//   4. main.ts gates capture-and-process, and grants the explicit-show
//      permission on the Toggle Visibility path.
//   5. The status merge keeps a keepDesktopHidden change.
//   6. The preload / Settings pane wiring exists.
//
// Platform-independent: no OS calls or platform branches in any path here, so
// the same results hold on macOS and Windows.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { transformSync } from 'esbuild';
import { loadHandlers, stub } from './ipcHandlersHarness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const require = createRequire(import.meta.url);

// ── 1. show-window gate (compiled handler, stand-in windows) ────────────────
const now = { mode: 'overlay', held: false, phoneOnly: false, visible: true, allowance: false };
const shown = [];
const hidden = [];
const overlay = { isDestroyed: () => false, isVisible: () => now.visible, webContents: { id: 7 } };
const h = loadHandlers({
  inside: ['PhoneMirrorService'],
  appState: {
    isPhoneOnlyOutputActive: () => now.phoneOnly,
    getWindowHelper: () => stub({
      getOverlayWindow: () => overlay,
      isOverlayHeldHidden: () => now.held,
      getCurrentWindowMode: () => now.mode,
      consumeOverlayShowAllowance: () => {
        const allowed = now.allowance;
        now.allowance = false;
        return allowed;
      },
      hideOverlay: () => {
        hidden.push(true);
        now.visible = false;
      },
    }),
    showMainWindow: (inactive) => shown.push(inactive),
  },
});
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });

const ask = async (windowId, inactive, state) => {
  Object.assign(now, { held: false, phoneOnly: false, visible: true, allowance: false, mode: 'overlay' }, state);
  shown.length = 0;
  hidden.length = 0;
  await h.windowOf(windowId).invoke('show-window', inactive);
  return { shown: [...shown], hidden: [...hidden] };
};

describe('show-window in phone-only output mode', () => {
  test('an automatic answer trigger does not show the hidden overlay', async () => {
    assert.deepEqual(await ask(7, true, { phoneOnly: true, visible: false }), { shown: [], hidden: [] });
  });

  test('a trigger arriving during the collapse grace hides an overlay still on screen', async () => {
    assert.deepEqual(await ask(7, true, { phoneOnly: true, visible: true }), { shown: [], hidden: [true] });
  });

  test('one explicitly granted show is allowed, then the next trigger is held again', async () => {
    assert.deepEqual(await ask(7, true, { phoneOnly: true, visible: false, allowance: true }), { shown: [true], hidden: [] });
    assert.deepEqual(await ask(7, true, { phoneOnly: true, visible: false }), { shown: [], hidden: [] });
  });

  test('with the setting off or no phone connected, the overlay shows as before', async () => {
    assert.deepEqual(await ask(7, true, { phoneOnly: false, visible: false }), { shown: [true], hidden: [] });
    assert.deepEqual(await ask(7, false, { phoneOnly: false, visible: false }), { shown: [false], hidden: [] });
  });

  test('the launcher and other windows are unaffected', async () => {
    assert.deepEqual(await ask(1, false, { phoneOnly: true, mode: 'overlay', visible: false }), { shown: [false], hidden: [] });
  });

  test('a notepad meeting still holds the overlay down', async () => {
    assert.deepEqual(await ask(7, true, { phoneOnly: false, held: true }), { shown: [], hidden: [] });
  });
});

// ── 2. WindowHelper's one-shot show permission ──────────────────────────────
const WINDOW_HELPER_JS = transformSync(read('electron/WindowHelper.ts'), { loader: 'ts', format: 'cjs' }).code;
function windowHelperProto() {
  const module = { exports: {} };
  vm.runInNewContext(WINDOW_HELPER_JS, {
    module, exports: module.exports, __dirname: os.tmpdir(),
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    process, setTimeout, clearTimeout, setImmediate, Buffer,
    require: (name) => {
      if (name === 'electron') {
        return {
          app: { isPackaged: false, dock: undefined },
          BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
          screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }), getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
        };
      }
      if (name === './services/KeybindManager') return { KeybindManager: { getInstance: () => ({ setMode() {} }) } };
      if (name.startsWith('node:') || name === 'path' || name === 'fs' || name === 'os') return require(name);
      return {};
    },
  });
  return Object.create(module.exports.WindowHelper.prototype);
}

describe('WindowHelper phone-only show permission', () => {
  test('nothing is allowed until main grants one show', () => {
    const helper = windowHelperProto();
    assert.equal(helper.consumeOverlayShowAllowance(), false);
  });

  test('one grant allows a single show', () => {
    const helper = windowHelperProto();
    helper.allowNextOverlayShow();
    assert.equal(helper.consumeOverlayShowAllowance(), true);
    assert.equal(helper.consumeOverlayShowAllowance(), false);
  });

  test('a zero-length grant is already expired', () => {
    const helper = windowHelperProto();
    helper.allowNextOverlayShow(0);
    assert.equal(helper.consumeOverlayShowAllowance(), false);
  });

  test('collapsing the overlay clears a permission left by an earlier show', () => {
    const helper = windowHelperProto();
    Object.assign(helper, { lastOverlayUiState: { expanded: true }, toggleHasContent: false, pillWindow: null, toggleWindow: null, overlayWindow: null });
    helper.allowNextOverlayShow();
    helper.setOverlayUiState({ expanded: false });
    assert.equal(helper.consumeOverlayShowAllowance(), false);
  });
});

// ── 3. the persisted setting ────────────────────────────────────────────────
describe('phone-mirror:set-keep-desktop-hidden', () => {
  test('persists the setting and returns it in the snapshot', async () => {
    const w = h.windowOf(1);
    const on = await w.invoke('phone-mirror:set-keep-desktop-hidden', true);
    assert.equal(on.keepDesktopHidden, true);
    assert.equal((await w.invoke('phone-mirror:get-info')).keepDesktopHidden, true);
    const off = await w.invoke('phone-mirror:set-keep-desktop-hidden', false);
    assert.equal(off.keepDesktopHidden, false);
    assert.equal((await w.invoke('phone-mirror:get-info')).keepDesktopHidden, false);
  });

  test('rejects a non-boolean value', async () => {
    const result = await h.windowOf(1).invoke('phone-mirror:set-keep-desktop-hidden', 'yes');
    assert.ok(result.error);
  });

  test('turning it on hides an overlay meeting already on screen when a phone is connected', async () => {
    const phone = h.inside.PhoneMirrorService.getInstance();
    const orig = phone.hasClients;
    phone.hasClients = () => true;
    try {
      Object.assign(now, { mode: 'overlay', visible: true });
      hidden.length = 0;
      const res = await h.windowOf(1).invoke('phone-mirror:set-keep-desktop-hidden', true);
      assert.equal(res.keepDesktopHidden, true);
      assert.deepEqual(hidden, [true]);
    } finally {
      phone.hasClients = orig;
      await h.windowOf(1).invoke('phone-mirror:set-keep-desktop-hidden', false);
    }
  });
});

// ── 4. main.ts wiring ───────────────────────────────────────────────────────
describe('main wiring', () => {
  const main = read('electron/main.ts');

  test('phone-only output requires both the setting and a connected phone', () => {
    assert.match(
      main,
      /public isPhoneOnlyOutputActive\(\): boolean \{\s*if \(SettingsManager\.getInstance\(\)\.get\('phoneMirrorKeepDesktopHidden'\) !== true\) return false;\s*return PhoneMirrorService\.getInstance\(\)\.hasClients\(\);/,
    );
  });

  test('capture-and-process does not force the overlay up in phone-only mode', () => {
    assert.match(main, /if \(!this\.isPhoneOnlyOutputActive\?\.\(\)\) this\.showMainWindow\(true\);/);
  });

  test('Toggle Visibility grants one show before sending toggle-expand to a hidden overlay', () => {
    assert.match(
      main,
      /if \(!this\.windowHelper\.isVisible\(\) && this\.isPhoneOnlyOutputActive\?\.\(\)\) \{\s*this\.windowHelper\.allowNextOverlayShow\(\);\s*\}[\s\S]{0,300}this\.sendToWindow\(targetWindow, 'toggle-expand'\);/,
    );
  });

  test('a meeting start stays hidden in phone-only mode without becoming a notepad meeting', () => {
    assert.match(main, /const phoneOnlyHidden = !startPlan\.overlayHidden && this\.isPhoneOnlyOutputActive\?\.\(\);/);
    assert.match(main, /if \(phoneOnlyHidden\) \{\s*this\.windowHelper\.setWindowMode\('overlay', undefined, \{ hidden: true, hiddenByPhoneOnly: true \}\);/);
  });

  test('WindowHelper grants the explicit-show permission on a real show and clears it on collapse', () => {
    const wh = read('electron/WindowHelper.ts');
    assert.match(wh, /public switchToOverlay\(inactive\?: boolean, opts\?: \{ hidden\?: boolean; hiddenByPhoneOnly\?: boolean \}\): void/);
    assert.match(wh, /if \(opts\?\.hiddenByPhoneOnly\) this\.overlayHeldHidden = false;/);
    assert.match(wh, /if \(!opts\?\.hidden && this\.appState\.isPhoneOnlyOutputActive\?\.\(\)\) this\.allowNextOverlayShow\(\);/);
    assert.match(wh, /if \(wasExpanded && state\?\.expanded === false\) this\.overlayShowAllowedAt = 0;/);
  });
});

// ── 5. status merge ─────────────────────────────────────────────────────────
const { mergePhoneMirrorStatus } = await import(pathToFileURL(path.join(repoRoot, 'src/lib/phoneMirrorStatusMerge.mjs')).href);
describe('status merge keeps the new field', () => {
  const full = (over = {}) => ({
    running: true, enabled: true, exposeOnLan: false, port: 4123,
    loopbackUrl: 'http://127.0.0.1:4123/?t=a', primaryUrl: 'http://127.0.0.1:4123/?t=a', lanUrls: [],
    token: 'a', extToken: 'e', qrDataUrl: 'data:image/png;base64,QR', clients: 0,
    extensionConnected: false, extPairedAt: 0, bindAddress: '127.0.0.1', keepDesktopHidden: false, ...over,
  });

  test('a full snapshot differing only in keepDesktopHidden replaces the held state', () => {
    const prev = full();
    const next = full({ keepDesktopHidden: true });
    assert.equal(mergePhoneMirrorStatus(prev, next), next);
  });

  test('the launcher flag subset carries keepDesktopHidden', () => {
    const prev = full({ keepDesktopHidden: false });
    const merged = mergePhoneMirrorStatus(prev, { running: true, enabled: true, clients: 0, extensionConnected: false, keepDesktopHidden: true });
    assert.equal(merged.keepDesktopHidden, true);
  });
});

// ── 6. preload / Settings pane wiring ───────────────────────────────────────
describe('preload and Settings pane wiring', () => {
  test('preload exposes the setter and the pane calls it', () => {
    assert.match(read('electron/preload.ts'), /phoneMirrorSetKeepDesktopHidden: \(enabled: boolean\) =>\s*ipcRenderer\.invoke\('phone-mirror:set-keep-desktop-hidden', enabled\)/);
    assert.match(read('src/components/settings/PhoneMirrorSettings.tsx'), /window\.electronAPI\.phoneMirrorSetKeepDesktopHidden\(next\)/);
    assert.match(read('src/components/settings/PhoneMirrorSettings.tsx'), /Phone-only output/);
  });
});
