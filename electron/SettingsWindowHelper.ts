import { BrowserWindow, screen, app } from "electron"
import { WindowHelper } from "./WindowHelper"
import path from "node:path"
import { attachNoActivate } from "./utils/windowsFocusPolicy"
import { setVisibleOnAllWorkspacesKeepingDock } from "./utils/macDockPolicy"
import { WindowReadiness } from "./utils/windowReadiness"
import { revivePages } from "./utils/rendererLiveness"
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

type WindowActivationOptions = {
    activate?: boolean
}

const POPUP_WEB_PREFERENCES: Electron.WebPreferences = {
    nodeIntegration: false,
    contextIsolation: true,
    preload: path.join(__dirname, "preload.js"),
    backgroundThrottling: false // Keep window ready even when hidden
}

export class SettingsWindowHelper {
    private settingsWindow: BrowserWindow | null = null
    private windowHelper: WindowHelper | null = null;
    private opacityTimeout: NodeJS.Timeout | null = null;
    // Of the current window: painted, and its page up (utils/windowReadiness.ts).
    private readiness: WindowReadiness | null = null;

    public getSettingsWindow(): BrowserWindow | null {
        return this.settingsWindow
    }

    // The popup reports its panel size (update-content-dimensions) and the
    // window hugs it. Applied while hidden too: the window is pre-warmed
    // offscreen and only shown later, so ignoring hidden reports left the
    // first open at the createWindow size until something inside happened to
    // resize. Only a visible window is pulled back onto the screen; the
    // offscreen pre-warm position must stay offscreen.
    public setWindowDimensions(win: BrowserWindow, width: number, height: number): void {
        if (!win || win.isDestroyed()) return
        // Sized first, then shown: a first open waiting on this report comes up
        // at the panel's real size.
        this.applyDimensions(win, width, height)
        if (win === this.settingsWindow) this.readiness?.markPageReady()
    }

    private applyDimensions(win: BrowserWindow, width: number, height: number): void {
        const currentBounds = win.getBounds()
        // Only update if dimensions actually change (avoid infinite loops)
        if (currentBounds.width === width && currentBounds.height === height) return

        win.setSize(width, height)
        if (win.isVisible()) this.ensureVisibleOnScreen()
    }

    // Store offsets relative to main window
    private offsetX: number = 0
    private offsetY: number = 0

    // When opened from the MEETING OVERLAY, the anchor is stored relative to
    // the PANEL (offsetXFromPanel is measured from the panel's left edge =
    // overlay.x + live left margin), not the raw window — the panel animates
    // 600↔732 centered inside the fixed overlay window, so a window-relative
    // offset would leave the dropdown behind when the width spring runs.
    // WindowHelper.repositionOverlayPopovers() drives repositionForOverlay()
    // on every overlay move/resize and panel-width anchor update.
    private overlayAnchor: { offsetXFromPanel: number; offsetY: number } | null = null

    private lastBlurTime: number = 0
    private ignoreBlur: boolean = false;

    constructor() { }

    public setIgnoreBlur(ignore: boolean): void {
        this.ignoreBlur = ignore;
    }

    /**
     * Pre-create the settings window in the background (hidden) for faster first open.
     * Called when the overlay comes up (utils/overlayCompanions.ts).
     */
    public preloadWindow(page?: Electron.WebContents): void {
        if (this.needsWindow()) {
            // Create window off-screen so it's ready but not visible
            this.createWindow(-10000, -10000, page);
        }
    }

    /** The same, for the page process the small windows share (utils/smallWindowProcess.ts). */
    public ahead(): SmallWindow {
        return {
            name: 'settings',
            webPreferences: POPUP_WEB_PREFERENCES,
            needed: () => this.needsWindow(),
            build: (page) => this.preloadWindow(page),
        };
    }

    private needsWindow(): boolean {
        return !this.settingsWindow || this.settingsWindow.isDestroyed();
    }

