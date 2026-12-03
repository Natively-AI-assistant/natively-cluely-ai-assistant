// src/lib/__tests__/YearlySaveLabel2026_12_03.test.mjs
//
// Settings › Plans & Billing, Yearly (Evin, 2026-12-03): "2 months free" beside
// the monthly share ($12.50, $29.17) left no gap at a narrow card. The monthly
// face now carries "Save 17%", the yearly face keeps "2 months free"; each
// label swaps with its face in the same corner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { YEARLY_MONTHS_FREE } from '../apiPlans.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const code = readFileSync(resolve(__dirname, '..', '..', 'components/settings/NativelyApiSettings.tsx'), 'utf8');

test('the saving is derived from the free months: 2 of 12 is 17%', () => {
  assert.equal(YEARLY_MONTHS_FREE, 2);
  assert.match(code, /const YEARLY_SAVE_PERCENT = Math\.round\(\(YEARLY_MONTHS_FREE \/ 12\) \* 100\);/);
  assert.equal(Math.round((YEARLY_MONTHS_FREE / 12) * 100), 17);
});

test('monthly face: "Save 17%"; yearly face: "2 months free"; both in the pinned corner, swapping with the faces', () => {
  const i = code.indexOf('<span className="api-tier-yearly-save" aria-hidden="true">');
  assert.ok(i > 0, 'the pinned label is still there');
  const block = code.slice(i, i + 1600);
  assert.match(block, /\['month', `Save \$\{YEARLY_SAVE_PERCENT\}%`\], \['year', `\$\{YEARLY_MONTHS_FREE\} months free`\]/);
  assert.match(block, /const on = yearlyFace === face;/);
  assert.match(block, /opacity: on \? 1 : 0,/);
  assert.match(block, /className="col-start-1 row-start-1"/);
});
