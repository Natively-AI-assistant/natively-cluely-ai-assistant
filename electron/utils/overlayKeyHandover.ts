import { restoreFocusableOffTaskbar, type FocusableTaskbarWindowLike } from './windowsFocusPolicy';

/** Structural subset of BrowserWindow for hideWithoutKeyHandover. */
export interface KeyWindowLike extends FocusableTaskbarWindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isFocused(): boolean;
}

/**
 * Runs `hide`, which hides the overlay's pill and expand button and mostly the overlay
 * with them, without the overlay taking the keyboard on the way out.
 *
 * macOS: the first screenshot after a start made the overlay the key window for about
 * 15 ms while it was being hidden, and the window in front saw a blur (measured
 * 2027-01-02: with the pill hidden first and with the overlay hidden first). So the
 * overlay cannot become the key window until all of them are gone: both hides belong in
 * one call, the overlay's own hide after the restore takes the keyboard just the same.
 *
 * An overlay that has the keyboard, or that cannot take it anyway, is left as it is.
 * Nothing to do on Windows and Linux.
 */
export function hideWithoutKeyHandover(
  overlay: KeyWindowLike | null | undefined,
  hide: () => void,
  platform: NodeJS.Platform,
): void {
  if (platform !== 'darwin' || !overlay || overlay.isDestroyed() || !overlay.isVisible() || overlay.isFocused() || !overlay.isFocusable()) {
    hide();
    return;
  }
  overlay.setFocusable(false);
  try {
    hide();
  } finally {
    if (!overlay.isDestroyed()) restoreFocusableOffTaskbar(overlay, platform);
  }
}
