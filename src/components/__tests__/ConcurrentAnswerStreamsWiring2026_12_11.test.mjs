// Wiring for parked streams (2026-12-11): two answers in flight at once keep
// one row each. The routing itself is tested in
// src/lib/__tests__/ConcurrentAnswerStreams2026_12_11.test.mjs; these checks
// pin the places NativelyInterface must use it, in the order that matters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const code = readFileSync(path.join(here, '..', 'NativelyInterface.tsx'), 'utf8');

function between(start, end) {
  const i = code.indexOf(start);
  assert.ok(i >= 0, `missing: ${start}`);
  const j = code.indexOf(end, i + start.length);
  assert.ok(j > i, `missing after ${start}: ${end}`);
  return code.slice(i, j);
}

test('a token of a parked stream goes to its own row before anything else in queueToken', () => {
  const queue = between('const queueToken = useCallback(', 'const registerStreamingNode');
  const route = queue.indexOf('isParkedStreamToken(parkedStreamsRef.current, streamingIntentRef.current, intent)');
  assert.ok(route > 0);
  assert.ok(route < queue.indexOf('shouldFlushPreviousStream('), 'parked routing must precede the intent-change flush');
  assert.ok(route < queue.indexOf('streamingTextRef.current += token'));
});

test('an intent change parks a stream still arriving instead of sealing it', () => {
  const queue = between('const queueToken = useCallback(', 'const registerStreamingNode');
  assert.match(queue, /shouldFlushPreviousStream\([\s\S]*?\)\s*&& !parkActiveStream\(intent\)/);
});

test('an answer the user starts parks the one still arriving before taking the slot', () => {
  const placeholder = between('const prepareIntelligenceStreamPlaceholder = useCallback(', 'const discardEmptyPlaceholder');
  assert.ok(placeholder.indexOf('parkActiveStream(intent)') < placeholder.indexOf('flushToken()'));
  assert.ok(placeholder.indexOf('sealParkedStream(intent)') < placeholder.indexOf('parkActiveStream(intent)'));

  const answerNow = between('const handleAnswerNow = async () => {', 'setIsProcessing(true);');
  const placeholderAt = answerNow.indexOf("streamingIntentRef.current = 'chat'");
  // Since 2026-12-13 through parkChatForNewQuestion (parkActiveStream('chat', { sameIntent: true })).
  assert.ok(answerNow.indexOf('parkChatForNewQuestion()') > 0);
  assert.ok(answerNow.indexOf('parkChatForNewQuestion()') < placeholderAt);
  assert.match(code, /const parkChatForNewQuestion = useCallback\(\(\) => \{\n\s+parkActiveStream\('chat', \{ sameIntent: true \}\);/);
});

test('a parked chat answer ends in its own row before the done handler reads the slot', () => {
  const done = between('window.electronAPI.onGeminiStreamDone((data) => {', 'const pendingTextSnapshot = streamingTextRef.current;');
  assert.match(done, /parkedStreamsRef\.current\.has\('chat'\)[\s\S]*sealParkedStream\('chat', data\?\.finalText\)[\s\S]*return;/);
});

test('a parked chat answer that fails is marked in its own row, and the painting answer is not flushed', () => {
  const error = between('window.electronAPI.onGeminiStreamError((error', 'setMessages((prev) => {');
  const parked = error.indexOf("sealParkedStream('chat', null, failedLine(error))");
  assert.ok(parked > 0);
  assert.ok(parked < error.indexOf('flushToken();'));
});

test('a parked live answer ends, or is discarded, in its own row', () => {
  const finalize = between('const finalizeStreamingByIntent = useCallback(', 'const pinAnswerPanel = useCallback(');
  assert.ok(finalize.indexOf('sealParkedStream(intent, text)') < finalize.indexOf('shouldAcceptIntelligenceIpc('));
  assert.ok(finalize.indexOf('parkActiveStream(intent);') < finalize.lastIndexOf('flushToken();'));

  const discard = between('window.electronAPI.onIntelligenceSuggestedAnswerDiscard?.((data) => {', 'discardStreamingByIntentMessages(prev, ');
  assert.ok(discard.indexOf("dropParkedStream('what_to_answer')") < discard.indexOf('streamingMsgIdRef.current = null'));
});

test('a newer stream of the same kind ends the parked one instead of merging into its row', () => {
  const chatToken = between('window.electronAPI.onGeminiStreamToken((token, meta) => {', "queueToken('chat', token);");
  assert.match(chatToken, /parkedChat\.streamId !== meta\.streamId\) sealParkedStream\('chat'\)/);
  const batch = between('window.electronAPI.onIntelligenceTokenBatch((data) => {', "} else if (kind === 'refined_answer') {");
  // One rule for its words and for an answer in one piece (OverlayAnswersSideBySide2026_12_25.test.mjs runs it).
  assert.ok(batch.indexOf('makeRoomForLiveAnswer(') > 0 && batch.indexOf('makeRoomForLiveAnswer(') < batch.indexOf("queueToken('what_to_answer'"));
  assert.match(between('const makeRoomForLiveAnswer = (', '\n    };'), /parked\.streamId !== generationId\) sealParkedStream\('what_to_answer'\)/);
});

test('Stop and a new meeting leave no parked stream behind', () => {
  const cancel = between('const cancelActiveChatStream = useCallback(() => {', 'const resetChatState = useCallback(');
  assert.ok(cancel.indexOf('sealAllParkedStreams()') < cancel.indexOf('flushToken();'));
  const reset = between('window.electronAPI.onSessionReset((payload) => {', 'eagerCodeExpansionHoldRef.current = false;');
  assert.match(reset, /clearParkedStreamsRef\.current\(\)/);
});

