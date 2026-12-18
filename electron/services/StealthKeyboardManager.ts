import { BrowserWindow, shell, systemPreferences } from 'electron';
import type { CapturedKey, OverlayBoundsInput } from '../audio/nativeModuleLoader';
import { isVerboseLogging } from '../verboseLog';
import { linuxInputAccessHelp } from '../utils/linuxInputAccess';

/**
 * Lifecycle owner for the macOS CGEventTap. JS-side state machine for the
 * "stealth typing mode" that lets the user type into Natively without their
 * foreground app (Zoom, browser, etc.) ever losing key/frontmost status at
 * the OS level.
 *
 * # Activation
 *
 * `toggle()` flips between active and inactive. The activation hotkey
 * (Cmd/Ctrl+Shift+Space, registered via globalShortcut) calls toggle().
 * Carbon hotkey processing happens BEFORE the session event tap, so the
 * hotkey itself is consumed by globalShortcut and never reaches our tap —
 * meaning toggle() works cleanly without us special-casing the hotkey
 * keycode in the captured stream.
 *
 * # Captured-event flow
 *
 * Worker thread (in Rust) → ThreadsafeFunction → this manager's `onKey`
 * callback → broadcast `stealth-key-captured` IPC to the overlay window.
 * The renderer accumulates `chars` into the chat input value programmatically
 * (no DOM keyboard event ever fires on the panel — the input never has to
 * become focused).
 *
 * # Esc / Enter handling
 *
 * Esc (keyCode 53) and Cmd+Enter inside the captured stream auto-stop the
 * tap. We handle this in main rather than relying on the renderer to call
 * stop() because the renderer might be slow / unmounted, and a stuck tap
 * means the user's keystrokes vanish into the void.
 *
 * # Permission failure
 *
 * `start()` returns false if Accessibility is not granted. We surface this
 * to the renderer via `stealth-tap-state` ({active:false, error:'permission'})
 * and offer to open System Settings via the helper below.
 */
/**
 * The window a typing session feeds (2026-10-20). The overlay's chat input, or
 * the notes window: both are typed into without taking focus, so one hook
 * serves both, one at a time. Chosen by main from the window that asked
 * (main.ts stealth-tap:start), never by a renderer.
 */
export type StealthTypingTarget = 'overlay' | 'notes';

export class StealthKeyboardManager {
    private static instance: StealthKeyboardManager | null = null;

