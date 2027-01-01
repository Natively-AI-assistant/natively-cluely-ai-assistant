import os from 'os';
import path from 'path';
import { timeCall } from '../diagnostics/freezeWatch';

export interface AudioDeviceInfo {
  id: string;
  name: string;
}

export interface NativeModule {
  getHardwareId(): string;
  verifyGumroadKey(licenseKey: string): Promise<string>;
  // Dodo Payments — all three require a binary rebuild (cargo build --release)
  // They are optional (?) so the module loads even with a stale binary.
  verifyDodoKey?: (licenseKey: string, deviceLabel: string) => Promise<string>;
  validateDodoKey?: (licenseKey: string) => Promise<string>;
  deactivateDodoKey?: (licenseKey: string, instanceId: string) => Promise<string>;
  getInputDevices(): Array<AudioDeviceInfo>;
  getOutputDevices(): Array<AudioDeviceInfo>;
  /** Either list, made on a worker thread. */
  listDevices?: (outputs: boolean) => Promise<Array<AudioDeviceInfo>>;
  /** Which thread mainThreadStack looks at: called once, on the main thread (diagnostics/freezeWatch.ts). */
  noteMainThread?: () => void;
  // Default-output device id for the system default route. Optional because
  // existing shipped binaries don't have it — main.ts checks `typeof` before
  // calling. Requires a binary rebuild (cargo build --release).
  getDefaultOutputDeviceId?: () => string;
  // Same contract for the default microphone (cpal device name).
  getDefaultInputDeviceId?: () => string;
  /** The same on a worker thread. */
  defaultInputDeviceIdInBackground?: () => Promise<string>;
  // macOS System Audio Recording grant: "granted" | "denied" | "unknown".
  getSystemAudioRecordingPermission?: () => string;
  // macOS-only: apply NSPanel-nonactivating + becomesKeyOnlyIfNeeded +
  // hidesOnDeactivate=NO + the right collectionBehavior on the overlay
  // window so clicks/keystrokes don't activate Natively (foreground app
  // keeps key state in dock/menu bar/screen-share). Requires a binary
  // rebuild — WindowHelper checks `typeof` and degrades to plain panel
  // type if missing. Caller passes BrowserWindow.getNativeWindowHandle().
  applyStealthToWindow?: (handle: Buffer) => void;
  // Permission gate for the stealth keyboard capture. macOS: CGEventTap
  // Accessibility trust (true if granted). Windows: always true — a
  // WH_KEYBOARD_LL hook needs no OS permission. Cheap; safe to poll to
  // drive UI state.
  isAccessibilityGranted?: () => boolean;
  // Windows-only: true when the active keyboard layout is a CJK IME
  // (Chinese/Japanese/Korean). The WH_KEYBOARD_LL hook swallows keystrokes
  // before IMM32/TSF can compose them, so stealth typing must be reported
  // UNAVAILABLE for these users — they fall back to normal focusable typing.
  // macOS makes the same call from ImeDetector.ts. Optional: requires a binary
  // rebuild; callers must `typeof`-check and treat a missing export as "no IME"
  // so a stale binary keeps today's behaviour.
  isImeKeyboardActive?: () => boolean;
  // Meeting detection (native-module/src/meeting_signals.rs). Who is capturing
  // from a microphone (macOS 14+ CoreAudio process objects; Windows the
  // microphone consent store) and the visible windows with owner and title.
  // Read-only: no device opened, no mic indicator, no prompt. Null where the OS
  // can't say. Optional: a binary without them means no native signals.
  getMicUsers?: () => Array<{ pid?: number; bundleId?: string; path?: string }> | null;
  getVisibleWindows?: () => Array<{ pid: number; owner: string; title: string; path?: string }> | null;
  // Active Window Screenshot (native-module/src/front_windows.rs, #849): the
  // on-screen app windows, front to back, with their bounds (macOS points,
  // Windows physical pixels; Windows marks GetForegroundWindow). Read-only, no
  // prompt. Optional: a binary without it means the shortcut reports that it
  // cannot find the window.
  getFrontWindows?: (limit: number) => Array<{
    id: number; pid: number; owner: string; title: string;
    x: number; y: number; width: number; height: number; foreground: boolean;
  }> | null;
  // macOS: the frontmost app's pid (NSWorkspace), so the active-window
  // screenshot takes that app's window and never a background app's. Null on
  // Windows and when AppKit can't say. Optional: a binary without it means the
  // front window of any app is taken, as before.
  getFrontmostAppPid?: () => number | null;
  // Undetectable while presenting (native-module/src/display_mirror.rs, #630):
  // whether the screen is mirrored to a projector or another display. macOS
  // CGDisplayIsInMirrorSet, Windows QueryDisplayConfig clone paths. Optional:
  // a binary without it means the windows are never hidden for a mirror.
  getDisplayMirrorState?: () => { mirrored: boolean; wireless: boolean; mirroredDisplays: number };
  // Screenshots on Windows (native-module/src/screen_grab.rs): one monitor's
  // picture as BGRA, on a worker thread. The rectangle is physical pixels and
  // must be exactly one monitor. Null when it is not, when the copy fails or is
  // black, and always on macOS. Optional: a binary without it means
  // desktopCapturer, as before.
  grabMonitor?: (x: number, y: number, width: number, height: number) => Promise<{ width: number; height: number; bgra: Buffer } | null>;
  // Who speaks in a desktop call (native-module/src/call_tree.rs): the app's
  // windows as flattened accessibility trees, read on a worker thread. macOS
  // AX (needs Accessibility; `trusted: false` without it, never a prompt),
  // Windows UI Automation. Null for a pid that is not a running app or on
  // another OS. Optional: a binary without it means no desktop call names.
  readCallTree?: (
    pid: number,
    options?: { maxNodes?: number; maxDepth?: number; budgetMs?: number; maxWindows?: number } | null,
  ) => Promise<{
    trusted: boolean;
    truncated: boolean;
    elapsedMs: number;
    windows: Array<{ title: string; nodes: Array<{ depth: number; role: string; name: string; description: string; value: string; id: string }> }>;
  } | null>;
  // Stealth keyboard interception. macOS: CGEventTap. Windows:
  // WH_KEYBOARD_LL low-level hook (native-module/src/keyboard_hook_windows.rs)
  // exposing this IDENTICAL surface. Engaged by StealthKeyboardManager; the
  // foreground app does NOT receive any keystroke while active, so the user
  // types into the overlay without it taking OS focus. Optional: requires a
  // binary rebuild (macOS additionally needs Accessibility permission).
  StealthKeyboardTap?: new () => {
    start(
      callback: (err: Error | null, ev: CapturedKey) => void,
      // The app's own global shortcuts (printable-leak subset) the native hook
      // should swallow + self-dispatch so they can't leak into the foreground
      // app while a RegisterHotKey registration is temporarily dropped. Pass []
      // to disable. Ignored on macOS (shortcuts are consumed by Carbon/IOKit
      // before the tap); honoured by the Windows WH_KEYBOARD_LL hook.
      appChords: Array<{ vk: number; mods: number; id: string }>,
      // When true, engage shortcut-guard mode: swallow only the app's own chords,
      // pass all other keys through, and install no outside-click/Alt+Tab hooks.
      // When false, the full stealth-typing tap. Ignored on macOS.
      shortcutOnly: boolean,
      overlayBounds?: OverlayBoundsInput | null,
    ): boolean;
    stop(): void;
    readonly isActive: boolean;
  };
  SystemAudioCapture: new (deviceId?: string | null) => {
    getSampleRate(): number;
    start(callback: (...args: any[]) => any, onSpeechEnded?: (...args: any[]) => any): void;
    stop(): void;
    // The wait of stop() on a worker thread (SystemAudioCapture.ts, stopNative). Optional: an older binary has only stop().
    stopInBackground?(): Promise<void>;
  };
  MicrophoneCapture: new (deviceId?: string | null) => {
    getSampleRate(): number;
    // Settles when the microphone is open. An older binary opens it here and returns nothing.
    start(callback: (...args: any[]) => any, onSpeechEnded?: (...args: any[]) => any): Promise<void> | void;
    stop(): void;
    // As above.
    stopInBackground?(): Promise<void>;
  };
}

