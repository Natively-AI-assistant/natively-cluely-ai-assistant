import test from 'node:test';
import assert from 'node:assert/strict';
import {
  supportsScreenShareProtection,
  supportsHideAppIcon,
  supportsProcessDisguise,
  effectiveUndetectable,
  overlayAuxInline,
  resolveLinuxDisplayBackend,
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

test('overlay pill/toggle inline: only Linux on native Wayland', () => {
  const wayland = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' };
  assert.equal(overlayAuxInline('darwin', wayland), false, 'macOS keeps its aux windows');
  assert.equal(overlayAuxInline('win32', wayland), false, 'Windows keeps its aux windows');
  assert.equal(overlayAuxInline('linux', wayland), true);
  assert.equal(overlayAuxInline('linux', { WAYLAND_DISPLAY: 'wayland-0' }), true);
  assert.equal(overlayAuxInline('linux', wayland, 'x11'), false, 'XWayland can place windows');
  assert.equal(overlayAuxInline('linux', { XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'wayland-0' }), false);
  assert.equal(overlayAuxInline('linux', {}), false, 'plain X11');
  assert.equal(overlayAuxInline('linux', null), false);
});

test('display backend: null on macOS and Windows whatever the switch or env', () => {
  for (const platform of ['darwin', 'win32']) {
    assert.equal(resolveLinuxDisplayBackend(platform, 'x11', { DISPLAY: ':0' }), null);
    assert.equal(resolveLinuxDisplayBackend(platform, '', { WAYLAND_DISPLAY: 'wayland-0' }), null);
  }
});

test('display backend: Linux follows the ozone switch, never XDG_SESSION_TYPE', () => {
  // XWayland: the session says wayland, the windows are X11.
  const xwayland = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' };
  assert.equal(resolveLinuxDisplayBackend('linux', 'x11', xwayland), 'x11');
  assert.equal(resolveLinuxDisplayBackend('linux', 'wayland', { DISPLAY: ':0' }), 'wayland');
  // No switch: ozone-platform-hint=auto picks Wayland when WAYLAND_DISPLAY is set.
  assert.equal(resolveLinuxDisplayBackend('linux', '', xwayland), 'wayland');
  assert.equal(resolveLinuxDisplayBackend('linux', '', { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' }), 'x11');
  assert.equal(resolveLinuxDisplayBackend('linux', '', {}), null);
  assert.equal(resolveLinuxDisplayBackend('linux', undefined, null), null);
});
