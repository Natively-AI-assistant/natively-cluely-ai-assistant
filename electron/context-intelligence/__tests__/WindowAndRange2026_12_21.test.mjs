// Date windows and ranges worked out in code; a year in words brings the Today line (2026-12-21).
//
// A fresh set of nine meetings: "if we sign this week and cancel, do we get the two thousand back?" against "more than
// 180 days before the wedding ... comes back less EUR 300" (180 days before Saturday 4 September 2027 was Monday 8
// March) came back "yes, 1,700" in both recordings; "Saturday at eight in the morning" against a 48-hour band was
// called more than 48 hours away at 10:00 on Thursday; "12 to 15 working days after the first payment" with three
// holidays, "12 to 15 days after the order" and "7 to 10 working days" were each set wrongly against a date in the
// question; and "nineteen eighty six" with no written date gave no Today line, so "how many years ago" was 39 or 40.
// NATIVELY_WINDOW_CHECK, NATIVELY_QUESTION_DATE_RANGE (+ _COMPARE), NATIVELY_TODAY_SPOKEN_YEARS =0 turn them off.
// Calendar arithmetic only: no platform branch, the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/WindowAndRange2026_12_21.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { windowCheckNote, clockTimeIn } = await load('context-intelligence/generation/windowCheck.js');
const { questionDateRangeNote } = await load('context-intelligence/generation/questionDateRange.js');
const { todayNotice } = await load('context-intelligence/generation/prompt-composer.js');
const { notDecidedLine } = await load('context-intelligence/generation/notDecidedYet.js');

