// The app's own earlier suggestion is not something that happened (2026-12-20).
//
// A support call: the app suggested "... I'll log the claim now while I trace where the parcel is", the user said
// something else aloud, and three questions later the answer read "your claim is already open for the rug". Replayed
// 12 times on that recording: the claim stated as under way in 5 answers; with the unsaid sentence cut from the
// history, in 0. The history given to the model no longer carries such a step once the user has answered aloud in
// other words. NATIVELY_UNSAID_COMMITMENTS=0 turns it off. Text only: the same on macOS and Windows.
// Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { withoutUnsaidCommitments, stepVerb } = require(path.join(dist, 'context-intelligence/generation/unsaidCommitments.js'));
const { composePrompt } = require(path.join(dist, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(dist, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(dist, 'context-intelligence/policies/mode-policy-registry.js'));
const off = (fn) => { process.env.NATIVELY_UNSAID_COMMITMENTS = '0'; try { return fn(); } finally { delete process.env.NATIVELY_UNSAID_COMMITMENTS; } };

const CALL = [
  '[INTERVIEWER]: Is it too late to make a claim? It has been ten days.',
  '[ME]: No, for a parcel that never arrived you have thirty days from sending, so until Wednesday the thirty first of March.',
  '[INTERVIEWER]: The rug cost me two thousand five hundred dirhams. How much would I get back, and how long does a claim take?',
  '[ME]: Without a declared value it is up to one thousand dirhams. I will check how long a claim takes.',
  '[INTERVIEWER]: My neighbour says you also give a free voucher when a parcel is late. Can I have one?',
  '',
  'Question heard in the meeting: Is it too late to make a claim? It has been ten days.',
  'Assistant: No, you\'re well inside it. Lost parcels can be claimed within **30 days** of the sending date, so you have until the thirty-first. I\'ll **log the claim** now while I trace where the parcel is.',
  '',
  '[[GIST]] Inside the 30-day window',
  '',
  'Question heard in the meeting: The rug cost me two thousand five hundred dirhams. How much would I get back, and how long does a claim take?',
  'Assistant: Without a declared value, the most we can pay out is **1,000 dirhams**. For how long a claim takes, I\'ll check the claims process and **confirm it with you** rather than guess.',
].join('\n');

describe('what counts as a step', () => {
  test('a first-person step that changes a record', () => {
    for (const [s, verb] of [['I\'ll **log the claim** now while I trace where the parcel is.', 'log'], ['Let me open the file for you.', 'open'], ['That is 58% of returns, so I will send the summary tonight.', 'send'],
      ['I\'ve just opened the claim for the rug.', 'opened'], ['I\'m going to cancel the order today.', 'cancel'], ['I am booking the engineer now.', 'booking']]) assert.equal(stepVerb(s), verb, s);
  });
  test('not a promise to find out, plain speech, an offer, a condition or a question', () => {
    for (const s of ['I\'ll check the claims process and confirm it with you rather than guess.', 'I\'ll be honest, that one is tight.', 'Let me know which day suits you.', 'If you like, I\'ll send the summary tonight.',
      'Give me the order number and I\'ll raise the return.', 'Shall I open the claim now?', 'I can open the claim now.', 'I walk the list once, keeping a map of values I\'ve already added.', 'I\'m paying 1,850 a month at the moment.',
      'Once you sign, I\'ll book the fitting.', 'We opened the claim on Monday.', 'I\'ll log it with the battery fault if it falls well below that.', 'I\'ll flag that page to the team.', 'I\'ll raise it with Dragan when I see him.']) assert.equal(stepVerb(s), null, s);
  });
});

describe('the history', () => {
  test('the unsaid step goes; the facts beside it, the gist line and the promise to check stay', () => {
    const out = withoutUnsaidCommitments(CALL);
    assert.ok(!out.includes('log the claim'), out);
    assert.ok(out.includes('Assistant: No, you\'re well inside it. Lost parcels can be claimed within **30 days** of the sending date, so you have until the thirty-first.\n'), out);
    assert.ok(out.includes('[[GIST]] Inside the 30-day window'));
    assert.ok(out.includes('I\'ll check the claims process and **confirm it with you** rather than guess.'));
    assert.equal(out.split('\n').length, CALL.split('\n').length);
    // Nothing of the meeting's own speech changes.
    assert.deepEqual(out.split('\n').filter((l) => /^\[|^Question heard/.test(l)), CALL.split('\n').filter((l) => /^\[|^Question heard/.test(l)));
  });
  test('kept when the user said it aloud, in the same verb or one that says the same; a shared topic word is not enough', () => {
    const said = CALL.replace('so until Wednesday the thirty first of March.', 'so until Wednesday the thirty first of March. I will log it now.');
    assert.equal(withoutUnsaidCommitments(said), said);
    const same = CALL.replace('so until Wednesday the thirty first of March.', 'so until Wednesday the thirty first of March. I am filing that for you.');
    assert.equal(withoutUnsaidCommitments(same), same);
    // "claim" and "parcel" are in the user's own lines of CALL already, and the step still goes.
    assert.ok(/\[ME\]:.*parcel/.test(CALL) && /\[ME\]:.*claim/.test(CALL));
    assert.ok(!withoutUnsaidCommitments(CALL).includes('log the claim'));
  });
  test('kept while the user has not yet spoken since that question', () => {
    const latest = `${CALL}\n\nQuestion heard in the meeting: My neighbour says you also give a free voucher when a parcel is late. Can I have one?\nAssistant: I have nothing on vouchers here. I'll flag it to the team today.`;
    const out = withoutUnsaidCommitments(latest);
    assert.ok(out.includes('I\'ll flag it to the team today.'), out);
    assert.ok(!out.includes('log the claim'));
  });
  test('what stood before the step in its sentence stays when it is a statement of its own', () => {
    const conv = ['[INTERVIEWER]: Why are returns up?', '[ME]: Mostly sizing.', '', 'Question heard in the meeting: Why are returns up?', 'Assistant: Returns rose in May. Sizing is the biggest driver, at 58% of returns last month, so I\'ll send the write-up tonight.'].join('\n');
    assert.ok(withoutUnsaidCommitments(conv).endsWith('Assistant: Returns rose in May. Sizing is the biggest driver, at 58% of returns last month.'), withoutUnsaidCommitments(conv));
  });
  test('left alone: a suggestion that is only the step, a typed exchange, no spoken reply at all, the switch off', () => {
    const only = ['[INTERVIEWER]: Can you send the form?', '[ME]: This week.', '', 'Question heard in the meeting: Can you send the form?', 'Assistant: Yes, I\'ll send the dietary form this week.'].join('\n');
    assert.equal(withoutUnsaidCommitments(only), only);
    const typed = ['[INTERVIEWER]: Is it too late?', '[ME]: No.', '', 'User: what do i say next', 'Assistant: Tell him the deadline. I\'ll log the claim now is a line you could use.'].join('\n');
    assert.equal(withoutUnsaidCommitments(typed), typed);
    const silent = CALL.split('\n').filter((l) => !l.startsWith('[ME]:')).join('\n');
    assert.equal(withoutUnsaidCommitments(silent), silent);
    assert.equal(off(() => withoutUnsaidCommitments(CALL)), CALL);
    assert.equal(withoutUnsaidCommitments(undefined), undefined);
    assert.equal(withoutUnsaidCommitments(''), '');
  });
});

describe('in the composed prompt', () => {
  test('every mode: the step is gone from the history, and that is the only difference against off', () => {
    for (const modeId of ['general', 'call-center', 'sales', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar']) {
      const compose = () => composePrompt({
        decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: 'My neighbour says you also give a free voucher when a parcel is late. Can I have one?' }),
        policy: MODE_POLICIES[modeId], heardQuestion: true, conversationSummary: CALL, now: new Date(2027, 2, 11, 10, 0), evidence: [],
      }).user;
      const on = compose(); const without = off(compose);
      assert.ok(!on.includes('log the claim'), modeId);
      assert.ok(without.includes('I\'ll **log the claim** now while I trace where the parcel is.'), modeId);
      assert.equal(on, without.replace(' I\'ll **log the claim** now while I trace where the parcel is.', ''), modeId);
    }
  });
});
