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
// longer than that.

/** A frame that came this soon after the last one was not held back (60 Hz: 17 ms, 30 Hz: 33 ms). */
export const CALM_FRAME_MS = 40;
/** Nothing but such frames for this long: drawn. */
export const CALM_MS = 80;
/** Never wait longer than this, drawn or not. */
export const DRAWN_CAP_MS = 1200;

/** Calls `done` once, when the page has been drawn or after `capMs`. Returns a cancel. */
export function whenDrawn(done: () => void, capMs: number = DRAWN_CAP_MS): () => void {
  let last = 0, calmSince = 0, raf = 0, over = false;
  const stop = () => { over = true; clearTimeout(cap); cancelAnimationFrame(raf); };
  const finish = () => { if (over) return; stop(); done(); };
  const cap = setTimeout(finish, capMs);
  const frame = (now: number) => {
    if (over) return;
    if (!last || now - last > CALM_FRAME_MS) calmSince = now;
    last = now;
    if (now - calmSince >= CALM_MS) finish();
    else raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return stop;
}
