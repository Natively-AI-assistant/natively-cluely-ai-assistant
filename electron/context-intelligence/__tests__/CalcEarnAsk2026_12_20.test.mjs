// "And in a month with fourteen nights, what would I earn before tax?" (2026-12-20).
//
// The work-it-out instruction is given when the question reads as a sum. This one has no "how much", so it was not
// given, and the answer listed the three pay items and stopped ("I'll confirm the exact monthly figure with
// payroll"): 2 of 2 recordings, and 0 of 24 replays gave the total (7 gave a wrong one, such as 840,800). With the
// instruction 22 of 24 give NOK 71,280. "what would I earn / save / owe", "before tax", "take-home" now count.
// NATIVELY_CALC_EARN_ASK=0 turns it off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { calculationNotice, CALCULATION_NOTICE } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);

const NOTES = '- Basic pay: NOK 720,000 a year before tax.\n- Coordinator allowance: NOK 48,000 a year, paid monthly.\n- Night supplement: NOK 65 an hour, only for hours worked between 22:00 and 06:00.';

describe('an earnings question is a sum', () => {
  test('the recorded questions', () => {
    for (const q of ['And in a month with fourteen nights, what would I earn before tax?', 'So what would I earn for one of those seven-day stretches, before tax?', 'After the exam, in a month with twenty night hours and two Sunday shifts, what would I earn before tax?',
      'We pay about nine rupees a unit from the grid. Roughly what would we save in a year?', 'Hold on, I thought his quote was a hundred and fifty one thousand before tax?', 'What is the take-home on that?', 'What do I owe after the deposit you hold?', 'And after taxes?'])
      assert.equal(calculationNotice(q, '', NOTES), CALCULATION_NOTICE, q);
  });
  test('not a sum: no instruction', () => {
    for (const q of ['What would you do in the first month?', 'How did you earn the trust of that team?', 'What do you make of the new rota?', 'What would I learn in the orientation weeks?', 'Is the tax office open on Fridays?'])
      assert.equal(calculationNotice(q, '', NOTES), '', q);
  });
  test('switched off: as before', () => {
    process.env.NATIVELY_CALC_EARN_ASK = '0';
    try { assert.equal(calculationNotice('And in a month with fourteen nights, what would I earn before tax?', '', NOTES), ''); assert.equal(calculationNotice('How much is that a month?', '', NOTES), CALCULATION_NOTICE); } finally { delete process.env.NATIVELY_CALC_EARN_ASK; }
  });
  test('still nothing without figures to work from', () => {
    assert.equal(calculationNotice('What would I earn before tax?', '', 'The role is on nights.'), '');
  });
});