test('a parked row renders through the finished-answer renderer, not the raw streaming text', () => {
  assert.match(code, /if \(msg\.isStreaming && msg\.role === 'system' && !msg\.isNegotiationCoaching && !isActiveReactCodeStream && !isParkedRow\)/);
});

test('every way to take the slot keeps a parked row open or ends it (advisor review, 2026-12-11)', () => {
  // The placeholder reducers seal open rows except parked ones.
  assert.match(code, /prepareIntelligenceStreamPlaceholderMessages\(prev, intent, placeholderId, parkedRowIds\(parkedStreamsRef\.current\)\)/);
  assert.match(code, /prepareIntelligenceStreamPlaceholderMessages\(prev, intent, msgId, parkedRowIds\(parkedStreamsRef\.current\)\)/);
  assert.match(code, /sealStreamingRowsExcept\(prev, parkedRowIds\(parkedStreamsRef\.current\)\)/);
  assert.doesNotMatch(code, /prev\.map\(\(m\) => \(m\.isStreaming \? \{ \.\.\.m, isStreaming: false \} : m\)\)/);

  // Direct Assist silences every legacy stream no press is waiting for, so those end first
  // (the others go on in their cards: OverlayAnswersSideBySide2026_12_25.test.mjs).
  const direct = between('const beginDirectAssist = useCallback(', 'const requestId = createDirectAssistRequestId();');
  const sealed = direct.search(/for \(const kind of \[\.\.\.parkedStreamsRef\.current\.keys\(\)\]\) \{\s*if \(kind === 'what_to_answer' \|\| !showsAnswerOf\(kind, false\)\) sealParkedStream\(kind\);\s*\}/);
  assert.ok(direct.indexOf("parkActiveStream('chat');") >= 0 && direct.indexOf("parkActiveStream('chat');") < sealed && sealed < direct.indexOf('flushToken();'));

  // A coaching card replacing a parked What to Answer takes over its row.
  const coaching = between('window.electronAPI.onIntelligenceNegotiationCoaching((data) => {', 'const coaching = data.payload;');
  assert.ok(coaching.indexOf("parkedRowIdFor('what_to_answer')") < coaching.indexOf('flushToken();'));

  // A quick action that fails while parked closes or removes its own row.
  const discard = between('const discardEmptyPlaceholder = useCallback((intent: string, rowId?: string) => {', 'const displayMessages = useMemo(');
  assert.ok(discard.indexOf('dropParkedStream(intent)') < discard.indexOf('dropSealedEmptyByIntentMessages'));
});

test('a parked stream always ends: an idle parked stream is sealed', () => {
  const block = between('const PARKED_STREAM_IDLE_MS = ', 'const parkActiveStream = useCallback(');
  assert.match(block, /setTimeout\(\(\) => \{[\s\S]*sealParkedStream\(intent\)[\s\S]*\}, parked\.text \? PARKED_STREAM_IDLE_MS : PARKED_FIRST_WORD_MS\)/);
  const append = between('const appendParkedToken = useCallback(', 'const dropParkedStream = useCallback(');
  assert.match(append, /touchParked\(intent, parked\)/);
});

test('no effect copies messages into other state (it looped: "Maximum update depth exceeded", 2026-12-12)', () => {
  // While a parked row streamed and a deferred (transition) row update was
  // pending, every commit re-ran the [messages] effect, its setState forced
  // another render, and the hotkey answer's row was lost in 5 of 18 runs.
  assert.doesNotMatch(code, /setConversationContext\b/);
  const effects = code.match(/use(?:Layout)?Effect\(\(\) => \{[^]*?\n  \}, \[messages\]\);/g) || [];
  for (const e of effects) {
    assert.doesNotMatch(e, /\bset(?!Timeout|Interval)[A-Z]\w*\(build\w*\(messages\)\)/, e.slice(0, 200));
  }
});

test('a second spoken question keeps the earlier answer going in its own card, as typed send does (2026-12-13)', () => {
  const voice = between("The answer still arriving for an earlier overlay question keeps going", "const placeholderId = genMessageId();");
  assert.match(voice, /sealParkedStream\('chat'\);\s*parkChatForNewQuestion\(\);[\s\S]*flushToken\(\);/);
});

test('an idle-sealed chat answer keeps its late done/error away from the slot (review 2026-12-13)', () => {
  const idle = between('const touchParked = useCallback(', 'const parkActiveStream = useCallback(');
  assert.match(idle, /if \(intent === 'chat'\) idleSealedChatRef\.current = \{ msgId: parked\.msgId/);
  const done = between('// …or it was parked and then sealed by the idle timer', '// finalText is set ONLY when');
  assert.match(done, /idleSealedDoneMatches\(idleSealed\.streamId, data\?\.streamId\)/);
  // Review 2 (2026-12-13): the row comes back if the idle seal removed it as empty.
  assert.match(done, /finalizeOrRestoreParkedRow\(prev, idleSealed\.msgId/);
  assert.match(done, /return;/);
  assert.match(code, /const idleSealedErr = idleSealedChatRef\.current;[\s\S]{0,300}idleSealedDoneMatches\(idleSealedErr\.streamId, meta\?\.streamId\)/);
  assert.match(code, /if \(incomingIntent === 'chat'\) idleSealedChatRef\.current = null;/);
});
