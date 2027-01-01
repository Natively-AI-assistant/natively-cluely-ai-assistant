/**
 * How long a window must be hidden before it counts as away. Switching to another app
 * and back must not close and reopen the audio devices: on a Mac, making and tearing
 * down a system-audio tap in quick succession can stall the audio system.
 */
export const WINDOW_AWAY_MS = 10_000;

type Page = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;

/** Tells when the window has been hidden or minimized for WINDOW_AWAY_MS, and at once when it is back. Returns the stop. */
export function watchWindowAway(page: Page, tell: (away: boolean) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    clearTimeout(timer);
    if (page.visibilityState === 'hidden') timer = setTimeout(() => tell(true), WINDOW_AWAY_MS);
    else tell(false);
  };
  look();
  page.addEventListener('visibilitychange', look);
  return () => {
    clearTimeout(timer);
    page.removeEventListener('visibilitychange', look);
  };
}
