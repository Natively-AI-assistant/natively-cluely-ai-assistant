import fs from 'node:fs';
import { app, globalShortcut, Menu, BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import {
    type KeybindRegistrationFailures,
    NO_REGISTRATION_FAILURES,
    recordRegistrationOutcome,
    beginFullRegistrationPass,
    listRegistrationFailures,
} from './keybindRegistrationState';
import { isRegisterableAccelerator, probeAccelerator } from './acceleratorValidation';
import { buildChordTable, type Win32Chord } from './winChord';
import { buildMacEditChordTable, type MacEditChord } from './macEditChord';
import { SettingsManager } from './SettingsManager';
import { readTextFileSync, writeFileAtomicSync } from './outputs/atomicFile';

export interface KeybindConfig {
    id: string;
    label: string;
    accelerator: string; // Electron Accelerator string
    isGlobal: boolean;   // Registered with globalShortcut
    defaultAccelerator: string;
}

export const DEFAULT_KEYBINDS: KeybindConfig[] = [
    // General
    { id: 'general:toggle-visibility', label: 'Toggle Visibility', accelerator: 'CommandOrControl+B', isGlobal: true, defaultAccelerator: 'CommandOrControl+B' },
    { id: 'general:toggle-mouse-passthrough', label: 'Toggle Mouse Passthrough', accelerator: 'CommandOrControl+Shift+B', isGlobal: true, defaultAccelerator: 'CommandOrControl+Shift+B' },
    { id: 'general:process-screenshots', label: 'Process Screenshots', accelerator: 'CommandOrControl+Enter', isGlobal: true, defaultAccelerator: 'CommandOrControl+Enter' },
    { id: 'general:capture-and-process', label: 'Capture Screen & Ask AI (Global)', accelerator: 'CommandOrControl+Shift+Enter', isGlobal: true, defaultAccelerator: 'CommandOrControl+Shift+Enter' },
    { id: 'general:reset-cancel', label: 'Reset / Cancel', accelerator: 'CommandOrControl+R', isGlobal: false, defaultAccelerator: 'CommandOrControl+R' },
    { id: 'general:take-screenshot', label: 'Take Screenshot', accelerator: 'CommandOrControl+H', isGlobal: true, defaultAccelerator: 'CommandOrControl+H' },
    { id: 'general:selective-screenshot', label: 'Selective Screenshot', accelerator: 'CommandOrControl+Shift+H', isGlobal: true, defaultAccelerator: 'CommandOrControl+Shift+H' },
    // The focused window only (#849): for wide and multi-monitor desktops. No
    // key by default (an empty accelerator is never registered): every free
    // chord near the screenshot keys is taken somewhere, Cmd+Option+H is
    // "Hide Others" in every Mac app and Ctrl+Alt is AltGr on many Windows
    // layouts. Set in Settings › Keybinds. Overlay-only like the other
    // screenshot keys (shouldRegister).
    { id: 'general:active-window-screenshot', label: 'Active Window Screenshot', accelerator: '', isGlobal: true, defaultAccelerator: '' },
    // Capture the active browser tab's page context via the companion extension;
    // falls back to a screenshot when no extension/browser is reachable. Works
    // from any focused app (including the Natively overlay), which the old
    // Chrome-owned hotkey could not. See natively-browser/README.md.
    { id: 'general:capture-dom', label: 'Capture Page / Screen (Browser)', accelerator: 'CommandOrControl+Y', isGlobal: true, defaultAccelerator: 'CommandOrControl+Y' },

    // Chat - Global shortcuts (work even when app is not focused - stealth mode)
    { id: 'chat:whatToAnswer', label: 'What to Answer', accelerator: 'CommandOrControl+1', isGlobal: true, defaultAccelerator: 'CommandOrControl+1' },
    { id: 'chat:clarify', label: 'Clarify', accelerator: 'CommandOrControl+2', isGlobal: true, defaultAccelerator: 'CommandOrControl+2' },
    { id: 'chat:dynamicAction4', label: 'Recap / Brainstorm', accelerator: 'CommandOrControl+3', isGlobal: true, defaultAccelerator: 'CommandOrControl+3' },
    { id: 'chat:followUp', label: 'Follow Up', accelerator: 'CommandOrControl+4', isGlobal: true, defaultAccelerator: 'CommandOrControl+4' },
    { id: 'chat:answer', label: 'Speak', accelerator: 'CommandOrControl+5', isGlobal: true, defaultAccelerator: 'CommandOrControl+5' },
    { id: 'chat:codeHint', label: 'Get Code Hint', accelerator: 'CommandOrControl+6', isGlobal: true, defaultAccelerator: 'CommandOrControl+6' },
    { id: 'chat:brainstorm', label: 'Brainstorm Approaches', accelerator: 'CommandOrControl+7', isGlobal: true, defaultAccelerator: 'CommandOrControl+7' },
    // Accepts the overlay's suggestion card (DynamicActionBar). Global like the
    // rest of this family: the overlay never takes keyboard focus during a
    // meeting (a no-activate panel), so an in-page key (the old Tab) never
    // reached it while Zoom or Meet had focus.
    { id: 'chat:acceptSuggestion', label: 'Use Suggestion', accelerator: 'CommandOrControl+8', isGlobal: true, defaultAccelerator: 'CommandOrControl+8' },
    // Scroll shortcuts are global so they work in stealth mode without the user
    // having to click the Natively window first (regression fix for issue #233).
    // Each press kicks an inertial scroll loop in the renderer: a single tap
    // glides ~250ms then decelerates, rapid taps sustain motion. macOS Carbon
    // HotKey API does not auto-repeat with Cmd held, so inertia is what gives
    // the "hold to scroll" feel without a native key listener.
    //
    // Horizontal uses Cmd/Ctrl+Alt+Left/Right to avoid colliding with the macOS
    // line-start/line-end caret-jump shortcut that would otherwise misfire in
    // every text input system-wide while Natively is running.
    { id: 'chat:scrollUp', label: 'Scroll Up', accelerator: 'CommandOrControl+Up', isGlobal: true, defaultAccelerator: 'CommandOrControl+Up' },
    { id: 'chat:scrollDown', label: 'Scroll Down', accelerator: 'CommandOrControl+Down', isGlobal: true, defaultAccelerator: 'CommandOrControl+Down' },
    { id: 'chat:scrollLeft', label: 'Scroll Left (code block)', accelerator: 'CommandOrControl+Alt+Left', isGlobal: true, defaultAccelerator: 'CommandOrControl+Alt+Left' },
    { id: 'chat:scrollRight', label: 'Scroll Right (code block)', accelerator: 'CommandOrControl+Alt+Right', isGlobal: true, defaultAccelerator: 'CommandOrControl+Alt+Right' },
    // CommandOrControl+Shift+Space because bare Cmd+Space is Spotlight on macOS
    // and Ctrl+Space is the IME source switcher. The overlay is created with
    // type:'panel' on macOS, so focusing it does not activate the Natively app —
    // the user's foreground app keeps focus in the dock/menu bar/screen-share.
    { id: 'chat:focusInput', label: 'Toggle Stealth Typing', accelerator: 'CommandOrControl+Shift+Space', isGlobal: true, defaultAccelerator: 'CommandOrControl+Shift+Space' },

    // Window Movement - Global shortcuts (stealth window positioning)
    { id: 'window:move-up', label: 'Move Window Up', accelerator: 'CommandOrControl+Shift+Up', isGlobal: true, defaultAccelerator: 'CommandOrControl+Shift+Up' },
    { id: 'window:move-down', label: 'Move Window Down', accelerator: 'CommandOrControl+Shift+Down', isGlobal: true, defaultAccelerator: 'CommandOrControl+Shift+Down' },
    { id: 'window:move-left', label: 'Move Window Left', accelerator: 'CommandOrControl+Shift+Left', isGlobal: true, defaultAccelerator: 'CommandOrControl+Shift+Left' },
    { id: 'window:move-right', label: 'Move Window Right', accelerator: 'CommandOrControl+Shift+Right', isGlobal: true, defaultAccelerator: 'CommandOrControl+Shift+Right' },

    // Dictation (services/dictation): press to record the mic, press again to
    // copy the tidied text to the clipboard. Registered only while Settings ›
    // Audio › Dictation is on (shouldRegister), so by default it takes no key.
    { id: 'dictation:toggle', label: 'Dictate to Clipboard', accelerator: 'CommandOrControl+Shift+D', isGlobal: true, defaultAccelerator: 'CommandOrControl+Shift+D' },
];

/**
 * The shortcut diagnostics (telemetry/settingsWindowsShortcuts.ts): told every
 * verdict, they send shortcuts_registered once a launch and shortcut_refused for
 * a newly refused key, on the next turn. Loaded on first use; a load that fails
 * leaves registration exactly as it is.
 */
let shortcutTelemetryModule: typeof import('./telemetry/settingsWindowsShortcuts') | null | undefined;
function shortcutTelemetry(): typeof import('./telemetry/settingsWindowsShortcuts') | null {
    if (shortcutTelemetryModule !== undefined) return shortcutTelemetryModule;
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        shortcutTelemetryModule = require('./telemetry/settingsWindowsShortcuts');
    } catch {
        shortcutTelemetryModule = null;
    }
    return shortcutTelemetryModule ?? null;
}

