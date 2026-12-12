// Two answers streaming at once (2026-12-11).
//
// A customer's dry run (10 Dec 04:46:21 UTC): a spoken question sent with Stop
// started a chat answer, and What to Answer pressed 2.4 s later started a
// second one. The overlay paints one stream at a time, and each token of the
// other stream took the slot back, so the two answers alternated rows: one
// fragment per line, the system-design diagram scattered over many rows ("The
// diagram was cut off before it finished"), a stray fence drawn as a code card.
//
// The stream that loses the slot is now parked: it keeps its own row and its
// own tokens. These tests replay that sequence through the pure model of the
// renderer's routing (simulateConcurrentStreams), which uses the same helpers
// NativelyInterface.queueToken does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFirstStreamingToken,
  commitStreamingFlush,
  finalizeParkedStreamRow,
  isParkedRowId,
  isParkedStreamToken,
  parkedRowIds,
  sealStreamingRowsExcept,
  shouldFlushPreviousStream,
  shouldParkDisplacedStream,
  simulateConcurrentStreams,
  updateParkedStreamRow,
} from '../streamingTokenQueue.mjs';

const CHAT = [
  'I', "'d start with the data model, ", 'because it decides everything.\n\n',
  '```mermaid\n', 'flowchart LR\n', '  C[Client] --> E["Edit server"]\n',
  '  E --> K["Key Service"]\n', '```\n\n', 'Each collaborator holds ', 'a local CRDT.',
];
const WTA = [
  'I', "'d make the core of it a CRDT-based document model, ", 'so every client can apply edits locally.\n\n',
  '```mermaid\n', 'flowchart TD\n', '  U[Users] --> R["Regional edit server"]\n', '```\n\n',
  'Sub-second latency comes from keeping the hot path regional.',
];

// Chat placeholder (Stop press) → first chat token → What to Answer placeholder
// (hotkey) → the rest of both streams interleaved token by token → both dones.
function customerSequence() {
  const events = [
    { intent: 'chat', placeholder: true },
    { intent: 'chat', token: CHAT[0] },
    { intent: 'what_to_answer', placeholder: true },
  ];
  const rest = Math.max(CHAT.length - 1, WTA.length);
  for (let i = 0; i < rest; i++) {
    if (i < WTA.length) events.push({ intent: 'what_to_answer', token: WTA[i] });
    if (i + 1 < CHAT.length) events.push({ intent: 'chat', token: CHAT[i + 1] });
  }
  events.push({ intent: 'chat', done: true });
  events.push({ intent: 'what_to_answer', done: true });
  return events;
}

