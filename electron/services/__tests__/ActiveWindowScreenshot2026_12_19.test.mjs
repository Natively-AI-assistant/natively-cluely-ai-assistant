// Active Window Screenshot (issue #849): "The screenshot shortcut captures the
// whole active screen. On an ultrawide monitor (49", 5120x1440) with several
// windows side by side, plus a second 21" monitor, the screenshot includes a
// lot of unrelated content." (Windows 11, 3.3.1)
//
//  - A separate shortcut, no key by default, set in Settings › Keybinds.
//  - It captures the window the user is working in: the native front-to-back
//    window list (native-module/src/front_windows.rs) picked in
//    electron/activeWindowCapture.ts, then the region capture with Natively's
//    windows hidden. Both platforms' rules are run here with the platform
//    passed in.
//  - The rest pins the wiring: keybind, main, IPC, preload, types, the
//    overlay's handlers, Settings, Help and the translations.
//
// Run with: npm run build:electron && node --test electron/services/__tests__/ActiveWindowScreenshot2026_12_19.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const { pickActiveWindow, activeWindowCaptureArea } = await import(
  pathToFileURL(path.resolve(root, 'dist-electron/electron/activeWindowCapture.js')).href
);

const OWN_PID = 4242;
const win = (over) => ({
  id: 1, pid: 100, owner: 'app', title: 't', x: 0, y: 0, width: 800, height: 600, foreground: false, ...over,
});

describe('pickActiveWindow', () => {
  test('darwin: the front window that is not Natively', () => {
    const list = [
      win({ id: 9, pid: OWN_PID, owner: 'Natively' }), // the launcher, focused
      win({ id: 7, pid: 200, owner: 'Google Chrome' }),
      win({ id: 5, pid: 300, owner: 'Zoom' }),
    ];
    assert.equal(pickActiveWindow(list, 'darwin', OWN_PID)?.id, 7);
  });

  test('win32: the foreground window, even below always-on-top windows in z-order', () => {
    const list = [
      win({ id: 50, pid: 500, owner: 'StickyNotes.exe' }), // topmost, not focused
      win({ id: 60, pid: 600, owner: 'chrome.exe', foreground: true }),
    ];
    // The native list puts the foreground window first; the pick does not rely on that.
    assert.equal(pickActiveWindow(list, 'win32', OWN_PID)?.id, 60);
  });

  test('win32: Natively in the foreground falls to the next window down', () => {
    const list = [
      win({ id: 10, pid: OWN_PID, owner: 'Natively.exe', foreground: true }),
      win({ id: 11, pid: 700, owner: 'Teams.exe' }),
    ];
    assert.equal(pickActiveWindow(list, 'win32', OWN_PID)?.id, 11);
  });

  test('helper and invisible windows (under 40 px a side) are never picked', () => {
    for (const platform of ['darwin', 'win32']) {
      const list = [win({ id: 1, width: 1, height: 1 }), win({ id: 2, width: 30, height: 600 }), win({ id: 3 })];
      assert.equal(pickActiveWindow(list, platform, OWN_PID)?.id, 3, platform);
    }
  });

  test('nothing to capture: null on both platforms', () => {
    for (const platform of ['darwin', 'win32']) {
      assert.equal(pickActiveWindow(null, platform, OWN_PID), null, platform);
      assert.equal(pickActiveWindow([], platform, OWN_PID), null, platform);
      assert.equal(pickActiveWindow([win({ pid: OWN_PID })], platform, OWN_PID), null, platform);
    }
  });

  test('any other platform is refused, not sent through one of these', () => {
    assert.throws(() => pickActiveWindow([win({})], 'linux', OWN_PID), /not supported on linux/);
  });
});

