// When the pages of the overlay, its pill and its button are loaded.
//
// None of them is on screen before a meeting. They used to load with the
// launcher, and what they are drawn with was built in the graphics process while
// the launcher's intro played: every movement on the screen waits for that. On
// the first start on a computer it took two seconds, and one of the intro's
// first 60 frames was shown (M4, 2026-12-28, 3.3.3 the same).
//
// The windows are created as before; only their pages wait until the launcher
// stands, or load at once when a meeting needs them earlier.
//
// Pure module: no electron import and no platform branch.

/** Between one page and the next. */
export const OVERLAY_PAGE_STEP_MS = 250;
/** A launcher that never says it stands does not keep them back longer than this. */
export const OVERLAY_PAGES_CAP_MS = 15_000;

/** A meeting does not wait longer than this for the overlay's page. */
export const OVERLAY_LISTENS_CAP_MS = 1500;

export class OverlayPageLoads {
  private queue: Array<() => void> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private state: 'waiting' | 'open' | 'over' = 'waiting';
  private heard: () => void = () => {};
  private readonly listening = new Promise<void>((done) => { this.heard = done; });

  constructor(
    private readonly stepMs: number = OVERLAY_PAGE_STEP_MS,
    capMs: number = OVERLAY_PAGES_CAP_MS,
  ) {
    this.arm(capMs, () => this.release());
  }

  public add(load: () => void): void {
    if (this.state === 'open' && !this.timer) this.run(load);
    else if (this.state !== 'over') this.queue.push(load);
  }

  /** The launcher stands: one page after another. */
  public release(): void {
    if (this.state !== 'waiting') return;
    this.state = 'open';
    this.arm(0, () => this.next());
  }

  /** A meeting needs them: all that are left, at once. */
  public now(): void {
    if (this.state === 'over') return;
    this.state = 'open';
    this.disarm();
    for (const load of this.queue.splice(0)) this.run(load);
  }

  /** The overlay's page is there: what is sent to it arrives from now on. */
  public listens(): void {
    this.heard();
  }

  /** For a meeting: loads what is left and waits for the overlay's page. Over at once when it has been there all along. */
  public async ready(capMs: number = OVERLAY_LISTENS_CAP_MS): Promise<void> {
    this.now();
    let cap: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.listening, new Promise<void>((done) => { cap = setTimeout(done, capMs); })]);
    clearTimeout(cap);
  }

  /** The windows are gone. */
  public dispose(): void {
    this.state = 'over';
    this.heard();
    this.disarm();
    this.queue = [];
  }

  private next(): void {
    const load = this.queue.shift();
    if (load) this.run(load);
    if (this.queue.length) this.arm(this.stepMs, () => this.next());
  }

  private run(load: () => void): void {
    try {
      load();
    } catch (e) {
      console.error('[OverlayPageLoads] a page could not be loaded:', e);
    }
  }

  private arm(ms: number, then: () => void): void {
    this.disarm();
    this.timer = setTimeout(() => {
      this.timer = null;
      then();
    }, ms);
    this.timer.unref?.();
  }

  private disarm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
