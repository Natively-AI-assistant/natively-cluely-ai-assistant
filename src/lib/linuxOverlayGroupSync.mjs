// Overlay group (shell + pill + resize toggle) sync for Linux.
//
// On Linux (X11/XWayland) the window system delivers the 'move' events of our
// OWN setBounds/setPosition calls asynchronously, after WindowHelper's
// auxSyncing guard has been cleared. The pill's reverse mirror then treated
// them as user drags, and because the reverse formula left out
// OVERLAY_PANEL_INSET it was not the inverse of the forward one: every round
// moved the group 6 px, ~8,000 times a second, until the main thread blocked
// on a full wake-up pipe ("not responding").
//
// Two independent fixes, both Linux only (createLinuxOverlayGroupSync returns
// null on every other platform, so macOS and Windows never reach them):
//  1. remember the bounds we set on each window and ignore 'move' events that
//     only report them back (isEcho);
//  2. make the reverse mirror the exact inverse of the forward placement.

/** Same rectangle, allowing `tolerance` px per field (DIP↔pixel rounding). */
export function sameBounds(a, b, tolerance = 0) {
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  );
}

/**
 * Pill position relative to the overlay window's origin, exactly as
 * WindowHelper.positionPillWindow places it before any work-area clamp:
 *   x = round(o.x + panelCentre - pillWidth / 2)  (= o.x + dx, o.x is an integer)
 *   y = o.y + panelInset - pillGap - pillHeight    (= o.y + dy)
 */
export function pillOffsetFromOverlay({ panelCentre, pillWidth, pillHeight, pillGap, panelInset }) {
  return {
    dx: Math.round(panelCentre - pillWidth / 2),
    dy: panelInset - pillGap - pillHeight,
  };
}

/** The exact inverse of the forward placement: where the overlay goes for a pill at `pill`. */
export function overlayPositionFromPill(pill, geometry) {
  const { dx, dy } = pillOffsetFromOverlay(geometry);
  return { x: pill.x - dx, y: pill.y - dy };
}

/** Forward placement (unclamped), for tests and callers that need it. */
export function pillPositionFromOverlay(overlay, geometry) {
  const { dx, dy } = pillOffsetFromOverlay(geometry);
  return { x: overlay.x + dx, y: overlay.y + dy };
}

// Echo tolerance: a bound we set can come back 1 px off after DIP→pixel→DIP
// rounding at fractional scales. A genuine 1 px drag being ignored is harmless.
const ECHO_TOLERANCE = 1;

// How long the group must be still before it is pulled back into the work area.
export const LINUX_GROUP_SETTLE_MS = 400;

/**
 * @param {string} platform process.platform
 * @param {{ settleMs?: number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} [opts]
 * @returns {null | {
 *   noteSet(win: object, bounds: {x:number,y:number,width:number,height:number}): void,
 *   isEcho(win: object, bounds: {x:number,y:number,width:number,height:number}): boolean,
 *   shouldSet(current: object, target: object): boolean,
 *   overlayPositionFromPill: typeof overlayPositionFromPill,
 *   settle(fn: () => void): void,
 *   cancelSettle(): void,
 * }}
 */
