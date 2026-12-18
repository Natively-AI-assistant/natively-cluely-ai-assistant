// The working written on the SAME LINE as the answer is hidden too (2026-12-18).
//
// The filter hid a [[CALC]] block in front of the answer, and one whose tag opens a later line. Asked for a line to
// say ("i told her 20 percent by mistake, what do i say now"), the model wrote the line and the working after it with
// no line break: "... Does a 12 month term work for the clinic? [[CALC]] monthly_practice = 6 * 60 = 360 free_share =
// 2 / 12 = 0.1667 term_cost = 360 * 10 = 3600 [[/CALC]] [[GIST]] correct the 20%, offer the 12-month term", and the
// working reached the typing box as part of the answer. 1 of 192 typed answers whose request carried the calculation
// notice; none of the other 10,000 recorded answers has the form.
// The tag after text on the same line opens a block only when a step follows it (`name = ...`): "The tag [[CALC]] is
// internal." still passes whole. Nothing is shown and then taken back: the characters are held until they decide.
//
// Pure string work at the one point every provider's stream passes through: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/CalcScratchInline2026_12_18.test.mjs
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { StreamingCalcFilter, stripCalcScratch } from '../../../dist-electron/electron/llm/calcScratch.js';

const run = (text, size) => { const f = new StreamingCalcFilter(); let out = ''; const shown = []; for (let i = 0; i < text.length; i += size) { out += f.feed(text.slice(i, i + size)); shown.push(out); } return { out: out + f.finish(), scratch: f.scratch, shown }; };
const SIZES = [1, 2, 3, 5, 8, 13, 50, 9999];
const everySize = (text, want, check) => { for (const size of SIZES) { const r = run(text, size); assert.equal(r.out, want, `chunks of ${size}`);
  // Nothing shown is ever taken back: every partial output is a prefix of the final one.
  for (const s of r.shown) assert.ok(want.startsWith(s), `chunks of ${size}: shown ${JSON.stringify(s.slice(-40))} is not part of the final text`);
  if (check) check(r, size); } };

describe('a block on the same line as the answer never reaches the user', () => {
  test('the recorded answer: line to say, working, then the on-screen label, all on one line', () => {
    everySize('Does a 12 month term work for the clinic? [[CALC]] monthly_practice = 6 * 60 = 360 free_share = 2 / 12 = 0.1667 term_cost = 360 * 10 = 3600 [[/CALC]] [[GIST]] correct the 20%, offer the 12-month term',
      'Does a 12 month term work for the clinic? [[GIST]] correct the 20%, offer the 12-month term', (r) => assert.match(String(r.scratch), /monthly_practice = 6 \* 60 = 360/));
  });
  test('the block as the last thing, closed or not', () => {
    everySize('Nine points. [[CALC]] a = 21 - 12 = 9 [[/CALC]]', 'Nine points.');
    everySize('Nine points. [[CALC]] a = 21 - 12 = 9', 'Nine points.');
    everySize('Nine points.[[CALC]]a = 21 - 12 = 9[/CALC]', 'Nine points.');
    everySize('Nine points. [[ calc ]]\na = 21 - 12 = 9\n[[/CALC]]\n', 'Nine points.');
  });
  test('prose after the block continues the line', () => {
    everySize('It is 800. [[CALC]] d = 3200 * 0.25 = 800 [[/CALC]] The balance is due later.', 'It is 800. The balance is due later.');
  });
  test('the one-shot form removes it as well', () => {
    assert.equal(stripCalcScratch('Nine points. [[CALC]] a = 21 - 12 = 9 [[/CALC]]').text, 'Nine points.');
  });
});

describe('nothing else changes', () => {
  test('the tag named inside a sentence is not a block', () => {
    for (const text of ['The tag [[CALC]] is internal. Ignore it.', 'Write [[CALC]] first, then the answer.', 'It ends with the tag [[CALC]]', 'Two tags: [[CALC]] and [[/CALC]] wrap the working.',
      'The tag [[CALC]] x', 'A single bracket [CALC] total = 4 is not the tag.']) everySize(text, text, (r) => assert.equal(r.scratch, null));
  });
  test('brackets in ordinary text pass whole', () => {
    for (const text of ['Use [the docs](https://example.com) for that.', 'The list is [[1, 2], [3, 4]] here.', 'See note [c] and [[cal]] too.', 'It costs 5 [per chair] a month [', 'An array a = [[c']) everySize(text, text, (r) => assert.equal(r.scratch, null));
  });
  test('a block in front, and one on a later line, are removed as before', () => {
    everySize('[[CALC]]\na = 2 + 2 = 4\n[[/CALC]]\nFour.', 'Four.');
    everySize('It is 800.\n\n[[CALC]]\nd = 3200 * 0.25 = 800\n[[/CALC]]\n\nThe balance is due later.', 'It is 800.\n\nThe balance is due later.');
  });
});

// Found by replaying 14,340 recorded outputs through the filter at several chunk sizes: a leading block the model
// never closed was hidden when it arrived whole and SHOWN when the stream happened to break between "[[CALC]" and its
// second "]". The first "]" alone matched the tag, the second was taken for the first line of the working, and a
// block whose first line is "]" is not all working, so everything was released: "]\nbudget = 18000\nspent = 11500...".
describe('the opening tag split across two chunks', () => {
  test('a leading block that never closes stays hidden at every chunk size', () => {
    everySize('[[CALC]]\nbudget = 18000\nspent = 11500\nremaining = 18000 - 11500 = 6500\n', '', (r) => assert.match(String(r.scratch), /^\s*budget = 18000/));
    everySize('[[CALC]]\nfirst_shop = $45 = 45\nsecond_shop = $30 = 30', '');
  });
  test('a closed leading block: the working is kept without a stray bracket', () => {
    everySize('[[CALC]]\na = 2 + 2 = 4\n[[/CALC]]\nFour.', 'Four.', (r) => assert.equal(String(r.scratch).trim(), 'a = 2 + 2 = 4'));
  });
  test('the single-bracket tag still opens a block', () => {
    everySize('[CALC]\na = 2 + 2 = 4\n[/CALC]\nFour.', 'Four.');
  });
});
