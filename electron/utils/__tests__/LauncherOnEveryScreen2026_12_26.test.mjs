// Four faults of windows, all of them also in 3.3.3 (found 2026-12-26).
//
// 1. The launcher opened at 1200x800 on every screen. On a Windows laptop with 1920x1080 at
//    150 % its lower 162 px were under the taskbar, and after "Show Natively" its title row
//    with minimise and close was above the screen.
// 2. macOS: closed with the red button, it did not come back with Cmd+B or "Show Natively".
// 3. Windows: the invisible window that catches the click beside an open menu never got it.
// 4. A meeting that ended or began while the area picker was open got the wrong window back.
//
// The compiled WindowHelper with stand-in windows. Not run on Windows.
//
// Run: npm run build:electron && node --test electron/utils/__tests__/LauncherOnEveryScreen2026_12_26.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, screenAt, quiet, appState, mainSlice } from './_windowWorld.mjs';

const inside = (b, area) => b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height;

describe('the launcher fits its screen', () => {
  for (const [platform, name, w, h, bar] of [
    ['win32', '1920x1080 at 150 %', 1280, 720, 48], ['win32', '1920x1080 at 125 %', 1536, 864, 48], ['win32', '1366x768', 1366, 768, 48],
    ['win32', '2560x1600 at 200 %', 1280, 800, 48], ['darwin', 'MacBook Air with a large Dock', 1440, 860, 90],
  ]) {
    test(`${platform}, ${name}: at the start, after Show Natively and after Ctrl/Cmd+B`, () => quiet(async () => {
      const screen = screenAt(1, 0, w, h, bar);
      const { WindowHelper } = world({ platform, displays: [screen] }).load('WindowHelper.js');
      const helper = new WindowHelper(appState());
      helper.createWindow();
      const opened = helper.launcherWindow.getBounds();
      assert.ok(inside(opened, screen.workArea), JSON.stringify(opened));
      assert.ok(Math.abs(opened.width / opened.height - 1.5) < 0.01, 'still 3:2');
      assert.ok(opened.width === Math.min(1200, screen.workArea.width) || opened.height === Math.min(800, screen.workArea.height), 'as large as fits');
      assert.deepEqual(helper.launcherWindow.getMinimumSize(), [opened.width, opened.height]);
      helper.centerAndShowWindow();
      assert.ok(inside(helper.launcherWindow.getBounds(), screen.workArea));
      helper.prepareShortcutRestore();
      assert.ok(inside(helper.launcherWindow.getBounds(), screen.workArea));
    }));
  }

  test('where 1200x800 fits, nothing is different: size, place and smallest size', () => quiet(async () => {
    for (const platform of ['win32', 'darwin']) {
      const { WindowHelper } = world({ platform, displays: [screenAt(1, 0, 1920, 1080)] }).load('WindowHelper.js');
      const helper = new WindowHelper(appState());
      helper.createWindow();
      assert.deepEqual(helper.launcherWindow.getBounds(), { x: 360, y: 52, width: 1200, height: 800 });
      assert.deepEqual(helper.launcherWindow.getMinimumSize(), [1200, 800]);
      helper.centerAndShowWindow();
      assert.deepEqual(helper.launcherWindow.getBounds(), { x: 360, y: 116, width: 1200, height: 800 });
    }
  }));

  test('the scaling was turned up while it was open: Show Natively brings all of it back', () => quiet(async () => {
    const displays = [screenAt(1, 0, 1920, 1080)];
    const { WindowHelper } = world({ platform: 'win32', displays }).load('WindowHelper.js');
    const helper = new WindowHelper(appState());
    helper.createWindow();
    displays[0] = screenAt(1, 0, 1280, 720);
    helper.centerAndShowWindow();
    assert.ok(inside(helper.launcherWindow.getBounds(), displays[0].workArea));
  }));
});