export class KeybindManager {
    private static instance: KeybindManager;
    private keybinds: Map<string, KeybindConfig> = new Map();
    private filePath: string;
    private windowHelper: any; // Type avoided for circular dep, passed in init
    private onUpdateCallbacks: (() => void)[] = [];
    private onShortcutTriggeredCallbacks: ((actionId: string) => void)[] = [];
    private activeMode: 'launcher' | 'overlay' = 'launcher';
    // The overlay is ignoring the mouse (AppState.setOverlayMousePassthrough).
    // Nothing on it can be clicked then, so its exit shortcut must be OS-wide
    // even with global shortcuts off (shouldRegister).
    private clickThroughActive = false;
    private healthCheckTimer: NodeJS.Timeout | null = null;
    // Ids whose globalShortcut.register() call did not take. Kept as state
    // rather than fire-and-forget IPC because the first registration pass runs
    // from the constructor — before any BrowserWindow exists — so every push at
    // that point is sent to nobody. A renderer mounting later reads this via
    // `keybinds:get-registration-failures` to seed its conflict UI. Rules live
    // in keybindRegistrationState.ts so they can be tested without Electron.
    private registrationFailures: KeybindRegistrationFailures = NO_REGISTRATION_FAILURES;
    // Accelerators already reported as unrepresentable. Purely a log damper: the
    // health check re-tests every keybind every 10 s, and without this an
    // accelerator the user cannot see is broken would print an error six times a
    // minute for the life of the process. Cleared by a full re-registration pass
    // so a rebind is reported afresh.
    private unusableAccelerators: Set<string> = new Set();
    // How often to poll that OS-registered shortcuts are still alive (ms).
    // 10 s is aggressive enough to recover within one poll cycle after a
    // passthrough toggle, sleep/wake, or workspace switch.
    private static readonly HEALTH_CHECK_INTERVAL_MS = 10_000;

    public setMode(mode: 'launcher' | 'overlay') {
        if (this.activeMode === mode) return;
        this.activeMode = mode;
        console.log(`[KeybindManager] Mode changed to: ${mode}. Refreshing global shortcuts.`);
        this.registerGlobalShortcuts();
        this.notifyChordsChanged();
    }

