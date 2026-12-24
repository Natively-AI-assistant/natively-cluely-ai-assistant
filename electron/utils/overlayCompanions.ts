// The windows only a meeting needs: the model picker, the quick settings popup
// and the area-screenshot cropper.
//
// They used to be created at launch and sat hidden, a renderer process each,
// for as long as the app was open (about 100 MB together, 2026-12-24). The first
// two open only from the overlay, so they are created shortly after the overlay
// first comes up, one after another, so that three page loads do not land on
// the moment the meeting's audio starts. A click before that builds the window
// on the spot (WindowReadiness). Once created they stay, as before.
//
// Pure module: no electron import and no platform branch.

/** From the overlay coming up to the first window. */
export const COMPANIONS_DELAY_MS = 1500;
/** Between one window and the next. */
export const COMPANIONS_STEP_MS = 700;

export interface OverlayCompanionBuilders {
  /** Opened from the overlay itself, so not needed while a notepad meeting keeps it hidden. */
  popups: Array<() => void>;
  /** Area screenshots work on every surface. */
  cropper: () => void;
  quitting: () => boolean;
}

export class OverlayCompanions {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Array<() => void> = [];
  private popupsDone = false;
  private cropperDone = false;

  constructor(
    private readonly builders: OverlayCompanionBuilders,
    private readonly delayMs: number = COMPANIONS_DELAY_MS,
    private readonly stepMs: number = COMPANIONS_STEP_MS,
  ) {}

  /** The overlay came up; `hidden` for a notepad meeting. Repeat calls cost nothing. */
  public overlayComingUp(opts: { hidden?: boolean } = {}): void {
    if (!opts.hidden && !this.popupsDone) {
      this.popupsDone = true;
      this.queue.push(...this.builders.popups);
    }
    if (!this.cropperDone) {
      this.cropperDone = true;
      this.queue.push(this.builders.cropper);
    }
    if (this.queue.length && !this.timer) this.schedule(this.delayMs);
  }

  public dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
  }

  private schedule(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.builders.quitting()) { this.queue = []; return; }
      const build = this.queue.shift();
      try {
        build?.();
      } catch (e) {
        // Never a meeting's problem: the first open builds it instead.
        console.error('[OverlayCompanions] creating a window ahead of its first use failed:', e);
      }
      if (this.queue.length) this.schedule(this.stepMs);
    }, ms);
    this.timer.unref?.();
  }
}