    public setWindowHelper(wh: WindowHelper): void {
        this.windowHelper = wh;
    }

    /** A first open still loading: forget it. True when there was one. */
    public cancelPendingOpen(): boolean {
        return this.readiness?.cancelPending() ?? false;
    }

    public toggleWindow(x?: number, y?: number): void {
        // Clicked again while the first open is still loading: the second click closes.
        if (this.cancelPendingOpen()) return;

        const mainWindow = this.windowHelper?.getMainWindow() ?? null;
        if (mainWindow && !mainWindow.isDestroyed() && x !== undefined && y !== undefined) {
            const bounds = mainWindow.getBounds();
            this.offsetX = x - bounds.x;
            this.offsetY = y - (bounds.y + bounds.height);
            // Overlay-anchored open: remember the panel-relative offset so the
            // dropdown follows the panel through width springs, drags, and
            // content-height growth.
            const overlayWin = this.windowHelper?.getOverlayWindow?.();
            if (overlayWin && mainWindow === overlayWin) {
                const margin = this.windowHelper?.getOverlayPanelLeftMargin?.() ?? 0;
                this.overlayAnchor = {
                    offsetXFromPanel: x - bounds.x - margin,
                    offsetY: y - (bounds.y + bounds.height),
                };
            } else {
                this.overlayAnchor = null;
            }
        }

        if (this.settingsWindow && !this.settingsWindow.isDestroyed()) {
            // Fix: If window was just closed by blur (e.g. clicking the toggle button), don't re-open immediately
            if (!this.settingsWindow.isVisible() && (Date.now() - this.lastBlurTime < 250)) {
                return;
            }

            if (this.settingsWindow.isVisible()) {
                this.closeWindow(); // Use closeWindow to handle focus restore
            } else {
                this.showWindow(x, y)
            }
        } else {
            this.showWindow(x, y)
        }
    }

    public showWindow(x?: number, y?: number, options: WindowActivationOptions = {}): void {
        revivePages([this.settingsWindow])
        if (!this.settingsWindow || this.settingsWindow.isDestroyed()) this.createWindow(x, y)
        // Still loading: shown as soon as it is painted and sized.
        if (this.readiness && !this.readiness.isReady) {
            this.readiness.whenReady(() => this.showWindow(x, y, options))
            return
        }
        if (!this.settingsWindow || this.settingsWindow.isDestroyed()) return

        const activate = options.activate ?? true;

        // Set parent to ensure it stays on top of the correct window
        const mainWin = this.windowHelper?.getMainWindow();
        if (mainWin && !mainWin.isDestroyed()) {
            this.settingsWindow.setParentWindow(mainWin);
        }

        if (x !== undefined && y !== undefined) {
            this.settingsWindow.setPosition(Math.round(x), Math.round(y))
        }

        // Ensure fully visible on screen
        this.ensureVisibleOnScreen();

        if (process.platform === 'win32' && this.contentProtection) {
            this.settingsWindow.setOpacity(0);
            if (activate) this.settingsWindow.show(); else this.settingsWindow.showInactive();
            this.settingsWindow.setContentProtection(true);

            if (this.opacityTimeout) clearTimeout(this.opacityTimeout);
            this.opacityTimeout = setTimeout(() => {
                if (this.settingsWindow && !this.settingsWindow.isDestroyed()) {
                    this.settingsWindow.setOpacity(1);
                    if (activate) this.settingsWindow.focus();
                }
            }, 60);
        } else {
            this.settingsWindow.setContentProtection(this.contentProtection);
            if (activate) this.settingsWindow.show(); else this.settingsWindow.showInactive();
            if (activate) this.settingsWindow.focus();
        }

        this.emitVisibilityChange(true);

        // Settings staleness fix (2026-08-21): this window is created once at
        // app start and only hidden/shown afterwards, so its React tree's
        // mount-time fetches (credentials, profile/premium, toggle initial
        // states) go stale across shows. The renderer's focus-refresh never
        // fires on the overlay-anchored popover path (showInactive). Tell the
        // renderer it was just shown so it can re-pull main-process state.
        try {
            this.settingsWindow.webContents.send('settings-window-shown');
        } catch { /* renderer not ready — mount fetch covers first open */ }
    }

