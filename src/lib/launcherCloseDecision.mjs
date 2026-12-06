/**
 * Pure decision for what the launcher window's close (X / Alt+F4) should do
 * (unit-tested, platform injected so both branches run on any host).
 *
 * NO-TRAY RULE (2026-09-12, three Windows reviews "closing the app doesn't
 * work / only in Task Manager"): Undetectable mode destroys the tray and
 * removes the taskbar button, so hiding left nothing on screen to bring the
 * window back or quit it. So in Undetectable mode X quits by default. The
 * user can opt out (Settings > General, Windows/Linux); then X hides, but only
 * while the Toggle Visibility shortcut is live to bring the launcher back.
 *
 * @param {{
 *   platform: string,
 *   isDev: boolean,
 *   quitting: boolean,
 *   hasTray: boolean,
 *   isUndetectable: boolean,
 *   quitOnCloseInUndetectableMode?: boolean,
 *   canRestoreWithShortcut?: boolean,
 * }} input
 * @returns {'close' | 'hide' | 'quit'}
 *   'close' — let the OS close proceed (darwin, or the app is already quitting)
 *   'hide'  — hide the launcher and keep the app running
 *   'quit'  — request that the app quit
 */
export function decideLauncherClose({ platform, isDev, quitting, hasTray, isUndetectable, quitOnCloseInUndetectableMode, canRestoreWithShortcut }) {
  if (platform === 'darwin') return 'close';
  if (quitting) return 'close';
  // Dev: a hidden headless process survives Ctrl-C on Windows and holds the
  // single-instance lock and port 5180 (2026-07-10 rule). Applies in
  // Undetectable mode too, whatever the close preference says.
  if (isDev) return 'quit';
  if (isUndetectable) {
    return quitOnCloseInUndetectableMode === false && canRestoreWithShortcut === true ? 'hide' : 'quit';
  }
  return hasTray ? 'hide' : 'quit';
}
