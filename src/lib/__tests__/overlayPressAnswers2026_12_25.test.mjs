// Which button an answer or an error of the engine belongs to, and whether it is still
// wanted (src/lib/overlayPressAnswers.mjs), and the two small rules beside it (2026-12-25).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  answerKindOfPress, givesWayToLaterPress, isNamedPress, isOlderLiveKey, kindOfNamedLiveAnswer, olderLiveKey, pressOfOlderLiveKey, pressesOfErrorMode, showsForPresses, showsPressAnswer,
} from '../overlayPressAnswers.mjs';
import { closeOpenRowsMessages } from '../overlayMessagePersistence.mjs';
import { shouldAcceptIntelligenceIpc } from '../overlayIntelligenceGeneration.mjs';

test('each press is written under its own kind of answer', () => {
  const kinds = {
    what_to_say: 'what_to_answer', code_hint: 'code_hint', brainstorm: 'brainstorm', recap: 'recap', clarify: 'clarify', follow_up_questions: 'follow_up_questions',
    'live:catch_me_up': 'recap', 'live:define': 'recap', 'live:sound_smart': 'clarify', 'custom:b1': 'recap', 'follow_up:shorten': 'shorten',
    answer_now: null,
  };
  for (const [press, kind] of Object.entries(kinds)) assert.equal(answerKindOfPress(press), kind, press);
});

test('Code hint and Brainstorm are known by their name; an answer with a run id never is', () => {
  assert.equal(kindOfNamedLiveAnswer({ question: 'Code Hint' }), 'code_hint');
  assert.equal(kindOfNamedLiveAnswer({ question: 'Brainstorming Approaches' }), 'brainstorm');
  for (const event of [{ question: 'Code Hint', generationId: 4 }, { question: 'constructor' }, { question: 'Why?' }, {}, undefined]) assert.equal(kindOfNamedLiveAnswer(event), null);
});

test('a live answer that a later press is about to replace has a key of its own, which names its press', () => {
  for (const [kind, press] of [['code_hint', 'code_hint'], ['brainstorm', 'brainstorm'], [null, 'what_to_say']]) {
    const key = olderLiveKey(kind);
    assert.ok(isOlderLiveKey(key), key);
    assert.equal(pressOfOlderLiveKey(key), press);
    assert.equal(answerKindOfPress(press), kind ?? 'what_to_answer');
  }
  for (const key of ['what_to_answer', 'code_hint', 'recap', 'chat', 'chat:7']) {
    assert.equal(isOlderLiveKey(key), false, key);
    assert.equal(pressOfOlderLiveKey(key), '', key);
  }
  assert.deepEqual(['code_hint', 'brainstorm', 'what_to_say', 'recap', undefined].map(isNamedPress), [true, true, false, false, false]);
});

test('an error of the engine is about the presses of its mode', () => {
  const running = new Set(['what_to_say', 'recap', 'custom:b1', 'live:sound_smart', 'follow_up:shorten', 'answer_now']);
  assert.deepEqual(pressesOfErrorMode('what_to_say', running), ['what_to_say']);
  assert.deepEqual(pressesOfErrorMode('recap', running), ['recap', 'custom:b1']);
  assert.deepEqual(pressesOfErrorMode('clarify', running), ['live:sound_smart']);
  assert.deepEqual(pressesOfErrorMode('follow_up', running), ['follow_up:shorten']);
  assert.deepEqual(pressesOfErrorMode('brainstorm', running), []);
});

test('an answer is shown while one of its presses wants it; without a press the caller decides', () => {
  const inFlight = new Set(['recap', 'custom:b1', 'code_hint']);
  const shown = (kind, muted, otherwise) => showsPressAnswer(kind, { inFlight, muted: new Set(muted), otherwise });
  assert.equal(shown('recap', [], false), true);
  assert.equal(shown('recap', ['recap'], false), true, 'the other press of that kind still waits');
  assert.equal(shown('recap', ['recap', 'custom:b1'], true), false);
  assert.equal(shown('code_hint', ['code_hint'], true), false);
  for (const otherwise of [true, false]) assert.equal(shown('clarify', ['clarify'], otherwise), otherwise);
  assert.equal(showsForPresses([], new Set(), true), true);
});

test('a press that waited gives way to one pressed after it that is being answered, and to no other', () => {
  const givesWay = (inFlight, { waiting = [], muted = [] } = {}) => givesWayToLaterPress('what_to_say', { inFlight: new Set(inFlight), waiting: new Set(waiting), muted: new Set(muted) });
  assert.equal(givesWay(['what_to_say']), false);
  assert.equal(givesWay(['what_to_say', 'recap']), true);
  assert.equal(givesWay(['recap', 'what_to_say']), false, 'the earlier one is replaced');
  assert.equal(givesWay(['what_to_say', 'custom:b1'], { waiting: ['custom:b1'] }), false, 'that one waits too');
  assert.equal(givesWay(['what_to_say', 'code_hint'], { muted: ['code_hint'] }), false, 'that one is over');
  assert.equal(givesWay(['what_to_say', 'answer_now']), false, 'that one is written beside the engine');
  assert.equal(givesWay(['what_to_say', 'custom:b1', 'recap'], { waiting: ['custom:b1'] }), true);
});

test('Stop closes every open row and leaves the others as they are', () => {
  const done = { id: 'a', role: 'system', text: 'Done.' };
  const rows = [done, { id: 'b', role: 'user', text: 'Why?' }, { id: 'c', role: 'system', text: 'Half', isStreaming: true }, { id: 'd', role: 'system', text: '', isStreaming: true }];
  const closed = closeOpenRowsMessages(rows);
  assert.ok(!closed.some((row) => row.isStreaming));
  assert.deepEqual(closed.filter((row) => row.text).map((row) => row.text), ['Done.', 'Why?', 'Half']);
  assert.equal(closed[0], done);
  const nothingOpen = [done];
  assert.equal(closeOpenRowsMessages(nothingOpen), nothingOpen, 'no new list when nothing changed');
});

test('while a chat answer is open, only a live answer without words is turned away', () => {
  const chatOpen = { eventIntent: 'what_to_answer', activeStreamIntent: 'chat', hasActiveOpenStream: true };
  assert.equal(shouldAcceptIntelligenceIpc({ ...chatOpen, hasText: true }), true);
  assert.equal(shouldAcceptIntelligenceIpc({ ...chatOpen, hasText: false }), false);
});
