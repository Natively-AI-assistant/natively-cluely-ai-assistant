// "Can we do the operation on Tuesday the twenty fourth?" when the 24th of March 2027 is a Wednesday (2026-12-20).
//
// The clinic's sheet: "Free surgery slots left in March 2027: Tuesday 23, Thursday 25, Tuesday 30." Both recordings
// offered the right slots and never said the 24th is a Wednesday ("Tuesday the 24th isn't one of our free slots"),
// and 0 of 24 replays did. With one worked-out line under the question 23 of 24 say it. The month is taken only
// where it cannot be argued about: the one month the documents name with a year, or, when they name none, the next
// such day from today (and then only when the last such day does not fit the weekday either).
// NATIVELY_STATED_WEEKDAY_NO_MONTH=0 turns this part off; NATIVELY_STATED_WEEKDAY_NOTE=0 the whole line.
// Text and calendar only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.NATIVELY_STATED_WEEKDAY_OPEN = '0'; // the opening sentence is tested in StatedWeekdayOpen2026_12_20

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { statedWeekdayConflicts, statedWeekdayNote } = require(path.join(DIST, 'context-intelligence/generation/statedWeekday.js'));
const { weekdayDayOnly, monthsWithYear } = require(path.join(DIST, 'llm/weekdayFix.js'));
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

// The meeting is on Thursday 11 March 2027. A made-up vet clinic.
const NOW = new Date(2027, 2, 11, 10, 0, 0);
const SHEET = '# Front desk sheet\n- Surgery days: Tuesdays and Thursdays only. Free surgery slots left in March 2027: Tuesday 23, Thursday 25, Tuesday 30.\n- Deposit to book a surgery: RM 100.';
const Q = 'Fine. Can we do the operation on Tuesday the twenty fourth?';
const LINE = '\n(Checked for you: 24 March 2027 is a Wednesday, not a Tuesday.)';
const note = (question, over = {}) => statedWeekdayNote({ question, heard: true, material: SHEET, now: NOW, ...over });
const off = (name, fn) => { process.env[name] = '0'; try { return fn(); } finally { delete process.env[name]; } };

describe('reading a weekday and a day with no month', () => {
  test('an ordinal straight after the weekday', () => {
    assert.deepEqual(weekdayDayOnly('on Tuesday the twenty fourth?'), [{ weekday: 'Tuesday', day: 24 }]);
    assert.deepEqual(weekdayDayOnly('Monday the 13th, or Friday 16th'), [{ weekday: 'Monday', day: 13 }, { weekday: 'Friday', day: 16 }]);
    assert.deepEqual(weekdayDayOnly('Tuesday, the twenty-fourth'), [{ weekday: 'Tuesday', day: 24 }]);
  });
  test('not a plain number, and not when a month follows', () => {
    for (const text of ['Tuesday 2 pm', 'on Monday 3 people are out', 'Tuesday the twenty fourth of March', 'Tuesday 24th March', 'Tuesday the 24th of Mar', 'the twenty fourth, a Tuesday', 'Tuesday or the 24th'])
      assert.deepEqual(weekdayDayOnly(text), [], text);
  });
  test('months the documents name with a year', () => {
    assert.deepEqual(monthsWithYear('slots left in March 2027; quote of 2 March 2027; from July, 2027'), [[2027, 2], [2027, 2], [2027, 6]]);
    assert.deepEqual(monthsWithYear('in March, and 2027 units'), []);
  });
});

describe('the one month the documents name', () => {
  test('the recorded question', () => {
    assert.deepEqual(statedWeekdayConflicts({ question: Q, material: SHEET, now: NOW }), [{ date: '24 March 2027', is: 'Wednesday', said: 'Tuesday' }]);
    assert.equal(note(Q), LINE);
  });
  test('a right weekday gets nothing', () => {
    assert.equal(note('Can we do the operation on Tuesday the twenty third?'), '');
    assert.equal(note('Or Thursday the 25th?'), '');
  });
  test('a month the documents place later than the next such day', () => {
    const notes = '# Shoot plan\n- Shoot: 4 days, Tuesday 13 to Friday 16 April 2027. Travel down: Monday 12 April.';
    assert.equal(note('So we start shooting on Monday the thirteenth?', { material: notes }), '\n(Checked for you: 13 April 2027 is a Tuesday, not a Monday.)');
    assert.equal(note('So we start shooting on Tuesday the thirteenth?', { material: notes }), '');
  });
  test('the next such day has the weekday said: nothing, whatever month the documents name', () => {
    // 15 March 2027 is a Monday; the notes only name April (15 April is a Thursday) or August (15 August is a Sunday).
    assert.equal(note('If we paid the deposit on Monday the fifteenth, would that work?', { material: '# Order\n- Delivery: 6 weeks from deposit. Price list valid to 30 April 2027.' }), '');
    assert.equal(note('If you handed in your notice on Monday the fifteenth, when would you be free?', { material: '# Role\n- Start: Monday 2 August 2027.' }), '');
  });
  test('a named month far from today is not used', () => {
    assert.equal(note(Q, { material: '# Sheet\n- Prices set in March 2025.' }), '');
  });
  test('a day that month does not have gets nothing', () => {
    assert.equal(note('And on Friday the thirty first?', { material: '# Plan\n- All visits in April 2027.' }), '');
  });
});

