// src/lib/__tests__/LauncherCloseNoTray2026_09_12.test.mjs
//
// In-app reviews (2026-08-31 / 2026-09-07 / 2026-09-10, Windows, 1-2★):
// "closing the app doesn't work most of the times", "it is only running in
// the background in taskmanager". On Windows the launcher X hides to the
// tray. Undetectable mode destroys the tray AND removes the taskbar button,
// so closing defaults to quitting when the tray is absent. In Undetectable
// mode, users can keep the app running and restore it with Toggle Visibility.
//
// Platform is injected so both branches run on any host (CLAUDE.md).

import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { decideLauncherClose } from '../launcherCloseDecision.mjs';

const packagedWin = { platform: 'win32', isDev: false, quitting: false, isUndetectable: false };
const undetectableWin = { ...packagedWin, isUndetectable: true, hasTray: false, canRestoreWithShortcut: true };

describe('decideLauncherClose', () => {
  test('win32, packaged, tray present → hide with either preference', () => {
    assert.equal(decideLauncherClose({ ...packagedWin, hasTray: true, quitOnCloseInUndetectableMode: true }), 'hide');
    assert.equal(decideLauncherClose({ ...packagedWin, hasTray: true, quitOnCloseInUndetectableMode: false }), 'hide');
  });

  test('Undetectable → quit by default or hide when the preference is off', () => {
    assert.equal(decideLauncherClose(undetectableWin), 'quit');
    assert.equal(decideLauncherClose({ ...undetectableWin, quitOnCloseInUndetectableMode: true }), 'quit');
    assert.equal(decideLauncherClose({ ...undetectableWin, quitOnCloseInUndetectableMode: false }), 'hide');
  });

  test('preference off but Toggle Visibility not live → quit (nothing could bring the window back)', () => {
    assert.equal(decideLauncherClose({ ...undetectableWin, quitOnCloseInUndetectableMode: false, canRestoreWithShortcut: false }), 'quit');
    assert.equal(decideLauncherClose({ ...undetectableWin, quitOnCloseInUndetectableMode: false, canRestoreWithShortcut: undefined }), 'quit');
  });

  test('the preference follows Undetectable mode even when tray state differs', () => {
    assert.equal(decideLauncherClose({ ...packagedWin, hasTray: false, quitOnCloseInUndetectableMode: false }), 'quit');
    assert.equal(decideLauncherClose({ ...undetectableWin, hasTray: true, quitOnCloseInUndetectableMode: true }), 'quit');
    assert.equal(decideLauncherClose({ ...undetectableWin, hasTray: true, quitOnCloseInUndetectableMode: false }), 'hide');
  });

  test('linux behaves like win32', () => {
    assert.equal(decideLauncherClose({ ...packagedWin, platform: 'linux', hasTray: false }), 'quit');
    assert.equal(decideLauncherClose({ ...packagedWin, platform: 'linux', hasTray: true }), 'hide');
    assert.equal(decideLauncherClose({ ...undetectableWin, platform: 'linux', quitOnCloseInUndetectableMode: false }), 'hide');
  });

  test('already quitting → let the close proceed, tray or not', () => {
    assert.equal(decideLauncherClose({ ...packagedWin, quitting: true, hasTray: true }), 'close');
    assert.equal(decideLauncherClose({ ...undetectableWin, quitting: true, quitOnCloseInUndetectableMode: false }), 'close');
  });

  test('dev build → quit, so no zombie survives between runs (2026-07-10 rule)', () => {
    assert.equal(decideLauncherClose({ ...packagedWin, isDev: true, hasTray: true }), 'quit');
    assert.equal(decideLauncherClose({ ...packagedWin, isDev: true, hasTray: false }), 'quit');
    assert.equal(decideLauncherClose({ ...undetectableWin, isDev: true, quitOnCloseInUndetectableMode: false }), 'quit');
  });

  test('darwin never intercepts the close', () => {
    assert.equal(decideLauncherClose({ ...undetectableWin, platform: 'darwin' }), 'close');
    assert.equal(decideLauncherClose({ ...packagedWin, platform: 'darwin', hasTray: true }), 'close');
  });
});
