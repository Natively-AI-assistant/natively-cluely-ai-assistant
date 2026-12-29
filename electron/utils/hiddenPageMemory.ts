// A page that nobody can see gives back what it can fetch or build again.
//
// Chromium lets go of a hidden page's drawn picture by itself, but not of its
// decoded images, program text and the empty room in its heaps. The start
// window, hidden through a whole meeting, kept 169 to 196 MB for a page of 14 MB
// (macOS, 2026-12-29); asked to let go it holds 116 to 121 MB. The call returns
// at once, and the way back drew every frame in time.
//
// Not at once: Cmd/Ctrl+B is often pressed twice, a screenshot hides the windows
// for a moment, and people switch between apps. No platform branch: the same
// Electron calls on macOS and Windows. Only macOS reports a window that others
// cover as hidden; Windows does so for a hidden or minimized one.

import type { BrowserWindow } from 'electron';

/** How long a window has to be out of sight first. */
export const HIDDEN_PAGE_REST_MS = 60_000;
const CHANNEL = 'release-page-memory';

type Page = Pick<BrowserWindow, 'isDestroyed' | 'isVisible' | 'isMinimized' | 'webContents'>;

export class HiddenPageMemory {
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Asked since they were last seen: a second time would find nothing. */
  private asked = new Set<Page>();

  /** `pages`: the windows that may be asked at this moment, if they are hidden. */
  constructor(private readonly pages: () => Array<Page | null | undefined>) {}

  /** A window was shown, hidden or minimized, or is about to be. */
  windowsChanged(): void {
    for (const page of this.asked) if (page.isDestroyed() || !outOfSight(page)) this.asked.delete(page);
    this.dispose();
    this.timer = setTimeout(() => {
      this.timer = null;
      for (const page of this.pages()) {
        if (!page || page.isDestroyed() || !outOfSight(page) || this.asked.has(page) || page.webContents.isCrashed()) continue;
        this.asked.add(page);
        page.webContents.send(CHANNEL);
      }
    }, HIDDEN_PAGE_REST_MS);
    this.timer.unref?.();
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** Windows calls a minimized window visible. */
const outOfSight = (page: Page): boolean => !page.isVisible() || page.isMinimized();
