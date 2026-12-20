// "If I want to spread it on Monday the sixth of September, when do I have to start making it?" (2026-12-20).
//
// The notes: "It needs 18 days to ferment before it is spread." Eighteen days before Monday 6 September 2027 is
// Thursday 19 August; one of two recordings said "around Friday the twentieth of August". "If you handed in your
// notice today, when could you start?" with "Notice period: 30 days" came back as "about a month from now". The date
// comes from the question and the period from the notes, so the earlier date sums did not apply. Code now does the
// sum and one line under the question states it. NATIVELY_QUESTION_DATE_SUM=0 turns it off.
// Text and calendar only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { questionDateSum, questionDateSumNote } = require(path.join(DIST, 'context-intelligence/generation/questionDateSum.js'));
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

// The meetings are on Thursday 11 March 2027.
const NOW = new Date(2027, 2, 11, 10, 0, 0);
const note = (question, material, over = {}) => questionDateSumNote({ question, heard: true, material, now: NOW, ...over });
const line = (text) => `\n(Worked out in code: ${text}.)`;
const BOKASHI = '- Bokashi was made on each farm from llama manure, quinoa straw and molasses. It needs 18 days to ferment before it is spread.\n- Farm-gate price for quinoa, April 2026: BOB 9.50 a kg.';
const FERMENT = 'If I want to spread it on Monday the sixth of September, when do I have to start making it?';

describe('the recorded questions', () => {
  test('counted back: the notes say "before"', () => {
    assert.equal(note(FERMENT, BOKASHI), line('18 days before Monday 6 September 2027 is Thursday 19 August 2027'));
  });
  test('counted on from today', () => {
    assert.equal(note('If you handed in your notice today, when could you start?', '- Notice period at Xe Nhanh: 30 days.'), line('30 days after today, Thursday 11 March 2027, is Saturday 10 April 2027'));
  });
  test('a weekday and a day with no month: the next such day', () => {
    assert.equal(note('If you handed in your notice on Monday the fifteenth, when would you be free?', '- Notice period at Ege Taze: 45 days.\n- Start: Monday 2 August 2027.'), line('45 days after Monday 15 March 2027 is Thursday 29 April 2027'));
  });
  test('work that starts on the date and is asked for its end: the first day counts', () => {
    const notes = '- Works: start Monday 7 June 2027 if signed in time. They take 15 working days (Monday to Friday).';
    assert.equal(note('If Mr Sikora starts on Monday the seventh of June, when will the works be finished?', notes), line('15 working days starting on Monday 7 June 2027, that day counted as the first, end on Friday 25 June 2027, counting Monday to Friday'));
    assert.equal(note('If the works start on Monday 14 June, when do they finish?', notes), line('15 working days starting on Monday 14 June 2027, that day counted as the first, end on Friday 2 July 2027, counting Monday to Friday'));
  });
  test('a wait is counted from the day after; weeks and months as they are', () => {
    assert.equal(note('If I start on Monday the third of May, when is my first night shift?', '- Orientation: 4 weeks of day shifts, Monday to Friday. The first night block starts on the Monday after.'), line('4 weeks after Monday 3 May 2027 is Monday 31 May 2027'));
    assert.equal(note('If I start on the fifteenth of April, when does my probation end?', '- Probation: 3 months from the start date.'), line('3 months after Thursday 15 April 2027 is Thursday 15 July 2027'));
    assert.equal(note('If we order on the first of April, when does it arrive?', '- Delivery: 6 weeks from order.\n- Warranty on the roaster only.'), line('6 weeks after Thursday 1 April 2027 is Thursday 13 May 2027'));
  });
});

describe('the sum itself', () => {
  test('working days skip the weekend, and Saturday counts when the line says so', () => {
    assert.equal(note('If we send it on Thursday 29 April, when is the reply due?', '- Reply: due 5 working days later, by post.'), line('5 working days after Thursday 29 April 2027 is Thursday 6 May 2027, counting Monday to Friday'));
    assert.equal(note('If we send it on Thursday 29 April, when is the reply due?', '- Reply: due 5 working days later (Monday to Saturday).'), line('5 working days after Thursday 29 April 2027 is Wednesday 5 May 2027, counting Monday to Saturday'));
  });
  test('the end of a month', () => {
    const sum = questionDateSum({ question: 'If I join on the thirty first of January, when does the trial end?', material: '- Trial: 1 month from joining.', now: new Date(2027, 0, 5, 10) });
    assert.equal(sum.result.toISOString().slice(0, 10), '2027-02-28');
  });
  test('"by when" counts back also without "before" in the line', () => {
    assert.equal(note('The shoot is on Tuesday 13 April. By when do we need the permit request in?', '- Permit request: the council needs 10 working days.'), line('10 working days before Tuesday 13 April 2027 is Tuesday 30 March 2027, counting Monday to Friday'));
  });
});

