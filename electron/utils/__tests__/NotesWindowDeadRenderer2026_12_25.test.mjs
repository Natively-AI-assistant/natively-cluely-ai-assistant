// The notes window's page dies (crash, out of memory, killed by the system).
//
// Nothing brought it back: main.ts does not reload it, and the helper reused
// the window because it was not destroyed. It stayed up empty, also when the
// user closed and opened it again, until the app was restarted. And any
// window's dead page stopped the local memory server until the next start.
//
// The real NotesWindowHelper runs here on a stand-in Electron; its platform
// rules (utils/notesWindowPolicy.ts) are tested for both systems in
// MeetingNotesWindow2026_10_15. Not executed on Windows.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { braceBlock, readSource, repoRoot } from './_sourceSlices.mjs';

const AREA = { x: 0, y: 0, width: 1500, height: 900 };
const made = [];
const typing = [];
let saved;

class FakeWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.bounds = { x: options.x ?? 40, y: options.y ?? 40, width: options.width, height: options.height };
    this.visible = false;
    this.destroyed = false;
    this.shows = [];
    this.webContents = Object.assign(new EventEmitter(), { crashed: false, isCrashed() { return this.crashed; }, isDestroyed: () => this.destroyed, send() {}, setWindowOpenHandler() {}, session: { setPermissionRequestHandler() {} } });
    made.push(this);
    // Everything a platform rule may call on it that this test does not look at.
    return new Proxy(this, { get: (target, name) => (name in target ? target[name] : typeof name === 'string' && /^(set|move|focus|blur)/.test(name) ? () => {} : undefined) });
  }
  isDestroyed() { return this.destroyed; }
  destroy() { if (this.destroyed) return; this.destroyed = true; this.visible = false; this.emit('closed'); }
  isVisible() { return this.visible; }
  show() { this.shows.push('active'); this.visible = true; this.emit('show'); }
  showInactive() { this.shows.push('inactive'); this.visible = true; this.emit('show'); }
  hide() { this.visible = false; this.emit('hide'); }
  getBounds() { return { ...this.bounds }; }
  loadURL() { this.loading = setTimeout(() => { if (!this.destroyed) this.emit('ready-to-show'); }, 2); return Promise.resolve(); }
  getNativeWindowHandle() { return Buffer.alloc(8); }
}
const electron = {
  app: Object.assign(new EventEmitter(), { isPackaged: true, getAppPath: () => repoRoot, getPath: () => '/nowhere', getVersion: () => '0' }),
  BrowserWindow: FakeWindow,
  screen: { getAllDisplays: () => [{ id: 1, workArea: AREA, bounds: AREA }], getPrimaryDisplay: () => ({ workArea: AREA }), on() {} },
  ipcMain: { on() {}, handle() {} }, nativeTheme: { on() {} }, systemPreferences: {},
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };
const require = createRequire(import.meta.url);
const { NotesWindowHelper } = require(path.join(repoRoot, 'dist-electron/electron/NotesWindowHelper.js'));
const { NOTES_WINDOW_LAYOUT } = require(path.join(repoRoot, 'dist-electron/electron/utils/notesWindowPolicy.js'));
Module._load = load;

const turn = (ms = 15) => new Promise((done) => setTimeout(done, ms));
/** The helper with its settings and the keyboard hook replaced. */
function helper() {
  const it = new NotesWindowHelper();
  it.readState = () => saved;
  it.saveState = function (patch = {}) { const w = this.getWindow(); if (w) saved = { ...w.getBounds(), open: patch.open ?? saved?.open ?? false, layout: NOTES_WINDOW_LAYOUT }; };
  it.stealthTyping = () => ({ stopIfTarget: (target) => typing.push(target), setNotesWindow() {}, getTarget: () => 'notes', isActive: () => true });
  it.seen = [];
  it.onVisibilityChange((up) => it.seen.push(up));
  return it;
}
const die = async (win, reason = 'crashed') => { win.webContents.crashed = true; win.webContents.emit('render-process-gone', {}, { reason }); await turn(); };
beforeEach(() => { made.length = 0; typing.length = 0; saved = null; });

for (const reason of ['crashed', 'oom', 'killed']) {
  test(`a window that was up comes back with a living page, in its place and without focus (${reason})`, async () => {
    const notes = helper();
    notes.open({ activate: true });
    await turn();
    made[0].bounds = { x: 300, y: 120, width: 420, height: 500 };
    await die(made[0], reason);

    assert.equal(made.length, 2);
    assert.equal(made[0].destroyed, true, 'the empty window is gone');
    assert.equal(notes.getWindow().webContents.isCrashed(), false);
    assert.equal(notes.isVisible(), true);
    assert.deepEqual(made[1].shows.filter((how) => how === 'active'), [], 'it does not take the focus from the meeting app');
    assert.deepEqual([made[1].bounds.x, made[1].bounds.y], [300, 120]);
    assert.ok(typing.includes('notes'), 'typing into the dead page ended: the hook would swallow the keys');
  });
}

test('one that was hidden is built again at its next open', async () => {
  const notes = helper();
  notes.open({ activate: false });
  await turn();
  notes.hide(true);
  await die(made[0]);
  assert.equal(made.length, 1, 'nothing comes up by itself');
  assert.equal(notes.getWindow(), null);

  notes.open({ activate: true });
  await turn();
  assert.equal(made.length, 2);
  assert.equal(notes.isVisible(), true);
  assert.equal(notes.getWindow().webContents.isCrashed(), false);
});

test('a page that dies while it is still loading is replaced too', async () => {
  const notes = helper();
  notes.open({ activate: false });
  assert.equal(notes.isOpening(), true);
  await die(made[0]);
  assert.equal(notes.isVisible(), true);
  assert.equal(made.length, 2);
});

test('a page that dies on every start is not rebuilt in a loop, and the Notes button says closed', async () => {
  const notes = helper();
  notes.open({ activate: false });
  await turn();
  for (let i = 0; i < 4; i++) await die(made.at(-1));
  assert.equal(made.length, 4, 'the first and three replacements');
  assert.equal(notes.getWindow(), null);
  assert.equal(notes.seen.at(-1), false);
  notes.open({ activate: true });
  await turn();
  assert.equal(notes.isVisible(), true, 'the user can still open it');
});

test('nothing is rebuilt while the app quits, nor for a page that ended normally', async () => {
  const notes = helper();
  notes.open({ activate: false });
  await turn();
  await die(made[0], 'clean-exit');
  assert.equal(made.length, 1);
  assert.equal(made[0].destroyed, false);
  electron.app.emit('before-quit');
  await die(made[0]);
  assert.equal(made.length, 1);
});

test('a dead page stops the memory server only when the app ends with it', () => {
  const main = readSource('electron/main.ts');
  const at = main.indexOf("app.on('render-process-gone', (_event, webContents, details) => {");
  const body = braceBlock(main, main.indexOf('(_event, webContents, details) =>', at)).toString();
  const stops = [...body.matchAll(/stopAppManagedHindsight\('([^']+)'\)/g)].map((m) => m[1]);
  assert.deepEqual(stops, ['render-process-gone', 'render-process-gone-loop-giveup']);
  assert.match(body, /if \(appState\.isQuitting\?\.\(\)\) \{[^}]*stopAppManagedHindsight\('render-process-gone'\);\s*emergencyCloseDatabase\('render-process-gone'\);/);
  assert.match(body, /stopAppManagedHindsight\('render-process-gone-loop-giveup'\);\s*terminateAfterFatalError\(/);
});
