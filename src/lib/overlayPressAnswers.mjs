// Which of the overlay's buttons an answer of the engine belongs to (2026-12-25).
//
// The engine's answers come back by kind (a recap, a clarification, a
// refinement, ...), not by press. While a Direct Assist answer is written the
// overlay used to hide all of them, so a Recap asked for just before was cut
// or came back as a second card, and a button pressed meanwhile stayed on
// "Thinking" or showed nothing. An answer whose press is still running is one
// the user is waiting for, whatever else is being written; Stop, and a Direct
// question for the answers it replaces, take that back for the presses running
// at that moment (they are "muted").
//
// Platform-neutral: renderer data only, the same on macOS and Windows.

/**
 * The kind of answer a press is written under, or null when it has none of its
 * own. `actionKey` is the overlay's key of the press (tryBeginOverlayAction).
 */
export function answerKindOfPress(actionKey) {
  if (actionKey === 'answer_now') return null;
  if (actionKey === 'what_to_say') return 'what_to_answer';
  if (actionKey === 'live:sound_smart') return 'clarify';
  if (actionKey.startsWith('live:') || actionKey.startsWith('custom:')) return 'recap';
  if (actionKey.startsWith('follow_up:')) return actionKey.slice('follow_up:'.length);
  return actionKey;
}

/** Code hint and Brainstorm write on the live answer's channel, under these names. */
const NAMED_LIVE_ANSWERS = { 'Code Hint': 'code_hint', 'Brainstorming Approaches': 'brainstorm' };

/** Whether a press is one of those two. */
export const isNamedPress = (actionKey) => Object.values(NAMED_LIVE_ANSWERS).includes(actionKey);

/** The kind of press behind a live answer: null for What to answer and Auto Answer, which carry a run's id. */
export function kindOfNamedLiveAnswer({ question, generationId } = {}) {
  if (typeof generationId === 'number') return null;
  return Object.hasOwn(NAMED_LIVE_ANSWERS, question ?? '') ? NAMED_LIVE_ANSWERS[question] : null;
}

/**
 * Where a live answer is parked that a later What to answer, Code hint or Brainstorm is about
 * to take the place of: by the kind of press behind it, null for What to answer and Auto Answer.
 */
const OLDER_LIVE = 'what_to_answer:';
export const olderLiveKey = (kind) => `${OLDER_LIVE}${kind ?? 'run'}`;
export const isOlderLiveKey = (key) => key.startsWith(OLDER_LIVE);
/** The overlay's key of the press behind such an answer, or '' (an Auto Answer has none, and nor has another key). */
export const pressOfOlderLiveKey = (key) => (isOlderLiveKey(key) ? key.slice(OLDER_LIVE.length).replace(/^run$/, 'what_to_say') : '');

/** The presses an error of the engine (its `mode`) can be about. */
export function pressesOfErrorMode(mode, inFlight) {
  return [...inFlight].filter((key) => (mode === 'follow_up'
    ? key.startsWith('follow_up:')
    : answerKindOfPress(key) === (mode === 'what_to_say' ? 'what_to_answer' : mode)));
}

/** Whether what belongs to these presses is shown: yes when one is wanted, no when all are muted, `otherwise` when none is running. */
export function showsForPresses(presses, muted, otherwise) {
  if (presses.length === 0) return otherwise;
  return presses.some((key) => !muted.has(key));
}

/** Whether an answer of `kind` is shown; `otherwise` decides for one no press is waiting for. */
export function showsPressAnswer(kind, { inFlight, muted, otherwise }) {
  return showsForPresses([...inFlight].filter((key) => answerKindOfPress(key) === kind), muted, otherwise);
}

/**
 * Whether a button pressed after `actionKey` is being answered. The engine writes one
 * answer at a time, so a press that was still waiting for its page or its screenshot
 * gives way to it, as one that waits in main does (electron/services/pressStops.ts):
 * its own answer ended the later one in the middle. `inFlight` is in the order of the
 * presses, `waiting` holds those the engine has not been asked for yet.
 */
export function givesWayToLaterPress(actionKey, { inFlight, waiting, muted }) {
  const presses = [...inFlight];
  return presses.slice(presses.indexOf(actionKey) + 1)
    .some((key) => answerKindOfPress(key) !== null && !waiting.has(key) && !muted.has(key));
}