export interface OverlayBoundsInput {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Mirrors native-module/src/keyboard_tap.rs CapturedKey. */
export interface CapturedKey {
  keyCode: number;
  chars: string;
  flags: number;
  isKeyDown: boolean;
  isOutsideMouseDown?: boolean;
  /**
   * Non-empty ⟹ this event is the app's OWN global shortcut firing, swallowed
   * by the native hook (Windows) so it can never leak into the foreground app.
   * The value is the KeybindManager action id; StealthKeyboardManager dispatches
   * it instead of typing. Always absent/empty on macOS.
   */
  appChordId?: string;
}

// Hard-required: crash the module load if any of these are missing.
// These exist in the ORIGINAL binary (pre-Dodo build).
const REQUIRED_METHODS = ['getHardwareId', 'verifyGumroadKey', 'getInputDevices', 'getOutputDevices'];
const REQUIRED_CONSTRUCTORS = ['SystemAudioCapture', 'MicrophoneCapture'];
// Soft-required: warn (do NOT crash) if missing.
// All three Dodo functions require a binary rebuild (cargo build --release).
// LicenseManager checks these individually with optional chaining (?.) and
// degrades gracefully: falls through to Gumroad if verifyDodoKey is missing,
// skips revocation check if validateDodoKey is missing,
// skips server deactivation if deactivateDodoKey is missing.
const SOFT_REQUIRED_METHODS = ['verifyDodoKey', 'validateDodoKey', 'deactivateDodoKey'];

/**
 * Validates that a loaded native module conforms to the NativeModule interface.
 * Throws immediately if any required method or constructor is missing,
 * or if the functional smoke-test fails (which catches asar-stub false-pass).
 */
function validateNativeModule(mod: any): asserts mod is NativeModule {
    // Hard-required: any missing function here aborts the entire module load.
    for (const fn of REQUIRED_METHODS) {
        if (typeof mod[fn] !== 'function') {
            throw new Error(`NativeModule: missing or invalid method "${fn}" (expected function, got ${typeof mod[fn]})`);
        }
    }
    for (const cls of REQUIRED_CONSTRUCTORS) {
        if (typeof mod[cls] !== 'function') {
            throw new Error(`NativeModule: missing or invalid constructor "${cls}" (expected constructor, got ${typeof mod[cls]})`);
        }
    }

    // Soft-required: warn, but do NOT crash.
    // These are newly-added Dodo functions that require a binary rebuild (cargo build).
    // The app remains fully functional for audio and Gumroad; only Dodo validate/deactivate
    // will be unavailable until the next build ships the new binary.
    for (const fn of SOFT_REQUIRED_METHODS) {
        if (typeof mod[fn] !== 'function') {
            console.warn(
                `[nativeModuleLoader] WARNING: optional method "${fn}" not found in binary — ` +
                `Dodo license validation/deactivation will be unavailable until binary is rebuilt. ` +
                `Run \`npm run build:native\` to refresh the Rust native module.`
            );
        }
    }

    // Functional smoke-test: actually call a cheap synchronous native function.
    // This catches the Electron asar-stub false-pass: the JS index.js stub
    // exports all the right names (passing the checks above) but its internal
    // require('./index.*.node') fails silently when run from inside the sealed
    // asar. Calling getHardwareId() forces a real native ABI call.
    //
    // WHY getHardwareId() (NOT getInputDevices()): this smoke-test runs at
    // MODULE LOAD TIME — `loadNativeModule()` is called by the static import
    // chain `main.ts:412 → MicrophoneCapture.ts:7 → nativeModuleLoader.ts`
    // BEFORE `app.whenReady()`. On macOS, getInputDevices() instantiates
    // cpal::default_host() and registers the Electron main process with
    // CoreAudio HAL — which lights the orange menu-bar microphone-in-use
    // indicator at app launch, even though no input stream has been opened.
    // getHardwareId() is pure (machine_uid + sha2), touches no audio HAL,
    // and is already in REQUIRED_METHODS above.
    //
    // NOTE: The guard MUST be separate from the try/catch that wraps the call.
    // Placing the throw INSIDE the try means our own error gets caught by the
    // same catch block, producing a double-wrapped message and losing the stack.
    let result: unknown;
    try {
        result = mod.getHardwareId();
    } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        throw new Error(`NativeModule: functional smoke-test threw (${msg}) — likely loaded asar stub instead of real binary`);
    }
    // Guard is OUTSIDE the try block so our throw propagates cleanly.
    if (typeof result !== 'string' || result.length === 0) {
        throw new Error(
            `NativeModule: getHardwareId() returned ${typeof result} (${result === '' ? 'empty string' : 'value'})` +
            ` — likely loaded asar stub instead of real binary`
        );
    }
}

