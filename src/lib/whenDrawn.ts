// Tells when what was just put on the page has been drawn once.
//
// The graphics process builds a small program for every new kind of shape,
// shadow, gradient or picture the first time it draws one, and nothing on the
// screen moves while it does. Electron has no store for them, so every start
// builds them again: 95 for the launcher on a Windows laptop, 735 ms, all of it
// inside the 620 ms the splash takes to leave (up to 568 ms without one new
// picture, 2026-12-28). So a page is drawn first, under a picture that stands
// still, and moves once that is done.
//
// Chromium holds back the page's next frames until the pictures of the last ones
// have been drawn, so quick frames for a while mean it has caught up (the first
// few are quick as well, before the drawing has begun). Frames stop in a covered
// window and stay slow on a busy PC: the cap is a timer, and nothing ever waits
// longer than that. Only a screen may ask for more (`busyCapMs`), and gets it only
// while frames are really standing still: the first start on a computer builds
// everything from nothing, 2.5 s for the launcher on an M4 (2026-12-28).

/** A frame that came this soon after the last one was not held back (60 Hz: 17 ms, 30 Hz: 33 ms). */
export const CALM_FRAME_MS = 40;
/** Nothing but such frames for this long: drawn. */
export const CALM_MS = 80;
/** Never wait longer than this, drawn or not. */
export const DRAWN_CAP_MS = 1200;
/** A frame this late means the graphics process stood still. A slow PC, or one without a graphics chip, comes evenly and sooner. */
export const STOPPED_FRAME_MS = 120;
/** For a screen as a whole: how long it may take while frames stand still. */
export const SCREEN_BUSY_CAP_MS = 4500;

export interface WhenDrawnOptions {
  /** The cap while frames stand still. Default: `capMs`. */
  busyCapMs?: number;
  calmMs?: number;
  /** Quiet frames count only once this is true: everything to be drawn has been put on the page. */
  shown?: () => boolean;
}

/** Calls `done` once, when the page has been drawn or after `capMs`. Returns a cancel. */
export function whenDrawn(done: () => void, capMs: number = DRAWN_CAP_MS, { busyCapMs = capMs, calmMs = CALM_MS, shown = () => true }: WhenDrawnOptions = {}): () => void {
  let last = 0, calmSince = 0, stops = 0, raf = 0, over = false;
  const stop = () => { over = true; clearTimeout(cap); cancelAnimationFrame(raf); };
  const finish = () => { if (over) return; stop(); done(); };
  let cap = setTimeout(() => {
    const standing = stops > 0 || (last > 0 && performance.now() - last >= STOPPED_FRAME_MS);
    if (standing && busyCapMs > capMs) cap = setTimeout(finish, busyCapMs - capMs);
    else finish();
  }, capMs);
  const frame = (now: number) => {
    if (over) return;
    if (!last || now - last > CALM_FRAME_MS || !shown()) calmSince = now;
    if (last && now - last >= STOPPED_FRAME_MS) stops++;
    last = now;
    // Built from nothing it comes in several pieces, with quick frames in between.
    if (now - calmSince >= (stops > 1 ? 2 * calmMs : calmMs)) finish();
    else raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return stop;
}
