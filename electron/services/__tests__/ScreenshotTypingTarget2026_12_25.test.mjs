// A screenshot ends stealth typing on its way in and starts it again on its way
// out (2026-12-25). It has to go back to the window being typed in: a notepad
// session came back as an overlay one, so the next keys went to the overlay, or
// with the overlay hidden (a notepad meeting) nowhere on macOS and to the
// meeting app on Windows, where the shortcut guard stayed off as well.
//
// The manager and the capture code cut out of main.ts run on fake windows and a
// fake native hook, for macOS and Windows; not executed on Windows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readSource } from '../../utils/__tests__/_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const js = (source) => transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' }).code;

const managerCode = js(readSource('electron/services/StealthKeyboardManager.ts'));
const main = readSource('electron/main.ts');
const sessionCode = js(`export class Capture {
  ${main.slice(main.indexOf('public hideWindowsForMirroring('), main.indexOf('public async takeScreenshot('))}
}`);

function setup(t, platform, { overlayVisible = true } = {}) {
  const os = Object.create(process, { platform: { value: platform } });
  const windows = [];
  const win = (visible) => {
    const w = { visible, typed: '', isDestroyed: () => false, isVisible: () => w.visible, once() {} };
    w.webContents = { isDestroyed: () => false, send: (channel, ev) => { if (channel === 'stealth-key-captured') w.typed += ev.chars; } };
    windows.push(w);
    return w;
  };
  const overlay = win(overlayVisible);
  const notes = win(true);

  // One native hook: 'off', the shortcut guard, or full typing. As the real
  // one, a start while it runs is accepted and changes nothing.
  const hook = {
    mode: 'off',
    onStart: null,
    start(cb, chords, shortcutOnly) {
      if (hook.mode !== 'off') return true;
      if (hook.onStart && !hook.onStart(shortcutOnly)) return false;
      hook.mode = shortcutOnly ? 'guard' : 'typing';
      hook.cb = cb;
      return true;
    },
    stop() { hook.mode = 'off'; },
  };
  const fakes = {
    electron: { BrowserWindow: { getAllWindows: () => windows }, shell: {}, systemPreferences: {} },
    '../verboseLog': { isVerboseLogging: () => false },
    '../audio/nativeModuleLoader': { loadNativeModule: () => ({ StealthKeyboardTap: function Tap() { return hook; } }) },
    './KeybindManager': { KeybindManager: { getInstance: () => ({ getGlobalChordTable: () => [{ vk: 72, mods: 1, id: 'general:take-screenshot' }], getMacEditChordTable: () => [] }) } },
    '../main': { AppState: { getInstance: () => null } },
  };
  const run = (code, ...extra) => {
    const m = { exports: {} };
    new Function('exports', 'module', 'require', 'process', code)(m.exports, m, (id) => {
      const found = { ...fakes, ...Object.assign({}, ...extra) }[id];
      assert.ok(found, `unexpected require ${id}`);
      return found;
    }, os);
    return m.exports;
  };
  const { StealthKeyboardManager } = run(managerCode);
  const stealth = StealthKeyboardManager.getInstance();
  t.after(() => stealth.stop()); // its idle timer would keep the process alive
  stealth.setOverlayWindow(overlay);
  stealth.setNotesWindow(notes);
  stealth.setShortcutGuardEnabled(true);

  const app = new (run(sessionCode, { './services/StealthKeyboardManager': { StealthKeyboardManager } }).Capture)();
  const closed = { getSettingsWindow: () => null, getWindow: () => null, cancelPendingOpen() {} };
  Object.assign(app, {
    settingsWindowHelper: closed,
    modelSelectorWindowHelper: closed,
    getMainWindow: () => overlay,
    windowHelper: {
      isVisible: () => overlay.visible,
      getCurrentWindowMode: () => 'overlay',
      getLastOverlayBounds: () => null,
      getLastOverlayDisplayId: () => null,
      switchToOverlay() { overlay.visible = true; },
    },
    hideMainWindow() { stealth.stop(); overlay.visible = false; },
    notesWindowHelper: {
      isVisible: () => notes.visible,
      isOpening: () => false,
      hide() { stealth.stopIfTarget('notes'); notes.visible = false; },
      open() { notes.visible = true; },
    },
  });
  // A key the hook takes reaches Natively; any other goes to the meeting app.
  const meeting = { typed: '' };
  const type = (text) => {
    for (const chars of text) {
      if (hook.mode === 'typing') hook.cb(null, { isKeyDown: true, chars, keyCode: 0 });
      else meeting.typed += chars;
    }
  };
  const typed = () => ({ overlay: overlay.typed, notes: notes.typed, meeting: meeting.typed });
  return { app, overlay, stealth, hook, type, typed, screenshot: (during = () => {}) => app.withScreenshotCaptureSession('full', true, async () => { during(); }) };
}