    // isDestroyed() MUST come before isVisible(): any method call on a
    // destroyed BrowserWindow throws "Object has been destroyed", and here
    // that is an uncaught exception in a launcher move/resize handler, which
    // takes the whole app down (top macOS 3.2.1 crash, main.js 527102).
    public reposition(mainBounds: Electron.Rectangle): void {
        if (!this.settingsWindow || this.settingsWindow.isDestroyed() || !this.settingsWindow.isVisible()) return;

        const newX = mainBounds.x + this.offsetX;
        const newY = mainBounds.y + mainBounds.height + this.offsetY;

        this.settingsWindow.setPosition(Math.round(newX), Math.round(newY));
    }

    // Overlay-anchored variant: x tracks the PANEL's left edge (overlay.x +
    // live margin), y tracks the overlay's bottom edge. Only applies when the
    // dropdown was opened from the overlay.
    public repositionForOverlay(overlayBounds: Electron.Rectangle, panelLeftMargin: number): void {
        if (!this.overlayAnchor) return;
        if (!this.settingsWindow || this.settingsWindow.isDestroyed() || !this.settingsWindow.isVisible()) return;
        this.settingsWindow.setPosition(
            Math.round(overlayBounds.x + panelLeftMargin + this.overlayAnchor.offsetXFromPanel),
            Math.round(overlayBounds.y + overlayBounds.height + this.overlayAnchor.offsetY),
        );
    }

    public closeWindow(): void {
        this.cancelPendingOpen();
        if (this.settingsWindow && !this.settingsWindow.isDestroyed()) {
            this.settingsWindow.hide()
            this.emitVisibilityChange(false);
        }
    }

    private emitVisibilityChange(isVisible: boolean): void {
        // Drive the overlay click-catcher: an overlay-anchored settings
        // dropdown must be dismissible by clicking anywhere outside Natively.
        this.windowHelper?.notifyOverlayPopover?.('settings', isVisible && this.overlayAnchor !== null);
        const mainWindow = this.windowHelper?.getMainWindow() ?? null;
        if (!mainWindow) {
            console.warn('[SettingsWindowHelper] settings-visibility-changed dropped — no main window bound yet.');
            return;
        }
        if (mainWindow.isDestroyed()) return;
        try {
            mainWindow.webContents.send('settings-visibility-changed', isVisible);
        } catch {
            // Renderer is tearing down; ignore.
        }
    }

