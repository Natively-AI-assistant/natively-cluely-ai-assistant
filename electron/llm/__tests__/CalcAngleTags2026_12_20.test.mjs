// "<CALC> trip_days = ... </CALC>" shown before the answer (2026-12-20).
//
// The working is asked for inside [[CALC]] and [[/CALC]] and removed before anyone sees it. Once in 21,553 recorded
// answers the model wrote the tags with angle brackets, and five lines of working were shown before the answer. The
// angle close tag was already known to the filter; the open tag now is, whole or arriving in pieces.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { StreamingCalcFilter, stripCalcScratch } from '../../../dist-electron/electron/llm/calcScratch.js';

const RECORDED = '<CALC>\ntrip_days = 12,13,14,15,16,17 = 6 days\nper_diem_day = 650\nper_person_trip = 6 * 650 = 3900\ncrew_total = 9 * 3900 = 35100\n</CALC>\n\nFrom travel day on Monday the 12th through the return on Saturday the 17th is six days, so that is **3,900 pesos** per person.';
const ANSWER = 'From travel day on Monday the 12th through the return on Saturday the 17th is six days, so that is **3,900 pesos** per person.';
const stream = (text, size) => { const f = new StreamingCalcFilter(); let out = ''; for (let i = 0; i < text.length; i += size) out += f.feed(text.slice(i, i + size)); return out + f.finish(); };

describe('the working block written with angle brackets', () => {
  test('hidden, whatever the size of the pieces it arrives in', () => {
    for (const size of [1, 2, 3, 5, 7, 16, 64, 4000]) assert.equal(stream(RECORDED, size), ANSWER, `pieces of ${size}`);
  });
  test('lower case and spaces in the tag', () => {
    assert.equal(stream('<calc >\nshare = 90 / 2 = 45\n</calc>\nEach of you pays 45.', 4), 'Each of you pays 45.');
  });
  test('the finished text is cleaned the same way', () => {
    assert.equal(stripCalcScratch(RECORDED).text.trim(), ANSWER);
  });
  test('an answer that only starts with an angle bracket is untouched', () => {
    for (const text of ['<b>Yes</b>, the total is 45.', '<calcium> is not a tag we use.', '< 5 percent of plots were lost.'])
      assert.equal(stream(text, 3), text, text);
  });
  test('the double-bracket form still works', () => {
    assert.equal(stream('[[CALC]]\nshare = 90 / 2 = 45\n[[/CALC]]\nEach of you pays 45.', 5), 'Each of you pays 45.');
  });
});
