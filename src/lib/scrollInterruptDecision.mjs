/**
 * Pure decision logic for the chat auto-scroll interrupt state machine
 * (unit-tested). Extracted from NativelyInterface.tsx's handleScrollInterrupt
 * after this exact branching was wrong three separate times across three
 * separate commits (dead-zone ordering, then a wheel-nudge self-disarm) and
 * each regression was only caught by live manual repro — this table-tested
 * predicate is the regression guard for the next time this code moves.
 */

/**
 * @param {{
 *   delta: number,
 *   distanceFromBottom: number,
 *   alreadySuppressed: boolean,
 *   transitionInFlight: boolean,
 *   viewportResized?: boolean,
 *   rearmDistanceThresholdPx?: number,
 * }} input
 * @returns {'arm' | 're-arm' | 'none'}
 */
export function decideScrollInterrupt({
  delta,
  distanceFromBottom,
  alreadySuppressed,
  transitionInFlight,
  viewportResized = false,
  rearmDistanceThresholdPx = 28,
  clampTolerancePx = 2,
}) {
  // An upward move that lands ON the bottom is the browser clamping scrollTop
  // after the content got shorter (a diagram's source swapped for its drawing,
  // an earlier answer re-rendering while a newer one streams below it). A real
  // scroll-up always leaves the view above the bottom. Treating the clamp as
  // the user stopped the overlay following the newest question (2026-12-13).
  if (delta < 0 && distanceFromBottom <= clampTolerancePx) return 'none';

  // Fresh upward scroll: arm suppression. Gated on !alreadySuppressed so a
  // self-inflicted native scrollTop clamp (browser correcting for a growing
  // clientHeight mid-transition) can't re-snapshot the headroom baseline on
  // every frame — see the caller's comment for the full mechanism.
  // A viewport that just changed height makes the browser clamp scrollTop by
  // itself, which reads as delta < 0 but is not the user.
  if (delta < 0 && !alreadySuppressed && !viewportResized) return 'arm';

  // Re-arm requires BOTH net downward motion (delta > 0) and proximity to
  // bottom. Distance alone isn't enough: a tiny upward nudge still leaves
  // distanceFromBottom under the threshold, and without the direction check
  // that same nudge's own resulting scroll event would immediately clear the
  // suppression it just armed. Also gated off while a width/height
  // transition is in flight, since the browser's own scrollTop clamp during
  // a growing clientHeight is indistinguishable from a real user re-arm by
  // geometry alone.
  if (delta > 0 && distanceFromBottom <= rearmDistanceThresholdPx && !transitionInFlight) {
    return 're-arm';
  }

  return 'none';
}
