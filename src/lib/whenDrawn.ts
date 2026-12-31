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
// few are quick as well, before the drawing has begun). That holds only for a page
// that changes with every frame: one that does not sends no pictures on, and gets its
// frames whatever the graphics process does. There the wait moves an unseen dot
// (`still`). Frames stop in a covered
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
/** For a screen as a whole, on a Mac: the calm after a standstill (`settleMs`). Its photos came 100 ms after everything else. */
export const SCREEN_SETTLE_MS = 250;
/**
 * The calm for a screen that is up already and has only been given another pose: the page
 * goes on for a few quick frames before the graphics process has got to it.
 */
export const SCREEN_POSE_CALM_MS = 120;
/** For a screen as a whole: how long it may take while frames stand still. */
export const SCREEN_BUSY_CAP_MS = 4500;

/** This many late frames in a row, none half as late again as another: the PC is slow, nothing is being built. */
const EVENLY_SLOW_FRAMES = 6;

export interface WhenDrawnOptions {
  /** The cap while frames stand still. Default: `capMs`. */
  busyCapMs?: number;
  calmMs?: number;
  /** How long frames must stay quick after a standstill. Pictures are decoded on the side and drawn last, with programs of their own. */
  settleMs?: number;
  /** Nothing on the page changes while it is drawn: the wait changes something itself (`heartbeat`). */
  still?: boolean;
  /** Do not wait for quick frames on a PC that has none: somebody has clicked. */
  evenlySlow?: boolean;
  /** Quiet frames count only once this is true: everything to be drawn has been put on the page. */
  shown?: () => boolean;
}

/** One pixel, too faint to be seen, that moves with every frame. */
function heartbeat() {
  const dot = document.createElement('div');
  dot.setAttribute('aria-hidden', 'true');
  dot.style.cssText = 'position: fixed; left: 0; top: 0; width: 1px; height: 1px; background: #000; opacity: 0.001; will-change: transform; pointer-events: none; z-index: 2147483647';
  document.body.append(dot);
  let aside = false;
  return {
    next() { aside = !aside; dot.style.transform = aside ? 'translateX(1px)' : 'none'; },
    stop() { dot.remove(); },
  };
}

/** Calls `done` once, when the page has been drawn (true) or after `capMs` (false). Returns a cancel. */
export function whenDrawn(done: (drawn: boolean) => void, capMs: number = DRAWN_CAP_MS, { busyCapMs = capMs, calmMs = CALM_MS, settleMs = 0, still = false, evenlySlow = false, shown = () => true }: WhenDrawnOptions = {}): () => void {
  const began = performance.now();
  let last = 0, calmSince = 0, stops = 0, raf = 0, over = false;
  let late: number[] = [];
  const beat = still ? heartbeat() : null;
  const stop = () => { over = true; clearTimeout(cap); cancelAnimationFrame(raf); beat?.stop(); };
  const finish = (drawn: boolean) => { if (over) return; stop(); done(drawn); };
  let cap = setTimeout(() => {
    // No frame at all since the start: either it has been building all the time, or the
    // window is covered, and then nobody sees how long this takes.
    const standing = stops > 0 || performance.now() - (last || began) >= STOPPED_FRAME_MS;
    if (standing && busyCapMs > capMs) cap = setTimeout(finish, busyCapMs - capMs, false);
    else finish(false);
  }, capMs);
  const frame = (now: number) => {
    if (over) return;
    beat?.next();
    if (!last || now - last > CALM_FRAME_MS || !shown()) calmSince = now;
    const took = now - (last || now);
    if (now - (last || began) >= STOPPED_FRAME_MS) stops++;
    last = now;
    late = took > CALM_FRAME_MS && took < STOPPED_FRAME_MS ? [...late, took].slice(-EVENLY_SLOW_FRAMES) : [];
    if (evenlySlow && late.length === EVENLY_SLOW_FRAMES && Math.max(...late) < 1.5 * Math.min(...late)) { finish(false); return; }
    // Built from nothing it comes in several pieces, with quick frames in between.
    if (now - calmSince >= Math.max(stops > 1 ? 2 * calmMs : calmMs, stops > 0 ? settleMs : 0)) finish(true);
    else raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return stop;
}
