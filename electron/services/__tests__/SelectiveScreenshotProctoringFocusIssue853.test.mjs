// electron/services/__tests__/SelectiveScreenshotProctoringFocusIssue853.test.mjs
//
// Regression test for Issue #853:
// "Proctoring web application in Browser Detects Screenshot Capture When Using
// Ctrl + Shift + H" (Windows 11, Brave/Chrome/Edge).
//
// Follow-up to #518 (which made the Windows cropper itself no-activate). The
// remaining focus transition happened AFTER the selection finished: the
// renderer's take-selective-screenshot IPC called AppState.takeSelectiveScreenshot()
// with its default restoreFocus = true. restoreWindowsAfterScreenshot then
// called switchToOverlay(false) → overlayWindow.show() + focus() on Windows,
// emitting blur/focus on the proctoring page (a browser-based proctor reports
// that as a tab switch / screenshot attempt).
//
// Fix contract:
//   1. A screenshot IPC started while no Natively window is focused (a global
//      hotkey pressed in the browser) restores without activation on win32;
//      macOS stays unconditionally non-activating; an in-app/focused-window
//      screenshot still restores focus as before.
//   2. The renderer keeps the stealth/no-focus flag armed across the async
//      selective selection, so expanding the overlay when the shot attaches
//      also calls showWindow(true) → showInactive() instead of stealing focus.
//
// Run: `ELECTRON_RUN_AS_NODE=1 electron --test` (also works under bare node).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const { shouldRestoreScreenshotFocus } = require(
  path.join(repoRoot, 'dist-electron/electron/utils/screenshotFocusPolicy.js'),
);

describe('Issue #853: background screenshot hotkeys must not reactivate Natively on Windows', () => {
  test('win32 restores focus only when Natively was the focused app', () => {
    assert.equal(
      shouldRestoreScreenshotFocus('win32', false),
      false,
      'global Ctrl+Shift+H / Ctrl+H while the browser is focused must restore inactive (no blur)',
    );
    assert.equal(
      shouldRestoreScreenshotFocus('win32', true),
      true,
      'an in-app/focused-window capture keeps the previous restore-focus behaviour',
    );
  });

  test('macOS never activates on restore, regardless of focused state', () => {
    assert.equal(shouldRestoreScreenshotFocus('darwin', false), false);
    assert.equal(shouldRestoreScreenshotFocus('darwin', true), false);
  });

  test('other platforms restore only when Natively was focused', () => {
    assert.equal(shouldRestoreScreenshotFocus('linux', false), false);
    assert.equal(shouldRestoreScreenshotFocus('linux', true), true);
  });

  test('IPC handlers derive restoreFocus from BrowserWindow focus and pass it to AppState', () => {
    const ipc = read('electron/ipcHandlers.ts');
    assert.match(
      ipc,
      /const captureRestoresFocus = \(\) =>\s*shouldRestoreScreenshotFocus\(process\.platform, BrowserWindow\.getFocusedWindow\(\) !== null\);/,
      'focus is restored only when a Natively window was focused',
    );
    for (const channel of ['take-screenshot', 'take-selective-screenshot', 'take-active-window-screenshot']) {
      const start = ipc.indexOf(`safeHandle('${channel}'`);
      assert.notEqual(start, -1, `${channel} handler must exist`);
      const next = ipc.indexOf('safeHandle(', start + 10);
      const body = ipc.slice(start, next === -1 ? ipc.length : next);
      assert.match(
        body,
        /appState\.take(?:Selective|ActiveWindow)?Screenshot\(captureRestoresFocus\(\)\)/,
        `${channel} must forward the computed restoreFocus flag into the capture session`,
      );
    }
  });

  test('overlay renderer re-arms stealth expansion after async screenshot captures settle', () => {
    const ui = read('src/components/NativelyInterface.tsx');
    assert.match(
      ui,
      /const armStealthExpansion = \(ms = 500\) => \{[\s\S]*?isStealthRef\.current = true;[\s\S]*?setTimeout\([\s\S]*?isStealthRef\.current = false;[\s\S]*?\}, ms\);/,
      'armStealthExpansion must arm isStealthRef with a safety reset',
    );
    // Both takeScreenshot and selectiveScreenshot (defined twice: the initial
    // ref and the per-render update) capture the background flag before the
    // await and re-arm it right before handleScreenshotAttach.
    const takes = ui.match(/takeScreenshot: async \(\) => \{[\s\S]*?\n    \},/g) ?? [];
    const selectives = ui.match(/selectiveScreenshot: async \(\) => \{[\s\S]*?\n    \},/g) ?? [];
    assert.ok(takes.length >= 2, 'expected both generalHandlers definitions for takeScreenshot');
    assert.ok(selectives.length >= 2, 'expected both generalHandlers definitions for selectiveScreenshot');
    for (const block of [...takes, ...selectives]) {
      assert.match(block, /const preserveFocus = isStealthRef\.current;/, 'must capture the background flag before awaiting');
      assert.match(block, /if \(preserveFocus\) armStealthExpansion\(\);/, 'must re-arm stealth before attaching/expanding');
    }
    // Active Window Screenshot (#849): one shared handler. Its attach and its
    // failure notice both expand the overlay, so it re-arms as the capture settles.
    const activeWindow = ui.match(/const activeWindowScreenshot = async \(\) => \{[\s\S]*?\n  \};/)?.[0] ?? '';
    assert.match(activeWindow, /const preserveFocus = isStealthRef\.current;/);
    assert.match(activeWindow, /takeActiveWindowScreenshot\(\)\.finally\(\(\) => \{\s*if \(preserveFocus\) armStealthExpansion\(\);/);
    // The global shortcut listener must use the same timer-managed arming so
    // clearing/resetting cannot race with the async re-arm.
    const listenerStart = ui.indexOf('window.electronAPI.onGlobalShortcut(({ action }) => {');
    assert.notEqual(listenerStart, -1);
    const listenerEnd = ui.indexOf('return unsubscribe;', listenerStart);
    const listener = ui.slice(listenerStart, listenerEnd);
    assert.match(listener, /armStealthExpansion\(\);/, 'global shortcut listener must arm stealth via the shared helper');
    assert.doesNotMatch(
      listener,
      /setTimeout\([\s\S]*?isStealthRef\.current = false/,
      'listener must not keep its own independent reset timer that can race the async re-arm',
    );
  });
});