/**
 * Maps platform+arch to the NAPI-RS compiled binary name.
 * These filenames are produced by \`npx napi build\` in native-module/.
 * Naming convention: index.<platform>-<arch>-<abi>.node
 */
export function getNativeBinaryName(
    platform: NodeJS.Platform = process.platform,
    arch: string = process.arch
): string {
    const map: Record<string, Record<string, string>> = {
        win32:  {
            x64:   'index.win32-x64-msvc.node',
            ia32:  'index.win32-ia32-msvc.node',
            arm64: 'index.win32-arm64-msvc.node',
        },
        darwin: { x64: 'index.darwin-x64.node', arm64: 'index.darwin-arm64.node' },
        linux:  {
            x64:   'index.linux-x64-gnu.node',
            arm64: 'index.linux-arm64-gnu.node',
            arm:   'index.linux-arm-gnueabihf.node',
        },
    };
    return map[platform]?.[arch] ?? `index.${platform}-${arch}.node`;
}

/**
 * One line per candidate for the always-on failure log: the first line of the
 * error (dlopen's reason; Node appends a multi-line "Require stack"), with the
 * home directory shown as ~ so a shared log does not carry the user's name.
 */
export function describeLoadFailure(filePath: string, message: string, home: string = os.homedir()): string {
    const firstLine = String(message).split('\n')[0].trim();
    const redact = (text: string) => (home ? text.split(home).join('~') : text);
    return `${redact(filePath)}: ${redact(firstLine)}`;
}

