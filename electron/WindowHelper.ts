import { app, BrowserWindow, globalShortcut, Menu, screen, systemPreferences } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AppState } from './main';
import { KeybindManager } from './services/KeybindManager';
import {
  LAUNCHER_ASPECT_RATIO,
  LAUNCHER_DEFAULT_HEIGHT,
  LAUNCHER_DEFAULT_WIDTH,
  LAUNCHER_MIN_HEIGHT,
  LAUNCHER_MIN_WIDTH,
  clampSizeToAspectRatio,
  zoomedLauncherBounds,
} from './utils/launcherAspect';
import {
  LAUNCHER_CONTRACT_DURATION_MS,
  LAUNCHER_EXPAND_DURATION_MS,
  easeLauncherResize,
  interpolateBounds,
} from './utils/launcherResizeAnimation';
import { attachNoActivate, isNoActivateManaged, restoreFocusableOffTaskbar } from './utils/windowsFocusPolicy';
import { raiseAboveOverlay } from './utils/overlayStackOrder';
import { HOVER_PROBE_INTERVAL_MS, hoverProbePoint, shouldProbeHover } from './utils/overlayHoverProbe';
import { setVisibleOnAllWorkspacesKeepingDock } from './utils/macDockPolicy';
import { clearStaleHover } from './utils/overlayAuxHover';
import { resizeEnvelopeFor, OVERLAY_PANEL_INSET } from '../src/lib/overlayCustomSize.mjs';
import { decideLauncherClose } from '../src/lib/launcherCloseDecision.mjs';
import { SettingsManager } from './services/SettingsManager';
import { probeAccelerator } from './services/acceleratorValidation';
import { DEV_SERVER_URL } from './devServerUrl';
import { shortcutRestoreBounds, shortcutRestoreDisplay } from './utils/shortcutRestore';
import { createLinuxWm, needsCompositorPin } from './services/linuxWm';
import { linuxDisplayBackend } from './utils/linuxDisplayBackend';
import { createFrameExtentsSetter, xidFromNativeHandle, type FrameExtentsSetter } from './utils/linuxFrameExtents';
import { createSkipTaskbarHinter, type SkipTaskbarHinter } from './utils/linuxSkipTaskbar';
import { overlayFrameExtents } from '../src/lib/linuxFrameExtentsPolicy.mjs';
import { pinTitle } from './services/linuxWm/types';
import { GNOME_EXTENSION_UUID, installGnomeExtension, userExtensionDir } from './services/linuxWm/gnome';
import { randomBytes } from 'node:crypto';
import { overlayAuxInline } from '../src/lib/linuxPlatformPolicy.mjs';
import {
  clampLinuxGroupOrigin,
  createLinuxOverlayGroupSync,
  wantsLinuxManagedGroupDrag,
  type LinuxOverlayGroupSync,
} from '../src/lib/linuxOverlayGroupSync.mjs';

const isEnvDev = process.env.NODE_ENV === 'development';
const isPackaged = app.isPackaged;
const inAppBundle = process.execPath.includes('.app/') || process.execPath.includes('.app\\');

console.log(
  `[WindowHelper] isEnvDev: ${isEnvDev}, isPackaged: ${isPackaged}, inAppBundle: ${inAppBundle}`,
);

// Force production mode if running as packaged app or inside app bundle
const isDev = isEnvDev && !isPackaged;

const overlayResizeTracePath = '/tmp/natively-overlay-resize-trace.log';

function traceOverlayResize(event: string, data: Record<string, unknown>): void {
  if (!isDev) return;
  try {
    fs.appendFileSync(
      overlayResizeTracePath,
      `${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`,
    );
  } catch {
    // Dev-only diagnostics must never affect overlay behavior.
  }
}

const startUrl = isDev
  ? DEV_SERVER_URL
  : `file://${path.join(__dirname, '../../dist/index.html')}`;

export class WindowHelper {
  private launcherWindow: BrowserWindow | null = null;
  private overlayWindow: BrowserWindow | null = null;
  private isWindowVisible: boolean = false;
  private visibilityListener: ((visible: boolean) => void) | null = null;
  // Stop with the notepad open (2026-10-31): launcher mode is entered but its
  // window waits until the notepad is closed (switchToLauncher's `hidden`).
  private launcherShowOwed = false;
  // Position/Size tracking for Launcher
  private launcherPosition: { x: number; y: number } | null = null;
  private launcherSize: { width: number; height: number } | null = null;
  // "Maximize" for the launcher is a ratio-preserving ZOOM (largest 3:2 box in
  // the work area), not a native maximize — native maximize fills the work area
  // exactly and would break the 3:2 lock. These two fields are the zoom state
  // that native isMaximized() used to provide.
  private launcherZoomed = false;
  // Last bounds the launcher had while NEITHER zoomed nor OS-maximized — the
  // thing to restore to when leaving the zoom. Tracked continuously (move +
  // resize) rather than captured at zoom time, because a zoom can also be
  // entered indirectly, by correcting an OS maximize, at which point the
  // pre-maximize position is already gone.
  private launcherNormalBounds: Electron.Rectangle | null = null;
  // Re-entrancy guard: the ratio correction below itself calls
  // unmaximize()/setBounds(), which re-fire 'resize'/'unmaximize' on the very
  // window being corrected.
  private launcherRatioCorrecting = false;
  // THE ONE SANCTIONED EXCEPTION to the 3:2 lock: the user pressed the in-app
  // maximize button, which fills the work area at whatever shape the display is.
  // Set only by maximizeWindow(). Because that fill is a setBounds and not a
  // native maximize (see maximizeWindow for why), the OS knows nothing about it
  // and this flag is the only record of the state.
  private launcherFilled = false;
  // Whether the native 3:2 constraint is currently armed.
  private launcherAspectLockArmed = false;
  // Main-process-driven maximize/restore animation (animateLauncherBounds).
  private launcherResizeTimer: NodeJS.Timeout | null = null;
  private launcherAnimating = false;
  private overlayBounds: Electron.Rectangle | null = null;
  // ── Overlay auxiliary windows (hug-at-rest, phase 2) ────────────────────
  // The TopPill and the resize toggle live in their OWN tiny BrowserWindows,
  // so the main overlay window can shrink to exactly the shell card. This
  // kills the last permanent dead-click zones a single rectangular window
  // could never avoid: the transparent strips beside the narrow centered
  // pill, the pill↔shell gap row, and it restores the toggle's floating
  // outside-the-corner placement (it overlays the desktop in a 36px window of
  // its own instead of forcing the main window to keep a gutter).
  private pillWindow: BrowserWindow | null = null;
  private toggleWindow: BrowserWindow | null = null;
  // Pill content size as reported by its renderer (w-fit). Fallback covers
  // the first frames before the first report.
  private pillSize: { width: number; height: number } = { width: 200, height: 44 };
  // Re-entrancy guard for group-move syncing: our own programmatic
  // setBounds/setPosition calls fire 'move' events on the very windows we are
  // positioning; without the guard, overlay→pill and pill→overlay mirroring
  // would feed back into each other.
  private auxSyncing = false;
  // ── Welded overlay group (macOS) ────────────────────────────────────────
  // When enabled, the pill and toggle become real AppKit CHILD windows of the
  // overlay (setParentWindow). AppKit then moves them with the parent inside
  // the SAME window-server transaction, so the group physically cannot come
  // apart — which the event-mirroring fallback can never achieve, because the
  // follower is always one compositor transaction behind the natively-dragged
  // window.
  //
  // Measured on Electron 43 / macOS (see the probes in the session that added
  // this): children follow the parent by the exact same delta; moving a CHILD
  // does NOT move the parent and fires ZERO parent 'move' events (so the
  // "AppKit child-window double-move feedback" this file previously warned
  // about does not arise once the manual mirroring below is skipped);
  // alwaysOnTop / contentProtection / visibleOnAllWorkspaces all survive
  // parenting; and parenting applied at creation survives hide/show cycles.
  //
  // ASYMMETRY THAT MATTERS: parent.hide() DOES hide the children, but
  // parent.show() does NOT re-show them. applyOverlayAuxVisibility() is what
  // covers that, so it is required whether or not this is enabled.
  //
  // macOS only: on win32 setParentWindow is OWNER semantics — owned windows do
  // not move with the owner — so Windows keeps the event-mirroring path
  // untouched.
  //
  // Kill switch: NATIVELY_OVERLAY_WINDOW_GROUP=0 falls back to mirroring.
  private overlayGroupWelded = false;
  // Linux on native Wayland only (overlayAuxInline): the compositor ignores
  // where a client asks to put its windows, so separate pill/toggle windows
  // land wherever it likes. There the overlay renderer draws both inside the
  // overlay window and no aux windows are created. Always false elsewhere.
  private overlayAuxInline = false;
  // Linux only (null elsewhere): breaks the async move-echo loop between the
  // overlay and its pill. See src/lib/linuxOverlayGroupSync.mjs.
  private readonly linuxGroupSync = createLinuxOverlayGroupSync(process.platform);
  // Linux X11 only: _GTK_FRAME_EXTENTS on the overlay so GNOME lets the
  // visible box reach the left/right screen edges. Created on first use, and
  // only on Linux (never touches app.commandLine elsewhere); null otherwise.
  private linuxFrameExtentsSetter: FrameExtentsSetter | null | undefined;
  private get linuxFrameExtents(): FrameExtentsSetter | null {
    if (this.linuxFrameExtentsSetter === undefined) {
      let setter: FrameExtentsSetter | null = null;
      if (process.platform === 'linux') {
        try {
          setter = createFrameExtentsSetter(process.platform, linuxDisplayBackend());
        } catch {
          setter = null;
        }
      }
      this.linuxFrameExtentsSetter = setter;
    }
    return this.linuxFrameExtentsSetter;
  }
  // Linux X11 only: Electron's skipTaskbar never reaches the window manager
  // under --ozone-platform=x11, so the overlay chrome showed up in GNOME's
  // overview and Alt+Tab. Created on first use, only on Linux; null otherwise.
  private linuxSkipTaskbarHinter: SkipTaskbarHinter | null | undefined;
  private get linuxSkipTaskbar(): SkipTaskbarHinter | null {
    if (this.linuxSkipTaskbarHinter === undefined) {
      let hinter: SkipTaskbarHinter | null = null;
      if (process.platform === 'linux') {
        try {
          hinter = createSkipTaskbarHinter(process.platform, linuxDisplayBackend());
        } catch {
          hinter = null;
        }
      }
      this.linuxSkipTaskbarHinter = hinter;
    }
    return this.linuxSkipTaskbarHinter;
  }
  // ── Managed group drag (macOS AND Windows) ──────────────────────────────
  // Distinct from welding, which is the macOS-only AppKit mechanism above.
  // "Drag-managed" means the PILL no longer uses an OS drag region: it streams
  // pointer deltas to main, which moves the group. Both platforms need this,
  // for different reasons:
  //   • macOS: the pill is an AppKit CHILD, and a natively-dragged child moves
  //     alone (propagation is parent→child only), so it must drag its parent.
  //   • Windows: there is no weld to break, but `-webkit-app-region: drag`
  //     enters the modal move loop (WM_SYSCOMMAND/SC_MOVE), which occupies the
  //     message pump for the duration of the drag — the follower window's
  //     moves get serviced around that loop instead of at refresh rate. Moving
  //     every window ourselves, from one tick, bypasses the modal loop
  //     entirely and puts all the moves in the same DWM composition frame.
  // Kill switch: NATIVELY_OVERLAY_GROUP_DRAG=0 restores the OS drag region.
  private overlayGroupDragManaged = false;
  // True between a pill drag's first delta and its release. Suppresses the
  // settle-clamp so it cannot fire mid-drag (the 'moved' event is emitted for
  // our own programmatic setPosition calls too).
  private overlayGroupDragging = false;
  // Shell origin captured at drag start; every frame's target is derived from
  // it plus the pointer's TOTAL offset, so a clamped frame drops nothing.
  private groupDragOrigin: { x: number; y: number } | null = null;
  // Renderer-reported "there are messages" flag — the toggle is only shown
  // once there is content (mirrors the old `messages.length > 0` gate).
  private toggleHasContent = false;
  // The panel's LIVE right edge, in px from the overlay window's left edge —
  // streamed by the renderer as the width spring runs so the toggle window
  // rides the panel's top-right corner frame-by-frame (the pre-aux-window
  // behavior, where a MotionValue did the riding inside one window). Default
  // = collapsed panel right edge inside the fixed window: (732 + 604) / 2
  // (defaultCollapsedPanelWidth in src/lib/overlayCustomSize.mjs). Only used
  // until the renderer's first stream.
  private togglePanelRight = 668;
  // The panel's LIVE left edge, streamed alongside the right one. Together
  // they are the panel's true extent inside the window — which the window's
  // own width stops describing while a resize drag renders inside a wider
  // envelope. null until the renderer has streamed once (window-centred
  // fallback).
  private togglePanelLeft: number | null = null;
  // Hover gate for the fixed window's transparent side margins (collapsed
  // state): true (default, safe) = window interactive; false = pointer is
  // over a transparent margin → click-through. See syncOverlayInteractionPolicy.
  private overlayHoverInteractive = true;
  // Runs only while the hover gate has the overlay click-through: asks the
  // overlay's page where the pointer is, in case the forwarded mouse moves
  // that normally reopen the gate have stopped (utils/overlayHoverProbe.ts).
  private hoverProbeTimer: NodeJS.Timeout | null = null;
  // ── Overlay popover (settings / model-selector dropdown) coordination ───
  // Which overlay-anchored popovers are currently open. Non-empty → the
  // click-catcher window is shown so a click ANYWHERE outside Natively's
  // windows dismisses them (the app's did-resign-active close path is dead in
  // overlay mode: the nonactivating NSPanel never makes the app active, so it
  // can never resign it).
  private overlayPopoversOpen = new Set<'settings' | 'model'>();
  // Full-display transparent window shown just BELOW the Natively windows
  // while a popover is open. Any mousedown on it (i.e. outside Natively's
  // painted windows) dismisses the popovers — standard menu semantics (the
  // dismissing click is consumed). Lazily created.
  private popoverCatcher: BrowserWindow | null = null;
  // Last UI state broadcast by the overlay renderer, handed to an aux window
  // that (re)loads after the broadcast happened and asks for it.
  private lastOverlayUiState: unknown = null;
  // Track current window mode (persists even when overlay is hidden via Cmd+B)
  private currentWindowMode: 'launcher' | 'overlay' = 'launcher';

  private appState: AppState;
  private contentProtection: boolean = false;
  private opacityTimeout: NodeJS.Timeout | null = null;
  private lastLauncherShowInactive: boolean | null = null;
  // Tracks whether the launcher window's native vibrancy/background/shadow
  // are currently in their "preview" (transparent) state — see
  // setLauncherOpacityPreview().
  private launcherOpacityPreviewActive: boolean = false;

  // Constants
  // FIXED OVERLAY WINDOW WIDTH — the OS window is BORN at this width, SHOWN at
  // this width, and NEVER width-resized for the lifetime of the overlay. It
  // MUST equal the renderer's SHELL_WIDTH_EXPANDED (NativelyInterface.tsx):
  // the panel animates 600↔732 purely in CSS, CENTERED (mx-auto) inside this
  // fixed window. (It used to be 780 — wider than the expanded panel — purely
  // to leave a gutter for the floating resize toggle; the toggle now lives in
  // its own aux window, so the fixed width is exactly the expanded panel.)
  //
  // WHY FIXED (the original resize jump/flicker fix, reinstated): Chromium
  // does not sync a programmatic setBounds to renderer paint on macOS, so any
  // width setBounds that moves painted pixels (X-origin moves, or content
  // recentering after the resize) flashes for one frame — and per-frame width
  // resizes of a transparent blurred window re-raster + flicker. A fixed
  // width means there is NO width setBounds at all: the panel's center is
  // pixel-stable (symmetric CSS growth), and the pill aux window centered
  // over this window is pixel-STATIONARY across expand/collapse.
  //
  // Dead-click strips: when the shell is collapsed (600 in a 732 window) the
  // 66px transparent side margins are inside this window's rect. They are
  // made CLICK-THROUGH by the hover gate (setOverlayHoverInteractive): the
  // window is interactive by default, and flips to
  // setIgnoreMouseEvents(true, {forward:true}) only while the renderer
  // reports the pointer over a transparent margin. The panel area itself is
  // always interactive, so app-region dragging can never deadlock (the flaw
  // that killed the earlier hover-gate attempt — it defaulted to ignore).
  private static readonly OVERLAY_DEFAULT_WIDTH = 732;
  private static readonly OVERLAY_MIN_HEIGHT = 216;
  /**
   * The height the overlay window is BORN at, before the renderer has measured
   * anything (see overlaySettings). Named because the show path has to tell
   * "the renderer has not reported yet" apart from "the renderer reported a
   * legitimately short window" — the overlay's default state is 154 tall, well
   * below OVERLAY_MIN_HEIGHT.
   */
  private static readonly OVERLAY_BIRTH_HEIGHT = 1;
  // Live while a resize drag is rendered inside a pre-grown transparent
  // window (see beginOverlayResizeEnvelope). Remembers the size to return to
  // if the drag turns out to be a click.
  private overlayResizeEnvelope: { before: { width: number; height: number } } | null = null;
  // Gap between the pill window's bottom edge and the shell window's top edge
  // — matches the old in-window `gap-2` (8px) spacing.
  private static readonly PILL_GAP = 8;
  // Vertical room reserved above the shell's default position for the pill
  // stack (fallback pill height 44 + PILL_GAP), so the pill lands where the
  // old single window's top edge used to be.
  private static readonly PILL_STACK_OFFSET = 52;
  // The toggle window is a small square hosting the 28px round button with
  // margin for its hover scale (×1.06) — button centered in the window.
  private static readonly TOGGLE_WINDOW_SIZE = 36;
  // The button CENTER sits this many px outside the shell's top-right corner
  // along the 45° bisector — the original gutter-era placement, now hosted in
  // its own window floating over the desktop.
  private static readonly TOGGLE_DIAGONAL_GAP = 8;
  // Vertical offset for the meeting overlay's initial position, expressed as
  // a fraction of the screen's work-area height. 0.035 places the top edge
  // ~37 px below the work-area top on a 1055-tall display — comfortably
  // below the menu bar with visible breathing room.
  private static readonly OVERLAY_DEFAULT_TOP_RATIO = 0.035;

  // Movement variables (apply to active window)
  private step: number = 20;

  constructor(appState: AppState) {
    this.appState = appState;
  }

