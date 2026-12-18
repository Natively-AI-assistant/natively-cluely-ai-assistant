// A typed request that names WHAT to work on is a new request, not an edit of the previous answer (2026-12-18).
//
// Before: "give me the short version of the bradford plan", typed after an answer about the study's limits, went out as
// a request to rephrase the previous answer with a notice to give that reply again in half the words. The user got the
// limits again, shorter, and nothing about Bradford. Pattern work only: no platform branch.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/RefinementOwnObject2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { isRefinementFollowUp, refinementNamesItsObject, requestNamesItsObject } = await load('llm/FollowUpResolver.js');
const { advance, resolveReference } = await load('context-intelligence/question/conversation-state.js');
const { refinementNotice } = await load('context-intelligence/generation/prompt-composer.js');

const SWITCH = 'NATIVELY_REFINEMENT_OWN_OBJECT';
const withSwitch = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const scope = { userId: 'local', sessionId: 's' };

const OWN_OBJECT = [
  'summarise the study in two sentences', 'list the limits as bullets', 'give me the short version of the bradford plan',
  'give me three questions to ask them', 'give me the short version of my notes',
  'summarise the tidewater quote in one sentence', 'list my projects as bullets', 'summarise their offer in two sentences',
  'give me a shorter name for the project', 'summarize the call in three sentences', 'give me two questions to ask him',
];
// Relative to what was already said: still refinements for the manual chat window, sent as typed by the live resolver.
const RELATIVE = ['more on the funding please', 'give me more examples of python projects', 'more detail on the grinder please'];
const EDITS = [
  'make that shorter', 'make it more confident', 'remove the exaggeration', 'give me the final spoken version', 'shorten it',
  'rewrite that', 'say it differently', 'in simple words', 'shorter please', 'more confident', 'the final version',
  'as a one-liner', 'simpler please', 'add more detail', 'make the intro punchier', 'cut the last sentence',
  'give me a shorter version', 'give me the short version', 'summarize that', 'summarize it in two sentences',
  'say that in spanish', 'in one sentence', 'as bullets', 'more examples', 'give me more examples', 'summarize in two sentences',
  'list them as bullets', 'write that as bullets', 'give me a shorter version for the email', 'give me a one-liner', 'longer',
  'less technical please', 'add more detail about my last job', 'expand the part about kafka',
  'summarize the above in two sentences', 'shorter', 'make it sound more confident',
];

