// "The claim rules" is not "the claim" of the previous answer (2026-12-18).
//
// "The <answer word>" ("the claim", "the list", "the response", "the opening", "the pitch") is read as a pointer at
// the previous answer, which is right for "soften the claim" and wrong when the word is the first half of a compound.
// On a support call the agent typed "give me the claim rules in two sentences" after a question about the payout. It
// went out as `... (rephrasing request: how to phrase the answer to "How long until the money arrives?")`, and both
// recorded answers gave the payout again. Replayed six times each way, interleaved: the payout led 6 of 6 answers
// with the old reading, and all 6 gave the claim rules with this one.
// Across 7,290 recorded questions the reading changes for that one question only.
// String work only: no platform branch.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/CompoundAnswerNoun2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const F = await import(pathToFileURL(path.join(dist, 'llm/FollowUpResolver.js')).href);
const C = await import(pathToFileURL(path.join(dist, 'context-intelligence/question/conversation-state.js')).href);

const SWITCH = 'NATIVELY_PRIOR_NOUN_COMPOUND';
const off = (fn) => { const before = process.env[SWITCH]; process.env[SWITCH] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; } };

describe('a compound names a thing of its own', () => {
  const OWN = ['give me the claim rules in two sentences', 'give me the claim rules', 'give me the list price', 'give me the closing date', 'summarise the response times in one line',
    'give me the claim number', 'give me the summary table', 'explain the pitch deck in two sentences', 'explain the point system', 'tell me the opening hours', 'describe the claim process',
    'draft the reply email', 'list the version numbers', 'tell me the part number'];
  test('it names its object, and is not a refinement of the previous answer', () => {
    for (const q of OWN) {
      assert.equal(F.requestNamesItsObject(q), true, q);
      assert.equal(F.isRefinementFollowUp(q), false, q);
      assert.equal(off(() => F.requestNamesItsObject(q)), false, `off: ${q}`);
    }
  });
  test('the request goes out as typed, with no previous question glued on', () => {
    const scope = { userId: 'local', sessionId: 'compound-answer-noun' };
    const state = C.advance(null, { scope, question: 'How long until the money arrives?', answerSummary: 'The payout goes out 7 working days after the claim is approved.' });
    const q = 'give me the claim rules in two sentences';
    assert.equal(C.resolveReference(q, state, scope, { heard: false }).resolved, q);
    assert.match(off(() => C.resolveReference(q, state, scope, { heard: false }).resolved), /\(rephrasing request: how to phrase the answer to "How long until the money arrives\?"/);
  });
});

describe('an edit of the previous answer is read as before', () => {
  const SAME = ['make the intro punchier', 'soften the claim', 'soften the claim a bit', 'make the answer shorter', 'give me the answer again', 'give me the summary in two lines',
    'explain the last part again', 'rewrite the opening', 'write the opening line', 'make the tone friendlier', 'give me the list as bullets', 'give me the bullets only',
    'explain the point simply', 'give me the short version', 'summarise the answer in one sentence', 'give me the story in two sentences', 'make the claim about revenue less strong',
    'list the points as bullets', 'give me the answer they want', 'shorten the pitch', 'give me the list in two lines', 'explain the claim', 'give me the bullet points',
    'the tone is too formal', 'summarise the points he made', 'give me the summary first', 'cut the last sentence', 'give me the reply in german', 'make the ending stronger',
    'give me the version with numbers', 'redo the summary without the figures', 'tighten the story', 'give me the hook', 'explain the bit about pricing', 'give me the response as a table',
    'explain the story points', 'explain the claims process', 'shorter', 'more on the funding please', 'give me the short version of the bradford plan'];
  test('same reading with the change on and off', () => {
    for (const q of SAME) {
      assert.equal(F.requestNamesItsObject(q), off(() => F.requestNamesItsObject(q)), q);
      assert.equal(F.isRefinementFollowUp(q), off(() => F.isRefinementFollowUp(q)), `refinement: ${q}`);
    }
    for (const q of ['make the intro punchier', 'soften the claim', 'give me the answer again', 'give me the list as bullets', 'cut the last sentence']) assert.equal(F.isRefinementFollowUp(q), true, q);
  });
  test('the pointer test itself', () => {
    for (const q of ['soften the claim', 'make the claim a bit softer', 'make the intro punchier', 'give me the list again', 'give me the answer they want', 'explain the point simply']) assert.equal(F.pointsAtAnswerNoun(q), true, q);
    for (const q of ['give me the claim rules', 'give me the list price', 'tell me the opening hours', 'give me the claim number', 'what is the response time']) assert.equal(F.pointsAtAnswerNoun(q), false, q);
  });
});