    /**
     * Click-through turned on or off. With global shortcuts on, its exit key is
     * already registered and nothing changes. With them off, the key is taken
     * from other apps only while click-through is on, then given back.
     */
    public setClickThroughActive(active: boolean): void {
        if (this.clickThroughActive === active) return;
        this.clickThroughActive = active;
        if (this.getGlobalShortcutsEnabled()) return;
        this.registerGlobalShortcuts();
        this.notifyChordsChanged();
    }

    /**
     * Click-through is about to turn on: make its exit hot key ready and say
     * whether this app holds it. A key the OS dropped (the health check would
     * restore it within 10 s) is re-registered here first, so a passing drop
     * is not mistaken for another app holding the key. On false the caller
     * refuses and calls setClickThroughActive(false).
     */
    public armClickThroughExitHotkey(): boolean {
        const exitId = 'general:toggle-mouse-passthrough';
        this.setClickThroughActive(true);
        if (this.isActionHotkeyRegistered(exitId)) return true;
        this.revalidateShortcuts();
        return this.isActionHotkeyRegistered(exitId);
    }

    /** Whether this app holds the OS hot key of a global action right now. */
    public isActionHotkeyRegistered(actionId: string): boolean {
        const kb = this.keybinds.get(actionId);
        const acc = kb?.accelerator?.trim();
        if (!kb?.isGlobal || !acc) return false;
        return probeAccelerator(acc, a => globalShortcut.isRegistered(a)) === 'alive';
    }

    /**
     * A setting that decides whether some shortcut is registered changed
     * (Settings › Audio › Dictation): re-register and re-arm the Windows guard.
     */
    public refreshRegistrations(): void {
        this.registerGlobalShortcuts();
        this.notifyChordsChanged();
        this.broadcastUpdate();
    }

    public getGlobalShortcutsEnabled(): boolean {
        return SettingsManager.getInstance().get('globalShortcutsEnabled') !== false;
    }

    public setGlobalShortcutsEnabled(enabled: boolean): void {
        if (this.getGlobalShortcutsEnabled() === enabled) return;
        SettingsManager.getInstance().set('globalShortcutsEnabled', enabled);
        console.log(`[KeybindManager] Global shortcuts ${enabled ? 'enabled' : 'disabled'}`);
        this.registerGlobalShortcuts();
        this.notifyChordsChanged();
        this.broadcastUpdate();
    }

    private shouldRegister(actionId: string): boolean {
        // Issue #517: with global shortcuts off, only Toggle Visibility stays
        // OS-wide. Without it a hidden stealth window (no Dock/taskbar icon)
        // has no way back short of the tray or a relaunch.
        //
        // Issue #845: the click-through exit key too, but only while
        // click-through is on. The overlay ignores the mouse then and is shown
        // without focus, so a focused-window keydown can never reach it: without
        // this, turning click-through on left no way out short of a force quit.
        if (!this.getGlobalShortcutsEnabled()) {
            return actionId === 'general:toggle-visibility'
                || (actionId === 'general:toggle-mouse-passthrough' && this.clickThroughActive);
        }
        // Dictation's key is taken from other apps only while dictation is on,
        // in both modes (in a meeting a press says why it is refused).
        if (actionId === 'dictation:toggle') return SettingsManager.getInstance().get('dictationEnabled') === true;
        if (this.activeMode === 'overlay') return true;

        // In launcher mode, register visibility shortcuts. window:move-* is NOT
        // global here (issue #517): Cmd/Ctrl+Shift+Arrow is word selection in
        // every editor and browser, and the launcher moves itself with those
        // keys through its own focused handler (Launcher.tsx).
        if (actionId === 'general:toggle-visibility') return true;
        if (actionId === 'general:toggle-mouse-passthrough') return true;

        // Take Screenshot and Selective Screenshot are NOT global here
        // (2026-10-10). Main hands both to the meeting overlay's renderer, the
        // only listener, and outside a meeting the press went to the launcher
        // and did nothing: no screenshot, no cropper. All the registration did
        // was take Cmd+H (Hide) on macOS and Ctrl+H on Windows away from every
        // other app. The first-launch tour still gets its Take Screenshot press,
        // as a keydown in its own window (ShortcutTour.tsx).
        //
        // Capture Screen & Ask AI and Capture Page are not global here either
        // (2026-10-10). Both end in the same overlay listener. Pressed for real
        // outside a meeting, Cmd+Shift+Enter hid the launcher, took a picture
        // of the screen, put the launcher back and stopped: nothing was shown
        // and nothing was asked, and the picture stayed in the queue for the
        // next meeting to pick up. Cmd+Y asks the browser extension for the
        // page and delivers it to the overlay, or falls back to that same
        // screenshot. Registered, they also kept Ctrl+Y (Redo) and
        // Cmd+Y (History) from every other app.

        return false;
    }

    private normalizeAccelerator(acc: string): string {
        if (!acc) return '';
        // Electron accelerators are case-insensitive and order-independent for modifiers.
        // We split, lowercase, and sort to ensure consistent string matching.
        // E.g., 'Shift+CommandOrControl+Up' === 'CommandOrControl+Shift+Up'
        const parts = acc.split('+').map(p => p.trim().toLowerCase());
        parts.sort();
        return parts.join('+');
    }

    private constructor() {
        this.filePath = path.join(app.getPath('userData'), 'keybinds.json');
        this.load();
    }

    public onUpdate(callback: () => void) {
        this.onUpdateCallbacks.push(callback);
    }

    public onShortcutTriggered(callback: (actionId: string) => void) {
        this.onShortcutTriggeredCallbacks.push(callback);
    }

    /**
     * The app's global shortcuts as a Win32 chord table for the native stealth
     * hook (Windows). The supported set is Ctrl-based letters, digits, Enter,
     * Space, and arrow shortcuts; everything else stays with RegisterHotKey.
     * Harmless on macOS (the macOS tap ignores this table). See winChord.ts and
     * native-module/src/app_chord.rs.
     */
    public getGlobalChordTable(): Win32Chord[] {
        return buildChordTable(
            Array.from(this.keybinds.values()).filter(kb => this.shouldRegister(kb.id)),
        );
    }

