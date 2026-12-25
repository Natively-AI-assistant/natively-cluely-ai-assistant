// "The usual range is 40–50 €" was shown as "40, 50 €", "2019–2021" as "2019, 2021" (2026-12-25).
// Long dashes are taken out of answers, and the rule made a comma of every one, also of "to" and
// "minus". A stream brings the figures and the dash in separate pieces.
//
// Text only: the same on macOS and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/llm/postProcessor.js');
const { StreamingDashReducer, reduceDashes, reduceDashesInChunk } = require(dist);

const cuts = {
  whole: (t) => [t],
  words: (t) => t.match(/\s*\S+|\s+$/g),
  tokens: (t) => t.match(/ ?\p{L}+|\d{1,3}|\n+| ?[^\p{L}\d\n]/gu),
  letters: (t) => [...t],
};
function stream(text, cut) {
  const reducer = new StreamingDashReducer();
  return cut(text).map((piece) => reducer.reduce(piece)).join('') + reducer.flush();
}
/** The same result for every way the text can arrive, and for the two functions without a stream. */
function shown(text) {
  const out = reduceDashes(text);
  if (!text.includes('```')) assert.equal(reduceDashesInChunk(text), out);
  for (const [name, cut] of Object.entries(cuts)) assert.equal(stream(text, cut), out, name);
  return out;
}

describe('a dash that means "to" or "minus" stays one', () => {
  for (const [text, want] of [
    ['The usual range is $120k–$150k a year.', 'The usual range is $120k-$150k a year.'],
    ['Der Preis liegt bei 40–50 €.', 'Der Preis liegt bei 40-50 €.'],
    ['I worked there 2018–2021 and again 2022 – 2024.', 'I worked there 2018-2021 and again 2022 - 2024.'],
    ['Open 9:00 – 17:00, on Fridays 9:00—13:00.', 'Open 9:00 - 17:00, on Fridays 9:00-13:00.'],
    ['It takes 3–5 days, and 5% – 7% drop out.', 'It takes 3-5 days, and 5% - 7% drop out.'],
    ['From 2019 — 2021 I led the team.', 'From 2019 - 2021 I led the team.'],
    ['Open Monday–Friday, 10 AM–6 PM.', 'Open Monday-Friday, 10 AM-6 PM.'],
    ['Montag – Freitag, Januar – März.', 'Montag - Freitag, Januar - März.'],
    ['Pay is $120k – $150k, rent $900.', 'Pay is $120k - $150k, rent $900.'],
    ['$3–5 million in 2019–2021, up 12–15%.', '$3-5 million in 2019-2021, up 12-15%.'],
    ['Set `--from 2019–2021 — all` for $5–$6.', 'Set `--from 2019–2021 — all` for $5-$6.'],
    ['It was –5 °C outside.', 'It was -5 °C outside.'],
    ['12 March – 4 April 2024', '12 March - 4 April 2024'],
  ]) test(text, () => assert.equal(shown(text), want));
});

describe('a dash between two thoughts is a comma as before', () => {
  for (const [text, want] of [
    ['The Pro plan — our best seller — costs less.', 'The Pro plan, our best seller, costs less.'],
    ['The plan—as agreed—holds.', 'The plan, as agreed, holds.'],
    ['We grew 40% — 3 points more than planned.', 'We grew 40%, 3 points more than planned.'],
    ['I joined in 2019 — Rob hired me.', 'I joined in 2019, Rob hired me.'],
    ['It was late – I left.', 'It was late, I left.'],
    ['We met on Friday — everyone came.', 'We met on Friday, everyone came.'],
    ['Der Plan – wie vereinbart –, sagte er, gilt.', 'Der Plan, wie vereinbart, sagte er, gilt.'],
    ['`a` — `b` — `c`', '`a`, `b`, `c`'],
  ]) test(text, () => assert.equal(shown(text), want));
});

describe('the shape of an answer', () => {
  test('an empty table cell keeps its row, a list with dashes stays a list', () => {
    assert.equal(shown('| Plan | Price |\n| --- | --- |\n| Free | — |\n| Pro | $15 |'), '| Plan | Price |\n| --- | --- |\n| Free | - |\n| Pro | $15 |');
    assert.equal(shown('Steps:\n– Call them\n– Send the plan'), 'Steps:\n- Call them\n- Send the plan');
  });
  test('code is not touched, however it arrives', () => {
    const code = 'Here:\n```python\nx = "2019–2021 — done"\n```\nThe range is 5–7.';
    assert.equal(shown(code), 'Here:\n```python\nx = "2019–2021 — done"\n```\nThe range is 5-7.');
  });
  test('nothing is lost when the stream stops at a dash or a space', () => {
    const reducer = new StreamingDashReducer();
    assert.equal(reducer.reduce('It costs 40'), 'It costs 40');
    assert.equal(reducer.reduce('–'), '');
    assert.equal(reducer.reduce('50 €'), '-50 €');
    assert.equal(reducer.reduce(' and '), ' and');
    assert.equal(reducer.flush(), ' ');
    assert.equal(reducer.flush(), '');
  });
});
