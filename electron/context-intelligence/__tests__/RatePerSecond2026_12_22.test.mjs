// Load figures turned into a per-second rate in code.
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/RatePerSecond2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { ratePerSecondNote, numberValue } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/ratePerSecond.js')).href);
const note = (question, heard = true) => ratePerSecondNote({ question, heard });

test('spoken and written numbers', () => {
  assert.equal(numberValue('2,400'), 2400); assert.equal(numberValue('two thousand 400'), 2400); assert.equal(numberValue('four thousand'), 4000);
  assert.equal(numberValue('twenty five hundred'), 2500); assert.equal(numberValue('ten'), 10); assert.equal(numberValue('1.5 million'), 1.5e6); assert.equal(numberValue('banana'), null);
});
test('couriers pinging every ten seconds, and orders an hour', () => {
  const n = note('About four thousand orders an hour at the dinner peak and two thousand 400 couriers online, each sending a GPS ping every ten seconds.');
  assert.match(n, /2,400 couriers, each once every 10 seconds, is 240 a second in all/);
  assert.match(n, /4,000 orders an hour is about 1\.11 a second/);
});
test('minutes, and a very small rate keeps its digits', () => {
  assert.match(note('We have 3,000 drivers, each sending a ping every minute'), /3,000 drivers, each once every 1 minute, is 50 a second in all/);
  assert.match(note('every door sends two events an hour'), /0\.000556 a second/);
});
test('a question without such figures, an unheard question, and the switch give nothing', () => {
  assert.equal(note('How many orders do you take a day?'), '');
  assert.equal(note('4,000 orders an hour', false), '');
  process.env.NATIVELY_RATE_PER_SECOND = '0';
  try { assert.equal(note('4,000 orders an hour'), ''); } finally { delete process.env.NATIVELY_RATE_PER_SECOND; }
});