    /** The macOS tap's table: the app's own Cmd+A/C/V/X binds (macEditChord.ts). */
    public getMacEditChordTable(): MacEditChord[] {
        return buildMacEditChordTable(
            Array.from(this.keybinds.values()).filter(kb => this.shouldRegister(kb.id)),
        );
    }

    /**
     * Dispatch an action by id exactly as a fired global shortcut would. Used by
     * the Windows stealth hook when it swallows one of the app's own chords (so
     * the chord fires the action instead of leaking into the foreground app).
     * Guarded to global binds only — the hook is never given non-global ids, but
     * this keeps a stray id from dispatching an unexpected action. RegisterHotKey
     * never double-fires because the hook swallowed the key before the OS saw it.
     */
    public triggerActionById(actionId: string): void {
        const kb = this.keybinds.get(actionId);
        if (!kb || !kb.isGlobal) return;
        this.onShortcutTriggeredCallbacks.forEach(cb => cb(actionId));
    }

    public static getInstance(): KeybindManager {
        if (!KeybindManager.instance) {
            KeybindManager.instance = new KeybindManager();
        }
        return KeybindManager.instance;
    }

    public setWindowHelper(windowHelper: any) {
        this.windowHelper = windowHelper;
    }

    /** The user's shortcuts are saved but could not be read (another program held the file): read again before the next change, never written over. */
    private unread = false;
    /**
     * Changed, and not in the file yet, because another program held it: in the order of the changes. They were for
     * the session only, and nothing said so (2026-12-27).
     */
    private readonly unwritten = new Map<string, string>();
    private writeLaterTimer: ReturnType<typeof setTimeout> | null = null;
    private writeLaterTries = 0;

    /** The saved shortcuts, with the changes made since on top. */
    private readAgain(wait = true): void {
        this.load();
        for (const [id, accelerator] of this.unwritten) this.assign(id, accelerator);
        if (this.unwritten.size > 0 && this.save(wait)) this.unwritten.clear();
    }

    /** Asks after 5, 10, 20 seconds and then every 30, for half an hour; and once more when the app quits. */
    private writeLater(): void {
        if (this.writeLaterTimer || this.writeLaterTries >= 60) return;
        this.writeLaterTimer = setTimeout(() => {
            this.writeLaterTimer = null;
            if (this.unwritten.size === 0) return;
            // One look first, and one try below: waiting for a held file stops the whole app.
            let held = false;
            try { fs.readFileSync(this.filePath); } catch (error: any) { held = error?.code !== 'ENOENT'; }
            if (!held) {
                const wasUnread = this.unread;
                if (wasUnread) this.readAgain(false);
                else if (this.save(false)) this.unwritten.clear();
                if (wasUnread && !this.unread) {
                    this.registerGlobalShortcuts();
                    this.broadcastUpdate();
                    this.notifyChordsChanged();
                }
            }
            if (this.unwritten.size > 0) this.writeLater();
        }, Math.min(5000 * 2 ** this.writeLaterTries++, 30_000));
        this.writeLaterTimer.unref?.();
    }

    /** The app quits: the last chance for what is not in the file yet. */
    public writeNow(): void {
        if (this.writeLaterTimer) clearTimeout(this.writeLaterTimer);
        this.writeLaterTimer = null;
        if (this.unwritten.size === 0) return;
        if (this.unread) this.readAgain();
        else if (this.save()) this.unwritten.clear();
    }

    private load() {
        // 1. Load Defaults
        DEFAULT_KEYBINDS.forEach(kb => this.keybinds.set(kb.id, { ...kb }));

        // 2. Load Overrides
        this.unread = true;
        try {
            const saved = readTextFileSync(this.filePath);
            this.unread = false;
            if (saved.state === 'read') {
                const data = JSON.parse(saved.text);

                // Migrate renamed IDs so saved user customizations survive renames
                const ID_MIGRATIONS: Record<string, string> = {
                    'chat:recap': 'chat:dynamicAction4',
                    'chat:followup': 'chat:followUp',  // casing fix — persisted keybinds.json may have old casing
                };
                for (const fileKb of data) {
                    if (ID_MIGRATIONS[fileKb.id]) {
                        fileKb.id = ID_MIGRATIONS[fileKb.id];
                    }
                }

                // Validate and merge
                let hadConflicts = false;
                for (const fileKb of data) {
                    if (this.keybinds.has(fileKb.id)) {
                        const current = this.keybinds.get(fileKb.id)!;

                        // Drop an accelerator Electron cannot even convert (e.g. a
                        // bare "₹" recorded from an Option+key press on a non-US
                        // layout). Every globalShortcut call with it throws, so
                        // leaving it in the map re-arms the crash on every launch.
                        // Clearing it here — and persisting below — is what recovers
                        // a user who is already crash-looping, without making them
                        // hand-edit keybinds.json.
                        if (fileKb.accelerator && fileKb.accelerator.trim() !== ''
                            && !isRegisterableAccelerator(fileKb.accelerator)) {
                            console.warn(`[KeybindManager] Discarding unusable accelerator for ${fileKb.id}: ${JSON.stringify(fileKb.accelerator)}`);
                            fileKb.accelerator = '';
                            hadConflicts = true; // reuse the same persist trigger
                        }

                        // Deduplicate: If another keybind is already using this accelerator, skip or clear it
                        if (fileKb.accelerator && fileKb.accelerator.trim() !== '') {
                            let conflictId: string | null = null;
                            const normalizedNew = this.normalizeAccelerator(fileKb.accelerator);
                            this.keybinds.forEach((kb, existingId) => {
                                if (existingId !== fileKb.id && this.normalizeAccelerator(kb.accelerator) === normalizedNew) {
                                    conflictId = existingId;
                                }
                            });
                            
                            if (conflictId) {
                                // EC-03 fix: mark that we resolved a conflict so we can persist below
                                const conflictKb = this.keybinds.get(conflictId)!;
                                conflictKb.accelerator = '';
                                this.keybinds.set(conflictId, conflictKb);
                                hadConflicts = true;
                            }
                        }

                        current.accelerator = fileKb.accelerator;
                        this.keybinds.set(fileKb.id, current);
                    }
                }

                // EC-03 fix: persist resolved conflicts so they are not re-detected on next launch
                if (hadConflicts) {
                    this.save();
                }
            }
        } catch (error) {
            console.error('[KeybindManager] Failed to load keybinds:', error);
        }
    }

