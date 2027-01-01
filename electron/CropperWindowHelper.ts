import { BrowserWindow, screen, app, ipcMain, IpcMainEvent, globalShortcut } from "electron"
import path from "node:path"
import { setVisibleOnAllWorkspacesKeepingDock } from "./utils/macDockPolicy"
import { attachNoActivate, restoreFocusableOffTaskbar } from "./utils/windowsFocusPolicy"
import { allowRespawn, onRendererGone } from "./utils/rendererLiveness"
import { WindowReadiness } from "./utils/windowReadiness"
import { DEV_SERVER_URL } from './devServerUrl';
import { aroundPage, type SmallWindow } from './utils/smallWindowProcess';

// Force production mode if running as packaged app — matches WindowHelper.ts's
// isDev predicate. A stray NODE_ENV=development in a packaged launch's
// environment must not point this window at a dev server that doesn't exist
// in a shipped build.
const isDev = process.env.NODE_ENV === "development" && !app.isPackaged

const startUrl = isDev
    ? DEV_SERVER_URL
    : `file://${path.join(app.getAppPath(), "dist/index.html")}`

/**
 * CropperWindowHelper configuration constants.
 * These values can be overridden via environment variables for testing/debugging.
 */
/** How often a cropper covering one screen checks which screen the mouse is on. */
const CROPPER_FOLLOW_INTERVAL_MS = 120;

const CROPPER_CONFIG = {
    /** Minimum selection size in pixels (protection against accidental clicks) */
    MIN_SELECTION_SIZE: parseInt(process.env.CROPPER_MIN_SELECTION_SIZE || '5', 10),

    /** Delay in ms before setting opacity to 1 (Windows opacity shield) */
    OPACITY_DELAY_MS: parseInt(process.env.CROPPER_OPACITY_DELAY || '60', 10),

    /** Window type for the cropper window (Linux; macOS uses MAC_WINDOW_TYPE) */
    WINDOW_TYPE: 'toolbar' as const,

    /**
     * macOS window type. Electron ignores 'toolbar' on macOS (a plain
     * NSWindow), and a plain window can only cover another app's fullscreen
     * Space after an activation-policy flip — the flip that left duplicate
     * Dock tiles (utils/macDockPolicy.ts). An NSPanel covers it with no flip.
     */
    MAC_WINDOW_TYPE: 'panel' as const,

    /** Maximum retries for loading cropper URL */
    MAX_LOAD_RETRIES: 3,

    /** Delay between load retries in ms */
    LOAD_RETRY_DELAY_MS: 1000,

    /** How long an area screenshot waits for a cropper that is still loading, in ms */
    READY_LIMIT_MS: 8000,
}

/**
 * Type guard to validate IPC message data as Electron.Rectangle
 */
function isRectangle(obj: unknown): obj is Electron.Rectangle {
    return typeof obj === 'object' && 
           obj !== null && 
           'x' in obj && 
           'y' in obj && 
           'width' in obj && 
           'height' in obj;
}

/**
 * Calculates the combined bounding box of all displays.
 * This represents the entire virtual screen across all monitors.
 * 
 * @returns Rectangle covering all displays with x/y possibly negative
 *          (e.g., if secondary monitor is to the left of primary)
 */
function getCombinedDisplayBounds(): Electron.Rectangle {
    const displays = screen.getAllDisplays();
    
    if (displays.length === 0) {
        // Fallback to primary if no displays found
        const primary = screen.getPrimaryDisplay();
        return primary.bounds;
    }
    
    return combinedBoundsOf(displays);
}

type DisplayGeometry = Pick<Electron.Display, 'id' | 'bounds' | 'scaleFactor'>;

function combinedBoundsOf(displays: ReadonlyArray<Pick<Electron.Display, 'bounds'>>): Electron.Rectangle {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    
    for (const display of displays) {
        const { x, y, width, height } = display.bounds;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + width);
        maxY = Math.max(maxY, y + height);
    }
    
    return {
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY
    };
}

/** Whether the screens use different scale factors (a 150% laptop beside a 100% monitor). */
export function hasMixedScaleFactors(displays: ReadonlyArray<Pick<Electron.Display, 'scaleFactor'>>): boolean {
    return displays.some((d) => d.scaleFactor !== displays[0]?.scaleFactor);
}

/** The screen containing `point`, else the one nearest to it. */
export function displayAtPoint<T extends Pick<Electron.Display, 'bounds'>>(displays: readonly T[], point: Electron.Point): T | undefined {
    let best: T | undefined;
    let bestDistance = Infinity;
    for (const d of displays) {
        const { x, y, width, height } = d.bounds;
        const dx = Math.max(x - point.x, 0, point.x - (x + width - 1));
        const dy = Math.max(y - point.y, 0, point.y - (y + height - 1));
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) { best = d; bestDistance = distance; }
    }
    return best;
}

/**
 * Where the cropper window goes: across every screen, except on Windows when
 * the screens' scale factors differ. There a window's DIP coordinates use ONE
 * scale factor while each screen's bounds use its own, so a window spanning
 * them is not placed where asked (verifyCombinedBounds has logged it) and a
 * selection on the other screens maps to the wrong pixels. On such a layout
 * the cropper covers the screen under the mouse and moves with the mouse
 * (followCursorDisplay). `displayId` is that screen, or null for the span.
 *
 * macOS uses points across all screens, so its layout is unaffected.
 */
export function planCropperCoverage(
    displays: readonly DisplayGeometry[],
    cursor: Electron.Point,
    platform: NodeJS.Platform,
): { bounds: Electron.Rectangle; displayId: number | null } {
    if (platform === 'win32' && displays.length > 1 && hasMixedScaleFactors(displays)) {
        const d = displayAtPoint(displays, cursor) ?? displays[0];
        return { bounds: { ...d.bounds }, displayId: d.id };
    }
    return { bounds: combinedBoundsOf(displays), displayId: null };
}

/**
 * The size the window has while nobody is selecting. A window that waits unseen
 * keeps its pictures (up to three of itself and one of the page's canvas), and
 * this one covers every screen: 84 MB reserved on a 13 inch Retina display, some
 * 20 MB of it really in use, for a whole meeting, whether or not an area is ever
 * picked. So on macOS it waits at one pixel, at the same origin;
 * beginSelection() fits it before it is shown, as it always has. Windows and Linux keep the full size: on Windows a resize is not
 * always placed where asked (verifyCombinedBounds), and Linux makes a new
 * window for each selection.
 */