describe('activeWindowCaptureArea', () => {
  // The reporter's desk: a 5120x1440 ultrawide at the origin and a 21" monitor
  // to its right.
  const displays = [
    { bounds: { x: 0, y: 0, width: 5120, height: 1440 } },
    { bounds: { x: 5120, y: 0, width: 1920, height: 1080 } },
  ];
  const noDip = () => { throw new Error('toDip is for Windows only'); };

  test('darwin: points are used as they are', () => {
    const area = activeWindowCaptureArea({ x: 1700, y: 25, width: 1720, height: 1415 }, 'darwin', displays, noDip);
    assert.deepEqual(area, { x: 1700, y: 25, width: 1720, height: 1415 });
  });

  test('win32: physical pixels go through screenToDipRect', () => {
    let seen = null;
    const toDip = (r) => { seen = r; return { x: r.x / 1.5, y: r.y / 1.5, width: r.width / 1.5, height: r.height / 1.5 }; };
    const area = activeWindowCaptureArea({ x: 1500, y: 300, width: 1500, height: 900 }, 'win32', displays, toDip);
    assert.deepEqual(seen, { x: 1500, y: 300, width: 1500, height: 900 });
    assert.deepEqual(area, { x: 1000, y: 200, width: 1000, height: 600 });
  });

  test('a maximised window that hangs past the screen edge is cut to its screen, not stitched with the next', () => {
    // GetWindowRect of a maximised window: 8 px past the monitor on each side,
    // so 8 px of it lie on the 21" monitor to the right.
    const area = activeWindowCaptureArea({ x: -8, y: -8, width: 5136, height: 1456 }, 'win32', displays, (r) => r);
    assert.deepEqual(area, { x: 0, y: 0, width: 5120, height: 1440 });
  });

  test('a window across both monitors keeps both parts (the stitched capture takes it)', () => {
    const area = activeWindowCaptureArea({ x: 4800, y: 100, width: 1000, height: 1200 }, 'darwin', displays, noDip);
    // Ultrawide part 4800..5120 x 100..1300, monitor part 5120..5800 x 100..1080.
    assert.deepEqual(area, { x: 4800, y: 100, width: 1000, height: 1200 });
  });

  test('a window on no screen gives null', () => {
    assert.equal(activeWindowCaptureArea({ x: 9000, y: 0, width: 400, height: 400 }, 'darwin', displays, noDip), null);
  });

  test('any other platform is refused', () => {
    assert.throws(() => activeWindowCaptureArea({ x: 0, y: 0, width: 10, height: 10 }, 'linux', displays, noDip), /not supported/);
  });
});