    private tap: any | null = null; // StealthKeyboardTap instance from native module
    private active = false;
    // Shortcut-guard: an always-on shortcut-only use of the SAME native hook
    // that swallows the app's own chords even when full stealth typing is off.
    // Default on (explicit false opts out) — see setShortcutGuardEnabled. Windows only.
    private shortcutGuardEnabled = false;
    private guardRunning = false;
    private nativeAvailable = false;
    private idleTimer: NodeJS.Timeout | null = null;
    /// Explicit reference to the overlay BrowserWindow that should receive
    /// captured-key broadcasts. Without this, broadcast() falls back to
    /// `BrowserWindow.getAllWindows()` which fan-outs every keystroke to
    /// settings windows, cropper, model selector — any window that exists.
    /// If a future settings window registers an `onStealthKeyCaptured`
    /// listener (intentionally or accidentally during development), it
    /// would silently receive every user keystroke. Scoping prevents this.
    private overlayWebContents: Electron.WebContents | null = null;
    /// The overlay BrowserWindow, kept alongside its webContents so start() can
    /// enforce "hook engaged ⟹ overlay visible" on Windows (see start()).
    private overlayWindow: BrowserWindow | null = null;
    private overlayBoundsProvider: (() => OverlayBoundsInput | null) | null = null;
    /// The notes window, the second typing sink (setNotesWindow).
    private notesWindow: BrowserWindow | null = null;
    private notesRegistrationToken = 0;
    /// Which window the running session types into.
    private target: StealthTypingTarget = 'overlay';
    /// Monotonic counter incremented on every setOverlayWindow call. The
    /// 'closed' listener captures the token at registration time and only
    /// nulls overlayWebContents if the token still matches. Without this,
    /// equality on WebContents identity is unreliable — Electron may reuse
    /// WebContents instances after `webContents.reload()`, so a `closed`
    /// event from window A could spuriously null a later registration of
    /// window B that happens to have the same WebContents reference.
    private overlayRegistrationToken: number = 0;
    // Idle window before we auto-disengage. Long enough that the user can
    // pause to think mid-question without losing the tap, short enough that
    // a stuck tap can't eat keystrokes into the void if the renderer crashes
    // or the user wandered away. Tunable per UX feedback.
    private static readonly IDLE_TIMEOUT_MS = 10_000;
    // Windows runs a LONG backstop instead of the 10s idle window.
    //
    // macOS parity: on macOS the input holds real DOM focus, which never times
    // out — you can pause to think for a minute and keep typing. The 10s timer
    // only applies to macOS's explicitly hotkey-engaged tap mode. On Windows
    // every click engages the hook (it is the only input path), so a 10s window
    // would silently redirect your typing to the meeting app mid-thought.
    //
    // Not removed outright: unlike macOS DOM focus, the Windows hook SWALLOWS
    // keystrokes system-wide, so a session that somehow outlives its exits would
    // eat every keypress. The real exits (Esc, click outside Natively, app
    // switch — see keyboard_hook_windows.rs) are comprehensive and fire in
    // milliseconds; this is only a last-resort backstop.
    private static readonly IDLE_TIMEOUT_WIN32_MS = 5 * 60_000;

    private static idleTimeoutMs(): number {
        // Linux too: its grab is released by the tap itself on Esc/idle/error, but
        // a 10 s JS timeout would stop the session mid-thought and every later key
        // would land in the meeting app. The native backstop (5 min idle, 15 min
        // cap) is the last resort, as on Windows.
        return process.platform === 'win32' || process.platform === 'linux'
            ? StealthKeyboardManager.IDLE_TIMEOUT_WIN32_MS
            : StealthKeyboardManager.IDLE_TIMEOUT_MS;
    }

    private constructor() {
        this.tap = this.createTapInstance();
        this.nativeAvailable = this.tap !== null;
    }

    public static getInstance(): StealthKeyboardManager {
        if (!StealthKeyboardManager.instance) {
            StealthKeyboardManager.instance = new StealthKeyboardManager();
        }
        return StealthKeyboardManager.instance;
    }

    /**
     * Register the overlay BrowserWindow as the sole recipient of
     * captured-key broadcasts. Called from WindowHelper after the overlay
     * is created. State broadcasts (active/inactive) still fan out to all
     * windows (cheap, low-sensitivity); only key events are scoped.
     */
    public setOverlayBoundsProvider(provider: (() => OverlayBoundsInput | null) | null): void {
        this.overlayBoundsProvider = provider;
    }

    /**
     * Push the latest overlay bounds into the live tap. Wire this to
     * overlayWindow 'resize' / 'move' so the Rust mouse-down classifier
     * stays in sync with the actual OS frame. Safe to call unconditionally
     * — the native side no-ops when the tap is not active, and the
     * provider lambda is the single source of truth for current bounds.
     *
     * Dedup-on-equal at this layer skips the N-API marshal entirely for
     * identical frames (common at animation start/end and during idle
     * height-only updates). The native side also no-ops when inactive.
     */
    public pushBoundsToTap(): void {
        if (!this.tap) return;
        const bounds = this.getOverlayBoundsForTap();
        if (StealthKeyboardManager.boundsEqual(this.lastPushedBounds, bounds)) return;
        this.lastPushedBounds = bounds;
        try {
            this.tap.updateOverlayBounds(bounds);
        } catch (e) {
            console.error('[StealthKeyboardManager] updateOverlayBounds threw:', e);
        }
    }