describe('left alone', () => {
  test('no question about when, or no date in it', () => {
    assert.equal(note('If you handed in your notice today, would that be a problem?', '- Notice period: 30 days.'), '');
    assert.equal(note('When could you start?', '- Notice period: 30 days.'), '');
  });
  test('a range, a rate, two periods in the line, two lines that fit', () => {
    assert.equal(note('The operation is on Tuesday the 23rd, when do the stitches come out?', '- Stitches out: free of charge, 10 to 14 days after the surgery.'), '');
    assert.equal(note('When is the next worming dose if we give one today?', '- Worming tablets: one dose every 3 months.'), '');
    assert.equal(note('If you handed in your notice today, when could you start?', '- Notice period: 30 days, or 60 days after the first year.'), '');
    assert.equal(note('If you handed in your notice today, when could you start?', '- Notice period at Xe Nhanh: 30 days.\n- Notice at the earlier job was 14 days.'), '');
  });
  test('no line of the documents shares a word with the question', () => {
    assert.equal(note('If we sign today, when does the roof get done?', '- Stitches come out after 10 days.'), '');
  });
  test('a spoken line is not a document', () => {
    assert.equal(note('If you handed in your notice today, when could you start?', '[ME]: My notice period is 30 days.'), '');
  });
  test('a weekday the calendar does not give that day: nothing here (the weekday line speaks instead)', () => {
    assert.equal(note('If you handed in your notice on Tuesday the fifteenth, when would you be free?', '- Notice period: 45 days.'), '');
  });
  test('counted back to before today', () => {
    assert.equal(note('If I want to spread it on Monday the fifteenth of March, when do I have to start making it?', BOKASHI), '');
  });
  test('the question supplies the length itself: that is the other check', () => {
    assert.equal(note('If your notice turned out to be three months, could you still start on Monday the second of August, and when?', '- Notice period: 30 days.'), '');
  });
  test('"when may 2 of us start" is not the second of May', () => {
    assert.equal(note('When may 2 of us start the notice?', '- Notice period: 30 days.'), '');
  });
});

describe('switch, typed, and the composed prompt', () => {
  test('off, and never for a typed question', () => {
    process.env.NATIVELY_QUESTION_DATE_SUM = '0';
    try { assert.equal(note(FERMENT, BOKASHI), ''); } finally { delete process.env.NATIVELY_QUESTION_DATE_SUM; }
    assert.equal(questionDateSumNote({ question: FERMENT, heard: false, material: BOKASHI, now: NOW }), '');
  });
  test('under the question', () => {
    const decision = decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId: 'seminar', scope: { userId: 'u1' }, sessionId: 's', manualQuestion: FERMENT });
    const evidence = [{ evidenceId: 'e1', sourceType: 'REFERENCE_FILE', sourceId: 'notes', versionId: 'v1', retrievedVersionId: 'v1', scopeId: 's', documentTitle: 'talk.txt', content: BOKASHI, acceptedFor: ['DOCUMENT_FACT'], authorityFor: [], finalScore: 0.9, isDirectFact: true, isInferred: false, trustLevel: 'untrusted_reference', metadata: {} }];
    const { user } = composer.composePrompt({ decision, policy: MODE_POLICIES.seminar, evidence, heardQuestion: true, conversationSummary: '[INTERVIEWER]: Thank you for the talk.', now: NOW });
    assert.ok(user.includes('(Worked out in code: 18 days before Monday 6 September 2027 is Thursday 19 August 2027.)'), user.slice(user.lastIndexOf('# Question'), user.lastIndexOf('# Question') + 500));
  });
});

// A rate instead of a period (2026-12-20): "One crew fits 3 pumps a day, Monday to Saturday" and "fifteen S3 pumps".
describe('a rate per day and a number of things', () => {
  const SHEET = '- Installation: KES 12,000 per pump. One crew fits 3 pumps a day, Monday to Saturday.\n- Payment: 40% with the order, the rest within 14 days of installation.';
  const TALK = ['[INTERVIEWER]: Then fifteen S3 pumps, each with its panels and fitting. What is the total?', '[INTERVIEWER]: How much water does one pump give in a day, in litres?',
    '[ME]: Two years on the pumps.', '[INTERVIEWER]: And your service plan, what would it cost us for all fifteen pumps over a year?'].join('\n');
  const Q = 'If your crew starts on Thursday the twenty second of April, when is the last pump in?';
  const note = (question, material = SHEET, conversation = TALK) => questionDateSumNote({ question, heard: true, material, conversation, now: NOW });
  test('the recorded question: 15 / 3 = 5 working days, Saturday counted, first day counted', () => {
    assert.equal(note(Q), '\n(Worked out in code: 15 pumps at 3 a day is 5 working days; starting on Thursday 22 April 2027, that day counted as the first, they end on Tuesday 27 April 2027, counting Monday to Saturday.)');
  });
  test('a count in the question wins; a rate Monday to Friday; a count that does not divide', () => {
    assert.match(note('If the crew starts on Thursday 22 April, when is the last of the 16 pumps in?'), /16 pumps at 3 a day is 6 working days; .* end on Wednesday 28 April 2027/);
    assert.match(note('If he starts on Monday 29 March, when is the last vehicle done?', '- One technician fits 6 vehicles a day, Monday to Friday.', '[INTERVIEWER]: We run 42 vehicles in the fleet.'), /42 vehicles at 6 a day is 7 working days; .* end on Tuesday 6 April 2027, counting Monday to Friday/);
  });
  test('left alone: no working week, two counts, no count, a wait rather than work, the switch', () => {
    assert.equal(note(Q, '- One crew fits 3 pumps a day.'), '');
    assert.equal(note(Q, SHEET, `${TALK}\n[INTERVIEWER]: Or maybe twenty pumps.`), '');
    assert.equal(note(Q, SHEET, '[INTERVIEWER]: Hello.'), '');
    assert.equal(note('If we order on Thursday 22 April, when do the pumps arrive?'), '');
    process.env.NATIVELY_QUESTION_DATE_RATE = '0';
    try { assert.equal(note(Q), ''); } finally { delete process.env.NATIVELY_QUESTION_DATE_RATE; }
  });
});
