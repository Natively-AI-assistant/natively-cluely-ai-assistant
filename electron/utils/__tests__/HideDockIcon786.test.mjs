// Issue #786: a macOS "Hide Dock icon" setting that hides ONLY the Dock tile.
// The menu-bar icon, content protection, network behaviour and focus rules
// stay those of normal mode. Before this, the only way to lose the tile was
// Undetectable mode, which changes all of those.
//
// What this pins:
//   1. The pure policy (macDockPolicy.ts) on darwin, win32 and linux, with the
//      platform injected, so both branches run from either OS.
//   2. The reminder-draft launcher show re-hides the tile (behavioural, with
//      fakes).
//   3. Source contracts for the AppState / WindowHelper / IPC wiring, which
//      cannot be instantiated outside Electron. Each one names the bug it
//      stops.
//
// Windows has no Dock: the setting is not shown there, the getter reports
// false and the setter refuses with 'unsupported_platform'.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const dist = (p) => path.join(repoRoot, 'dist-electron/electron', p);

const {
  dockMustStayHidden,
  shouldPromoteToRegularAtStartup,
  planDisguiseTitleWrites,
} = require(dist('utils/macDockPolicy.js'));
const { showLauncherForReminderDraft } = require(dist('services/assist/reminderDraftWindow.js'));

const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const mainSource = read('electron/main.ts');
const whSource = read('electron/WindowHelper.ts');
const ipcSource = read('electron/ipcHandlers.ts');
const settingsUi = read('src/components/SettingsOverlay.tsx');

function methodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `could not locate ${signature}`);
  // The body opens after the return type (`): void {`), not at the first
  // brace: a parameter type such as `opts?: { hidden?: boolean }` has one.
  const opener = /\)\s*:\s*[\w<>[\]| ]+\s*\{/g;
  opener.lastIndex = start;
  const m = opener.exec(source);
  assert.ok(m, `could not find the body of ${signature}`);
  let i = m.index + m[0].length;
  const bodyStart = i;
  let depth = 1;
  while (i < source.length && depth > 0) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') depth--;
    i++;
  }
  assert.equal(depth, 0, `unbalanced braces in ${signature}`);
  return source.slice(bodyStart, i - 1);
}

// ─── 1. Pure policy ─────────────────────────────────────────────────────────

test('macOS: the tile is hidden by Undetectable OR by Hide Dock icon', () => {
  assert.equal(dockMustStayHidden('darwin', false, false), false, 'normal mode keeps its one tile');
  assert.equal(dockMustStayHidden('darwin', false, true), true, 'Hide Dock icon alone hides it');
  assert.equal(dockMustStayHidden('darwin', true, false), true, 'Undetectable alone still hides it');
  assert.equal(dockMustStayHidden('darwin', true, true), true);
});

test('Windows and Linux: no Dock, so the setting never hides anything', () => {
  for (const platform of ['win32', 'linux']) {
    for (const undetectable of [false, true]) {
      for (const hideDockIcon of [false, true]) {
        assert.equal(dockMustStayHidden(platform, undetectable, hideDockIcon), false,
          `${platform} undetectable=${undetectable} hideDockIcon=${hideDockIcon}`);
      }
    }
  }
});

test('startup never promotes to regular (adds a tile) while Hide Dock icon is on', () => {
  // Dev Electron.app is born without a tile (LSUIElement=1): normal mode adds one...
  assert.equal(shouldPromoteToRegularAtStartup('darwin', false, false, false), true);
  // ...but not when the user asked for none.
  assert.equal(shouldPromoteToRegularAtStartup('darwin', false, false, true), false);
  // The old three-argument call keeps its meaning (hideDockIcon defaults off).
  assert.equal(shouldPromoteToRegularAtStartup('darwin', false, false), true);
  assert.equal(shouldPromoteToRegularAtStartup('darwin', true, false), false);
  assert.equal(shouldPromoteToRegularAtStartup('win32', false, false, true), false);
});