    private lastPushedBounds: OverlayBoundsInput | null = null;
    private static boundsEqual(a: OverlayBoundsInput | null, b: OverlayBoundsInput | null): boolean {
        if (a === b) return true;
        if (!a || !b) return false;
        return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
    }

    public setOverlayWindow(win: BrowserWindow | null): void {
        // ROUND 4 FIX (#5): bump the token on EVERY call, including null
        // clears. R3 had skipped the bump on null which technically worked
        // for token comparison, but lost the defensive property that any
        // prior window's 'closed' handler is invalidated the moment a new
        // setOverlayWindow() runs (regardless of new value). One u64
        // increment is free; the safety margin is real.
        const myToken = ++this.overlayRegistrationToken;
        if (!win) {
            this.overlayWebContents = null;
            this.overlayWindow = null;
            return;
        }
        this.overlayWindow = !win.isDestroyed() ? win : null;
        // ROUND 2 FIX (#5): Issue a fresh registration token so any
        // previously-registered window's 'closed' handler can detect that
        // it's been superseded and skip the null-out. Identity comparison
        // on WebContents was brittle (WebContents can be reused after
        // reload, leading to false equality and spurious nulling).
        this.overlayWebContents = !win.isDestroyed() ? win.webContents : null;
        win.once('closed', () => {
            // Only clear if THIS registration is still the active one.
            // A later setOverlayWindow() bumped the token; in that case
            // the closure of an older window must NOT touch the field.
            if (this.overlayRegistrationToken === myToken) {
                this.overlayWebContents = null;
                this.overlayWindow = null;
                // The sink is gone — stop capturing. Without this, a hook
                // engaged when the overlay window is destroyed would keep
                // swallowing keystrokes system-wide with nowhere to deliver
                // them, until the idle backstop. Idempotent if already stopped.
                if (this.active) this.stop();
            }
        });
    }

    /**
     * Register the notes window as the second typing sink. Its keys go to it
     * alone, and only while a session it started is running.
     */
    public setNotesWindow(win: BrowserWindow | null): void {
        const myToken = ++this.notesRegistrationToken;
        if (!win || win.isDestroyed()) {
            this.notesWindow = null;
            return;
        }
        this.notesWindow = win;
        win.once('closed', () => {
            if (this.notesRegistrationToken !== myToken) return;
            this.notesWindow = null;
            if (this.active && this.target === 'notes') this.stop();
        });
    }

    /** The window the running session types into (meaningful while active). */
    public getTarget(): StealthTypingTarget {
        return this.target;
    }

    /** Stop the running session if it types into `target`. */
    public stopIfTarget(target: StealthTypingTarget): void {
        if (this.active && this.target === target) this.stop();
    }

    private targetWindow(target: StealthTypingTarget): BrowserWindow | null {
        const win = target === 'notes' ? this.notesWindow : this.overlayWindow;
        return win && !win.isDestroyed() ? win : null;
    }

    /**
     * True if stealth typing is usable right now.
     *
     * Beyond "the binary shipped with the tap", Windows must also decline when a
     * CJK IME is the active keyboard layout: the WH_KEYBOARD_LL hook swallows
     * keystrokes before IMM32/TSF can compose them, and the text it substitutes
     * comes from ToUnicodeEx, which does no composition. Engaging it for those
     * users suppresses the candidate window and limits them to raw Latin.
     *
     * Reporting unavailable routes them through the already-tested no-hook
     * fallback: the overlay is left focusable (see windowsFocusPolicy's
     * availability gate) and typing works through real DOM focus, at the cost of
     * the click taking foreground focus. macOS makes the same trade for the same
     * reason via ImeDetector.shouldAutoEngageStealthTap().
     *
     * NOTE: sampled per call, but the no-activate window policy that consumes it
     * is applied at window creation — so switching INTO an IME mid-session does
     * not retroactively make the overlay focusable. Restarting picks it up.
     */
    public isAvailable(): boolean {
        if (!this.nativeAvailable) return false;
        if (process.platform === 'win32' && this.isImeActive()) return false;
        // Linux grabs the whole keyboard, so it needs /dev/input access, which
        // the user grants outside the app (see linuxInputAccessHelp).
        if (process.platform === 'linux') return this.callNativePermissionCheck();
        return true;
    }

