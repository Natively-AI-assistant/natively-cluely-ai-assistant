// 'show-window' as the overlay's page sends it, whenever it opens itself again (an
// answer, a question from the phone): it asks for the overlay. While no meeting
// ran the window it got was the launcher, on top and with the keyboard focus.
//
// The compiled handler runs here with stand-in windows; no platform branch in it.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers, stub } from './ipcHandlersHarness.mjs';

const now = { mode: 'overlay', held: false };
const shown = [];
const h = loadHandlers({
  appState: {
    getWindowHelper: () => stub({
      getOverlayWindow: () => ({ isDestroyed: () => false, webContents: { id: 7 } }),
      isOverlayHeldHidden: () => now.held,
      getCurrentWindowMode: () => now.mode,
    }),
    showMainWindow: (inactive) => shown.push(inactive),
  },
});
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });

const ask = async (windowId, inactive, state) => {
  Object.assign(now, { held: false }, state);
  shown.length = 0;
  await h.windowOf(windowId).invoke('show-window', inactive);
  return [...shown];
};

test('the overlay is shown when it asks, in a meeting, as quietly as it asked', async () => {
  assert.deepEqual(await ask(7, true, { mode: 'overlay' }), [true]);
  assert.deepEqual(await ask(7, false, { mode: 'overlay' }), [false]);
});

test('no meeting runs: nothing comes up in its place', async () => {
  assert.deepEqual(await ask(7, true, { mode: 'launcher' }), []);
  assert.deepEqual(await ask(7, false, { mode: 'launcher' }), []);
});

test('a notepad meeting still holds the overlay down', async () => {
  assert.deepEqual(await ask(7, true, { mode: 'overlay', held: true }), []);
});

test('the launcher and other windows are answered as before', async () => {
  assert.deepEqual(await ask(1, false, { mode: 'launcher' }), [false]);
  assert.deepEqual(await ask(1, false, { mode: 'overlay', held: true }), [false]);
});