const NOW = new Date(2027, 2, 11, 10, 0);
const withEnv = (vars, fn) => {
  const before = {};
  for (const [k, v] of Object.entries(vars)) { before[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};

const WEDDING = [
  '- Wedding: Saturday 4 September 2027. Ceremony at the registry office in Krems at 13:00.',
  '- If we cancel: more than 180 days before the wedding, the EUR 2,000 comes back less EUR 300; from 180 to 60 days before, the EUR 2,000 is kept; less than 60 days before, we owe 50% of the expected total.',
].join('\n');
const FERRY = [
  '- Cancellation by the passenger: at least 48 hours before departure, full refund minus THB 100 per ticket; from 24 to 48 hours before, 50% refund; less than 24 hours before, no refund.',
  '- Refunds go back to the card used for the booking, in 7 to 10 working days (Monday to Friday, not counting Thai public holidays; the next one is Tuesday 6 April 2027, Chakri Day).',
  '- Hotel pick-up in Krabi town or Ao Nang: THB 150 per person, booked at least 12 hours before departure.',
].join('\n');
const SHEET = '- Installation time: 12 to 15 working days after the first payment. Working days are Monday to Friday, not counting Colombian public holidays; holidays up to April 2027: Monday 22 March, Thursday 25 March, Friday 26 March.';
const TRIP = '- We leave the academy in Accra on Thursday 8 April 2027 at 06:00. The drive takes 5 to 6 hours.\n- New away kit, from the supplier: delivered 12 to 15 days after the order.';

describe('a window before a dated event', () => {
  test('days: the 180-day point is already past', () => {
    const note = windowCheckNote({ question: 'Clara, if we sign this week and then something goes wrong and we cancel, do we get the two thousand back?', heard: true, material: WEDDING, now: NOW });
    assert.match(note, /the wedding is on Saturday 4 September 2027/);
    assert.match(note, /180 days before it is Monday 8 March 2027, already past/);
    assert.match(note, /60 days before it is Tuesday 6 July 2027, 117 days from today/);
  });
  test('days: a question about the wedding but not the window gets nothing', () => {
    assert.equal(windowCheckNote({ question: 'How many guests in total for the wedding, adults and children?', heard: true, material: WEDDING, now: NOW }), '');
  });
  test('hours: Saturday at eight in the morning is 46 hours away', () => {
    const note = windowCheckNote({ question: "Our boat on Saturday at eight in the morning, the three of us. Cancel it. I get everything back, yes?", heard: true, material: FERRY, now: NOW });
    assert.match(note, /it is now Thursday 11 March 2027, 10:00; Saturday 13 March 2027 at 08:00 is 46 hours from now/);
    assert.match(note, /48 hours before it is Thursday 11 March 2027 at 08:00, already past; 24 hours before it is Friday 12 March 2027 at 08:00, in 22 hours/);
    withEnv({ NATIVELY_WINDOW_CHECK_POINTS: '0' }, () => assert.doesNotMatch(windowCheckNote({ question: "Our boat on Saturday at eight in the morning. Cancel it. I get everything back, yes?", heard: true, material: FERRY, now: NOW }), /already past/));
  });
  test('clock times in words and figures', () => {
    assert.deepEqual(clockTimeIn('at eight in the morning'), { h: 8, m: 0 });
    assert.deepEqual(clockTimeIn('half past two in the afternoon'), { h: 14, m: 30 });
    assert.deepEqual(clockTimeIn('the 13:30 boat'), { h: 13, m: 30 });
    assert.deepEqual(clockTimeIn('around 7pm'), { h: 19, m: 0 });
  });
  test('a typed question, or the switch off, gets nothing', () => {
    const q = 'if we sign this week and cancel, do we get the two thousand back?';
    assert.equal(windowCheckNote({ question: q, heard: false, material: WEDDING, now: NOW }), '');
    withEnv({ NATIVELY_WINDOW_CHECK: '0' }, () => assert.equal(windowCheckNote({ question: q, heard: true, material: WEDDING, now: NOW }), ''));
  });
});

describe('a range of days in the notes', () => {
  test('working days after a payment, with holidays, against a date in the question', () => {
    const note = questionDateRangeNote({ question: "If we pay on Monday the fifteenth, will it be running by Tuesday the sixth of April? That's when Mother's Day orders start.", heard: true, material: SHEET, now: NOW });
    assert.match(note, /12 to 15 working days after Monday 15 March 2027 is between Monday 5 April 2027 and Thursday 8 April 2027/);
    assert.match(note, /skipping the holidays/);
    assert.match(note, /Tuesday 6 April 2027 falls inside that range: it may be in time, not certainly/);
  });
  test('calendar days after an order, against a leaving date in the notes', () => {
    const note = questionDateRangeNote({ question: 'If the logo gets approved and I order the away kit on Thursday the twenty fifth, will it be here before we leave?', heard: true, material: TRIP, now: NOW });
    assert.match(note, /12 to 15 days after Thursday 25 March 2027 is between Tuesday 6 April 2027 and Friday 9 April 2027\./);
    assert.match(note, /Thursday 8 April 2027 falls inside that range/);
  });
  test('working days from today, against a later date', () => {
    const note = questionDateRangeNote({ question: 'When does that money come back? I fly home on Saturday the twentieth.', heard: true, material: FERRY, now: NOW });
    assert.match(note, /7 to 10 working days from today, Thursday 11 March 2027, is between Monday 22 March 2027 and Thursday 25 March 2027/);
    assert.match(note, /Saturday 20 March 2027 comes before the first of those days/);
    withEnv({ NATIVELY_QUESTION_DATE_RANGE_COMPARE: '0' }, () => assert.doesNotMatch(questionDateRangeNote({ question: 'When does that money come back? I fly home on Saturday the twentieth.', heard: true, material: FERRY, now: NOW }), /comes before/));
  });
  test('a question that does not ask about timing, or the switch off, gets nothing', () => {
    assert.equal(questionDateRangeNote({ question: 'How long does installation take?', heard: true, material: SHEET, now: NOW }), '');
    withEnv({ NATIVELY_QUESTION_DATE_RANGE: '0' }, () => assert.equal(questionDateRangeNote({ question: 'If we pay on Monday the fifteenth, will it be running by Tuesday the sixth of April?', heard: true, material: SHEET, now: NOW }), ''));
  });
});

describe('a year said in words', () => {
  test('brings the Today line', () => {
    assert.match(todayNotice(NOW, 'How many years ago was its last visit?', "[INTERVIEWER]: Halley's comet last came close to the Sun in nineteen eighty six."), /It is Thursday 11 March 2027/);
    assert.equal(todayNotice(NOW, 'How many people came?', '[INTERVIEWER]: About twenty five of us.'), '');
    withEnv({ NATIVELY_TODAY_SPOKEN_YEARS: '0' }, () => assert.equal(todayNotice(NOW, 'How many years ago?', 'in nineteen eighty six'), ''));
  });
});

describe('not decided yet', () => {
  test('"start" alone does not tie a start-date question to "at the start"', () => {
    const material = '- Not decided: whether my husband and our son move to Doha with me at the start.';
    assert.equal(notDecidedLine('If you resigned on Monday the seventh of June, could you still start by the first of August?', material), null);
    assert.ok(notDecidedLine('Would your husband and son move to Doha with you?', material));
  });
  test('two shared four-letter words reach the line; one alone does not', () => {
    const material = '- Not decided: whether my husband and our son move to Doha with me at the start.';
    assert.ok(notDecidedLine('Would your family move to Doha with you?', material));
    assert.equal(notDecidedLine("How is the weather in Alexandria? Here in Doha it's lovely now.", material), null);
    // The family match (2026-12-22) also reaches this line; it is switched off here to prove it is the short words that did.
    withEnv({ NATIVELY_NOT_DECIDED_SHORT_WORDS: '0', NATIVELY_NOT_DECIDED_FAMILY: '0' }, () => assert.equal(notDecidedLine('Would your family move to Doha with you?', material), null));
  });
});

describe('a total, a conversion or a fit asked in other words', async () => {
  const { calculationNotice } = await load('context-intelligence/generation/prompt-composer.js');
  const ctx = 'The room is COP 174,910,400 and installation COP 9,500,000; IVA 19%. USD 1 = COP 4,100.';
  test('gets the calculation section', () => {
    for (const q of ["So everything in, with installation and IVA, what's the final number?", "What's that in dollars?", 'So the forty would just about do it, right?', 'And if you take Bura instead, does it still fit?', 'Is it worth it for a farmer, once you pay for the raft?']) {
      assert.match(calculationNotice(q, ctx), /# Calculation/, q);
    }
  });
  test('not without figures, and not with the switch off', () => {
    assert.equal(calculationNotice('Is the hall big enough?', 'No figures here.'), '');
    withEnv({ NATIVELY_CALC_FINAL_ASK: '0' }, () => assert.equal(calculationNotice("What's the final number?", ctx), ''));
  });
});
