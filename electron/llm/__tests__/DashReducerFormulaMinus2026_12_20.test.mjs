// The dash clean-up must not turn a minus into a comma (2026-12-20).
//
// A physics lecture answer was shown "Using \(a = (v, u)/t\)": the model had written "(v - u)", and the rule that turns
// a prose hyphen ("fast - really fast") into a comma took the two variables for words. Math inside \( \) and \[ \] is
// now left alone like $...$, and a single letter beside the hyphen is a variable, not a word.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { reduceDashes, reduceDashesInChunk, StreamingDashReducer } = require(path.resolve(process.cwd(), 'dist-electron/electron/llm/postProcessor.js'));
const all = (text) => [reduceDashes(text), reduceDashesInChunk(text), new StreamingDashReducer().reduce(text)];

test('a formula keeps its minus: inside \\( \\), inside \\[ \\], inside $ $, and bare', () => {
  for (const text of ['Using \\(a = (v - u)/t\\), the car goes from 20 m/s to 0 in 4 seconds.', 'So \\[ W = F - f \\] per metre.', 'Here $a = (v - u)/t$ holds.', 'Using a = (v - u)/t, the car slows.', 'The gap is x - y metres.',
    'Take velocity \\(v_final - v_initial\\) over time.'])
    for (const out of all(text)) assert.equal(out, text);
});
test('the minus survives a stream cut inside the math marks', () => {
  const r = new StreamingDashReducer();
  assert.equal(r.reduce('Using \\(a = (v') + r.reduce(' - u)/t\\), the car slows.'), 'Using \\(a = (v - u)/t\\), the car slows.');
});
test('a prose hyphen between words still becomes a comma, an em dash too', () => {
  for (const out of all('It is fast - really fast.')) assert.equal(out, 'It is fast, really fast.');
  for (const out of all('It was late - I left.')) assert.equal(out, 'It was late, I left.');
  for (const out of all('The plan \u2014 as agreed \u2014 holds.')) assert.equal(out, 'The plan, as agreed, holds.');
});
