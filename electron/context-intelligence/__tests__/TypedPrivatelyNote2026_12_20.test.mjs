// A note of the call that carries in what the user only typed to the app (2026-12-20).
//
// The user typed "what do i say if he asks to cancel" during a support call; the customer never raised cancelling.
// "write a three bullet case note for this call" then put the cancellation in the note in 10 of 12 replays. With the
// typed questions named under the request: 0 of 12, and the note still covered what was said aloud.
// NATIVELY_TYPED_PRIVATELY_NOTE=0 turns it off.
// A typed "did I tell him what the pause costs" is about the meeting itself and is NOT listed: listed, its answer was
// dropped and the note gave the pause cost as told (7 of 16 replays; 4 of 32 left off, 2 of 32 with no line).
// NATIVELY_TYPED_PRIVATELY_LIST_RECALL=1 lists such questions again.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { typedPrivatelyNote, typedEarlier, WRITE_UP_REQUEST_RE } = require(path.join(DIST, 'context-intelligence/generation/typedPrivately.js'));
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

const off = (fn) => { process.env.NATIVELY_TYPED_PRIVATELY_NOTE = '0'; try { return fn(); } finally { delete process.env.NATIVELY_TYPED_PRIVATELY_NOTE; } };
const CONV = ['Question heard in the meeting: Could I pause it for May and June instead?', 'Assistant: Yes, you can pause for up to two months a year.', '',
  'User: what do i say if he asks to cancel', 'Assistant: Of course, you can cancel on 15 days\' notice.', '', '[ME]: You can pause for May and June.'].join('\n');
const Q = 'write a three bullet case note for this call';
const LINE = '\n(Typed to you privately, not said in the meeting, so no part of what happened in it: "what do i say if he asks to cancel". Leave out what came up only there.)';
const note = (question, over = {}) => typedPrivatelyNote({ typedByUser: true, heard: false, question, conversation: CONV, ...over });

describe('which requests', () => {
  test('a write-up of the meeting', () => {
    for (const q of [Q, 'write a one line case note for this call', 'write a three line follow up message for him', 'draft an email to him', 'summarise the call so far', 'summarize what we have decided so far',
      'give me a recap', 'write a two sentence summary of the main result for the session chair', 'can i get a summary'])
      assert.ok(WRITE_UP_REQUEST_RE.test(q), q);
  });
  test('not: a question, the user\'s own notes', () => {
    for (const q of ['did i mention the price', 'what do i say if he asks to cancel', 'whats the note on delivery', 'what did the summary slide say', 'what message should I take away'])
      assert.equal(note(q), '', q);
    assert.equal(note('give me the short version of my notes'), '');
  });
});