const systemRows = (rows) => rows.filter((m) => m.role === 'system');
const fenceCount = (text) => (text.match(/```/g) || []).length;

test('the routing before parking put the two answers on alternating rows (the reported defect)', () => {
  // The pre-fix queueToken: an intent change flushes the open row and starts a
  // new one. Kept here so the defect the parking fixes stays on record.
  let rows = [];
  let slot = { msgId: null, intent: null, text: '' };
  let n = 0;
  for (const ev of customerSequence()) {
    if (ev.placeholder || ev.done) continue;
    if (shouldFlushPreviousStream(slot.intent, ev.intent, slot.msgId)) {
      rows = commitStreamingFlush(rows, slot.msgId, slot.text);
      slot = { msgId: null, intent: null, text: '' };
    }
    if (slot.msgId == null) {
      const id = `old-${++n}`;
      slot = { msgId: id, intent: ev.intent, text: ev.token };
      rows = applyFirstStreamingToken(rows, { id, token: ev.token, intent: ev.intent });
    } else {
      slot.text += ev.token;
    }
  }
  assert.ok(rows.length > 10, `expected one row per fragment, got ${rows.length}`);
});

test('two answers streaming at once each keep one row with their whole text', () => {
  const rows = systemRows(simulateConcurrentStreams([], customerSequence()));
  assert.equal(rows.length, 2, JSON.stringify(rows.map((r) => r.text)));
  const chat = rows.find((r) => r.intent === 'chat');
  const wta = rows.find((r) => r.intent === 'what_to_answer');
  assert.equal(chat.text, CHAT.join(''));
  assert.equal(wta.text, WTA.join(''));
  assert.equal(chat.isStreaming, false);
  assert.equal(wta.isStreaming, false);
});

test('the leading "I" stays with the words that follow it', () => {
  const rows = systemRows(simulateConcurrentStreams([], customerSequence()));
  for (const r of rows) {
    assert.match(r.text, /^I'd /);
    assert.notEqual(r.text, 'I');
  }
});

test('each answer\'s diagram block arrives whole: its fences pair up inside one row', () => {
  const rows = systemRows(simulateConcurrentStreams([], customerSequence()));
  for (const r of rows) {
    assert.equal(fenceCount(r.text), 2, r.text);
    assert.match(r.text, /```mermaid\n[\s\S]*?\n```/);
  }
  // No row holds a stray fragment of the other answer's diagram.
  const chat = rows.find((r) => r.intent === 'chat');
  const wta = rows.find((r) => r.intent === 'what_to_answer');
  assert.ok(!chat.text.includes('Regional edit server'));
  assert.ok(!wta.text.includes('Key Service'));
});

test('the parked answer finishing first leaves the painting one untouched', () => {
  const events = customerSequence().filter((e) => !e.done);
  events.push({ intent: 'what_to_answer', done: true }); // the painting stream ends first
  events.push({ intent: 'chat', token: ' More.' }); // the parked one is still arriving
  events.push({ intent: 'chat', done: true });
  const rows = systemRows(simulateConcurrentStreams([], events));
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.intent === 'chat').text, `${CHAT.join('')} More.`);
  assert.equal(rows.find((r) => r.intent === 'what_to_answer').text, WTA.join(''));
});

test('an Auto Answer streaming without a placeholder is parked by a spoken question, and both finish', () => {
  const events = [
    { intent: 'what_to_answer', token: 'Auto ' },
    { intent: 'what_to_answer', token: 'answer ' },
    { intent: 'chat', placeholder: true },
    { intent: 'chat', token: 'Chat ' },
    { intent: 'what_to_answer', token: 'continues.' },
    { intent: 'chat', token: 'answer.' },
    { intent: 'what_to_answer', done: true },
    { intent: 'chat', done: true },
  ];
  const rows = systemRows(simulateConcurrentStreams([], events));
  assert.deepEqual(rows.map((r) => [r.intent, r.text, r.isStreaming]), [
    ['what_to_answer', 'Auto answer continues.', false],
    ['chat', 'Chat answer.', false],
  ]);
});

test('a parked answer that never got a word is removed when it ends, not left empty', () => {
  const events = [
    { intent: 'chat', placeholder: true },
    { intent: 'what_to_answer', placeholder: true },
    { intent: 'what_to_answer', token: 'Answer.' },
    { intent: 'chat', done: true },
    { intent: 'what_to_answer', done: true },
  ];
  const rows = systemRows(simulateConcurrentStreams([], events));
  assert.deepEqual(rows.map((r) => [r.intent, r.text]), [['what_to_answer', 'Answer.']]);
});

test('a final text replaces what a parked stream had (a repaired answer)', () => {
  const events = [
    { intent: 'chat', placeholder: true },
    { intent: 'chat', token: 'draft' },
    { intent: 'what_to_answer', placeholder: true },
    { intent: 'chat', done: true, finalText: 'repaired' },
    { intent: 'what_to_answer', token: 'x' },
    { intent: 'what_to_answer', done: true },
  ];
  const rows = systemRows(simulateConcurrentStreams([], events));
  assert.equal(rows.find((r) => r.intent === 'chat').text, 'repaired');
});

test('a new answer of the same intent closes the parked one first', () => {
  const events = [
    { intent: 'what_to_answer', placeholder: true },
    { intent: 'what_to_answer', token: 'old' },
    { intent: 'chat', placeholder: true }, // parks the WTA
    { intent: 'what_to_answer', placeholder: true }, // a newer WTA: the parked one is sealed
    { intent: 'what_to_answer', token: 'new' },
    { intent: 'what_to_answer', done: true },
  ];
  const rows = systemRows(simulateConcurrentStreams([], events)).filter((r) => r.intent === 'what_to_answer');
  assert.deepEqual(rows.map((r) => [r.text, r.isStreaming]), [['old', false], ['new', false]]);
});

test('shouldParkDisplacedStream: only an open stream of another intent whose provider is still going', () => {
  const base = { activeMsgId: 'm1', activeIntent: 'chat', incomingIntent: 'what_to_answer', activeStreamDone: false };
  assert.equal(shouldParkDisplacedStream(base), true);
  assert.equal(shouldParkDisplacedStream({ ...base, activeStreamDone: true }), false);
  assert.equal(shouldParkDisplacedStream({ ...base, incomingIntent: 'chat' }), false);
  assert.equal(shouldParkDisplacedStream({ ...base, activeMsgId: null }), false);
  assert.equal(shouldParkDisplacedStream({ ...base, activeIntent: null }), false);
});

test('isParkedStreamToken / isParkedRowId', () => {
  const parked = new Map([['chat', { msgId: 'm1', text: '' }]]);
  assert.equal(isParkedStreamToken(parked, 'what_to_answer', 'chat'), true);
  assert.equal(isParkedStreamToken(parked, null, 'chat'), true);
  assert.equal(isParkedStreamToken(parked, 'chat', 'chat'), false);
  assert.equal(isParkedStreamToken(parked, 'chat', 'what_to_answer'), false);
  assert.equal(isParkedRowId(parked, 'm1'), true);
  assert.equal(isParkedRowId(parked, 'm2'), false);
  assert.equal(isParkedRowId(parked, null), false);
});

test('updateParkedStreamRow keeps the row streaming and never reopens a sealed row', () => {
  const rows = [{ id: 'a', role: 'system', text: 'x', isStreaming: true }];
  assert.deepEqual(updateParkedStreamRow(rows, 'a', 'xy'), [{ id: 'a', role: 'system', text: 'xy', isStreaming: true }]);
  const sealed = [{ id: 'a', role: 'system', text: 'done', isStreaming: false }];
  assert.equal(updateParkedStreamRow(sealed, 'a', 'late'), sealed);
});

test('finalizeParkedStreamRow seals with text, keeps partial text on empty final, drops an empty row', () => {
  const rows = [{ id: 'a', role: 'system', text: 'partial', isStreaming: true }];
  assert.deepEqual(finalizeParkedStreamRow(rows, 'a', 'full'), [{ id: 'a', role: 'system', text: 'full', isStreaming: false }]);
  assert.deepEqual(finalizeParkedStreamRow(rows, 'a', ''), [{ id: 'a', role: 'system', text: 'partial', isStreaming: false }]);
  assert.deepEqual(finalizeParkedStreamRow([{ id: 'a', role: 'system', text: '', isStreaming: true }], 'a', ''), []);
});

test('the placeholder reducer must keep a parked row open, or the parked answer freezes after its first word', () => {
  // Without the exception, What to Answer's placeholder sealed the chat row
  // it had just parked, and every later chat word was dropped by the sealed
  // row guard until the done: the lone "I" again.
  const frozen = systemRows(simulateConcurrentStreams([], customerSequence().filter((e) => !e.done), { keepParkedOpen: false }));
  assert.equal(frozen.find((r) => r.intent === 'chat').text, 'I');
  const live = systemRows(simulateConcurrentStreams([], customerSequence().filter((e) => !e.done)));
  const chat = live.find((r) => r.intent === 'chat');
  assert.equal(chat.text, CHAT.join(''));
  assert.equal(chat.isStreaming, true);
});

test('sealStreamingRowsExcept / parkedRowIds', () => {
  const rows = [
    { id: 'a', isStreaming: true },
    { id: 'b', isStreaming: true },
    { id: 'c', isStreaming: false },
  ];
  const keep = parkedRowIds(new Map([['chat', { msgId: 'b', text: '' }]]));
  assert.deepEqual(sealStreamingRowsExcept(rows, keep).map((r) => r.isStreaming), [false, true, false]);
  assert.deepEqual(sealStreamingRowsExcept(rows, null).map((r) => r.isStreaming), [false, false, false]);
});

test('a late chat done/error after the idle seal belongs to the sealed answer (review 2026-12-13)', async () => {
  const { idleSealedDoneMatches } = await import('../streamingTokenQueue.mjs');
  assert.equal(idleSealedDoneMatches(7, 7), true);
  assert.equal(idleSealedDoneMatches(7, 8), false, 'another stream is not the sealed one');
  assert.equal(idleSealedDoneMatches(null, 8), true, 'sealed before its id was known');
  assert.equal(idleSealedDoneMatches(7, undefined), true, 'an event without an id');
});
