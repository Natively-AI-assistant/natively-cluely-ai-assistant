// electron/services/__tests__/ClickThroughRefusal2026_12_13.test.mjs
//
// Issue #845: click-through could be turned on while its exit shortcut could
// not fire (held by another app), leaving an overlay that could be neither
// clicked nor reached by a key. AppState refuses it and the overlay says why.
// AppState and the overlay are too large to run here, so this pins the wiring
// in source; the decision itself is tested in ClickThroughExit2026_12_13 and
// the hot-key check in GlobalShortcutScoping2026_09_23.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const main = read('electron/main.ts');
const overlay = read('src/components/NativelyInterface.tsx');

function body(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, `${signature} not found`);
  return src.slice(start, src.indexOf('\n  }\n', start));
}

test('turning click-through on is checked before the state changes', () => {
  const setter = body(main, 'public setOverlayMousePassthrough(state: boolean)');
  const check = setter.indexOf('state && !this.armClickThroughExit()');
  const assign = setter.indexOf('this.overlayMousePassthrough = state');
  assert.ok(check >= 0 && assign > check, 'the exit check must run before the state is set');
  assert.match(setter.slice(check, assign), /'overlay-mouse-passthrough-changed', false/, 'a refusal tells every window it is still off');
});

test('the check asks both the hot key and, on Windows, the shortcut guard', () => {
  const arm = body(main, 'private armClickThroughExit(): boolean');
  assert.match(arm, /armClickThroughExitHotkey\(\)/, 'readies the exit hot key first (registered, or restored if dropped)');
  assert.match(arm, /guardSwallowsAppChord\(exitId\)/);
  assert.match(arm, /platform: process\.platform/);
  assert.match(arm, /if \(!live\) \{\s*keybinds\.setClickThroughActive\(false\)/, 'a refusal gives the key back');
});

test('the toggle reports the state it ended in, not the one it asked for', () => {
  const toggle = body(main, 'public toggleOverlayMousePassthrough(): boolean');
  assert.match(toggle, /return this\.overlayMousePassthrough;/);
});

test('the overlay waits for main before showing click-through on, and shows the refusal', () => {
  assert.match(overlay, /onToggle=\{\(\) => requestMousePassthrough\(!isMousePassthrough\)\}/);
  assert.equal((overlay.match(/toggleMousePassthrough: \(\) => requestMousePassthrough\(!isMousePassthrough\)/g) ?? []).length, 2, 'both keydown handler copies');
  assert.doesNotMatch(overlay, /setIsMousePassthrough\(newState\)/, 'no optimistic "on" left');
  const request = overlay.slice(overlay.indexOf('const requestMousePassthrough'), overlay.indexOf('};', overlay.indexOf('const requestMousePassthrough')));
  assert.match(request, /if \(next\) setClickThroughRefused\(false\);\s*else setIsMousePassthrough\(false\);/);
  assert.match(request, /if \(next && !result\.enabled\) setClickThroughRefused\(true\)/);
  assert.match(overlay, /'click-through-refused': clickThroughRefused,/);
  assert.match(overlay, /testId="fold-click-through-refused"/);
});

test('the banner takes its words from the platform-aware copy, not a fixed string', () => {
  assert.match(overlay, /clickThroughRefusedCopy\(window\.electronAPI\?\.platform, t\)/);
  assert.match(overlay, /\{clickThroughRefusedText\.bannerLead\}/);
  assert.match(overlay, /\{clickThroughRefusedText\.bannerTail\}/);
  assert.doesNotMatch(overlay, /t\('is in use by another app, so there would be no way back/);
});

test('a refusal is cleared once click-through does turn on', () => {
  assert.match(overlay, /setIsMousePassthrough\(v\);\s*\/\/[^\n]*\n\s*if \(v\) setClickThroughRefused\(false\);/);
});

test('the Settings switch also waits for main and says why it stayed off', () => {
  const settings = read('src/components/SettingsOverlay.tsx');
  assert.match(settings, /if \(newState && !result\.enabled\) setMousePassthroughRefused\(true\)/);
  assert.match(settings, /mousePassthroughRefused\s*\?\s*clickThroughRefusedCopy\(window\.electronAPI\?\.platform, t\)\.settings/);
  assert.match(settings, /if \(enabled\) setMousePassthroughRefused\(false\)/);
});