describe('the line', () => {
  test('names what was typed earlier, in order, without the request itself', () => {
    assert.equal(note(Q), LINE);
    const conv = `${CONV}\nUser: how much is the pause\nAssistant: CLP 5,000 a month.\nUser: ${Q}`;
    assert.deepEqual(typedEarlier(conv, Q), ['what do i say if he asks to cancel', 'how much is the pause']);
    assert.match(note(Q, { conversation: conv }), /happened in it: "what do i say if he asks to cancel"; "how much is the pause"\. Leave out/);
  });
  test('the last six, each cut at a word, quotes made plain, a repeat once', () => {
    const many = Array.from({ length: 9 }, (_, i) => `User: question number ${i + 1}`).join('\n');
    const n = note(Q, { conversation: many });
    assert.ok(!n.includes('"question number 3"') && n.includes('"question number 4"') && n.includes('"question number 9"'));
    const long = note(Q, { conversation: `User: ${'word '.repeat(60)}end` });
    assert.match(long, /word…"\. Leave out/);
    assert.ok(long.length < 260);
    assert.match(note(Q, { conversation: 'User: what does "at cost" mean' }), /"what does 'at cost' mean"/);
    assert.equal(typedEarlier('User: same thing\nUser: Same thing?', Q).length, 1);
  });
  test('nothing typed earlier, a heard question, not typed by the user, the switch: no line', () => {
    assert.equal(note(Q, { conversation: 'Question heard in the meeting: Hello?\nAssistant: Hello.' }), '');
    assert.equal(note(Q, { conversation: `User: ${Q}` }), '');
    assert.equal(note(Q, { heard: true }), '');
    assert.equal(note(Q, { typedByUser: false }), '');
    assert.equal(off(() => note(Q)), '');
  });
});

describe('a typed question about what was said aloud is not private to the note', () => {
  const RECALL = `User: did i tell him what the pause costs\nAssistant: No, you did not mention the cost.\n${CONV}`;
  const about = composer.asksOwnPastSpeech;
  test('the composer\'s own reading of such a question', () => {
    for (const q of ['did i tell him what the pause costs', 'did i make it clear the afterburner is extra', 'have i mentioned the deposit']) assert.equal(about(q), true, q);
    for (const q of ['what do i say if he asks to cancel', 'how much is the pause', "what do i say if he asks whether we'd buy their roasted coffee"]) assert.equal(about(q), false, q);
  });
  test('left off the list; the others stay', () => {
    assert.equal(note(Q, { conversation: RECALL, aboutTheMeeting: about }), LINE);
    assert.match(note(Q, { conversation: RECALL }), /"did i tell him what the pause costs"; "what do i say if he asks to cancel"/);
    assert.match(note(Q, { conversation: RECALL, aboutTheMeeting: about, env: { NATIVELY_TYPED_PRIVATELY_LIST_RECALL: '1' } }), /"did i tell him what the pause costs"; "what do i say/);
  });
  test('only such questions were typed: no line', () => {
    assert.equal(note(Q, { conversation: 'User: did i tell him what the pause costs\nAssistant: No.', aboutTheMeeting: about }), '');
  });
  test('in the composed prompt the composer passes its reading', () => {
    const d = decide({ requestId: 'r', requestSequence: 1, surface: 'chat', modeId: 'call-center', scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', manualQuestion: Q });
    const user = composer.composePrompt({ decision: d, policy: MODE_POLICIES['call-center'], evidence: [], typedByUser: true, heardQuestion: false, conversationSummary: RECALL }).user;
    assert.equal(user.split(LINE).length, 2);
    assert.doesNotMatch(user.slice(user.lastIndexOf('# Question')), /happened in it: "did i tell him/);
  });
});

describe('in the composed prompt', () => {
  const compose = (q, modeId, over = {}) => {
    const d = decide({ requestId: 'r', requestSequence: 1, surface: 'chat', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', manualQuestion: q });
    return composer.composePrompt({ decision: d, policy: MODE_POLICIES[modeId], evidence: [], typedByUser: true, heardQuestion: false, conversationSummary: CONV, ...over });
  };
  test('every mode: the line rides once under the request and is the only difference', () => {
    let modes = 0;
    for (const modeId of Object.keys(MODE_POLICIES)) {
      const on = compose(Q, modeId); const without = off(() => compose(Q, modeId));
      assert.equal(on.user.split(LINE).length, 2, modeId);
      assert.ok(on.user.indexOf(LINE) > on.user.lastIndexOf(Q), modeId);
      assert.equal(on.user.replace(LINE, ''), without.user, modeId);
      assert.equal(on.system, without.system, modeId);
      modes++;
    }
    assert.equal(modes, 9);
  });
  test('another typed question, or a heard one, is as before', () => {
    for (const modeId of ['call-center', 'sales']) {
      assert.equal(compose('what do i say if he asks about the fee', modeId).user, off(() => compose('what do i say if he asks about the fee', modeId)).user);
      const heard = { typedByUser: false, heardQuestion: true };
      assert.equal(compose(Q, modeId, heard).user, off(() => compose(Q, modeId, heard)).user);
    }
  });
});
