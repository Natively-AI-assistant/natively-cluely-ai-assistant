/**
 * Guards for intelligence IPC events vs active overlay stream state (RC-F).
 */

/**
 * Whether a finished answer may change the message rows. A live answer without
 * words does not while a chat answer is open: there is nothing to add, and it
 * is not the chat answer's end. One with words gets a card of its own: an Auto
 * Answer or a Code hint that came in one piece was lost while a typed question
 * was being answered (2026-12-25).
 */
export function shouldAcceptIntelligenceIpc({
  eventIntent,
  activeStreamIntent,
  hasActiveOpenStream,
  hasText = false,
}) {
  if (
    eventIntent === 'what_to_answer' &&
    !hasText &&
    hasActiveOpenStream &&
    activeStreamIntent === 'chat'
  ) {
    return false;
  }
  return true;
}
