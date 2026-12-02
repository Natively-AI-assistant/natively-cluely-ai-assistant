// Top macOS 3.2.1 crash (main.js 527102:58, 18 installs, mid-run): the settings
// popup is parented to the launcher/overlay (showWindow -> setParentWindow), and
// Electron closes child windows with their parent. Closing the launcher on macOS
// (red button really closes it; Windows hides to tray) destroyed the settings
// window while SettingsWindowHelper kept the reference. The next launcher
// move/resize ran reposition(), which called isVisible() on the destroyed window
// BEFORE checking isDestroyed(): "Object has been destroyed", uncaught, app gone.
//
// Platform: the helper's guards are shared code; the fake window below behaves
// the same as Electron on both platforms (every method but isDestroyed throws
// once destroyed), so these cases pin the contract for darwin and win32 alike.

import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const created = [];

function fakeWindow() {
  const listeners = new Map();
  const state = { destroyed: false, visible: false, calls: [] };
  const own = {
    isDestroyed: () => state.destroyed,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
      return proxy;
    },
    once(event, fn) { return own.on(event, fn); },
    isVisible: () => state.visible,
    getBounds: () => ({ x: 0, y: 0, width: 180, height: 232 }),
    loadURL: () => Promise.resolve(),
    webContents: { send() {} },
  };
  const proxy = new Proxy(own, {
    get(target, prop) {
      if (prop === '__state') return state;
      if (prop === '__emit') {
        return (event) => { for (const fn of listeners.get(event) ?? []) fn(); };
      }
      if (prop === 'isDestroyed') return target.isDestroyed;
      if (state.destroyed) {
        // Electron: any other call on a destroyed BrowserWindow throws.
        throw new TypeError('Object has been destroyed');
      }
      if (prop in target) return target[prop];
      return (...args) => { state.calls.push([prop, ...args]); };
    },
  });
  return proxy;
}

const compiled = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../dist-electron/electron/SettingsWindowHelper.js',
);
const originalLoad = Module._load;
Module._load = function patched(request) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getAppPath: () => path.resolve('/natively-test-app') },
      BrowserWindow: function BrowserWindow() {
        const w = fakeWindow();
        created.push(w);
        return w;
      },
      screen: {
        getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      },
      nativeTheme: {},
    };
  }
  return originalLoad.apply(this, arguments);
};
const { SettingsWindowHelper } = await import(pathToFileURL(compiled));
Module._load = originalLoad;

function helperWithWindow() {
  const popover = [];
  const helper = new SettingsWindowHelper();
  helper.setWindowHelper({
    getMainWindow: () => null,
    getOverlayWindow: () => null,
    notifyOverlayPopover: (kind, open) => popover.push([kind, open]),
  });
  helper.preloadWindow();
  const win = created.at(-1);
  return { helper, win, popover };
}

test('reposition on a destroyed (but still referenced) settings window does not throw', () => {
  const { helper, win } = helperWithWindow();
  // The 3.2.1 state: destroyed with the parent, no 'closed' handler ran.
  win.__state.destroyed = true;
  assert.doesNotThrow(() => helper.reposition({ x: 10, y: 10, width: 800, height: 600 }));
});

test('repositionForOverlay on a destroyed settings window does not throw', () => {
  const { helper, win } = helperWithWindow();
  helper.overlayAnchor = { offsetXFromPanel: 4, offsetY: 6 };
  win.__state.destroyed = true;
  assert.doesNotThrow(() => helper.repositionForOverlay({ x: 0, y: 0, width: 732, height: 80 }, 66));
});

test('closing with the parent drops the reference, the anchor, and the popover catcher', () => {
  const { helper, win, popover } = helperWithWindow();
  helper.overlayAnchor = { offsetXFromPanel: 4, offsetY: 6 };
  win.__state.destroyed = true;
  win.__emit('closed');

  assert.equal(helper.getSettingsWindow(), null);
  assert.equal(helper.overlayAnchor, null);
  assert.deepEqual(popover, [['settings', false]]);
  // Later launcher moves are no-ops instead of touching a dead window.
  assert.doesNotThrow(() => helper.reposition({ x: 1, y: 1, width: 800, height: 600 }));
});

test('the next open after a parent close builds a fresh window', () => {
  const { helper, win } = helperWithWindow();
  win.__state.destroyed = true;
  win.__emit('closed');
  const before = created.length;

  helper.toggleWindow(100, 100);

  assert.equal(created.length, before + 1);
  assert.equal(helper.getSettingsWindow(), created.at(-1));
  assert.notEqual(helper.getSettingsWindow(), win);
});

test("a late 'closed' from an old window leaves the newer one alone", () => {
  const { helper, win: oldWin } = helperWithWindow();
  oldWin.__state.destroyed = true;
  // Replaced before the old window's 'closed' arrives.
  helper.preloadWindow();
  const newWin = created.at(-1);
  assert.notEqual(newWin, oldWin);

  oldWin.__emit('closed');

  assert.equal(helper.getSettingsWindow(), newWin);
});