    // Always hidden: showWindow() shows it once it is ready.
    private createWindow(x?: number, y?: number, page?: Electron.WebContents): void {
        const isMac = process.platform === 'darwin';
        const windowSettings: Electron.BrowserWindowConstructorOptions = {
            width: 180, // Match React component width (SettingsPopup.tsx)
            height: 232, // Starting size only; the renderer reports the panel's real size
            frame: false,
            transparent: true,
            resizable: false,
            fullscreenable: false,
            hasShadow: false,
            alwaysOnTop: true,
            backgroundColor: "#00000000",
            show: false,
            skipTaskbar: true,
            webPreferences: POPUP_WEB_PREFERENCES,
            // ROUND 3 FIX: type: 'panel' is what makes this an NSPanel rather
            // than a regular NSWindow. WITHOUT it, the becomesKeyOnlyIfNeeded
            // and _setPreventsActivation: SPI calls in applyStealthToWindow
            // are no-ops (those are NSPanel-only properties — respondsToSelector
            // returns false on a plain NSWindow). The previous fix only added
            // applyStealthToWindow without the underlying panel type, which is
            // why focus theft persisted. NSPanel + type:'panel' = the same
            // Spotlight/Alfred mechanism the overlay uses.
            ...(isMac ? { type: 'panel' as const } : {}),
        }

        if (x !== undefined && y !== undefined) {
            windowSettings.x = Math.round(x)
            windowSettings.y = Math.round(y)
        }

        this.settingsWindow = new BrowserWindow(aroundPage(windowSettings, page))
        // showWindow() parents this window to the launcher or overlay, and
        // Electron closes child windows with their parent (both macOS and
        // Windows). Drop the reference when that happens so every later call
        // recreates the window instead of touching a destroyed one. The
        // identity check keeps a late 'closed' from an old window from
        // clearing a newer one.
        const createdWindow = this.settingsWindow
        this.readiness?.dispose()
        const readiness = new WindowReadiness()
        this.readiness = readiness
        createdWindow.on('closed', () => {
            readiness.dispose()
            if (this.settingsWindow !== createdWindow) return
            this.readiness = null
            if (this.opacityTimeout) {
                clearTimeout(this.opacityTimeout)
                this.opacityTimeout = null
            }
            this.settingsWindow = null
            this.overlayAnchor = null
            // Release the overlay click-catcher if this was an open dropdown.
            this.windowHelper?.notifyOverlayPopover?.('settings', false)
        })
        require('./preloadBridgeGuard').attachPreloadBridgeGuard(this.settingsWindow, 'settings')
        // Windows counterpart of the NSPanel stealth attributes applied below
        // on macOS: WS_EX_NOACTIVATE so opening/clicking the settings popover
        // mid-meeting never steals foreground focus from the meeting app.
        // Typing in its fields is granted transiently by the preload focusin
        // bridge (see windowsFocusPolicy). Dismissal does not rely on 'blur'
        // for the never-focused case — the overlay popover click-catcher
        // handles outside clicks on all platforms. No-op on macOS/Linux.
        attachNoActivate(this.settingsWindow)

        if (process.platform === "darwin") {
            setVisibleOnAllWorkspacesKeepingDock(this.settingsWindow, true, true)
            this.settingsWindow.setHiddenInMissionControl(true)
            this.settingsWindow.setAlwaysOnTop(true, "floating")
        }

        console.log(`[SettingsWindowHelper] Creating Settings Window with Content Protection: ${this.contentProtection}`);
        this.settingsWindow.setContentProtection(this.contentProtection);

        // Load with query param
        const settingsUrl = isDev
            ? `${startUrl}?window=settings`
            : `${startUrl}?window=settings` // file url also works with search params in modern Electron

        createdWindow.loadURL(settingsUrl).then(() => readiness.markLoaded(), (e) => {
            console.error('[SettingsWindowHelper] Failed to load URL:', e);
            // Not shown empty and not kept: the next open builds it again.
            // (Aborted = a reload took over, and that page reports itself.)
            if (e?.code !== 'ERR_ABORTED' && !createdWindow.isDestroyed()) createdWindow.destroy();
        });

        this.settingsWindow.once('ready-to-show', () => {
            // Apply NSPanel stealth attributes (becomesKeyOnlyIfNeeded +
            // _setPreventsActivation + sharingType=None + collectionBehavior)
            // BEFORE any show() so clicking the Settings button on the
            // Natively overlay doesn't activate the Natively app and dim
            // the user's foreground app (Zoom/browser/IDE) mid-meeting.
            // Without this, settings was a regular focusable window and
            // every interaction stole focus. Failure is non-fatal; logged.
            if (process.platform === 'darwin' && this.settingsWindow && !this.settingsWindow.isDestroyed()) {
                try {
                    // eslint-disable-next-line @typescript-eslint/no-var-requires
                    const { loadNativeModule } = require('./audio/nativeModuleLoader');
                    const native = loadNativeModule();
                    if (native && typeof native.applyStealthToWindow === 'function') {
                        native.applyStealthToWindow(this.settingsWindow.getNativeWindowHandle());
                    }
                } catch (e) {
                    console.error('[SettingsWindowHelper] applyStealthToWindow failed:', e);
                }
            }
            readiness.markPainted()
        })

        // Hide on blur instead of close, to keep state?
        // Or just let user close it.
        // User asked for "independent window", maybe sticky?
        // Let's keep it simple: clicks outside close it if we want "popover" behavior.
        // For now, let it stay open until toggled or ESC.
        this.settingsWindow.on('blur', () => {
            if (this.ignoreBlur) return;
            this.lastBlurTime = Date.now();
            this.closeWindow();
        })

        // ROUND 3 FIX (#1): when Settings becomes visible, stop the
        // CGEventTap. Otherwise the tap intercepts every plain keystroke at
        // OS level and routes them into Natively's chat input — the user
        // can't type API keys (or anything) into Settings fields. Settings
        // input is a long-form interaction; stealth-typing-into-overlay is
        // not what the user wants here. They can re-engage with the hotkey
        // after Settings closes.
        this.settingsWindow.on('show', () => {
            // ROUND 4 FIX (#7): reset blur timestamp on every successful
            // show. Without this, a stale lastBlurTime from a prior session
            // (or from a brief NSPanel-nonactivating blur that did fire)
            // can keep the 250ms toggle-protection guard hot indefinitely,
            // suppressing legitimate user re-toggles. Resetting at show
            // time bounds the guard to "the LAST blur" rather than "any
            // blur ever observed."
            this.lastBlurTime = 0;

            if (process.platform !== 'darwin') return;
            try {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
                StealthKeyboardManager.getInstance().stop();
            } catch (e) {
                console.error('[SettingsWindowHelper] failed to stop stealth tap on show:', e);
            }
        });


    }