describe('macOS: the launcher was closed with the red button', () => {
  const closed = (over) => {
    const w = world({ platform: 'darwin', displays: [screenAt(1, 0, 1728, 1117, 80)] });
    const { WindowHelper } = w.load('WindowHelper.js');
    const helper = new WindowHelper(appState(over));
    helper.switchToLauncher();
    assert.equal(w.created.length, 0, 'at the start, before the first window, a show makes none');
    helper.createWindow();
    helper.launcherWindow.emit('ready-to-show');
    helper.launcherWindow.close();
    const visible = () => w.created.filter((x) => !x.destroyed && x.visible).length;
    assert.equal(visible(), 0);
    return { helper, visible };
  };

  test('Cmd+B brings it back when it is painted, without taking the focus; the next Cmd+B hides it', () => quiet(async () => {
    const { helper, visible } = closed();
    helper.toggleMainWindow(true);
    assert.equal(visible(), 0, 'not before it is painted');
    helper.launcherWindow.emit('ready-to-show');
    assert.equal(visible(), 1);
    assert.ok(helper.launcherWindow.calls.some(([name]) => name === 'showInactive') && !helper.launcherWindow.calls.some(([name]) => name === 'show'));
    helper.toggleMainWindow(true);
    assert.equal(visible(), 0);
  }));

  test('so does "Show Natively" in the menu bar, with the focus', () => quiet(async () => {
    const { helper, visible } = closed();
    helper.centerAndShowWindow();
    helper.launcherWindow.emit('ready-to-show');
    assert.equal(visible(), 1);
    assert.ok(helper.launcherWindow.calls.some(([name]) => name === 'show'));
  }));

  test('closing it while the overlay is up makes no new one by itself', () => quiet(async () => {
    const w = world({ platform: 'darwin', displays: [screenAt(1, 0, 1728, 1117, 80)] });
    const { WindowHelper } = w.load('WindowHelper.js');
    const helper = new WindowHelper(appState());
    helper.createWindow();
    helper.setWindowMode('overlay');
    const made = w.created.length;
    assert.ok(helper.overlayWindow.isVisible());
    helper.launcherWindow.close();
    assert.equal(w.created.length, made);
    assert.equal(helper.launcherWindow, null);
    helper.centerAndShowWindow();
    helper.launcherWindow.emit('ready-to-show');
    assert.ok(helper.launcherWindow.isVisible());
  }));

  test('no window comes up while the app is quitting', () => quiet(async () => {
    let quitting = false;
    const { helper } = closed({ isQuitting: () => quitting });
    quitting = true;
    helper.toggleMainWindow(true);
    helper.centerAndShowWindow();
    assert.equal(helper.launcherWindow, null);
  }));
});

test('Windows: the click beside an open menu reaches the window that waits for it; macOS needs nothing', () => quiet(async () => {
  for (const platform of ['win32', 'darwin']) {
    const w = world({ platform, displays: [screenAt(1, 0, 1920, 1080)], tail: '\n;module.exports.__delivery = setNoActivateClickDelivery;' });
    const { WindowHelper, __delivery } = w.load('WindowHelper.js');
    const model = new w.FakeWindow({}); model.visible = true;
    const helper = new WindowHelper(appState({ getIsMeetingActive: () => true, modelSelectorWindowHelper: { getWindow: () => model, hideWindow() {} } }));
    helper.overlayWindow = new w.FakeWindow({ x: 600, y: 40, width: 700, height: 400 }); helper.overlayWindow.visible = true;
    const delivered = [];
    __delivery((win) => delivered.push(win));
    helper.createOverlayAuxWindows('x');
    helper.notifyOverlayPopover('model', true);
    assert.ok(helper.popoverCatcher.isVisible(), 'precondition: it is up');
    assert.equal(helper.popoverCatcher.options.focusable, false);
    assert.equal(delivered.includes(helper.popoverCatcher), platform === 'win32');
  }
}));

describe('the meeting ends or begins while the area picker is open', () => {
  const body = mainSlice('createScreenshotCaptureSession(captureKind, restoreFocus) {', 'async takeScreenshot(restoreFocus = true) {');
  for (const platform of ['darwin', 'win32']) for (const [from, to, hidden] of [['overlay', 'launcher', false], ['overlay', 'launcher', true], ['launcher', 'overlay', false], ['overlay', 'overlay', false], ['launcher', 'launcher', false]]) {
    test(`${platform}: ${from} to ${to}${hidden ? ', a quiet stop' : ''}`, () => quiet(async () => {
      const w = world({ platform, displays: [screenAt(1, 0, 1920, 1080)] });
      const { WindowHelper } = w.load('WindowHelper.js');
      const popup = { getSettingsWindow: () => null, getWindow: () => null, cancelPendingOpen() {}, reposition() {} };
      const helper = new WindowHelper(appState({ getUndetectable: () => hidden, getHideDockIcon: () => false, overlayCompanions: null, settingsWindowHelper: popup, modelSelectorWindowHelper: popup }));
      helper.createWindow();
      helper.setWindowMode(from);
      const Session = new Function('process', 'require', `return class { ${body} }`)(Object.create(process, { platform: { value: platform } }), () => { throw new Error('not here'); });
      const main = Object.assign(new Session(), { windowHelper: helper, settingsWindowHelper: popup, modelSelectorWindowHelper: popup, notesWindowHelper: { isVisible: () => false, isOpening: () => false, hide() {}, open() {} }, getMainWindow: () => helper.getMainWindow(), hideMainWindow: () => helper.hideMainWindow() });
      let picked; const picker = new Promise((ok) => { picked = ok; });
      const shot = main.withScreenshotCaptureSession('selective', false, async () => { await picker; throw new Error('Selection cancelled'); }).catch((e) => e.message);
      await new Promise((ok) => setTimeout(ok, 120));
      if (from !== to) helper.setWindowMode(to, hidden ? true : undefined, { hidden });
      picked();
      assert.equal(await shot, 'Selection cancelled');
      assert.deepEqual([helper.getCurrentWindowMode(), helper.overlayWindow.isVisible(), helper.launcherWindow.isVisible()], [to, to === 'overlay', to === 'launcher' && !hidden]);
    }));
  }
});