export function waitingBounds(coverage: Electron.Rectangle, platform: NodeJS.Platform): Electron.Rectangle {
    if (platform !== 'darwin') return coverage;
    return { x: coverage.x, y: coverage.y, width: 1, height: 1 };
}

/** The part of `rect` inside `clip`, or null when they do not overlap. */
export function intersectRect(rect: Electron.Rectangle, clip: Electron.Rectangle): Electron.Rectangle | null {
    const x = Math.max(rect.x, clip.x);
    const y = Math.max(rect.y, clip.y);
    const right = Math.min(rect.x + rect.width, clip.x + clip.width);
    const bottom = Math.min(rect.y + rect.height, clip.y + clip.height);
    if (right <= x || bottom <= y) return null;
    return { x, y, width: right - x, height: bottom - y };
}

/**
 * Where the "Select area" hint goes, in the cropper window's own coordinates:
 * top centre of the screen under the mouse. It used to be sent in desktop
 * coordinates, which the page drew as window coordinates, so with a screen to
 * the left of (or above) the main one the hint sat on the wrong screen.
 */
export function hudPositionFor(
    displays: ReadonlyArray<Pick<Electron.Display, 'bounds'>>,
    cursor: Electron.Point,
    windowBounds: Electron.Rectangle,
): Electron.Point {
    const target = displayAtPoint(displays, cursor);
    const globalPoint = target
        ? { x: target.bounds.x + Math.round(target.bounds.width / 2), y: target.bounds.y + 32 }
        : { x: cursor.x, y: cursor.y };
    return { x: globalPoint.x - windowBounds.x, y: globalPoint.y - windowBounds.y };
}

const CROPPER_WEB_PREFERENCES: Electron.WebPreferences = {
    nodeIntegration: false,
    contextIsolation: true,
    preload: path.join(__dirname, "preload.js")
};

/**
 * Builds the cropper BrowserWindow constructor options for a given platform.
 *
 * Extracted (and platform-injected) so BOTH platform branches are unit-testable
 * without mutating `process.platform`.
 *
 * PLATFORM GATE — `enableLargerThanScreen` is macOS-ONLY, and the gate used to
 * have it backwards: set on win32 (where Electron never reads it) and omitted on
 * darwin, the one platform whose -[NSWindow constrainFrameRect:toScreen:] clamps
 * a window to a single screen. The macOS cropper was therefore silently confined
 * to one display, leaving the rest of the desktop unselectable.
 *
 * The correction is additive — darwin gains the flag, win32 keeps it — so this
 * function changes NOTHING on Windows. See the inline note at the gate.
 *
 * WINDOW TYPE — macOS gets `type: 'panel'`; Linux keeps `'toolbar'`; win32 gets
 * none. Electron ignores 'toolbar' on macOS, so the cropper used to be a plain
 * NSWindow there (and applyStealthToWindow's NSPanel-only attributes were
 * no-ops on it). A plain window only covered another app's fullscreen Space
 * because setVisibleOnAllWorkspaces flipped the activation policy — the flip
 * behind the duplicate Dock tiles. As a panel it covers the fullscreen Space with
 * no flip, and show() no longer activates the app. Verified on the real build
 * over a real fullscreen app (2026-09-23), normal and undetectable mode: the
 * cropper shows on that Space, Esc cancels, a drag captures the app's pixels.
 * ElectronNSPanel subclasses ElectronNSWindow, so enableLargerThanScreen (below)
 * still applies.
 */
export function buildCropperWindowSettings(
    combinedBounds: Electron.Rectangle,
    platform: NodeJS.Platform,
): Electron.BrowserWindowConstructorOptions {
    const settings: Electron.BrowserWindowConstructorOptions = {
        width: combinedBounds.width,
        height: combinedBounds.height,
        x: combinedBounds.x,
        y: combinedBounds.y,
        frame: false,
        transparent: true,
        resizable: false,
        // NOTE: do NOT use fullscreenable: true — on Windows it limits the
        // window to a single monitor.
        fullscreenable: false,
        hasShadow: false,
        alwaysOnTop: true,
        backgroundColor: "#00000000",
        show: false,
        skipTaskbar: true,
        webPreferences: CROPPER_WEB_PREFERENCES
    };

    if (platform === 'darwin') {
        settings.type = CROPPER_CONFIG.MAC_WINDOW_TYPE;
    } else if (platform !== 'win32') {
        settings.type = CROPPER_CONFIG.WINDOW_TYPE;
    }

    // darwin is the ADDITION here; win32 is left exactly as it was found.
    //
    // macOS needs this: -[ElectronNSWindow constrainFrameRect:toScreen:] clamps
    // the window to a single screen unless the flag is set, and for a FRAMELESS
    // window (this one) the flag unconstrains position as well as size — which is
    // precisely what a negative-origin multi-monitor span requires. Without it the
    // macOS cropper silently covered one display.
    //
    // win32 keeps the flag even though Electron documents it as macOS-only and
    // implements it solely in shell/browser/ui/cocoa/electron_ns_window.mm — so it
    // is never read on Windows. It is retained rather than removed because that
    // makes this whole change provably behaviour-neutral on Windows, the platform
    // this cannot be executed on. Dropping a line that is "documented dead" is not
    // worth spending the one risk in the diff on an untestable platform.
    if (platform === 'darwin' || platform === 'win32') {
        settings.enableLargerThanScreen = true;
    }

    return settings;
}

/**
 * Where the picker opens without the keyboard, so the app in front keeps its focus:
 * Escape is then caught by a global shortcut for as long as the picker waits.
 * Linux has no such handling and still opens it with the focus.
 */
export function cropperOpensQuietly(platform: NodeJS.Platform): boolean {
    return platform === 'win32' || platform === 'darwin';
}

/**
 * True when `actual` matches `target` on all four edges.
 */
function boundsMatch(target: Electron.Rectangle, actual: Electron.Rectangle): boolean {
    return actual.x === target.x
        && actual.y === target.y
        && actual.width === target.width
        && actual.height === target.height;
}

