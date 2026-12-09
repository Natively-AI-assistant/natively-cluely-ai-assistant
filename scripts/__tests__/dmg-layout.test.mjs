// Tests for the styled macOS DMG window: scripts/lib/dmg-layout.cjs (the shared
// layout) and styledDmgArgs in scripts/afterAllArtifactBuild.cjs (the create-dmg
// arguments built from it). Pure argument checks plus a read of the committed
// TIFF's header: no create-dmg, hdiutil or Finder, so this runs on any CI host.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DMG_LAYOUT, DMG_BACKGROUND } = require('../lib/dmg-layout.cjs');
const { styledDmgArgs } = require('../afterAllArtifactBuild.cjs');

const base = { appName: 'Natively.app', identity: null, outDmg: '/out/N.dmg', stage: '/stage' };
const valueAfter = (args, flag, n = 1) => {
  const i = args.indexOf(flag);
  assert.ok(i >= 0, `${flag} missing`);
  return args.slice(i + 1, i + 1 + n);
};

test('create-dmg gets the window size and icon centres from the shared layout', () => {
  const args = styledDmgArgs({ ...base, exists: () => true, env: {} });
  const { window: win, iconSize, app, applicationsLink } = DMG_LAYOUT;
  assert.deepEqual(valueAfter(args, '--window-size', 2), [String(win.width), String(win.height)]);
  assert.deepEqual(valueAfter(args, '--icon-size'), [String(iconSize)]);
  assert.deepEqual(valueAfter(args, '--icon', 3), ['Natively.app', String(app.x), String(app.y)]);
  assert.deepEqual(valueAfter(args, '--app-drop-link', 2), [String(applicationsLink.x), String(applicationsLink.y)]);
  assert.deepEqual(args.slice(-2), ['/out/N.dmg', '/stage'], 'output dmg and source folder come last');
});

test('the background ships by default', () => {
  const args = styledDmgArgs({ ...base, exists: () => true, env: {} });
  assert.deepEqual(valueAfter(args, '--background'), [DMG_BACKGROUND]);
});

test('NATIVELY_DMG_BACKGROUND=0 ships the plain window', () => {
  const args = styledDmgArgs({ ...base, exists: () => true, env: { NATIVELY_DMG_BACKGROUND: '0' } });
  assert.equal(args.includes('--background'), false);
});

test('a missing background file is skipped with a warning, not a failed build', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const args = styledDmgArgs({ ...base, exists: (p) => p !== DMG_BACKGROUND, env: {} });
  assert.equal(args.includes('--background'), false);
  assert.equal(warn.mock.callCount(), 1);
});

test('the DMG is signed only when an identity is given', () => {
  const unsigned = styledDmgArgs({ ...base, exists: () => true, env: {} });
  assert.equal(unsigned.includes('--codesign'), false);
  const signed = styledDmgArgs({ ...base, identity: 'Developer ID Application: X', exists: () => true, env: {} });
  assert.deepEqual(valueAfter(signed, '--codesign'), ['Developer ID Application: X']);
});

test('the arrow gap and labels fit inside the window', () => {
  const { window: win, iconSize, app, applicationsLink } = DMG_LAYOUT;
  const half = iconSize / 2;
  assert.ok(applicationsLink.x - app.x - iconSize >= 120, 'room for the arrow between the icons');
  assert.ok(app.x - half >= 0 && applicationsLink.x + half <= win.width);
  // Finder's title bar (~28 pt) eats the bottom of the window; labels sit ~20 pt under the icon.
  assert.ok(app.y + half + 20 <= win.height - 28, 'labels clear the bottom edge');
});

// The committed TIFF must hold a 1x image at exactly the window's point size and a 2x
// one at double, or Finder draws it at the wrong scale (the old 4x PNG's bug).
test('build/dmg-background.tiff is 1x + 2x at the window size', () => {
  const buf = fs.readFileSync(DMG_BACKGROUND);
  const le = buf.toString('latin1', 0, 2) === 'II';
  const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const sizes = [];
  for (let ifd = u32(4); ifd; ) {
    const n = u16(ifd);
    const dims = {};
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      const tag = u16(e);
      const type = u16(e + 2);
      const val = type === 3 ? u16(e + 8) : u32(e + 8);
      if (tag === 256) dims.w = val;
      if (tag === 257) dims.h = val;
    }
    sizes.push([dims.w, dims.h]);
    ifd = u32(ifd + 2 + n * 12);
  }
  const { width, height } = DMG_LAYOUT.window;
  assert.deepEqual(sizes, [[width, height], [width * 2, height * 2]]);
});
