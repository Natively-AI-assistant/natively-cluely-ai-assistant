// electron/services/__tests__/SelectiveScreenshotProctoringFocusIssue853.test.mjs
//
// Issue #853 (Windows 11, Brave/Chrome/Edge): a screenshot by global shortcut must
// leave the focus in the app it is in. The page in front saw blur/focus right after
// an area was picked with Ctrl+Shift+H.
//
// Follow-up to #518, which made the Windows cropper itself no-activate. What was
// left happened AFTER the picture: the three screenshot handlers called AppState
// with its default restoreFocus = true, so restoreWindowsAfterScreenshot brought
// Natively's window back with show() + focus().
//
// Now the windows come back with the focus only if Natively had it when the
// capture was asked for; on macOS never. The overlay's own half (a hidden overlay
// that a screenshot opens again) is run in
// src/components/__tests__/HiddenOverlayKeepsTheFocus2026_12_25.test.mjs.
//
// The compiled handlers run here with stand-in windows. The handlers ask for the
// platform themselves, so the Windows answer of that part is seen on a Windows run;
// the rule itself is checked for every platform on any computer.

import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { compiled, loadHandlers, stub } from './ipcHandlersHarness.mjs';

const now = { focused: false };
const asked = [];
const take = (kind) => async (...args) => { asked.push([kind, ...args]); return '/shots/1.png'; };
const win = { id: 1, isDestroyed: () => false, isVisible: () => true, webContents: stub({ id: 1, isDestroyed: () => false }) };
const h = loadHandlers({
  appState: {
    takeScreenshot: take('full'),
    takeSelectiveScreenshot: take('area'),
    takeActiveWindowScreenshot: take('window'),
    getImagePreview: async () => 'data:image/png;base64,AA',
  },
  electron: {
    BrowserWindow: Object.assign(function BrowserWindow() {}, {
      getAllWindows: () => [win], getFocusedWindow: () => (now.focused ? win : null), fromWebContents: () => win,
    }),
  },
});
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });

const { shouldRestoreScreenshotFocus } = h.require(compiled('utils/screenshotFocusPolicy.js'));

describe('the rule, for every platform', () => {
  test('Windows and Linux: back with the focus only if Natively had it', () => {
    for (const platform of ['win32', 'linux']) {
      assert.equal(shouldRestoreScreenshotFocus(platform, false), false, `${platform}, another app in front`);
      assert.equal(shouldRestoreScreenshotFocus(platform, true), true, `${platform}, Natively in front`);
    }
  });

  test('macOS: never', () => {
    assert.equal(shouldRestoreScreenshotFocus('darwin', false), false);
    assert.equal(shouldRestoreScreenshotFocus('darwin', true), false);
  });
});

describe('the handlers say who had the focus', () => {
  for (const [channel, kind] of [
    ['take-screenshot', 'full'],
    ['take-selective-screenshot', 'area'],
    ['take-active-window-screenshot', 'window'],
  ]) {
    test(channel, async () => {
      for (const focused of [false, true]) {
        now.focused = focused;
        asked.length = 0;
        const shot = await h.windowOf(1).invoke(channel);
        assert.equal(shot.path, '/shots/1.png');
        // Never left to AppState's default, which is "with the focus".
        assert.deepEqual(asked, [[kind, focused && process.platform !== 'darwin']]);
      }
    });
  }
});
