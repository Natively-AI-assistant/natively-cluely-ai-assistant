// Fixes from the 2026-12-21 review of the prompt-improvement work. Each test is one finding: the input that went
// wrong, and the control that must keep working. Text and calendar arithmetic only: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ReviewFixes2026_12_21.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { windowCheckNote, clockTimeIn } = await load('context-intelligence/generation/windowCheck.js');
const { timeZoneNote, placesIn } = await load('context-intelligence/generation/timeZoneCheck.js');
const { isSmallTalk } = await load('context-intelligence/generation/smallTalk.js');
const { deliverySlotNote } = await load('context-intelligence/generation/deliverySlot.js');
const { statedWeekdayNote } = await load('context-intelligence/generation/statedWeekday.js');
const { askedCategoryNote } = await load('context-intelligence/generation/askedCategory.js');
const { supposedNoticeNote } = await load('context-intelligence/generation/supposedNotice.js');
const { questionDateRangeNote } = await load('context-intelligence/generation/questionDateRange.js');
const { lastYearFixContext, fixLastYear } = await load('llm/lastYearFix.js');
const { readMaterial, figureCarriedBy } = await load('llm/figureCarriedByMaterial.js');

const NOW = new Date(2027, 2, 11, 10, 0); // Thursday 11 March 2027, 10:00

describe('window check', () => {
  // The first line's match ends past where the second line's starts: with a /g pattern the second was then missed.
  const SHEET = [
    '- Hotel pick-up in Krabi town or Ao Nang: THB 150 per person, booked at least 12 hours before departure.',
    '- Cancel: 48 hours before departure, full refund.',
  ].join('\n');
  test('a matching line before the window line does not hide it (no carried match position)', () => {
    const note = windowCheckNote({ question: 'If I cancel the boat on Saturday at eight in the morning, do I get a full refund?', heard: true, material: SHEET, now: NOW });
    assert.match(note, /is 46 hours from now/);
  });
  test('a price is not a clock time', () => {
    assert.deepEqual(clockTimeIn('If I cancel the $19.50 ticket for Saturday at 8am, what do I get back?'), { h: 8, m: 0 });
    assert.deepEqual(clockTimeIn('the ticket is 19.50 euros, the boat leaves at 8am'), { h: 8, m: 0 });
    assert.deepEqual(clockTimeIn('the 19.30 ferry'), { h: 19, m: 30 });
    assert.deepEqual(clockTimeIn('the 13:30 boat'), { h: 13, m: 30 });
  });
  test('no "60 minutes" with a live clock that carries seconds', () => {
    const note = windowCheckNote({ question: 'If I cancel the boat on Saturday at eight in the morning, do I get a full refund?', heard: true, material: SHEET, now: new Date(2027, 2, 11, 10, 0, 20) });
    assert.doesNotMatch(note, /60 minutes/);
    assert.match(note, /is 46 hours from now/);
  });
});

describe('time zones', () => {
  const RESUME = '- B.E., Bengaluru, 2016.\n- Senior engineer, London, 2019 to now.';
  test('"would 9am Monday work for you?" is scheduling, not a time-zone question', () => {
    assert.equal(timeZoneNote({ question: 'Would 9am Monday work for you?', heard: true, material: RESUME, now: NOW }), '');
  });
  test('"what time is that for you" still is', () => {
    assert.match(timeZoneNote({ question: 'The call is at nine in London. What time is that for you in Bengaluru?', heard: true, material: '', now: NOW }), /09:00 in London is 14:30 in Bengaluru/);
  });
  test('a place name used as the person spoken to is a person', () => {
    assert.equal(timeZoneNote({ question: 'Sydney, what time is 3pm your time for me?', heard: true, material: 'Office: London.', now: NOW }), '');
  });
  test('San Juan is Puerto Rico, and Washington alone is no place', () => {
    assert.deepEqual(placesIn('San Juan').map((p) => p.zone), ['America/Puerto_Rico']);
    assert.deepEqual(placesIn('Washington'), []);
  });
  test('a zone at UTC+12/13 changes its clocks on the Sunday, not the Monday', () => {
    const note = timeZoneNote({ question: 'Our call is at nine London time. What time is that for you in Auckland, and do the clocks change before then?', heard: true, material: '', now: new Date(2027, 8, 1, 10) });
    assert.match(note, /Auckland changes on Sunday 26 September 2027/);
  });
});

describe('small talk', () => {
  for (const q of ['Did you see the traffic numbers this morning?', 'I hope the weekend deploy went smoothly?', 'Did anyone see the heat map last night?']) {
    test(`a work question is not small talk: ${q}`, () => assert.equal(isSmallTalk(q), false));
  }
  test('an apology about being a few minutes late still is', () => {
    assert.equal(isSmallTalk("Sorry I was a few minutes late. I picked up our new car this morning, and I still can't work out how to stop all the beeping."), true);
  });
});