test('disguise title writes do not re-show a tile hidden by Hide Dock icon (macOS only)', () => {
  // process.title on macOS re-registers the app with LaunchServices and brings
  // a hidden tile back; the +200/+1000/+5000 ms re-asserts did exactly that.
  assert.deepEqual(planDisguiseTitleWrites('darwin', false, true), {
    scheduleReasserts: false,
    skipUnchangedWrite: true,
    reassertStealthAfterWrite: true,
  });
  // Normal macOS mode is unchanged.
  assert.deepEqual(planDisguiseTitleWrites('darwin', false, false), {
    scheduleReasserts: true,
    skipUnchangedWrite: false,
    reassertStealthAfterWrite: false,
  });
  // Windows: process.title is only the console title; nothing changes.
  assert.deepEqual(planDisguiseTitleWrites('win32', false, true), {
    scheduleReasserts: true,
    skipUnchangedWrite: false,
    reassertStealthAfterWrite: false,
  });
});

// ─── 2. Reminder draft: the one launcher show outside switchToLauncher ─────

function fakeLauncher() {
  const calls = [];
  return {
    calls,
    isDestroyed: () => false,
    show: () => calls.push('show'),
    showInactive: () => calls.push('showInactive'),
    focus: () => calls.push('focus'),
    webContents: { send: () => calls.push('send') },
  };
}

test('reminder draft during a meeting: the shown launcher re-hides the tile AFTER show/focus', () => {
  const l = fakeLauncher();
  const order = [];
  const launcher = { ...l, show: () => order.push('show'), focus: () => order.push('focus') };
  showLauncherForReminderDraft({
    launcher,
    meetingActive: true,
    undetectable: false,
    centerAndShow: () => order.push('center'),
    reassertStealth: () => order.push('stealth'),
    reassertDock: () => order.push('dock'),
  }, { id: 'e1' });
  assert.deepEqual(order, ['show', 'focus', 'dock']);
});

test('reminder draft in Undetectable keeps the stealth path and does not double-drive the Dock', () => {
  const seen = [];
  showLauncherForReminderDraft({
    launcher: fakeLauncher(),
    meetingActive: true,
    undetectable: true,
    centerAndShow: () => seen.push('center'),
    reassertStealth: () => seen.push('stealth'),
    reassertDock: () => seen.push('dock'),
  }, { id: 'e1' });
  assert.deepEqual(seen, ['stealth']);
});

// ─── 3. Wiring contracts ────────────────────────────────────────────────────

