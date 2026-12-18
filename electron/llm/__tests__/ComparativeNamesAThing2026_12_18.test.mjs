// A short question HEARD from the other side whose comparative belongs to a thing is a question, not a request to
// rework the last answer (2026-12-18).
//
// Before: any message of five words or fewer with "more / less / shorter / longer / simpler / clearer" counted as a
// refinement. On a sales call "What about more users?", heard after a question about integrations, went out as a
// request to rephrase the integrations answer: the reply led with the integrations again in 7 of 12 replays, 0 of 12
// with this rule. Applied in the live resolver for heard questions only; isRefinementFollowUp is untouched, because
// the manual chat window and the live router read it and a typed "any more ideas?" is a request to the assistant.
// Pattern work only: no platform branch.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/ComparativeNamesAThing2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { isRefinementFollowUp, comparativeNamesAThing } = await load('llm/FollowUpResolver.js');
const { advance, resolveReference } = await load('context-intelligence/question/conversation-state.js');

const SWITCH = 'NATIVELY_COMPARATIVE_THING';
const withSwitch = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const scope = { userId: 'local', sessionId: 's' };
const HEARD = { heard: true };

// Asked by a customer, an interviewer or a colleague: the comparative describes a thing they are asking about.
const THINGS = [
  'What about more users?', 'Are there more fees?', 'Is a longer contract possible?', 'Do you support more locations?',
  'Is there a simpler plan?', 'Do you have more seats?', 'Do you need more time?', 'Any less expensive option?',
  'Can we get more licenses?', 'Is there more data?', 'Is a longer trial possible?', 'Any shorter contract?',
  'Do you offer longer terms?', 'Is there a clearer roadmap?', 'Any more questions?', 'Is more storage included?',
  'How about a shorter term?', 'Do we need more people?', 'Can I get more discount?', 'Is there less risk?',
];
// Requests to rework what was just said.
const EDITS = [
  'Could you be more concise?', 'Can you be more specific?', 'More confident please', 'Shorter please', 'A bit more formal',
  'Less technical', 'Simpler', 'More examples please', 'Be more direct', 'Can you say that more simply?',
  'Could you put that in one sentence?', 'Give me a shorter example.', 'Can you make it more concrete?',
  'Give me the short version.', 'Is there a less technical way to explain that?', 'Got more examples?', 'Need more detail?',
  'Do you want more context?', 'What about a shorter one?', 'How about a shorter version?', 'Is there a simpler way?',
  'Can I get more detail?', 'can we have more examples', 'what about something shorter', 'how about more concise',
  'in simpler terms', 'can you put it in simpler terms', 'shorter and punchier', 'more like a story', 'longer',
  'make that shorter', 'what about making it shorter', 'is there a shorter way to say it',
];
// Typed to the assistant in question form: the noun is not a word for the answer, yet these ask for a rework.
const TYPED_EDITS = ['how about less jargon?', 'what about more energy?', 'any more ideas?', 'got more tips?',
  'do you have more suggestions?', 'any more reasons?', 'what about more questions?'];

// A previous answer as the app records it: it names things, which is what an unrelated bracket used to be built from.
const after = (question, answerSummary) => advance(null, { scope, question, answerSummary });
const INTEGRATIONS = after('Which tools do you integrate with?', 'We integrate with Salesforce, HubSpot, Slack, and Google Drive. We do not have an SAP integration.');
const TRAINING = after('Is training included?', 'Setup and menu import are free, but on-site training is 150 if you want it.');

describe('a short heard question whose comparative belongs to a thing', () => {
  test('the pattern reads the thing questions and none of the rework requests', () => withSwitch(undefined, () => {
    for (const q of THINGS) assert.equal(comparativeNamesAThing(q), true, q);
    for (const q of EDITS) assert.equal(comparativeNamesAThing(q), false, q);
  }));

  test('isRefinementFollowUp is untouched: same answer with the rule on and off, for every list', () => {
    for (const q of [...THINGS, ...EDITS, ...TYPED_EDITS]) {
      assert.equal(withSwitch(undefined, () => isRefinementFollowUp(q)), withSwitch('0', () => isRefinementFollowUp(q)), q);
    }
    for (const q of [...EDITS, ...TYPED_EDITS]) assert.equal(isRefinementFollowUp(q), true, q);
  });

  test('heard: sent exactly as heard, with no bracket of any kind', () => withSwitch(undefined, () => {
    for (const [state, qs] of [[INTEGRATIONS, ['What about more users?', 'Are there more fees?', 'Is a longer contract possible?']], [TRAINING, ['Do you support more locations?', 'Any more questions?']]]) {
      for (const q of qs) {
        const r = resolveReference(q, state, scope, HEARD);
        assert.equal(r.resolved, q, q);
        assert.equal(r.usedState, false, q);
      }
    }
  }));

  test('heard, with the rule off: the earlier reading, a request to rephrase the previous answer', () => withSwitch('0', () => {
    const r = resolveReference('What about more users?', INTEGRATIONS, scope, HEARD);
    assert.equal(r.resolved, 'What about more users? (rephrasing request: how to phrase the answer to "Which tools do you integrate with?")');
  }));

  test('not heard (typed, or a caller that does not say): read exactly as before', () => {
    for (const q of [...THINGS.slice(0, 6), ...TYPED_EDITS]) {
      for (const opts of [undefined, { heard: false }, {}]) {
        const on = withSwitch(undefined, () => resolveReference(q, INTEGRATIONS, scope, opts));
        const off = withSwitch('0', () => resolveReference(q, INTEGRATIONS, scope, opts));
        assert.deepEqual(on, off, q);
      }
    }
    assert.match(resolveReference('any more ideas?', INTEGRATIONS, scope).resolved, /\(rephrasing request: /);
  });

  test('heard requests to rework the last answer keep the rephrasing mark', () => withSwitch(undefined, () => {
    for (const q of ['Can you say that more simply?', 'Can you be more specific?', 'Shorter please', 'Could you be more concise?']) {
      assert.match(resolveReference(q, INTEGRATIONS, scope, HEARD).resolved, /\(rephrasing request: /, q);
    }
  }));

  test('the app tells the resolver when the question was heard', () => {
    // The engine bridge decides "heard" the way the prompt composer does; the orchestrator hands it to the resolver.
    const src = path.resolve(process.cwd(), 'electron/context-intelligence/orchestration');
    const bridge = fs.readFileSync(path.join(src, 'engine-bridge.ts'), 'utf8');
    const orch = fs.readFileSync(path.join(src, 'orchestrator.ts'), 'utf8');
    assert.match(bridge, /questionHeard: input\.surface === 'what-to-answer' && input\.questionSpeaker !== 'user' && input\.questionSpeaker !== 'app'/);
    assert.match(orch, /resolveAgainstSession\(req\.sessionId, rawQ, req\.scope, \{ heard: req\.questionHeard === true \}\)/);
  });
});