describe('delivery slot', () => {
  const SHEET = '- Delivery days in St Elizabeth: Tuesdays and Fridays. Orders must be in by 12:00 at least two working days before the delivery day.';
  test('a question about something else gets no delivery note', () => {
    assert.equal(deliverySlotNote({ question: 'When will the refund arrive?', heard: true, material: SHEET, now: NOW }), '');
  });
  test('an order on another day is not counted from now', () => {
    assert.equal(deliverySlotNote({ question: 'If we order on Monday, when does it come?', heard: true, material: SHEET, now: NOW }), '');
  });
  test('the control: ordering today', () => {
    assert.match(deliverySlotNote({ question: 'If we order today, when does it come?', heard: true, material: SHEET, now: NOW }), /Tuesday 16 March 2027/);
  });
});

describe('stated weekday', () => {
  test('the previous question in the resolver\'s follow-up tail is not checked again', () => {
    const q = 'And the week after? (follow-up to: "So we begin on Tuesday the tenth of May?")';
    assert.equal(statedWeekdayNote({ question: q, heard: true, material: '', conversation: '', now: NOW }), '');
  });
});

describe('asked category', () => {
  test('"queues" in the question finds "queue" in the résumé', () => {
    assert.equal(askedCategoryNote({ question: 'Which message queues have you used?', heard: true, modeId: 'looking-for-work', record: 'Built a message queue consumer in RabbitMQ.', posting: 'Experience with message queues (RabbitMQ or SQS).', wholeRecord: true }), '');
  });
  test('the control: a résumé without one still gets the note', () => {
    assert.match(askedCategoryNote({ question: 'Which message queues have you used?', heard: true, modeId: 'looking-for-work', record: 'Built REST APIs in Go.', posting: 'Experience with message queues (RabbitMQ or SQS).', wholeRecord: true }), /message queues/);
  });
});

describe('supposed notice', () => {
  for (const q of ['If we start on 2 August, when does the 3 month probation end?', 'Can you start on 4 January with a 2 week handover?']) {
    test(`not a notice question: ${q}`, () => assert.equal(supposedNoticeNote({ question: q, heard: true, now: NOW }), ''));
  }
  test('the control: a supposed notice', () => {
    assert.match(supposedNoticeNote({ question: 'If it turned out to be three months, could you still start on Monday the second of August?', heard: true, now: NOW }), /the answer is yes/);
  });
});

describe('date range across New Year', () => {
  test('a holiday on 1 January next year is skipped', () => {
    const sheet = '- Setup takes 10 to 12 working days after payment; closed on holidays: Friday 1 January.';
    const note = questionDateRangeNote({ question: 'If we pay on Monday the twenty first of December, when will it be set up?', heard: true, material: sheet, now: new Date(2026, 11, 18, 10) });
    // 10 working days after Monday 21 Dec 2026, skipping Friday 1 Jan 2027: Tuesday 5 January; 12: Thursday 7 January.
    assert.match(note, /Tuesday 5 January 2027/);
    assert.match(note, /Thursday 7 January 2027/);
  });
});

describe('last year', () => {
  const ctx = () => lastYearFixContext('# Today\nIt is Thursday 11 March 2027 where the user is. Read validity dates against it.\n- Ran 36 fabric supplier audits in 2025.\n- Turnover in 2025: $412,000, 18% up on 2024.');
  test('"for the past year" is left as it is', () => {
    const r = fixLastYear("For the past year I've run 36 fabric supplier audits.", ctx());
    assert.doesNotMatch(r.text, /For the in/);
  });
  test('"than last year" is left as it is', () => {
    const r = fixLastYear('Turnover was $412,000, 18% more than last year.', ctx());
    assert.doesNotMatch(r.text, /than in 2025|than\./);
  });
});

describe('a figure the question only supposes', () => {
  test('"Is the warranty 3 years?" does not carry "3 years" when the notes say 2', () => {
    const m = readMaterial('- Warranty: 2 years on all parts.', 'Is the warranty 3 years?');
    assert.equal(figureCarriedBy({ v: 3, unit: '', dp: 0 }, 'Yes, the warranty is 3 years.', m), null);
  });
  test('the control: a figure the question gives is carried', () => {
    const m = readMaterial('- Price: EUR 2,400.', 'What is 15% of 2,400?');
    assert.equal(figureCarriedBy({ v: 15, unit: '%', dp: 0 }, 'That is 360, 15% of 2,400.', m), 'question');
  });
});
