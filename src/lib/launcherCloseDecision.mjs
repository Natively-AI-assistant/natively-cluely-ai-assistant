/**
 * Decide what to do when the launcher is closed. In Undetectable mode,
 * close quits by default. An explicit preference can keep the app running.
 *
 * @param {{
 *   platform: string,
 *   isDev: boolean,
 *   quitting: boolean,
 *   hasTray: boolean,
 *   isUndetectable: boolean,
 *   quitOnCloseInUndetectableMode?: boolean,
 * }} input
 * @returns {'close' | 'hide' | 'quit'}
 *   'close' — let the OS close proceed (darwin, or the app is already quitting)
 *   'hide'  — hide the launcher and keep the app running
 *   'quit'  — request that the app quit
 */
export function decideLauncherClose({ platform, isDev, quitting, hasTray, isUndetectable, quitOnCloseInUndetectableMode }) {
  if (platform === 'darwin') return 'close';
  if (quitting) return 'close';
  if (isUndetectable) return quitOnCloseInUndetectableMode === false ? 'hide' : 'quit';
  // Dev: a hidden headless process survives Ctrl-C on Windows and holds the
  // single-instance lock and port 5180 (2026-07-10 rule).
  if (isDev) return 'quit';
  return hasTray ? 'hide' : 'quit';
}