    /** False when the file could not be written, or must not be: it was never read. `wait`: half a second for a held file, and the app with it. */
    private save(wait = true): boolean {
        if (this.unread) return false;
        try {
            const data = Array.from(this.keybinds.values()).map(kb => ({
                id: kb.id,
                accelerator: kb.accelerator
            }));
            writeFileAtomicSync(this.filePath, JSON.stringify(data, null, 2), wait ? {} : { sleepSync: () => {} });
            return true;
        } catch (error) {
            console.error('[KeybindManager] Failed to save keybinds:', error);
            return false;
        }
    }

    public getKeybind(id: string): string | undefined {
        return this.keybinds.get(id)?.accelerator;
    }

    public getAllKeybinds(): KeybindConfig[] {
        return Array.from(this.keybinds.values());
    }

    public setKeybind(id: string, accelerator: string) {
        if (this.unread) this.readAgain();
        if (!this.keybinds.has(id)) return;

        // Refuse an accelerator Electron cannot convert rather than persisting it
        // and discovering the problem from a thrown TypeError later. Keeping the
        // existing binding is the least surprising outcome: the recorder shows the
        // old chord still in place, which reads as "that key didn't take".
        if (accelerator && accelerator.trim() !== '' && !isRegisterableAccelerator(accelerator)) {
            console.warn(`[KeybindManager] Rejected unusable accelerator for ${id}: ${JSON.stringify(accelerator)}`);
            // Settings applies the new combo optimistically while this round-trips,
            // so returning silently would leave it displaying a shortcut main
            // never accepted. Push the authoritative table back instead.
            this.broadcastUpdate();
            return;
        }

        this.assign(id, accelerator);
        this.unwritten.delete(id); // the newest change comes last
        this.unwritten.set(id, accelerator);
        this.saveOrLater();
        this.registerGlobalShortcuts(); // Re-register if it was a global one
        this.broadcastUpdate();
    }

    /** Saves the table with what is in `unwritten`, now or once the file is free. */
    private saveOrLater(): void {
        if (this.save()) {
            this.unwritten.clear();
            return;
        }
        if (this.writeLaterTimer) clearTimeout(this.writeLaterTimer);
        this.writeLaterTimer = null;
        this.writeLaterTries = 0;
        this.writeLater();
    }

    private assign(id: string, accelerator: string): void {
        const currentKb = this.keybinds.get(id)!;
        const oldAccelerator = currentKb.accelerator || '';

        // Fallback: If assigning a new accelerator, swap any existing action using it
        if (accelerator && accelerator.trim() !== '') {
            const normalizedNew = this.normalizeAccelerator(accelerator);
            let swappedId: string | null = null;

            this.keybinds.forEach((kb, existingId) => {
                if (existingId !== id && this.normalizeAccelerator(kb.accelerator) === normalizedNew) {
                    swappedId = existingId;
                }
            });

            if (swappedId) {
                const conflictKb = this.keybinds.get(swappedId)!;
                conflictKb.accelerator = oldAccelerator; // Give the conflicting one our old shortcut
                this.keybinds.set(swappedId, conflictKb);
            }
        }

        currentKb.accelerator = accelerator;
        this.keybinds.set(id, currentKb);
    }

    public resetKeybinds() {
        this.keybinds.clear();
        DEFAULT_KEYBINDS.forEach(kb => this.keybinds.set(kb.id, { ...kb }));
        this.unread = false; // the saved ones are to go
        this.unwritten.clear();
        // A reset is a change of every shortcut: with the file held, the old ones came back at the next start.
        for (const kb of this.keybinds.values()) this.unwritten.set(kb.id, kb.accelerator);
        SettingsManager.getInstance().set('globalShortcutsEnabled', true);
        this.saveOrLater();
        this.registerGlobalShortcuts();
        this.broadcastUpdate();
    }

    /**
     * Records the outcome of one register() attempt and tells every live
     * renderer about it.
     *
     * Both halves matter. The push clears or raises a badge in a Settings
     * window that is already open; the map is what a Settings window opened
     * *later* reads back, since the boot-time registration pass has no
     * renderer to talk to. Emitting without recording was the original bug:
     * a conflict present at launch produced no badge until the user happened
     * to edit some unrelated shortcut and trigger a full re-registration.
     */
    private markRegistration(id: string, accelerator: string, ok: boolean): void {
        // Every verdict, before the no-change return: the diagnostics keep their own
        // record (a Map lookup when nothing new is to be told) and never throw.
        shortcutTelemetry()?.shortcutVerdict(id, accelerator, ok);
        const before = this.registrationFailures;
        this.registrationFailures = recordRegistrationOutcome(before, id, accelerator, ok);

        // Broadcast ONLY on a real change. recordRegistrationOutcome returns the
        // same object reference when the outcome is unchanged — deliberately, so
        // repeated identical verdicts do not churn state — and this used to
        // ignore that. The health check re-tests every registered shortcut every
        // 10 s, so a shortcut permanently held by another app meant an IPC
        // message to every open window every 10 s for the life of the process,
        // all of them telling the renderer something it already knew.
        if (this.registrationFailures === before) return;

        const channel = ok ? 'keybinds:registration-succeeded' : 'keybinds:registration-failed';
        BrowserWindow.getAllWindows().forEach(win => {
            if (!win.isDestroyed()) {
                win.webContents.send(channel, { id, accelerator });
            }
        });
    }

