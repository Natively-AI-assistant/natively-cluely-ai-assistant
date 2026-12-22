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
//     Only an answer of the request's own check counts: one from a background
//     check that was already running is held back (2026-12-21), see below.
//   - no answer before the fallback timeout: the same fallback, once.
//
// Whose answer is it? The updater says when a check starts (update-checking,
// checkStarted). A no-release answer before the request's check started
// comes from an earlier check, so it is only noted; it ends the request only
// if the request's own check call then returns without starting a check of
// its own (it joined that earlier check: electron-updater shares a check in
// progress), see checkFinished. A failed check call ends it at once.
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

  /** @type {{ at: number, onNoRelease?: () => void, timer: unknown, started: boolean, sawNoRelease: boolean } | null} */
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
    /**
     * The user asked for the update card; `onNoRelease` runs if no release
     * turns up. Returns the request, for checkFinished.
     */
    request(onNoRelease) {
      take();
      const p = { at: now(), onNoRelease, timer: null, started: false, sawNoRelease: false };
      pending = p;
      p.timer = setTimer(() => {
        if (pending !== p) return;
        pending = null;
        if (recent(p)) runFallback(p);
      }, fallbackMs);
      return p;
    },
    /** update-checking: a check started after the request, so its answer is the request's. */
    checkStarted() {
      if (pending) pending.started = true;
    },
    /**
     * The request's own check call answered (`ok` false: it failed). A failure
     * ends the request with its fallback. A call that returned without a check
     * of its own starting, after a no-release answer was held back, joined that
     * earlier check: its answer stands, so the request ends with its fallback.
     */
    checkFinished(req, ok) {
      if (!req || pending !== req) return;
      if (ok === false || (!req.started && req.sawNoRelease)) {
        const p = take();
        if (recent(p)) runFallback(p);
      }
    },
    /** The update card's host went away: the request ends, nothing runs. */
    cancel() {
      take();
    },
    /** update-available: true when the user asked for it recently. Ends the request. */
    available() {
      return recent(take());
    },
    /**
     * update-not-available or an update error: ends the request, running its
     * fallback if recent, when the request's check has started; before that it
     * belongs to an earlier check and is only noted (see checkFinished).
     */
    noRelease() {
      if (!pending) return;
      if (!pending.started) {
        pending.sawNoRelease = true;
        return;
      }
      const p = take();
      if (recent(p)) runFallback(p);
    },
  };
}
