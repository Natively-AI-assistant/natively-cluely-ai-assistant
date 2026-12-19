/**
 * Whether a screenshot capture should restore focus to Natively afterwards.
 *
 * Issue #853 (Windows): the rebound Selective Screenshot shortcut
 * (`Ctrl+Shift+H`) is a global hotkey, so the user is normally in another app
 * (a browser / proctoring page) when they invoke it. The IPC handler used to
 * call `takeSelectiveScreenshot()` with its default `restoreFocus = true`,
 * which made `restoreWindowsAfterScreenshot` call `switchToOverlay(false)` —
 * `overlayWindow.show()` + `focus()` on Windows. That emitted a `blur` event
 * on the foreground page right after the selection finished, which a
 * browser-based proctoring app treats as a tab switch / screenshot attempt.
 *
 * Only restore focus when a Natively window actually held focus when the
 * capture was requested (an in-app button or focused-window shortcut). A
 * background global-hotkey capture restores every window inactive, matching
 * the macOS `restoreWithoutFocus` guarantee. The `darwin` branch mirrors that
 * guarantee here as well so the decision is explicit and testable on both
 * platforms.
 */
export function shouldRestoreScreenshotFocus(
  platform: NodeJS.Platform,
  nativelyWasFocused: boolean,
): boolean {
  if (platform === 'darwin') return false;
  return nativelyWasFocused;
}