    public registerGlobalShortcuts() {
        globalShortcut.unregisterAll();
        this.unusableAccelerators.clear();
        shortcutTelemetry()?.shortcutPassBegins();
        // Drop verdicts this pass is about to re-derive; KEEP verdicts for ids
        // it will not attempt. The predicate mirrors the filter in the loop
        // below, so the two cannot drift: an id is re-tested only if it is
        // global, has a non-empty accelerator, and shouldRegister() allows it in
        // the current mode. In launcher mode that excludes all of chat:*, whose
        // recorded conflicts must survive — Settings is opened from the
        // launcher, so that is precisely when the renderer reads the snapshot.
        const failingBefore = this.registrationFailures;
        this.registrationFailures = beginFullRegistrationPass(
            this.registrationFailures,
            (id) => {
                const kb = this.keybinds.get(id);
                if (!kb) return true; // unknown id: nothing to preserve it for
                if (!kb.isGlobal || !kb.accelerator || kb.accelerator.trim() === '') return true;
                // A verdict about an accelerator the id no longer has says
                // nothing about its new one. Without this, a shortcut rebound
                // from Settings (launcher mode, where most ids are not
                // attempted) kept its old "in use" badge until the next meeting.
                if (this.registrationFailures[id] !== kb.accelerator.trim()) return true;
                return this.shouldRegister(id);
            },
        );
        const keptForThisPass = this.registrationFailures;

        this.keybinds.forEach(kb => {
            if (kb.isGlobal && kb.accelerator && kb.accelerator.trim() !== '') {
                if (!this.shouldRegister(kb.id)) return;

                const acc = kb.accelerator.trim();
                // Never hand Electron a string it cannot convert: register(),
                // unregister() and isRegistered() all THROW on one rather than
                // returning false. Badged like an OS conflict because the
                // user-visible symptom is the same — a hotkey that never fires.
                if (!isRegisterableAccelerator(acc)) {
                    console.error(`[KeybindManager] Unusable accelerator for ${kb.id}, not registering: ${JSON.stringify(acc)}`);
                    this.markRegistration(kb.id, acc, false);
                    return;
                }
                try {
                    globalShortcut.register(acc, () => {
                        this.onShortcutTriggeredCallbacks.forEach(cb => cb(kb.id));
                    });
                    if (globalShortcut.isRegistered(acc)) {
                        console.log(`[KeybindManager] Registered global shortcut: ${acc} -> ${kb.id}`);
                        // Let any stale "hotkey conflict" banner for this id clear itself
                        // (e.g. after the user rebinds it in Settings) instead of lingering
                        // until manually dismissed.
                        this.markRegistration(kb.id, acc, true);
                    } else {
                        console.warn(`[KeybindManager] Failed to register global shortcut (likely in use by OS): ${acc}`);
                        // Notify renderer so the UI can surface a warning to the user (issue #136)
                        this.markRegistration(kb.id, acc, false);
                    }
                } catch (e) {
                    console.error(`[KeybindManager] Exception while registering global shortcut ${acc}:`, e);
                    // A throw here is usually a malformed accelerator rather than an
                    // OS conflict, but the user-visible symptom is identical — a
                    // hotkey that never fires — so it earns the same badge. Leaving
                    // this branch silent meant an unparseable combo showed nothing.
                    this.markRegistration(kb.id, acc, false);
                }
            }
        });

        this.probeMeetingOnlyShortcuts();
        shortcutTelemetry()?.shortcutPassEnds();

        // A verdict this pass dropped before re-testing, and did not find
        // again, was never announced as cleared: markRegistration only speaks
        // on a change, and by then the entry was already gone. A window that
        // learns of conflicts from the pushes alone (the overlay's banner) kept
        // showing one for a shortcut that now works.
        // (One the pass kept and then cleared was announced by markRegistration.)
        for (const id of Object.keys(failingBefore)) {
            if (id in keptForThisPass || id in this.registrationFailures) continue;
            BrowserWindow.getAllWindows().forEach(win => {
                if (!win.isDestroyed()) {
                    win.webContents.send('keybinds:registration-succeeded', { id, accelerator: failingBefore[id] });
                }
            });
        }

        this.updateMenu();

        // (Re-)start the health-check loop so it always reflects the current
        // registered set after any full re-registration.
        this.startHealthCheck();
    }

    /**
     * Asks the OS, outside a meeting, whether each meeting-only shortcut could
     * be taken, and gives it straight back.
     *
     * Outside a meeting most shortcuts are not registered (shouldRegister), so
     * one held by another app was only found when a meeting started: the first
     * the user heard of it was a key that did nothing in the meeting, and
     * Settings, which is opened from the launcher, had no badge to show before
     * that. The answer does not depend on the mode, so it is asked here too.
     *
     * Register and unregister run back to back with no turn of the event loop
     * between them, so no key press can reach the empty handler, and nothing
     * stays registered: the other app keeps its key. Same call on macOS and
     * Windows (globalShortcut), and the Windows chord table never sees these
     * ids, since it is built from shouldRegister alone.
     */
    private probeMeetingOnlyShortcuts(): void {
        if (this.activeMode !== 'launcher' || !this.getGlobalShortcutsEnabled()) return;
        this.keybinds.forEach(kb => {
            if (!kb.isGlobal || !kb.accelerator || kb.accelerator.trim() === '') return;
            if (this.shouldRegister(kb.id)) return;
            const acc = kb.accelerator.trim();
            if (!isRegisterableAccelerator(acc)) {
                this.markRegistration(kb.id, acc, false);
                return;
            }
            try {
                // Held by one of this app's own shortcuts (two actions bound to
                // one key): unregistering it here would drop the real one.
                if (globalShortcut.isRegistered(acc)) return;
                globalShortcut.register(acc, () => { /* released before any key can arrive */ });
                const free = globalShortcut.isRegistered(acc);
                if (free) globalShortcut.unregister(acc);
                this.markRegistration(kb.id, acc, free);
            } catch (e) {
                // A probe that throws says nothing: the last verdict stands.
                console.warn(`[KeybindManager] Could not probe ${acc} (${kb.id}):`, e);
            }
        });
    }

