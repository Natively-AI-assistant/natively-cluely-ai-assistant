// src/lib/linuxPlatformPolicy.mjs
//
// What Linux can and cannot do, as pure functions of the platform string, so the
// main process and the renderer make the same call and both branches are
// testable without touching process.platform (CLAUDE.md).
//
// macOS and Windows answers here are the behaviour those platforms already had:
// nothing in this file changes them.

/**
 * Whether the OS itself keeps every app window out of screen captures.
 *
 * macOS (NSWindowSharingNone) and Windows (WDA_EXCLUDEFROMCAPTURE) do. On
 * Linux, Electron's setContentProtection is a no-op; Undetectable there is
 * built per desktop from the layers in electron/services/linuxStealth (KWin
 * capture hiding on Plasma 6.6+, share detection + hide/move elsewhere) and is
 * only "on" once one of them is armed (see effectiveUndetectable).
 *
 * @param {string|undefined|null} platform
 * @returns {boolean}
 */
export function supportsScreenShareProtection(platform) {
  return platform === 'darwin' || platform === 'win32';
}

/**
 * Whether the "Hide Dock icon" setting does anything. macOS drops the Dock tile;
 * Linux takes the launcher out of the taskbar (skipTaskbar). Windows keeps its
 * existing answer (no such setting: taskbar hiding there is tied to Undetectable).
 *
 * @param {string|undefined|null} platform
 * @returns {boolean}
 */
export function supportsHideAppIcon(platform) {
  return platform === 'darwin' || platform === 'linux';
}

/**
 * Whether Process Disguise (renaming the app and its icon to look like another
 * program) is offered. Linux has no equivalent of LaunchServices / AppUserModelID
 * identity swaps, so the picker would be a dead control there.
 *
 * @param {string|undefined|null} platform
 * @returns {boolean}
 */
export function supportsProcessDisguise(platform) {
  return platform === 'darwin' || platform === 'win32';
}

/**
 * Undetectable state the app may actually hold, so the toggle never reads "on"
 * while the overlay is shareable. macOS/Windows: the request as is. Linux: "on"
 * only once a linuxStealth layer is armed on this desktop.
 *
 * @param {string|undefined|null} platform
 * @param {boolean} requested
 * @param {boolean} [linuxArmed=false]
 * @returns {boolean}
 */
export function effectiveUndetectable(platform, requested, linuxArmed = false) {
  if (!requested) return false;
  if (platform === 'linux') return !!linuxArmed;
  return supportsScreenShareProtection(platform);
}

/**
 * Whether the overlay's pill and resize toggle must be drawn INSIDE the overlay
 * window instead of in their own aux windows.
 *
 * Only a native-Wayland Linux session: Wayland clients cannot position their
 * own toplevels, so the compositor drops each aux window wherever it likes and
 * the group comes apart. Linux on X11 (or Electron forced onto XWayland with
 * --ozone-platform=x11) can still place windows and keeps the separate-window
 * layout. macOS and Windows always keep it.
 *
 * @param {string|undefined|null} platform
 * @param {{ XDG_SESSION_TYPE?: string, WAYLAND_DISPLAY?: string }} env
 * @param {string} [ozonePlatform] value of the --ozone-platform switch, if any
 * @returns {boolean}
 */
export function overlayAuxInline(platform, env, ozonePlatform = '') {
  if (platform !== 'linux') return false;
  if (ozonePlatform === 'x11') return false;
  const e = env || {};
  if (e.XDG_SESSION_TYPE === 'x11') return false;
  return e.XDG_SESSION_TYPE === 'wayland' || !!e.WAYLAND_DISPLAY;
}

/**
 * The display backend Chromium actually runs on (Linux only; null elsewhere).
 * Reads the resolved ozone-platform switch, never XDG_SESSION_TYPE: under
 * XWayland (--ozone-platform=x11 inside a Wayland session) that variable
 * still says "wayland" while every window is an X11 window.
 * Without an explicit switch this mirrors ozone-platform-hint=auto, which
 * picks Wayland when WAYLAND_DISPLAY is set and X11 otherwise.
 * @param {string} platform process.platform
 * @param {string} ozoneSwitch app.commandLine.getSwitchValue('ozone-platform') ('' when unset)
 * @param {{ WAYLAND_DISPLAY?: string, DISPLAY?: string } | null | undefined} env
 * @returns {'x11' | 'wayland' | null}
 */
export function resolveLinuxDisplayBackend(platform, ozoneSwitch, env) {
  if (platform !== 'linux') return null;
  if (ozoneSwitch === 'x11' || ozoneSwitch === 'wayland') return ozoneSwitch;
  const e = env || {};
  if (e.WAYLAND_DISPLAY) return 'wayland';
  if (e.DISPLAY) return 'x11';
  return null;
}
