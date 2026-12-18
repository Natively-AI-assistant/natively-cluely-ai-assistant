import test from 'node:test';
import assert from 'node:assert/strict';
import {
  supportsScreenShareProtection,
  supportsHideAppIcon,
  supportsProcessDisguise,
  effectiveUndetectable,
} from '../linuxPlatformPolicy.mjs';

test('screen-share protection: macOS and Windows keep it, Linux has none', () => {
  assert.equal(supportsScreenShareProtection('darwin'), true);
  assert.equal(supportsScreenShareProtection('win32'), true);
  assert.equal(supportsScreenShareProtection('linux'), false);
});

test('undetectable: macOS/Windows as requested; Linux only once a layer is armed', () => {
  assert.equal(effectiveUndetectable('darwin', true), true);
  assert.equal(effectiveUndetectable('win32', true), true);
  assert.equal(effectiveUndetectable('darwin', true, false), true, 'the Linux flag never affects macOS');
  assert.equal(effectiveUndetectable('win32', true, false), true, 'the Linux flag never affects Windows');
  assert.equal(effectiveUndetectable('linux', true), false);
  assert.equal(effectiveUndetectable('linux', true, true), true);
  for (const p of ['darwin', 'win32', 'linux']) assert.equal(effectiveUndetectable(p, false, true), false);
});

test('hide app icon: macOS Dock and Linux taskbar; Windows unchanged (no setting)', () => {
  assert.equal(supportsHideAppIcon('darwin'), true);
  assert.equal(supportsHideAppIcon('linux'), true);
  assert.equal(supportsHideAppIcon('win32'), false);
});

test('process disguise is offered on macOS and Windows only', () => {
  assert.equal(supportsProcessDisguise('darwin'), true);
  assert.equal(supportsProcessDisguise('win32'), true);
  assert.equal(supportsProcessDisguise('linux'), false);
});
