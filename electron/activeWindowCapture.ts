/**
 * Active Window Screenshot (issue #849): the screen capture cropped to the
 * window the user is working in, so a wide or multi-monitor desktop sends the
 * model one window instead of everything beside it.
 *
 * The window list comes from the native module (native-module/src/front_windows.rs):
 * the on-screen app windows, front to back, with their bounds. These helpers are
 * pure, with the platform passed in, so both platforms' rules are tested on any
 * machine. The capture itself is the region capture's (ScreenshotHelper
 * takeSelectiveScreenshot), which runs with Natively's windows hidden, so the
 * overlay is never in the picture.
 */

export interface FrontWindowInfo {
  /** macOS kCGWindowNumber; Windows the HWND. */
  id: number;
  pid: number;
  owner: string;
  title: string;
  /** macOS: points (Electron screen coordinates). Windows: physical pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Windows: GetForegroundWindow(). Always false on macOS. */
  foreground: boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Smaller than this on either side is a helper or an invisible window, never one the user means. */
const MIN_WINDOW_SIDE = 40;

/** A window's part on a display narrower than this is its frame border spilling over. */
const MIN_DISPLAY_PART = 16;

/**
 * The window the user is working in, from the native front-to-back list, or
 * null when there is none to capture. Natively's own windows (by pid) are
 * skipped: the launcher or Settings can have focus when the shortcut is
 * pressed, and then the window behind them is the one meant.
 *
 *   darwin — the frontmost app's front window (`frontmostPid`, from the native
 *            getFrontmostAppPid, read before the capture). When that app has no
 *            window on screen (Finder after a click on the desktop, every
 *            window minimised) there is nothing to capture: null, never a
 *            background app's window. When Natively is the frontmost app, or
 *            the pid is unknown (a native module without the call), the front
 *            window of any other app: the list holds only normal-layer
 *            windows, front to back.
 *   win32  — the foreground window when it is not Natively's; otherwise the
 *            next window down the z-order. The native list already leaves out
 *            the taskbar and the desktop, and below the foreground window
 *            always-on-top, no-activate and click-through windows
 *            (native-module/src/front_window_rules.rs), so that next window is
 *            the app the user was in. `frontmostPid` is not used.
 */
export function pickActiveWindow(
  windows: readonly FrontWindowInfo[] | null | undefined,
  platform: NodeJS.Platform,
  ownPid: number,
  frontmostPid?: number | null,
): FrontWindowInfo | null {
  if (platform !== 'darwin' && platform !== 'win32') {
    throw new Error(`Active window screenshot is not supported on ${platform}`);
  }
  if (!windows) return null;
  const candidates = windows.filter(
    (w) =>
      w.pid !== ownPid &&
      Number.isFinite(w.width) &&
      Number.isFinite(w.height) &&
      w.width >= MIN_WINDOW_SIDE &&
      w.height >= MIN_WINDOW_SIDE,
  );
  if (platform === 'win32') {
    return candidates.find((w) => w.foreground) ?? candidates[0] ?? null;
  }
  if (typeof frontmostPid === 'number' && frontmostPid > 0 && frontmostPid !== ownPid) {
    return candidates.find((w) => w.pid === frontmostPid) ?? null;
  }
  return candidates[0] ?? null;
}

function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * The area to capture for a window, in Electron screen coordinates (DIP):
 * the window's bounds, cut to the displays it is on. A window partly off
 * screen gives only its visible part; one on no display gives null.
 *
 * `toDip` converts Windows' physical pixels (screen.screenToDipRect); macOS
 * bounds are already in points and are used as they are.
 */
export function activeWindowCaptureArea(
  win: Pick<FrontWindowInfo, 'x' | 'y' | 'width' | 'height'>,
  platform: NodeJS.Platform,
  displays: ReadonlyArray<{ bounds: Rect }>,
  toDip: (physical: Rect) => Rect,
): Rect | null {
  const raw: Rect = { x: win.x, y: win.y, width: win.width, height: win.height };
  let bounds: Rect;
  if (platform === 'win32') {
    bounds = toDip(raw);
  } else if (platform === 'darwin') {
    bounds = raw;
  } else {
    throw new Error(`Active window screenshot is not supported on ${platform}`);
  }

  const onScreen = displays
    .map((d) => intersect(bounds, d.bounds))
    .filter((r): r is Rect => r !== null);
  if (onScreen.length === 0) return null;
  // A sliver on the next display is a frame border, not window content: a
  // maximised Windows window whose bounds come from GetWindowRect (when DWM
  // cannot answer) reaches 8 px past its monitor on every side. Kept, it would
  // turn a one-screen capture into a stitched two-screen one.
  const substantial = onScreen.filter((r) => r.width >= MIN_DISPLAY_PART && r.height >= MIN_DISPLAY_PART);
  const visible = substantial.length > 0 ? substantial : onScreen;

  const left = Math.min(...visible.map((r) => r.x));
  const top = Math.min(...visible.map((r) => r.y));
  const right = Math.max(...visible.map((r) => r.x + r.width));
  const bottom = Math.max(...visible.map((r) => r.y + r.height));
  const area = {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(right - left),
    height: Math.round(bottom - top),
  };
  return area.width > 0 && area.height > 0 ? area : null;
}