export function createLinuxOverlayGroupSync(
  platform,
  { settleMs = LINUX_GROUP_SETTLE_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {},
) {
  if (platform !== 'linux') return null;
  const lastSet = new WeakMap();
  let settleTimer = null;
  return {
    // Linux has no 'moved' (drag released) event. Run `fn` once the group has
    // stopped moving for settleMs: each new call restarts the wait, so a drag
    // in progress is never pulled back, only where it came to rest.
    settle(fn) {
      if (settleTimer !== null) clearTimer(settleTimer);
      settleTimer = setTimer(() => {
        settleTimer = null;
        fn();
      }, settleMs);
    },
    cancelSettle() {
      if (settleTimer !== null) clearTimer(settleTimer);
      settleTimer = null;
    },
    noteSet(win, bounds) {
      lastSet.set(win, { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
    },
    isEcho(win, bounds) {
      return sameBounds(lastSet.get(win), bounds, ECHO_TOLERANCE);
    },
    shouldSet(current, target) {
      return !sameBounds(current, target);
    },
    overlayPositionFromPill,
  };
}

/**
 * Whether the pill drives the overlay group itself on Linux, like Windows
 * does (OverlayAuxWindows' managed drag: the pill sends pointer offsets, main
 * moves the group and clamps it into the work area on every frame, so it
 * never crosses the screen edge). Only with X11 windows (plain X11 or
 * XWayland): native Wayland draws the pill inside the overlay and cannot
 * position windows at all. NATIVELY_OVERLAY_GROUP_DRAG=0 opts out, the same
 * switch Windows honours. Always false on macOS and Windows, whose own rule
 * stays in WindowHelper unchanged.
 * @param {string} platform process.platform
 * @param {'x11' | 'wayland' | null} backend resolveLinuxDisplayBackend(...)
 * @param {{ NATIVELY_OVERLAY_GROUP_DRAG?: string } | null | undefined} env
 */
export function wantsLinuxManagedGroupDrag(platform, backend, env) {
  if (platform !== 'linux') return false;
  if (backend !== 'x11') return false;
  return (env || {}).NATIVELY_OVERLAY_GROUP_DRAG !== '0';
}

/**
 * Who may send 'overlay-group-drag'. The pill always (macOS/Windows managed
 * drag, unchanged). On Linux with the managed drag on, also the overlay shell
 * itself, so dragging the BOX is clamped into the work area on every frame
 * like the pill, instead of a window-manager drag that can cross the edge.
 * @param {string} platform process.platform
 * @param {{ senderId: number, pillId?: number | null, overlayId?: number | null, managed: boolean }} s
 */
export function overlayGroupDragSenderAllowed(platform, { senderId, pillId, overlayId, managed }) {
  if (pillId != null && senderId === pillId) return true;
  return platform === 'linux' && !!managed && overlayId != null && senderId === overlayId;
}

// Elements inside the shell that must keep acting as controls, never start a
// drag: the same list index.css marks `-webkit-app-region: no-drag`, plus the
// resize handles and editable text.
export const SHELL_DRAG_EXCLUDE =
  'button, input, select, textarea, .interactive, .no-drag, [role="button"], a, .resize-handle, [contenteditable="true"]';

/**
 * Whether a pointerdown on `target` starts a managed shell drag: it must be in
 * a `.draggable-area` and not inside a control within that area.
 * `target` only needs Element.closest/contains (tests pass a stub).
 */
export function startsShellDrag(target) {
  if (!target || typeof target.closest !== 'function') return false;
  const area = target.closest('.draggable-area');
  if (!area) return false;
  const control = target.closest(SHELL_DRAG_EXCLUDE);
  return !(control && control !== area && area.contains(control));
}

/**
 * Linux: where the overlay group may sit, measured by the VISIBLE panel, not
 * the window. The overlay window is wider than its panel (transparent gutters,
 * ~66 px each side while collapsed), so clamping the window's edges left a
 * visible gap at the left and right screen edges. Vertical limits are the
 * existing ones: room for the pill above, window bottom on the work area.
 * panelLeft/panelRight are px from the window's left edge (renderer-streamed);
 * a missing panelLeft means the panel is centred.
 * @param {number} x requested window origin x
 * @param {number} y requested window origin y
 * @param {{ workArea: {x:number,y:number,width:number,height:number}, width: number, height: number,
 *   panelLeft: number | null, panelRight: number, topReserve: number }} g
 */
export function clampLinuxGroupOrigin(x, y, { workArea, width, height, panelLeft, panelRight, topReserve }) {
  const right = Math.min(Math.max(panelRight, 0), width);
  const left = panelLeft == null ? Math.max(0, width - right) : Math.min(Math.max(panelLeft, 0), right);
  const minX = workArea.x - left;
  const maxX = workArea.x + workArea.width - right;
  const minY = workArea.y + topReserve;
  const maxY = workArea.y + workArea.height - height;
  return {
    x: Math.round(Math.min(Math.max(x, minX), Math.max(minX, maxX))),
    y: Math.round(Math.min(Math.max(y, minY), Math.max(minY, maxY))),
  };
}