    /** True if the binary supports the tap, ignoring the IME gate. */
    public isNativeTapPresent(): boolean {
        return this.nativeAvailable;
    }

    /**
     * Windows CJK-IME probe. Falls back to `false` (no IME) when the export is
     * missing, so a binary predating this check keeps today's behaviour rather
     * than disabling stealth typing for everyone.
     */
    private isImeActive(): boolean {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { loadNativeModule } = require('../audio/nativeModuleLoader');
            const native = loadNativeModule();
            return typeof native?.isImeKeyboardActive === 'function'
                ? !!native.isImeKeyboardActive()
                : false;
        } catch {
            return false;
        }
    }

    /** True if Accessibility is granted right now. */
    public isPermissionGranted(): boolean {
        // Windows: a WH_KEYBOARD_LL hook needs no OS permission. Route through
        // the native isAccessibilityGranted() (returns true on win32) rather
        // than a JS constant, so the check reflects the actual loaded binary:
        // a stale binary without the hook has no such export → false.
        if (process.platform === 'win32' || process.platform === 'linux') return this.callNativePermissionCheck();
        if (process.platform !== 'darwin') return false;
        // Prefer Electron's systemPreferences (well-supported, no rebuild
        // required). Fall back to the native module's check if Electron's
        // API is unavailable in this version.
        try {
            return systemPreferences.isTrustedAccessibilityClient(false);
        } catch {
            return this.callNativePermissionCheck();
        }
    }

    /**
     * Trigger the macOS Accessibility prompt. Returns the current trust state
     * (almost always false on first call — user needs to grant in System
     * Settings, then restart the app for the tap to bind).
     */
    public requestPermission(): boolean {
        // Windows needs no permission for the keyboard hook — report granted.
        if (process.platform === 'win32') return this.nativeAvailable;
        // Linux has no prompt to show: access is a group membership the user sets
        // up themselves. Report the current state; the help text says how.
        if (process.platform === 'linux') return this.isPermissionGranted();
        if (process.platform !== 'darwin') return false;
        try {
            // Pass true to surface the prompt. macOS shows the standard
            // "App would like to control your computer" dialog.
            return systemPreferences.isTrustedAccessibilityClient(true);
        } catch {
            return false;
        }
    }

    /** Open System Settings → Privacy & Security → Accessibility directly. */
    public openSettings(): void {
        if (process.platform !== 'darwin') return;
        // x-apple.systempreferences URL scheme: documented (mostly) and
        // stable across recent macOS versions. Falls back to the general
        // privacy pane if the deep link fails.
        // shell.openExternal in this Electron version is locally typed to
        // return a boolean (legacy sync signature) rather than Promise<void>
        // — wrap in Promise.resolve so we can chain. Two-level catch: first
        // catches the deep-link failure and tries the parent pane; second
        // catches the fallback's failure and logs. Without the outer catch,
        // the fallback's rejection would be a floating promise warning.
        const tryOpen = (url: string): Promise<unknown> =>
            Promise.resolve(shell.openExternal(url));
        tryOpen('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility')
            .catch(() => tryOpen('x-apple.systempreferences:com.apple.preference.security'))
            .catch((e: unknown) => {
                console.error('[StealthKeyboardManager] failed to open Accessibility settings:', e);
            });
    }

    /** True while the tap is engaged and capturing keystrokes. */
    public isActive(): boolean {
        return this.active;
    }

    /**
     * Engage the tap. Returns false if the native module isn't available
     * or Accessibility isn't granted; the renderer should drive the user
     * through the permission flow in that case.
     */
    public start(target: StealthTypingTarget = 'overlay'): boolean {
        if (!this.tap) return false;
        if (this.active) {
            if (this.target === target) return true;
            // Another Natively window asked (the user clicked from the overlay's
            // input into the notes, or back): the session moves there. The
            // native hook needs no restart; only where keys are sent changes.
            // Windows: the new window must be visible, as below.
            if (process.platform === 'win32') {
                const win = this.targetWindow(target);
                if (!win || !win.isVisible()) return false;
            }
            this.target = target;
            this.broadcastState({ active: true });
            this.armIdleTimer();
            return true;
        }

        // Full stealth typing and the shortcut-guard share the single native
        // hook instance (ACTIVE_HOOK is one global slot). Free the tap from
        // guard mode before engaging the full typing tap; stop() restarts the
        // guard afterwards.
        this.stopGuard();

        // Windows invariant: the hook is engaged ONLY while the overlay is
        // visible. The hook swallows keystrokes system-wide, so engaging it with
        // the overlay hidden (e.g. the hotkey pressed in launcher mode, or after
        // Ctrl+B) would eat the user's keystrokes with no visible indicator and
        // nowhere to deliver them. Refuse in that case. macOS is unchanged — its
        // panel-based path predates this and has no equivalent hazard.
        // The same holds for the notes window when it is the target.
        if (process.platform === 'win32') {
            const win = this.targetWindow(target);
            if (!win || !win.isVisible()) return false;
        }
        this.target = target;

        // ROUND 2 FIX (#12): Flip active=true BEFORE tap.start() so the
        // first captured callback (which can fire on the worker thread the
        // instant the tap binds, before this method returns) doesn't hit
        // handleCapturedKey's `if (!this.active) return;` guard and drop
        // the first keystroke. Roll back to false on tap.start failure.
        //
        // ROUND 3 FIX (#7): also broadcast active=true BEFORE calling
        // tap.start(). Otherwise, a captured Esc that fires between
        // tap.start() returning and the broadcast at the end of this method
        // would invoke handleCapturedKey → broadcastState({active:false})
        // BEFORE we send {active:true} — renderer sees inverted ordering and
        // its stealthTapActiveRef diverges from manager's actual state.
        // Sending active=true first means the worst case is one spurious
        // {active:false} broadcast on permission failure (corrected below).
        this.active = true;
        this.broadcastState({ active: true });
        let ok = false;
        try {
            const overlayBounds = this.getOverlayBoundsForTap();
            const appChords = this.getAppChordTable();
            ok = this.tap.start((err: Error | null, ev: CapturedKey) => {
                if (err) {
                    console.error('[StealthKeyboardManager] tap callback error:', err);
                    return;
                }
                // Defensive: napi-rs may invoke the callback with `undefined`
                // ev during tsfn shutdown / abort sequences. Without this
                // guard, `ev.isKeyDown` below throws → uncaught exception.
                if (!ev) return;
                this.handleCapturedKey(ev);
            }, appChords, /* shortcutOnly */ false, overlayBounds);
        } catch (e) {
            this.active = false;
            this.broadcastState({ active: false }); // correct the optimistic broadcast
            console.error('[StealthKeyboardManager] tap.start threw:', e);
            return false;
        }

        if (!ok) {
            this.active = false;
            if (process.platform === 'linux') this.warnLinuxAccess();
            // Override the optimistic active=true with the failure reason.
            this.broadcastState({ active: false, reason: 'permission' });
            return false;
        }

        // ROUND 4 FIX (#3): hide aux windows that are still visible. With
        // panel-nonactivating, NSPanel blur fires unreliably so Settings /
        // ModelSelector / Cropper can stay open after the user thinks they
        // dismissed them. If the tap engages while one is open, the user
        // sees a stale window with dead inputs (tap intercepts keystrokes
        // at OS level → routes to overlay, not the aux window's React
        // tree). Hiding here closes the loop: engaging the tap = "I want
        // to type into Natively now" implies "no other Natively windows
        // should be competing for input."
        this.hideAuxWindowsForStealth();

        this.armIdleTimer();
        return true;
    }

    /**
     * Hide Settings / ModelSelector / Cropper if they happen to be visible
     * when the stealth tap engages. Lazy require()'d to avoid pulling those
     * helpers into early boot.
     */
    private hideAuxWindowsForStealth(): void {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { AppState } = require('../main');
            const app = AppState.getInstance();
            const settings = app?.settingsWindowHelper?.getSettingsWindow?.();
            if (settings && !settings.isDestroyed() && settings.isVisible()) {
                app.settingsWindowHelper.closeWindow();
            }
            const modelSel = app?.modelSelectorWindowHelper?.getWindow?.();
            if (modelSel && !modelSel.isDestroyed() && modelSel.isVisible()) {
                app.modelSelectorWindowHelper.hideWindow();
            }
            // Cropper: don't auto-close — if the user is mid-selection, hiding
            // would lose their crop. Cropper's own 'show' handler stops the
            // tap (the inverse direction), so the conflict is already
            // unidirectional and acceptable.
        } catch (e) {
            console.error('[StealthKeyboardManager] hideAuxWindowsForStealth failed:', e);
        }
    }

    /** Disengage the tap. Safe to call when inactive. */
    public stop(): void {
        this.clearIdleTimer();
        if (!this.tap) return;
        if (!this.active) return;
        this.tap.stop();
        this.active = false;
        this.broadcastState({ active: false });
        // Full stealth typing released the tap — restore the shortcut-guard so
        // the app's chords stay protected while typing is off.
        this.maybeStartGuard();
    }

    // ─── Shortcut-guard (Windows only) ───────────────────────────────────

    /**
     * Enable/disable the always-on shortcut-guard. Persisted by the caller
     * (SettingsManager 'stealthShortcutGuard'); this only drives the runtime.
     * No-op off Windows. Enabling starts the guard immediately (unless full
     * stealth typing is active, in which case stop() will start it later).
     */
    public setShortcutGuardEnabled(enabled: boolean): void {
        if (this.shortcutGuardEnabled === enabled) return;
        this.shortcutGuardEnabled = enabled;
        if (enabled) this.maybeStartGuard();
        else this.stopGuard();
    }

    /**
     * Windows: whether the running shortcut-guard swallows this app action's
     * chord and fires it, even when another app holds the OS hot key. False
     * elsewhere, and while full stealth typing owns the tap (its chord table
     * was fixed when it started).
     */
    public guardSwallowsAppChord(actionId: string): boolean {
        if (process.platform !== 'win32' || !this.guardRunning || this.active) return false;
        return this.getAppChordTable().some(c => c.id === actionId);
    }

    /** Re-arm the guard with the current chord table (call after a rebind). */
    public refreshShortcutGuard(): void {
        if (!this.guardRunning) return;
        this.stopGuard();
        this.maybeStartGuard();
    }

    /** Start the shortcut-guard if it should run and isn't already. */
    private maybeStartGuard(): void {
        if (process.platform !== 'win32') return;
        if (!this.shortcutGuardEnabled) return;
        if (this.active) return;        // full stealth typing owns the tap
        if (this.guardRunning) return;  // already guarding
        if (!this.tap) return;
        try {
            const appChords = this.getAppChordTable();
            if (appChords.length === 0) return; // nothing to guard
            const ok = this.tap.start((err: Error | null, ev: CapturedKey) => {
                if (err) {
                    console.error('[StealthKeyboardManager] guard callback error:', err);
                    return;
                }
                if (!ev) return;
                this.handleCapturedKey(ev);
            }, appChords, /* shortcutOnly */ true, /* overlayBounds */ null);
            this.guardRunning = !!ok;
            if (!ok) console.warn('[StealthKeyboardManager] shortcut-guard failed to engage (hook blocked?)');
        } catch (e) {
            this.guardRunning = false;
            console.error('[StealthKeyboardManager] maybeStartGuard threw:', e);
        }
    }

    /** Stop the shortcut-guard if running. Safe to call any time. */
    private stopGuard(): void {
        if (!this.guardRunning || !this.tap) return;
        try {
            this.tap.stop();
        } catch (e) {
            console.error('[StealthKeyboardManager] stopGuard threw:', e);
        }
        this.guardRunning = false;
    }

    private armIdleTimer(): void {
        // Guard against creating an orphan timer if a late-arriving captured
        // event tries to arm us after stop() already ran. Without this, a
        // captured-key IPC queued by the worker thread before stop() but
        // processed after would call armIdleTimer on an inactive manager,
        // creating a 10s zombie timer that fires and calls stop() (no-op
        // because already inactive — benign, but log noise + zero value).
        // The guard is fine to put here even though armIdleTimer is also
        // called from start() right after `this.active = true` is set.
        if (!this.active) return;
        this.clearIdleTimer();
        this.idleTimer = setTimeout(() => {
            // No captured keystroke for IDLE_TIMEOUT_MS — assume the user
            // walked away or context-switched. Disengage so subsequent typing
            // goes to whatever they're now focused on, not into a hidden tap.
            if (this.active) this.stop();
        }, StealthKeyboardManager.idleTimeoutMs());
    }

    private clearIdleTimer(): void {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    /** Toggle active state. Bound to the activation hotkey. */
    public toggle(): boolean {
        if (this.active) {
            this.stop();
            return false;
        }
        return this.start();
    }

    // ─── internals ───────────────────────────────────────────────────────

    private createTapInstance(): any | null {
        // macOS: CGEventTap. Windows: WH_KEYBOARD_LL low-level hook. Both native
        // modules export an identical `StealthKeyboardTap` class (see
        // native-module/src/keyboard_tap.rs and keyboard_hook_windows.rs), so
        // this loader is platform-agnostic below. Linux: an evdev grab
        // (keyboard_evdev_linux.rs), same surface, opt-in via /dev/input access.
        if (process.platform !== 'darwin' && process.platform !== 'win32' && process.platform !== 'linux') return null;
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { loadNativeModule } = require('../audio/nativeModuleLoader');
            const native = loadNativeModule();
            if (!native) return null;
            const Ctor = native.StealthKeyboardTap;
            if (typeof Ctor !== 'function') {
                if (isVerboseLogging()) {
                    console.warn(
                        '[StealthKeyboardManager] StealthKeyboardTap constructor missing from native binary — rebuild with `npm run build:native` for stealth typing'
                    );
                }
                return null;
            }
            return new Ctor();
        } catch (e) {
            // Errors here are load failures, not user-correctable conditions —
            // always log so build/dist issues surface. Verbose-gating these
            // would mask real bugs.
            console.error('[StealthKeyboardManager] failed to instantiate native tap:', e);
            return null;
        }
    }

    /** Linux: why the grab could not start, with the fix. Logged, never sudo. */
    private warnLinuxAccess(): void {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const native = require('../audio/nativeModuleLoader').loadNativeModule();
            const help = linuxInputAccessHelp(native?.linuxInputAccess?.() ?? 'missing');
            // 'ok' means access is fine and the grab failed for another reason
            // (a key held down, every keyboard already grabbed): say that instead.
            console.warn(
                '[StealthKeyboardManager]',
                help ?? 'keyboard grab refused (a key was held, or another tool holds every keyboard); try again',
            );
        } catch { /* diagnostics only */ }
    }

    private callNativePermissionCheck(): boolean {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { loadNativeModule } = require('../audio/nativeModuleLoader');
            const native = loadNativeModule();
            return typeof native?.isAccessibilityGranted === 'function'
                ? native.isAccessibilityGranted()
                : false;
        } catch {
            return false;
        }
    }

    private getOverlayBoundsForTap(): OverlayBoundsInput | null {
        const bounds = this.overlayBoundsProvider?.() ?? null;
        if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;
        return bounds;
    }

    /**
     * The app's global shortcuts as a chord table for the native hook. Windows:
     * the chords it swallows + self-dispatches. macOS: the tap sees keys before
     * the Carbon hot keys, so it gets the app's Cmd+A/C/V/X binds to leave
     * alone (it takes those four as edits otherwise). Lazy require() to avoid a
     * KeybindManager ↔ manager import cycle, matching hideAuxWindowsForStealth's
     * pattern.
     */
    private getAppChordTable(): Array<{ vk: number; mods: number; id: string }> {
        if (process.platform !== 'win32' && process.platform !== 'darwin' && process.platform !== 'linux') return [];
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { KeybindManager } = require('./KeybindManager');
            // Windows: the chords the hook swallows and dispatches itself.
            // macOS: the app's Cmd+A/C/V/X binds, which the tap leaves to the
            // hot key instead of running them as edits (macEditChord.ts).
            // Linux: like Windows. The grab swallows the keyboard, so Electron's
            // globalShortcut cannot fire; the tap dispatches these itself.
            return process.platform !== 'darwin'
                ? KeybindManager.getInstance().getGlobalChordTable()
                : KeybindManager.getInstance().getMacEditChordTable();
        } catch (e) {
            console.error('[StealthKeyboardManager] getAppChordTable failed:', e);
            return [];
        }
    }

    /** Fire an app shortcut the native hook swallowed, via KeybindManager. */
    private dispatchAppChord(actionId: string): void {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { KeybindManager } = require('./KeybindManager');
            KeybindManager.getInstance().triggerActionById(actionId);
        } catch (e) {
            console.error('[StealthKeyboardManager] dispatchAppChord failed:', e);
        }
    }

    private handleCapturedKey(ev: CapturedKey): void {
        // App-chord: the native hook (Windows) swallowed one of the app's OWN
        // global shortcuts so it couldn't leak into the foreground app. Dispatch
        // the action instead of typing it. Never carries chars/keyCode.
        if (ev.appChordId) {
            // Fires in BOTH modes: full stealth typing (active) and the always-on
            // shortcut-guard (guardRunning). Drop only if neither is running
            // (a late event queued before a stop()).
            if (!this.active && !this.guardRunning) return;
            if (this.active) this.armIdleTimer(); // idle auto-stop is a full-mode concept
            this.dispatchAppChord(ev.appChordId);
            return;
        }

        if (ev.isOutsideMouseDown) {
            this.stop();
            return;
        }

        // Auto-exit on Esc. ORDER MATTERS: send the captured key event
        // FIRST, then stop() (which broadcasts the inactive state). See
        // the renderer's escSuppressUntilNextActive flag for the matching
        // half of the ordering invariant.
        if (ev.isKeyDown && ev.keyCode === 53) {
            this.sendKeyToTarget(ev);
            this.stop();
            return;
        }
        // Drop captured events that arrive after stop().
        if (!this.active) return;
        this.armIdleTimer();
        this.sendKeyToTarget(ev);
    }

    private sendKeyToTarget(ev: CapturedKey): void {
        // Captured keystrokes are sensitive — never fan out. Send only to
        // the window the session types into: the registered overlay
        // webContents, or the notes window. If unset (e.g., overlay not yet
        // created), drop. The user wouldn't see the result anyway.
        if (this.target === 'notes') {
            const notes = this.targetWindow('notes');
            if (notes) notes.webContents.send('stealth-key-captured', ev);
            return;
        }
        if (this.overlayWebContents && !this.overlayWebContents.isDestroyed()) {
            this.overlayWebContents.send('stealth-key-captured', ev);
        }
    }

    /**
     * Every window hears the state, with the session's target, so each one
     * acts only on its own session (the overlay must not expand for the notes).
     */
    private broadcastState(state: { active: boolean; reason?: string }): void {
        this.broadcast('stealth-tap-state', { ...state, target: this.target });
    }

    private broadcast(channel: string, payload: unknown): void {
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed()) {
                win.webContents.send(channel, payload);
            }
        }
    }
}
