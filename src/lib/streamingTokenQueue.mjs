/**
 * Pure helpers for imperative streaming token coalescing.
 * Used by NativelyInterface queueToken — extracted for unit tests.
 */

import {
  finalizeStreamingByIntentMessages,
  prepareIntelligenceStreamPlaceholderMessages,
} from './overlayMessagePersistence.mjs';
import { shouldAcceptIntelligenceIpc } from './overlayIntelligenceGeneration.mjs';

/**
 * Whether an open stream is active (placeholder or mid-token), regardless of buffered text.
 */
export function hasActiveOpenStream(activeMsgId) {
  return activeMsgId != null;
}

/**
 * Whether an incoming token should flush the active stream before appending.
 * Flush only when a *different* intent arrives while a stream is already open.
 * Same-intent tokens must accumulate in one bubble.
 */
export function shouldFlushPreviousStream(activeIntent, incomingIntent, activeMsgId) {
  if (!hasActiveOpenStream(activeMsgId)) return false;
  if (activeIntent == null) return false;
  return activeIntent !== incomingIntent;
}

/**
 * Last in-flight system row for an intent (or any intent when intent is null).
 */
export function findOpenStreamingRowIndex(messages, intent) {
  if (!Array.isArray(messages)) return -1;
  return messages.findLastIndex(
    (m) =>
      m.role === 'system' &&
      m.isStreaming &&
      (intent == null || m.intent === intent),
  );
}

/**
 * Pick the message id for the next token: active ref, existing open row, or new id.
 */
export function resolveStreamingMessageId(messages, activeMsgId, intent, idFactory) {
  if (activeMsgId != null) return activeMsgId;
  const idx = findOpenStreamingRowIndex(messages, intent);
  if (idx !== -1) return messages[idx].id;
  return idFactory();
}

/**
 * Mount the first token on an existing placeholder row or append a new streaming row.
 */
export function applyFirstStreamingToken(messages, { id, token, intent }) {
  if (!Array.isArray(messages)) {
    return [{ id, role: 'system', text: token, intent, isStreaming: true }];
  }
  const idx = messages.findIndex((m) => m.id === id);
  if (idx !== -1) {
    const row = messages[idx];
    // Idempotency: if finalize already committed this row (race: finalize ran
    // before the deferred mount transition), the row's text equals the final
    // payload and isStreaming is false. Re-appending the same token would
    // double the visible text AND re-open the stream. Treat the late mount
    // as a no-op so the row stays finalized with its final text.
    if (row.isStreaming === false) {
      return messages;
    }
    const updated = [...messages];
    updated[idx] = {
      ...row,
      text: row.text ? row.text + token : token,
      intent,
      isStreaming: true,
    };
    return updated;
  }
  return [...messages, { id, role: 'system', text: token, intent, isStreaming: true }];
}

/**
 * Commit imperative streaming buffer text onto an existing row (stream end).
 */
export function commitStreamingFlush(messages, msgId, text) {
  if (!Array.isArray(messages) || !msgId || !text) return messages;
  const idx = messages.findLastIndex((m) => m.id === msgId);
  if (idx === -1) return messages;
  const updated = [...messages];
  updated[idx] = { ...updated[idx], text, isStreaming: false };
  return updated;
}

/**
 * Finalize an imperatively-rendered stream with exactly one React state commit.
 * Prefer authoritative finalText when present (repair / server post-processing),
 * otherwise preserve the visible buffered stream text.
 */
export function finalizeImperativeStreamMessages(
  messages,
  { msgId, intent, bufferedText, finalText },
) {
  if (!Array.isArray(messages) || !msgId) return messages;
  const text = finalText || bufferedText;
  if (!text) return messages;
  const idx = messages.findLastIndex((m) => m.id === msgId);
  if (idx === -1) {
    return [...messages, { id: msgId, role: 'system', text, intent, isStreaming: false }];
  }
  const updated = [...messages];
  updated[idx] = { ...updated[idx], text, intent: intent ?? updated[idx].intent, isStreaming: false };
  return updated;
}