    /**
     * Surgically re-registers any global shortcuts the OS silently dropped.
     *
     * Unlike registerGlobalShortcuts() this does NOT call unregisterAll() first,
     * so there is never a window where shortcuts are momentarily absent.  It is
     * safe to call from the periodic health-check timer or right after a window
     * interaction-policy change (e.g. passthrough toggle).
     */
    public revalidateShortcuts(): void {
        let lost = 0;
        let recovered = 0;

        this.keybinds.forEach(kb => {
            if (!kb.isGlobal || !kb.accelerator || kb.accelerator.trim() === '') return;
            if (!this.shouldRegister(kb.id)) return;

            const acc = kb.accelerator.trim();
            // THIS probe is what killed the app. A bare globalShortcut.isRegistered()
            // here sat outside the try below, so Electron's conversion TypeError for
            // an unrepresentable accelerator escaped the forEach, escaped the
            // health-check setInterval, and became an uncaughtException — a fatal
            // main-process error ~10 s after every launch. probeAccelerator()
            // validates first and swallows anything the validator has not learned.
            const state = probeAccelerator(acc, a => globalShortcut.isRegistered(a));
            if (state === 'alive') return; // still alive — nothing to do
            if (state === 'invalid') {
                // Unrecoverable by definition, so do not count it as "lost" and do
                // not retry it every 10 s. Log once per process, not per tick.
                if (!this.unusableAccelerators.has(acc)) {
                    this.unusableAccelerators.add(acc);
                    console.error(`[KeybindManager] Accelerator ${JSON.stringify(acc)} (${kb.id}) is not representable — skipping until it is rebound.`);
                }
                this.markRegistration(kb.id, acc, false);
                return;
            }

            lost++;
            try {
                globalShortcut.register(acc, () => {
                    this.onShortcutTriggeredCallbacks.forEach(cb => cb(kb.id));
                });
                if (globalShortcut.isRegistered(acc)) {
                    recovered++;
                    console.warn(`[KeybindManager] Recovered lost shortcut: ${acc} -> ${kb.id}`);
                    // Drop any conflict badge this id is still wearing. The health
                    // check is the only thing that notices when the app that stole
                    // the combo quits, so without this the user is told to rebind a
                    // shortcut that already works again.
                    this.markRegistration(kb.id, acc, true);
                } else {
                    console.error(`[KeybindManager] Could not recover shortcut ${acc} -> ${kb.id} (OS conflict?)`);
                    // Conversely, a shortcut lost *after* startup never went through
                    // registerGlobalShortcuts() again, so this is the only place it
                    // can be flagged.
                    this.markRegistration(kb.id, acc, false);
                }
            } catch (e) {
                console.error(`[KeybindManager] Exception re-registering shortcut ${acc}:`, e);
                this.markRegistration(kb.id, acc, false);
            }
        });

        if (lost > 0) {
            console.warn(`[KeybindManager] Health check: ${lost} shortcut(s) were dropped by OS, ${recovered} recovered.`);
        }
    }

    /**
     * Starts (or restarts) the periodic shortcut health-check timer.
     * Called automatically at the end of registerGlobalShortcuts() so the timer
     * always tracks the most recently registered set.
     */
    private startHealthCheck(): void {
        this.stopHealthCheck();
        this.healthCheckTimer = setInterval(() => {
            this.revalidateShortcuts();
        }, KeybindManager.HEALTH_CHECK_INTERVAL_MS);
        // Allow the Node.js process to exit even if this timer is still running.
        if (this.healthCheckTimer.unref) this.healthCheckTimer.unref();
    }

    /** Clears the health-check interval (called before a full re-registration). */
    private stopHealthCheck(): void {
        if (this.healthCheckTimer) {
            clearInterval(this.healthCheckTimer);
            this.healthCheckTimer = null;
        }
    }

