// The hidden capture page dies while it is still loading (audio/fallback/captureHost.ts), 2026-12-25.
//
// Windows without its native audio module records through a hidden window. When its page stopped before it
// was up, the start that waited for it heard nothing for 15 seconds, and then the "did not load" of the dead
// page closed whatever window was there by that time: the one that was recording. Shared code; only Windows
// uses it in a shipped app (fallbackPolicy.ts). Electron is a stand-in here, no window is opened.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const windows = [];
class FakeWindow {
  constructor() {
    this.gone = false; this.on_ = {}; this.sent = [];
    const page = {};
    this.webContents = {
      id: windows.length + 1, send: (_channel, command) => this.sent.push(command),
      on: (name, fn) => { page[name] = fn; }, ipc: { on: (_channel, fn) => { this.says = (event) => fn({}, event); } },
    };
    this.crash = () => page['render-process-gone']({}, { reason: 'crashed' });
    windows.push(this);
  }
  on(name, fn) { this.on_[name] = fn; }
  loadFile() { return new Promise(() => {}); }
  isDestroyed() { return this.gone; }
  destroy() { this.gone = true; this.on_.closed?.(); }
}
const electron = {
  app: { getAppPath: () => root }, BrowserWindow: FakeWindow, desktopCapturer: {},
  session: { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDisplayMediaRequestHandler() {} }) },
};
const load = Module._load;
Module._load = function stand(request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };
const { captureHost, disposeCaptureHost } = createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/audio/fallback/captureHost.js'));

const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
/** A start: what came of it, and the end of its recording if there was one. */
function start(kind) {
  const s = { kind, session: null, failed: null, ended: null };
  captureHost().open(kind, null, { onData() {}, onEnded: (reason) => { s.ended = reason; } }).then((session) => { s.session = session; }, (error) => { s.failed = error.message; });
  return s;
}
/** The page of `win` is up and starts what it was asked for. */
async function comesUp(win) {
  win.says({ type: 'ready' }); await settle();
  for (const { type, id } of win.sent) if (type === 'start') win.says({ type: 'started', id, label: 'Speakers', nativeRate: 48000 });
  await settle();
}
beforeEach(() => { disposeCaptureHost(); windows.length = 0; });

test('the page stops while loading: that start fails at once, and the next window goes on recording', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mic = start('mic');
  await settle();
  windows[0].crash();
  await settle();
  assert.match(mic.failed ?? 'nothing was said', /capture page stopped \(crashed\)/);
  assert.ok(windows[0].gone);

  const system = start('system'); // the other channel, a moment later
  await settle();
  await comesUp(windows[1]);
  assert.ok(system.session);
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(system.ended, null, 'the dead page has no say in the new window');
  assert.equal(windows[1].gone, false);
});

test('a page that never comes up is still given up after 15 seconds, with its window', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mic = start('mic');
  await settle();
  t.mock.timers.tick(14_900); await settle();
  assert.equal(mic.failed, null);
  t.mock.timers.tick(200); await settle();
  assert.equal(mic.failed, 'the capture page did not load');
  assert.ok(windows[0].gone);
  // And the next start gets a window of its own.
  const again = start('mic');
  await settle();
  await comesUp(windows[1]);
  assert.ok(again.session);
});

test('at quit nobody is told, so nothing starts to record again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mic = start('mic');
  await settle();
  disposeCaptureHost();
  await settle();
  assert.ok(windows[0].gone);
  assert.equal(mic.failed, null);
});
