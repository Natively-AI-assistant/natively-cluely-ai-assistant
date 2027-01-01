/**
 * Whether Natively's windows take the focus when they come back after a screenshot.
 *
 * Issue #853 (Windows): Selective Screenshot (`Ctrl+Shift+H`) and the other
 * screenshot shortcuts are global, so the user is normally in another app when
 * they press one. The IPC handlers used AppState's default `restoreFocus = true`,
 * and `restoreWindowsAfterScreenshot` then called `show()` + `focus()` on the
 * window it had hidden. That can take the focus from the app in front: always for
 * the launcher, and for the overlay when it is focusable (windowsFocusPolicy
 * leaves it so without the keyboard hook).
 *
 * So the focus goes back to Natively only if a Natively window had it when the
 * capture was asked for. macOS never activates on a restore
 * (`restoreWithoutFocus`); the `darwin` branch says the same here.
 */
export function shouldRestoreScreenshotFocus(
  platform: NodeJS.Platform,
  nativelyWasFocused: boolean,
): boolean {
  if (platform === 'darwin') return false;
  return nativelyWasFocused;
}
