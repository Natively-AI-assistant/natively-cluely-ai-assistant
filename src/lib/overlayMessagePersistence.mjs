/**
 * Pure overlay chat message updates (unit-tested).
 * Clarify and other intelligence streams must never wipe unrelated history.
 */

// Default id factory. Mirrors src/utils/messageId.ts genMessageId (which we
// cannot import directly: this file is .mjs and runs under Node's ESM in
// tests, where .ts resolution is not available). The counter is seeded with
// a random offset so HMR / test reloads cannot produce an id that collides
// with one still living in retained React state. The post-increment
// guarantees two calls in the same millisecond get distinct ids — closing
// the same collision window that `genMessageId` closes in the renderer.
//
// In production every caller in NativelyInterface.tsx passes an explicit
// `idFactory` that delegates to `genMessageId`. This default exists for
// (a) callers that forget and (b) test harnesses that don't need a custom
// factory. Either way, the default must NOT use bare `Date.now().toString()`
// because that lets `applyFirstStreamingToken`'s no-op-on-finalized-row
// branch silently drop the first token of a freshly-id'd stream that
// happens to collide with a just-finalized neighbor.
let _defaultIdCounter = Math.floor(Math.random() * 1_000_000);
const _defaultIdFactory = () => `${Date.now()}-${++_defaultIdCounter}`;

/**
 * Finalize or append a system row for a given intent without removing other messages.
 */
export function finalizeStreamingByIntentMessages(
  prev,
  intent,
  text,
  idFactory = _defaultIdFactory,
  streamingMsgId = null,
) {
  if (!Array.isArray(prev)) return [];
  if (streamingMsgId != null) {
    const byIdIdx = prev.findIndex((m) => m.id === streamingMsgId);
    if (byIdIdx !== -1) {
      const updated = [...prev];
      updated[byIdIdx] = { ...updated[byIdIdx], text, intent, isStreaming: false };
      return updated;
    }
    // Race: finalize landed before the streaming row mounted (token transition
    // still pending). Append USING the caller's streamingMsgId so the deferred
    // mount's applyFirstStreamingToken finds and updates this row in place
    // instead of creating a parallel duplicate. Idempotent commit by id.
    return [
      ...prev,
      {
        id: streamingMsgId,
        role: 'system',
        text,
        intent,
        isStreaming: false,
      },
    ];
  }
  // No streamingMsgId: only the *open* same-intent row (placeholder pattern).
  // Without isStreaming filter we would clobber a previously-finalized answer.
  const idx = prev.findLastIndex(
    (m) => m.role === 'system' && m.intent === intent && m.isStreaming,
  );
  if (idx !== -1) {
    const updated = [...prev];
    updated[idx] = { ...updated[idx], text, isStreaming: false };
    return updated;
  }
  return [
    ...prev,
    {
      id: idFactory(),
      role: 'system',
      text,
      intent,
      isStreaming: false,
    },
  ];
}

/**
 * Seal any in-flight streaming rows and mount an empty placeholder for the next stream.
 * `keepOpenIds` (2026-12-11): rows of parked streams, another answer still
 * arriving in its own row, which stay open (see streamingTokenQueue.mjs).
 */
export function prepareIntelligenceStreamPlaceholderMessages(
  prev,
  intent,
  placeholderId,
  keepOpenIds = null,
) {
  if (!Array.isArray(prev)) return [];
  const seal = (m) => m.isStreaming && !(keepOpenIds && keepOpenIds.has(m.id));
  const base = prev.some(seal)
    ? prev.map((m) => (seal(m) ? { ...m, isStreaming: false } : m))
    : prev;
  return [
    ...base,
    {
      id: placeholderId,
      role: 'system',
      text: '',
      intent,
      isStreaming: true,
    },
  ];
}

/** A row with nothing in it. (A coaching card keeps its content beside `text`.) */
const isEmptyRow = (m) => !m.text && !m.isNegotiationCoaching;

/**
 * Apply WTA null-invoke feedback to message rows (cooldown / empty answer path).
 * `extra` is merged into the feedback row (the overlay marks it as a note).
 * `rowId` is the row the press opened: the feedback goes there while it has no
 * words, and never into the open row of a press made since (Brainstorm opens
 * one of the same intent, 2026-12-24).
 */
export function applyWhatToAnswerNullFeedbackMessages(prev, feedback, idFactory = _defaultIdFactory, extra = {}, rowId = null) {
  if (!Array.isArray(prev)) {
    return [
      {
        id: idFactory(),
        role: 'system',
        intent: 'what_to_answer',
        text: feedback,
        isStreaming: false,
        ...extra,
      },
    ];
  }
  const openIdx = rowId != null
    ? prev.findIndex((m) => m.id === rowId && isEmptyRow(m))
    : prev.findLastIndex((m) => m.role === 'system' && m.intent === 'what_to_answer' && m.isStreaming);
  if (openIdx !== -1) {
    const updated = [...prev];
    updated[openIdx] = {
      ...updated[openIdx],
      text: feedback,
      isStreaming: false,
      ...extra,
    };
    return updated;
  }
  return [
    ...prev,
    {
      id: idFactory(),
      role: 'system',
      intent: 'what_to_answer',
      text: feedback,
      isStreaming: false,
      ...extra,
    },
  ];
}

/**
 * Discard an in-flight what-to-answer scaffold row that will never receive a
 * final answer (stream superseded / declined / errored). Removes the open
 * streaming `what_to_answer` row so the user is never left with a permanent
 * "Working on…" scaffold card. No-op if no such open row exists (idempotent —
 * safe to call alongside the manual-path null cleanup). Only removes a row that
 * is STILL streaming, so a previously-finalized answer is never deleted.
 */
export function discardStreamingByIntentMessages(prev, intent = 'what_to_answer') {
  if (!Array.isArray(prev)) return [];
  const openIdx = prev.findLastIndex(
    (m) => m.role === 'system' && m.intent === intent && m.isStreaming,
  );
  if (openIdx === -1) return prev;
  const updated = [...prev];
  updated.splice(openIdx, 1);
  return updated;
}

/**
 * Remove rows of one intent that were closed with no words in them.
 *
 * A quick action overtaken before its first word leaves one: the next action's
 * placeholder seals every open row (prepareIntelligenceStreamPlaceholderMessages),
 * and the overtaken action never fills it. It draws nothing, but it stays in
 * the list as an answer with no text. Only closed rows: an open row's words may
 * be on screen without being in `text` yet, and that case belongs to
 * discardStreamingByIntentMessages and its caller's own check.
 */
export function dropSealedEmptyByIntentMessages(prev, intent) {
  if (!Array.isArray(prev)) return [];
  const isSealedEmpty = (m) => m.role === 'system' && m.intent === intent && !m.isStreaming && !m.text;
  return prev.some(isSealedEmpty) ? prev.filter((m) => !isSealedEmpty(m)) : prev;
}

/** Remove one row, by id, when it has nothing in it. */
export function dropEmptyRowMessages(prev, rowId) {
  if (!Array.isArray(prev)) return [];
  return prev.some((m) => m.id === rowId && isEmptyRow(m)) ? prev.filter((m) => m.id !== rowId) : prev;
}

/** Stop: no row is being written any more. Rows with words are closed as they stand, the others go. */
export function closeOpenRowsMessages(prev) {
  if (!Array.isArray(prev)) return [];
  if (!prev.some((m) => m.isStreaming)) return prev;
  return prev.filter((m) => !m.isStreaming || !isEmptyRow(m)).map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m));
}
