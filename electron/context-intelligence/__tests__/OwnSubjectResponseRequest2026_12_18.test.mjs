// A "what do I say" request that names what it is about is a new question, not a request to rephrase the previous
// answer (2026-12-18). Before: "what do i say if they ask about cycling injuries", typed after "do my slides mention
// parking anywhere", went to the model as a rephrasing request for the parking question, and was answered about parking.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (rel) => import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence', rel)).href);
const { advance, resolveReference } = await load('question/conversation-state.js');
const { responseRequestNamesItsSubject, isResponseRequest } = await load('question/turn-classifier.js');
const { MODE_POLICIES } = await load('policies/mode-policy-registry.js');
const { decide } = await load('orchestration/orchestrator.js');
const { composePrompt, WORDING_REQUEST_NOTE, wordingRequestNote } = await load('generation/prompt-composer.js');
const compose = (modeId, question, over = {}) => composePrompt({
  decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question, hasAttachedDocuments: true, attachedFileNames: ['notes.md'] }),
  policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: false, typedByUser: true, conversationSummary: '', ...over,
});

const SWITCH = 'NATIVELY_OWN_SUBJECT_RESPONSE_REQUEST';
const withSwitch = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const scope = { userId: 'local', sessionId: 's' };
const after = (question, answerSummary) => advance(null, { scope, question, answerSummary });

const OWN_SUBJECT = [
  'what do i say if they ask about cycling injuries',
  'what should i say if he offers 15.40',
  'What should I say about compensation banding?',
  'what should I say to the recruiter about salary',
  'what should I say if they ask why should we hire you',
  'What should I say next about my résumé?',
  'how should I respond when a prospect asks about our scale and traction',
  'what should I say for salary expectations',
  'What should I say about my experience with Kafka',
  'How do I answer when they ask about the gap year?',
  'help me answer if they bring up the outage',
  'how do i say i do not know',
  'How should I answer a question about salary expectations?',
  'what should I say to a customer who says its too slow',
  'How should I answer a pricing objection about procurement timing?',
  'What should I say to a recruiter about Kubernetes gaps in general?',
  'what do i say on the call about the late delivery',
];
const ABOUT_THE_PREVIOUS_TURN = [
  'What should I say?', 'What should I say next?', 'what do I say', 'What do I say?', 'How should I answer that?',
  'What should I say about this?', 'what should I say to this interview question?', 'How do I answer this',
  'Help me answer this', 'What should I say to him?', 'what should i say about it', 'What should I say here?',
  'How should I answer their question about scaling?', 'what do I say to that objection', 'What should I answer?',
  'what do i say to the last one', 'how should i respond to them',
  // only a person, the occasion or a pointer back is named
  'what should i say to the customer', 'What should I say next in this meeting?', 'what should i say on the call',
  'How should I answer the salary question?', 'what do i say when she asks that', 'what should i say if they ask again',
  'how do i answer honestly', 'how should i put it', 'what should I say in my intro', 'how do i say that more politely',
  'what should i say right now', 'how should i respond to that in the meeting',
];

