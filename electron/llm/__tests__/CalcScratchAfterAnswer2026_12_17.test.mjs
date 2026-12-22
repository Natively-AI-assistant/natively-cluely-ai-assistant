// The working written AFTER the answer is hidden too (2026-12-17).
//
// The notice asks for the [[CALC]] block before the answer, and the stream filter looked for it only there. In 7 of 783
// recorded answers to a request carrying the notice, the model answered first and wrote the block after, and the
// working was shown (the fixed filter hides it in all seven, at every chunk size tried): "A 25% deposit of 800 holds the date...\n\n[[CALC]]\ndeposit = 3200 * 0.25 = 800\n[[/CALC]]".
// A block whose tag opens a later line is now hidden the same way, at every chunk boundary, and the blank lines in
// front of it are not shown.
//
// Pure string work at the one point every provider's stream passes through: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/CalcScratchAfterAnswer2026_12_17.test.mjs
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { StreamingCalcFilter, stripCalcScratch } from '../../../dist-electron/electron/llm/calcScratch.js';

const run = (text, size) => { const f = new StreamingCalcFilter(); let out = ''; for (let i = 0; i < text.length; i += size) out += f.feed(text.slice(i, i + size)); return { out: out + f.finish(), scratch: f.scratch }; };
const SIZES = [1, 2, 3, 5, 8, 13, 50, 9999];
const everySize = (text, want, check) => { for (const size of SIZES) { const r = run(text, size); assert.equal(r.out, want, `chunks of ${size}`); if (check) check(r, size); } };

describe('a block after the answer never reaches the user', () => {
  test('answer, block, then the on-screen label', () => {
    everySize('A 25% deposit of **800** holds the date.\n\n[[CALC]]\ndeposit = 3200 * 0.25 = 800\n[[/CALC]]\n\n[[GIST]] 800 deposit holds the date',
      'A 25% deposit of **800** holds the date.\n\n[[GIST]] 800 deposit holds the date', (r) => assert.match(String(r.scratch), /deposit = 3200 \* 0\.25 = 800/));
  });
  test('answer, then the block as the last thing', () => {
    everySize('Nine points.\n\n[[CALC]] a = 21 - 12 = 9\n[[/CALC]]', 'Nine points.');
    everySize('Nine points.\n[CALC]\na = 21 - 12 = 9\n[/CALC]\n', 'Nine points.');
  });
  test('a block that never closes stays hidden when it is all working', () => {
    everySize('Nine points.\n\n[[CALC]]\na = 21 - 12 = 9\n', 'Nine points.');
  });
  test('prose after the block is kept, set off by a blank line', () => {
    everySize('It is 800.\n\n[[CALC]]\nd = 3200 * 0.25 = 800\n[[/CALC]]\n\nThe balance is due later.', 'It is 800.\n\nThe balance is due later.');
  });
  test('a block in front and another after', () => {
    everySize('[[CALC]]\na = 1 + 1 = 2\n[[/CALC]]\nTwo.\n\n[[CALC]]\nb = 2 + 2 = 4\n[[/CALC]]', 'Two.');
  });
  test('the one-shot form removes it as well', () => {
    assert.equal(stripCalcScratch('Nine points.\n\n[[CALC]]\na = 21 - 12 = 9\n[[/CALC]]').text, 'Nine points.');
  });
});

describe('nothing else changes', () => {
  test('lines that open with a bracket, a link or a code fence pass whole', () => {
    for (const text of ['Use a list:\n[1, 2, 3]\n[[1, 2], [3, 4]]\nDone.\n', 'See:\n[the docs](https://example.com)\n\nThat is all.', 'Here:\n```python\nx = [1]\n```\nDone.',
      'First line.\n\nSecond line.\n\n- a\n- b\n', 'One line, no break.', 'Ends with breaks.\n\n']) {
      everySize(text, text, (r) => assert.equal(r.scratch, null));
    }
  });
  test('the tag named inside a sentence is not a block', () => {
    everySize('The tag [[CALC]] is internal. Ignore it.', 'The tag [[CALC]] is internal. Ignore it.');
  });
  test('a leading block is removed as before', () => {
    everySize('[[CALC]]\na = 2 + 2 = 4\n[[/CALC]]\nFour.', 'Four.');
  });
});
