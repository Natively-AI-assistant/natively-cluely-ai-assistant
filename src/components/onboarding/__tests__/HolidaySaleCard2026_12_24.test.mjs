// The holiday sale card (2026-12-24): how it buys, how it closes, that its
// picture is still while the genie copies it, and that the drawing never throws
// at any moment. No platform input: the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { drawChristmas, drawFireworks, nearTeam, farTeam, SCENE_MOMENTS, SCENE_W } from '../holiday/holidayScenes.ts';

const here = dirname(fileURLToPath(import.meta.url));
// Windows checkouts can carry CRLF.
const read = (rel) => readFileSync(resolve(here, rel), 'utf8').replace(/\r\n/g, '\n');
const card = read('../HolidaySaleToaster.tsx');
const scene = read('../holiday/HolidayScene.tsx');
const host = read('../OrchestratedToasterHost.tsx');

test('one way to the checkout: the sale link, through the opener, on the sale\'s own surface', () => {
  assert.equal((card.match(/openExternal\?\.\(/g) || []).length, 1);
  assert.match(card, /const link = saleCheckoutUrl\(BUY_URL\[plan\.id\], HOLIDAY_SALE_CODES\[plan\.id\]\);\n\s*if \(link\)/);
  assert.match(card, /withUpgradeLink\(link, upgrade\), \{ surface: 'holiday_sale' \}/);
  assert.match(card, /hasNativelyKey\n\s*\? await window\.electronAPI\?\.getNativelyUpgradeLink\?\.\('plan'\)\.catch\(\(\) => null\)/);
});

test('acted only once the checkout opened; every other way out is "Not now"', () => {
  assert.equal((card.match(/onDismiss\('acted'\)/g) || []).length, 1);
  assert.match(card, /if \(opened\) closeThen\(\(\) => onDismiss\('acted'\)\);\n\s*else setOpenFailed\(true\);/);
  assert.match(card, /if \(e\.key === 'Escape'\) handleDismiss\(\);/);
  assert.match(card, /onBackdropClick=\{handleDismiss\}/);
  assert.match(host, /case 'xmas_sale':\n\s*case 'newyear_sale':\n[\s\S]{0,400}onDismiss=\{closeWith\(activeId\)\}/);
});

test('the terms are on the card, and no other code is named', () => {
  assert.match(card, /First month only, no other codes\. It then renews monthly at the regular\n\s*price unless you cancel first\. Sale orders and renewals are not refundable\./);
  for (const src of [card, scene, host, read('../../../lib/holidaySale.mjs')]) assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm, ''), /INSIDER20/);
});

test('no sale code in this public repository', () => {
  for (const rel of ['../../../lib/holidaySale.mjs', '../../../premium/index.tsx', '../HolidaySaleToaster.tsx']) {
    assert.doesNotMatch(read(rel), /discountCode=[A-Z0-9]|(max|ultra|unlimited): '[A-Z0-9]{3,}'/, rel);
  }
});

test('the picture moves only once the card has landed, and never with reduced motion', () => {
  assert.match(card, /running=\{visible && landed && windowFocused\}/);
  assert.match(card, /onOpened=\{\(\) => setLanded\(true\)\}/);
  assert.match(scene, /if \(reduced\) \{ draw\(moments\.still\); return; \}/);
  assert.match(scene, /return \(\) => cancelAnimationFrame\(raf\);/);
});

/** A 2D context that only checks what it is given. */
function strictContext() {
  let calls = 0;
  const finite = (name, args) => args.forEach((a) => { if (typeof a === 'number') assert.ok(Number.isFinite(a), `${name}(${args})`); });
  const target = { createRadialGradient: (...a) => { finite('gradient', a); assert.ok(a[2] >= 0 && a[5] >= 0); return { addColorStop() {} }; } };
  return new Proxy(target, {
    get: (o, k) => (k === 'calls' ? calls : k in o ? o[k] : (...a) => {
      calls++;
      finite(String(k), a);
      if (k === 'arc') assert.ok(a[2] >= 0, `arc radius ${a[2]}`);
      if (k === 'ellipse') assert.ok(a[2] >= 0 && a[3] >= 0, 'ellipse radii');
    }),
    set: (o, k, v) => {
      if (k === 'globalAlpha') assert.ok(v >= 0 && v <= 1.0001, `alpha ${v}`);
      if (k === 'lineWidth') assert.ok(v > 0, `line ${v}`);
      return true;
    },
  });
}

test('every moment of both pictures draws, over two whole rounds', () => {
  for (const draw of [drawFireworks, drawChristmas]) {
    const x = strictContext();
    for (let t = 0; t < 31; t += 0.21) draw(x, t);
    assert.ok(x.calls > 1000, 'something was drawn');
  }
});

test('Santa is on his way as the card opens, and in full view in the still', () => {
  const open = nearTeam(SCENE_MOMENTS.christmas.open);
  assert.ok(open.on && open.x > -159 && open.x < SCENE_W);
  const still = nearTeam(SCENE_MOMENTS.christmas.still);
  assert.ok(still.x >= 0 && still.x + 159 <= SCENE_W, `x ${still.x}`);
  assert.equal(nearTeam(12).on, false);
  assert.equal(farTeam(12).on, true);
  assert.equal(farTeam(5).on, false, 'never both at once');
});