// undefined = not yet attempted, null = attempted but failed, object = loaded
let cached: NativeModule | null | undefined = undefined;
let loadedFrom: string | null = null;

/** The file the native module was loaded from, for a worker thread that opens it too; null before that, or without one. */
export function nativeModuleFile(): string | null {
    return loadedFrom;
}

const NAMED = Symbol.for('natively.nativeCallsNamed');

/**
 * Gives every call into the native module a name for the freeze report
 * (diagnostics/freezeWatch.ts timeCall). They run on the main thread, and one that
 * asks the system for a device can wait for it: opening a microphone on a starved
 * Mac, or while a dock is being plugged in. In place and once, so whoever already
 * holds the module has the names too; what refuses the change stays as it is.
 */
export function nameNativeCalls<T extends object>(mod: T): T {
    const m = mod as Record<string | symbol, any>;
    if (m[NAMED]) return mod;
    try { Object.defineProperty(m, NAMED, { value: true }); } catch { return mod; }
    for (const name of Object.keys(m)) {
        const fn = m[name];
        if (typeof fn !== 'function') continue;
        try {
            const methods = Object.getOwnPropertyNames(fn.prototype ?? {}).filter((k) => k !== 'constructor');
            if (methods.length === 0) {
                m[name] = function (this: unknown, ...args: unknown[]) {
                    return timeCall(`native:${name}`, () => fn.apply(this, args));
                };
                continue;
            }
            // A class. What it answers per audio chunk (its sample rate) is no wait and stays untouched.
            for (const method of ['start', 'stop']) {
                const own = Object.getOwnPropertyDescriptor(fn.prototype, method);
                if (typeof own?.value !== 'function') continue;
                Object.defineProperty(fn.prototype, method, {
                    ...own,
                    value: function (this: unknown, ...args: unknown[]) {
                        return timeCall(`native:${name}.${method}`, () => own.value.apply(this, args));
                    },
                });
            }
            m[name] = new Proxy(fn, {
                construct: (target, args) => timeCall(`native:${name}.new`, () => Reflect.construct(target, args)),
            });
        } catch { /* its freezes stay unnamed */ }
    }
    return mod;
}

