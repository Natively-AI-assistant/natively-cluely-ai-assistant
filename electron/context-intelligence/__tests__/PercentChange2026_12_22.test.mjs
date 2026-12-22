// A percentage change said wrongly by the other person is checked in code and the note says how the answer opens.
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/PercentChange2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const base = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation');
const { percentChangeNote } = await import(pathToFileURL(path.join(base, 'percentChange.js')).href);
const { numberValue } = await import(pathToFileURL(path.join(base, 'ratePerSecond.js')).href);
const note = (question, heard = true) => percentChangeNote({ question, heard });

test('a wrong percentage gets the true figure and the shape of the reply', () => {
  const n = note("Two thousand 450 tonnes down to two thousand and nine: that's about twenty five percent, isn't it?");
  assert.match(n, /2,450 to 2,009 is a drop of 441, which is 18% of 2,450, not 25%/);
  assert.match(n, /Do not open with "you're right"/);
  assert.match(note('And the bill, 21,000 down to 15,300. So about 37%?'), /27\.1% of 21,000, not 37%/);
});
test('a right percentage is confirmed', () => {
  assert.match(note('Revenue went from 100 up to 150, so that is 50 percent?'), /50%, is right: say yes/);
});
test('no change phrase, spoken decimals, an unheard question and the switch give nothing', () => {
  assert.equal(note('Did you cut 20 percent?'), '');
  assert.equal(note('three point two percent down to zero point four. So about 70 percent?'), '');
  assert.equal(note('100 down to 50, about 50 percent?', false), '');
  process.env.NATIVELY_PERCENT_CHANGE_CHECK = '0';
  try { assert.equal(note('100 down to 50, about 50 percent?'), ''); } finally { delete process.env.NATIVELY_PERCENT_CHANGE_CHECK; }
});
test('"fifteen three" is not read as 18', () => {
  assert.equal(numberValue('fifteen three'), null);
  assert.equal(numberValue('two thousand and nine'), 2009); assert.equal(numberValue('twenty five hundred'), 2500); assert.equal(numberValue('one hundred twenty five'), 125);
});