  private getDisplayWorkArea(bounds?: Electron.Rectangle): Electron.Rectangle {
    if (bounds) {
      return screen.getDisplayMatching(bounds).workArea;
    }
    if (this.overlayBounds) {
      return screen.getDisplayMatching(this.overlayBounds).workArea;
    }
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      return screen.getDisplayMatching(this.overlayWindow.getBounds()).workArea;
    }
    return screen.getPrimaryDisplay().workArea;
  }

  public setContentProtection(enable: boolean): void {
    // Dedupe: setContentProtection is called from multiple paths (settings IPC,
    // every switchToOverlay/switchToLauncher show, the Windows mute-on-Win+Tab
    // workaround). Repeated identical calls trigger DWM affinity churn on
    // Windows that can leave the HWND in a transient black/blank frame state
    // for a few hundred ms. No-op when nothing actually changes.
    if (this.contentProtection === enable) return;
    this.contentProtection = enable;
    this.applyContentProtection(enable);
  }

  private applyContentProtection(enable: boolean): void {
    // EVERY window — overlay chrome included — follows the undetectable-mode
    // toggle. This is a product decision, not an oversight: screen-capture
    // invisibility is what the user is buying when they turn undetectable mode
    // ON, and in normal (detectable) mode the overlay is meant to be visible in
    // a shared screen / recording, e.g. for demos and support captures.
    //
    // PR #509 decoupled the overlay/pill/toggle from `enable` and forced them
    // permanently protected; that made the overlay invisible to captures even
    // with undetectable mode off, which is not the intended behaviour. Reverted
    // deliberately — do not re-gate this on a literal `true` without a product
    // decision. (Trade-off: with undetectable mode off the overlay can appear in
    // a shared screen — the issue #500 class. That is the mode's contract.)
    //
    // Note this method must keep pushing the value unconditionally (it is what
    // reassertContentProtection routes through): app.dock.hide()/show() flips the
    // macOS activation policy and WindowServer silently resets sharingType, so
    // the in-memory value alone is not enough.
    const windows = [
      this.launcherWindow,
      this.overlayWindow,
      this.pillWindow,
      this.toggleWindow,
      this.popoverCatcher,
    ];
    windows.forEach((win) => {
      if (win && !win.isDestroyed()) {
        win.setContentProtection(enable);
      }
    });
  }

  /**
   * Windows: keep the launcher out of the taskbar while undetectable mode is on.
   *
   * Every other window is created with `skipTaskbar: true` (overlay, pill,
   * toggle, popover catcher, settings, model selector, cropper) — the launcher
   * is the sole exception, because in NORMAL mode it is the main app window and
   * belongs in the taskbar. That left undetectable mode only half-applied on
   * Windows: macOS removes the app from the Dock entirely, while Windows still
   * showed a "Natively" taskbar button whenever the launcher was up (before and
   * after a meeting — during one the overlay is already skipTaskbar).
   *
   * Called at launcher creation and on every undetectable toggle. No-op off
   * win32: macOS stealth is the Dock/activation-policy path, and forcing
   * skipTaskbar there would be a behaviour change on a platform that does not
   * use it.
   */
  public syncLauncherTaskbarForStealth(): void {
    if (process.platform === 'linux') {
      this.syncLinuxLauncherTaskbar();
      return;
    }
    if (process.platform !== 'win32') return;
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return;
    try {
      win.setSkipTaskbar(!!this.appState.getUndetectable());
    } catch (e) {
      // Non-fatal: worst case the taskbar button remains, exactly as before.
      console.error('[WindowHelper] setSkipTaskbar failed:', e);
    }
  }

  /**
   * Linux: the launcher leaves the taskbar/dock while Undetectable is on, and
   * whenever "Hide taskbar icon" is on (Natively stays in the tray).
   */
  private syncLinuxLauncherTaskbar(): void {
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return;
    try {
      win.setSkipTaskbar(this.appState.getHideDockIcon() || !!this.appState.getUndetectable());
    } catch (e) {
      console.error('[WindowHelper] setSkipTaskbar failed:', e);
    }
  }

  // Force-reapply the CURRENT content-protection state to every live window,
  // bypassing the dedupe guard in setContentProtection(). Needed because
  // app.dock.hide()/show() flips the macOS activation policy, which makes
  // WindowServer re-evaluate each NSWindow and can silently reset its
  // sharingType (the NSWindowSharingNone flag setContentProtection set). The
  // in-memory `this.contentProtection` is still correct, so the normal setter
  // would no-op — we must push the value to the OS again unconditionally.
  public reassertContentProtection(): void {
    this.applyContentProtection(this.contentProtection);
  }

  public setWindowDimensions(width: number, height: number): void {
    const activeWindow = this.getMainWindow(); // Gets currently focused/relevant window
    if (!activeWindow || activeWindow.isDestroyed()) return;

    const [currentX, currentY] = activeWindow.getPosition();
    const primaryDisplay = screen.getPrimaryDisplay();
    const workArea = primaryDisplay.workAreaSize;
    const maxAllowedWidth = Math.floor(workArea.width * 0.9);
    let newWidth = Math.min(width, maxAllowedWidth);
    let newHeight = Math.ceil(height);

    // setAspectRatio constrains USER drags only — Electron explicitly does not
    // apply it to programmatic setBounds/setSize. So any programmatic launcher
    // resize has to land on-ratio itself, or the 3:2 lock would hold for the
    // mouse and silently break here.
    if (activeWindow === this.launcherWindow) {
      const locked = clampSizeToAspectRatio(newWidth, newHeight);
      newWidth = locked.width;
      newHeight = locked.height;
    }

    const maxX = workArea.width - newWidth;
    const newX = Math.min(Math.max(currentX, 0), maxX);

    activeWindow.setBounds({
      x: newX,
      y: currentY,
      width: newWidth,
      height: newHeight,
    });

    // Update internal tracking if it's launcher
    if (activeWindow === this.launcherWindow) {
      this.launcherSize = { width: newWidth, height: newHeight };
      this.launcherPosition = { x: newX, y: currentY };
    }
  }

  // Dedicated method for overlay window resizing - decoupled from launcher
  public setOverlayDimensions(width: number, height: number): void {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return;

    const currentBounds = this.overlayWindow.getBounds();
    const currentContentSize = this.overlayWindow.getContentSize();
    const currentX = currentBounds.x;
    const currentY = currentBounds.y;
    const workArea = this.getDisplayWorkArea(currentBounds);
    const maxAllowedWidth = Math.floor(workArea.width * 0.9);
    const maxAllowedHeight = Math.floor(workArea.height * 0.9);
    const newWidth = Math.min(Math.max(width, 300), maxAllowedWidth); // min 300, max 90%
    const newHeight = Math.min(Math.max(height, 1), maxAllowedHeight); // min 1, max 90%
    const maxX = workArea.x + workArea.width - newWidth;
    const maxY = workArea.y + workArea.height - newHeight;
    const newX = Math.min(Math.max(currentX, workArea.x), maxX);
    const newY = Math.min(Math.max(currentY, workArea.y), maxY);

    if (
      Math.abs(newWidth - currentContentSize[0]) <= 1 &&
      Math.abs(newHeight - currentContentSize[1]) <= 1 &&
      newX === currentBounds.x &&
      newY === currentBounds.y
    ) {
      return;
    }

    this.overlayWindow.setBounds({ x: newX, y: newY, width: newWidth, height: newHeight });
    this.overlayBounds = this.overlayWindow.getBounds();
  }

  // X-ANCHORED overlay resize: the window's X origin (and the panel's screen
  // position — the panel is left-anchored in the window) NEVER moves across a
  // width change; only the RIGHT edge grows or shrinks. Because Chromium does
  // not sync setBounds to renderer paint on macOS, any resize that moves
  // painted pixels flashes for one frame — but a right-edge-only change
  // touches exclusively transparent region (expand: not yet painted; collapse:
  // already vacated by the settled CSS spring), so it is artifact-free.
  // Serves the 'update-content-dimensions-centered' IPC channel (historical
  // name kept to avoid churn across preload/renderer typings).
  // EDGE CASE: if the grown window would overflow the work area's right edge,
  // the X clamp below shifts the window left — that one case can show a
  // one-frame shift, same as any clamped move always could.
  //
  // RETURNS the size actually APPLIED after clamping. The renderer needs this:
  // it mirrors the same floor(workArea * 0.9) clamp locally, but the display it
  // measures (window.screen.availWidth) and the one this method measures
  // (the work area of the display the window sits on) can disagree — on a
  // multi-monitor setup they routinely do. Adopting the echoed value keeps the
  // renderer's panel width, the toggle anchor and the hover-gate margin locked
  // to the window that actually exists, instead of the one it asked for.
  public setOverlayDimensionsAnchored(
    width: number,
    height: number,
  ): { width: number; height: number } {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) {
      return { width, height };
    }

    const currentBounds = this.overlayWindow.getBounds();
    const currentContentSize = this.overlayWindow.getContentSize();
    const workArea = this.getDisplayWorkArea(currentBounds);
    const maxAllowedWidth = Math.floor(workArea.width * 0.9);
    const maxAllowedHeight = Math.floor(workArea.height * 0.9);
    const newWidth = Math.min(Math.max(width, 300), maxAllowedWidth);
    const newHeight = Math.min(Math.max(height, 1), maxAllowedHeight);
    traceOverlayResize('setOverlayDimensionsAnchored:request', {
      requested: { width, height },
      currentBounds,
      currentContentSize,
      workArea,
      maxAllowed: { width: maxAllowedWidth, height: maxAllowedHeight },
      computed: { width: newWidth, height: newHeight },
      clampedHeight: newHeight !== height,
    });

    // X-anchored: the origin stays put; only the right edge moves.
    const desiredX = currentBounds.x;

    const maxX = workArea.x + workArea.width - newWidth;
    const newX = Math.min(Math.max(desiredX, workArea.x), maxX);
    const maxY = workArea.y + workArea.height - newHeight;
    const newY = Math.min(Math.max(currentBounds.y, workArea.y), maxY);

    if (
      Math.abs(newWidth - currentContentSize[0]) <= 1 &&
      Math.abs(newHeight - currentContentSize[1]) <= 1 &&
      newX === currentBounds.x &&
      newY === currentBounds.y
    ) {
      traceOverlayResize('setOverlayDimensionsAnchored:noop', {
        requested: { width, height },
        currentBounds,
        currentContentSize,
        computed: { x: newX, y: newY, width: newWidth, height: newHeight },
      });
      return { width: currentContentSize[0], height: currentContentSize[1] };
    }

    // Atomic frame change: a single setBounds avoids the 1-frame split where
    // the OS window has the new size but the old origin (or vice versa), which
    // is what causes the shell to visibly slide and snap during code-expansion.
    this.overlayWindow.setBounds({ x: newX, y: newY, width: newWidth, height: newHeight });
    this.overlayBounds = this.overlayWindow.getBounds();
    const appliedContentSize = this.overlayWindow.getContentSize();
    traceOverlayResize('setOverlayDimensionsAnchored:applied', {
      requested: { width, height },
      appliedBounds: this.overlayBounds,
      contentSizeAfter: appliedContentSize,
    });
    return { width: appliedContentSize[0], height: appliedContentSize[1] };
  }

  // NOTE: the overlay window's width is FIXED FOR THE WHOLE LIFETIME OF AN
  // ANIMATION. It is born at OVERLAY_DEFAULT_WIDTH (732) and only ever changes
  // when the USER drags a resize handle (or on restore of a previously dragged
  // size) — never during the expand/contract spring, which stays CSS-only in
  // the renderer (the panel tweens collapsed↔expanded centered inside the
  // window). So every report arriving here DURING an animation is still
  // height-only (width delta 0): top-anchored, X never moves, no width
  // setBounds. See NativelyInterface.startTransition for the renderer side and
  // src/lib/overlayCustomSize.mjs for why the invariant is per-animation
  // rather than per-lifetime.

  public createWindow(): void {
    if (this.launcherWindow !== null) return; // Already created

    const primaryDisplay = screen.getPrimaryDisplay();
    const workArea = primaryDisplay.workArea;

    // The launcher is freely resizable but SHAPE-LOCKED to 3:2 (see
    // electron/utils/launcherAspect.ts). 1200x800 is that ratio.
    const width = LAUNCHER_DEFAULT_WIDTH;
    const height = LAUNCHER_DEFAULT_HEIGHT;

    // Calculate centered X, and top-centered Y (5% from top)
    const x = Math.round(workArea.x + (workArea.width - width) / 2);
    // Ensure y is at least workArea.y (don't go offscreen top)
    const topMargin = Math.round(workArea.height * 0.05);
    const y = Math.round(workArea.y + topMargin);

    // --- 1. Create Launcher Window ---
    const isMac = process.platform === 'darwin';

    const launcherSettings: Electron.BrowserWindowConstructorOptions = {
      width: width,
      height: height,
      x: x,
      y: y,
      // Min size is 3:2 as well (600x400). A non-3:2 minimum would fight the
      // aspect lock at the smallest corner drag.
      minWidth: LAUNCHER_MIN_WIDTH,
      minHeight: LAUNCHER_MIN_HEIGHT,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'preload.js'),
        scrollBounce: true,
        webSecurity: !isDev, // DEBUG: Disable web security only in dev
        // The launcher's boot reveal (the black logo splash handing over to the
        // launcher UI) is driven by Framer Motion, which advances only on
        // requestAnimationFrame. Chromium STOPS rAF outright — not throttles it,
        // stops it — for any window whose document is hidden, which on both
        // macOS and Windows includes a window merely covered by another app's
        // window, an app hidden with Cmd+H, and a window on an inactive Space or
        // virtual desktop. Timers are only throttled (~1Hz), so the splash's
        // dismissal timer still fires and React state still advances — but the
        // AnimatePresence exit never completes, so the full-screen black splash
        // is never unmounted, and the launcher underneath never leaves its
        // `initial` opacity 0. The window stays painted on the black logo until
        // the user brings it forward, which is the "the app only finishes
        // starting up if it has focus" report. Opting the launcher out of
        // background throttling keeps rAF running so the boot sequence completes
        // wherever the window happens to be. Same flag, same reason, as
        // SettingsWindowHelper and ModelSelectorWindowHelper.
        //
        // NOTE: this ALSO makes the Page Visibility API report this window as
        // 'visible' while it is hidden. See the usage-tick gate in
        // src/components/Launcher.tsx, which had to stop relying on it.
        backgroundThrottling: false,
      },
      show: false, // DEBUG: Force show -> Fixed white screen, now relies on ready-to-show
      // Platform-specific frame settings
      ...(isMac
        ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 14 } }
        : { frame: false, titleBarOverlay: false, autoHideMenuBar: true }),
      ...(isMac
        ? { vibrancy: 'under-window' as const, visualEffectState: 'followWindow' as const }
        : {}),
      // `transparent` is a creation-time-only BrowserWindow option, so it must
      // be true on every platform (not just macOS) for the Interface Opacity
      // preview to be able to punch through the window at runtime later — see
      // setLauncherOpacityPreview(). The window still starts fully opaque via
      // the solid `backgroundColor` below; only the mac vibrancy path used a
      // translucent material by default.
      transparent: true,
      hasShadow: true,
      // The launcher starts with the black logo splash. On macOS a black
      // native background hides any grey/white transparent-window flash
      // before the renderer paints, and the OS rounds the window frame itself
      // (titleBarStyle: 'hiddenInset'), so the black never squares off the
      // corners.
      //
      // WINDOWS/LINUX HAVE NO NATIVE ROUNDING for a frameless transparent
      // window — the corner radius is CSS on <body> (see index.css,
      // html[data-platform="win32"][data-window="launcher"]). An OPAQUE native
      // backgroundColor paints the window's full square rect *behind* that
      // rounded content, so the corners read as square no matter what the CSS
      // says. Transparent here, like every other window in the app
      // (settings/model-selector/overlay/cropper all use #00000000); the
      // flash it guarded against can't occur anyway, since the launcher is
      // created `show: false` and only revealed after the renderer paints.
      backgroundColor: isMac ? '#000000' : '#00000000',
      focusable: true,
      resizable: true,
      movable: true,
      center: true,
      icon: (() => {
        const isMac = process.platform === 'darwin';
        const isWin = process.platform === 'win32';
        const mode = this.appState.getDisguise();

        if (mode === 'none') {
          if (isMac) {
            return app.isPackaged
              ? path.join(process.resourcesPath, 'assets', 'icon.png')
              : path.resolve(__dirname, '../../assets/icon.png');
          } else if (isWin) {
            return app.isPackaged
              ? path.join(process.resourcesPath, 'assets/icons/win/icon.ico')
              : path.resolve(__dirname, '../../assets/icons/win/icon.ico');
          } else {
            return app.isPackaged
              ? path.join(process.resourcesPath, 'assets', 'icon.png')
              : path.resolve(__dirname, '../../assets/icon.png');
          }
        }

        // Disguise mode icons. Only the three known disguise modes map to a
        // fake icon; any unexpected value falls through to 'none' above, so we
        // never silently paint a terminal icon for an unrecognized mode.
        let iconName: string | null = null;
        if (mode === 'terminal') iconName = 'terminal.png';
        if (mode === 'settings') iconName = 'settings.png';
        if (mode === 'activity') iconName = 'activity.png';
        if (!iconName) {
          // Defensive: unknown mode — use the real app icon, matching 'none'.
          if (isMac) {
            return app.isPackaged
              ? path.join(process.resourcesPath, 'assets', 'icon.png')
              : path.resolve(__dirname, '../../assets/icon.png');
          } else if (isWin) {
            return app.isPackaged
              ? path.join(process.resourcesPath, 'assets/icons/win/icon.ico')
              : path.resolve(__dirname, '../../assets/icons/win/icon.ico');
          }
          return app.isPackaged
            ? path.join(process.resourcesPath, 'icon.png')
            : path.resolve(__dirname, '../../assets/icon.png');
        }

        const platformDir = isWin ? 'win' : 'mac';
        return app.isPackaged
          ? path.join(process.resourcesPath, `assets/fakeicon/${platformDir}/${iconName}`)
          : path.resolve(__dirname, `../../assets/fakeicon/${platformDir}/${iconName}`);
      })(),
    };

    console.log(`[WindowHelper] Icon Path: ${launcherSettings.icon}`);
    console.log(`[WindowHelper] Start URL: ${startUrl}`);

    try {
      this.launcherWindow = new BrowserWindow(launcherSettings);
      this.appState.recordNativeOomTrace('launcher-window-created', {
        window: 'launcher',
        webContentsId: this.launcherWindow.webContents.id,
        rendererPid: this.launcherWindow.webContents.getOSProcessId(),
      });
      console.log('[WindowHelper] BrowserWindow created successfully');
    } catch (err) {
      console.error('[WindowHelper] Failed to create BrowserWindow:', err);
      return;
    }

    this.launcherWindow.setContentProtection(this.contentProtection);
    // Apply the persisted undetectable state to the launcher's taskbar presence
    // now, at creation — a session that STARTS undetectable would otherwise show
    // a taskbar button until the user toggled the setting off and on again.
    this.syncLauncherTaskbarForStealth();

    // 3:2 SHAPE LOCK. The user can scale the launcher freely upward from the
    // 1200x800 minimum, but every user drag stays 3:2 — the OS constrains the
    // live resize itself (NSWindow.aspectRatio on macOS, WM_SIZING on Windows;
    // electron.d.ts tags platform-limited APIs with `@platform` and
    // setAspectRatio carries none, i.e. both platforms).
    //
    // No `extraSize`: the launcher is frameless on Windows and `hiddenInset` on
    // macOS, so content size == frame size and there is no chrome to exclude.
    //
    // Armed through setLauncherAspectLock, which dedupes: repeatedly pushing the
    // same constraint churns the native window frame for nothing. This lives
    // here, not in a one-shot init, because the 'closed' handler nulls
    // launcherWindow — a recreated launcher must re-arm.
    this.launcherAspectLockArmed = false;
    this.setLauncherAspectLock(true);

    // A/B KILL-SWITCH (2026-07-10): NATIVELY_DISABLE_ONBOARDING_ORCH=1 appends
    // ?noorch=1, which makes App.tsx skip orch.start() entirely (no drain loop,
    // no onboarding toasters). The onboarding orchestrator's drain loop was
    // bisected to the 2026-07-04 native-memory-leak regression; this switch lets
    // the same build be run with the orchestrator ON vs OFF to confirm the leak
    // source in the field. The loop is now setTimeout-based (fixed), so this is
    // a confirmation/rollback lever, not the fix itself.
    const noOrchSuffix = process.env.NATIVELY_DISABLE_ONBOARDING_ORCH === '1' ? '&noorch=1' : '';
    if (noOrchSuffix) console.warn('[LeakTest] NATIVELY_DISABLE_ONBOARDING_ORCH=1 → launcher with ?noorch=1 (onboarding orchestrator OFF)');

    // DEV-ONLY launcher mount isolation for native-OOM bisection. This preserves
    // the launcher shell and normal production behavior while allowing a valid
    // Vite run to exclude either onboarding alone, all root-level surfaces, or
    // (via 'shell') skip the React root entirely (src/main.tsx).
    const requestedIsolation = process.env.NATIVELY_LAUNCHER_ISOLATION;
    const launcherIsolation = isDev && (
      requestedIsolation === 'shell' ||
      requestedIsolation === 'onboarding' ||
      requestedIsolation === 'global-surfaces' ||
      requestedIsolation === 'permissions-toaster' ||
      requestedIsolation === 'no-modals'
    ) ? requestedIsolation : '';
    const isolationSuffix = launcherIsolation ? `&isolate=${launcherIsolation}` : '';
    if (launcherIsolation) {
      this.appState.recordNativeOomTrace('launcher-isolation-selected', {
        window: 'launcher',
        isolation: launcherIsolation,
      });
      console.warn(`[LeakTest] NATIVELY_LAUNCHER_ISOLATION=${launcherIsolation} → launcher isolation enabled`);
    }

    // The review modal deliberately force-opens in development for UI iteration.
    // This switch keeps every other launcher surface unchanged while excluding
    // only that dev convenience mount during a native-memory A/B run.
    const reviewOffSuffix = isDev && process.env.NATIVELY_DISABLE_DEV_REVIEW === '1' ? '&review=off' : '';
    if (reviewOffSuffix) console.warn('[LeakTest] NATIVELY_DISABLE_DEV_REVIEW=1 → dev review modal disabled');

    const launcherUrl = `${startUrl}?window=launcher${noOrchSuffix}${isolationSuffix}${reviewOffSuffix}`;

    let launcherLoadRetries = 0;
    const MAX_LAUNCHER_LOAD_RETRIES = 10;

    // Reset the retry budget only when a load ACTUALLY succeeds, so a LATER
    // transient failure (e.g. an HMR blip mid-session) gets its own fresh
    // budget instead of being starved by earlier retries.
    //
    // This MUST NOT hang off `did-finish-load` (2026-09-03): when a load fails,
    // Chromium commits its own error page, and that error page fires
    // `did-finish-load` too. Resetting there made every failure go
    // 0 -> 1 -> (error page finishes) -> 0, so the counter never passed 1 and
    // MAX_LAUNCHER_LOAD_RETRIES was unreachable — an unbounded 1 Hz navigation
    // loop for as long as the dev server stayed down (measured 2026-09-03:
    // 39 retries in 40s, and 1447 over 29min in a prior session log, every one
    // of them logged "1/10"). `loadURL()`'s promise rejects on a failed load,
    // so its resolution is the only trustworthy success signal here.
    const loadLauncher = (): void => {
      const win = this.launcherWindow;
      if (!win || win.isDestroyed()) return;
      win
        .loadURL(launcherUrl)
        .then(() => {
          launcherLoadRetries = 0;
          console.log('[WindowHelper] loadURL success');
        })
        .catch((e) => {
          console.error('[WindowHelper] Failed to load URL:', e);
        });
    };

    loadLauncher();

    this.launcherWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      console.error(`[WindowHelper] did-fail-load: ${errorCode} ${errorDescription}`);
      // DEV SELF-HEAL (2026-07-10): in dev, the renderer loads from the Vite
      // server at http://127.0.0.1:5180. If that server is momentarily
      // unavailable (a slow first `npm start`, an HMR reconnect, or a stale
      // server from a prior run being replaced), the load fails and — with no
      // retry — the window stays permanently black (its native backgroundColor).
      // That is the "loads fine the first time, then stuck at the logo/black
      // screen on subsequent launches" symptom on Windows dev. A bounded retry
      // converts "permanent black" into "black for ~1s, then loads."
      //
      // errorCode -3 = ERR_ABORTED (a superseded/intentional nav — do NOT retry).
      if (isDev && errorCode !== -3 && launcherLoadRetries < MAX_LAUNCHER_LOAD_RETRIES) {
        launcherLoadRetries += 1;
        console.warn(`[WindowHelper] dev: retrying launcher load (${launcherLoadRetries}/${MAX_LAUNCHER_LOAD_RETRIES}) in 1s…`);
        setTimeout(() => {
          // Retries route through loadLauncher() so a successful retry resets
          // the budget; a failed one falls back into this handler.
          loadLauncher();
        }, 1000);
      }
    });

    this.launcherWindow.webContents.on('did-finish-load', () => {
      const launcher = this.launcherWindow;
      if (!launcher || launcher.isDestroyed()) return;
      const rendererPid = launcher.webContents.getOSProcessId();
      this.appState.recordNativeOomTrace('launcher-did-finish-load', {
        window: 'launcher',
        webContentsId: launcher.webContents.id,
        rendererPid,
      });
      this.appState.armNativeOomContentTrace(rendererPid);
    });

    // Pipe renderer-side diagnostics into the main-process log file. Without
    // this, a "stuck at logo" hang or a renderer crash leaves NO trace in
    // ~/Documents/natively_debug.log — the renderer's console, uncaught JS
    // errors, crashes, and hangs are otherwise invisible to us. This is the
    // difference between "the app is stuck and we can't tell why" and a log
    // line naming the exact failing module/line on the user's machine.
    this.attachRendererDiagnostics(this.launcherWindow, 'launcher');

    // DIAGNOSTIC (2026-07-11): NATIVELY_OPEN_DEVTOOLS=1 force-opens the launcher
    // DevTools DETACHED (survives a renderer hang, unlike an in-window panel).
    // For debugging the "window appears then freezes / renderer not responsive"
    // report: open the Performance tab and record during the freeze — a single
    // long yellow Scripting block = a JS main-thread loop; a flat gap with no JS
    // = a compositor/GPU stall (the software-compositing blur path). Detached so
    // it stays usable even when the launcher renderer stops pumping its loop.
    if (process.env.NATIVELY_OPEN_DEVTOOLS === '1') {
      try {
        this.launcherWindow.webContents.openDevTools({ mode: 'detach' });
        console.warn('[Diag] NATIVELY_OPEN_DEVTOOLS=1 → launcher DevTools opened (detached)');
      } catch (e: any) {
        console.warn('[Diag] openDevTools failed:', e?.message || e);
      }
    }

    // --- 2. Create Overlay Window (Hidden initially) ---
    // Always start centered on the primary display so the OS (macOS NSUserDefaults /
    // Windows DWM) cannot restore the previous session's cached window position.
    // The in-memory `overlayBounds` is already null here, so `switchToOverlay()`
    // will also fall back to centered logic — but providing explicit x/y in the
    // constructor is the only reliable guard against OS-level position persistence.
    const overlayDefaultX = Math.floor(
      workArea.x + (workArea.width - WindowHelper.OVERLAY_DEFAULT_WIDTH) / 2,
    );
    // + PILL_STACK_OFFSET: the pill lives in its own window ABOVE this one,
    // so the shell starts one pill-stack lower to leave it room — the pill
    // then lands where the old single window's top edge used to be.
    const overlayDefaultY = Math.floor(
      workArea.y +
        workArea.height * WindowHelper.OVERLAY_DEFAULT_TOP_RATIO +
        WindowHelper.PILL_STACK_OFFSET,
    );

    const overlaySettings: Electron.BrowserWindowConstructorOptions = {
      width: WindowHelper.OVERLAY_DEFAULT_WIDTH,
      height: WindowHelper.OVERLAY_BIRTH_HEIGHT,
      x: overlayDefaultX,
      y: overlayDefaultY,
      minWidth: 300,
      minHeight: 1,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'preload.js'),
        scrollBounce: true,
      },
      show: false,
      frame: false, // Frameless
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      focusable: true,
      resizable: false, // Enforce automatic resizing only
      movable: true,
      skipTaskbar: true, // Don't show separately in dock/taskbar
      hasShadow: false, // Prevent shadow from adding perceived size/artifacts
      // macOS NSPanel + nonactivating: lets the overlay become the key window
      // (and receive keystrokes for the chat input) without activating Natively
      // in the dock / menu bar / screen-share, so the user's foreground app
      // stays "in front." Required for the chat:focusInput stealth-typing path.
      // Windows/Linux fall back to a regular focusable window.
      ...(isMac ? { type: 'panel' as const } : {}),
    };

    this.overlayWindow = new BrowserWindow(overlaySettings);
    this.keepOutOfOverviewLinux(this.overlayWindow);
    // Windows counterpart of the mac panel treatment above: WS_EX_NOACTIVATE
    // (setFocusable(false)) so clicking the overlay/buttons never activates
    // Natively — the user's meeting app keeps foreground focus, exactly like
    // becomesKeyOnlyIfNeeded on macOS. The window is NEVER focused; typing goes
    // through the WH_KEYBOARD_LL stealth hook (StealthKeyboardManager), same as
    // the macOS CGEventTap. No-op on macOS/Linux.
    if (attachNoActivate(this.overlayWindow)) {
      // Startup breadcrumb: lets a debug log positively confirm the running
      // process has the no-activate build (a stale process is the #1 cause of
      // "still steals focus" reports — the bundle is only read at launch).
      console.log('[WindowHelper] Windows no-activate policy applied to overlay');
    }
    // Follows undetectable mode (see applyContentProtection): protected from
    // screen capture only while that mode is ON. Note the native stealth module
    // force-applies NSWindowSharingNone on 'ready-to-show' regardless of mode;
    // this JS push is what restores NSWindowSharingReadOnly in normal mode.
    this.overlayWindow.setContentProtection(this.contentProtection);
    // Apply the current mouse-interaction policy to the NEW window. Without
    // this, a window (re)created while stealth passthrough is ON would start
    // fully interactive — silently breaking passthrough until the next toggle.
    this.syncOverlayInteractionPolicy();

    // Register the overlay as the sole recipient of stealth captured-key
    // broadcasts. Without this, captured keystrokes fan out to ALL windows
    // (settings, cropper, etc.) — silent privacy/security exposure. Applies on
    // BOTH desktop platforms now: macOS CGEventTap and the Windows
    // WH_KEYBOARD_LL hook route keystrokes through the same manager, so the
    // overlay must be the registered sink on Windows too.
    if (process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux') {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
        StealthKeyboardManager.getInstance().setOverlayWindow(this.overlayWindow);
      } catch (e) {
        console.error('[WindowHelper] failed to register overlay with StealthKeyboardManager:', e);
      }
    }

    if (process.platform === 'darwin') {
      // Never through the raw API: it hides the Dock tile as a side effect
      // (see utils/macDockPolicy.ts — the duplicate-Dock-icon bug).
      setVisibleOnAllWorkspacesKeepingDock(this.overlayWindow, true, true);
      this.overlayWindow.setHiddenInMissionControl(true);
      this.overlayWindow.setAlwaysOnTop(true, 'floating');

      // Apply Spotlight/Alfred-grade stealth attributes that Electron does not
      // expose: becomesKeyOnlyIfNeeded (clicks on buttons / surfaces don't
      // promote the panel to key window → user's foreground app keeps key
      // state in the dock, menu bar, screen-share, focus-followers),
      // hidesOnDeactivate=NO, and the right collectionBehavior. Without this,
      // ANY click on the overlay (button, input, anywhere) activates Natively
      // and dims the user's foreground app — even with type:'panel' set.
      //
      // DEFERRED to `ready-to-show`: getNativeWindowHandle() returns the
      // NSView pointer immediately after `new BrowserWindow`, but the view's
      // [NSView window] may briefly be nil before Electron finishes attaching
      // the view to its NSWindow. Calling now races and the Rust side returns
      // "NSView has no associated NSWindow" → silent fallback to plain panel.
      // ready-to-show fires AFTER the NSWindow is attached and the renderer
      // has performed its first paint, so the window is guaranteed live.
      //
      // Optional: requires the rebuilt native module (npm run build:native).
      // If the binary predates this method we silently skip; clicks will still
      // soft-activate the panel as before but type:'panel' alone keeps the
      // dock icon out of the way. Existing users see no regression.
      this.overlayWindow.once('ready-to-show', () => {
        if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return;
        try {
          // eslint-disable-next-line @typescript-eslint/no-var-requires
          const { loadNativeModule } = require('./audio/nativeModuleLoader');
          const native = loadNativeModule();
          if (native && typeof native.applyStealthToWindow === 'function') {
            native.applyStealthToWindow(this.overlayWindow.getNativeWindowHandle());
            console.log('[WindowHelper] Applied stealth NSPanel attributes to overlay');
          } else {
            console.warn(
              '[WindowHelper] applyStealthToWindow unavailable — rebuild native module (npm run build:native) for full stealth',
            );
          }
        } catch (e) {
          console.error('[WindowHelper] Failed to apply stealth attributes:', e);
        }
      });
    } else if (process.platform === 'win32' || process.platform === 'linux') {
      // 'floating' level (HWND_TOPMOST baseline) is not enough to render above
      // fullscreen browser windows (F11). 'screen-saver' uses a higher TOPMOST
      // priority that wins against window-mode fullscreen apps. macOS uses
      // visibleOnFullScreen above; Windows has no equivalent flag, so the level
      // itself is what controls fullscreen visibility. See issue #167.
      // Linux X11: the same call sets _NET_WM_STATE_ABOVE.
      this.overlayWindow.setAlwaysOnTop(true, 'screen-saver');
      if (process.platform === 'linux') {
        // X11: follow the user across virtual desktops, the Spaces behaviour
        // macOS gets above. Wayland compositors ignore both requests; there the
        // overlay is pinned through the compositor where it allows it.
        setVisibleOnAllWorkspacesKeepingDock(this.overlayWindow, true, true);
        this.pinOverlayViaCompositor(this.overlayWindow);
      }
    }

    this.overlayWindow.loadURL(`${startUrl}?window=overlay`).catch((e) => {
      console.error('[WindowHelper] Failed to load Overlay URL:', e);
    });

    this.attachRendererDiagnostics(this.overlayWindow, 'overlay');

    // --- 2b. Overlay auxiliary windows (pill + resize toggle) ---
    this.createOverlayAuxWindows(startUrl);

    // --- 3. Startup Sequence ---
    this.launcherWindow.once('ready-to-show', () => {
      this.switchToLauncher();
      this.setWindowVisible(true);
    });

    this.setupWindowListeners();
  }

  /**
   * Route a window's renderer-side diagnostics into the main-process log so a
   * "stuck at logo" hang or a renderer crash is diagnosable from
   * ~/Documents/natively_debug.log alone — no DevTools, no remote debugging.
   *
   * Captures, per window:
   *   - console-message      → renderer console output (React errors, warnings,
   *                            our own console.error from ErrorBoundary etc.).
   *                            Levels: 0=verbose 1=info 2=warning 3=error; we
   *                            only forward warning+error to keep the log lean.
   *   - render-process-gone  → the actual CRASH signal (SIGSEGV/OOM/killed).
   *                            Names the reason + exitCode — this is what tells
   *                            us "the renderer died" vs "the renderer hung".
   *   - unresponsive         → the HANG signal ("stuck at logo"): the renderer
   *                            stopped pumping its event loop. Paired with
   *                            'responsive' so we can see if it recovered.
   *   - did-finish-load / dom-ready → positive proof the React bundle actually
   *                            evaluated (the log previously had no such marker,
   *                            so we couldn't tell mount-failure from hang).
   *   - preload-error        → a throw inside preload.js (would leave the
   *                            renderer with no window.electronAPI → white/stuck
   *                            screen with no other trace).
   */
  private attachRendererDiagnostics(win: BrowserWindow, tag: string): void {
    // A page that loaded without its preload bridge is dead until reloaded.
    require('./preloadBridgeGuard').attachPreloadBridgeGuard(win, tag);
    try {
      const wc = win.webContents;

      wc.on('did-finish-load', () => {
        console.log(`[Renderer:${tag}] did-finish-load (bundle evaluated)`);
        // The Interface Opacity live-preview (see setLauncherOpacityPreview)
        // toggles the launcher window's native vibrancy/background/shadow
        // outside of React — those native properties survive a same-window
        // reload (e.g. the render-process-gone auto-recovery path in
        // main.ts), but the fresh renderer always boots with its preview
        // React state at rest (not mid-drag). Force the native state back to
        // "not previewing" on every load so a crash/reload mid-drag can never
        // leave the window stuck transparent/shadowless.
        if (tag === 'launcher') {
          this.setLauncherOpacityPreview(false);
        }
      });

      wc.on('dom-ready', () => {
        console.log(`[Renderer:${tag}] dom-ready`);
      });

      // console-message event: Electron changed this signature in v35. Old API
      // (≤34) passed positional args (event, level:number, message, line,
      // sourceId); new API (≥35) passes a single Event object with string
      // `level` ('info'|'warning'|'error'|'debug'), `message`, `lineNumber`,
      // `sourceId`. Support BOTH so this works whether or not the Electron bump
      // is merged. Only surface warning+ to avoid flooding the log.
      wc.on('console-message', (...args: any[]) => {
        let label: 'WARN' | 'ERROR' | null = null;
        let message = '';
        let line: number | undefined;
        let sourceId: unknown;
        const first = args[0];
        if (first && typeof first === 'object' && ('level' in first) && typeof first.level === 'string') {
          // New (≥35) object form.
          const lvl = first.level as string;
          if (lvl !== 'warning' && lvl !== 'error') return;
          label = lvl === 'error' ? 'ERROR' : 'WARN';
          message = first.message ?? '';
          line = first.lineNumber;
          sourceId = first.sourceId;
        } else {
          // Old (≤34) positional form: (event, level, message, line, sourceId).
          const level = args[1] as number;
          if (typeof level !== 'number' || level < 2) return;
          label = level === 3 ? 'ERROR' : 'WARN';
          message = args[2] ?? '';
          line = args[3];
          sourceId = args[4];
        }
        // sourceId can be a long file:// path; keep only the tail for readability.
        const src = typeof sourceId === 'string' ? sourceId.split('/').pop() : sourceId;
        console.error(`[Renderer:${tag}] console.${label} ${message} (${src}:${line})`);
      });

      wc.on('render-process-gone', (_event, details) => {
        if (tag === 'launcher') {
          this.appState.recordNativeOomTrace('launcher-render-process-gone', {
            window: 'launcher',
            webContentsId: wc.id,
            rendererPid: wc.getOSProcessId(),
            reason: typeof details?.reason === 'string' ? details.reason : 'unknown',
            exitCode: typeof details?.exitCode === 'number' ? details.exitCode : 0,
          });
          this.appState.stopNativeOomContentTrace('launcher-render-process-gone');
        }
        console.error(
          `[Renderer:${tag}] RENDER-PROCESS-GONE reason=${details?.reason} exitCode=${details?.exitCode}`,
        );
      });

      wc.on('preload-error', (_event, preloadPath, error) => {
        console.error(
          `[Renderer:${tag}] PRELOAD-ERROR in ${preloadPath}: ${error?.stack || error?.message || String(error)}`,
        );
      });

      win.on('unresponsive', () => {
        console.error(`[Renderer:${tag}] UNRESPONSIVE — renderer stopped pumping its event loop (hang / "stuck at logo")`);
      });

      win.on('responsive', () => {
        console.log(`[Renderer:${tag}] responsive again (recovered from hang)`);
      });
    } catch (e) {
      // Diagnostics attachment must never break window creation.
      console.warn(`[WindowHelper] attachRendererDiagnostics(${tag}) failed (non-fatal):`, e);
    }
  }

  private setupWindowListeners(): void {
    if (!this.launcherWindow) return;

    // Suppress Windows system context menu on right-click (title bar)
    this.launcherWindow.on('system-context-menu', (e, point) => {
      e.preventDefault();
      if (!this.appState.getUndetectable()) {
        this.showContextMenu(this.launcherWindow!, point);
      }
    });

    this.launcherWindow.on('move', () => {
      if (this.launcherAnimating) return;
      if (this.launcherWindow) {
        this.refreshLauncherMinimum(screen.getDisplayMatching(this.launcherWindow.getBounds()).workArea);
        const bounds = this.launcherWindow.getBounds();
        this.launcherPosition = { x: bounds.x, y: bounds.y };
        this.appState.settingsWindowHelper.reposition(bounds);
        this.rememberLauncherNormalBounds();
      }
    });

    this.launcherWindow.on('resize', () => {
      // Our own maximize/restore animation fires this ~14 times in 220ms.
      // Running the reposition + tracking + ratio enforcement on every frame is
      // precisely what makes an animated resize stutter; animateLauncherBounds
      // runs all of it once when the animation settles.
      if (this.launcherAnimating) return;
      if (this.launcherWindow) {
        const bounds = this.launcherWindow.getBounds();
        this.launcherSize = { width: bounds.width, height: bounds.height };
        this.appState.settingsWindowHelper.reposition(bounds);

        // Catch-all for every size the OS imposes WITHOUT going through a
        // WM_SIZING drag — where setAspectRatio does not apply. Measured on
        // Windows 11: native maximize lands 1536x864 (16:9) on a 16:9 display,
        // i.e. Win+Up / title-bar double-click / snap escape the lock unless
        // corrected here. Live corner drags are already on-ratio, so this is a
        // no-op for them.
        this.enforceLauncherAspectRatio();

        // A user drag while zoomed leaves the zoom state stale (the window is
        // no longer at the zoom bounds), which would show a "restore" icon for
        // a window that isn't zoomed. Drop the flag as soon as the size moves
        // off the zoom size; the toggle then reads as "maximize" again.
        if (this.launcherZoomed && !this.launcherRatioCorrecting) {
          const zoomed = zoomedLauncherBounds(this.getDisplayWorkArea(bounds));
          if (
            Math.abs(bounds.width - zoomed.width) > 2 ||
            Math.abs(bounds.height - zoomed.height) > 2
          ) {
            this.launcherZoomed = false;
            this.emitLauncherMaximizedState(false);
          }
        }

        // Same staleness problem as launcherZoomed above, but for a fill: if the
        // window leaves its filled bounds by any route other than the maximize
        // button (a drag, a display change), launcherFilled was previously never
        // cleared — which permanently disables enforceLauncherAspectRatio()'s
        // `if (this.launcherFilled) return` guard for the rest of the session.
        if (this.launcherFilled && !this.launcherRatioCorrecting) {
          const workArea = this.getDisplayWorkArea(bounds);
          if (
            Math.abs(bounds.width - workArea.width) > 2 ||
            Math.abs(bounds.height - workArea.height) > 2
          ) {
            this.launcherFilled = false;
            this.emitLauncherMaximizedState(false);
          }
        }

        this.rememberLauncherNormalBounds();
      }
    });

    // On Windows/Linux: intercept close and hide to tray instead of quitting,
    // unless the app is actually quitting (e.g. from tray "Quit" menu).
    //
    // DEV EXCEPTION (2026-07-10): in dev, hide-to-tray leaves a headless
    // electron process alive after you close the window. When you then Ctrl+C
    // the `npm start` terminal, Windows does not reliably deliver SIGINT/SIGTERM
    // to that GUI process, so it survives as a ZOMBIE holding the single-instance
    // lock, port 5180, and open natively.db-wal/-shm handles. The NEXT `npm start`
    // then either self-exits on the lost lock or loads a dead dev server →
    // "loads once, then stuck at logo/black forever." In dev we therefore let a
    // window close actually quit the app, so no zombie survives between runs.
    //
    // NO-TRAY RULE (2026-09-12, three Windows reviews "closing the app doesn't
    // work / only in Task Manager"): undetectable mode destroys the tray and
    // removes the taskbar button, so X quits there by default. A user who
    // turns "Quit on close in Undetectable mode" off gets a hide instead, but
    // only while Toggle Visibility is registered to bring the launcher back.
    // Decision table: src/lib/launcherCloseDecision.mjs.
    if (process.platform !== 'darwin') {
      this.launcherWindow.on('close', (e) => {
        const decision = decideLauncherClose({
          platform: process.platform,
          isDev,
          quitting: this.appState.isQuitting(),
          hasTray: this.appState.hasTray(),
          ...this.undetectableCloseInputs(),
        });
        if (decision === 'close') return;
        if (decision === 'quit') {
          // Let this close proceed and quit the app. app.quit() drives the
          // same before-quit path the tray "Quit" item uses, so the overlay
          // windows (which would otherwise keep window-all-closed from firing)
          // are torn down with it.
          this.appState.setQuitting(true);
          app.quit();
          return;
        }
        e.preventDefault();
        this.launcherWindow?.hide();
        this.setWindowVisible(false);
      });

      // Sync maximize state to renderer so WindowControls stays in sync (Windows/Linux only).
      // These fire both for the in-app maximize button (allowed to be non-3:2)
      // and for OS-initiated maximizes such as Win+Up or edge snap (corrected
      // back to 3:2 by enforceLauncherAspectRatio).
      this.launcherWindow.on('maximize', () => {
        const launcher = this.launcherWindow;
        // enforceLauncherAspectRatio() converts an OS maximize into the 3:2
        // zoom box; while that correction runs it owns the zoom state.
        if (this.launcherRatioCorrecting) return;
        this.launcherZoomed = false;
        if (launcher && !launcher.isDestroyed()) {
          this.appState.recordNativeOomOutboundIpc(launcher.webContents.id, 'window-maximized-changed', [true]);
          launcher.webContents.send('window-maximized-changed', true);
        }
      });
      this.launcherWindow.on('unmaximize', () => {
        const launcher = this.launcherWindow;
        // Our own correction calls unmaximize() on the way to the 3:2 zoom box;
        // that is not the user leaving the zoomed state.
        if (this.launcherRatioCorrecting) return;
        this.launcherZoomed = false;
        if (launcher && !launcher.isDestroyed()) {
          this.appState.recordNativeOomOutboundIpc(launcher.webContents.id, 'window-maximized-changed', [false]);
          launcher.webContents.send('window-maximized-changed', false);
        }
      });
    }

    this.trackLauncherMinimize(this.launcherWindow);

    this.launcherWindow.on('closed', () => {
      this.cancelLauncherResizeAnimation();
      this.appState.recordNativeOomTrace('launcher-window-closed', { window: 'launcher' });
      this.appState.stopNativeOomContentTrace('launcher-window-closed');
      this.launcherWindow = null;
      // Reset so a later launcher recreation doesn't inherit a stale "preview
      // active" flag with no corresponding transparent/vibrancy-off window.
      this.launcherOpacityPreviewActive = false;
      // Same for the 3:2 zoom state — a recreated launcher starts at the
      // default 3:2 size, not zoomed, with no restore bounds to return to.
      this.launcherZoomed = false;
      this.launcherNormalBounds = null;
      this.launcherFilled = false;
      this.launcherAspectLockArmed = false;
      // If launcher closes, we should probably quit app or close overlay
      if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
        this.overlayWindow.close();
      }
      this.overlayWindow = null;
      this.setWindowVisible(false);
    });

    // Listen for overlay close (e.g. Cmd+W). Never truly destroy it — either
    // hide it (during a meeting) or switch back to launcher (between meetings).
    if (this.overlayWindow) {
      this.overlayWindow.on('move', () => {
        if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
          this.overlayBounds = this.overlayWindow.getBounds();
        }
      });

      this.overlayWindow.on('resize', () => {
        if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
          this.overlayBounds = this.overlayWindow.getBounds();
        }
      });

      this.overlayWindow.on('system-context-menu', (e, point) => {
        e.preventDefault();
        if (!this.appState.getUndetectable()) {
          this.showContextMenu(this.overlayWindow!, point);
        }
      });

      // Re-assert always-on-top on blur (Windows only). Screen-sharing tools
      // (Zoom, Lark, Teams, etc.) hook the DWM compositor and can demote even
      // HWND_TOPMOST windows below their shared content layer. Re-applying the
      // 'screen-saver' level on every blur keeps the overlay above the share
      // surface. Skipped on macOS — re-asserting setAlwaysOnTop there triggers
      // [NSApp activate], which steals focus from the underlying app. See #130.
      if (process.platform === 'win32') {
        this.overlayWindow.on('blur', () => {
          if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return;
          if (!this.overlayWindow.isVisible()) return;
          this.overlayWindow.setAlwaysOnTop(true, 'screen-saver');
          this.raiseOverlayAuxWindows();
        });
        // Without the no-activate policy (no stealth hook) a click or focus()
        // activates the overlay, and Windows brings an activated window to the
        // front of its band, over the pill and toggle.
        this.overlayWindow.on('focus', () => this.raiseOverlayAuxWindows());
      }

      this.overlayWindow.on('close', (e) => {
        // During app quit this close comes from Electron's CloseAllWindows
        // sweep (before-quit has already run the destructive teardown).
        // Preventing it would CANCEL the quit and leave a windowless,
        // post-teardown process alive on macOS — so let it proceed.
        if (this.appState.isQuitting()) {
          return;
        }
        if (this.overlayWindow?.isVisible()) {
          e.preventDefault();
          if (this.appState.getIsMeetingActive()) {
            // Meeting running — just hide the overlay; user can resume from the
            // launcher's "Meeting ongoing" button which calls setWindowMode('overlay').
            this.hideOverlay();
          } else {
            this.switchToLauncher();
          }
        }
      });
    }
  }

  // Helper to get whichever window should be treated as "Main" for IPC
  public getMainWindow(): BrowserWindow | null {
    if (this.currentWindowMode === 'overlay' && this.overlayWindow) {
      return this.overlayWindow;
    }
    return this.launcherWindow;
  }

  // Specific getters if needed
  public getLauncherWindow(): BrowserWindow | null {
    return this.launcherWindow;
  }
  public getOverlayWindow(): BrowserWindow | null {
    return this.overlayWindow;
  }
  public getCurrentWindowMode(): 'launcher' | 'overlay' {
    return this.currentWindowMode;
  }

  // Clears the remembered overlay position so the next switchToOverlay() call
  // opens at the default centered position (called on new meeting start).
  public resetOverlayPosition(): void {
    this.overlayBounds = null;
    console.log('[WindowHelper] Overlay position reset to default for next meeting.');
  }

  public getLastOverlayBounds(): Electron.Rectangle | null {
    // If no in-memory bounds exist, return null to signify no user-initiated movement.
    if (this.overlayBounds) return { ...this.overlayBounds };
    return null;
  }

  public getLastOverlayDisplayId(): number | null {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return null;
    const bounds = this.overlayWindow.getBounds();
    return screen.getDisplayMatching(bounds).id;
  }

  public isVisible(): boolean {
    return this.isWindowVisible;
  }

  /**
   * Called when the main window (launcher or overlay) is shown or hidden, by
   * any path: Toggle Visibility, the tray, a screenshot's brief hide, a mode
   * switch; and when the overlay collapses or expands. The argument is the
   * window's own visibility (isVisible()). The phone mirror's Show / Hide
   * button reads it (#667).
   */
  public onVisibilityChange(listener: ((visible: boolean) => void) | null): void {
    this.visibilityListener = listener;
  }

  private setWindowVisible(visible: boolean): void {
    if (this.isWindowVisible === visible) return;
    this.isWindowVisible = visible;
    this.notifyVisibilityListener();
  }

  /**
   * A minimized launcher is off screen: Toggle Visibility (Cmd/Ctrl+B), the
   * dock click and the phone's Show / Hide (#667) read the visibility flag.
   * Left at "shown", the first Cmd/Ctrl+B only hid a window already gone and
   * the phone offered Hide. Both platforms: the in-app minimize button,
   * Cmd+M, Win+Down and the taskbar all end in 'minimize', and the dock or
   * taskbar restore comes back through 'restore'. Launcher mode only: in
   * overlay mode the launcher is hidden anyway and the overlay owns the flag.
   */
  private trackLauncherMinimize(win: BrowserWindow): void {
    win.on('minimize', () => {
      if (this.currentWindowMode === 'launcher') this.setWindowVisible(false);
    });
    win.on('restore', () => {
      if (this.currentWindowMode !== 'launcher' || win.isDestroyed()) return;
      if (!win.isMinimized()) this.setWindowVisible(true);
    });
  }

  private notifyVisibilityListener(): void {
    try {
      this.visibilityListener?.(this.isWindowVisible);
    } catch (err) {
      console.warn('[WindowHelper] visibility listener failed:', err);
    }
  }

  // "Maximized" for the launcher means EITHER our ratio-preserving zoom (the
  // WindowControls button path, which never calls native maximize) or a real
  // OS-initiated maximize (Win+Up / snap). Reporting only isMaximized() would
  // leave the restore icon permanently wrong once zoom replaced maximize.
  public isMainWindowMaximized(): boolean {
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return false;
    // Three ways to be "big": the button's setBounds fill (the OS knows nothing
    // about it, so it must be tracked), our 3:2 zoom, or a real OS maximize.
    return this.launcherFilled || this.launcherZoomed || win.isMaximized();
  }

  public hideMainWindow(): void {
    // Hiding the overlay (Cmd/Ctrl+B toggle-visibility, screenshot hide) must
    // disengage stealth typing for the same reason as hideOverlay/switchTo-
    // Launcher: the hook swallows keystrokes system-wide and its only "engaged"
    // indicator is in the now-hidden overlay UI. This path hides the overlay
    // directly (overlayWindow.hide() below) rather than via hideOverlay(), so it
    // needs its own stop. No-op if not engaged.
    this.stopStealthTyping();
    // Do NOT call setOpacity(0) before hide() on macOS — it causes WindowServer to
    // re-register the app as a regular window, breaking undetectable/stealth mode
    // (fixed in v2.0.8, regressed when opacity was re-added for screenshot flash).
    // Screenshot capture already waits 80ms after hide() for compositor flush.
    if (process.platform === 'win32') {
      this.launcherWindow?.setOpacity(0);
      this.overlayWindow?.setOpacity(0);
      // Aux windows carry the same on-screen chrome (pill/toggle) that used
      // to live inside the shielded overlay window — zero them too so a
      // capture frame during the hide can't leak them.
      this.pillWindow?.setOpacity(0);
      this.toggleWindow?.setOpacity(0);
    }
    this.launcherWindow?.hide();
    // Hide the aux chrome explicitly and BEFORE the overlay body. This path
    // feeds screenshot capture, which waits a fixed 80ms after hide() for the
    // compositor to flush; an event-chained pill hide spends part of that
    // budget on an extra hop and can leak the pill into the captured frame.
    this.applyOverlayAuxVisibility(false);
    this.overlayWindow?.hide();
    this.lastLauncherShowInactive = null;
    this.setWindowVisible(false);
  }

  // Apply the click-through (mouse passthrough) policy on the overlay window.
  // TWO inputs:
  //   • overlayMousePassthrough (master stealth toggle) — when ON the whole
  //     group (overlay + pill + toggle) is fully click-through.
  //   • overlayHoverInteractive (renderer hover hit-test) — when the pointer
  //     is over one of the fixed window's transparent side margins (collapsed
  //     state, 66px each side) the overlay alone goes click-through with
  //     forward:true, so those margins don't swallow clicks meant for apps
  //     beneath. See OVERLAY_DEFAULT_WIDTH for the geometry.
  //
  // Why this hover gate does NOT deadlock drags (the failure that killed an
  // earlier hover-gate attempt): the DEFAULT state is interactive, and the
  // hit-test only disables interactivity while the pointer is over a
  // transparent margin — never over the painted panel or its drag regions.
  // forward:true keeps mousemove streaming while ignored, so crossing back
  // over the panel re-arms interactivity before a click can land. The earlier
  // attempt defaulted to IGNORE before any hit-test had run, which ate the
  // first click on the drag handle.
  public syncOverlayInteractionPolicy(quiet = false): void {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return;

    const passthrough = this.appState.getOverlayMousePassthrough();
    // The pill and toggle windows follow ONLY the stealth passthrough — they
    // are fully painted (no transparent margins), so the hover gate never
    // applies to them.
    const auxWindows = [this.pillWindow, this.toggleWindow].filter(
      (w): w is BrowserWindow => !!w && !w.isDestroyed(),
    );
    // Hover gate (margins click-through) requires forward:true, which Linux
    // does not support — there the margins stay interactive (dead-click), the
    // pre-gate behavior.
    const forwardSupported = process.platform !== 'linux';
    const overlayIgnore = passthrough || (forwardSupported && !this.overlayHoverInteractive);

    if (overlayIgnore) {
      // forward: true — pointer events are still delivered to the OS layer
      // beneath, AND mousemove keeps streaming to the renderer, which is what
      // lets the hover hit-test flip the window back to interactive before
      // the pointer reaches the painted panel.
      // NOTE: We intentionally do NOT call setFocusable(false) here.
      //
      // Rationale: setIgnoreMouseEvents() alone is sufficient for transparent
      // mouse behaviour.  Setting focusable=false when the overlay is the only
      // visible window makes macOS treat the app as having NO active windows.
      // In that state, macOS may stop delivering Carbon/IOKit global hotkey
      // events to the process — silently breaking every globalShortcut binding.
      // Keeping the window focusable costs nothing.
      this.overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    } else {
      this.overlayWindow.setIgnoreMouseEvents(false);
      // Restore full interactivity when capturing clicks.
      // Windows: skip — the overlay is under the no-activate policy
      // (attachNoActivate → WS_EX_NOACTIVATE). setFocusable(true) here would
      // re-arm click-activation and every overlay click would steal foreground
      // focus from the meeting app. Mouse interactivity does not need focusable
      // on Windows; typing is captured by the WH_KEYBOARD_LL stealth hook
      // without the window ever being focused (StealthKeyboardManager).
      // Never the raw setFocusable(true): on Windows it re-adds a taskbar
      // button (AddTab) on every hover — undetectable mode included.
      if (!isNoActivateManaged(this.overlayWindow)) {
        restoreFocusableOffTaskbar(this.overlayWindow);
      }
    }
    auxWindows.forEach((w) => {
      if (passthrough) {
        w.setIgnoreMouseEvents(true, { forward: true });
      } else {
        w.setIgnoreMouseEvents(false);
        // Same no-activate guard as the overlay body above.
        if (!isNoActivateManaged(w)) restoreFocusableOffTaskbar(w);
      }
    });
    if (!quiet) {
      console.log(
        `[WindowHelper] Overlay interaction policy: passthrough=${passthrough} hoverInteractive=${this.overlayHoverInteractive}`,
      );
    }
    this.syncHoverProbe();
  }

  // Starts or stops the hover-gate probe to match the gate. The tick calls
  // this too, so a hidden or closed overlay ends the timer without every hide
  // path having to remember it.
  private syncHoverProbe(): void {
    const overlay = this.overlayWindow;
    const want = shouldProbeHover({
      visible: !!overlay && !overlay.isDestroyed() && overlay.isVisible(),
      passthrough: this.appState.getOverlayMousePassthrough(),
      hoverInteractive: this.overlayHoverInteractive,
      forwardSupported: process.platform !== 'linux',
    });
    if (!want) {
      if (this.hoverProbeTimer) clearInterval(this.hoverProbeTimer);
      this.hoverProbeTimer = null;
      return;
    }
    if (this.hoverProbeTimer) return;
    this.hoverProbeTimer = setInterval(() => this.probeOverlayHover(), HOVER_PROBE_INTERVAL_MS);
    // A pointer check must never be what keeps the process alive at quit.
    this.hoverProbeTimer.unref?.();
  }

  private probeOverlayHover(): void {
    this.syncHoverProbe();
    const overlay = this.overlayWindow;
    if (!this.hoverProbeTimer || !overlay || overlay.isDestroyed()) return;
    const point = hoverProbePoint(screen.getCursorScreenPoint(), overlay.getBounds());
    if (!point) return;
    try {
      overlay.webContents.send('overlay-hover-probe', point);
    } catch {
      // Renderer gone or reloading: did-finish-load reopens the gate itself.
    }
  }

  // Renderer hover hit-test → margins click-through. Called on every
  // interactive↔margin boundary crossing (state changes only, not per
  // mousemove), so `quiet` keeps the log usable.
  public setOverlayHoverInteractive(interactive: boolean, source?: 'probe', idleMs?: number): void {
    if (this.overlayHoverInteractive === interactive) return;
    this.overlayHoverInteractive = interactive;
    if (source === 'probe') {
      // The pointer was over the panel and no mouse move had said so: the
      // panel moved or grew under a resting pointer, or mouse moves are not
      // reaching the overlay at all. The idle time tells the two apart in a
      // user's log (a resting pointer has a recent last move; a dead feed has
      // an old one, again and again).
      const idle = typeof idleMs === 'number' && Number.isFinite(idleMs) ? `${Math.round(idleMs)}ms` : 'unknown';
      console.warn(
        `[WindowHelper] Hover gate reopened by the pointer probe (pointer over the panel, last mouse move seen ${idle} ago)`,
      );
    }
    this.syncOverlayInteractionPolicy(true);
  }

  // Renderer-streamed live panel right edge (px from the overlay window's
  // left edge) — repositions the toggle window so it rides the panel's
  // top-right corner during the width spring.
  public setOverlayToggleAnchor(panelRight: number, panelLeft?: number): void {
    if (!Number.isFinite(panelRight)) return;
    const clamped = Math.max(0, Math.min(Math.round(panelRight), 10_000));
    const left =
      typeof panelLeft === 'number' && Number.isFinite(panelLeft)
        ? Math.max(0, Math.min(Math.round(panelLeft), clamped))
        : this.togglePanelLeft;
    if (clamped === this.togglePanelRight && left === this.togglePanelLeft) return;
    this.togglePanelRight = clamped;
    this.togglePanelLeft = left;
    this.syncOverlayFrameExtentsLinux();
    this.positionToggleWindow();
    // The pill is centred on the PANEL, so it moves in the same frame as the
    // edge the user is dragging — part of the motion, not a chaser that
    // catches up after release. Compositor-only surface move; costs nothing.
    this.positionPillWindow();
    // The panel's left margin moved too (symmetric growth) — any open
    // settings/model-selector dropdown is anchored to the PANEL, so it rides
    // the width spring exactly like the toggle does.
    this.repositionOverlayPopovers();
  }

  // The panel's live LEFT margin inside the window: (windowW - panelW)/2,
  // derived from the streamed togglePanelRight = (windowW + panelW)/2. Popover
  // anchors are stored relative to the panel, not the window, so they follow
  // the symmetric width spring.
  //
  // Reads the window's LIVE width rather than OVERLAY_DEFAULT_WIDTH: the user
  // can now resize the overlay, and the renderer streams togglePanelRight
  // against whatever width the window actually has. Using the constant here
  // while the renderer used the live width would offset every popover by
  // (732 - actualWidth) / 2.
  public getOverlayPanelLeftMargin(): number {
    // Streamed directly when known: during a resize drag the panel is
    // left-anchored inside a wider envelope and the symmetric derivation below
    // is wrong by the whole envelope slack.
    if (this.togglePanelLeft !== null) return this.togglePanelLeft;
    const windowWidth =
      this.overlayWindow && !this.overlayWindow.isDestroyed()
        ? this.overlayWindow.getContentSize()[0]
        : WindowHelper.OVERLAY_DEFAULT_WIDTH;
    return Math.max(0, windowWidth - this.togglePanelRight);
  }

  // Re-anchor any open overlay popovers (settings / model-selector) to the
  // overlay's current bounds + live panel margin. Called on overlay
  // move/resize and on every panel-width anchor update.
  private repositionOverlayPopovers(): void {
    if (this.overlayPopoversOpen.size === 0) return;
    const overlay = this.overlayWindow;
    if (!overlay || overlay.isDestroyed()) return;
    const bounds = overlay.getBounds();
    const margin = this.getOverlayPanelLeftMargin();
    this.appState.settingsWindowHelper?.repositionForOverlay?.(bounds, margin);
    this.appState.modelSelectorWindowHelper?.repositionForOverlay?.(bounds, margin);
    // Keep the catcher covering the display the overlay lives on (drag across
    // displays while a popover is open).
    this.syncPopoverCatcher();
  }

  // Called by SettingsWindowHelper / ModelSelectorWindowHelper whenever an
  // overlay-anchored popover opens or closes. Drives the click-catcher.
  public notifyOverlayPopover(kind: 'settings' | 'model', open: boolean): void {
    const before = this.overlayPopoversOpen.size;
    if (open) this.overlayPopoversOpen.add(kind);
    else this.overlayPopoversOpen.delete(kind);
    if (this.overlayPopoversOpen.size !== before || open) this.syncPopoverCatcher();
  }

  // Close both dropdowns (catcher click, aux-window click, overlay hide).
  public dismissOverlayPopovers(opts?: { settings?: boolean; model?: boolean }): void {
    const closeSettings = opts?.settings !== false;
    const closeModel = opts?.model !== false;
    if (closeSettings) {
      const w = this.appState.settingsWindowHelper?.getSettingsWindow();
      if (w && !w.isDestroyed() && w.isVisible()) this.appState.settingsWindowHelper.closeWindow();
    }
    if (closeModel) {
      const w = this.appState.modelSelectorWindowHelper?.getWindow();
      if (w && !w.isDestroyed() && w.isVisible()) this.appState.modelSelectorWindowHelper.hideWindow();
    }
  }

  public getPopoverCatcherWindow(): BrowserWindow | null {
    return this.popoverCatcher;
  }

  private syncPopoverCatcher(): void {
    const overlay = this.overlayWindow;
    const overlayVisible = !!overlay && !overlay.isDestroyed() && overlay.isVisible();
    const want = overlayVisible && this.overlayPopoversOpen.size > 0;

    if (!want) {
      if (this.popoverCatcher && !this.popoverCatcher.isDestroyed() && this.popoverCatcher.isVisible()) {
        this.popoverCatcher.hide();
      }
      return;
    }

    if (!this.popoverCatcher || this.popoverCatcher.isDestroyed()) {
      this.createPopoverCatcher();
    }
    const catcher = this.popoverCatcher;
    if (!catcher || catcher.isDestroyed()) return;

    // Cover the FULL bounds of the display the overlay sits on (not just the
    // work area — a click on the Dock strip should also dismiss).
    const display = screen.getDisplayMatching(overlay!.getBounds());
    catcher.setBounds(display.bounds);
    if (!catcher.isVisible()) catcher.showInactive();
    // Same-level windows stack by recency — re-assert the Natively windows
    // above the catcher (macOS already orders it below via relativeLevel -1;
    // this covers Windows and any level fallback).
    for (const w of [
      this.overlayWindow,
      this.pillWindow,
      this.toggleWindow,
      this.appState.settingsWindowHelper?.getSettingsWindow?.(),
      this.appState.modelSelectorWindowHelper?.getWindow?.(),
    ]) {
      if (w && !w.isDestroyed() && w.isVisible()) {
        try {
          w.moveTop();
        } catch {
          /* moveTop can throw on wayland; ordering is cosmetic there */
        }
      }
    }
  }

  /**
   * Linux/Wayland: Electron's always-on-top is ignored by the compositor, so
   * ask it directly (KWin keepAbove, Sway floating+sticky, Hyprland pin, GNOME
   * through the bundled Shell extension) once the page has loaded and the
   * window has its final title, and again on every show: a hidden Wayland
   * window is unmapped, and the compositor forgets "above" for it. Best-effort:
   * no adapter or a failure leaves a normal window.
   */
  private pinOverlayViaCompositor(win: BrowserWindow): void {
    // X11/XWayland: setAlwaysOnTop above already set _NET_WM_STATE_ABOVE and
    // the window manager honours it, so no adapter, extension or setup hint.
    if (!needsCompositorPin(linuxDisplayBackend())) return;
    const wm = createLinuxWm();
    if (!wm) return;
    if (wm.name === 'gnome') this.installGnomePinExtension();
    let loaded = false;
    let pinning = false;
    let hinted = false;
    const pin = () => {
      if (win.isDestroyed() || pinning) return;
      pinning = true;
      // Every Natively window shares one title and pid, so match this one by a
      // title that exists only for this call, then put the real title back.
      // keepAbove/sticky stay on the window after the title changes back.
      const original = win.getTitle();
      const marker = pinTitle(original, randomBytes(6).toString('hex'));
      win.setTitle(marker);
      setTimeout(() => {
        if (win.isDestroyed()) { pinning = false; return; }
        wm.setAlwaysOnTop(process.pid, marker)
          .then((ok) => {
            console.log(`[WindowHelper] ${wm.name} always-on-top ${ok ? 'applied' : 'not applied'}`);
            if (!ok && wm.setupHint && !hinted) { hinted = true; console.warn(`[WindowHelper] ${wm.setupHint}`); }
          })
          .catch((e) => console.warn('[WindowHelper] compositor always-on-top failed:', e))
          .finally(() => { pinning = false; if (!win.isDestroyed()) win.setTitle(original); });
      }, 300); // let the compositor see the new title
    };
    win.webContents.once('did-finish-load', () => { loaded = true; pin(); });
    win.on('show', () => { if (loaded) pin(); });
  }

  /** GNOME: copy the bundled pin extension to the user's extension dir (it stays disabled until the user enables it). */
  private installGnomePinExtension(): void {
    const src = app.isPackaged
      ? path.join(process.resourcesPath, 'assets', 'linux', 'gnome-shell-extension', GNOME_EXTENSION_UUID)
      : path.resolve(__dirname, '../../assets/linux/gnome-shell-extension', GNOME_EXTENSION_UUID);
    const dest = userExtensionDir();
    const result = installGnomeExtension(src, dest);
    console.log(`[WindowHelper] GNOME pin extension ${result} (${dest})`);
  }

  private createPopoverCatcher(): void {
    const isMac = process.platform === 'darwin';
    this.popoverCatcher = new BrowserWindow({
      width: 100,
      height: 100,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      // Never focusable: it must consume exactly one dismissing click without
      // stealing focus from the user's foreground app.
      focusable: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'preload.js'),
      },
      ...(isMac ? { type: 'panel' as const } : {}),
    });
    this.keepOutOfOverviewLinux(this.popoverCatcher);
    this.popoverCatcher.setContentProtection(this.contentProtection);
    if (isMac) {
      setVisibleOnAllWorkspacesKeepingDock(this.popoverCatcher, true, true);
      this.popoverCatcher.setHiddenInMissionControl(true);
      // relativeLevel -1: below the other 'floating' Natively windows, above
      // normal app windows — clicks on Natively still hit Natively; clicks
      // anywhere else hit the catcher.
      this.popoverCatcher.setAlwaysOnTop(true, 'floating', -1);
    }
    // Minimal self-contained page: one capture-phase mousedown → dismiss IPC.
    // The app preload runs on data: URLs, so window.electronAPI is available.
    const page =
      '<!doctype html><html><body style="margin:0;width:100vw;height:100vh;background:transparent">' +
      '<script>window.addEventListener("mousedown",function(){' +
      'window.electronAPI&&window.electronAPI.dismissOverlayPopovers&&window.electronAPI.dismissOverlayPopovers()' +
      '},true)</script></body></html>';
    this.popoverCatcher
      .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page))
      .catch((e) => console.error('[WindowHelper] popover catcher load failed:', e));
    this.popoverCatcher.on('closed', () => {
      this.popoverCatcher = null;
    });
  }

  // ── Overlay auxiliary windows (pill + resize toggle) ──────────────────────
  // Each is a tiny frameless transparent panel with the same stealth
  // characteristics as the overlay. Coordination model (no setParentWindow —
  // explicit event mirroring works identically on macOS and Windows and
  // avoids AppKit child-window double-move feedback during pill drags):
  //   • overlay 'move'/'resize'  → reposition pill + toggle around the new
  //     bounds (covers user drags of the shell, arrow-key nudges, and every
  //     programmatic setBounds — width changes reposition the toggle, which
  //     tracks the RIGHT edge).
  //   • pill 'move' (its draggable-area drags ONLY the pill's own OS window)
  //     → move the overlay so the group follows the pill, then the toggle.
  //   • overlay 'show'/'hide'    → mirror visibility (toggle additionally
  //     gated on the renderer-reported hasContent flag).
  //   • `auxSyncing` guards every programmatic move against event feedback.
  private createOverlayAuxWindows(startUrl: string): void {
    if (!this.overlayWindow) return;
    if (this.pillWindow || this.toggleWindow) return; // already created
    if (process.platform === 'linux') {
      this.overlayAuxInline = overlayAuxInline(
        process.platform,
        process.env,
        app.commandLine.getSwitchValue('ozone-platform'),
      );
      if (this.overlayAuxInline) {
        console.log('[WindowHelper] Native Wayland: pill and resize toggle drawn inside the overlay window');
        return;
      }
    }

    const isMac = process.platform === 'darwin';
    const auxSettings = (movable: boolean): Electron.BrowserWindowConstructorOptions => ({
      width: 10,
      height: 10,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      focusable: true,
      resizable: false,
      movable,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'preload.js'),
      },
      // Same nonactivating-panel treatment as the overlay: clicking the pill's
      // buttons must not activate Natively over the user's foreground app.
      ...(isMac ? { type: 'panel' as const } : {}),
    });

    this.pillWindow = new BrowserWindow(auxSettings(true));
    this.toggleWindow = new BrowserWindow(auxSettings(false));
    this.keepOutOfOverviewLinux(this.pillWindow);
    this.keepOutOfOverviewLinux(this.toggleWindow);
    // Same Windows no-activate treatment as the overlay body: the pill's
    // buttons (end meeting, expand, width toggle) must not steal foreground
    // focus from the meeting app on click. Mac parity comes from
    // type:'panel' + applyStealthToWindow below. No-op on macOS/Linux.
    attachNoActivate(this.pillWindow);
    attachNoActivate(this.toggleWindow);

    // Weld the group via real AppKit child windows (macOS only) — see the
    // overlayGroupWelded field comment for the measured semantics. Applied
    // here, at creation, while all three are still hidden: verified to take
    // effect on first show and to survive later hide/show cycles.
    this.overlayGroupWelded = isMac && process.env.NATIVELY_OVERLAY_WINDOW_GROUP !== '0';
    if (this.overlayGroupWelded) {
      this.pillWindow.setParentWindow(this.overlayWindow);
      this.toggleWindow.setParentWindow(this.overlayWindow);
      console.log('[WindowHelper] Overlay group welded (pill/toggle are child windows)');
    }
    // Managed drag is wanted on BOTH desktop platforms (see the field comment).
    // On macOS it is implied by welding — a welded pill MUST drag its parent —
    // so it cannot be switched off independently there without tearing the
    // group apart on the first drag.
    this.overlayGroupDragManaged =
      this.overlayGroupWelded ||
      (process.platform === 'win32' && process.env.NATIVELY_OVERLAY_GROUP_DRAG !== '0');
    // Linux X11/XWayland: the same managed pill drag as Windows, so the group
    // is clamped into the work area on every frame instead of the window
    // manager letting it cross the screen edge.
    if (this.linuxGroupSync && wantsLinuxManagedGroupDrag(process.platform, linuxDisplayBackend(), process.env)) {
      this.overlayGroupDragManaged = true;
    }
    console.log(
      `[WindowHelper] Overlay group drag: managed=${this.overlayGroupDragManaged} welded=${this.overlayGroupWelded}`,
    );

    const auxPairs: Array<[BrowserWindow, string]> = [
      [this.pillWindow, 'overlay-pill'],
      [this.toggleWindow, 'overlay-toggle'],
    ];
    for (const [win, name] of auxPairs) {
      // Follows undetectable mode, like the overlay body (see
      // applyContentProtection).
      win.setContentProtection(this.contentProtection);
      if (process.platform === 'darwin') {
        setVisibleOnAllWorkspacesKeepingDock(win, true, true);
        win.setHiddenInMissionControl(true);
        win.setAlwaysOnTop(true, 'floating');
        win.once('ready-to-show', () => {
          if (win.isDestroyed()) return;
          try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { loadNativeModule } = require('./audio/nativeModuleLoader');
            const native = loadNativeModule();
            if (native && typeof native.applyStealthToWindow === 'function') {
              native.applyStealthToWindow(win.getNativeWindowHandle());
            }
          } catch {
            // Non-fatal: type:'panel' alone still keeps the dock out of the way.
          }
        });
      } else if (process.platform === 'win32') {
        win.setAlwaysOnTop(true, 'screen-saver');
      }
      win.loadURL(`${startUrl}?window=${name}`).catch((e) => {
        console.error(`[WindowHelper] Failed to load ${name} URL:`, e);
      });
      this.attachRendererDiagnostics(win, name);
      // No replay of the last UI-state broadcast on (re)load: the aux renderer
      // asks for it once it is subscribed (getOverlayUiState). A push from
      // did-finish-load arrived before the page was listening and was dropped.
      win.on('closed', () => {
        if (this.pillWindow === win) this.pillWindow = null;
        if (this.toggleWindow === win) this.toggleWindow = null;
      });
    }

    // Group sync — see the coordination model comment above.
    this.overlayWindow.on('move', () => {
      if (this.linuxGroupSync) {
        this.onOverlayMovedOrResizedLinux(this.linuxGroupSync);
        return;
      }
      // Welded: AppKit already moved the children in the same transaction as
      // the parent. Re-positioning them here would be a second, LATER move —
      // exactly the one-transaction lag this mode exists to remove — and
      // during a native drag it would fight the window-server drag loop.
      if (!this.overlayGroupWelded && !this.auxSyncing) this.positionOverlayAuxWindows();
      this.repositionOverlayPopovers();
    });
    // Welded mode gives up per-frame pill clamping (the pill can no longer be
    // clamped independently without unwelding it from the shell), so re-assert
    // the work-area constraint on the WHOLE group once the drag settles.
    // macOS 'moved' fires after the move completes, so this costs nothing
    // mid-drag. Moving the shell carries the children with it, preserving the
    // weld — which is the point: the group clamps as one entity.
    this.overlayWindow.on('moved', () => {
      if (this.overlayGroupWelded && !this.auxSyncing && !this.overlayGroupDragging) {
        this.clampOverlayGroupIntoWorkArea();
      }
    });
    this.overlayWindow.on('resize', () => {
      if (this.linuxGroupSync) {
        this.syncOverlayFrameExtentsLinux();
        this.onOverlayMovedOrResizedLinux(this.linuxGroupSync);
        return;
      }
      if (!this.auxSyncing) this.positionOverlayAuxWindows();
      this.repositionOverlayPopovers();
    });
    this.overlayWindow.on('show', () => {
      // Safe default on every show: interactive until the renderer's hover
      // hit-test says the pointer is over a transparent margin.
      this.overlayHoverInteractive = true;
      this.syncOverlayInteractionPolicy(true);
      this.syncOverlayAuxVisibility();
      // The page keeps its own copy of the verdict and only reports changes.
      // Left at "margin" from before the hide, it would report nothing for a
      // pointer still over a margin, and the margin would swallow clicks until
      // the pointer happened to cross the panel. Reset it with ours.
      try {
        this.overlayWindow?.webContents.send('overlay-hover-reset');
      } catch {
        // Renderer gone or reloading: a fresh page starts at "interactive".
      }
      this.reapplyOverlayFrameExtentsAfterShowLinux();
    });
    this.overlayWindow.on('hide', () => {
      this.syncOverlayAuxVisibility();
      // A hidden overlay must not leave orphaned dropdowns (or the click
      // catcher) floating over the desktop.
      this.dismissOverlayPopovers();
      this.syncPopoverCatcher();
    });
    // Renderer (re)load resets the hover-gate handshake: the fresh renderer's
    // hit-test resends its verdict on mount, but until then the safe state is
    // interactive — a latched non-interactive state from a crashed renderer
    // would otherwise leave the panel click-through with no recovery path.
    this.overlayWindow.webContents.on('did-finish-load', () => {
      this.overlayHoverInteractive = true;
      this.syncOverlayInteractionPolicy(true);
    });
    this.overlayWindow.on('closed', () => {
      for (const w of [this.pillWindow, this.toggleWindow]) {
        if (w && !w.isDestroyed()) w.close();
      }
      this.pillWindow = null;
      this.toggleWindow = null;
    });

    this.pillWindow.on('move', () => {
      // Drag-managed (macOS and Windows): the pill's OS drag region is off and
      // it drives the group through moveOverlayGroupTo instead, so a user drag
      // never lands here — only our own setBounds calls do. Reverse-mirroring
      // those would move the overlay from a move we just made, which on macOS
      // double-moves the welded child (the "double-move feedback" the old
      // comment warned about) and on Windows fights the managed drag.
      if (this.overlayGroupDragManaged) return;
      if (this.auxSyncing) return;
      if (this.linuxGroupSync) {
        this.syncOverlayToPillLinux(this.linuxGroupSync);
        return;
      }
      const pill = this.pillWindow;
      const overlay = this.overlayWindow;
      if (!pill || pill.isDestroyed() || !overlay || overlay.isDestroyed()) return;
      const p = pill.getBounds();
      const o = overlay.getBounds();
      // The overlay follows so the pill keeps its "centered, PILL_GAP above
      // the shell" relationship — from the user's hand the whole group moves.
      const targetX = Math.round(p.x + p.width / 2 - o.width / 2);
      const targetY = p.y + p.height + WindowHelper.PILL_GAP;
      // 1px tolerance: centering rounds (odd width deltas), so the forward and
      // reverse computations can disagree by 1px. Without the tolerance that
      // disagreement could ping-pong pill↔overlay into a slow positional
      // drift if a platform ever delivers our own programmatic move events
      // asynchronously (outside the auxSyncing guard window).
      if (Math.abs(targetX - o.x) <= 1 && Math.abs(targetY - o.y) <= 1) return;
      this.auxSyncing = true;
      try {
        overlay.setPosition(targetX, targetY);
        this.overlayBounds = overlay.getBounds();
        this.positionToggleWindow();
      } finally {
        this.auxSyncing = false;
      }
    });
  }

  // Place the pill (centered above the shell) and the toggle (outside the
  // shell's top-right corner) around the overlay's current bounds.
  // ── Smooth free-form resize envelope ─────────────────────────────────────
  // A drag is rendered ENTIRELY in the renderer's CSS: ONE native resize here
  // on grab (grow to the largest window that fits without moving the origin),
  // ONE on release (fit the result), none in between. Every setBounds on this
  // transparent, backdrop-blurred window re-rasters it — the old per-33ms
  // resize stepped the visible edge in 40–150px lurches.
  public beginOverlayResizeEnvelope(
    drag?: Record<string, unknown>,
  ): { width: number; height: number } {
    const overlay = this.overlayWindow;
    if (!overlay || overlay.isDestroyed()) return { width: 0, height: 0 };
    const o = overlay.getBounds();
    const [contentW, contentH] = overlay.getContentSize();
    if (!this.overlayResizeEnvelope) {
      this.overlayResizeEnvelope = { before: { width: contentW, height: contentH } };
    }
    const envelope = resizeEnvelopeFor({
      x: o.x,
      y: o.y,
      width: o.width,
      height: o.height,
      workArea: this.getDisplayWorkArea(o),
    });
    traceOverlayResize('envelope:begin', { bounds: o, envelope, drag: drag ?? null });
    if (envelope.width !== o.width || envelope.height !== o.height) {
      // Origin untouched by construction (resizeEnvelopeFor stops at the work
      // area edge), so this only ever touches transparent, unpainted region.
      overlay.setBounds({ x: o.x, y: o.y, width: envelope.width, height: envelope.height });
      this.overlayBounds = overlay.getBounds();
    }
    const [w, h] = overlay.getContentSize();
    return { width: w, height: h };
  }

  // `final` absent means the drag was a click: return to the pre-envelope size.
  public endOverlayResizeEnvelope(
    final?: { width: number; height: number },
  ): { width: number; height: number } {
    const overlay = this.overlayWindow;
    if (!overlay || overlay.isDestroyed()) {
      this.overlayResizeEnvelope = null;
      return { width: final?.width ?? 0, height: final?.height ?? 0 };
    }
    const target = final ?? this.overlayResizeEnvelope?.before;
    this.overlayResizeEnvelope = null;
    const [curW, curH] = overlay.getContentSize();
    const applied = target
      ? this.setOverlayDimensionsAnchored(target.width, target.height)
      : { width: curW, height: curH };
    traceOverlayResize('envelope:end', { final: final ?? null, applied });
    return applied;
  }

  // Linux: the overlay's 'move'/'resize' events also report our OWN earlier
  // set calls, late (X11 delivers them asynchronously). Re-placing the aux
  // windows for one of those is redundant, so only real changes do it; the
  // popovers always follow, as on the other platforms.
  private onOverlayMovedOrResizedLinux(sync: LinuxOverlayGroupSync): void {
    const overlay = this.overlayWindow;
    if (overlay && !overlay.isDestroyed() && !this.auxSyncing && !sync.isEcho(overlay, overlay.getBounds())) {
      this.positionOverlayAuxWindows();
      // A real move (user drag or resize): once it comes to rest, pull the
      // whole group back into the work area, as macOS does on 'moved'.
      sync.settle(() => this.clampOverlayGroupIntoWorkArea());
    }
    this.repositionOverlayPopovers();
  }

  // Linux: the pill moved. Ignore our own placement coming back, else move
  // the overlay to the EXACT inverse of positionPillWindow's placement, so the
  // forward pass that follows finds the pill already in place and stops.
  private syncOverlayToPillLinux(sync: LinuxOverlayGroupSync): void {
    const pill = this.pillWindow;
    const overlay = this.overlayWindow;
    if (!pill || pill.isDestroyed() || !overlay || overlay.isDestroyed()) return;
    const p = pill.getBounds();
    if (sync.isEcho(pill, p)) return;
    sync.settle(() => this.clampOverlayGroupIntoWorkArea());
    const o = overlay.getBounds();
    const target = sync.overlayPositionFromPill(p, {
      panelCentre:
        this.togglePanelLeft !== null
          ? (this.togglePanelLeft + this.togglePanelRight) / 2
          : o.width / 2,
      pillWidth: this.pillSize.width,
      pillHeight: this.pillSize.height,
      pillGap: WindowHelper.PILL_GAP,
      panelInset: OVERLAY_PANEL_INSET,
    });
    if (target.x === o.x && target.y === o.y) return;
    this.auxSyncing = true;
    try {
      sync.noteSet(overlay, { x: target.x, y: target.y, width: o.width, height: o.height });
      overlay.setPosition(target.x, target.y);
      this.overlayBounds = overlay.getBounds();
      this.positionToggleWindow();
    } finally {
      this.auxSyncing = false;
    }
  }

  // Linux X11: the overlay's transparent gutters as _GTK_FRAME_EXTENTS, from
  // the live layout (streamed panel edges, panel inset) in physical pixels.
  // No-op everywhere else (linuxFrameExtents is null).
  // Chromium deletes _GTK_FRAME_EXTENTS each time it maps the window (measured
  // ~50 ms after show), so send it now and once more after that.
  // Linux X11: ask the window manager to skip this skipTaskbar window in the
  // taskbar, the overview and Alt+Tab, on every show (the request is only
  // honoured once the window is mapped, hence the second send). No-op
  // everywhere else, and never for the launcher, which stays a normal window.
  private keepOutOfOverviewLinux(win: BrowserWindow): void {
    if (process.platform !== 'linux' || !this.linuxSkipTaskbar) return;
    const send = () => {
      if (win.isDestroyed() || !win.isVisible()) return;
      this.linuxSkipTaskbar?.apply(xidFromNativeHandle(win.getNativeWindowHandle()));
    };
    win.on('show', () => {
      send();
      setTimeout(send, 250);
    });
  }

  private reapplyOverlayFrameExtentsAfterShowLinux(): void {
    if (process.platform !== 'linux' || !this.linuxFrameExtents) return;
    this.syncOverlayFrameExtentsLinux(true);
    setTimeout(() => this.syncOverlayFrameExtentsLinux(true), 250);
  }

  private syncOverlayFrameExtentsLinux(force = false): void {
    if (process.platform !== 'linux') return;
    const fx = this.linuxFrameExtents;
    const overlay = this.overlayWindow;
    if (!fx || !overlay || overlay.isDestroyed()) return;
    const b = overlay.getBounds();
    const extents = overlayFrameExtents({
      width: b.width,
      panelLeft: this.togglePanelLeft,
      panelRight: this.togglePanelRight,
      inset: OVERLAY_PANEL_INSET,
      scale: screen.getDisplayMatching(b).scaleFactor,
    });
    fx.apply(xidFromNativeHandle(overlay.getNativeWindowHandle()), extents, force);
  }

  private positionOverlayAuxWindows(): void {
    this.positionPillWindow();
    this.positionToggleWindow();
  }

  // The pill sits PILL_GAP above the shell, centred on the PANEL — the streamed
  // left/right edges when the renderer has sent them, else the window's centre
  // (identical while the panel is centred, which is every state but a drag).
  // Centring on the panel rather than the window is what lets it move in the
  // same frame as a resize drag instead of jumping after it.
  private positionPillWindow(): void {
    const overlay = this.overlayWindow;
    const pill = this.pillWindow;
    if (!overlay || overlay.isDestroyed() || !pill || pill.isDestroyed()) return;
    const o = overlay.getBounds();
    const workArea = this.getDisplayWorkArea(o);
    const { width: pw, height: ph } = this.pillSize;
    const panelCentre =
      this.togglePanelLeft !== null
        ? (this.togglePanelLeft + this.togglePanelRight) / 2
        : o.width / 2;
    // Clamp into the work area: the old single-window layout could never lose
    // the pill (it lived inside the OS-constrained window), but as a separate
    // window above the shell it would slide under the menu bar when the user
    // drags the shell to the top of the screen. Clamping keeps the
    // End-meeting/Show buttons reachable (the pill then overlaps the shell's
    // top edge instead of vanishing).
    // Do NOT clamp the pill independently while welded, or while a managed
    // group drag is in flight: displacing it relative to the shell is precisely
    // the "group came apart" artifact those modes remove. The same constraint
    // is enforced on the whole group instead — continuously by AppKit when
    // welded, and at drag release by clampOverlayGroupIntoWorkArea(). Outside
    // those cases (the legacy mirroring path) the independent clamp still
    // applies, since there the pill genuinely can outlive the shell's work area.
    const rigidToShell = this.overlayGroupWelded || this.overlayGroupDragging;
    const idealX = Math.round(o.x + panelCentre - pw / 2);
    // Measured from the PANEL's top, not the window's: the window carries a
    // gutter on every side (see OVERLAY_PANEL_INSET), so anchoring to o.y would
    // silently widen the visible pill gap by the inset.
    const idealY = o.y + OVERLAY_PANEL_INSET - WindowHelper.PILL_GAP - ph;
    const px = rigidToShell
      ? idealX
      : Math.min(Math.max(idealX, workArea.x), workArea.x + workArea.width - pw);
    const py = rigidToShell ? idealY : Math.max(idealY, workArea.y);
    const current = pill.getBounds();
    if (current.x === px && current.y === py && current.width === pw && current.height === ph) return;
    this.linuxGroupSync?.noteSet(pill, { x: px, y: py, width: pw, height: ph });
    this.auxSyncing = true;
    try {
      pill.setBounds({ x: px, y: py, width: pw, height: ph });
    } finally {
      this.auxSyncing = false;
    }
  }

  private positionToggleWindow(): void {
    const toggle = this.toggleWindow;
    const overlay = this.overlayWindow;
    if (!toggle || toggle.isDestroyed() || !overlay || overlay.isDestroyed()) return;
    const o = overlay.getBounds();
    const workArea = this.getDisplayWorkArea(o);
    const S = WindowHelper.TOGGLE_WINDOW_SIZE;
    const d = WindowHelper.TOGGLE_DIAGONAL_GAP;
    // Button CENTER = PANEL top-right corner + (d, -d): d px outside the
    // corner on the 45° bisector. The corner's x is the renderer-streamed
    // LIVE panel right edge (togglePanelRight — the panel is narrower than
    // the fixed window while collapsed and animates inside it), so the button
    // rides the corner through the whole width spring, exactly like the old
    // single-window MotionValue did. Clamped into the work area so the
    // button tucks inward instead of clipping off-screen when the shell sits
    // flush against a screen edge (the role RESIZE_BTN_EDGE_MARGIN played in
    // the single-window design).
    const x = Math.min(
      Math.max(Math.round(o.x + this.togglePanelRight + d - S / 2), workArea.x),
      workArea.x + workArea.width - S,
    );
    // o.y is the WINDOW's top; the panel's is one gutter below it (the panel is
    // inset from the window on every side so undetectable mode's ring has room
    // to paint outside the card). Without this the button rides a corner the
    // panel does not have and sits OVERLAY_PANEL_INSET px too high — the x half
    // was always right because it comes from the renderer-streamed panel edge.
    const y = Math.max(Math.round(o.y + OVERLAY_PANEL_INSET - d - S / 2), workArea.y);
    if (this.linuxGroupSync && !this.linuxGroupSync.shouldSet(toggle.getBounds(), { x, y, width: S, height: S })) return;
    toggle.setBounds({ x, y, width: S, height: S });
  }

  // ── Welded-group geometry ────────────────────────────────────────────────
  // The group's true top edge is the PILL's top, not the shell's: the pill
  // sits PILL_GAP above the shell. Both operations below move only the SHELL
  // (the parent) — AppKit carries the pill and toggle along in the same
  // transaction, so the group never comes apart.

  // Where the shell may sit so that the whole group stays inside the work
  // area. Returns the clamped shell origin for a requested one.
  private clampedGroupOrigin(x: number, y: number): { x: number; y: number } {
    const overlay = this.overlayWindow;
    if (!overlay || overlay.isDestroyed()) return { x, y };
    const o = overlay.getBounds();
    const workArea = this.getDisplayWorkArea({ ...o, x, y });
    const pillH = this.pillSize.height;
    if (this.linuxGroupSync) {
      // Linux: clamp the VISIBLE panel, not the wider transparent window, so
      // the box can reach the left/right screen edges (see clampLinuxGroupOrigin).
      return clampLinuxGroupOrigin(x, y, {
        workArea,
        width: o.width,
        height: o.height,
        panelLeft: this.togglePanelLeft,
        panelRight: this.togglePanelRight,
        topReserve: WindowHelper.PILL_GAP + pillH,
      });
    }
    // Top: leave room for the pill above the shell, so the End-meeting and
    // Show buttons can never slide under the menu bar.
    const minY = workArea.y + WindowHelper.PILL_GAP + pillH;
    const maxY = workArea.y + workArea.height - o.height;
    // Horizontal: the shell is the widest member, so clamping it covers the
    // pill (narrower, centered). The toggle is allowed to overhang — it is
    // decorative chrome and already tucks inward via positionToggleWindow.
    const minX = workArea.x;
    const maxX = workArea.x + workArea.width - o.width;
    return {
      x: Math.round(Math.min(Math.max(x, minX), Math.max(minX, maxX))),
      y: Math.round(Math.min(Math.max(y, minY), Math.max(minY, maxY))),
    };
  }

  private clampOverlayGroupIntoWorkArea(): void {
    const overlay = this.overlayWindow;
    if (!overlay || overlay.isDestroyed()) return;
    const o = overlay.getBounds();
    const { x, y } = this.clampedGroupOrigin(o.x, o.y);
    if (x === o.x && y === o.y) return;
    this.auxSyncing = true;
    try {
      overlay.setPosition(x, y);
      this.overlayBounds = overlay.getBounds();
      this.positionToggleWindow();
    } finally {
      this.auxSyncing = false;
    }
  }

  // Pill renderer → main: drag the GROUP by a pointer delta.
  //
  // In welded mode the pill's `-webkit-app-region: drag` is disabled: a child
  // window dragged natively moves ALONE (AppKit propagates parent→child, never
  // child→parent), which would tear the group apart — the exact bug this mode
  // fixes. So the pill drags its PARENT instead, and the children ride along
  // for free. The trade is that a pill drag now costs a renderer→main hop, so
  // the whole group trails the cursor slightly; it can no longer come apart,
  // which is what "one entity" has to mean.
  // ANCHOR-BASED, not delta-based, and CLAMPED every frame. Both choices are
  // load-bearing and were arrived at by measurement:
  //
  //  • Anchoring (target = origin-at-drag-start + total pointer offset) is what
  //    makes per-frame clamping safe. With deltas, a clamped frame silently
  //    drops movement, so the window desyncs from the cursor and jumps when the
  //    pointer comes back — the rubber-band. With an anchor there is nothing to
  //    drop: the moment the pointer returns to a legal position the target is
  //    legal again, exactly in step with the hand.
  //  • Clamping every frame keeps BOTH windows inside the work area, which is
  //    what actually prevents the group from walking apart. macOS refuses to
  //    place a window fully off-screen, and the shell and pill hit that limit
  //    at different moments (different widths), so any scheme that lets them
  //    leave the screen accumulates a permanent offset — measured at ~295px
  //    over a long drag, with BOTH delta-offsetting and re-deriving. Never
  //    going off-screen is the only version that holds on a platform whose
  //    constraining behaviour we cannot test.
  //
  // Clamping continuously costs no reachable end state: endOverlayGroupDrag
  // already snapped the group fully into the work area on release, so this
  // only removes an illegal transient.
  public beginOverlayGroupDrag(): void {
    if (!this.overlayGroupDragManaged) return;
    const overlay = this.overlayWindow;
    if (!overlay || overlay.isDestroyed()) return;
    const o = overlay.getBounds();
    this.groupDragOrigin = { x: o.x, y: o.y };
    this.overlayGroupDragging = true;
  }

  public moveOverlayGroupTo(offsetX: number, offsetY: number): void {
    if (!this.overlayGroupDragManaged) return;
    const overlay = this.overlayWindow;
    if (!overlay || overlay.isDestroyed() || !overlay.isVisible()) return;
    if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) return;
    // A move without a start (renderer reloaded mid-drag) anchors here.
    if (!this.groupDragOrigin) this.beginOverlayGroupDrag();
    const origin = this.groupDragOrigin;
    if (!origin) return;
    const target = this.clampedGroupOrigin(origin.x + offsetX, origin.y + offsetY);
    const o = overlay.getBounds();
    if (target.x === o.x && target.y === o.y) return;
    this.overlayGroupDragging = true;
    this.auxSyncing = true;
    try {
      overlay.setPosition(target.x, target.y);
      const moved = overlay.getBounds();
      this.overlayBounds = moved;
      // WELDED (macOS): AppKit already carried the pill in the same
      // transaction — touching it here would DOUBLE the delta.
      // NOT WELDED (Windows): nothing carries it, so re-derive its position
      // from the shell's ACTUAL bounds every frame.
      //
      // Re-derive, do NOT accumulate deltas. Applying "the delta the shell just
      // moved" to the pill's own position looks equivalent and is not: if the
      // OS constrains either window (macOS pins a window being driven fully
      // off-screen; the two windows hit that limit at different moments
      // because they have different widths), a delta offset banks the error
      // permanently and the group walks apart — measured at 294px over a long
      // drag. Re-deriving makes every frame self-correcting: one constrained
      // frame is a transient, not a permanent offset.
      if (!this.overlayGroupWelded) this.positionOverlayAuxWindows();
      // The toggle is recomputed from the shell's bounds on both platforms:
      // its offset tracks the panel's live right edge (the width spring), so a
      // raw delta would freeze it mid-animation.
      this.positionToggleWindow();
    } finally {
      this.auxSyncing = false;
    }
    this.repositionOverlayPopovers();
  }

  /**
   * Linux Undetectable (services/linuxStealth): carry the visible overlay group
   * to another screen when the one it is on starts being shared. Keeps its
   * offset inside the work area, clamped to fit. Only X11/XWayland can place
   * windows; a native Wayland client cannot, so the caller hides instead.
   * No-op (false) off Linux.
   */
  public moveOverlayGroupToDisplay(displayId: number): boolean {
    if (process.platform !== 'linux') return false;
    const overlay = this.overlayWindow;
    if (!overlay || overlay.isDestroyed() || !overlay.isVisible()) return false;
    const target = screen.getAllDisplays().find((d) => d.id === displayId);
    if (!target) return false;
    const o = overlay.getBounds();
    const from = screen.getDisplayMatching(o).workArea;
    const to = target.workArea;
    const x = Math.round(to.x + Math.min(Math.max(0, o.x - from.x), Math.max(0, to.width - o.width)));
    const y = Math.round(to.y + Math.min(Math.max(0, o.y - from.y), Math.max(0, to.height - o.height)));
    this.auxSyncing = true;
    try {
      overlay.setPosition(x, y);
      this.overlayBounds = overlay.getBounds();
      this.positionOverlayAuxWindows();
      this.positionToggleWindow();
    } finally {
      this.auxSyncing = false;
    }
    this.repositionOverlayPopovers();
    return screen.getDisplayMatching(overlay.getBounds()).id === displayId;
  }

  public endOverlayGroupDrag(): void {
    if (!this.overlayGroupDragManaged) return;
    this.overlayGroupDragging = false;
    this.groupDragOrigin = null;
    this.clampOverlayGroupIntoWorkArea();
    // Settle point: re-place the children from the shell's final bounds, so a
    // drag that ran into a screen-edge constraint cannot leave the offsets
    // stale (see applyOverlayAuxVisibility for why this is needed and why it
    // cannot feed back into the parent).
    this.positionOverlayAuxWindows();
    this.repositionOverlayPopovers();
  }

  // Tells the pill renderer whether to run its own drag (and therefore switch
  // OFF its OS drag region). True on macOS (welded) and Windows (modal-loop
  // bypass); false only when a kill switch is set.
  public isOverlayGroupDragManaged(): boolean {
    return this.overlayGroupDragManaged;
  }

  public isOverlayGroupWelded(): boolean {
    return this.overlayGroupWelded;
  }

  // Drive the aux chrome's visibility directly. showInactive() always — the
  // aux chrome must never steal focus from the user's foreground app.
  //
  // Every show/hide call site calls this EXPLICITLY, in the same synchronous
  // block as the overlay's own show/hide, rather than relying on the overlay's
  // 'show'/'hide' events alone. Those events are the backstop (they still fire
  // for OS-driven and third-party visibility changes), but as the primary
  // mechanism they cost an extra step: switchToLauncher hides the overlay
  // AFTER showing the launcher, so an event-driven pill hide landed one hop
  // later still — leaving the always-on-top pill stranded on top of the
  // already-painted launcher ("the pill disappears after the launcher
  // appears"). Passing `want` explicitly also lets a caller hide the chrome
  // while the overlay is still visible, which the derived form cannot express.
  private applyOverlayAuxVisibility(want: boolean): void {
    if (want) this.positionOverlayAuxWindows();
    const apply = (win: BrowserWindow | null, show: boolean) => {
      if (!win || win.isDestroyed()) return;
      if (show) {
        if (!win.isVisible()) win.showInactive();
        return;
      }
      if (win.isVisible()) win.hide();
      // Stop is clicked with the cursor on it, then the pill is hidden from
      // under the cursor: without this the next meeting opens with Stop still
      // drawn hovered (red). Unconditional — a welded pill may already have
      // been ordered out by its parent. See clearStaleHover.
      clearStaleHover(win);
    };
    apply(this.pillWindow, want);
    apply(this.toggleWindow, want && this.toggleHasContent);
    // Windows: every show path raises the overlay first, and showInactive()
    // leaves these two in whatever z-order slot they had while hidden.
    if (want) this.raiseOverlayAuxWindows();
    // Re-assert exact geometry AFTER the show, not just before it.
    //
    // Measured: macOS constrains a window's frame back onto the screen when it
    // is ORDERED IN, for a position that was set while it was hidden. (A
    // VISIBLE window is not constrained — it can be moved far off-screen
    // freely, which is why a live drag does not drift.) The overlay is hidden
    // and re-shown constantly (Cmd+B, meeting start/end), and it can be parked
    // partly off-screen before a hide — so the shell can silently shift on
    // show while the children, being hidden, do not follow. That leaves the
    // welded offsets stale.
    //
    // Re-placing children from the parent's ACTUAL post-show bounds makes the
    // group self-correcting. Safe by construction: moving a child never moves
    // the parent and fires no parent 'move' event (measured), so this cannot
    // feed back.
    if (want) this.positionOverlayAuxWindows();
  }

  // Windows only (a no-op elsewhere): put the pill and toggle back in front of
  // the overlay after anything that raised the overlay. The toggle overlaps the
  // overlay's corner, so behind it part of the button takes no clicks. The
  // overlay's dropdowns are owned by it and follow it; these two are not.
  private raiseOverlayAuxWindows(): void {
    raiseAboveOverlay([this.pillWindow, this.toggleWindow]);
  }

  // Mirror overlay visibility onto the aux windows (derives `want` from the
  // overlay's live visibility — safe only when the overlay is not mid-swap).
  private syncOverlayAuxVisibility(): void {
    const overlay = this.overlayWindow;
    this.applyOverlayAuxVisibility(!!overlay && !overlay.isDestroyed() && overlay.isVisible());
  }

  // Pill renderer reports its w-fit content size (ResizeObserver → IPC).
  public setPillWindowSize(width: number, height: number): void {
    const w = Math.max(1, Math.ceil(width));
    const h = Math.max(1, Math.ceil(height));
    if (w === this.pillSize.width && h === this.pillSize.height) return;
    this.pillSize = { width: w, height: h };
    this.positionOverlayAuxWindows();
  }

  /** True only on Linux native Wayland: see the overlayAuxInline field. */
  public isOverlayAuxInline(): boolean {
    return this.overlayAuxInline;
  }

  public getPillWindow(): BrowserWindow | null {
    return this.pillWindow;
  }

  public getToggleWindow(): BrowserWindow | null {
    return this.toggleWindow;
  }

  // Overlay renderer → aux windows: UI-state broadcast (expanded/shellWide/
  // theme/opacity/hasContent). Cached for aux (re)loads; hasContent also
  // gates the toggle window's visibility.
  public setOverlayUiState(state: { hasContent?: boolean } & Record<string, unknown>): void {
    const wasExpanded = this.isOverlayExpanded();
    this.lastOverlayUiState = state;
    this.toggleHasContent = !!state?.hasContent;
    for (const w of [this.pillWindow, this.toggleWindow]) {
      if (w && !w.isDestroyed()) w.webContents.send('overlay-ui-state', state);
    }
    this.syncOverlayAuxVisibility();
    // Cmd/Ctrl+B in overlay mode collapses first and hides the window 400 ms
    // later: to the user it is gone from the collapse, so listeners hear it then.
    if (this.isOverlayExpanded() !== wasExpanded) this.notifyVisibilityListener();
  }

  // An aux window asking for the last broadcast, once it is subscribed.
  public getOverlayUiState(): unknown {
    return this.lastOverlayUiState;
  }

  // Aux windows → overlay renderer: user actions (toggle-width, toggle-expand)
  // and the meeting-ended notice. Stop itself is handled in main — see
  // routeOverlayUiAction.
  public forwardOverlayUiAction(action: unknown): void {
    const overlay = this.overlayWindow;
    if (overlay && !overlay.isDestroyed()) {
      overlay.webContents.send('overlay-ui-action', action);
    }
  }

  // Show overlay directly without going through full switchToOverlay flow.
  // Used by IPC handlers to show the overlay independently.
  public showOverlay(): void {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return;

    // Restore opacity in case it was zeroed by hideMainWindow() before a screenshot.
    this.overlayWindow.setOpacity(1);
    this.pillWindow?.setOpacity(1);
    this.toggleWindow?.setOpacity(1);

    // Re-assert z-order on Windows before showing — same DWM demotion risk as
    // switchToOverlay(). Must come before show()/showInactive() so the window
    // lands at the correct level on first paint (issue #136).
    if (process.platform === 'win32') {
      this.overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    }

    if (this.appState.getOverlayMousePassthrough()) {
      // In passthrough/stealth mode: appear on screen without stealing OS focus.
      // The underlying app (Zoom, browser, etc.) must keep focus.
      this.overlayWindow.showInactive();
    } else {
      // Normal interactive mode: show and focus so the user can click/type.
      this.overlayWindow.showInactive();
      // Bring to front without a full app-activate (avoids dock bounce on macOS).
      // setAlwaysOnTop is already set at creation; a focus() call alone is safe.
      this.overlayWindow.focus();
    }
    // Explicit, same-block aux show — see switchToOverlay.
    this.applyOverlayAuxVisibility(true);
  }

  // Hide overlay directly without switching to launcher.
  // Used by IPC handlers to hide the overlay independently.
  public hideOverlay(): void {
    // Stealth typing must never outlive a visible overlay. The keyboard hook
    // swallows keystrokes system-wide and its only "engaged" indicator lives in
    // the overlay UI — so if the overlay is hidden while the tap is engaged, the
    // user has no signal that their keystrokes are still being captured (and,
    // on Windows, cannot type into any other app). Stop it here and on every
    // overlay→launcher switch. No-op when not engaged.
    this.stopStealthTyping();
    // Aux chrome first, in the same block: the pill/toggle are always-on-top,
    // so a body-then-pill sequence leaves them briefly floating alone.
    this.applyOverlayAuxVisibility(false);
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.overlayWindow.hide();
    }
    // In overlay mode the overlay is the main window: it is gone now. Left at
    // "shown", the first Cmd/Ctrl+B only collapsed the hidden overlay and the
    // phone (#667) offered Hide. With it cleared, Cmd/Ctrl+B takes the
    // "hidden but expanded" path in AppState.toggleMainWindow and shows it
    // as it was, in one press.
    if (this.currentWindowMode === 'overlay') this.setWindowVisible(false);
  }

  /**
   * Disengage stealth typing. Called whenever the overlay stops being the
   * visible, active surface (hide, end-meeting → launcher). Safe on every
   * platform and when nothing is engaged: the manager no-ops if inactive, and
   * off macOS/Windows there is no native tap at all.
   */
  private stopStealthTyping(): void {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
      StealthKeyboardManager.getInstance().stop();
    } catch (e) {
      console.error('[WindowHelper] failed to stop stealth typing:', e);
    }
  }

  // Settings > Interface Opacity: while the user holds the slider, the
  // renderer already hides every settings/launcher DOM layer (see
  // startPreviewingOpacity() in SettingsOverlay.tsx) so only the opacity
  // slider card and the mockup preview remain painted. That is not enough on
  // its own — the launcher BrowserWindow's macOS `vibrancy: 'under-window'`
  // paints an NSVisualEffectView material independent of any DOM content, so
  // the "empty" areas behind the hidden DOM still rendered as an opaque-ish
  // dark surface instead of the real desktop, defeating the point of a live
  // preview. `transparent` itself is a creation-time-only BrowserWindow
  // option (Electron cannot toggle it after construction) — createWindow()
  // now always passes `transparent: true` on every platform so this handler
  // has something to work with — but vibrancy and backgroundColor ARE
  // mutable at runtime, so this flips those for the duration of the hold.
  //
  // Windows/Linux have no vibrancy API, so the `setVibrancy` calls are
  // guarded to macOS only; there `setBackgroundColor('#00000000')` alone is
  // enough to let the real desktop show through the frameless window.
  public setLauncherOpacityPreview(active: boolean): void {
    if (!this.launcherWindow || this.launcherWindow.isDestroyed()) return;
    // Only short-circuit the "start previewing" case when already previewing
    // — that branch is the one worth deduping (60fps drag ticks etc. never
    // call this, but a defensive dedupe costs nothing). The "stop
    // previewing" branch must NOT be gated the same way: its values are
    // exactly this window's construction defaults, so re-applying them is
    // always idempotent, and it's the only path that can resync a window
    // whose state disagrees with the flag (e.g. after the did-finish-load
    // resync below runs while the flag was stuck at `true` from a crash
    // mid-drag — see that handler's comment).
    if (active && this.launcherOpacityPreviewActive) return;

    const isMac = process.platform === 'darwin';

    if (active) {
      if (isMac) this.launcherWindow.setVibrancy(null);
      this.launcherWindow.setBackgroundColor('#00000000');
      // macOS renders a native drop shadow from the transparent window's own
      // painted alpha. With vibrancy off, the mockup preview's rgba surfaces
      // are exactly that painted alpha — so as the slider pushes opacity up,
      // the OS draws a soft shadow around the mockup that stacks on top of
      // the mockup's own CSS shadows/border. The real overlay window
      // (createWindow()'s overlaySettings) is `hasShadow: false` for this
      // same reason; the launcher only needs it off for the duration of
      // this preview, since normal launcher UI still wants its window shadow.
      this.launcherWindow.setHasShadow(false);
    } else {
      // Must match the values createWindow() applies at construction.
      if (isMac) this.launcherWindow.setVibrancy('under-window');
      this.launcherWindow.setBackgroundColor(isMac ? '#000000' : '#00000000');
      this.launcherWindow.setHasShadow(true);
    }
    this.launcherOpacityPreviewActive = active;
  }

  public showMainWindow(inactive?: boolean): void {
    // Show the window corresponding to the current mode
    if (this.currentWindowMode === 'overlay') {
      this.switchToOverlay(inactive);
    } else {
      this.switchToLauncher(inactive);
    }
  }

  /**
   * Inputs for the launcher close decision in Undetectable mode (Windows/Linux):
   * the user's "Quit on close" preference, and whether Toggle Visibility is
   * registered right now, so a hide never strands an invisible app.
   */
  private undetectableCloseInputs(): { isUndetectable: boolean; quitOnCloseInUndetectableMode?: boolean; canRestoreWithShortcut: boolean } {
    const toggle = KeybindManager.getInstance().getKeybind('general:toggle-visibility')?.trim() ?? '';
    return {
      isUndetectable: this.appState.getUndetectable(),
      quitOnCloseInUndetectableMode: SettingsManager.getInstance().get('quitWhenClosingWithoutTray'),
      canRestoreWithShortcut: probeAccelerator(toggle, (acc) => globalShortcut.isRegistered(acc)) === 'alive',
    };
  }

  public toggleMainWindow(onCurrentDisplay = false): void {
    if (this.isWindowVisible) {
      this.hideMainWindow();
    } else {
      // Always show without stealing focus — Natively is a ghost overlay.
      // The user is in another app; show the window on top but leave OS focus alone.
      // They can click the window to focus it if they need to type.
      if (onCurrentDisplay) this.prepareShortcutRestore();
      this.showMainWindow(true);
    }
  }

  /** Keep the minimum appropriate to the display, including ordinary window drags. */
  private refreshLauncherMinimum(workArea: Electron.Rectangle): { width: number; height: number } {
    const minimum = clampSizeToAspectRatio(
      Math.min(LAUNCHER_MIN_WIDTH, workArea.width),
      Math.min(LAUNCHER_MIN_HEIGHT, workArea.height),
    );
    const win = this.launcherWindow;
    if (win && !win.isDestroyed()) {
      const [width, height] = win.getMinimumSize();
      if (width !== minimum.width || height !== minimum.height) {
        win.setMinimumSize(minimum.width, minimum.height);
      }
    }
    return minimum;
  }

  /** Position before show/expand, synchronously on Electron's main process. */
  public prepareShortcutRestore(): void {
    const win = this.getMainWindow();
    if (!win || win.isDestroyed()) return;
    const bounds = win.getBounds();
    const display = shortcutRestoreDisplay(screen, BrowserWindow.getFocusedWindow(), bounds);
    const launcher = this.currentWindowMode === 'launcher';
    let restoreBounds = bounds;
    if (launcher) {
      const minimum = this.refreshLauncherMinimum(display.workArea);
      // Account for native minimum-size enforcement before computing the center.
      restoreBounds = {
        ...bounds,
        width: Math.max(bounds.width, minimum.width),
        height: Math.max(bounds.height, minimum.height),
      };
    } else {
      // Use the final dimensions switchToOverlay will apply when showing.
      restoreBounds = {
        ...bounds,
        width: Math.min(bounds.width, Math.floor(display.workArea.width * 0.9)),
        height: Math.min(
          bounds.height > WindowHelper.OVERLAY_BIRTH_HEIGHT ? bounds.height : WindowHelper.OVERLAY_MIN_HEIGHT,
          Math.floor(display.workArea.height * 0.9),
        ),
      };
    }
    const changingDisplay = screen.getDisplayMatching(bounds).id !== display.id;
    let target = shortcutRestoreBounds(
      restoreBounds,
      display.workArea,
      changingDisplay,
      {
        launcher: launcher && !this.launcherFilled,
        // Keep the separate pill above the overlay clear of the menu bar too.
        topInset: launcher ? 0 : Math.max(0, this.pillSize.height + WindowHelper.PILL_GAP - OVERLAY_PANEL_INSET),
      },
    );
    if (launcher && changingDisplay && (this.launcherFilled || this.launcherZoomed)) {
      // A filled or zoomed launcher fills the new display as well. Its restore
      // box moves with it, so un-maximizing does not jump back to the old one.
      target = this.launcherFilled ? { ...display.workArea } : zoomedLauncherBounds(display.workArea);
      if (this.launcherNormalBounds) {
        this.launcherNormalBounds = shortcutRestoreBounds(this.launcherNormalBounds, display.workArea, true, { launcher: true });
      }
    }
    win.setBounds(target, false);
    const actual = win.getBounds();
    if (launcher) {
      this.launcherPosition = { x: actual.x, y: actual.y };
      this.launcherSize = { width: actual.width, height: actual.height };
    } else {
      this.overlayBounds = actual;
      this.positionOverlayAuxWindows();
      this.repositionOverlayPopovers();
    }
  }

  public isOverlayExpanded(): boolean {
    return (this.lastOverlayUiState as { expanded?: boolean } | null)?.expanded !== false;
  }

  public toggleOverlayWindow(): void {
    this.toggleMainWindow();
  }

  public centerAndShowWindow(): void {
    // If a meeting is active (overlay mode), bring the overlay up instead of the
    // launcher — switching to the launcher during a meeting would expose it in the
    // taskbar/dock and break stealth.
    const stealthShow = this.appState.getUndetectable();
    if (this.currentWindowMode === 'overlay') {
      // In undetectable mode, show without stealing focus from the foreground app.
      this.switchToOverlay(stealthShow ? true : undefined);
    } else {
      this.switchToLauncher(stealthShow ? true : undefined);
      this.launcherWindow?.center();
    }
  }

  // --- Swapping Logic ---

  /**
   * `hidden` (2026-10-20, utils/meetingSurface.ts): a notepad meeting. Overlay
   * mode and its placement exactly as a shown switch, but nothing is shown:
   * the state Cmd/Ctrl+B's hide leaves (hideMainWindow), so the same shortcut
   * shows it later through this path.
   */
  public switchToOverlay(inactive?: boolean, opts?: { hidden?: boolean }): void {
    console.log(`[WindowHelper] Switching to OVERLAY (inactive: ${!!inactive}${opts?.hidden ? ', hidden' : ''})`);
    this.currentWindowMode = 'overlay';
    // A hidden switch holds the overlay down against its own renderer's show
    // requests (isOverlayHeldHidden); any real show releases it.
    this.overlayHeldHidden = !!opts?.hidden;
    this.launcherShowOwed = false;
    KeybindManager.getInstance().setMode('overlay'); // Adapted from public PR #123 — verify premium interaction

    // Show Overlay FIRST
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      const currentBounds = this.overlayWindow.getBounds();
      // The saved height is RENDERER-AUTHORED — it is whatever the last applied
      // setBounds produced, and the renderer owns the floor (see
      // naturalWindowHeightFor in src/lib/overlayCustomSize.mjs): the overlay's
      // default state is 154 tall, below OVERLAY_MIN_HEIGHT. Clamping up to 216
      // here would silently undo a size the user dragged to — and it would
      // STICK, because the renderer's ResizeObserver watches CONTENT size, which
      // this bump does not change, so nothing would ever re-report and correct
      // it. The only case the old clamp was really protecting against is a show
      // that raced the renderer's first measurement, when the window still has
      // its birth height; that one still gets the floor.
      const savedBounds = this.overlayBounds
        ? {
            ...this.overlayBounds,
            height:
              this.overlayBounds.height > WindowHelper.OVERLAY_BIRTH_HEIGHT
                ? this.overlayBounds.height
                : WindowHelper.OVERLAY_MIN_HEIGHT,
          }
        : null;
      const workArea = this.getDisplayWorkArea(savedBounds ?? currentBounds);
      const maxAllowedWidth = Math.floor(workArea.width * 0.9);
      const maxAllowedHeight = Math.floor(workArea.height * 0.9);
      const targetBounds = savedBounds
        ? {
            x: Math.min(
              Math.max(savedBounds.x, workArea.x),
              workArea.x + workArea.width - Math.min(savedBounds.width, maxAllowedWidth),
            ),
            y: Math.min(
              Math.max(savedBounds.y, workArea.y),
              workArea.y + workArea.height - Math.min(savedBounds.height, maxAllowedHeight),
            ),
            width: Math.min(savedBounds.width, maxAllowedWidth),
            height: Math.min(savedBounds.height, maxAllowedHeight),
          }
        : {
            x: Math.floor(workArea.x + (workArea.width - WindowHelper.OVERLAY_DEFAULT_WIDTH) / 2),
            y: Math.floor(
              workArea.y +
                workArea.height * WindowHelper.OVERLAY_DEFAULT_TOP_RATIO +
                WindowHelper.PILL_STACK_OFFSET,
            ),
            width: WindowHelper.OVERLAY_DEFAULT_WIDTH,
            height: Math.max(
              Math.min(currentBounds.height, maxAllowedHeight),
              WindowHelper.OVERLAY_MIN_HEIGHT,
            ),
          };

      this.overlayWindow.setBounds(targetBounds);
      this.overlayBounds = this.overlayWindow.getBounds();
      // Not for a hidden switch: the renderer's expansion asks main to show it.
      if (!opts?.hidden) {
        this.appState.recordNativeOomOutboundIpc(this.overlayWindow.webContents.id, 'ensure-expanded', []);
        this.overlayWindow.webContents.send('ensure-expanded');
      }
      // `ensure-expanded` guarantees the overlay renderer comes up expanded,
      // but the PILL only learns that after a renderer→main→pill round trip,
      // and its collapse gate is a 0.22s opacity fade (OverlayAuxWindows).
      // The overlay window/renderer is reused across meetings, so a session
      // that ended collapsed (Cmd+B) leaves the pill's cached state at
      // expanded:false — it would then show at opacity 0 and fade in a quarter
      // second AFTER the body ("the pill appears at a different time than the
      // main body"). Pre-apply the same expansion to the cached state and push
      // it now, so the pill's first painted frame is already expanded.
      this.setOverlayUiState({
        ...((this.lastOverlayUiState as Record<string, unknown> | null) ?? {}),
        expanded: true,
      });

      if (opts?.hidden) {
        this.applyOverlayAuxVisibility(false);
        if (this.overlayWindow.isVisible()) this.overlayWindow.hide();
        this.setWindowVisible(false);
      } else
      // Restore opacity before showing (it may have been zeroed by hideMainWindow).
      // The opacity shield only matters when the overlay is actually going to be
      // capture-excluded, i.e. in undetectable mode — that is the only case where
      // a pre-flag frame could leak. In normal mode the overlay is meant to be
      // visible to captures anyway, so it takes the plain branch below.
      if (process.platform === 'win32' && this.contentProtection) {
        // Opacity Shield: Show at 0 opacity first to prevent frame leak.
        // The aux windows (pill/toggle) show via the overlay's 'show' event,
        // so shield them the same way — they carry the same on-screen chrome.
        this.overlayWindow.setOpacity(0);
        this.pillWindow?.setOpacity(0);
        this.toggleWindow?.setOpacity(0);
        if (inactive) this.overlayWindow.showInactive();
        else this.overlayWindow.show();
        // Bring the aux chrome up in the SAME block as the body, while it is
        // still shielded at opacity 0 — the timer below un-shields all three
        // together. Showing it here rather than waiting for the overlay's
        // 'show' event keeps pill and body on one visual transition; doing it
        // after the timer would flash the pill through content protection.
        this.applyOverlayAuxVisibility(true);
        this.overlayWindow.setContentProtection(true);
        // The pill/toggle are the same chrome as the body and must share its
        // capture visibility. Their creation-time push is overridden by the
        // native applyStealthToWindow (it runs later, on 'ready-to-show', and
        // force-sets NSWindowSharingNone regardless of mode), so without a push
        // here they stay protected on the default path even in normal mode —
        // measured on macOS: body ReadOnly, pill/toggle None. Same value as the
        // body above (this branch only runs while contentProtection is true).
        this.pillWindow?.setContentProtection(this.contentProtection);
        this.toggleWindow?.setContentProtection(this.contentProtection);
        // Small delay to ensure Windows DWM processes the flag before making it opaque

        if (this.opacityTimeout) clearTimeout(this.opacityTimeout);
        this.opacityTimeout = setTimeout(() => {
          this.opacityTimeout = null;
          if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
            this.overlayWindow.setOpacity(1);
            this.pillWindow?.setOpacity(1);
            this.toggleWindow?.setOpacity(1);
            // Re-assert z-order on Windows — DWM can silently demote the HWND after hide/show
            this.overlayWindow.setAlwaysOnTop(true, 'screen-saver');
            if (!inactive) this.overlayWindow.focus();
            // The aux windows were shown and raised before this timer ran.
            this.raiseOverlayAuxWindows();
          }
        }, 60);
      } else {
        // macOS/Linux, and win32 with undetectable mode OFF (the shield above is
        // gated on it), so the win32 z-order push below is reachable again.
        // Restore opacity (may have been zeroed pre-screenshot by hideMainWindow)
        this.overlayWindow.setOpacity(1);
        this.pillWindow?.setOpacity(1);
        this.toggleWindow?.setOpacity(1);
        // Follows undetectable mode (see applyContentProtection). The pill/toggle
        // get the same value for the same reason as the win32 branch above: the
        // native applyStealthToWindow force-protects them after creation, so this
        // show-path push is the only thing that lets them follow the mode.
        this.overlayWindow.setContentProtection(this.contentProtection);
        this.pillWindow?.setContentProtection(this.contentProtection);
        this.toggleWindow?.setContentProtection(this.contentProtection);
        // Re-assert z-order BEFORE show on Windows — DWM processes setAlwaysOnTop
        // synchronously, so calling it before show() ensures the window lands at the
        // correct z-level on first paint. Calling it after focus() would leave a brief
        // window where the HWND is focused at the wrong z-level (issue #136).
        // Skipped on macOS — calling setAlwaysOnTop triggers [NSApp activate] which
        // steals focus from Zoom/browser even when showInactive() was used.
        if (process.platform === 'win32') {
          this.overlayWindow.setAlwaysOnTop(true, 'screen-saver');
        }
        if (inactive) this.overlayWindow.showInactive();
        else this.overlayWindow.show();
        // Same synchronous block as the body's show (see the win32 branch) so
        // pill and shell land on one compositor commit instead of the body
        // first and the pill an event-hop later.
        this.applyOverlayAuxVisibility(true);
        // Only grab focus for explicit user-initiated shows (not shortcut/ghost shows)
        if (!inactive) this.overlayWindow.focus();
      }
      this.setWindowVisible(true);
    }

    // Hide Launcher SECOND
    if (this.launcherWindow && !this.launcherWindow.isDestroyed()) {
      this.launcherWindow.hide();
      this.lastLauncherShowInactive = null;
    }
  }

  /**
   * A notepad meeting (utils/meetingSurface.ts) keeps the overlay hidden. The
   * overlay's renderer asks to be shown whenever it expands (an answer, a
   * notice: NativelyInterface's isExpanded effect → 'show-window'), which would
   * bring it back unasked; 'show-window' from the overlay is ignored while
   * this holds. The user's own show (Cmd/Ctrl+B, a shortcut) goes through
   * switchToOverlay and releases it; leaving the meeting does too.
   */
  private overlayHeldHidden = false;
  public isOverlayHeldHidden(): boolean {
    return this.overlayHeldHidden;
  }

  public switchToLauncher(inactive?: boolean, opts?: { hidden?: boolean }): void {
    this.overlayHeldHidden = false;
    const requestedInactive = !!inactive;
    // `hidden`: enter launcher mode (keys, overlay down) but show no window yet;
    // the launcher is owed until showOwedLauncher() or any later show here.
    const hidden = !!opts?.hidden;
    console.log(`[WindowHelper] Switching to LAUNCHER (inactive: ${requestedInactive}${hidden ? ', hidden' : ''})`);
    // Leaving the overlay (end meeting, etc.) must disengage stealth typing —
    // otherwise the hook keeps swallowing keystrokes with the overlay hidden.
    // No-op if not engaged, or at cold-start where this fires with no session.
    this.stopStealthTyping();
    // An owed show still counts as leaving the overlay, so it gets the app
    // activation below exactly as the Stop it was deferred from would have.
    const wasLauncher = this.currentWindowMode === 'launcher' && !this.launcherShowOwed;
    this.currentWindowMode = 'launcher';
    KeybindManager.getInstance().setMode('launcher'); // Adapted from public PR #123 — verify premium interaction

    const launcherAlreadyVisible =
      !!this.launcherWindow &&
      !this.launcherWindow.isDestroyed() &&
      this.launcherWindow.isVisible() &&
      this.isWindowVisible;
    const overlayAlreadyHidden =
      !this.overlayWindow ||
      this.overlayWindow.isDestroyed() ||
      !this.overlayWindow.isVisible();

    // Cold-start can call switchToLauncher twice (launcher ready-to-show plus
    // startup convergence paths). If the launcher is already visible with the
    // same focus semantics and the overlay is already hidden, skip repeated
    // opacity/show/focus work so Chromium/WindowServer don't repaint mid-animation.
    if (
      wasLauncher &&
      launcherAlreadyVisible &&
      overlayAlreadyHidden &&
      this.lastLauncherShowInactive === requestedInactive
    ) {
      console.log('[WindowHelper] Launcher already visible; skipping duplicate show');
      return;
    }

    // Hide the overlay's floating chrome FIRST — before the launcher show.
    // The pill and toggle are always-on-top windows; the launcher is a regular
    // one, so any frame in which both are up paints the pill OVER the launcher.
    // Chaining their hide off the overlay's 'hide' event put them two steps
    // behind the launcher show (show launcher → hide overlay → 'hide' → hide
    // pill), which is exactly the reported "pill lingers after Stop drops us
    // on the launcher". Hiding them here does NOT open a no-window-visible gap
    // (which is what "Show Launcher FIRST" guards against): the overlay body
    // is still up until the "Hide Overlay SECOND" block below.
    this.applyOverlayAuxVisibility(false);

    // Show Launcher FIRST (a hidden switch shows nothing: another window, the
    // notepad, is still up, so there is no no-window gap to guard against)
    if (hidden) {
      this.launcherShowOwed = true;
      this.setWindowVisible(false);
    } else if (this.launcherWindow && !this.launcherWindow.isDestroyed()) {
      this.launcherShowOwed = false;
      // Minimized (the in-app button, Cmd+M): show() and showInactive() do
      // not reliably bring a miniaturized window back on macOS, so restore it
      // first and one Cmd+B is enough. Not on Windows: there show() and
      // showInactive() (SW_SHOWNOACTIVATE) already restore a minimized
      // window, and restore() would activate it, taking focus from the
      // user's app on a ghost show.
      if (process.platform === 'darwin' && this.launcherWindow.isMinimized()) this.launcherWindow.restore();
      if (process.platform === 'win32' && this.contentProtection) {
        // Opacity Shield: Show at 0 opacity first
        this.launcherWindow.setOpacity(0);
        if (inactive) this.launcherWindow.showInactive();
        else this.launcherWindow.show();
        this.launcherWindow.setContentProtection(true);

        if (this.opacityTimeout) clearTimeout(this.opacityTimeout);
        this.opacityTimeout = setTimeout(() => {
          this.opacityTimeout = null;
          if (this.launcherWindow && !this.launcherWindow.isDestroyed()) {
            this.launcherWindow.setOpacity(1);
            if (!inactive) this.launcherWindow.focus();
          }
        }, 60);
      } else {
        // Hold the window in a local and re-check before focus(): an uncaught
        // TypeError on the focus() line (3.2.1 main.js 526640, 9 macOS installs,
        // mid-run) means the launcher was gone by the time show() returned. Cause
        // unproven; a missed focus is harmless, a throw here kills the app.
        const launcher = this.launcherWindow;
        // Restore opacity (may have been zeroed pre-screenshot by hideMainWindow)
        launcher.setOpacity(1);
        launcher.setContentProtection(this.contentProtection);
        if (inactive) launcher.showInactive();
        else launcher.show();
        if (!inactive && !launcher.isDestroyed()) launcher.focus();
      }
      this.lastLauncherShowInactive = requestedInactive;
      this.setWindowVisible(true);
    }

    // Hide Overlay SECOND
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.overlayWindow.hide();
    }

    // ─── EXPLICITLY ACTIVATE THE APP ON OVERLAY→LAUNCHER SWAPS ─────────────
    // During a meeting Natively is NOT the active macOS app: the overlay is a
    // non-activating panel (type:'panel' + becomesKeyOnlyIfNeeded) so the
    // user's meeting app stays foreground. show()+focus() above cannot
    // reliably foreground us from that state — Focus() uses
    // activateIgnoringOtherApps:NO (never activates while another app is
    // active) and on macOS 14+ cooperative activation the system may deny
    // Show()'s self-activation from a background app. Hiding the always-on-top
    // overlay then removes our only visible surface, so Stop-meeting left the
    // regular-level launcher behind the meeting app ("app goes to background,
    // Cmd+B to recover"). app.focus with steal is the documented API for
    // making the app active. Gates: `!inactive` preserves ghost/showInactive
    // never-steal-focus invariants; `!wasLauncher` restricts to user-initiated
    // overlay→launcher swaps (cold-start ready-to-show has currentWindowMode
    // already 'launcher', so no focus-steal at launch); `!getUndetectable()`
    // because app activation re-reveals the dock tile and would fight the
    // _enforceDockState loop — the stealth path is handled by
    // reassertUndetectableStealth() below.
    if (
      process.platform === 'darwin' &&
      !inactive &&
      !hidden &&
      !wasLauncher &&
      !this.appState.getUndetectable()
    ) {
      app.focus({ steal: true });
    }

    // ─── RE-ASSERT STEALTH AFTER THE ACTIVATING SHOW ───────────────────────
    // The launcher is a REGULAR macOS window (no `type: 'panel'`, no
    // skipTaskbar). show()+focus() above re-activates the app as a foreground
    // app, which on macOS re-registers it and REVEALS the dock tile that
    // app.dock.hide() had suppressed — silently breaking undetectable mode.
    // This is the root cause of "the Natively icon appears in the dock after
    // Stop meeting" (endMeeting swaps overlay→launcher via this method). It is
    // intermittent because macOS coalesces/drops activation-policy changes.
    //
    // Fix it HERE — at the single choke point every launcher show funnels
    // through (Stop meeting, screenshot restore, cold-start convergence) — so no
    // caller can leak the tile. reassertUndetectableStealth() no-ops unless we
    // are on darwin AND currently undetectable, and drives the dock back to
    // hidden through the self-verifying _enforceDockState() loop (polls the OS
    // ground truth app.dock.isVisible() and retries until it sticks), so a
    // dropped or late dock op cannot defeat it. `inactive` shows (showInactive,
    // no focus) don't foreground the app, but we re-assert anyway: it's cheap,
    // idempotent, and guards against macOS revealing the tile on a bare show.
    if (process.platform === 'darwin' && this.appState.getUndetectable()) {
      this.appState.reassertUndetectableStealth();
    } else if (process.platform === 'darwin' && this.appState.getHideDockIcon()) {
      // "Hide Dock icon" (#786): the launcher show above reveals the tile in
      // exactly the same way; re-hide it (the tray stays — not undetectable).
      this.appState.reassertDockPolicy();
    }
  }

  /** Show the launcher a hidden switchToLauncher held back; false when none is owed. */
  public showOwedLauncher(inactive?: boolean): boolean {
    if (!this.launcherShowOwed || this.currentWindowMode !== 'launcher') return false;
    this.switchToLauncher(inactive);
    return true;
  }

  // Simplified setWindowMode that just calls switchers
  public setWindowMode(mode: 'launcher' | 'overlay', inactive?: boolean, opts?: { hidden?: boolean }): void {
    if (mode === 'launcher') {
      this.switchToLauncher(inactive, opts);
    } else {
      this.switchToOverlay(inactive, opts);
    }
  }

  // --- Window Movement (Applies to Overlay mostly, but generalized to active) ---
  private moveActiveWindow(dx: number, dy: number): void {
    const win = this.getMainWindow();
    if (!win) return;

    const [x, y] = win.getPosition();
    win.setPosition(x + dx, y + dy);
  }

  public moveWindowRight(): void {
    this.moveActiveWindow(this.step, 0);
  }
  public moveWindowLeft(): void {
    this.moveActiveWindow(-this.step, 0);
  }
  public moveWindowDown(): void {
    this.moveActiveWindow(0, this.step);
  }
  public moveWindowUp(): void {
    this.moveActiveWindow(0, -this.step);
  }

  private showContextMenu(win: BrowserWindow, point: { x: number; y: number }): void {
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: 'Developer Console',
        click: () => {
          win.webContents.toggleDevTools();
        },
      },
      { type: 'separator' },
      { role: 'reload' },
      { role: 'forceReload' },
      { type: 'separator' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
    ];
    const menu = Menu.buildFromTemplate(template);
    menu.popup({ window: win, x: point.x, y: point.y });
  }

  /**
   * Flush the win32 opacity shield instead of discarding it.
   *
   * switchToOverlay / switchToLauncher show a window at opacity 0, call
   * setContentProtection(true), and restore opacity 60ms later once DWM has
   * applied the capture-exclusion flag. That restore lives in ONE shared
   * this.opacityTimeout. minimizeWindow() / closeWindow() used to cancel it with
   * a bare clearTimeout, so a minimize or a close-to-tray landing inside those
   * 60ms dropped the pending setOpacity(1) and left the window shown-but-fully-
   * transparent. The overlay chrome is skipTaskbar:true and the launcher joins it
   * under undetectable mode, so there is no taskbar button to bring it back — the
   * app is alive and unreachable. That is issue #529, reported on Windows 2.8.8,
   * where #509 widened the shield from undetectable-only to the default Windows
   * path.
   *
   * Flushing early does NOT narrow the capture guarantee, which was the standing
   * worry about this method. Measured on windows-latest: after
   * setContentProtection(true), restoring opacity at t=0ms put 0 pixels of the
   * window into a live getDisplayMedia capture, against a control that saw 81248
   * pixels of the same window unprotected. DWM applies the exclusion before an
   * opacity restore can matter, so the 60ms is not what is buying capture safety.
   *
   * The opacity restore is NOT gated on isVisible(), and that is load-bearing.
   * It used to be, on the theory that skipping hidden windows kept the flush off
   * the screenshot path. Two measurements on a real Windows kernel killed that:
   *
   *  - hideMainWindow() zeroes opacity BEFORE hide() on win32, but it is fully
   *    synchronous, so at every yield point (including the 40ms await in
   *    withScreenshotCaptureSession) those windows are already hidden. Setting
   *    opacity 1 on a hidden window changes nothing anyone can capture, and every
   *    show path re-sets opacity on the way in — measured, all four of them.
   *  - The skip actively CAUSED a bug. applyOverlayAuxVisibility() re-shows the
   *    pill and toggle but never touches their opacity, so a pill hidden inside
   *    the shield window was skipped here at opacity 0 and then re-shown at
   *    opacity 0 — an invisible gap in the overlay chrome that nothing repaired
   *    until the next full switchToOverlay.
   *
   * The z-order re-assert below keeps its isVisible() guard: unlike opacity, it
   * is not repairing state that a later show would otherwise inherit.
   *
   * NOT for the shield's own arm sites: they call setOpacity(0) and then cancel
   * the previous timer, so routing them through here would un-zero the shield
   * they just applied. They keep their bare clearTimeout.
   */
  private finishOpacityShield(): void {
    if (!this.opacityTimeout) return;
    clearTimeout(this.opacityTimeout);
    this.opacityTimeout = null;

    for (const win of [
      this.launcherWindow,
      this.overlayWindow,
      this.pillWindow,
      this.toggleWindow,
    ]) {
      if (win && !win.isDestroyed()) win.setOpacity(1);
    }

    // The overlay's timer re-asserts z-order alongside the opacity restore,
    // because DWM can silently demote the HWND across a hide/show. That timer
    // will never run now, so the flush owes the same re-assert — otherwise an
    // interrupted switch trades "invisible" for "visible but behind everything".
    //
    // Still guarded on isVisible(), unlike the opacity restore above. Z-order is
    // not state a later show inherits — switchToOverlay re-asserts it on the way
    // in — so there is nothing to repair on a hidden window.
    //
    // The timer's focus() is NOT mirrored. We are on the way into a minimize or
    // a close-to-tray; stealing focus there is the opposite of what was asked.
    const overlay = this.overlayWindow;
    if (overlay && !overlay.isDestroyed() && overlay.isVisible()) {
      overlay.setAlwaysOnTop(true, 'screen-saver');
      this.raiseOverlayAuxWindows();
    }
  }

  public minimizeWindow(): void {
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return;
    this.finishOpacityShield();
    win.minimize();
  }

  // The in-app maximize button — and ONLY it — is exempt from the 3:2 lock: it
  // fills the work area at the display's own shape. Every other route to a big
  // window (Win+Up, title-bar double-click, snap, drag) stays 3:2 via
  // enforceLauncherAspectRatio().
  //
  // IMPLEMENTED WITH setBounds, NOT native maximize(). The launcher is a
  // `transparent: true` frameless window, and Windows composites the animated
  // maximize/restore of a layered window badly — the transition visibly
  // flickers and glitches. A single setBounds changes the frame in one step
  // with no OS transition to glitch. The cost is that the window is never in
  // the native "maximized" state, so the fill state is tracked here
  // (launcherFilled) and reported through isMainWindowMaximized().
  public maximizeWindow(): void {
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return;

    if (this.launcherFilled) {
      // Flip the flag BEFORE animating, not after: animateLauncherBounds's
      // reduced-motion path is a synchronous setBounds(), which fires 'resize'
      // in the same tick. enforceLauncherAspectRatio()'s very first guard is
      // `if (this.launcherFilled) return`, and that guard has to see the new
      // state or it clamps the just-restored window as an off-ratio resize.
      this.launcherFilled = false;
      // ONE frame change, nothing else. Note isMaximized() reports true while
      // filled — Electron treats a transparent frameless window whose bounds
      // equal the work area as maximized — so an isMaximized() check here would
      // add a pointless unmaximize() before the setBounds, i.e. a second frame
      // change on the exact path we are trying to keep flicker-free.
      this.animateLauncherBounds(
        this.launcherNormalBounds ?? this.defaultLauncherBounds(win),
        LAUNCHER_CONTRACT_DURATION_MS,
      );
    } else {
      // A genuine OS maximize (Win+Up, snap) may be in effect — unwind it so the
      // window is never both natively maximized and filled.
      if (win.isMaximized()) win.unmaximize();

      if (this.launcherZoomed) {
        // Entering fill from a 3:2 zoom: the current bounds are the zoom box, so
        // fall back to the tracked pre-zoom bounds instead.
        this.launcherNormalBounds = this.launcherNormalBounds ?? this.defaultLauncherBounds(win);
        this.launcherZoomed = false;
      } else {
        // The window is in its normal state RIGHT NOW, so capture it here rather
        // than trusting tracked history: a launcher that was never moved or
        // resized has no history at all, and restoring would otherwise fall back
        // to a default box instead of returning where the window actually was.
        this.launcherNormalBounds = win.getBounds();
      }
      // Same ordering reason as the branch above, mirrored: set the flag first
      // so a synchronous reduced-motion setBounds() sees launcherFilled already
      // true when its 'resize' event reaches enforceLauncherAspectRatio().
      this.launcherFilled = true;
      this.animateLauncherBounds(
        this.getDisplayWorkArea(win.getBounds()),
        LAUNCHER_EXPAND_DURATION_MS,
      );
    }

    this.emitLauncherMaximizedState(this.launcherFilled);
  }

  // Smoothly expands/contracts the launcher to `target`.
  //
  // The OS transition is not used: this window is `transparent: true` (a layered
  // window on Windows), which does not get DWM's fast composition path, so the
  // native maximize/restore animation tears. Stepping the frame ourselves along
  // an easing curve replaces it with motion we control.
  //
  // Per-frame resize bookkeeping is suppressed for the duration (see the
  // 'resize' listener): re-running the settings-window reposition, the bounds
  // tracking and the ratio enforcement on every one of ~14 frames is exactly the
  // kind of per-frame work that turns a smooth resize into a stuttering one. It
  // all runs once, at the end.
  private animateLauncherBounds(target: Electron.Rectangle, durationMs?: number): void {
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return;

    this.cancelLauncherResizeAnimation();

    const duration = durationMs ?? LAUNCHER_EXPAND_DURATION_MS;
    // Honour the OS "reduce motion" / "show animations" setting, which both
    // Fluent and Material require. shouldRenderRichAnimation also covers remote
    // desktop sessions, where animating a window frame is actively harmful:
    // every frame is a full repaint pushed over the wire.
    if (duration <= 0 || !this.shouldAnimateLauncherResize()) {
      win.setBounds(target);
      return;
    }

    const from = win.getBounds();
    const startedAt = Date.now();
    this.launcherAnimating = true;

    const settle = () => {
      this.cancelLauncherResizeAnimation();
      const w = this.launcherWindow;
      if (!w || w.isDestroyed()) return;
      // Land on the exact target: the last eased sample can be a pixel short.
      w.setBounds(target);
      // The bookkeeping that was suppressed during the animation, once.
      this.rememberLauncherNormalBounds();
      this.appState.settingsWindowHelper.reposition(w.getBounds());
    };

    this.launcherResizeTimer = setInterval(() => {
      const w = this.launcherWindow;
      if (!w || w.isDestroyed()) {
        this.cancelLauncherResizeAnimation();
        return;
      }
      const elapsed = Date.now() - startedAt;
      if (elapsed >= duration) {
        settle();
        return;
      }
      w.setBounds(interpolateBounds(from, target, easeLauncherResize(elapsed / duration)));
      // 8ms POLL, NOT 16ms. Node timers are not vsync-aligned, so a 16ms tick
      // that arrives late becomes a dropped frame. Measured on Windows 11 over a
      // 220ms maximize: at a 16ms tick the frame gap ranged 15-32ms (avg 21) —
      // visible hitches; at 8ms it ranged 12-22ms (avg 17, p50 17), i.e. no
      // dropped frames. 4ms was also tried: it fires ~20 times with gaps as low
      // as 3ms, pushing bounds faster than a 60Hz display can present them —
      // extra layered-window repaints for no visible gain.
      //
      // Position is derived from ELAPSED TIME, not from a frame counter, so a
      // late or dropped tick changes the step size, never the total duration.
    }, 8);
  }

  private shouldAnimateLauncherResize(): boolean {
    try {
      const settings = systemPreferences.getAnimationSettings();
      return settings.shouldRenderRichAnimation && !settings.prefersReducedMotion;
    } catch {
      // Never let a settings probe stop the window from resizing at all.
      return true;
    }
  }

  private cancelLauncherResizeAnimation(): void {
    if (this.launcherResizeTimer) {
      clearInterval(this.launcherResizeTimer);
      this.launcherResizeTimer = null;
    }
    this.launcherAnimating = false;
  }

  // Arms/clears the native 3:2 constraint (0 is Electron's documented "clear").
  // Deduped: the fill path deliberately leaves the constraint ARMED, because
  // Electron does not apply it to programmatic setBounds — so filling needs no
  // toggling, and every avoided toggle is one less native frame change that
  // could flicker a transparent window.
  private setLauncherAspectLock(enabled: boolean): void {
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return;
    if (this.launcherAspectLockArmed === enabled) return;
    this.launcherAspectLockArmed = enabled;
    win.setAspectRatio(enabled ? LAUNCHER_ASPECT_RATIO : 0);
  }

  // Snapshot the launcher's bounds whenever it is in its normal state — not
  // zoomed, not OS-maximized, and not mid-correction. This is the only reliable
  // source for "where was the window before it got big", because an OS maximize
  // overwrites the bounds before any of our handlers see the old ones.
  private rememberLauncherNormalBounds(): void {
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return;
    if (
      this.launcherFilled ||
      this.launcherZoomed ||
      this.launcherRatioCorrecting ||
      win.isMaximized()
    ) {
      return;
    }
    this.launcherNormalBounds = win.getBounds();
  }

  // Default 3:2 launcher box, centered on the window's current display. Used as
  // the un-zoom target when no normal bounds were ever recorded.
  private defaultLauncherBounds(win: BrowserWindow): Electron.Rectangle {
    const workArea = this.getDisplayWorkArea(win.getBounds());
    return {
      x: Math.round(workArea.x + (workArea.width - LAUNCHER_DEFAULT_WIDTH) / 2),
      y: Math.round(workArea.y + (workArea.height - LAUNCHER_DEFAULT_HEIGHT) / 2),
      width: LAUNCHER_DEFAULT_WIDTH,
      height: LAUNCHER_DEFAULT_HEIGHT,
    };
  }

  // Last line of defence for the 3:2 lock.
  //
  // setAspectRatio only constrains sizes that go through the OS resize-drag
  // path (WM_SIZING on Windows, NSWindow.aspectRatio on macOS). Anything that
  // sets a size directly — native maximize (Win+Up, title-bar double-click),
  // Aero Snap, a display change, our own setBounds — bypasses it. Verified on
  // Windows 11: a maximize on a 16:9 display yields 1536x864, ratio 1.7778.
  //
  // So whenever the launcher ends up off-ratio, put it back:
  //   • maximized → unmaximize and use the ratio-preserving zoom box instead
  //     (the largest 3:2 box in the work area).
  //   • otherwise → shrink onto 3:2 in place, keeping the origin.
  //
  // EXCEPT while the in-app maximize button's fill is in effect (see
  // maximizeWindow) — that one state is allowed to be non-3:2.
  private enforceLauncherAspectRatio(): void {
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return;
    if (this.launcherRatioCorrecting) return;
    if (this.launcherFilled) return;

    const bounds = win.getBounds();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const ratio = bounds.width / bounds.height;
    // Tolerance covers integer rounding at small sizes; a real violation
    // (16:9 vs 3:2) is ~0.28 off, far outside this.
    if (Math.abs(ratio - LAUNCHER_ASPECT_RATIO) <= 0.01) return;

    this.launcherRatioCorrecting = true;
    try {
      if (win.isMaximized()) {
        // `bounds` is the MAXIMIZED rect — never usable as restore bounds. The
        // pre-maximize rect is already in launcherNormalBounds, captured by the
        // move/resize tracking before the OS took the size over.
        win.unmaximize();
        win.setBounds(zoomedLauncherBounds(this.getDisplayWorkArea(bounds)));
        this.launcherZoomed = true;
        this.emitLauncherMaximizedState(true);
      } else {
        const locked = clampSizeToAspectRatio(bounds.width, bounds.height);
        win.setBounds({
          x: bounds.x,
          y: bounds.y,
          width: locked.width,
          height: locked.height,
        });
      }
    } finally {
      // Released on the next tick, not synchronously: the unmaximize/setBounds
      // above can emit their 'unmaximize'/'resize' events slightly after the
      // call returns, and those handlers must still see the guard.
      setTimeout(() => {
        this.launcherRatioCorrecting = false;
      }, 0);
    }
  }

  private emitLauncherMaximizedState(isMaximized: boolean): void {
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return;
    this.appState.recordNativeOomOutboundIpc(win.webContents.id, 'window-maximized-changed', [
      isMaximized,
    ]);
    win.webContents.send('window-maximized-changed', isMaximized);
  }

  public closeWindow(): void {
    const win = this.launcherWindow;
    if (!win || win.isDestroyed()) return;
    this.finishOpacityShield();
    // On Windows/Linux the 'close' event listener intercepts this
    // and hides to tray unless the app is actually quitting.
    win.close();
  }
}
