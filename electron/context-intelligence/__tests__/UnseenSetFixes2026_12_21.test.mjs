// Fixes from the original-vs-current test on nine unseen meetings (fr9, 2026-12-21). Calendar and text only: the same
// on macOS and Windows. Switches: NATIVELY_DATE_SUMS_CROSS_LINE, NATIVELY_CALC_TARGET_ASK (=0 turns each off).
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/UnseenSetFixes2026_12_21.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { dateSums } = await load('context-intelligence/generation/dateSums.js');
const { windowCheckNote } = await load('context-intelligence/generation/windowCheck.js');
const { timeZoneNote, placesIn } = await load('context-intelligence/generation/timeZoneCheck.js');
const { calculationNotice } = await load('context-intelligence/generation/prompt-composer.js');
const NOW = new Date(2027, 2, 11, 10, 0);
const withEnv = (vars, fn) => {
  const before = {};
  for (const [k, v] of Object.entries(vars)) { before[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};

describe('a working-day sum across lines, with the holidays the documents name', () => {
  const DOCS = [
    '- Refunds: paid to the member\'s mobile money within 10 working days after the start date of the refund batch. Working days are Monday to Friday, not public holidays.',
    '- Public holidays in March and April 2027 (not working days): Good Friday 26 March, Easter Monday 29 March.',
    '- Refund RF-2291: UGX 150,000, in the refund batch starting Thursday 25 March 2027.',
  ].join('\n');
  test('10 working days after Thursday 25 March, skipping Good Friday and Easter Monday, is Monday 12 April', () => {
    const sums = dateSums(NOW, DOCS);
    assert.equal(sums.length, 1);
    assert.match(sums[0], /10 working days after Thursday 25 March 2027 is Monday 12 April 2027/);
    assert.match(sums[0], /Friday 26 March 2027, Monday 29 March 2027/);
  });
  test('without the holiday line it counts Monday to Friday only (Thursday 8 April)', () => {
    const sums = dateSums(NOW, DOCS.split('\n').filter((l) => !/Public holidays in/.test(l)).join('\n'));
    assert.match(sums[0], /is Thursday 8 April 2027/);
  });
  test('when the period line does not exclude holidays, none are skipped', () => {
    const sums = dateSums(NOW, DOCS.replace(', not public holidays', ''));
    assert.match(sums[0], /is Thursday 8 April 2027/);
  });
  test('two refund batches on two lines: no guess', () => {
    assert.deepEqual(dateSums(NOW, `${DOCS}\n- Refund RF-2300: in the refund batch starting Thursday 1 April 2027.`), []);
  });
  test('switched off', () => withEnv({ NATIVELY_DATE_SUMS_CROSS_LINE: '0' }, () => assert.deepEqual(dateSums(NOW, DOCS), [])));
});

describe('a line with a range of dates is not one date', () => {
  const DOCS = [
    '- Dates: Friday 9 April to Sunday 11 April 2027. Start: Taichung station.',
    '- Riders\' balance: cancellation up to 14 days before the start: full refund; from 7 to 13 days before: 50%.',
  ].join('\n');
  test('the start is not taken from the end of the range', () => {
    const note = windowCheckNote({ question: 'If a rider cancels, do they get the full refund? Before the start of the ride.', heard: true, material: DOCS, now: NOW });
    assert.doesNotMatch(note, /Sunday 11 April/);
  });
});

describe('time zones: unknown places, and the month asked about', () => {
  test('a Slovak city and Tashkent in April: 09:00 Žilina is 12:00 Tashkent (summer time)', () => {
    const note = timeZoneNote({ question: 'Until you move, our Monday stand-up is at nine Žilina time. What time is that for you in Tashkent in April?', heard: true, material: 'Office near Brno, Czechia.', now: NOW });
    assert.match(note, /Monday 5 April 2027/);
    assert.match(note, /09:00 in Žilina is 12:00 in Tashkent/);
  });
  test('"nine Foobar time" with an unknown place gets no note rather than another place from the documents', () => {
    assert.equal(timeZoneNote({ question: 'Our stand-up is at nine Foobar time. What time is that for you in Tashkent in April?', heard: true, material: 'Office in Brno.', now: NOW }), '');
  });
  test('the control: known places without a month still work', () => {
    assert.match(timeZoneNote({ question: 'Our stand-up is at nine Berlin time. What time is that for you in Tashkent?', heard: true, material: '', now: NOW }), /09:00 in Berlin is 13:00 in Tashkent/);
  });
  test('the added cities are known', () => {
    assert.deepEqual([...new Set(placesIn('Bratislava, Košice and Žilina').map((p) => p.zone))], ['Europe/Bratislava']);
    assert.equal(placesIn('Bratislava, Košice and Žilina').length, 3);
  });
});

describe('a target worked back from scores gets the calculation step', () => {
  test('"what do i need in the exam for 70 overall" with three scores', () => {
    assert.match(calculationNotice('if i get 80 in quizzes 55 in the midterm and 70 on the project what do i need in the exam for 70 overall', ''), /Calculation|CALC/i);
  });
  test('"what\'s my mark" with four scores', () => {
    assert.match(calculationNotice('Psst: if I got eighty in the quizzes, fifty five in the midterm, seventy on the project and sixty five in the exam, what\'s my mark?', ''), /Calculation|CALC/i);
  });
  test('not for questions with fewer than three figures, or other asks', () => {
    assert.equal(calculationNotice('What is my grade?', ''), '');
    assert.equal(calculationNotice('What do I need to bring on the first day?', ''), '');
  });
  test('switched off', () => withEnv({ NATIVELY_CALC_TARGET_ASK: '0' }, () => assert.equal(calculationNotice('if i get 80 in quizzes 55 in the midterm and 70 on the project what do i need in the exam for 70 overall', ''), '')));
});
