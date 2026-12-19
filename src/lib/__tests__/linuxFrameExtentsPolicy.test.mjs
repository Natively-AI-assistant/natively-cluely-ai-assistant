import test from 'node:test';
import assert from 'node:assert/strict';
import { overlayFrameExtents, sameExtents, wantsLinuxFrameExtents } from '../linuxFrameExtentsPolicy.mjs';

test('frame extents only for Linux with X11 windows; never macOS, Windows or native Wayland', () => {
  for (const platform of ['darwin', 'win32']) {
    assert.equal(wantsLinuxFrameExtents(platform, 'x11'), false);
    assert.equal(wantsLinuxFrameExtents(platform, null), false);
  }
  assert.equal(wantsLinuxFrameExtents('linux', 'x11'), true);
  assert.equal(wantsLinuxFrameExtents('linux', 'wayland'), false);
  assert.equal(wantsLinuxFrameExtents('linux', null), false);
});

test('extents come from the live layout and are converted to physical pixels', () => {
  // Measured layout: 732 DIP window, panel 64..668, inset 6.
  const g = { width: 732, panelLeft: 64, panelRight: 668, inset: 6 };
  assert.deepEqual(overlayFrameExtents({ ...g, scale: 1 }), [64, 64, 6, 6]);
  assert.deepEqual(overlayFrameExtents({ ...g, scale: 2 }), [128, 128, 12, 12]);
  assert.deepEqual(overlayFrameExtents({ ...g, scale: 1.25 }), [80, 80, 8, 8]);
  assert.deepEqual(overlayFrameExtents({ ...g, scale: 1.5 }), [96, 96, 9, 9]);
});

test('extents follow the box width: expanded panel has no side gutters', () => {
  assert.deepEqual(overlayFrameExtents({ width: 732, panelLeft: 0, panelRight: 732, inset: 6, scale: 1 }), [0, 0, 6, 6]);
  // Mid-spring, asymmetric while dragging a resize edge.
  assert.deepEqual(overlayFrameExtents({ width: 732, panelLeft: 20, panelRight: 700, inset: 6, scale: 1 }), [20, 32, 6, 6]);
});

test('missing left edge mirrors the right gutter; bad input never yields negatives', () => {
  assert.deepEqual(overlayFrameExtents({ width: 732, panelLeft: null, panelRight: 668, inset: 6, scale: 1 }), [64, 64, 6, 6]);
  assert.deepEqual(overlayFrameExtents({ width: 732, panelLeft: 900, panelRight: 9000, inset: -3, scale: 1 }), [732, 0, 0, 0]);
  assert.deepEqual(overlayFrameExtents({ width: 0, panelLeft: 0, panelRight: 0, inset: 6, scale: 1 }), [0, 0, 0, 0]);
  assert.deepEqual(overlayFrameExtents({ width: 732, panelLeft: 64, panelRight: 668, inset: 6, scale: NaN }), [64, 64, 6, 6]);
});

test('sameExtents compares all four values', () => {
  assert.equal(sameExtents([1, 2, 3, 4], [1, 2, 3, 4]), true);
  assert.equal(sameExtents([1, 2, 3, 4], [1, 2, 3, 5]), false);
  assert.equal(sameExtents(null, [1, 2, 3, 4]), false);
});