/**
 * CropperWindowHelper manages the life cycle of the area-selection window.
 *
 * DESIGN STRATEGY:
 * 1. Create once & reuse: the window is created when a meeting's overlay comes up
 *    (utils/overlayCompanions.ts), or by the first area screenshot, and is hidden and
 *    shown after that. It is shown only once its page can take a selection.
 * 2. Opacity Shield (Windows): Due to DWM (Desktop Window Manager) behavior, content
 *    protection must be applied while the window is invisible (opacity 0) to prevent
 *    frame leakage during screen capture.
 */
export class CropperWindowHelper {
    private cropperWindow: BrowserWindow | null = null
    private opacityTimeout: NodeJS.Timeout | null = null;
    private selectionTimeout: NodeJS.Timeout | null = null;
    private resolvePromise: ((value: Electron.Rectangle | null) => void) | null = null;
    private isUndetectable: boolean = false;
    private isWaitingForSelection: boolean = false;
    private isDisposed: boolean = false;
    private isEscapeRegistered: boolean = false;
    // Of the current window: painted, and its page listening (utils/windowReadiness.ts).
    private readiness: WindowReadiness | null = null;
    // When the window was last rebuilt after losing its renderer (allowRespawn).
    private respawnHistory: number[] = [];
    // Set once the app starts quitting: a renderer going away then is the
    // teardown, and no window must be built in its place.
    private isQuitting: boolean = false;
    // The one screen the window covers (planCropperCoverage), or null when it
    // spans them all. While it is set, the window follows the mouse between
    // screens, except mid-drag (isDragging, reported by the page).
    private coveredDisplayId: number | null = null;
    private followTimer: NodeJS.Timeout | null = null;
    private isDragging: boolean = false;

    // IPC listener references for cleanup
    private readonly confirmedListener: (event: IpcMainEvent, bounds: unknown) => void;
    private readonly cancelledListener: (event: IpcMainEvent) => void;
    private readonly displayPickedListener: (event: IpcMainEvent) => void;
    private readonly dragListener: (event: IpcMainEvent, active: unknown) => void;
    private readonly readyListener: (event: IpcMainEvent) => void;
    private beforeQuitHandler: (() => void) | null = null;

    constructor() {
        // Define IPC listeners as instance methods for proper cleanup
        this.confirmedListener = (event, bounds: unknown) => {
            // Type guard: validate incoming data from renderer process
            if (!isRectangle(bounds)) {
                console.error('[CropperWindowHelper] Invalid bounds type received:', typeof bounds);
                this.rejectCurrentSelection(null);
                this.hideOrClose();
                return;
            }

            // The renderer fires 'cropper-confirmed' with WINDOW-LOCAL coordinates
            // (e.clientX/clientY inside the cropper BrowserWindow, which itself spans
            // the combined multi-monitor virtual screen at combinedBounds.{x,y}). The
            // downstream screenshot pipeline + validateBounds both expect GLOBAL
            // screen coordinates, so we add the cropper window's absolute position.
            //
            // If the cropper window is gone (e.g. closed mid-IPC), there's no safe
            // global mapping; reject the selection rather than forwarding local
            // coords to a global-coordinate consumer.
            const cropperBounds = this.cropperWindow?.getBounds();
            if (!cropperBounds) {
                console.error('[CropperWindowHelper] cropper window missing on confirmed — refusing selection');
                this.rejectCurrentSelection(null);
                this.hideOrClose();
                return;
            }

            let globalBounds: Electron.Rectangle = {
                ...bounds,
                x: bounds.x + cropperBounds.x,
                y: bounds.y + cropperBounds.y,
            };

            // Covering one screen: a drag that ran past its edge keeps the part
            // on this screen, the only part the window could show.
            const covered = this.getCoveredDisplay();
            if (covered) {
                const clipped = intersectRect(globalBounds, covered.bounds);
                if (!clipped) {
                    this.rejectCurrentSelection(null);
                    this.hideOrClose();
                    return;
                }
                globalBounds = clipped;
            }

            // Validate input data for security using global coordinates to support multi-monitor setups
            if (!this.validateBounds(globalBounds)) {
                console.error('[CropperWindowHelper] Invalid bounds received:', globalBounds);
                this.rejectCurrentSelection(null);
                this.hideOrClose();
                return;
            }

            this.resolveCurrentSelection(globalBounds);
            this.hideOrClose();
        };

        this.cancelledListener = () => {
            this.rejectCurrentSelection(null);
            this.hideOrClose();
        };

        // A click without a drag captures the whole screen it was on. The mouse
        // position is read here rather than taken from the page, whose window
        // coordinates are not desktop coordinates on every layout.
        this.displayPickedListener = () => {
            if (!this.isWaitingForSelection) return;
            const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
            const bounds = { ...display.bounds };
            if (!this.validateBounds(bounds)) {
                console.error('[CropperWindowHelper] picked screen failed validation:', bounds);
                this.rejectCurrentSelection(null);
                this.hideOrClose();
                return;
            }
            console.log(`[CropperWindowHelper] whole screen picked: display ${display.id}`, bounds);
            this.resolveCurrentSelection(bounds);
            this.hideOrClose();
        };

        this.dragListener = (_event, active) => {
            this.isDragging = active === true;
        };

        this.readyListener = (event) => {
            const win = this.cropperWindow;
            if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
            this.readiness?.markPageReady();
        };

        // Setup IPC listeners for cropper actions
        ipcMain.on('cropper-confirmed', this.confirmedListener);
        ipcMain.on('cropper-cancelled', this.cancelledListener);
        ipcMain.on('cropper-display-picked', this.displayPickedListener);
        ipcMain.on('cropper-drag', this.dragListener);
        ipcMain.on('cropper-ready', this.readyListener);

        // Fallback cleanup: if app quits before dispose() is called, clean up IPC listeners
        // Store reference so we can remove it if dispose() is called first
        this.beforeQuitHandler = () => {
            this.isQuitting = true;
            if (!this.isDisposed) {
                console.log('[CropperWindowHelper] before-quit: auto-disposing IPC listeners');
                this.unregisterEscapeShortcut();
                ipcMain.removeListener('cropper-confirmed', this.confirmedListener);
                ipcMain.removeListener('cropper-cancelled', this.cancelledListener);
                ipcMain.removeListener('cropper-display-picked', this.displayPickedListener);
                ipcMain.removeListener('cropper-drag', this.dragListener);
                ipcMain.removeListener('cropper-ready', this.readyListener);
                this.stopFollowingCursor();
            }
        };
        app.on('before-quit', this.beforeQuitHandler);
    }