/**
 * Simulate pre-wired placeholder streaming: activeMsgId set before tokens arrive,
 * tokens accumulate in a buffer only (no per-token setMessages), then flush at end.
 */
export function simulatePrewiredPlaceholderStream(
  messages,
  tokens,
  intent,
  placeholderId,
) {
  let textBuf = '';
  let rows = Array.isArray(messages) ? [...messages] : [];
  let activeMsgId = placeholderId;
  let activeIntent = intent;

  for (const token of tokens) {
    if (shouldFlushPreviousStream(activeIntent, intent, activeMsgId)) {
      rows = commitStreamingFlush(rows, activeMsgId, textBuf);
      textBuf = '';
      activeMsgId = null;
      activeIntent = null;
    }
    if (activeMsgId == null) {
      activeMsgId = resolveStreamingMessageId(rows, null, intent, () => placeholderId);
      activeIntent = intent;
    }
    textBuf += token;
    activeIntent = intent;
  }
  return commitStreamingFlush(rows, activeMsgId, textBuf);
}

/**
 * In-memory simulation of multi-token same-intent streaming (one row).
 * Returns message list after all tokens are applied.
 */
export function simulateSameIntentTokenStream(messages, tokens, intent, idFactory = () => 'stream-1') {
  let activeMsgId = null;
  let activeIntent = null;
  let rows = Array.isArray(messages) ? [...messages] : [];

  for (const token of tokens) {
    if (shouldFlushPreviousStream(activeIntent, intent, activeMsgId)) {
      activeMsgId = null;
      activeIntent = null;
    }
    activeIntent = intent;
    if (activeMsgId != null) {
      const idx = rows.findIndex((m) => m.id === activeMsgId);
      if (idx !== -1) {
        const updated = [...rows];
        updated[idx] = { ...updated[idx], text: updated[idx].text + token };
        rows = updated;
      }
      continue;
    }
    const id = resolveStreamingMessageId(rows, null, intent, idFactory);
    activeMsgId = id;
    rows = applyFirstStreamingToken(rows, { id, token, intent });
  }
  return rows;
}

/**
 * flushToken when streamingMsgIdRef is null (NativelyInterface ~1488-1492).
 * Buffered text is discarded; no commitStreamingFlush runs.
 */
export function discardStreamingBufferWhenNoMsgId(streamingText) {
  return streamingText != null && streamingText.length > 0 ? '' : streamingText ?? '';
}

/**
 * Models WTA batch+final with Fix 1 (placeholder pre-wired) and Fix 3 (finalize by id).
 * queueToken uses the mid-stream path (streamingMsgIdRef set), so no deferred
 * applyFirstStreamingToken runs after sync finalize.
 */
export function simulateDeferredFirstTokenVsSyncFinalize(
  messages,
  { intent, token, finalText, idFactory = () => 'stream-1' },
) {
  let rows = Array.isArray(messages) ? [...messages] : [];

  let streamingMsgId = null;
  if (rows.length === 0) {
    streamingMsgId = idFactory();
    rows = prepareIntelligenceStreamPlaceholderMessages(rows, intent, streamingMsgId);
  } else {
    const lastIdx = rows.findLastIndex((m) => m.role === 'system' && m.intent === intent);
    if (lastIdx !== -1) {
      streamingMsgId = rows[lastIdx].id;
      rows = rows.map((m, i) =>
        i === lastIdx ? { ...m, isStreaming: true, text: '' } : m,
      );
    } else {
      streamingMsgId = idFactory();
      rows = prepareIntelligenceStreamPlaceholderMessages(rows, intent, streamingMsgId);
    }
  }

  const idx = rows.findIndex((m) => m.id === streamingMsgId);
  if (idx !== -1) {
    const updated = [...rows];
    const row = updated[idx];
    updated[idx] = {
      ...row,
      text: row.text ? row.text + token : token,
      intent,
      isStreaming: true,
    };
    rows = updated;
  }

  return finalizeStreamingByIntentMessages(rows, intent, finalText, idFactory, streamingMsgId);
}