/**
 * Loads the Rust native module directly from the .node binary file.
 *
 * We bypass `require('natively-audio')` intentionally. That approach relied on
 * npm creating a symlink from node_modules/natively-audio -> native-module/,
 * which breaks on Windows (Git Bash produces POSIX-style symlinks that Node
 * can't resolve). Loading the .node file directly avoids npm entirely.
 *
 * IMPORTANT: `app` is imported inside this function (not at module top-level)
 * so this module is safe to import from renderer processes, workers, and tests.
 *
 * Candidate paths are tried in this order:
 *   1. Production/electron:dev — app.asar.unpacked/ via process.resourcesPath.
 *      This MUST be first: in a packaged app, app.getAppPath() returns the
 *      sealed app.asar archive. Requiring a path inside app.asar causes
 *      Electron's fs interceptor to serve the JS index.js stub (not the native
 *      binary), which exports the right names but cannot dlopen the real ABI.
 *   2. Development — app.getAppPath() returns the raw project root.
 *   3. Development fallback — one level up if launched from a subdirectory.
 *
 * The function returns null on failure rather than throwing, so the app
 * degrades gracefully (audio device enumeration returns empty arrays).
 */
export function loadNativeModule(): NativeModule | null {
    if (cached !== undefined) return cached;

    // Lazily import app to avoid "Cannot use require of electron module" errors
    // when this module is accidentally imported in a renderer or worker context.
    let appPath: string;
    let isDev = false;
    let verboseLogging = false;
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { app } = require('electron') as typeof import('electron');
        appPath = app.getAppPath();
        // Match the isDev predicate used in WindowHelper.ts: BOTH
        // NODE_ENV=development AND !app.isPackaged are required.
        isDev = process.env.NODE_ENV === 'development' && !app.isPackaged;
    } catch (e) {
        console.error('[nativeModuleLoader] app.getAppPath() not available:', e);
        cached = null;
        return null;
    }

    // Honor the verboseLogging setting when available. SettingsManager throws
    // if accessed before app.whenReady() — wrap in a try/catch so this loader
    // remains safe to invoke during early boot.
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { SettingsManager } = require('../services/SettingsManager');
        verboseLogging = !!SettingsManager.getInstance().get('verboseLogging');
    } catch {
        // Settings unavailable — default to quiet logging.
    }

    const binary = getNativeBinaryName();

    const packagedPath = process.resourcesPath
        ? path.join(process.resourcesPath, 'app.asar.unpacked', 'native-module', binary)
        : null;
    const devPath = path.join(appPath, 'native-module', binary);
    const devFallbackPath = path.join(appPath, '..', 'native-module', binary);

    // In dev, the packaged path never exists; trying it first produces a
    // scary-looking "Cannot find module" + Require stack on every boot.
    // Order the dev paths first when running unpacked so the happy path
    // logs nothing alarming. In packaged builds the asar.unpacked path
    // MUST be tried first — see the comment block above on why.
    const candidates: string[] = isDev
        ? [devPath, devFallbackPath, ...(packagedPath ? [packagedPath] : [])]
        : [...(packagedPath ? [packagedPath] : []), devPath, devFallbackPath];

    const failures: string[] = [];
    for (const filePath of candidates) {
        try {
            const mod = require(filePath);
            validateNativeModule(mod);
            cached = nameNativeCalls(mod);
            loadedFrom = filePath;
            if (verboseLogging) {
                console.log(`[nativeModuleLoader] Loaded ${binary} from: ${filePath}`);
            }
            return cached;
        } catch (err: unknown) {
            // First-attempt failures are expected in dev (packaged path missing)
            // and harmless — only log a one-liner at debug level. The final
            // "failed to load from all paths" error below still fires loudly
            // if every candidate fails.
            const msg = err instanceof Error ? err.message : String(err);
            failures.push(describeLoadFailure(filePath, msg));
            if (verboseLogging) {
                console.warn(`[nativeModuleLoader] Could not load from ${filePath}: ${msg}`);
            }
        }
    }

    // Every reason, always: the packaged path's dlopen error ("Symbol not found",
    // "The specified module could not be found", a wrong architecture) is the
    // only clue to why a user has no microphone and no system audio at all, and
    // without verboseLogging it used to be dropped.
    console.error(
        `[nativeModuleLoader] Failed to load ${binary} from all ${candidates.length} candidate paths ` +
        `(${process.platform} ${process.arch}, ${process.getSystemVersion?.() ?? 'unknown OS version'}):\n  ` +
        failures.join('\n  ')
    );
    cached = null;
    return null;
}
