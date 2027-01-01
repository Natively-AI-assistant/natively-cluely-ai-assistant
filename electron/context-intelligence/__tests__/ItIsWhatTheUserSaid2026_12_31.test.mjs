// "It" in the next question is what the user said, not what the app had suggested (2026-12-31).
//
// "What did you build in your last role?" The app suggested the Kafka setup, the user said "A billing service that sent
// about two thousand invoices a day." The next question, "How did you test it?", went out as "(referring to: Kafka,
// named in the previous answer)", and the answer was about testing Kafka, 4 of 4 on the real service. The owner's rule:
// listen to what the user says and take that along. Text only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ItIsWhatTheUserSaid2026_12_31.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/context-intelligence');
const { advance, resolveReference, appendTurn } = require(path.join(DIST, 'question/conversation-state.js'));
const { RESOLVER_BRACKET_TAIL_RE } = require(path.join(DIST, '../llm/experienceQuestion.js'));

const scope = { userId: 'local', sessionId: 'm:it-aloud' };
const Q = 'What did you build in your last role?';
const SUGGESTED = 'The main thing I built was the Kafka setup for order events, which I kept in production for three years.';
const state = (q = Q, a = SUGGESTED) => { const s = advance(null, { scope, question: q, at: 0 }); return { ...s, turns: appendTurn(s.turns, q, a), previousAnswerSummary: a.slice(0, 280) }; };
const speech = (said, q = Q) => `[INTERVIEWER]: ${q}\n[ME]: ${said}\n[INTERVIEWER]: How did you test it?`;
const SAID = 'A billing service that sent about two thousand invoices a day.';
const ask = (opts, s = state()) => resolveReference('How did you test it?', s, scope, { heard: true, modeId: 'technical-interview', ...opts });

describe('"it" after the user answered in their own words', () => {
  test('points at the user\'s words, not at the suggestion', () => {
    const r = ask({ speech: speech(SAID) });
    assert.match(r.resolved, /^How did you test it\? \(referring to: what the user answered aloud, "A billing service/);
    assert.doesNotMatch(r.resolved, /Kafka/);
    assert.equal(r.reason, 'RESOLVED_FROM_SPOKEN_ANSWER');
    assert.equal(r.resolved.replace(RESOLVER_BRACKET_TAIL_RE, ''), 'How did you test it?', 'the later steps can take the bracket off');
  });
  test('a long answer is cut', () => assert.ok(ask({ speech: speech(`${SAID} ${'And then we moved it to a new region. '.repeat(20)}`) }).resolved.length < 260));
});

describe('nothing changes', () => {
  const KAFKA = /\(referring to: Kafka, named in the previous answer\)/;
  test('when the user read the suggestion out', () => assert.match(ask({ speech: speech(SUGGESTED) }).resolved, KAFKA));
  test('when the user named the same thing in other words', () => assert.match(ask({ speech: speech('Mostly Kafka, I looked after that from the first day on.') }).resolved, KAFKA));
  test('when the user has said nothing yet', () => assert.match(ask({ speech: `[INTERVIEWER]: ${Q}\n[INTERVIEWER]: How did you test it?` }).resolved, KAFKA));
  test('when the user only said "well, let me see"', () => assert.match(ask({ speech: speech('Well, let me see.') }).resolved, KAFKA));
  test('without the speech', () => assert.match(ask({}).resolved, KAFKA));
  test('for a typed question', () => assert.match(ask({ speech: speech(SAID), heard: false }).resolved, KAFKA));
  test('when the question before named the thing itself', () => {
    const q = 'Tell me about the Redis cache.';
    assert.doesNotMatch(ask({ speech: speech('I set it up two years ago for the product pages.', q) }, state(q, 'The Redis cache sat in front of Postgres.')).resolved, /aloud/);
  });
  test('NATIVELY_SPOKEN_ANSWERS=0', () => {
    process.env.NATIVELY_SPOKEN_ANSWERS = '0';
    try { assert.match(ask({ speech: speech(SAID) }).resolved, KAFKA); } finally { delete process.env.NATIVELY_SPOKEN_ANSWERS; }
  });
});