    private ensureVisibleOnScreen() {
        if (!this.settingsWindow || this.settingsWindow.isDestroyed()) return;
        const { x, y, width, height } = this.settingsWindow.getBounds();
        const display = screen.getDisplayNearestPoint({ x, y });
        const bounds = display.workArea;

        let newX = x;
        let newY = y;

        if (x + width > bounds.x + bounds.width) {
            newX = bounds.x + bounds.width - width;
        }
        if (y + height > bounds.y + bounds.height) {
            newY = bounds.y + bounds.height - height;
        }

        this.settingsWindow.setPosition(newX, newY);
    }
    private contentProtection: boolean = false; // Track state

    public setContentProtection(enable: boolean): void {
        // Dedupe: avoid redundant DWM affinity churn on Windows when the same
        // value is reapplied (settings IPC + show events + global toggles all
        // converge here). The first call still hits both the in-memory state
        // and the native window; later identical calls no-op.
        if (this.contentProtection === enable && this.settingsWindow && !this.settingsWindow.isDestroyed()) return;
        console.log(`[SettingsWindowHelper] Setting content protection to: ${enable}`);
        this.contentProtection = enable;

        if (this.settingsWindow && !this.settingsWindow.isDestroyed()) {
            this.settingsWindow.setContentProtection(enable);
        }
    }

    // Force-reapply the current content-protection state, bypassing the dedupe
    // guard above. Called after app.dock.hide()/show() flips the macOS
    // activation policy, which can reset the window's sharingType even though
    // our in-memory flag is unchanged.
    public reassertContentProtection(): void {
        if (this.settingsWindow && !this.settingsWindow.isDestroyed()) {
            this.settingsWindow.setContentProtection(this.contentProtection);
        }
    }

    public syncActivationPolicy(): void {
        if (process.platform !== 'win32') return;
        if (!this.settingsWindow || this.settingsWindow.isDestroyed()) return;
        this.settingsWindow.setContentProtection(this.contentProtection);
        if (this.settingsWindow.isVisible()) {
            this.settingsWindow.setOpacity(1);
        }
    }
}
