/** Main refuses a request whose chat is longer than this (DIRECT_ASSIST_MAX_CONTEXT_FIELD_CHARS in ipcHandlers.ts). */
export const DIRECT_HISTORY_MAX_CHARS = 200_000;

/**
 * The chat turns that go with the next Direct Assist question: the newest 24,
 * without the oldest ones that no longer fit. After a few long pastes every
 * further question used to be refused (2026-12-25).
 */
export function directHistoryToSend(turns) {
  const kept = turns.slice(-24);
  let chars = kept.reduce((sum, turn) => sum + turn.content.length, 0);
  while (chars > DIRECT_HISTORY_MAX_CHARS) chars -= kept.shift().content.length;
  return kept;
}