describe('several months, or the documents write that pair: no line', () => {
  test('two months named', () => {
    assert.equal(note(Q, { material: `${SHEET}\n- Late opening from April 2027.` }), '');
  });
  test('the sheet itself writes "Tuesday 24th"', () => {
    assert.equal(note(Q, { material: '# Sheet\n- Slots in March 2027: Tuesday 24th, Thursday 25th.' }), '');
  });
  test('the notes write that weekday and day with a month', () => {
    // Read on a day when the calendar disagrees with the notes: it is the notes against the calendar, not the speaker.
    assert.equal(statedWeekdayNote({ question: 'Can you run the go/no-go on Friday the twenty fourth?', heard: true, material: '# Release notes\n- Maya is out on Friday 24 October.', now: new Date(2026, 9, 20, 10) }), '');
  });
  test('more than two dates in the question', () => {
    assert.equal(note('Tuesday the 24th, Friday the 26th or Monday the 29th?'), '');
  });
});

describe('no month anywhere: the next such day, unless the last one fits', () => {
  const none = '# Sheet\n- Surgery days: Tuesdays and Thursdays only.';
  test('the next 24th from Thursday 11 March 2027', () => {
    assert.equal(note(Q, { material: none }), LINE);
    assert.equal(note('Can we do Wednesday the 24th?', { material: none }), '');
  });
  test('a day already past this month means next month', () => {
    // 5 April 2027 is a Monday; 5 March 2027 was a Friday.
    assert.equal(note('Shall we say Tuesday the fifth?', { material: none }), '\n(Checked for you: 5 April 2027 is a Monday, not a Tuesday.)');
    assert.equal(note('Shall we say Monday the fifth?', { material: none }), '');
  });
  test('looking back: the last such day fits the weekday, so nothing', () => {
    // 2 March 2027 was a Tuesday; 2 April 2027 is a Friday.
    assert.equal(note('We spoke on Tuesday the second, remember?', { material: none }), '');
    // 24 February 2027 was a Wednesday.
    assert.equal(note('We spoke on Wednesday the twenty fourth, remember?', { material: none }), '');
  });
});

describe('switches, and only a heard question', () => {
  test('off', () => {
    assert.equal(off('NATIVELY_STATED_WEEKDAY_NO_MONTH', () => note(Q)), '');
    assert.equal(off('NATIVELY_STATED_WEEKDAY_NOTE', () => note(Q)), '');
    assert.equal(statedWeekdayNote({ question: Q, heard: false, material: SHEET, now: NOW }), '');
  });
  test('in the composed prompt, under the question', () => {
    const decision = decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId: 'call-center', scope: { userId: 'u1' }, sessionId: 's', manualQuestion: Q });
    const evidence = [{ evidenceId: 'e1', sourceType: 'REFERENCE_FILE', sourceId: 'notes', versionId: 'v1', retrievedVersionId: 'v1', scopeId: 's', documentTitle: 'sheet.txt', content: SHEET, acceptedFor: ['DOCUMENT_FACT'], authorityFor: [], finalScore: 0.9, isDirectFact: true, isInferred: false, trustLevel: 'untrusted_reference', metadata: {} }];
    const { user } = composer.composePrompt({ decision, policy: MODE_POLICIES['call-center'], evidence, heardQuestion: true, conversationSummary: '[INTERVIEWER]: I would like to book my dog in.', now: NOW });
    assert.ok(user.includes(`${Q}`) && user.includes('(Checked for you: 24 March 2027 is a Wednesday, not a Tuesday.)'), user.slice(user.lastIndexOf('# Question'), user.lastIndexOf('# Question') + 600));
  });
});