    public updateMenu() {
        // On Windows/Linux, set a minimal menu (for shortcuts like DevTools)
        // but hide the menu bar from the UI
        if (process.platform !== 'darwin') {
            const template: any[] = [
                {
                    label: 'View',
                    submenu: [
                        { role: 'reload' },
                        { role: 'forceReload' },
                        { role: 'toggleDevTools' },
                        { type: 'separator' },
                        { role: 'resetZoom' },
                        { role: 'zoomIn' },
                        { role: 'zoomOut' },
                        { type: 'separator' },
                        { role: 'togglefullscreen' }
                    ]
                }
            ];
            const menu = Menu.buildFromTemplate(template);
            Menu.setApplicationMenu(menu);
            return;
        }

        const toggleKb = this.keybinds.get('general:toggle-visibility');
        const toggleAccelerator = toggleKb ? toggleKb.accelerator : 'CommandOrControl+B';

        const template: any[] = [
            {
                label: app.name,
                submenu: [
                    { role: 'about' },
                    { type: 'separator' },
                    { role: 'services' },
                    { type: 'separator' },
                    { role: 'hide', accelerator: 'CommandOrControl+Option+H' },
                    { role: 'hideOthers', accelerator: 'CommandOrControl+Option+Shift+H' },
                    { role: 'unhide' },
                    { type: 'separator' },
                    { role: 'quit' }
                ]
            },
            {
                role: 'editMenu'
            },
            {
                label: 'View',
                submenu: [
                    {
                        label: 'Toggle Visibility',
                        accelerator: toggleAccelerator || undefined,
                        click: () => {
                            // Require AppState dynamically to avoid circular dependencies
                            const { AppState } = require('../main');
                            AppState.getInstance().toggleMainWindow(true);
                        }
                    },
                    { type: 'separator' },
                    {
                        label: 'Move Window Up',
                        accelerator: this.getKeybind('window:move-up') || undefined,
                        click: () => this.windowHelper?.moveWindowUp()
                    },
                    {
                        label: 'Move Window Down',
                        accelerator: this.getKeybind('window:move-down') || undefined,
                        click: () => this.windowHelper?.moveWindowDown()
                    },
                    {
                        label: 'Move Window Left',
                        accelerator: this.getKeybind('window:move-left') || undefined,
                        click: () => this.windowHelper?.moveWindowLeft()
                    },
                    {
                        label: 'Move Window Right',
                        accelerator: this.getKeybind('window:move-right') || undefined,
                        click: () => this.windowHelper?.moveWindowRight()
                    },
                    { type: 'separator' },
                    { role: 'reload' },
                    { role: 'forceReload' },
                    { role: 'toggleDevTools' },
                    { type: 'separator' },
                    { role: 'resetZoom' },
                    { role: 'zoomIn' },
                    { role: 'zoomOut' },
                    { type: 'separator' },
                    { role: 'togglefullscreen' }
                ]
            },
            {
                role: 'windowMenu'
            },
            {
                role: 'help',
                submenu: [
                    {
                        label: 'Learn More',
                        click: async () => {
                            const { shell } = require('electron');
                            await shell.openExternal('https://electronjs.org');
                        }
                    }
                ]
            }
        ];

        const menu = Menu.buildFromTemplate(template);
        Menu.setApplicationMenu(menu);
        console.log('[KeybindManager] Application menu updated');
    }

    /**
     * The current set of global shortcuts the OS refused, as
     * `{ id, accelerator }` pairs. Reflects the live registration state for
     * the *current* mode — an id skipped by shouldRegister() is not a
     * conflict, it simply is not registered right now.
     */
    public getRegistrationFailures(): { id: string; accelerator: string }[] {
        return listRegistrationFailures(this.registrationFailures);
    }

    private broadcastUpdate() {
        // Notify main process listeners
        this.onUpdateCallbacks.forEach(cb => cb());

        const windows = BrowserWindow.getAllWindows();
        const allKeybinds = this.getAllKeybinds();
        windows.forEach(win => {
            if (!win.isDestroyed()) {
                win.webContents.send('keybinds:update', allKeybinds);
            }
        });
    }

    public setupIpcHandlers() {
        ipcMain.handle('keybinds:get-all', () => {
            return this.getAllKeybinds();
        });

        ipcMain.handle('keybinds:set', (_, id: string, accelerator: string) => {
            console.log(`[KeybindManager] Set ${id} -> ${accelerator}`);
            this.setKeybind(id, accelerator);
            this.notifyChordsChanged();
            return true;
        });

        // Snapshot companion to the keybinds:registration-failed push. A
        // renderer cannot rely on the push alone: the first registration pass
        // happens in the constructor, long before any window exists.
        ipcMain.handle('keybinds:get-registration-failures', () => {
            return this.getRegistrationFailures();
        });

        ipcMain.handle('keybinds:get-global-enabled', () => this.getGlobalShortcutsEnabled());

        ipcMain.handle('keybinds:set-global-enabled', (_, enabled: unknown) => {
            if (typeof enabled !== 'boolean') return this.getGlobalShortcutsEnabled();
            this.setGlobalShortcutsEnabled(enabled);
            return this.getGlobalShortcutsEnabled();
        });

        ipcMain.handle('keybinds:reset', () => {
            console.log('[KeybindManager] Reset defaults');
            this.resetKeybinds();
            this.notifyChordsChanged();
            return this.getAllKeybinds();
        });
    }

    /**
     * DEV/TEST ONLY — no-op unless NATIVELY_DEBUG_HOTKEYS=1. Simulate the OS
     * silently dropping a global-shortcut registration, to verify by hand on
     * Windows that the hook-level swallow (during stealth typing) and the
     * always-on shortcut-guard still FIRE the action and don't leak the key into
     * the foreground app. Unregisters the accelerator without re-registering; the
     * health poll (or a resume/display/unlock event) recovers it within ~10s, so
     * press the chord promptly after calling this. Returns true if the drop took.
     */
    public debugDropRegistration(id: string): boolean {
        if (process.env.NATIVELY_DEBUG_HOTKEYS !== '1') return false;
        const kb = this.keybinds.get(id);
        if (!kb || !kb.accelerator) return false;
        try {
            globalShortcut.unregister(kb.accelerator);
            const dropped = !globalShortcut.isRegistered(kb.accelerator);
            console.warn(`[KeybindManager] DEBUG dropped ${kb.accelerator} -> ${id} (dropped=${dropped})`);
            return dropped;
        } catch (e) {
            console.error('[KeybindManager] debugDropRegistration failed:', e);
            return false;
        }
    }

    /**
     * Tell the Windows stealth shortcut-guard that the chord table
     * changed, so the guard re-arms with the new accelerators.
     * Lazy require() to avoid a StealthKeyboardManager ↔ KeybindManager import
     * cycle; no-op when the guard is switched off or off Windows.
     */
    private notifyChordsChanged(): void {
        if (process.platform !== 'win32') return;
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { StealthKeyboardManager } = require('./StealthKeyboardManager');
            StealthKeyboardManager.getInstance().refreshShortcutGuard();
        } catch (e) {
            console.error('[KeybindManager] notifyChordsChanged failed:', e);
        }
    }
}