describe('wiring', () => {
  const keybinds = read('electron/services/KeybindManager.ts');
  const main = read('electron/main.ts');

  test('the keybind exists, is global, and has no key by default', () => {
    const line = keybinds.split('\n').find((l) => l.includes("id: 'general:active-window-screenshot'"));
    assert.ok(line, 'DEFAULT_KEYBINDS entry');
    assert.match(line, /accelerator: '', isGlobal: true, defaultAccelerator: ''/);
  });

  test('it is overlay-only, like the other screenshot keys (not listed for launcher mode)', () => {
    const body = keybinds.slice(keybinds.indexOf('private shouldRegister('), keybinds.indexOf('private normalizeAccelerator('));
    assert.ok(body.includes("if (this.activeMode === 'overlay') return true;"));
    assert.ok(!body.includes('general:active-window-screenshot'));
  });

  test('main reads the window before the capture session hides Natively', () => {
    const fn = main.slice(main.indexOf('public async takeActiveWindowScreenshot('));
    const body = fn.slice(0, fn.indexOf('\n  }\n'));
    assert.ok(body.indexOf('getFrontWindows(') > 0);
    assert.ok(body.indexOf('getFrontWindows(') < body.indexOf('withScreenshotCaptureSession('));
    assert.match(body, /pickActiveWindow\(.*process\.pid\)/);
    assert.match(body, /screen\.screenToDipRect\(null, r\)/);
    assert.match(body, /takeSelectiveScreenshot\(area\)/);
    assert.match(main, /actionId === 'general:active-window-screenshot'[\s\S]{0,200}action: 'activeWindowScreenshot'/);
  });

  test('IPC, preload and the renderer type agree', () => {
    assert.match(read('electron/ipcHandlers.ts'), /safeHandle\('take-active-window-screenshot'[\s\S]{0,400}return \{ error:/);
    assert.match(read('electron/preload.ts'), /takeActiveWindowScreenshot: \(\) => ipcRenderer\.invoke\('take-active-window-screenshot'\)/);
    assert.match(read('src/types/electron.d.ts'), /takeActiveWindowScreenshot: \(\) => Promise<\{ path: string; preview: string \} \| \{ error: string \}>/);
  });

  test('the overlay handles the key both ways and shows a failure in the capture banner', () => {
    const ui = read('src/components/NativelyInterface.tsx');
    assert.equal((ui.match(/activeWindowScreenshot: async \(\) =>/g) || []).length, 2, 'initial ref and per-render update');
    assert.match(ui, /isShortcutPressed\(e, 'activeWindowScreenshot'\)/);
    assert.match(ui, /action === 'activeWindowScreenshot'\) generalHandlers\.activeWindowScreenshot\(\)/);
    // English, like main's capture-banner titles: the banner's error tone is
    // label.startsWith('Capture failed'), which a translated title would miss.
    assert.match(ui, /setCaptureFallback\(\{ kind: 'error', label: 'Capture failed: nothing was attached'/);
    assert.match(ui, /tone=\{captureFallback\.label\.startsWith\('Capture failed'\)/);
  });

  test('Settings › Keybinds and Help list it; the frontend id maps both ways', () => {
    const hook = read('src/hooks/useShortcuts.ts');
    assert.match(hook, /'general:active-window-screenshot': 'activeWindowScreenshot'/);
    assert.match(hook, /case 'activeWindowScreenshot': backendId = 'general:active-window-screenshot'/);
    assert.match(hook, /activeWindowScreenshot: \[\],/);
    assert.match(read('src/components/SettingsOverlay.tsx'), /updateShortcut\('activeWindowScreenshot', keys\)/);
    assert.match(read('src/components/settings/HelpSettings.tsx'), /shortcuts\.activeWindowScreenshot/);
    assert.match(read('src/components/ui/KeyRecorder.tsx'), /currentKeys\.length === 0[\s\S]{0,400}t\('Not set'\)/);
    // main's '' reaches the row as no keys, so "Not set" shows rather than a blank keycap.
    assert.match(read('src/utils/keyboardUtils.ts'), /export function acceleratorToKeys\(accelerator: string\): string\[\] \{\s*if \(!accelerator\) return \[\];/);
  });

  test('the native module exports the window list on both platforms', () => {
    const rs = read('native-module/src/front_windows.rs');
    assert.match(rs, /#\[cfg\(target_os = "macos"\)\]\s*mod imp/);
    assert.match(rs, /#\[cfg\(target_os = "windows"\)\]\s*mod imp/);
    assert.match(read('native-module/src/lib.rs'), /pub mod front_windows;/);
    assert.match(read('native-module/Cargo.toml'), /"Win32_Graphics_Dwm"/);
    assert.match(read('electron/audio/nativeModuleLoader.ts'), /getFrontWindows\?: \(limit: number\)/);
  });
});

describe('translations', () => {
  const file = read('src/i18n.activeWindowScreenshot.ts');
  const rows = [...file.matchAll(/^  '([^']+)': \[$/gm)].map((m) => m[1]);
  const used = new Set();
  for (const rel of [
    'src/components/SettingsOverlay.tsx',
    'src/components/settings/HelpSettings.tsx',
    'src/components/ui/KeyRecorder.tsx',
    'src/components/NativelyInterface.tsx',
  ]) {
    for (const m of read(rel).matchAll(/\bt\('([^']+)'\)/g)) used.add(m[1]);
  }

  test('every row is a string the UI passes to t(), with all five languages', () => {
    assert.ok(rows.length >= 4);
    for (const en of rows) {
      assert.ok(used.has(en), `leftover row: ${en}`);
      const block = file.slice(file.indexOf(`  '${en}': [`));
      const items = block.slice(0, block.indexOf('],')).split('\n').filter((l) => /^    '/.test(l));
      assert.equal(items.length, 5, `${en}: ru, zh, ja, es, pt`);
    }
  });

  test('the new strings each have a row', () => {
    for (const en of ['Active Window Screenshot', 'Active window screenshot', 'Attaches only the window you are working in. Set its key in Keybinds.', 'Not set']) {
      assert.ok(rows.includes(en), `missing row: ${en}`);
    }
  });

  test('merged into every language', () => {
    const i18n = read('src/i18n.tsx');
    for (const l of ['RU', 'ZH', 'JA', 'ES', 'PT']) assert.ok(i18n.includes(`...ACTIVE_WINDOW_SCREENSHOT_${l},`), l);
  });
});
