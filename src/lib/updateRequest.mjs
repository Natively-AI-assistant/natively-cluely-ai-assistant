// src/lib/updateRequest.mjs
//
// A request for the update card from something the user pressed (a server
// notice's "Update" button, 2026-12-20). The request is answered by the
// update check it starts:
//
//   - update-available within the window: "asked for", so the card opens past
//     a recent close (UpdateBanner). Once only.
//   - update-not-available or an error: the request ends and its fallback runs
//     (the host opens Settings > About), so the press always shows something.
//   - no answer before the fallback timeout: the same fallback, once.
//
// A request older than the window is never honoured, even if a throttled
// timer never fired, so an automatic update-available days later keeps every
// gate. Pure apart from the injected clock and timers; no platform branches.

export const UPDATE_REQUEST_WINDOW_MS = 120_000;
export const UPDATE_REQUEST_FALLBACK_MS = 20_000;

/**
 * @param {{ now?: () => number, setTimer?: (fn: () => void, ms: number) => unknown, clearTimer?: (id: unknown) => void, windowMs?: number, fallbackMs?: number }} [opts]
 */
export function createUpdateRequestLatch(opts = {}) {
  const now = opts.now ?? (() => Date.now());
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((id) => clearTimeout(/** @type {any} */ (id)));
  const windowMs = opts.windowMs ?? UPDATE_REQUEST_WINDOW_MS;
  const fallbackMs = opts.fallbackMs ?? UPDATE_REQUEST_FALLBACK_MS;

  /** @type {{ at: number, onNoRelease?: () => void, timer: unknown } | null} */
  let pending = null;

  const take = () => {
    const p = pending;
    pending = null;
    if (p && p.timer !== null) clearTimer(p.timer);
    return p;
  };
  const recent = (p) => !!p && now() - p.at <= windowMs;
  const runFallback = (p) => { try { p.onNoRelease?.(); } catch { /* the caller's problem, not the updater's */ } };

  return {
    /** The user asked for the update card; `onNoRelease` runs if no release turns up. */
    request(onNoRelease) {
      take();
      const p = { at: now(), onNoRelease, timer: null };
      pending = p;
      p.timer = setTimer(() => {
        if (pending !== p) return;
        pending = null;
        if (recent(p)) runFallback(p);
      }, fallbackMs);
    },
    /** update-available: true when the user asked for it recently. Ends the request. */
    available() {
      return recent(take());
    },
    /** update-not-available or an update error: ends the request, running its fallback if recent. */
    noRelease() {
      const p = take();
      if (recent(p)) runFallback(p);
    },
  };
}