    /**
     * On Windows, the cropper is placed under WS_EX_NOACTIVATE and never receives
     * keyboard focus so the user's foreground app (Zoom / Chrome) never loses focus.
     * On macOS it is a panel that is shown without becoming the key window.
     * We temporarily register a global Escape hotkey while waiting for selection
     * so the user can cancel without having to click or focus the cropper (Issue #518).
     */
    private registerEscapeShortcut(): void {
        if (!cropperOpensQuietly(process.platform)) return;
        if (this.isEscapeRegistered) return;
        try {
            if (typeof globalShortcut !== 'undefined' && globalShortcut && typeof globalShortcut.register === 'function') {
                if (typeof globalShortcut.isRegistered === 'function' && globalShortcut.isRegistered('Escape')) {
                    return;
                }
                const registered = globalShortcut.register('Escape', () => {
                    console.log('[CropperWindowHelper] Escape captured via globalShortcut');
                    this.rejectCurrentSelection(null);
                    this.hideOrClose();
                });
                this.isEscapeRegistered = registered;
                if (!registered) {
                    // Another app holds Escape. On Windows the no-activate cropper never
                    // gets keyboard focus, so it can now only be dismissed by the timeout.
                    // On macOS applyOpacityShield then opens it with the focus instead.
                    console.warn(`[CropperWindowHelper] Could not register global Escape (held by another app?) — cancel falls back to ${process.platform === 'darwin' ? 'the picker taking the focus' : 'the selection timeout'}`);
                }
            }
        } catch (e) {
            console.error('[CropperWindowHelper] Failed to register global Escape shortcut:', e);
        }
    }

    private unregisterEscapeShortcut(): void {
        if (!this.isEscapeRegistered) return;
        try {
            if (typeof globalShortcut !== 'undefined' && globalShortcut && typeof globalShortcut.unregister === 'function') {
                globalShortcut.unregister('Escape');
            }
        } catch (e) {
            console.error('[CropperWindowHelper] Failed to unregister global Escape shortcut:', e);
        }
        this.isEscapeRegistered = false;
    }

