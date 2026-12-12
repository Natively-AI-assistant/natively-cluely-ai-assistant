/**
 * Pure pieces of the overlay chat's follow-the-bottom behaviour (unit-tested),
 * shared by every path that scrolls or interrupts the scroll container. The
 * state machine's arm/re-arm decision itself lives in scrollInterruptDecision.mjs.
 */

/**
 * What "auto-scroll is withheld" is keyed to while NOTHING is streaming.
 * Suppression is stored as a message id (or null = not suppressed), and the
 * streaming id is null between answers — arming with it stored null, which
 * reads as "not suppressed", so a scroll-up in a finished chat or during the
 * pre-token "Thinking…" phase armed nothing.
 */
export const IDLE_SUPPRESSION = '__idle__';

/** @param {string | null} streamingId @returns {string} */
export function suppressionKeyForArm(streamingId) {
  return streamingId ?? IDLE_SUPPRESSION;
}

/**
 * Suppressed from the moment a scroll-up arms it until something hands control
 * back: the user scrolls back to the bottom, clicks the jump-to-latest pill, or
 * starts an answer (a send, a quick action, the What to Answer hotkey), or the
 * chat is reset for a new meeting. A new stream on its own never lifts it, so
 * an answer the reader did not ask for (Auto Answer) leaves the view where it
 * is and raises the pill instead (#723).
 * @param {string | null} suppressedId
 */
export function isAutoScrollSuppressed(suppressedId) {
  return suppressedId !== null;
}

/**
 * True when scrollTop sits BELOW where our own last write left it. Every
 * programmatic write is followed by a resync of `lastScrollTop`, so anything
 * lower was moved by someone else — a held key, a global-shortcut kick, the
 * edge-strip wheel forward, a scrollbar drag — whether or not that channel
 * announced itself. The comparison is capped at the CURRENT max so the
 * browser's own clamp after the content shrank (scrollTop lowered to fit) is
 * not mistaken for the user.
 *
 * A frame where the viewport's own height changed is never judged: growing it
 * makes the browser clamp scrollTop down to fit, and content growing in the
 * same frames lifts `maxScroll` back above the clamped value, which is
 * indistinguishable from a real scroll-up by position alone.
 *
 * @param {{ scrollTop: number, lastScrollTop: number, maxScroll: number, tolerancePx?: number, viewportResized?: boolean }} input
 */
export function detectExternalUpwardScroll({ scrollTop, lastScrollTop, maxScroll, tolerancePx = 2, viewportResized = false }) {
  if (viewportResized) return false;
  return scrollTop < Math.min(lastScrollTop, maxScroll) - tolerancePx;
}

/**
 * Whether a wheel event is a genuine "scroll up to read" gesture on the chat
 * container: upward, mostly vertical, and there is actually somewhere above
 * to go. A horizontal swipe over a code block carries a small negative deltaY
 * that must not detach the chat, and neither should a wheel over a container
 * that has nothing to scroll.
 *
 * @param {{ deltaX: number, deltaY: number, scrollTop: number, scrollHeight: number, clientHeight: number }} input
 */
export function shouldArmFromWheel({ deltaX, deltaY, scrollTop, scrollHeight, clientHeight }) {
  if (!(deltaY < 0)) return false;
  if (Math.abs(deltaX) > Math.abs(deltaY)) return false;
  if (scrollHeight - clientHeight <= 1) return false;
  return scrollTop > 0;
}

/**
 * Whether there is anywhere above the current position to scroll to. Gates
 * every "the user scrolled up" arm that comes from an input path (wheel is
 * covered by shouldArmFromWheel), so a chat that fits its viewport is never
 * put into a held state it cannot leave by scrolling.
 *
 * @param {{ scrollTop: number, scrollHeight: number, clientHeight: number }} input
 */
export function canScrollUp({ scrollTop, scrollHeight, clientHeight }) {
  return scrollHeight - clientHeight > 1 && scrollTop > 0;
}

/**
 * True when a scroll event shows the browser clamping scrollTop down to the
 * bottom because the content got shorter, not the user scrolling: the position
 * fell below our last write and sits on the new bottom. Read in the scroll
 * event itself, the earliest moment the clamp is visible: by the time a rAF
 * check runs, new text may already have grown the content, and the clamped
 * position then looks exactly like a scroll-up (live repro 2026-12-13).
 * A real scroll-up always leaves the view above the bottom.
 *
 * @param {{ scrollTop: number, lastScrollTop: number, scrollHeight: number, clientHeight: number, tolerancePx?: number }} input
 */
export function isClampToBottom({ scrollTop, lastScrollTop, scrollHeight, clientHeight, tolerancePx = 2 }) {
  if (!(scrollTop < lastScrollTop)) return false;
  return scrollHeight - clientHeight - scrollTop <= tolerancePx;
}
