// Two "that"s which point at nothing earlier (2026-12-18).
//
// Found by replaying 756 recorded meetings through the resolver and reading what was glued on. "Write a function that
// reverses a linked list." went out as "(referring to: API, named in the previous answer)", marked as a follow-up;
// "I would need visa sponsorship. Is that possible?" as "(referring to: Leeds, named in the previous answer)".
// In the prompt the wrong name changed little (replayed 8 times each way on 12 questions that carried one, 1 of 96
// answers differed in substance); the same text is also what the routing decision reads.
// Wider readings were tried and dropped because each also took a CORRECT link off a real follow-up. The second
// describe block pins those, so a later attempt meets them first.
// Pattern work only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/NonReferentialWords2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { advance, resolveReference } = await import(pathToFileURL(path.join(dist, 'context-intelligence/question/conversation-state.js')).href);

const SWITCH = 'NATIVELY_NONREFERENTIAL_WORDS';
const withSwitch = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const scope = { userId: 'local', sessionId: 's' };
const on = (q, state) => withSwitch(undefined, () => resolveReference(q, state, scope, { heard: true }));
const off = (q, state) => withSwitch('0', () => resolveReference(q, state, scope, { heard: true }));

// The previous answer names one thing, so the "named in the previous answer" guess is available and, here, right.
const LEDGER = advance(null, { scope, question: 'Which project are you proudest of?', answerSummary: 'Ledgerline, a Go reconciliation service I led for two years.' });
const MARK = ' (referring to: Ledgerline, named in the previous answer)';

describe('a "that" which points at nothing earlier', () => {
  test('relative "that" after an indefinite phrase: the request goes out as asked', () => {
    for (const q of ['Write a function that reverses a linked list.', 'Implement a function that finds the top items.',
      'Okay, next one. Write something that merges the records.', 'Write a small Python script that parses the log.']) {
      assert.equal(off(q, LEDGER).resolved, q + MARK, q);
      assert.equal(on(q, LEDGER).resolved, q, q);
      assert.equal(on(q, LEDGER).usedState, false, q);
    }
  });

  test('a "that" which means the sentence just before it, in the same turn', () => {
    for (const q of ['I would need visa sponsorship. Is that possible?', 'I am on two months notice. Is that a problem for you?',
      'You also charged me twelve dollars for paying late. Take that off.', 'You mention a covering index. What is that?',
      'Do you use Tableau? That is what I know best.', 'An agency quoted us five and a half. Can you match that?']) {
      assert.equal(off(q, LEDGER).resolved, q + MARK, q);
      assert.equal(on(q, LEDGER).resolved, q, q);
      assert.equal(on(q, LEDGER).usedState, false, q);
    }
  });

  test('the turn after it is tied to that turn', () => {
    const q = 'I would need visa sponsorship. Is that possible?';
    const st = withSwitch(undefined, () => advance(LEDGER, { scope, question: q, answerSummary: 'We cannot offer sponsorship for this role.' }));
    assert.equal(on('Why not?', st).resolved, `Why not? (follow-up to: "${q}")`);
  });

  test('a long self-contained turn keeps its telemetry label', () => {
    const state = advance(null, { scope, question: 'Which option is correct: Array or Hash map?' });
    const q = 'I paid for the subscription yesterday, but the application still shows the free plan. Please fix this immediately.';
    assert.equal(on(q, state).reason, 'CURRENT_TURN_SELF_CONTAINED');
    assert.equal(on(q, state).resolved, q);
  });
});

describe('real follow-ups keep their link: read exactly as before', () => {
  const SAME = [
    // a pronoun other than a same-turn "that"
    'What was the hardest part of it?', 'Why that one?', 'How big was it?', 'Is that still running?',
    'I am moving house next month. Can I pause it?', 'We use Postgres at work. Does it support that?',
    // the first sentence is an acknowledgement, or has a pronoun of its own
    'Okay. Is that still running?', 'Thanks. Is that everything?', 'That sounds like a lot of work. Was it worth it?',
    // a definite phrase names something already talked about
    'What about the one that failed?', 'Is there one that failed?', 'Why did the test that broke pass before?', 'Is that the thing that broke?',
    'Do you have a test that covers it?', 'Show me the function that does that.', 'Is there a tool that does that?',
    // wider readings that were tried and dropped
    'Is there a deadline?', 'Was there much pushback?', 'Were there any problems?', 'Is there anything else about it?',
    'Did you change anything in it?', 'Can you do something about that?', 'Is it better than Tidewater?',
    'Can you explain that in the context of Kubernetes?', 'Was it the one that used Kafka?',
  ];
  test('every one of them still carries the name from the previous answer', () => {
    for (const q of SAME) {
      assert.equal(on(q, LEDGER).resolved, q + MARK, q);
      assert.deepEqual(on(q, LEDGER), off(q, LEDGER), q);
    }
  });
});
