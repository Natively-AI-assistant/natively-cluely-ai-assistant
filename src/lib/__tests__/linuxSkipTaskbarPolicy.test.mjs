import test from 'node:test';
import assert from 'node:assert/strict';
import { skipTaskbarMessageData, wantsLinuxX11SkipTaskbar, SKIP_TASKBAR_ATOM_NAMES } from '../linuxSkipTaskbarPolicy.mjs';

test('only Linux with X11 windows; never macOS, Windows or native Wayland', () => {
  for (const platform of ['darwin', 'win32']) for (const b of ['x11', 'wayland', null]) assert.equal(wantsLinuxX11SkipTaskbar(platform, b), false);
  assert.equal(wantsLinuxX11SkipTaskbar('linux', 'wayland'), false);
  assert.equal(wantsLinuxX11SkipTaskbar('linux', null), false);
  assert.equal(wantsLinuxX11SkipTaskbar('linux', 'x11'), true);
});

test('EWMH data: add (1), both atoms, source = application (1)', () => {
  assert.deepEqual(skipTaskbarMessageData(301, 302), [1, 301, 302, 1, 0]);
  assert.deepEqual(SKIP_TASKBAR_ATOM_NAMES, ['_NET_WM_STATE', '_NET_WM_STATE_SKIP_TASKBAR', '_NET_WM_STATE_SKIP_PAGER']);
});