/**
 * Control path: placeholder pre-wired before tokens (Clarify/Recap pattern), then sync finalize.
 */
export function simulatePrewiredPlaceholderWithSyncFinalize(
  messages,
  { intent, tokens, finalText, placeholderId, idFactory = () => 'final-1' },
) {
  const afterStream = simulatePrewiredPlaceholderStream(
    messages,
    tokens,
    intent,
    placeholderId,
  );
  // Production mirrors this: NativelyInterface.finalizeStreamingByIntent captures
  // streamingMsgIdRef.current BEFORE calling flushToken (which clears the ref +
  // sets isStreaming=false on the row), then passes the captured id to
  // finalizeStreamingByIntentMessages so the byId path always wins.
  return finalizeStreamingByIntentMessages(afterStream, intent, finalText, idFactory, placeholderId);
}

/**
 * RC-F: a live answer that finishes after a manual submit opened a chat
 * placeholder. It never writes into the chat row: with words it gets its own,
 * without any the messages stay as they are.
 */
export function simulateLateWtaAfterChatPlaceholder(
  messages,
  { wtaAnswer, chatPlaceholderId, idFactory = () => 'late-wta' },
) {
  const hasActiveOpenStream = Array.isArray(messages)
    && messages.some((m) => m.isStreaming && m.id === chatPlaceholderId);
  if (
    !shouldAcceptIntelligenceIpc({
      eventIntent: 'what_to_answer',
      activeStreamIntent: 'chat',
      hasActiveOpenStream,
      hasText: Boolean(wtaAnswer),
    })
  ) {
    return messages;
  }
  return finalizeStreamingByIntentMessages(messages, 'what_to_answer', wtaAnswer, idFactory);
}

// ── Two answers streaming at once (2026-12-11) ──────────────────────────────
// The overlay paints ONE stream at a time (streamingMsgIdRef/TextRef/IntentRef
// in NativelyInterface). Two answers can still be in flight together: a spoken
// question sent with Stop, then What to Answer pressed two seconds later (a
// customer's dry run, 10 Dec 04:46:21 → 04:46:23 UTC). Each token of the one
// that was not painting took the slot back: shouldFlushPreviousStream sealed
// the other row and opened a new one, so the tokens alternated rows. Every
// fragment stood on its own line, a Mermaid block was scattered over a dozen
// rows (its card said "The diagram was cut off before it finished"), and a
// stray fence opened a code card around half a sentence.
//
// Now the stream that loses the slot is PARKED: its row stays open and keeps
// receiving its own tokens (painted through React, not the reveal ticker) until
// its own done, error or discard arrives. The stream that holds the slot is
// never interrupted by the other one's tokens.

/**
 * Whether the stream holding the slot must be parked (kept open in its own
 * row) because a stream of another intent is taking the slot. A stream whose
 * provider already finished (a deferred finalize is draining it) is not
 * parked: nothing more will arrive for it, and the existing flush commits it.
 */
export function shouldParkDisplacedStream({ activeMsgId, activeIntent, incomingIntent, activeStreamDone, parkSameIntent = false }) {
  if (activeMsgId == null || activeIntent == null) return false;
  // Same intent: parked only when asked (an overlay question answered while the
  // next one is asked, 2026-12-13, src/lib/parallelChatAnswers.mjs).
  if (activeIntent === incomingIntent && !parkSameIntent) return false;
  return !activeStreamDone;
}

/**
 * Whether a token belongs to a parked stream: one of that intent is parked and
 * the slot is not (or no longer) painting that intent.
 */
