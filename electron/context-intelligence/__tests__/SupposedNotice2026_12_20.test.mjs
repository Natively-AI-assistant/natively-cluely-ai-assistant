// "If it turned out to be three months, could you still start on Monday the second of August?" (2026-12-20)
//
// The question supplies the notice length itself, so the answer is a sum. It was answered with two options ("If three
// months is workable: Yes ... If three months is too long: No") in 16 of 16 replays. With the sum done in code under
// the question and the two-option section off that turn: yes, with June, in 16 of 16.
// NATIVELY_SUPPOSED_NOTICE=0 turns it off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { supposedNotice, supposedNoticeNote } = await load('context-intelligence/generation/supposedNotice.js');
const { composePrompt } = await load('context-intelligence/generation/prompt-composer.js');
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');

const NOW = new Date(2027, 2, 11, 10, 0);
const Q = 'If it turned out to be three months, could you still start on Monday the second of August?';
const note = (question, now = NOW) => supposedNoticeNote({ question, heard: true, now });
const off = (fn) => { process.env.NATIVELY_SUPPOSED_NOTICE = '0'; try { return fn(); } finally { delete process.env.NATIVELY_SUPPOSED_NOTICE; } };

describe('the shape', () => {
  test('a supposed length, a start and a date', () => {
    assert.deepEqual(supposedNotice(Q), { count: 3, unit: 'month', month: 7, day: 2 });
    assert.deepEqual(supposedNotice('Say your notice is six weeks, could you join by April 15th?'), { count: 6, unit: 'week', month: 3, day: 15 });
    assert.deepEqual(supposedNotice('Suppose it is 30 days, can you start on 1 May?'), { count: 30, unit: 'day', month: 4, day: 1 });
    assert.deepEqual(supposedNotice("With a month's notice, could you begin on the twenty first of April?"), { count: 1, unit: 'month', month: 3, day: 21 });
  });
  test('anything else is not it', () => {
    for (const q of ['If you got the offer, when could you start?', 'Could you start on Monday the second of August?', 'If we offered ninety thousand, would you accept and start on the second of August?',
      'What notice would you need to give?', 'If it takes three weeks to ship, will it be here by the first of May?', 'If it turned out to be three months, would that be a problem?', 'Can you start in three months?'])
      assert.equal(supposedNotice(q), null, q);
  });
});

describe('the sum', () => {
  test('before, after and the same day', () => {
    assert.equal(note(Q), '\n(Worked out in code: three months from today, Thursday 11 March 2027, is Friday 11 June 2027, which is before Monday 2 August 2027. So on what the question supposes, the answer is yes.)');
    assert.match(note('If your notice were five months, could you still start on 2 August?'), /five months from today, Thursday 11 March 2027, is Wednesday 11 August 2027, which is after Monday 2 August 2027\. So on what the question supposes, the answer is no\./);
    assert.match(note('With one month notice, can you start on the 11th of April?'), /is Sunday 11 April 2027, which is the same day as Sunday 11 April 2027\. So on what the question supposes, the answer is yes\./);
    assert.match(note('Say your notice is six weeks, could you join by April 15th?'), /six weeks from today, Thursday 11 March 2027, is Thursday 22 April 2027, which is after Thursday 15 April 2027/);
  });
  test('a date already past this year is next year\'s; a month end does not roll over', () => {
    assert.match(note('If it were two months, could you start on the first of February?'), /is Tuesday 11 May 2027, which is before Tuesday 1 February 2028/);
    assert.match(supposedNoticeNote({ question: 'If it were three months, could you start on the tenth of March?', heard: true, now: new Date(2026, 10, 30, 9, 0) }), /three months from today, Monday 30 November 2026, is Sunday 28 February 2027, which is before Wednesday 10 March 2027/);
  });
  test('a date that does not exist, a typed question, the switch: no line', () => {
    assert.equal(note('If it were three months, could you start on the thirty first of June?'), '');
    assert.equal(supposedNoticeNote({ question: Q, heard: false, now: NOW }), '');
    assert.equal(off(() => note(Q)), '');
  });
});

describe('in the composed prompt', () => {
  const compose = (modeId, question, over = {}) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question }),
    policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, now: NOW, ...over,
  });
  const SECTION = '# Only if this question asks for something only the user knows';
  test('job modes: the line rides and the two-option section does not; with the switch off it is the other way round', () => {
    let modes = 0;
    for (const modeId of ['looking-for-work', 'technical-interview']) {
      const on = compose(modeId, Q); const without = off(() => compose(modeId, Q));
      assert.ok(on.user.includes('(Worked out in code: three months from today'), modeId);
      assert.ok(!on.user.includes(SECTION), modeId);
      assert.ok(without.user.includes(SECTION) && !without.user.includes('three months from today'), modeId);
      modes++;
    }
    assert.equal(modes, 2);
  });
  test('a question about the notice with no length supposed keeps the two-option section', () => {
    const q = 'What notice would you need to give, and could you start on the second of August?';
    assert.ok(compose('looking-for-work', q).user.includes(SECTION));
    assert.equal(compose('looking-for-work', q).user, off(() => compose('looking-for-work', q)).user);
  });
  test('every other mode carries the line too, and is otherwise the same', () => {
    let modes = 0;
    for (const modeId of Object.keys(MODE_POLICIES)) {
      if (modeId === 'looking-for-work' || modeId === 'technical-interview') continue;
      const on = compose(modeId, Q); const without = off(() => compose(modeId, Q));
      assert.equal(on.system, without.system, modeId);
      const line = supposedNoticeNote({ question: Q, heard: true, now: NOW });
      assert.equal(on.user.replace(line, ''), without.user, modeId);
      modes++;
    }
    assert.ok(modes >= 7);
  });
});
