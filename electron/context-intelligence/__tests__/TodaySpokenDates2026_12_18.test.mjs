// A date said in words brings today's date, like a written one (2026-12-18).
//
// "# Today" was added only when the material held a year, "1 March", "March 1" or a weekday. Speech-to-text writes
// "the first of March". On a support call "I shipped it on the first of March. Am I still in time to claim?" went out
// with no "# Today". In recordings: without the section 1 of 2 answers said "I can't confirm the exact day count from
// here"; with it 2 of 2 said "Yes, you're still in time". Replayed six times each way, interleaved: a plain yes in 1
// of 6 without, 6 of 6 with.
// Text only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/TodaySpokenDates2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { todayNotice, SPOKEN_DATE_RE } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);

const SWITCH = 'NATIVELY_TODAY_SPOKEN_DATES';
const off = (fn) => { const before = process.env[SWITCH]; process.env[SWITCH] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; } };
const NOW = new Date('2027-03-11T10:00:00');
const TODAY = '# Today\nIt is Thursday 11 March 2027 where the user is. Read validity dates, deadlines, ages and which version is current against it.';

describe('a date said in words', () => {
  test('in the question, the conversation or the evidence', () => {
    for (const text of ['I shipped it on the first of March. Am I still in time to claim?', 'Can you start March the first?', 'It ends on the thirty-first of December.', 'We met on April twenty second.', 'Due the twenty first of June', 'It starts May the first.', 'The fifth of May works.']) {
      assert.match(text, SPOKEN_DATE_RE, text);
      assert.equal(todayNotice(NOW, 'What do I get back?', text), TODAY, text);
      assert.equal(off(() => todayNotice(NOW, 'What do I get back?', text)), '', `off: ${text}`);
    }
  });
  test('an ordinal that is not a day of a month', () => {
    for (const text of ['Tell me about the second of your projects.', 'What happened in the first of the trials?', 'She may come first.', 'In the third quarter we grew.', 'You may first need to verify your identity.', 'We may second that motion.']) assert.equal(todayNotice(NOW, text), '', text);
  });
});

describe('a question that turns on today, with no date in it, is left as it was', () => {
  // Tried and dropped: on "If I tell you today that I want to cancel, when does it end?" the section made 2 of 3 answers work out an end date, wrongly.
  test('no section', () => {
    for (const q of ['If I tell you today that I want to cancel, when does it end?', 'Am I still in time to claim?', 'Is the offer still valid?', 'Would next week work?', 'What was your uptime last quarter?',
      'May I ask what you use today?', 'What does it pay?', 'Which chapter is this in?']) {
      assert.equal(todayNotice(NOW, q, '', ''), '', q);
    }
  });
});

describe('what already carried the date still does, switch on or off', () => {
  test('a year, a written date, a weekday', () => {
    for (const text of ['Valid through December 31, 2025.', 'Lease ends 31 August 2027.', 'Delivery is every second Tuesday.', 'Reported 9 November and again 14 January.']) {
      assert.equal(todayNotice(NOW, 'And the price?', text), TODAY, text);
      assert.equal(off(() => todayNotice(NOW, 'And the price?', text)), TODAY, `off: ${text}`);
    }
  });
});