describe('a "what do I say" request that names its subject', () => {
  test('the reading: "if / when they ask ..." and "about / to / for <something>" name a subject', () => {
    for (const q of OWN_SUBJECT) {
      assert.equal(isResponseRequest(q), true, q + ' is still a "what do I say" request');
      assert.equal(responseRequestNamesItsSubject(q), true, q);
    }
  });

  test('a request that points back at the previous turn names none', () => {
    for (const q of ABOUT_THE_PREVIOUS_TURN) assert.equal(responseRequestNamesItsSubject(q), false, q);
  });

  test('a question that is not a "what do I say" request is not read at all', () => {
    for (const q of ['what about cycling injuries', 'tell me about parking', 'if they ask about injuries, what then', 'do my slides mention parking anywhere', '']) {
      assert.equal(responseRequestNamesItsSubject(q), false, q);
    }
  });

  test('the reported case: the request goes out as asked, without the previous question in brackets', () => withSwitch(undefined, () => {
    const st = after('do my slides mention parking anywhere', 'No, the slides do not mention parking anywhere.');
    const r = resolveReference('what do i say if they ask about cycling injuries', st, scope);
    assert.equal(r.resolved, 'what do i say if they ask about cycling injuries');
    assert.equal(r.usedState, false);
    assert.equal(r.reason, 'CURRENT_QUESTION_CONTAINS_EXPLICIT_ENTITY');
  }));

  test('"they", "he" and "them" in such a request are not resolved to a person or a topic', () => withSwitch(undefined, () => {
    const st = after('is tidewater actually cheaper for me', 'Tidewater is cheaper below 30 kg a month.');
    for (const q of ['what should i say if he offers 15.40', 'what do i say when they push back on the delivery fee']) {
      const r = resolveReference(q, st, scope);
      assert.equal(r.resolved, q, q);
      assert.equal(r.usedState, false, q);
    }
  }));

  test('a request about the previous turn is anchored to it as before', () => withSwitch(undefined, () => {
    const st = after('do my slides mention parking anywhere', 'No, the slides do not mention parking anywhere.');
    for (const q of ['What should I say?', 'what do i say', 'How should I answer that?', 'What should I say about this?']) {
      const r = resolveReference(q, st, scope);
      assert.equal(r.usedState, true, q);
      assert.ok(r.resolved.includes('do my slides mention parking anywhere') || /referring to/.test(r.resolved), q + ' -> ' + r.resolved);
    }
    assert.match(resolveReference('What should I say?', st, scope).resolved, /rephrasing request: how to phrase the answer to "do my slides mention parking anywhere"/);
  }));

  test('the switch gives back the earlier reading', () => {
    const st = after('do my slides mention parking anywhere', 'No, the slides do not mention parking anywhere.');
    const q = 'what do i say if they ask about cycling injuries';
    const off = withSwitch('0', () => resolveReference(q, st, scope));
    assert.equal(off.reason, 'REPHRASE_ANCHORED_TO_PREVIOUS_QUESTION');
    assert.match(off.resolved, /rephrasing request: how to phrase the answer to "do my slides mention parking anywhere"/);
    const on = withSwitch(undefined, () => resolveReference(q, st, scope));
    assert.equal(on.resolved, q);
  });

  test('with no earlier turn nothing changes either way', () => {
    const q = 'what do i say if they ask about cycling injuries';
    const on = withSwitch(undefined, () => resolveReference(q, null, scope));
    const off = withSwitch('0', () => resolveReference(q, null, scope));
    assert.equal(on.resolved, q);
    assert.equal(off.resolved, q);
  });

  test('the request builder: a typed request that names its subject carries one line saying words are wanted', () => withSwitch(undefined, () => {
    assert.equal(WORDING_REQUEST_NOTE, '\n(A request for wording: give the words to say, in first person, ready to say aloud.)');
    for (const mode of ['seminar', 'general', 'sales', 'looking-for-work']) {
      const p = compose(mode, 'what do i say if they ask about cycling injuries');
      assert.equal(p.user.split(WORDING_REQUEST_NOTE).length, 2, mode);
      assert.ok(p.user.indexOf(WORDING_REQUEST_NOTE) > p.user.indexOf('# Question'), mode);
      assert.ok(!/rephrasing request/.test(p.user), mode);
    }
  }));

  test('no line on a heard question, on a request about the previous turn, or on any other typed question', () => withSwitch(undefined, () => {
    assert.ok(!compose('seminar', 'What do I say if they ask about cycling injuries?', { heardQuestion: true, typedByUser: false, conversationSummary: '[AUDIENCE]: What do I say if they ask about cycling injuries?' }).user.includes(WORDING_REQUEST_NOTE));
    for (const q of ['What should I say?', 'How should I answer that?', 'do my slides mention parking anywhere', 'which slide has the shop type split']) {
      assert.ok(!compose('seminar', q).user.includes(WORDING_REQUEST_NOTE), q);
    }
    assert.equal(wordingRequestNote({ question: 'what do i say if they ask about cycling injuries', heard: true }), '');
    assert.equal(wordingRequestNote({ question: undefined, heard: false }), '');
  }));

  test('the switch removes the line too, and every other typed request is the same with it on or off', () => {
    const q = 'what do i say if they ask about cycling injuries';
    const on = withSwitch(undefined, () => compose('seminar', q));
    const off = withSwitch('0', () => compose('seminar', q));
    assert.ok(!off.user.includes(WORDING_REQUEST_NOTE));
    assert.equal(off.user, on.user.replace(WORDING_REQUEST_NOTE, ''));
    assert.equal(off.system, on.system);
    for (const other of ['do my slides mention parking anywhere', 'What should I say?']) {
      const a = withSwitch(undefined, () => compose('seminar', other)); const b = withSwitch('0', () => compose('seminar', other));
      assert.equal(a.user, b.user, other); assert.equal(a.system, b.system, other);
    }
  });

  test('"What should I say to the customer?" keeps its tie to the question just asked', () => withSwitch(undefined, () => {
    const st = after('Can I get a refund for March?', 'Refunds are possible within 30 days of the charge.');
    const r = resolveReference('what should i say to the customer', st, scope);
    assert.equal(r.reason, 'REPHRASE_ANCHORED_TO_PREVIOUS_QUESTION');
    assert.match(r.resolved, /rephrasing request: how to phrase the answer to "Can I get a refund for March\?"/);
  }));
});

describe('an "it" that stands for nothing is not a pointer back (2026-12-18)', () => {
  const IT = 'NATIVELY_EXPLETIVE_IT';
  const withIt = (value, fn) => {
    const before = process.env[IT];
    if (value === undefined) delete process.env[IT]; else process.env[IT] = value;
    try { return fn(); } finally { if (before === undefined) delete process.env[IT]; else process.env[IT] = before; }
  };
  const st = after('do my slides mention parking anywhere', 'No, the slides do not mention parking anywhere.');

  test('"is it worth mentioning Bradford" and the like go out as asked', () => withIt(undefined, () => {
    for (const q of ['is it worth mentioning bradford', 'is it ok to skip slide 9', 'does it matter which slide i show', 'would it help to mention the mild winter', 'Is it too late to add a slide on rents?']) {
      const r = resolveReference(q, st, scope);
      assert.equal(r.resolved, q, q);
      assert.equal(r.usedState, false, q);
    }
  }));

  test('an "it" that does point back is still tied to the previous question', () => withIt(undefined, () => {
    for (const q of ['is it worth it', 'is it true', 'is it worth mentioning', 'is it better than tidewater', 'is it ok if i skip that', 'is it safe for children', 'why is that', 'which slide is that on']) {
      const r = resolveReference(q, st, scope);
      assert.equal(r.usedState, true, q);
      assert.ok(r.resolved.includes('do my slides mention parking anywhere'), q + ' -> ' + r.resolved);
    }
  }));

  test('the switch gives back the earlier reading', () => {
    const q = 'is it worth mentioning bradford';
    const off = withIt('0', () => resolveReference(q, st, scope));
    assert.equal(off.usedState, true);
    assert.match(off.resolved, /follow-up to: "do my slides mention parking anywhere"/);
    assert.equal(withIt(undefined, () => resolveReference(q, st, scope)).resolved, q);
  });
});
