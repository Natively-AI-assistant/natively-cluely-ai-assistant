// When may a window that was just created be shown?
//
// The quick settings popup, the model picker and the cropper are created when
// a meeting's overlay comes up, or on their first use, not at launch
// (2026-12-24). So a user can now ask for one that is still loading. Shown too
// early it is an empty rectangle, and on macOS it has not been given its panel
// attributes yet (applyStealthToWindow runs on 'ready-to-show'), so the show
// would take focus from the meeting app.
//
// Ready = painted once AND the page said it is up (its first size report, or
// the cropper's 'cropper-ready'). A page that loaded and painted but never
// reports is shown anyway after a moment: late is better than never. A page
// that did NOT load paints as well (an empty one), so that wait starts only
// once the load has finished.
//
// Pure module: no electron import and no platform branch, so macOS and Windows
// run the same code.

/** How long a page that has loaded and painted, but says nothing, is still waited for. */
export const PAGE_READY_FALLBACK_MS = 1500;

export class WindowReadiness {
  private painted = false;
  private loaded = false;
  private pageReady = false;
  private disposed = false;
  private pending: (() => void) | null = null;
  private fallback: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly fallbackMs: number = PAGE_READY_FALLBACK_MS) {}

  public get isReady(): boolean {
    return !this.disposed && this.painted && this.pageReady;
  }

  /** Somebody asked for the window and it is still loading. */
  public get isPending(): boolean {
    return this.pending !== null;
  }

  /** 'ready-to-show' fired and the platform attributes are applied. */
  public markPainted(): void {
    if (this.disposed || this.painted) return;
    this.painted = true;
    this.startFallback();
    this.settle();
  }

  /** The page's load finished (loadURL resolved). */
  public markLoaded(): void {
    if (this.disposed || this.loaded) return;
    this.loaded = true;
    this.startFallback();
  }

  /** The page is up. Pages report more than once; only the first counts. */
  public markPageReady(): void {
    if (this.disposed || this.pageReady) return;
    this.pageReady = true;
    this.clearFallback();
    this.settle();
  }

  /** Runs `show` now if the window is ready, else once it is. A later ask replaces an earlier one. */
  public whenReady(show: () => void): void {
    if (this.disposed) return;
    this.pending = show;
    this.settle();
  }

  /** The user changed their mind while it was loading. True when there was something to cancel. */
  public cancelPending(): boolean {
    const had = this.pending !== null;
    this.pending = null;
    return had;
  }

  /** The window is gone. */
  public dispose(): void {
    this.disposed = true;
    this.pending = null;
    this.clearFallback();
  }

  private settle(): void {
    if (!this.isReady || !this.pending) return;
    const show = this.pending;
    this.pending = null;
    show();
  }

  private startFallback(): void {
    if (this.fallback || this.pageReady || !this.painted || !this.loaded) return;
    this.fallback = setTimeout(() => this.markPageReady(), this.fallbackMs);
  }

  private clearFallback(): void {
    if (this.fallback) clearTimeout(this.fallback);
    this.fallback = null;
  }
}