test('_enforceDockState: the Dock follows dockMustStayHidden, the tray follows Undetectable alone', () => {
  const body = mainSource.slice(
    mainSource.indexOf('private _enforceDockState('),
    mainSource.indexOf('this._enforceDockState(wantUndetectable, targetFocusWindow, attempt + 1'),
  );
  assert.ok(
    /dockMustStayHidden\(\s*process\.platform\s*,\s*wantUndetectable\s*,\s*this\.hideDockIcon\s*\)/.test(body),
    'BUG: the Dock target must include Hide Dock icon, or the loop shows the tile the user hid.',
  );
  assert.ok(/decideDockTransition\(\s*wantDockHidden\s*,/.test(body),
    'BUG: the transition must be decided on the Dock target, not on Undetectable alone.');
  // The tray must not be tied to the Dock transition: with the Dock already
  // hidden by Hide Dock icon, turning Undetectable off applies no Dock change
  // but must still bring the menu-bar icon back.
  const trayIdx = body.search(/if\s*\(\s*wantUndetectable\s*\)\s*\{\s*this\.hideTray\(\);\s*\}\s*else\s*\{\s*this\.showTray\(\);/);
  assert.ok(trayIdx >= 0, 'BUG: the tray must follow wantUndetectable on every pass.');
  const applyBlockEnd = body.indexOf('Do NOT call focus()');
  assert.ok(trayIdx > applyBlockEnd, 'BUG: the tray sync must sit outside the shouldApply block.');
});

test('reassertDockPolicy: macOS only, Undetectable delegates, off when the setting is off', () => {
  const body = methodBody(mainSource, 'public reassertDockPolicy(');
  assert.ok(/process\.platform\s*!==\s*'darwin'\s*\)\s*return/.test(body), 'must no-op off macOS');
  assert.ok(/if\s*\(\s*this\.isUndetectable\s*\)\s*\{\s*this\.reassertUndetectableStealth\(\s*maxAttempts\s*\)/.test(body),
    'undetectable mode must keep its own, unchanged re-assert');
  assert.ok(/if\s*\(\s*!this\.hideDockIcon\s*\)\s*return/.test(body),
    'BUG: with the setting off a normal user\'s Dock must never be touched');
  assert.ok(/_enforceDockState\(\s*false\s*,/.test(body),
    'BUG: Hide Dock icon must run the loop as NOT undetectable, or it hides the tray and changes stealth state');
});

test('setHideDockIcon persists and converges on macOS, refuses elsewhere', () => {
  const body = methodBody(mainSource, 'public setHideDockIcon(');
  const guard = body.search(/process\.platform\s*!==\s*'darwin'\s*\)\s*return\s+false/);
  const persist = body.indexOf("SettingsManager.getInstance().set('hideDockIcon', enabled)");
  assert.ok(guard >= 0 && persist > guard, 'BUG: nothing may be saved off macOS');
  assert.ok(/_enforceDockState\(\s*this\.isUndetectable\s*,/.test(body), 'BUG: the change must converge through the self-verifying loop');
  assert.ok(/setTimeout\([\s\S]*?,\s*350\)/.test(body), 'BUG: the toggle must be debounced like setUndetectable');

  const getter = methodBody(mainSource, 'public getHideDockIcon(');
  assert.ok(/process\.platform\s*===\s*'darwin'\s*&&\s*this\.hideDockIcon/.test(getter), 'BUG: Windows must report the setting off');
});

test('every path that can reveal the tile re-hides it under Hide Dock icon', () => {
  // App re-open (Spotlight, `open -a`): must not dock.show() when the user hid it.
  const activate = mainSource.slice(mainSource.indexOf('app.on("activate"'));
  const hideBranch = activate.indexOf('appState.getHideDockIcon()');
  const showCall = activate.indexOf('app.dock.show()');
  assert.ok(hideBranch >= 0 && showCall > hideBranch,
    'BUG: the activate handler must check Hide Dock icon before it calls app.dock.show().');

  // Every launcher show funnels through switchToLauncher.
  const swl = methodBody(whSource, 'public switchToLauncher(');
  const lastShow = swl.lastIndexOf('.show()');
  const reassert = swl.search(/this\.appState\.reassertDockPolicy\(\)/);
  assert.ok(reassert > lastShow, 'BUG: switchToLauncher must re-hide the tile AFTER the launcher show.');

  // The two launcher shows outside switchToLauncher.
  assert.equal((ipcSource.match(/launcherWin\.show\(\);\s*launcherWin\.focus\(\);[\s\S]{0,120}appState\.reassertDockPolicy\(\)/g) || []).length, 2,
    'BUG: settings:open-tab and notes-window:open-meeting must re-hide the tile after their show.');

  // Startup converges with the startup budget.
  assert.ok(/appState\.reassertDockPolicy\(\s*DOCK_ENFORCE_STARTUP_MAX_ATTEMPTS\s*\)/.test(mainSource),
    'BUG: a packaged bundle is born with a tile; startup must hide it.');
  assert.ok(/shouldPromoteToRegularAtStartup\(process\.platform,[^\n]*,\s*appState\.getHideDockIcon\(\)\)\)/.test(mainSource),
    'BUG: startup must not add a tile the user hid.');
});

test('IPC and Settings: macOS-only toggle, typed boolean, honest failure on Windows', () => {
  assert.ok(ipcSource.includes("safeHandle('get-hide-dock-icon'"));
  const set = ipcSource.slice(ipcSource.indexOf("safeHandle('set-hide-dock-icon'"));
  assert.ok(/typeof enabled !== 'boolean'/.test(set.slice(0, 400)), 'BUG: the setter must reject non-booleans');
  assert.ok(set.slice(0, 400).includes("'unsupported_platform'"), 'BUG: Windows must get an explicit refusal');
  const uiIdx = settingsUi.indexOf("t('Hide Dock icon')");
  assert.ok(uiIdx >= 0, 'toggle missing');
  const gate = settingsUi.lastIndexOf('{isMac && (', uiIdx);
  assert.ok(gate >= 0 && uiIdx - gate < 1200, 'BUG: the toggle must render on macOS only');
});