describe('a request that names what to work on', () => {
  test('is not an edit of the previous answer', () => withSwitch(undefined, () => {
    for (const q of OWN_OBJECT) {
      assert.equal(refinementNamesItsObject(q), true, q);
      assert.equal(isRefinementFollowUp(q), false, q);
    }
  }));

  test('a request with "more" stays a refinement (manual chat needs the previous answer), and the live resolver still sends it as typed', () => withSwitch(undefined, () => {
    const st = advance(null, { scope, question: 'Did every kind of shop gain?', answerSummary: 'No. Cafes and food shops were up 14%, furniture shops showed no change.' });
    for (const q of RELATIVE) {
      assert.equal(requestNamesItsObject(q), true, q);
      assert.equal(refinementNamesItsObject(q), false, q);
      assert.equal(isRefinementFollowUp(q), withSwitch('0', () => isRefinementFollowUp(q)), q + ': same as with the switch off');
      const r = resolveReference(q, st, scope);
      assert.equal(r.resolved, q, q);
      assert.equal(r.usedState, false, q);
    }
    // A relational fragment keeps the handling it had: 'pricing' with nothing after it leans on the previous turn.
    assert.equal(resolveReference('explain the pricing more simply', st, scope).usedState, true);
    assert.equal(isRefinementFollowUp('more on the funding please'), true);
    assert.equal(isRefinementFollowUp('give me more examples of python projects'), true);
  }));

  test('a true edit request is read exactly as before', () => {
    for (const q of EDITS) {
      assert.equal(withSwitch(undefined, () => refinementNamesItsObject(q)), false, q);
      assert.equal(withSwitch(undefined, () => isRefinementFollowUp(q)), true, q);
      assert.equal(withSwitch('0', () => isRefinementFollowUp(q)), true, q + ' (switch off)');
    }
  });

  test('a pointer back wins over a named object', () => withSwitch(undefined, () => {
    for (const q of ['summarize that for the email', 'list those as bullets', 'give me the short version of that', 'explain the last part more simply', 'give me a shorter version of the answer']) {
      assert.equal(refinementNamesItsObject(q), false, q);
    }
  }));

  test('the switch gives back the earlier reading', () => {
    for (const q of ['list the limits as bullets', 'give me the short version of my notes', 'summarise the study in two sentences']) {
      assert.equal(withSwitch('0', () => isRefinementFollowUp(q)), true, q);
      assert.equal(withSwitch('0', () => refinementNamesItsObject(q)), false, q);
    }
  });

  test('the reported case: the request goes out as typed, with no "revise your previous reply" notice', () => {
    const st = advance(null, { scope, question: 'list the limits as bullets', answerSummary: 'The limits on slide 9: one city, and an unusually mild first winter after the change.' });
    const q = 'give me the short version of the bradford plan';
    const conversation = 'User: list the limits as bullets\nAssistant: The limits on slide 9 are one city, and the first winter after the change was unusually mild, which the deck flags itself.';
    const on = withSwitch(undefined, () => resolveReference(q, st, scope));
    assert.equal(on.resolved, q);
    assert.equal(on.usedState, false);
    assert.equal(refinementNotice(on.resolved, conversation, false), '');
    const off = withSwitch('0', () => resolveReference(q, st, scope));
    assert.match(off.resolved, /rephrasing request: how to phrase the answer to "list the limits as bullets"/);
    assert.match(refinementNotice(off.resolved, conversation, false), /Revise your previous reply/);
  });

  test('"shorter" after an answer is still a request to revise that answer', () => withSwitch(undefined, () => {
    const st = advance(null, { scope, question: 'explain the matched streets design', answerSummary: 'Twelve streets that got a lane are compared with twelve similar streets that did not.' });
    const r = resolveReference('shorter', st, scope);
    assert.equal(r.reason, 'REPHRASE_ANCHORED_TO_PREVIOUS_QUESTION');
    const conversation = 'User: explain the matched streets design\nAssistant: Twelve streets that got a protected lane in 2025 are compared with twelve similar streets that did not, counted the same way every week.';
    assert.match(refinementNotice(r.resolved, conversation, false), /Revise your previous reply/);
  }));

  test('no later rule ties such a request to an earlier turn; a bare value request and a fragment keep theirs', () => withSwitch(undefined, () => {
    let st = advance(null, { scope, question: 'Who paid for the counters?', answerSummary: 'The city transport fund paid for the counters, as slide 11 says. It did not see the results before this talk.' });
    st = advance(st, { scope, question: 'list the limits as bullets', answerSummary: '- One city. - The first winter after the change was unusually mild.' });
    for (const q of ['give me the short version of the bradford plan', 'give me three questions to ask them', 'give me the short version of my notes', 'summarise the call for them', 'give me the price of the pro plan']) {
      const r = resolveReference(q, st, scope);
      assert.equal(r.resolved, q, q);
      assert.equal(r.usedState, false, q);
    }
    for (const q of ['give me the number', 'can you repeat the number', 'tell me the date again']) {
      assert.equal(resolveReference(q, st, scope).reason, 'VALUE_RECALL_FROM_HISTORY', q);
    }
    assert.equal(resolveReference('explain the difference', st, scope).usedState, true);
    assert.equal(resolveReference('why is that', st, scope).usedState, true);
  }));

  test('the turn after: a follow-up points at the request it follows, not at the subject of the turn before', () => withSwitch(undefined, () => {
    let st = advance(null, { scope, question: 'Who paid for the counters in Leeds?', answerSummary: 'The city transport fund paid for the counters.' });
    st = advance(st, { scope, question: 'give me three questions to ask them', answerSummary: 'Three questions: what would change your mind, which street next, and how would you fund it.' });
    assert.equal(st.activeTopic, undefined);
    assert.deepEqual(st.activeEntities, []);
    for (const q of ['why is that', 'which slide is that on']) {
      const r = resolveReference(q, st, scope);
      assert.match(r.resolved, /follow-up to: "give me three questions to ask them"/, q);
      assert.ok(!/Leeds/.test(r.resolved), q);
    }
    // With the reading switched off, the older subject is carried past the request, as it was.
    let old = withSwitch('0', () => advance(advance(null, { scope, question: 'Who paid for the counters in Leeds?', answerSummary: 'The city transport fund paid for the counters.' }), { scope, question: 'give me three questions to ask them', answerSummary: 'Three questions.' }));
    assert.equal(old.activeTopic, 'Leeds');
  }));

  test('the turn after a "what do I say if they ask about X": the older entity is not carried', () => {
    let st = advance(null, { scope, question: 'Do your slides mention Parking anywhere?', answerSummary: 'No, the slides do not mention parking anywhere.' });
    st = advance(st, { scope, question: 'what do i say if they ask about cycling injuries', answerSummary: 'Injuries were not part of this study.' });
    assert.equal(st.activeTopic, 'cycling injuries');
    assert.deepEqual(st.activeEntities, []);
  });
});