    /**
     * Validates the selection area bounds.
     * Checks that bounds are within screen limits and have valid dimensions.
     * Uses early exit optimization for better performance.
     */
    private validateBounds(bounds: Electron.Rectangle): boolean {
        // Check for NaN or Infinity first (fastest checks)
        if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) ||
            !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)) {
            console.warn('[CropperWindowHelper] Invalid bounds: contains NaN or Infinity');
            return false;
        }

        // Round to integers for pixel coordinates
        const x = Math.round(bounds.x);
        const y = Math.round(bounds.y);
        const width = Math.round(bounds.width);
        const height = Math.round(bounds.height);

        // Check for negative coordinates RELATIVE TO THE COMBINED VIEWPORT.
        // Coords can be negative if a monitor is positioned to the left/above the primary.
        // We check against combinedBounds below (out-of-bounds check), not against 0.
        // Check for zero or negative dimensions
        if (width <= 0 || height <= 0) {
            console.warn('[CropperWindowHelper] Invalid bounds: zero or negative dimensions', { width, height });
            return false;
        }

        // Check for minimum size (protection against accidental clicks)
        if (width < CROPPER_CONFIG.MIN_SELECTION_SIZE || height < CROPPER_CONFIG.MIN_SELECTION_SIZE) {
            console.warn('[CropperWindowHelper] Selection too small', { width, height, minSize: CROPPER_CONFIG.MIN_SELECTION_SIZE });
            return false;
        }

        // Check for out of bounds (beyond combined multi-monitor viewport)
        const combinedBounds = getCombinedDisplayBounds();
        const combinedRight = combinedBounds.x + combinedBounds.width;
        const combinedBottom = combinedBounds.y + combinedBounds.height;
        
        // Also check that at least part of selection is on a visible display
        const selectionRight = x + width;
        const selectionBottom = y + height;
        
        if (x < combinedBounds.x || y < combinedBounds.y || 
            selectionRight > combinedRight || selectionBottom > combinedBottom) {
            console.warn('[CropperWindowHelper] Bounds exceed combined multi-monitor viewport', { 
                selection: { x, y, width, height },
                combinedViewport: combinedBounds
            });
            return false;
        }

        // NOTE: We intentionally do NOT check that selection is visible on a display.
        // This allows selection to span across monitors with different heights.
        // The smaller monitor's area in the selection will just have empty/black space.

        console.log(`[CropperWindowHelper] validateBounds PASSED: x=${x}, y=${y}, w=${width}, h=${height}`);
        return true;
    }

    /**
     * Resolves the current selection promise with the given bounds.
     * Resets the selection state.
     * Protection against multiple resolve/reject calls.
     */
    private resolveCurrentSelection(bounds: Electron.Rectangle | null): void {
        this.unregisterEscapeShortcut();
        this.stopFollowingCursor();
        if (!this.isWaitingForSelection) {
            console.warn('[CropperWindowHelper] resolveCurrentSelection called but not waiting for selection');
            return;
        }
        if (this.resolvePromise) {
            this.resolvePromise(bounds);
            this.resolvePromise = null;
        }
        this.isWaitingForSelection = false;
    }

    /**
     * Rejects the current selection promise with null.
     * Resets the selection state.
     * Protection against multiple resolve/reject calls.
     */
    private rejectCurrentSelection(reason?: unknown): void {
        this.unregisterEscapeShortcut();
        this.stopFollowingCursor();
        if (!this.isWaitingForSelection) {
            console.warn('[CropperWindowHelper] rejectCurrentSelection called but not waiting for selection');
            return;
        }
        if (this.resolvePromise) {
            if (reason) {
                console.warn('[CropperWindowHelper] Rejected:', reason);
            }
            this.resolvePromise(null);
            this.resolvePromise = null;
        }
        this.isWaitingForSelection = false;
    }

    public getCropperWindow(): BrowserWindow | null {
        return this.cropperWindow
    }

    /**
     * Updates the content protection state.
     * When enabled, the cropper UI becomes invisible to screen sharing/recording.
     */
    public setContentProtection(enable: boolean): void {
        this.isUndetectable = enable;
        if (this.cropperWindow && !this.cropperWindow.isDestroyed()) {
            this.cropperWindow.setContentProtection(enable);
        }
    }

    // Force-reapply the current content-protection state. Called after
    // app.dock.hide()/show() flips the macOS activation policy, which can reset
    // the window's sharingType even though our in-memory flag is unchanged.
    public reassertContentProtection(): void {
        if (this.cropperWindow && !this.cropperWindow.isDestroyed()) {
            this.cropperWindow.setContentProtection(this.isUndetectable);
        }
    }

    /**
     * Pre-creates the window in hidden state to eliminate cold-start delay.
     * Called when the overlay comes up (utils/overlayCompanions.ts).
     */
    public preload(page?: Electron.WebContents): void {
        if (this.isDisposed) {
            console.warn('[CropperWindowHelper] Cannot preload: instance has been disposed');
            return;
        }
        if (this.needsWindow()) {
            this.createWindow(page);
        }
    }

    /** The same, for the page process the small windows share (utils/smallWindowProcess.ts). */
    public ahead(): SmallWindow {
        return {
            name: 'cropper',
            webPreferences: CROPPER_WEB_PREFERENCES,
            needed: () => !this.isDisposed && this.needsWindow(),
            build: (page) => this.preload(page),
        };
    }

    private needsWindow(): boolean {
        return !this.cropperWindow || this.cropperWindow.isDestroyed();
    }

    /**
     * Shows the cropper and returns a promise that resolves with selection bounds
     * or null if cancelled (ESC/click away).
     *
     * @param timeout - Timeout in milliseconds (default: 30000ms)
     * @throws Error if another selection is already in progress
     */
    public async showCropper(timeout = 30000): Promise<Electron.Rectangle | null> {
        if (this.isDisposed) {
            console.warn('[CropperWindowHelper] Cannot show cropper: instance has been disposed');
            return null;
        }

        // Prevent race condition: only one selection at a time
        if (this.isWaitingForSelection) {
            throw new Error('Another selection is already in progress');
        }

        this.isWaitingForSelection = true;
        this.registerEscapeShortcut();

        return new Promise((resolve, reject) => {
            // Set up selection timeout
            this.selectionTimeout = setTimeout(() => {
                this.selectionTimeout = null;
                this.rejectCurrentSelection(new Error('Selection timeout'));
                this.hideOrClose();
                reject(new Error('Cropper selection timeout'));
            }, timeout);

            this.resolvePromise = (bounds) => {
                if (this.selectionTimeout) {
                    clearTimeout(this.selectionTimeout);
                    this.selectionTimeout = null;
                }
                resolve(bounds);
            };

            if (!this.cropperWindow || this.cropperWindow.isDestroyed()) this.createWindow();
            // A window still loading is shown once its page can take a selection,
            // through the same steps as every later one.
            const readiness = this.readiness;
            if (!readiness || readiness.isReady) return this.beginSelection();
            readiness.whenReady(() => this.beginSelection());
            // Natively's own windows are hidden meanwhile: not for the whole
            // selection timeout. The window keeps loading for the next one.
            const asked = this.resolvePromise;
            setTimeout(() => {
                // Only for the selection it was started for: one asked for later has its own time.
                if (!readiness.isPending || this.resolvePromise !== asked) return;
                console.warn(`[CropperWindowHelper] still loading after ${CROPPER_CONFIG.READY_LIMIT_MS} ms, selection cancelled`);
                this.rejectCurrentSelection(null);
                this.hideOrClose();
            }, CROPPER_CONFIG.READY_LIMIT_MS).unref?.();
        });
    }

    private beginSelection(): void {
        if (!this.isWaitingForSelection || !this.cropperWindow || this.cropperWindow.isDestroyed()) return;
        // F-113: the window was sized to the combined display bounds
        // at CREATION and reused forever — no display
        // change listener exists anywhere. After a monitor plug/unplug
        // or DPI change the stale bounds leave new screen regions
        // unselectable, and the local→global mapping (stale origin)
        // disagrees with validateBounds' FRESH combined bounds, so
        // valid selections were silently rejected. Re-fit on every
        // show; the confirm listener reads getBounds() fresh, so the
        // mapping is correct once the window matches reality.
        this.isDragging = false;
        this.fitToCoverage('show:refit');
        this.sendReset();
        this.applyOpacityShield();
        if (this.coveredDisplayId !== null) this.startFollowingCursor();
    }

    private planCoverage(): { bounds: Electron.Rectangle; displayId: number | null } {
        const displays = screen.getAllDisplays();
        if (displays.length === 0) return { bounds: getCombinedDisplayBounds(), displayId: null };
        return planCropperCoverage(displays, screen.getCursorScreenPoint(), process.platform);
    }

    private getCoveredDisplay(): Electron.Display | undefined {
        if (this.coveredDisplayId === null) return undefined;
        return screen.getAllDisplays().find((d) => d.id === this.coveredDisplayId);
    }

    /** Puts the window where planCoverage says; true when it moved. */
    private fitToCoverage(reason: string): boolean {
        if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return false;
        const coverage = this.planCoverage();
        this.coveredDisplayId = coverage.displayId;
        const current = this.cropperWindow.getBounds();
        if (boundsMatch(coverage.bounds, current)) return false;
        console.log(`[CropperWindowHelper] refitting cropper (${reason}) to`, coverage.bounds);
        this.applyCombinedBounds(coverage.bounds, reason);
        return true;
    }

    /** Clears the page's selection and places the hint on the screen under the mouse. */
    private sendReset(): void {
        if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return;
        const hudPosition = hudPositionFor(screen.getAllDisplays(), screen.getCursorScreenPoint(), this.cropperWindow.getBounds());
        this.cropperWindow.webContents.send('reset-cropper', { hudPosition });
    }

    /**
     * Covering one screen, the window moves to whichever screen the mouse goes
     * to, so every screen stays selectable. Not mid-drag: the selection stays
     * on the screen it started on.
     */
    private startFollowingCursor(): void {
        this.stopFollowingCursor();
        this.followTimer = setInterval(() => {
            if (!this.isWaitingForSelection || this.isDragging || this.isDisposed) return;
            if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return;
            const before = this.coveredDisplayId;
            const coverage = this.planCoverage();
            if (coverage.displayId === null || coverage.displayId === before) return;
            if (this.fitToCoverage('follow')) this.sendReset();
        }, CROPPER_FOLLOW_INTERVAL_MS);
    }

    private stopFollowingCursor(): void {
        if (this.followTimer) {
            clearInterval(this.followTimer);
            this.followTimer = null;
        }
    }

    /**
     * Windows-specific "Opacity Shield" sequence:
     *
     * WHY: If setContentProtection(true) is applied before the window is fully "ready"
     * and shown in the DWM, Windows may ignore the flag.
     *
     * HOW:
     * 1. Set opacity to 0 (invisible to eye, but "active" for DWM)
     * 2. Show window via showInactive() on Windows (never activating show())
     * 3. Apply protection flag
     * 4. Delay to let DWM process the flag
     * 5. Set opacity to 1 (do NOT call focus() on Windows; Issue #518)
     */
    private applyOpacityShield(): void {
        if (!this.cropperWindow || this.isDisposed) return;

        if (process.platform === 'win32') {
            this.cropperWindow.setOpacity(0);
            if (typeof this.cropperWindow.showInactive === 'function') {
                this.cropperWindow.showInactive();
            } else {
                this.cropperWindow.show();
            }
            // showInactive() is SW_SHOWNOACTIVATE, which is not expected to change
            // the z-order, and nothing activates the window any more to raise it.
            // The cropper is created well before it is shown, so any always-on-top window
            // shown since then (Zoom's share toolbar, say) would sit above it.
            // moveTop() raises it without activating (SWP_NOACTIVATE).
            try {
                this.cropperWindow.moveTop();
            } catch (e) {
                console.error('[CropperWindowHelper] moveTop failed:', e);
            }
            this.cropperWindow.setContentProtection(this.isUndetectable);

            // NOTE: Do NOT call maximize() - it limits to current monitor on Windows
            // The window already has correct bounds from createWindow()

            if (this.opacityTimeout) clearTimeout(this.opacityTimeout);
            this.opacityTimeout = setTimeout(() => {
                if (this.cropperWindow && !this.cropperWindow.isDestroyed() && !this.isDisposed) {
                    this.cropperWindow.setOpacity(1);
                    // Issue #518: Do NOT call focus() on Windows! Calling focus()
                    // deactivates the user's foreground app and emits blur/focus events.
                }
            }, CROPPER_CONFIG.OPACITY_DELAY_MS);
        } else if (process.platform === 'darwin' && this.isEscapeRegistered) {
            // The window in front kept losing the keyboard for as long as an area was
            // being picked: show() + focus() made the panel the key window, only so that
            // its page heard Escape. The global Escape does that now (2027-01-02). Not
            // focusable, or the click that starts the selection makes it the key window.
            this.cropperWindow.setContentProtection(this.isUndetectable);
            this.cropperWindow.setFocusable(false);
            this.cropperWindow.showInactive();
        } else {
            // Linux, and a Mac where another app holds Escape: the page hears it itself.
            this.cropperWindow.setContentProtection(this.isUndetectable);
            if (process.platform === 'darwin') restoreFocusableOffTaskbar(this.cropperWindow, process.platform);
            this.cropperWindow.show();
            this.cropperWindow.focus();
        }
    }

    /**
     * Sets the cropper window to `target` and verifies the OS honored it.
     * Returns true when the window ended up exactly at `target`.
     */
    private applyCombinedBounds(target: Electron.Rectangle, reason: string): boolean {
        if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return false;
        this.cropperWindow.setBounds({
            x: target.x,
            y: target.y,
            width: target.width,
            height: target.height
        });
        return this.verifyCombinedBounds(target, reason);
    }

    /**
     * Reads the cropper window's ACTUAL bounds back and reports any divergence
     * from the combined virtual-desktop rectangle we asked for.
     *
     * WHY THIS EXISTS: positioning the cropper used to be fire-and-forget. When
     * the OS declines the request the app carried on as if it had worked, and
     * the failure surfaced as two unrelated-looking symptoms:
     *
     *   1. Desktop regions outside the misplaced window are simply not
     *      selectable — the user drags over them and nothing happens.
     *   2. The confirm listener maps window-local → global using the window's
     *      REAL origin, while validateBounds() checks the result against the
     *      IDEAL combined display bounds. A misplaced window pushes legitimate
     *      selections outside the real display area, so they are silently
     *      rejected.
     *
     * validateBounds() is deliberately NOT relaxed to paper over this: a
     * selection that maps outside real screen territory cannot be captured, so
     * rejecting it is correct. The window placement is what is wrong, and this
     * is the line that says so.
     *
     * Reported on 2.8.7/win32 with a mixed-DPI layout: a setBounds of
     * {x:0, y:-442, w:3627, h:1509} came back as {x:569, y:-83, w:3628, h:1510}.
     * The scale factors are logged alongside the rectangles because that is the
     * evidence needed to confirm (or kill) the per-monitor-DPI hypothesis from
     * a user's log.
     */
    private verifyCombinedBounds(target: Electron.Rectangle, reason: string): boolean {
        if (!this.cropperWindow || this.cropperWindow.isDestroyed()) return false;

        const actual = this.cropperWindow.getBounds();
        if (boundsMatch(target, actual)) {
            console.log(`[CropperWindowHelper] bounds honored (${reason}):`, actual);
            return true;
        }

        console.error(
            `[CropperWindowHelper] bounds NOT honored (${reason}) — the cropper does not cover the virtual desktop. ` +
            'Regions outside it are unselectable, and selections that map outside the real display area will be ' +
            'rejected by validateBounds.',
            {
                requested: target,
                actual,
                displays: screen.getAllDisplays().map(d => ({
                    bounds: d.bounds,
                    scaleFactor: d.scaleFactor
                }))
            }
        );
        return false;
    }

    // Always hidden: showCropper() shows it once it is ready.
    private createWindow(page?: Electron.WebContents): void {
        if (this.isDisposed) {
            console.warn('[CropperWindowHelper] Cannot create window: instance has been disposed');
            return;
        }

        // Every screen, or the one under the mouse (planCropperCoverage).
        const coverage = this.planCoverage();
        const combinedBounds = coverage.bounds;
        this.coveredDisplayId = coverage.displayId;

        console.log(`[CropperWindowHelper] Creating cropper window with bounds:`, combinedBounds, coverage.displayId === null ? '(all screens)' : `(screen ${coverage.displayId})`);

        const firstBounds = waitingBounds(combinedBounds, process.platform);
        const windowSettings = buildCropperWindowSettings(firstBounds, process.platform);

        const win = new BrowserWindow(aroundPage(windowSettings, page))
        require('./preloadBridgeGuard').attachPreloadBridgeGuard(win, 'cropper')
        this.cropperWindow = win
        this.readiness?.dispose()
        const readiness = new WindowReadiness()
        this.readiness = readiness
        // main.ts does not reload this window when its renderer dies, and a
        // window with a dead renderer is not destroyed, so every later area
        // screenshot would show it again: a full-display window nobody can
        // select in, held up until the selection timeout.
        onRendererGone(win, () => this.discardDeadWindow(win))

        // Issue #518: apply WS_EX_NOACTIVATE on Windows right after construction
        // while the window is still hidden, so clicking or dragging the cropper
        // never activates Natively or steals foreground focus from Chrome/Zoom.
        // Nobody types in it (Escape is a global shortcut), so this does not wait for
        // the keyboard hook: without one the click that starts the selection took the
        // focus, and the app in front did not get it back (2027-01-02).
        attachNoActivate(this.cropperWindow, process.platform, { typedInto: false });

        // Apply NSPanel stealth attributes (becomesKeyOnlyIfNeeded +
        // _setPreventsActivation: SPI + sharingType=None + collectionBehavior).
        // Cropper opens during meetings via Cmd+Shift+H — without this, the
        // cropperWindow.show()/.focus() calls below steal focus from the
        // foreground app (Zoom/browser), defeating the whole stealth model.
        //
        // ROUND 2 FIX (#7): stealth-apply moved INTO the same ready-to-show
        // listener as opacity-shield + show (registered ~40 lines below).
        // Two independent ready-to-show listeners had ordering risk: if
        // stealth's try/catch swallowed a native panic, the opacity-shield
        // listener still fired and show() exposed a panel-attribute-less
        // window — focus theft mid-meeting. Consolidating means stealth
        // attempts run BEFORE show in a single listener body. (Stealth is
        // still try/catch-wrapped so a failure doesn't block the cropper
        // from being usable; partial stealth is better than no cropper.)

        // On Windows, ensure window spans all monitors by explicitly setting bounds
        // This is needed because BrowserWindow might auto-adjust to primary monitor.
        // Every path that positions the cropper VERIFIES the result — see
        // verifyCombinedBounds for why a silent mismatch is so damaging.
        if (process.platform === 'win32') {
            this.applyCombinedBounds(combinedBounds, 'create:win32-span');
        } else {
            this.verifyCombinedBounds(firstBounds, 'create');
        }

        if (process.platform === "darwin") {
            setVisibleOnAllWorkspacesKeepingDock(this.cropperWindow, true, true)
            this.cropperWindow.setAlwaysOnTop(true, "screen-saver")
        }

        // Load URL with retry mechanism
        this.loadCropperUrlWithRetry(win, readiness).catch(err => {
            console.error('[CropperWindowHelper] Failed to load cropper:', err);
        });

        win.once('ready-to-show', () => {
            if (win.isDestroyed()) return;
            // Apply stealth attributes BEFORE any show() so the panel never
            // appears with default activation behavior. Failure is logged
            // but non-fatal — partial stealth (panel type + content
            // protection) still applies via the BrowserWindow constructor.
            if (process.platform === 'darwin') {
                try {
                    // eslint-disable-next-line @typescript-eslint/no-var-requires
                    const { loadNativeModule } = require('./audio/nativeModuleLoader');
                    const native = loadNativeModule();
                    if (native && typeof native.applyStealthToWindow === 'function') {
                        native.applyStealthToWindow(win.getNativeWindowHandle());
                    }
                } catch (e) {
                    console.error('[CropperWindowHelper] applyStealthToWindow failed:', e);
                }
            }
            readiness.markPainted();
        })

        // ROUND 3 FIX (#1): stop the stealth tap when Cropper shows so the
        // user's selection-area drag/keystrokes (Esc to cancel, etc.) reach
        // the cropper, not the overlay's hidden chat input. Same rationale
        // as Settings + Model Selector.
        this.cropperWindow.on('show', () => {
            if (process.platform !== 'darwin' && process.platform !== 'win32') return;
            try {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
                StealthKeyboardManager.getInstance().stop();
            } catch (e) {
                console.error('[CropperWindowHelper] failed to stop stealth tap on show:', e);
            }
        });

        this.cropperWindow.on('closed', () => {
            readiness.dispose();
            // A window already replaced (dropWindow) must not end the
            // selection, or drop the reference, of the one that replaced it.
            if (this.cropperWindow !== win) return;
            this.unregisterEscapeShortcut();
            // Protect against race condition: window closed after successful selection
            if (this.isWaitingForSelection) {
                this.rejectCurrentSelection(null);
            }
            this.cropperWindow = null;
        });

        this.cropperWindow.webContents.on('before-input-event', (event, input) => {
            if (input.key === 'Escape') {
                this.rejectCurrentSelection(null);
                this.hideOrClose();
            }
        });
    }

    /**
     * Loads the cropper URL with retry mechanism.
     * Retries up to MAX_LOAD_RETRIES times with exponential backoff. For `win`
     * only: one that replaced it meanwhile runs its own load.
     */
    private async loadCropperUrlWithRetry(win: BrowserWindow, readiness: WindowReadiness): Promise<void> {
        const cropperUrl = `${startUrl}?window=cropper`;
        
        for (let attempt = 1; attempt <= CROPPER_CONFIG.MAX_LOAD_RETRIES; attempt++) {
            if (win.isDestroyed()) return;
            try {
                await win.loadURL(cropperUrl);
                console.log(`[CropperWindowHelper] URL loaded successfully (attempt ${attempt})`);
                readiness.markLoaded();
                return;
            } catch (error) {
                if (win.isDestroyed()) return;
                console.error(`[CropperWindowHelper] Failed to load URL (attempt ${attempt}/${CROPPER_CONFIG.MAX_LOAD_RETRIES}):`, error);
                
                if (attempt === CROPPER_CONFIG.MAX_LOAD_RETRIES) {
                    console.error('[CropperWindowHelper] All load attempts failed');
                    // Not kept: every later area screenshot would wait on it,
                    // with Natively hidden. The next one builds a new window.
                    this.dropWindow(win, 'its page could not be loaded');
                    throw error;
                }
                
                // Wait before retry with exponential backoff
                const delay = CROPPER_CONFIG.LOAD_RETRY_DELAY_MS * attempt;
                console.log(`[CropperWindowHelper] Retrying in ${delay}ms...`);
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
    }

    private hideOrClose(): void {
        this.unregisterEscapeShortcut();
        // Cancelled while still loading: it must not come up afterwards.
        this.readiness?.cancelPending();
        if (this.cropperWindow && !this.cropperWindow.isDestroyed() && !this.isDisposed) {
            if (process.platform === 'linux') {
                // Linux: close and recreate each time (no preload strategy on Linux)
                this.cropperWindow.close();
            } else {
                // Windows & macOS: hide and reuse to avoid cold-start on next call.
                // Windows: reset opacity to 0 first so the opacity-shield sequence
                // works correctly on next show (DWM needs window "invisible" before
                // setContentProtection is applied).
                if (process.platform === 'win32') {
                    this.cropperWindow.setOpacity(0);
                }
                this.cropperWindow.hide();
                const shown = this.cropperWindow.getBounds();
                const waiting = waitingBounds(shown, process.platform);
                if (!boundsMatch(waiting, shown)) this.cropperWindow.setBounds(waiting);
            }
        }
    }

    // This window will not take a selection: end the one in progress (the user
    // gets a cancelled screenshot, not a dead full-display window) and let the
    // window go. False when it is not the current one.
    private dropWindow(win: BrowserWindow, why: string): boolean {
        if (this.isDisposed || this.cropperWindow !== win) return false;
        console.warn(`[CropperWindowHelper] dropping the cropper window: ${why}`);
        this.stopFollowingCursor();
        this.unregisterEscapeShortcut();
        if (this.isWaitingForSelection) this.rejectCurrentSelection(null);
        if (this.opacityTimeout) {
            clearTimeout(this.opacityTimeout);
            this.opacityTimeout = null;
        }
        this.cropperWindow = null;
        this.readiness?.dispose();
        this.readiness = null;
        if (!win.isDestroyed()) win.destroy();
        return true;
    }

    // The cropper's renderer is gone: drop the window and pre-create its
    // replacement the way startup does.
    private discardDeadWindow(win: BrowserWindow): void {
        if (!this.dropWindow(win, 'its renderer is gone')) return;
        // The cropper is pre-created on these two platforms only. Bounded,
        // so a renderer that dies on every start cannot loop; past the limit
        // the window is built by the next screenshot instead.
        if (
            !this.isQuitting &&
            (process.platform === 'win32' || process.platform === 'darwin') &&
            allowRespawn(this.respawnHistory, Date.now())
        ) {
            this.preload();
        }
    }

    public closeWindow(): void {
        if (this.cropperWindow && !this.cropperWindow.isDestroyed() && !this.isDisposed) {
            this.cropperWindow.close();
        }
    }

    /**
     * Disposes of all resources and cleans up IPC listeners.
     * Call this when the application is shutting down or when the instance is no longer needed.
     *
     * IMPORTANT: This instance cannot be reused after disposal.
     */
    public dispose(): void {
        if (this.isDisposed) {
            console.warn('[CropperWindowHelper] dispose() called but already disposed');
            return;
        }

        console.log('[CropperWindowHelper] Disposing...');
        this.isDisposed = true;
        this.unregisterEscapeShortcut();

        // Clear opacity timeout with safety check
        if (this.opacityTimeout) {
            clearTimeout(this.opacityTimeout);
            this.opacityTimeout = null;
            console.log('[CropperWindowHelper] Opacity timeout cleared');
        }

        // Clear selection timeout with safety check
        if (this.selectionTimeout) {
            clearTimeout(this.selectionTimeout);
            this.selectionTimeout = null;
            console.log('[CropperWindowHelper] Selection timeout cleared');
        }

        // Remove before-quit handler to prevent double cleanup
        if (this.beforeQuitHandler) {
            app.removeListener('before-quit', this.beforeQuitHandler);
            this.beforeQuitHandler = null;
        }

        // Remove IPC listeners
        ipcMain.removeListener('cropper-confirmed', this.confirmedListener);
        ipcMain.removeListener('cropper-cancelled', this.cancelledListener);
        ipcMain.removeListener('cropper-display-picked', this.displayPickedListener);
        ipcMain.removeListener('cropper-drag', this.dragListener);
        ipcMain.removeListener('cropper-ready', this.readyListener);
        this.stopFollowingCursor();
        this.readiness?.dispose();
        this.readiness = null;
        console.log('[CropperWindowHelper] IPC listeners removed');

        // Close window. Direct — NOT via closeWindow(): its guard includes
        // `!this.isDisposed`, and isDisposed was set to true above, so the
        // old `this.closeWindow()` call here was a guaranteed no-op and the
        // live BrowserWindow was orphaned by the null on the next line
        // (F-112). destroy() is deliberate for this forced-cleanup path: it
        // skips close events entirely.
        if (this.cropperWindow && !this.cropperWindow.isDestroyed()) {
            this.cropperWindow.destroy();
        }
        this.cropperWindow = null;
        console.log('[CropperWindowHelper] Window closed');

        // Reject any pending selection — bypass the isWaitingForSelection guard
        // since dispose() is a forced cleanup path that can happen at any time.
        if (this.resolvePromise) {
            this.resolvePromise(null);
            this.resolvePromise = null;
            this.isWaitingForSelection = false;
            console.log('[CropperWindowHelper] Pending selection rejected due to disposal');
        }
        console.log('[CropperWindowHelper] Disposal complete');
    }
}
