// electron/utils/__tests__/ClickThroughExit2026_12_13.test.mjs
//
// Issue #845: click-through is refused when its exit shortcut cannot fire,
// because the overlay can then be neither clicked nor reached by a key.
// Both platform branches of the decision (clickThroughExit.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { clickThroughExitLive } = require(path.join(repoRoot, 'dist-electron/electron/utils/clickThroughExit.js'));

test('a registered hot key is a way out on macOS and Windows', () => {
  for (const platform of ['darwin', 'win32']) {
    assert.equal(clickThroughExitLive({ platform, hotkeyRegistered: true, hookSwallowsChord: false }), true, platform);
  }
});

test('macOS: with the hot key held by another app there is no way out', () => {
  assert.equal(clickThroughExitLive({ platform: 'darwin', hotkeyRegistered: false, hookSwallowsChord: false }), false);
  // The macOS tap never fires this chord, whatever the caller says.
  assert.equal(clickThroughExitLive({ platform: 'darwin', hotkeyRegistered: false, hookSwallowsChord: true }), false);
});

test('Windows: the shortcut guard fires the chord even when another app holds the hot key', () => {
  assert.equal(clickThroughExitLive({ platform: 'win32', hotkeyRegistered: false, hookSwallowsChord: true }), true);
  assert.equal(clickThroughExitLive({ platform: 'win32', hotkeyRegistered: false, hookSwallowsChord: false }), false, 'guard off or not running');
});

test('any other platform relies on the hot key alone', () => {
  assert.equal(clickThroughExitLive({ platform: 'linux', hotkeyRegistered: false, hookSwallowsChord: true }), false);
  assert.equal(clickThroughExitLive({ platform: 'linux', hotkeyRegistered: true, hookSwallowsChord: false }), true);
});