for (const platform of ['darwin', 'win32']) {
  const idle = platform === 'win32' ? 'guard' : 'off';

  for (const overlayVisible of [true, false]) {
    test(`${platform}: typing in the notes goes on in the notes after a screenshot, overlay ${overlayVisible ? 'shown' : 'hidden'}`, async (t) => {
      const { stealth, hook, type, typed, screenshot } = setup(t, platform, { overlayVisible });
      assert.equal(stealth.start('notes'), true);
      type('ab');
      await screenshot(() => assert.equal(hook.mode, idle, 'no typing hook while the windows are hidden'));
      type('cd');
      assert.deepEqual(typed(), { overlay: '', notes: 'abcd', meeting: '' });
      stealth.stop();
      assert.equal(hook.mode, idle);
    });
  }

  test(`${platform}: typing in the overlay goes on in the overlay, and with no session none is started`, async (t) => {
    const { stealth, hook, type, typed, screenshot } = setup(t, platform);
    await screenshot();
    assert.equal(hook.mode, idle);
    stealth.start('overlay');
    type('ab');
    await screenshot();
    type('cd');
    assert.deepEqual(typed(), { overlay: 'abcd', notes: '', meeting: '' });
  });

  test(`${platform}: a mirrored screen that hid the windows twice gives the keys back to the notes too`, (t) => {
    const { app, stealth, type, typed } = setup(t, platform);
    stealth.start('notes');
    const first = app.hideWindowsForMirroring();
    const second = app.hideWindowsForMirroring(); // a window came up by itself
    app.restoreWindowsAfterMirroring(app.mergeMirroringHides(first, second));
    type('ab');
    assert.deepEqual(typed(), { overlay: '', notes: 'ab', meeting: '' });
  });
}

test('win32: a shortcut guard that did not come up at launch comes up with the next shortcut change', (t) => {
  const { stealth, hook } = setup(t, 'win32');
  stealth.setShortcutGuardEnabled(false);
  hook.onStart = () => false;
  const { warn } = console;
  console.warn = () => {};
  try { stealth.setShortcutGuardEnabled(true); } finally { console.warn = warn; }
  assert.equal(hook.mode, 'off');
  hook.onStart = null;
  stealth.refreshShortcutGuard();
  assert.equal(hook.mode, 'guard');

  stealth.start('overlay');
  stealth.refreshShortcutGuard();
  assert.equal(hook.mode, 'typing', 'typing in Natively is not interrupted by it');
  stealth.stop();
  stealth.setShortcutGuardEnabled(false);
  stealth.refreshShortcutGuard();
  assert.equal(hook.mode, 'off', 'switched off stays off');
});

test('win32: a start that is refused or fails leaves the shortcut guard on', (t) => {
  const { stealth, hook } = setup(t, 'win32', { overlayVisible: false });
  assert.equal(hook.mode, 'guard');
  assert.equal(stealth.start('overlay'), false, 'the overlay is hidden');
  assert.equal(hook.mode, 'guard');

  const { error } = console;
  console.error = () => {};
  try {
    for (const fail of [() => false, () => { throw new Error('the hook thread did not start'); }]) {
      hook.onStart = (shortcutOnly) => shortcutOnly || fail();
      assert.equal(stealth.start('notes'), false);
      assert.equal(stealth.isActive(), false);
      assert.equal(hook.mode, 'guard');
    }
  } finally {
    console.error = error;
  }
});

// 2026-12-29: packing and saving the picture kept the windows away for 0.13 s longer than taking it.
for (const [platform, early] of [['win32', true], ['darwin', false]]) {
  test(`${platform}: the windows come back ${early ? 'as soon as the picture is in memory' : 'once the picture is saved'}, once`, async (t) => {
    const { app, overlay } = setup(t, platform);
    let shows = 0;
    const show = app.windowHelper.switchToOverlay;
    app.windowHelper.switchToOverlay = (...a) => { shows++; show(...a); };
    await app.withScreenshotCaptureSession('full', true, async (session) => {
      assert.equal(overlay.visible, false, 'hidden while the picture is taken');
      app.screenshotPictureTaken(session, platform);
      app.screenshotPictureTaken(session, platform);
      assert.equal(overlay.visible, early, 'while the picture is saved');
      assert.equal(app.areWindowsAwayForScreenshot(), !early, 'the mirror guard may look at them again');
    });
    assert.deepEqual([overlay.visible, shows, app.areWindowsAwayForScreenshot()], [true, 1, false]);
  });
}

test('win32: a window hidden by the user while the picture is saved stays hidden', async (t) => {
  const { app, overlay } = setup(t, 'win32');
  await app.withScreenshotCaptureSession('full', true, async (session) => { app.screenshotPictureTaken(session, 'win32'); overlay.visible = false; });
  assert.equal(overlay.visible, false);
});

test('win32: the windows come back when the picture was taken but could not be saved, and when it could not be taken', async (t) => {
  for (const taken of [true, false]) {
    const { app, overlay } = setup(t, 'win32');
    await assert.rejects(app.withScreenshotCaptureSession('full', true, async (session) => { if (taken) app.screenshotPictureTaken(session, 'win32'); throw new Error('disk full'); }), /disk full/);
    assert.equal(overlay.visible, true);
  }
});