export function isParkedStreamToken(parked, activeIntent, incomingIntent) {
  if (!parked || typeof parked.has !== 'function') return false;
  return parked.has(incomingIntent) && activeIntent !== incomingIntent;
}

/** Whether a row belongs to a parked stream. */
export function isParkedRowId(parked, msgId) {
  if (!parked || msgId == null) return false;
  for (const p of parked.values()) if (p.msgId === msgId) return true;
  return false;
}

/**
 * Paint a parked stream's text so far onto its row. The row stays streaming,
 * so a diagram still being written shows as being drawn, not as cut off.
 * A row that was already sealed (a finalize won the race) is left alone.
 */
export function updateParkedStreamRow(messages, msgId, text) {
  if (!Array.isArray(messages) || !msgId) return messages;
  const idx = messages.findLastIndex((m) => m.id === msgId);
  if (idx === -1) return messages;
  const row = messages[idx];
  if (row.isStreaming === false) return messages;
  if (row.text === text) return messages;
  const updated = [...messages];
  updated[idx] = { ...row, text, isStreaming: true };
  return updated;
}

/**
 * End a parked stream's row: its final text, sealed. A row that never got a
 * word is removed rather than left as an empty answer.
 */
export function finalizeParkedStreamRow(messages, msgId, text) {
  if (!Array.isArray(messages) || !msgId) return messages;
  const idx = messages.findLastIndex((m) => m.id === msgId);
  if (idx === -1) return messages;
  const row = messages[idx];
  if (!text) {
    if (!row.text) return messages.filter((_, i) => i !== idx);
    const updated = [...messages];
    updated[idx] = { ...row, isStreaming: false };
    return updated;
  }
  const updated = [...messages];
  updated[idx] = { ...row, text, isStreaming: false };
  return updated;
}

/**
 * A late end of an idle-sealed parked stream (review 2026-12-13). The idle seal
 * removed the row if no word had arrived (finalizeParkedStreamRow), so a done
 * that then brings the final text had no row to land on and the answer was
 * lost. The row is finalized if it is still there, else added back with this
 * id at the end. `row` is the rest of the row to add (a failure, for example).
 */
export function finalizeOrRestoreParkedRow(messages, msgId, text, intent, row = {}) {
  if (!Array.isArray(messages) || !msgId) return messages;
  if (messages.some((m) => m.id === msgId)) {
    if (!row.failure) return finalizeParkedStreamRow(messages, msgId, text);
    return messages.map((m) => (m.id === msgId ? { ...m, ...(text ? { text } : {}), ...row, isStreaming: false } : m));
  }
  if (!text && !row.text) return messages;
  return [...messages, { id: msgId, role: 'system', intent, text: text || '', ...row, isStreaming: false }];
}

/**
 * Words of an idle-sealed parked stream arrived after all (review 2026-12-13):
 * its row is opened again (or added back, if the seal removed it as empty) with
 * the text it had, so the late words continue it instead of starting a second row.
 */
export function reopenParkedStreamRow(messages, msgId, text, intent) {
  if (!Array.isArray(messages) || !msgId) return messages;
  const idx = messages.findLastIndex((m) => m.id === msgId);
  if (idx === -1) return [...messages, { id: msgId, role: 'system', intent, text, isStreaming: true }];
  const updated = [...messages];
  updated[idx] = { ...messages[idx], text, isStreaming: true };
  return updated;
}

/**
 * The renderer's token routing with parking, as a pure model (used by tests;
 * NativelyInterface.queueToken does the same with refs). `events` is a list of
 * { intent, token } in arrival order, or { intent, done: true, finalText? }.
 * Returns the rows. Each stream starts in its own placeholder row when
 * `placeholders` lists its intent (an answer the user started), like
 * prepareIntelligenceStreamPlaceholder / the Answer-now chat placeholder.
 */
