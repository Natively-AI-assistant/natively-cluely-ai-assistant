// A page that nobody can see gives back what it can fetch again (2026-12-29; utils/hiddenPageMemory.ts).
//
// In a meeting the start window is hidden, and its page kept 169 to 196 MB: decoded pictures, program text,
// empty room in its heaps. Asked to let go it holds 116 to 121 MB (macOS, twice), and comes back without a lost frame.
//
// The compiled WindowHelper runs here against stand-in windows, as macOS and as Windows. Not executed on Windows.
// Run: node --test electron/utils/__tests__/HiddenPageMemory2026_12_29.test.mjs  (after npm run build:electron)
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readSource } from './_sourceSlices.mjs';
import { world, screenAt, appState, quiet } from './_windowWorld.mjs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { repoRoot } from './_sourceSlices.mjs';

const CHANNEL = 'release-page-memory';
const load = () => createRequire(import.meta.url)(path.join(repoRoot, 'dist-electron/electron/utils/hiddenPageMemory.js'));
const page = (visible = false) => { const p = { visible, dead: false, told: 0, isDestroyed: () => p.dead, isVisible: () => p.visible, isMinimized: () => !!p.small, webContents: { isDestroyed: () => p.dead, isCrashed: () => !!p.crashed, send: (c) => { assert.equal(c, CHANNEL); p.told++; } } }; return p; };

test('only a page that stayed hidden is asked, once per hiding', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { HiddenPageMemory, HIDDEN_PAGE_REST_MS } = load(); const a = page(false), b = page(true); const m = new HiddenPageMemory(() => [a, b, null]);
    m.windowsChanged(); mock.timers.tick(HIDDEN_PAGE_REST_MS - 1); assert.equal(a.told, 0, 'not at once: Cmd+B twice must cost nothing');
    mock.timers.tick(1); assert.deepEqual([a.told, b.told], [1, 0]);
    m.windowsChanged(); mock.timers.tick(HIDDEN_PAGE_REST_MS); assert.equal(a.told, 1, 'still the same hiding');
    a.visible = true; m.windowsChanged(); a.visible = false; m.windowsChanged(); mock.timers.tick(HIDDEN_PAGE_REST_MS); assert.equal(a.told, 2, 'shown and hidden again');
    b.small = true; m.windowsChanged(); mock.timers.tick(HIDDEN_PAGE_REST_MS); assert.equal(b.told, 1, 'minimized: Windows still calls it visible');
  } finally { mock.timers.reset(); }
});

test('shown again in time, gone, or on the way out: nothing is sent', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { HiddenPageMemory, HIDDEN_PAGE_REST_MS } = load(); const a = page(false), gone = page(false), crashed = page(false); crashed.crashed = true; const m = new HiddenPageMemory(() => [a, gone, crashed]);
    m.windowsChanged(); mock.timers.tick(HIDDEN_PAGE_REST_MS / 2); a.visible = true; gone.dead = true; m.windowsChanged(); mock.timers.tick(HIDDEN_PAGE_REST_MS * 2); assert.deepEqual([a.told, gone.told, crashed.told], [0, 0, 0]);
    a.visible = false; m.windowsChanged(); m.dispose(); mock.timers.tick(HIDDEN_PAGE_REST_MS * 2); assert.equal(a.told, 0);
  } finally { mock.timers.reset(); }
});

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: in a meeting the start window lets go, the meeting window does not; after it the other way round`, async () => {
    await quiet(async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      try {
        let meeting = false; const w = world({ platform, displays: [screenAt(1, 0, 1440, 900)] }); const { WindowHelper } = w.load('WindowHelper.js');
        const h = new WindowHelper(appState({ getIsMeetingActive: () => meeting })); h.createWindow();
        const told = (win) => win.sent.filter((c) => c === CHANNEL).length; const ms = load().HIDDEN_PAGE_REST_MS + 1000;
        for (const f of w.created) { f.sent = []; f.webContents.send = (c) => f.sent.push(c); }
        const raw = (win) => w.created.find((f) => f.proxy === win); const launcher = raw(h.getLauncherWindow()), overlay = raw(h.getOverlayWindow()); assert.ok(launcher && overlay);
        launcher.visible = true; meeting = true; h.switchToOverlay(); mock.timers.tick(ms); assert.equal(launcher.visible, false);
        assert.deepEqual([told(launcher), told(overlay)], [1, 0]);
        h.hideMainWindow(); mock.timers.tick(ms); assert.equal(told(overlay), 0, 'hidden in a running meeting: the next answer must come as fast as ever');
        meeting = false; h.switchToLauncher(); mock.timers.tick(ms); assert.equal(launcher.visible, true); assert.deepEqual([told(launcher), told(overlay)], [1, 1]);
        // Behind another window: nobody called hide(), but macOS counts it as hidden and Electron says so.
        launcher.visible = false; launcher.emit('hide'); mock.timers.tick(ms); assert.equal(told(launcher), 2, 'covered by another window');
        launcher.visible = true; launcher.emit('show'); launcher.visible = false; launcher.emit('hide'); mock.timers.tick(ms); assert.equal(told(launcher), 3, 'seen in between');
        launcher.visible = true; launcher.emit('show'); mock.timers.tick(ms); assert.equal(told(launcher), 3);
      } finally { mock.timers.reset(); }
    });
  });
}

test('the page answers by emptying its caches, and nothing else hangs on the message', () => {
  const src = readSource('electron/preload.ts'); assert.match(src, /import \{[^}]*\bwebFrame\b[^}]*\} from 'electron'/);
  assert.match(src, /ipcRenderer\.on\('release-page-memory', \(\) => webFrame\.clearCache\(\)\)/);
});
