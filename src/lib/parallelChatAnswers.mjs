// Overlay questions answered at once (2026-12-13).
//
// A question asked in the overlay (typed or spoken) while an earlier one is
// still being answered no longer stops it. Main keeps every such stream live
// (electron/services/chatStreamRegistry.ts, up to MAX_PARALLEL_CHAT_ANSWERS)
// and names each one's card in `gemini-stream-started` ({ streamId,
// clientRequestId }). The overlay ties the stream to that card: the newest
// question paints in the slot, the earlier ones are parked under
// `chat:<card id>` and keep receiving their own words, done and error.
//
// Platform-neutral: renderer data only, the same on macOS and Windows.

/** Must equal MAX_PARALLEL_CHAT_ANSWERS in electron/services/chatStreamRegistry.ts. */
export const MAX_PARALLEL_CHAT_ANSWERS = 3;

/** The parked-stream key of an overlay question's card. */
export function boundChatKey(msgId) {
  return `chat:${msgId}`;
}

/** Whether a parked-stream key is an overlay question's card (not the legacy 'chat' slot key). */
export function isBoundChatKey(key) {
  return typeof key === 'string' && key.startsWith('chat:');
}

/**
 * Where a desktop chat event (token, done or error) of `streamId` goes:
 *   unbound  no overlay card is tied to it (a phone turn, the launcher): the existing guards decide
 *   slot     the newest question, painting in the slot
 *   parked   an earlier question still arriving: its own card
 *   sealed   an earlier question whose card the idle timer closed: the card is reopened
 */
export function routeBoundChatEvent({ streamId, rowByStream, slotMsgId, slotIntent, parked }) {
  if (typeof streamId !== 'number' || !rowByStream) return { kind: 'unbound' };
  const msgId = rowByStream.get(streamId);
  if (typeof msgId !== 'string') return { kind: 'unbound' };
  if (slotIntent === 'chat' && slotMsgId === msgId) return { kind: 'slot', msgId };
  const key = boundChatKey(msgId);
  if (parked && typeof parked.has === 'function' && parked.has(key)) return { kind: 'parked', msgId, key };
  return { kind: 'sealed', msgId, key };
}

/**
 * The cards of the earlier answers main stopped for a new question (past
 * MAX_PARALLEL_CHAT_ANSWERS, named in its `gemini-stream-started`). Main
 * decides, so the overlay closes exactly the streams main stopped.
 */
export function cardsOfStoppedStreams(stoppedStreamIds, rowByStream) {
  if (!Array.isArray(stoppedStreamIds) || !rowByStream) return [];
  const cards = [];
  for (const id of stoppedStreamIds) {
    const msgId = typeof id === 'number' ? rowByStream.get(id) : undefined;
    if (typeof msgId === 'string') cards.push(msgId);
  }
  return cards;
}

/**
 * Whether a `gemini-stream-started` names the newest question (it then moves
 * the stale floor and ends the wait) or an earlier one whose id arrived late
 * (it only ties that stream to its card).
 */
export function startedIsNewestQuestion(clientRequestId, newestRowId) {
  if (typeof clientRequestId !== 'string') return true;
  return clientRequestId === newestRowId;
}