export function simulateConcurrentStreams(messages, events, { idFactory, keepParkedOpen = true } = {}) {
  let n = 0;
  const nextId = idFactory ?? (() => `row-${++n}`);
  let rows = Array.isArray(messages) ? [...messages] : [];
  const slot = { msgId: null, intent: null, text: '' };
  const parked = new Map();

  const park = (incomingIntent) => {
    if (!shouldParkDisplacedStream({
      activeMsgId: slot.msgId, activeIntent: slot.intent, incomingIntent, activeStreamDone: false,
    })) return false;
    parked.set(slot.intent, { msgId: slot.msgId, text: slot.text });
    rows = updateParkedStreamRow(rows, slot.msgId, slot.text);
    slot.msgId = null; slot.intent = null; slot.text = '';
    return true;
  };
  const sealParked = (intent, finalText) => {
    const p = parked.get(intent);
    if (!p) return false;
    parked.delete(intent);
    rows = finalizeParkedStreamRow(rows, p.msgId, finalText || p.text);
    return true;
  };

  for (const ev of events) {
    if (ev.placeholder) {
      sealParked(ev.intent);
      park(ev.intent);
      const id = nextId();
      slot.msgId = id; slot.intent = ev.intent; slot.text = '';
      // The real placeholder reducer: it seals open rows, except parked ones.
      rows = prepareIntelligenceStreamPlaceholderMessages(rows, ev.intent, id, keepParkedOpen ? parkedRowIds(parked) : null);
      continue;
    }
    if (ev.done) {
      if (slot.intent !== ev.intent && sealParked(ev.intent, ev.finalText)) continue;
      if (slot.intent === ev.intent) {
        rows = commitStreamingFlush(rows, slot.msgId, ev.finalText || slot.text);
        slot.msgId = null; slot.intent = null; slot.text = '';
      }
      continue;
    }
    const { intent, token } = ev;
    if (isParkedStreamToken(parked, slot.intent, intent)) {
      const p = parked.get(intent);
      p.text += token;
      rows = updateParkedStreamRow(rows, p.msgId, p.text);
      continue;
    }
    if (shouldFlushPreviousStream(slot.intent, intent, slot.msgId) && !park(intent)) {
      rows = commitStreamingFlush(rows, slot.msgId, slot.text);
      slot.msgId = null; slot.intent = null; slot.text = '';
    }
    if (slot.msgId == null) {
      const id = nextId();
      slot.msgId = id; slot.intent = intent; slot.text = token;
      rows = applyFirstStreamingToken(rows, { id, token, intent });
      continue;
    }
    slot.text += token;
    slot.intent = intent;
    rows = rows.map((m) => (m.id === slot.msgId ? { ...m, text: slot.text } : m));
  }
  return rows;
}

/**
 * Seal every streaming row except those of parked streams (`keepOpenIds`),
 * which are still receiving their own answer.
 */
export function sealStreamingRowsExcept(messages, keepOpenIds) {
  if (!Array.isArray(messages)) return messages;
  const seal = (m) => m.isStreaming && !(keepOpenIds && keepOpenIds.has(m.id));
  return messages.some(seal) ? messages.map((m) => (seal(m) ? { ...m, isStreaming: false } : m)) : messages;
}

/** The ids of parked streams' rows. */
export function parkedRowIds(parked) {
  const ids = new Set();
  if (parked) for (const p of parked.values()) ids.add(p.msgId);
  return ids;
}

/**
 * Does a chat done/error belong to the answer the idle timer sealed? Ids are
 * compared when both are known; an event without an id (older main) is taken
 * as that answer's, because the slot holds another intent and must not be
 * finalized by a chat event either way.
 * @param {number|null|undefined} sealedStreamId
 * @param {number|null|undefined} eventStreamId
 * @returns {boolean}
 */
export function idleSealedDoneMatches(sealedStreamId, eventStreamId) {
  if (typeof sealedStreamId === 'number' && typeof eventStreamId === 'number') return sealedStreamId === eventStreamId;
  return true;
}
