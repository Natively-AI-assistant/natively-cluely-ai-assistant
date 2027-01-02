// ============================================================================
// NATIVE-ARCH BOOT GATE — see electron/nativeArchGate.ts.
//
// This MUST be the first import in this file. esbuild hoists all imports
// to the top of the bundled init_main() function in source order; by
// placing the gate first, we ensure init_nativeArchGate() runs before
// init_DatabaseManager() (which is what loads better-sqlite3).
// ============================================================================
import './nativeArchGate';
import { summarizeRunEnd } from '../src/lib/funnel/runEnd.mjs';
import { applyCaptureFallback, captureFallbackPath, setCaptureStartSink, systemAudioForceSck, type AudioStartState } from './audio/captureStartGuard';
import { speechFailureCause } from '../src/lib/funnel/speechFailure.mjs';
import { tellLauncherCheckoutOpened } from '../src/lib/funnel/checkoutLinks.mjs';
// Dev-only prompt recorder: must wrap fetch before any SDK client exists (inert unless NATIVELY_PROMPT_DEBUG=1, never when packaged).
import './llm/promptDebug';
// Pin the packaged userData to the historical "Natively" folder BEFORE any
// import-time reader (CredentialsManager resolves its paths at module scope).
// Must stay above every other import — see utils/pinUserData.ts.
import './utils/pinUserData';

import { buildEmbeddingConfig } from './rag/embeddingConfigIdentity';
import { app, autoUpdater as nativeUpdater, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, systemPreferences, screen, desktopCapturer, clipboard } from "electron"
import * as crypto from "crypto"
import path from "path"
import fs from "fs"
import os from "os"
import { windowsMicBlocker, windowsMicPage } from '../src/lib/micPermissionPolicy.mjs'
import { SystemAudioHealthClassifier, peakToPeakInt16LE } from "./audio/systemAudioHealthClassifier.mjs"
import { classifySttError } from "./audio/sttErrorClassifier.mjs"
import { SttReconnectNotice } from "./audio/sttReconnectNotice.mjs"
import { CaptureRecoveryLatch } from "./audio/captureRecoveryLatch.mjs"
import { OutputRouteMismatchDetector } from "./audio/outputRouteMismatch.mjs"
import { captureQuietSinceMs, createOutputRouteProbe, type OutputRouteProbe, type RouteEvidence } from "./audio/outputRouteProbe"
import { FatalMainProcessCoordinator } from "./utils/fatalMainProcess"
import { APPLE_SILICON_NOTICE_DELAY_MS, maybeShowAppleSiliconNotice } from "./utils/appleSiliconNotice"
import { applyGpuFallbackAtStartup, crashLoopDialogMessage, gpuFallbackPath, GpuCrashLoopDetector, isProcessCrashReason, recordGpuFallback, type GpuFallbackReason, type GpuRecordOutcome } from "./utils/gpuFallback"
import { noteStartedFrom, repairInstallDirAccess, type InstallDirInput } from "./utils/installDirAccess"
import { createWindowlessMeetingWatch } from "./utils/windowlessMeeting"
import { recordFreezeLocally, scanCrashDumps, startCrashReporter } from "./diagnostics/crashReports"
import { childGoneProps, crashScanDueAt as crashScanDueAtFor, createRepeatGate, frameFields, isOwnHelper, secondsSince } from "./diagnostics/crashReportsCore.mjs"
import { DUMP_WITHOUT_CRASH } from "./diagnostics/minidumpCore.mjs"
import { getDiagnosticState, noteAudioStarting, onDiagnosticState, updateDiagnosticState, type DiagnosticState } from "./diagnostics/diagnosticState"
import { lastEvents } from "./diagnostics/eventTrail"
import { askWindowForGraphics, memoryNow } from "./diagnostics/computer"
import { holdFreezeWatch, setFreezeWatchState, startFreezeWatch, takePreviousRunFreeze, type FreezeState } from "./diagnostics/freezeWatch"
import { onLocalModelsChanged } from "./utils/onnxWorkerShutdown"
import { installResilientDnsLookup } from "./utils/resilientDnsLookup"
import { trustSystemCertificates } from "./utils/systemCertificates"
import { resolveDebugLogPath } from "./utils/debugLogPath.mjs"
import { startupLogAction, startupLogMarker, type StartupLogLock } from "./utils/startupLogPolicy"
import { MeetingLifecycleQueue, type MeetingLifecycleState } from "./audio/meetingLifecycleQueue"
import { describeMicRate } from "./audio/micRateDiagnostics"
import { systemAudioGrant, systemAudioRecordingBlocked, zeroFillMeansScreenRecordingLost, zeroFillMeansSystemAudioRecordingDenied } from "./audio/systemAudioPermission"
import { defaultInputDecision } from "./audio/defaultInputFollow"
import { autoUpdater } from "electron-updater"
import { summarizeUpdateDownload } from "./update/updateDownloadSummary"

import {
  classifyServiceAccountFile,
  describeServiceAccountRejection,
  type ServiceAccountVerdict,
} from "./services/googleServiceAccount"

// Process-wide resilient DNS (2026-09-10). This used to route
// api.natively.software through c-ares `resolve4` FIRST, unbounded and
// uncached, as a workaround for a macOS getaddrinfo ENOTFOUND. Measured on an
// iPhone-hotspot (IPv6/NAT64) network: resolve4 took 8,009 ms while the
// system lookup took 11 ms, so every Natively request blew its 4 s connect
// budget and the user saw "The model did not produce an answer in time" with
// the server answering curl in 0.45 s. The workaround is kept — as the
// bounded FALLBACK behind a cached system lookup. See
// electron/utils/resilientDnsLookup.ts for the contract and its tests.
installResilientDnsLookup();

// Antivirus HTTPS scanning and corporate TLS inspection re-sign connections
// with a root that lives only in the OS store, which Node never read: every
// transcription socket and LLM call failed until the user turned their
// antivirus off. See electron/utils/systemCertificates.ts.
trustSystemCertificates();

if (!app.isPackaged) {
  require('dotenv').config();
}

// Any failed call to the Natively API starts the connection check
// (connectivityWiring), not only the Pro check. After .env: the API origin
// can come from it in development.
try { (require('./services/connectivityWiring') as typeof import('./services/connectivityWiring')).installApiFailureHook(); } catch { /* the app works without it */ }

// ============================================================================
// FONTATIONS RENDERER-CRASH MITIGATION (2026-07-10) — user crash report on
// macOS 27.0 (26A5378j), Electron 33.4.11 / Chromium 130.
//
// Chromium's Rust "Fontations" font backend (font hinting + variable-font
// normalized-coordinate path) traps with EXC_BREAKPOINT / SIGTRAP on the
// renderer's main thread (CrRendererMain) while shaping text on macOS 26/27.
// Faulting frames from the real crash report:
//   fontations_ffi$cxxbridge1$BridgeHintingInstance$operator$sizeof
//   fontations_ffi$cxxbridge1$BridgeNormalizedCoords$operator$sizeof
// Disabling the feature falls Chromium back to the legacy CoreText path, which
// is stable. Related upstream: electron/electron#49522 (no upstream fix).
//
// TIMING: this MUST run before app.whenReady() / before the first GPU+renderer
// command line is assembled, or Chromium ignores the switch. This is bundle
// load (top of main), which satisfies it. Do NOT move it next to the
// disable-background-timer-throttling switch later in initializeApp() — that
// runs AFTER whenReady and is too late for a feature flag.
//
// SCOPE: darwin + macOS 26+ only (Darwin kernel major >= 25 — same mapping as
// ipcHandlers.ts get-os-name). Sequoia (macOS 15 / Darwin 24) and Windows keep
// the faster Rust backend.
//
// ESCAPE HATCH (NATIVELY_* convention):
//   NATIVELY_DISABLE_FONTATIONS=0 → force-KEEP Fontations even on macOS 26+
//   NATIVELY_DISABLE_FONTATIONS=1 → force-DISABLE on any platform/version
//   (unset)                       → auto: disable on darwin macOS 26+ only
// ============================================================================
try {
  const fontationsOverride = process.env.NATIVELY_DISABLE_FONTATIONS;
  let shouldDisableFontations: boolean;
  if (fontationsOverride === '0') {
    shouldDisableFontations = false;
  } else if (fontationsOverride === '1') {
    shouldDisableFontations = true;
  } else {
    const darwinMajor =
      process.platform === 'darwin'
        ? parseInt(os.release().split('.')[0] || '0', 10)
        : 0;
    shouldDisableFontations = darwinMajor >= 25; // Darwin 25 = macOS 26
  }
  if (shouldDisableFontations) {
    // NOTE: this is the ONLY disable-features append in the codebase
    // (verified 2026-07-10). Chromium keeps only the LAST --disable-features
    // value, so if a second disabled feature is ever added it MUST be combined
    // into one comma-separated value here rather than a second appendSwitch.
    //
    // FEATURE NAMES (verified 2026-07-10 via `strings` on the Electron
    // 33.4.11 framework binary): the base::Feature names are
    // "FontationsFontBackend" (the full Rust backend) and
    // "FontationsForSelectedFormats" (routes selected font formats — incl.
    // variable fonts, the BridgeNormalizedCoords crash path — through Rust
    // even when the full backend is off). A bare "Fontations" feature does
    // NOT exist; Chromium silently ignores unknown names, so passing
    // 'Fontations' here was a no-op. Both must be disabled together.
    app.commandLine.appendSwitch(
      'disable-features',
      'FontationsFontBackend,FontationsForSelectedFormats'
    );
    console.log(
      '[Fontations] disable-features=FontationsFontBackend,FontationsForSelectedFormats applied ' +
      `(platform=${process.platform} release=${os.release()} override=${fontationsOverride ?? 'auto'})`
    );
  }
} catch {
  // Never let the mitigation itself break boot. Worst case: Fontations stays
  // enabled and the (rare) font crash remains possible — the render-process-gone
  // auto-reload handler recovers it.
}

/**
 * Whether THIS build carries a real Developer ID signature.
 *
 * The signed release path (`electron-builder.signed.cjs`) bakes
 * `nativelySigned: true` into the packaged app's package.json via
 * `extraMetadata`. The default/dev build leaves it absent. We read the flag
 * once from the bundled package.json (inside the asar) and cache it.
 *
 * This is the "build flag" half of the auto-install gate — see canAutoInstall().
 */
let _cachedSignedBuild: boolean | null = null
function isSignedBuild(): boolean {
  if (_cachedSignedBuild !== null) return _cachedSignedBuild
  try {
    const pkgPath = path.join(app.getAppPath(), 'package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    _cachedSignedBuild = pkg?.nativelySigned === true
  } catch {
    _cachedSignedBuild = false
  }
  return _cachedSignedBuild
}

/**
 * Whether this build can perform a real in-place auto-install + relaunch.
 *
 *  - Dev (not packaged): never — electron-updater no-ops in dev anyway.
 *  - Windows / Linux packaged: yes — NSIS/AppImage updaters relaunch fine
 *    without a macOS-style code signature.
 *  - macOS packaged: only when signed — Squirrel.Mac refuses to swap and
 *    relaunch an app that lacks a valid Developer ID signature, so an unsigned
 *    macOS build must fall back to the manual "open the download" flow.
 */
function canAutoInstall(): boolean {
  if (!app.isPackaged) return false
  if (process.platform === 'darwin') return isSignedBuild()
  return true
}

// Handle stdout/stderr errors at the process level to prevent EIO crashes
// This is critical for Electron apps that may have their terminal detached
process.stdout?.on?.('error', () => { });
process.stderr?.on?.('error', () => { });

// Set once TelemetryService is configured (userData path, sinks): a crash
// before that has nowhere to go but the crash log and the funnel's run-end.
let mainTelemetryConfigured = false;

process.on('uncaughtException', (err) => {
  const reportPath = isNativeArchGateCrash(err)
    ? null
    : writeProcessReport('uncaughtException');
  logCrashConsole('uncaughtException', {
    error: formatCrashError(err),
    reportPath,
    skippedReport: isNativeArchGateCrash(err) ? 'native-arch-gate' : undefined,
  });
  emergencyCloseDatabase('uncaughtException');
  // main_error → our server → Sentry/Axiom (desktopRelay.ts): recorded and
  // saved to disk synchronously, sent at the next launch (the exit is near).
  if (mainTelemetryConfigured) { try { require('./services/telemetry/desktopRelay').reportMainError('uncaught_exception', err); } catch { /* never from a crash handler */ } }

  // First-line handler for the native-arch gate (thrown synchronously at
  // module-load above) and any other uncaught errors. The arch gate's
  // error message starts with '[nativeArch]' or '[nativeArch:packaged]' — for those,
  // render the appropriate fix dialog and exit 1. For everything else, fall
  // through to the original logToFile behavior.
  if (err instanceof Error && /^\[nativeArch(?::packaged)?\]/.test(err.message)) {
    const packaged = err.message.startsWith('[nativeArch:packaged]');
    const detail = err.message.replace(/^\[nativeArch(?::packaged)?\]\s*/, '').replace(/^Architecture mismatch:\s*/, '');
    // PHASE-2E (CRITICAL fix): tag this fatal exit so the NEXT launch sees
    // a "previous session ended unexpectedly" marker with reason
    // fatal-main-error — instead of mis-reading it as a generic crash.
    // MUST happen here, in this branch, because this handler is the FIRST
    // one to match the [nativeArch] prefix and exit()s before any other
    // uncaughtException handler (including the one inside nativeArchGate.ts
    // and the one in LifecycleTracker) gets a chance to run.
    try {
      const { LifecycleTracker } = require('./utils/lifecycleTracker');
      LifecycleTracker.getInstance().setQuitReason('fatal-main-error', {
        source: 'native-arch-gate',
        message: detail.slice(0, 200), // bounded — don't spam the marker
      });
    } catch { /* best-effort */ }
    try {
      // Lazy-require electron so this handler doesn't fire before
      // app.whenReady() if the bundle is loaded in a non-Electron context.
      const { dialog, app: electronApp } = require('electron');
      // showErrorBox is modal and blocks until the user clicks OK.
      // A system dialog would show in a screen share while Undetectable is on
      // (stealthPromptGate.ts). Settings are not loaded yet, so the saved flag
      // is read directly; unreadable settings still get the dialog.
      const { savedUndetectableOn } = require('./services/stealthPromptGate');
      if (savedUndetectableOn(electronApp.getPath('userData'))) {
        console.error('[nativeArch] ' + detail + ' (error dialog skipped: Undetectable is on)');
      } else {
        dialog.showErrorBox(
          packaged
            ? 'Natively was built for a different chip — please reinstall'
            : 'Native modules are wrong architecture — run this command to fix:',
          detail,
        );
      }
      electronApp.exit(1);
    } catch {
      // Electron not loaded (running under bare Node in a test) — exit
      // cleanly with the error text on stderr.
      console.error('[nativeArch] ' + detail);
      process.exit(1);
    }
    return;
  }
  logToFile('[CRITICAL] Uncaught Exception: ' + redactArgsForLog([err]));

  // Before start-up finished: tell the person what to try instead of closing
  // without a word (utils/startupFailureNotice.ts). Blocks until they click OK.
  showStartupFailureNotice(err);

  // The database handle was destroyed above and cannot be reopened. Staying
  // alive here is the worst outcome: the window keeps working, the user keeps
  // holding meetings, and every one of them is silently discarded. End the
  // process so the next launch comes back with a working database.
  terminateAfterFatalError('uncaughtException', 1, err);
});
// From here on this handler owns uncaught exceptions; the early one that
// nativeArchGate.ts registered (a failing import) stands down.
markMainHandlerReady();

// Crash-loop guard for unhandledRejection, mirroring the render-process-gone
// recovery pattern above (RENDERER_RELOAD_MAX / RENDERER_RELOAD_WINDOW_MS).
//
// REGRESSION FIX (2026-07-11): unlike uncaughtException / SIGTERM / SIGINT /
// render-process-gone (all of which either exit the process or are already
// gated to only close the DB on a genuinely TERMINAL path), this handler used
// to call emergencyCloseDatabase() unconditionally on EVERY unhandled
// rejection — and emergencyCloseDatabase() is irreversible (it nulls the
// DatabaseManager singleton with no reopen path; see its own docstring).
// Node does NOT terminate the process after 'unhandledRejection' when a
// listener is registered (this handler never calls process.exit()), so the
// app kept running for the rest of the session with a permanently dead
// database after the FIRST stray unhandled rejection ANYWHERE in the
// codebase — a missing .catch() on any fire-and-forget promise, in this file
// or any IPC handler. Every meeting save / transcript persist / credential
// lookup silently no-ops from that point on, with no user-facing signal
// (DatabaseManager.isAvailable() is never surfaced to the renderer). This is
// silent, permanent, session-wide data loss triggered by a routine, commonly
// non-fatal JS error class.
//
// Fix: treat an ISOLATED unhandled rejection as recoverable (log it, keep the
// DB open — main's DatabaseManager instance is unaffected by a rejected
// promise elsewhere in the process). Only escalate to the terminal,
// DB-closing path if rejections repeat rapidly within a short window — that
// pattern (not a single stray rejection) is the actual signal of systemic
// failure the original code was trying to protect against.
const unhandledRejectionHistory: number[] = [];
const UNHANDLED_REJECTION_MAX = 5;            // max unhandled rejections ...
const UNHANDLED_REJECTION_WINDOW_MS = 60_000; // ... within this rolling window before treating it as terminal

process.on('unhandledRejection', (reason, promise) => {
  if (mainTelemetryConfigured) { try { require('./services/telemetry/desktopRelay').reportMainError('unhandled_rejection', reason); } catch { /* never from a crash handler */ } }
  logCrashEvent('unhandledRejection', {
    reason: formatCrashError(reason),
    promise: String(promise),
  });
  logToFile('[CRITICAL] Unhandled Rejection: ' + redactArgsForLog([reason]));

  const now = Date.now();
  while (unhandledRejectionHistory.length > 0 && now - unhandledRejectionHistory[0] >= UNHANDLED_REJECTION_WINDOW_MS) {
    unhandledRejectionHistory.shift();
  }
  unhandledRejectionHistory.push(now);

  if (unhandledRejectionHistory.length >= UNHANDLED_REJECTION_MAX) {
    // Rapid-fire unhandled rejections in a short window is a genuine signal
    // of systemic failure (not a single stray missing .catch()) — treat it
    // as terminal, matching the render-process-gone-loop-giveup path.
    logCrashConsole('unhandledRejection-loop-giveup', {
      rejectionsInWindow: unhandledRejectionHistory.length,
      windowMs: UNHANDLED_REJECTION_WINDOW_MS,
    });
    if (mainTelemetryConfigured) { try { require('./services/telemetry/desktopRelay').saveDesktopRelaySync(); } catch { /* never from a crash handler */ } }
    terminateAfterFatalError('unhandledRejection-loop-giveup', 1, reason);
  }
});

// OS-level shutdown signals. macOS / Linux ship SIGTERM to apps before
// SIGKILL, and Cmd+Q / Quit menu paths route through app.quit() which we
// already cover in `before-quit`. These handlers cover the cases where the
// OS kills the process directly: a hung process getting SIGTERM from
// launchd, an interrupted `npm run app:dev` Ctrl+C, a tmux/SSH session
// ending. Each does a synchronous checkpoint+close so the next launch
// doesn't see a stale WAL holding a kernel lock from the dead process.
//
// IMPORTANT: register a handler WITHOUT process.exit()/app.exit() and Node
// SUPPPRESSES the default exit — the dev workflow (`npm run app:dev` via
// concurrently) breaks because Ctrl+C kills Vite but the Electron main
// process keeps running, holding the port indefinitely. So we explicitly
// call app.exit(0) AFTER the DB close on the dev-relevant signals
// (SIGINT/SIGTERM). SIGHUP gets the DB close + breadcrumb only — a tmux
// SSH disconnect shouldn't kill the app on principle, and SIGHUP is rarely
// sent by anything on macOS.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    try {
      logToFile(`[SIGNAL] received ${sig}`);
      emergencyCloseDatabase(sig);
    } catch {
      /* never throw from a signal handler */
    }
    // app.exit(0) is the Electron-clean way to terminate synchronously —
    // skips the "are you sure?" prompts and bypasses before-quit gracefully.
    // We require() lazily because app may not exist pre-whenReady in a test
    // harness (ELECTRON_RUN_AS_NODE).
    try {
      const { app: electronApp } = require('electron');
      electronApp.exit(0);
    } catch {
      process.exit(0);
    }
  });
}
process.on('SIGHUP', () => {
  try {
    logToFile('[SIGNAL] received SIGHUP');
  } catch {
    /* never throw from a signal handler */
  }
  // No exit on SIGHUP — a terminal disconnect shouldn't kill a desktop app.
  //
  // REGRESSION FIX (2026-08-07): and therefore no emergencyCloseDatabase()
  // either. Because this handler deliberately keeps the process alive, closing
  // the database here left the app running against a permanently dead handle
  // for the rest of the session — silently discarding every meeting saved
  // afterwards. A process that survives the event must keep its database.
});

// CQ-04 fix: do NOT call app.getPath() at module load time.
// app.getPath('documents') is not guaranteed to be available before app.whenReady().
// Use a lazy getter instead — the path is resolved on first logToFile() call.
let _logFile: string | null = null;
const getLogFile = (): string | null => {
  if (_logFile) return _logFile;
  try {
    // An agent instance (npm run dev:agent) logs into its own userData; see
    // resolveDebugLogPath. Packaged builds always use Documents.
    _logFile = resolveDebugLogPath({
      isPackaged: app.isPackaged,
      agentUserData: process.env.NATIVELY_AGENT_USER_DATA,
      documentsDir: () => app.getPath('documents'),
    });
    return _logFile;
  } catch {
    // app.ready may not have fired yet (including native module boot gates).
    // Still write somewhere stable so a pre-ready crash leaves a reason behind.
    const home = os.homedir?.();
    _logFile = home
      ? path.join(home, 'Documents', 'natively_debug.log')
      : path.join(os.tmpdir(), 'natively_debug.log');
    return _logFile;
  }
};

const originalLog = console.log;
const originalWarn = console.warn;
const originalError = console.error;

function safeJsonForLog(value: unknown): string {
  // Replacer-based JSON serializer safe for BigInt, Error, circular refs,
  // Uint8Array, and other shapes that JSON.stringify throws on by default.
  // Falls back to a plain-string form on any unexpected failure so a crash
  // breadcrumb is never silently swallowed.
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value, (_k, v) => {
      if (typeof v === 'bigint') return `<BigInt:${v.toString()}>`;
      if (v instanceof Error) {
        return {
          __error: true,
          name: v.name,
          message: v.message,
          stack: v.stack,
          cause: v.cause,
        };
      }
      if (v instanceof Uint8Array) return `<Uint8Array len=${v.length}>`;
      if (v instanceof Buffer) return `<Buffer len=${v.length}>`;
      if (v && typeof v === 'object') {
        if (seen.has(v)) return '<circular>';
        seen.add(v);
      }
      return v;
    }) ?? String(value);
  } catch {
    return String(value);
  }
}

function formatCrashError(value: unknown, depth = 0): Record<string, unknown> {
  if (value instanceof Error) {
    const cause = value.cause;
    return {
      name: value.name,
      message: value.message,
      stack: value.stack,
      // Unwind ES2022 cause chains up to 5 deep — beyond that, just stringify.
      cause: depth < 5 && cause instanceof Error
        ? formatCrashError(cause, depth + 1)
        : (cause != null ? String(cause) : undefined),
    };
  }
  return { value: String(value) };
}

function getCrashDiagnostics(extra: Record<string, unknown> = {}): Record<string, unknown> {
  // Wrap the whole body in try/catch — these calls all allocate or query the
  // OS (memoryUsage, freemem, totalmem, app.isReady) and CAN throw under
  // OOM / sandboxed test environments. If they throw, the original crash
  // evidence must survive; we return a minimal fallback so the
  // [CRASH:*] line still carries the pid/label that points at the crash.
  try {
    const mem = process.memoryUsage();
    return {
      pid: process.pid,
      platform: process.platform,
      arch: process.arch,
      versions: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        v8: process.versions.v8,
      },
      uptimeSec: Math.round(process.uptime()),
      appReady: app.isReady(),
      appPackaged: app.isPackaged,
      rssMB: mb(mem.rss),
      heapUsedMB: mb(mem.heapUsed),
      heapTotalMB: mb(mem.heapTotal),
      externalMB: mb(mem.external),
      arrayBuffersMB: mb(mem.arrayBuffers),
      freeMemMB: mb(os.freemem()),
      totalMemMB: mb(os.totalmem()),
      wal: collectWalSnapshot(),
      ...extra,
    };
  } catch (e: any) {
    return {
      pid: process.pid,
      platform: process.platform,
      arch: process.arch,
      diagnosticError: e?.message || String(e),
      ...extra,
    };
  }
}

function logCrashEvent(label: string, payload: Record<string, unknown>): void {
  try {
    logToFile(`[CRASH:${label}] ${safeJsonForLog(getCrashDiagnostics(payload))}`);
  } catch (e: any) {
    // Last-resort breadcrumb. If even this fails (e.g. logToFile itself), we
    // at least surface the label so triage can tell WHICH crash event was
    // dropped instead of seeing a missing line.
    try { logToFile(`[CRASH:${label}] logging-failed: ${String(e?.message || e)}`); } catch { /* ignored */ }
  }
}

function logCrashConsole(label: string, payload: Record<string, unknown>): void {
  try {
    const snapshot = getCrashDiagnostics(payload);
    const line = `[CRASH:${label}] ${safeJsonForLog(snapshot)}`;
    logToFile(line);
    try {
      process.stderr?.write?.(line + '\n');
    } catch { /* stdout/stderr can be detached */ }
  } catch (e: any) {
    try { logToFile(`[CRASH:${label}] logging-failed: ${String(e?.message || e)}`); } catch { /* ignored */ }
  }
}

// Module-scope emergency DB close. Called from every TERMINAL crash path
// (uncaughtException, unhandledRejection give-up, SIGTERM/SIGINT,
// render-process-gone terminal/give-up, initializeApp-failed) so a hard kill
// still leaves a clean WAL and releases the OS-level file lock. The next
// launch's `new Database(dbPath)` then never sees a stale WAL holding a kernel
// lock from the dead writer (the documented launch-hang class of bug).
// Idempotent: safe to call from multiple paths in the same process. No-ops if
// the DB manager isn't initialized yet (early-boot handler fires before
// DatabaseManager.getInstance() exists).
//
// REGRESSION FIX (2026-08-07): this must ONLY be reached from a path that then
// ends the process. Closing the handle is irreversible — it nulls the
// DatabaseManager singleton with no reopen path — so a path that closes and
// then keeps serving IPC leaves the app looking healthy while every write
// silently no-ops (saveMeeting() hits `if (!this.db)` and returns undefined
// without telling the caller). Recoverable events — SIGHUP, gpu-process-crashed,
// child-process-gone — therefore no longer call this at all. Terminal events go
// through terminateAfterFatalError(), which makes the close and the exit one
// atomic decision.
//
// The single-shot flag is set INSIDE the success branch — if checkpoint
// or close throws (transient disk error, half-initialized DB), a later
// crash path can still retry the close. Once the close succeeds, the
// flag sticks and subsequent calls early-return.
let _emergencyDbClosed = false;
function emergencyCloseDatabase(reason: string): void {
  if (_emergencyDbClosed) return;
  try {
    const { DatabaseManager } = require('./db/DatabaseManager');
    const dbMgr = DatabaseManager.getInstance();
    // REGRESSION FIX (2026-07-10): do NOT wal_checkpoint(TRUNCATE) here.
    // This function runs ONLY from crash paths (uncaughtException,
    // unhandledRejection, SIGTERM/SIGINT, SIGHUP, render/child/gpu-process-gone,
    // initializeApp-failed). A TRUNCATE checkpoint fired from a crashing or
    // half-initialized process — or interrupted by the macOS SIGTERM→SIGKILL
    // race — can leave natively.db-wal/-shm half-truncated, which then BLOCKS
    // the next `new Database()` open and bricks every subsequent launch on both
    // macOS and Windows (the "loads once, crashes, then never opens again" bug).
    // We now ONLY release the handle (drop the OS lock) and let SQLite's own
    // automatic WAL recovery replay the log safely on the next clean open —
    // exactly how v2.7.0 (which never checkpointed on crash) behaved. The clean
    // quit path (checkpointDatabase / before-quit / will-quit) still checkpoints
    // because there the process is HEALTHY.
    try {
      if (typeof dbMgr.closeWithoutCheckpoint === 'function') {
        dbMgr.closeWithoutCheckpoint();
      } else {
        // Defensive fallback for an older manager shape — close is still
        // better than leaving the handle open, even if it checkpoints.
        dbMgr.close?.();
      }
    } catch (e: any) {
      logToFile(`[DB-EMERGENCY] close failed during ${reason}: ${e?.message || e}`);
      // Don't latch — a later crash path can retry the close.
      return;
    }
    _emergencyDbClosed = true;
    logToFile(`[DB-EMERGENCY] closed (no checkpoint) during ${reason}`);
  } catch (e: any) {
    // Even if the require itself fails (manager not yet bootstrapped),
    // we still want the breadcrumb so triage can see we tried. Don't latch
    // the flag — a later crash path may run after the manager bootstraps.
    try { logToFile(`[DB-EMERGENCY] failed during ${reason}: ${e?.message || e}`); } catch { /* ignored */ }
  }
}

// Terminal-failure gate. Closing the database and ending the process are one
// atomic decision (see FatalMainProcessCoordinator for the full rationale):
// once the handle is destroyed there is no reopen path, so continuing would
// leave an interactive app whose every write silently no-ops. Reentrancy-safe
// — fatal signals routinely arrive in pairs (e.g. the mic and system STT
// sockets failing in the same tick) and only the first may act.
let _fatalMainProcess: FatalMainProcessCoordinator | null = null;
function terminateAfterFatalError(reason: string, exitCode: number, error?: unknown): void {
  // 2026-11-14: every fatal exit tells the next launch it was one (app_run_ended
  // 'crash'). The give-ups (renderer crash loop, rejection loop, a failed
  // startup) exit through app.exit(), which skips before-quit, and used to
  // leave no reason at all.
  try {
    const { LifecycleTracker } = require('./utils/lifecycleTracker');
    LifecycleTracker.getInstance().markFatal(reason, error);
  } catch { /* best-effort */ }
  if (!_fatalMainProcess) {
    _fatalMainProcess = new FatalMainProcessCoordinator({
      closeDatabase: (why) => emergencyCloseDatabase(why),
      exit: (code) => {
        // Lazy-require: `app` may not exist pre-whenReady or under
        // ELECTRON_RUN_AS_NODE in a test harness.
        try {
          const { app: electronApp } = require('electron');
          electronApp.exit(code);
        } catch {
          process.exit(code);
        }
      },
      log: (message) => { try { logToFile(message); } catch { /* best-effort */ } },
    });
  }
  _fatalMainProcess.terminate(reason, exitCode);
}

// Returns true if this exception message looks like the routine native-arch
// gate mismatch (handled by the dialog already). We do NOT write a process
// report on that path because the user already knows the cause and a full
// report would just leak env vars.
function isNativeArchGateCrash(err: unknown): boolean {
  return err instanceof Error && /^\[nativeArch(?::packaged)?\]/.test(err.message);
}

function writeProcessReport(label: string): string | null {
  try {
    const report = (process as any).report;
    if (!report?.writeReport) return null;
    const dir = path.dirname(getLogFile() || path.join(os.tmpdir(), 'natively_debug.log'));
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* best-effort */ }
    const file = path.join(dir, `natively-${label}-${Date.now()}.report.json`);
    report.writeReport(file);
    // REDACT environmentVariables from the report on disk. Node's process
    // report includes the FULL process.env — that includes any API keys the
    // user has in their shell (GEMINI_API_KEY, OPENAI_API_KEY, etc). Strip
    // the env block before any other process can read the file. We keep the
    // heap snapshot, libuv, JS stack, native stack — those are the actually
    // useful crash artifacts.
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && 'environmentVariables' in parsed) {
        delete parsed.environmentVariables;
        parsed.environmentVariables = '[REDACTED: see natively_debug.log for env-free diagnostic context]';
        fs.writeFileSync(file, JSON.stringify(parsed, null, 2));
      }
    } catch (e: any) {
      // If we can't read/rewrite, delete the unredacted file rather than leak it.
      try { fs.unlinkSync(file); } catch { /* best-effort */ }
      logToFile(`[CRASH:${label}] process report redacted-failed; deleted: ${e?.message || e}`);
      return null;
    }
    logToFile(`[CRASH:${label}] process report written (env redacted): ${file}`);
    return file;
  } catch (e: any) {
    logToFile(`[CRASH:${label}] process report failed: ${e?.message || e}`);
    return null;
  }
}

function logStartupPhase(phase: string, meta: Record<string, unknown> = {}): void {
  logToFile(`[STARTUP:${phase}] ${safeJsonForLog(getCrashDiagnostics(meta))}`);
  // The crash report says how far startup got (app_run_ended startup_phase).
  try { require('./utils/lifecycleTracker').LifecycleTracker.getInstance().noteStartupPhase(phase); } catch { /* best-effort */ }
  // And a native crash's own notes (diagnostics/crashReports.ts).
  try { updateDiagnosticState({ phase }); } catch { /* best-effort */ }
}

// Lazy redactor import — pulled at first call so this file can boot even if
// the redactor module fails to load (we fall back to a no-op transform).
let _redactForLog: ((args: unknown[]) => string) | null = null;
function redactArgsForLog(args: unknown[]): string {
  if (!_redactForLog) {
    try {
      _redactForLog = require('./utils/redactForLog').redactForLog;
    } catch {
      _redactForLog = (xs: unknown[]) => xs.map(a => (a instanceof Error ? a.stack || a.message : (typeof a === 'object' ? JSON.stringify(a) : String(a)))).join(' ');
    }
  }
  return _redactForLog!(args);
}

/**
 * Wraps a promise with a timeout. If the promise doesn't resolve within `ms`
 * milliseconds, rejects with an error whose message contains `tag`. This
 * prevents desktopCapturer.getSources (which can block indefinitely on TCC
 * dialogs or slow API responses) from hanging the Electron main process.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, tag: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`[withTimeout] ${tag} timed out after ${ms}ms`));
    }, ms);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/** Maximum log file size before rotation (10 MB). */
const LOG_MAX_BYTES = 10 * 1024 * 1024;

// Per-launch reset: when this version of the app starts, an existing
// natively_debug.log from a previous session is overwritten so the user
// always sees only the CURRENT session's breadcrumbs. Opt-out via
// NATIVELY_KEEP_PREVIOUS_LOG=1 (preserve the old log as natively_debug.log.prev
// for forensics).
//
// CRITICAL FIX (2026-07-09): only TRUNCATE when the prior session ended
// CLEANLY. If the prior session crashed (renderer-gone / fatal-main-error /
// unknown / no marker at all — the common "force-quit then relaunch" path),
// rotate the prior log to .prev so the crash evidence the user is trying to
// debug survives the relaunch. Without this gate, the very common
// "crash → force-quit → relaunch to capture logs" sequence the user relies
// on would eat exactly the crash record they want to read.
function shouldTruncatePriorLog(): boolean {
  if (process.env.NATIVELY_KEEP_PREVIOUS_LOG === '1') return false;
  try {
    const { LifecycleTracker } = require('./utils/lifecycleTracker');
    const crashed = LifecycleTracker.getInstance().didPreviousSessionCrash();
    return !crashed;
  } catch {
    // LifecycleTracker unavailable (test harness / pre-whenReady): be
    // conservative and ROTATE so we never destroy evidence we can't verify.
    return false;
  }
}

let _didStartupLogReset = false;
// Set right after requestSingleInstanceLock(), before the lock is logged: a
// second launch must not wipe the running app's log (startupLogPolicy.ts).
let _startupLogLock: StartupLogLock = 'unknown';
function resetStartupLog(): void {
  if (_didStartupLogReset) return;
  // Not known yet whether this process is the app or a second launch about to
  // exit: append, and decide on the first write after the lock is asked for.
  if (_startupLogLock === 'unknown') return;
  _didStartupLogReset = true;
  const logFile = getLogFile();
  if (!logFile) return;
  try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); } catch { /* best-effort */ }
  const action = startupLogAction(_startupLogLock, shouldTruncatePriorLog);
  const truncate = action === 'truncate';
  try {
    if (action !== 'append' && fs.existsSync(logFile)) {
      if (truncate) {
        // Clean prior session: blow away the previous log so the user only
        // sees current-session breadcrumbs. Old contents are GONE.
        fs.writeFileSync(logFile, '');
      } else {
        // Prior session crashed (or we can't tell): rotate to .prev so the
        // crash evidence survives this relaunch. The user can read either
        // file directly off disk.
        const rotated = logFile + '.prev';
        try { if (fs.existsSync(rotated)) fs.unlinkSync(rotated); } catch { /* best-effort */ }
        try { fs.renameSync(logFile, rotated); } catch { /* best-effort */ }
      }
    }
    // Only clear stale process-report files when we're also truncating the
    // log. When rotating (prior crash), keep the previous report files too
    // — they're part of the forensic picture the user is debugging.
    if (truncate) {
      try {
        const dir = path.dirname(logFile);
        for (const name of fs.readdirSync(dir)) {
          if (/^natively-.*\.report\.json$/.test(name)) {
            try { fs.unlinkSync(path.join(dir, name)); } catch { /* best-effort */ }
          }
        }
      } catch { /* best-effort */ }
    }
  } catch (e: any) {
    // Non-fatal: if we can't reset, just keep appending to whatever exists.
    try { fs.appendFileSync(logFile, `[reset-failed] ${e?.message || e}\n`); } catch { /* ignored */ }
  }
  // Always write a marker line so the user (and we) can confirm what
  // happened to the prior log.
  try {
    fs.appendFileSync(logFile, startupLogMarker(action, {
      isoTime: new Date().toISOString(),
      pid: process.pid,
      version: app.getVersion?.() ?? 'unknown',
      platform: process.platform,
      arch: process.arch,
    }));
  } catch { /* best-effort */ }
}

let _priorLogWriteNoted = false;
function logToFile(msg: string) {
  try {
    // 2026-11-14: before this process writes anything, note when the log was
    // last written: the previous run's last sign of life, which app_run_ended
    // uses (LifecycleTracker.notePriorLogWrite). Must come before the reset
    // below, which truncates or rotates the file.
    if (!_priorLogWriteNoted) {
      _priorLogWriteNoted = true;
      let mtimeMs: number | null = null;
      try { const f = getLogFile(); if (f) mtimeMs = fs.statSync(f).mtimeMs; } catch { /* no log yet */ }
      try { require('./utils/lifecycleTracker').LifecycleTracker.getInstance().notePriorLogWrite(mtimeMs); } catch { /* best-effort */ }
    }
    // Lazy: reset the log exactly once per process, on the very first write.
    // We reset on first write (not at module load) because getLogFile() may
    // need app.whenReady() to resolve a stable userData path, AND because the
    // whole point is to overwrite previous-run breadcrumbs.
    resetStartupLog();
    const logFile = getLogFile();
    if (!logFile) return;
    try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); } catch { /* best-effort */ }

    // P2-1: rotate the log file when it exceeds LOG_MAX_BYTES so that long-running
    // sessions (or meetings with dense transcripts) don't fill the user's disk.
    // The previous log is kept as .log.1 for one-generation rollover.
    try {
      const stat = fs.statSync(logFile);
      if (stat.size >= LOG_MAX_BYTES) {
        const rotated = logFile + '.1';
        if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
        fs.renameSync(logFile, rotated);
      }
    } catch {
      // statSync throws if the file doesn't exist yet — that's fine
    }
    fs.appendFileSync(logFile, new Date().toISOString() + ' ' + msg + '\n');
  } catch (e) {
    // Ignore logging errors
  }
}

function mb(n: number | undefined | null): number {
  return Math.round(((n || 0) / 1024 / 1024) * 10) / 10;
}

function collectWalSnapshot(): Array<{ file: string; mb: number }> {
  try {
    const userData = app.isReady() ? app.getPath('userData') : path.dirname(getLogFile() || os.tmpdir());
    return fs.readdirSync(userData)
      .filter(name => name.endsWith('-wal'))
      .map(name => {
        const full = path.join(userData, name);
        return { file: name, mb: mb(fs.statSync(full).size) };
      })
      .filter(x => x.mb > 0)
      .sort((a, b) => b.mb - a.mb)
      .slice(0, 5);
  } catch {
    return [];
  }
}

async function ensureMacMicrophoneAccess(context: string): Promise<boolean> {
  if (process.platform !== 'darwin') return true;

  try {
    const currentStatus = systemPreferences.getMediaAccessStatus('microphone');
    console.log(`[Main] macOS microphone permission before ${context}: ${currentStatus}`);

    if (currentStatus === 'granted') {
      return true;
    }

    const granted = await systemPreferences.askForMediaAccess('microphone');
    console.log(
      `[Main] macOS microphone permission request during ${context}: ${granted ? 'granted' : 'denied'}`
    );
    return granted;
  } catch (error) {
    console.error(`[Main] Failed to check macOS microphone permission during ${context}:`, error);
    return false;
  }
}

/**
 * Check macOS Screen Recording (kTCCServiceScreenCapture) permission status.
 *
 * Electron has no askForMediaAccess('screen') API — macOS only shows the TCC
 * dialog when the app actually calls a protected API (SCK / CoreAudio tap).
 * If the permission is 'denied', we cannot re-prompt; the user must re-enable
 * manually in System Settings → Privacy & Security → Screen Recording.
 *
 * Returns false only when the permission is explicitly 'denied'. All other
 * statuses ('granted', 'not-determined', 'restricted') return true because:
 *   - 'granted':         already allowed — nothing to do.
 *   - 'not-determined':  macOS will show the dialog when SCK/CoreAudio tap runs.
 *   - 'restricted':      managed device policy — nothing we can do programmatically.
 */
type MacScreenCaptureStatus = 'granted' | 'denied' | 'not-determined' | 'restricted';

type MacScreenCaptureCapability = {
  status: MacScreenCaptureStatus;
  capturable: boolean;
  effectiveDenied: boolean;
  sourceCount: number;
  message?: string;
  // i18n key for the banner heading that belongs with `message` (see
  // permissionTitleKey). Carried alongside so the several
  // `sendSystemAudioPermissionDenied(cap.message ?? …)` call sites don't have
  // to re-derive which reason produced the message.
  titleKey?: string;
  error?: string;
};

let latestSystemAudioPermissionWarning: string | null = null;
// Undetectable mode for the windows setContentProtection cannot reach (file
// pickers, message boxes, tooltips, popups). Built in initializeApp.
let foreignWindowCaptureGuard: ForeignWindowCaptureGuard | null = null;
// Undetectable mode while the screen is mirrored to a projector (#630): a
// mirror is not a capture, so the windows are hidden. Built in initializeApp.
let presentationMirrorGuard: PresentationMirrorGuard | null = null;

function rememberSystemAudioPermissionWarning(message: string): void {
  latestSystemAudioPermissionWarning = message;
}

function clearSystemAudioPermissionWarning(): void {
  latestSystemAudioPermissionWarning = null;
}

/**
 * Lightweight cache for screen recording capability checks to prevent the 6+
 * independent call sites from racing each other and showing conflicting banners.
 *
 * Root cause of false-positive "permission denied" banners on packaged builds:
 * macOS Screen Recording permission grants (unlike mic/camera) often do NOT
 * immediately update the in-process TCC cache when granted via System Settings
 * while the app is running. The OS may require a full app restart before both
 * systemPreferences.getMediaAccessStatus('screen') AND desktopCapturer.getSources()
 * see the fresh grant. This cache prevents repeated checks from flooding the
 * user with banners, and provides a clear "granted but needs restart" message
 * when we detect the discrepancy.
 *
 * TTL: 3 seconds — short enough that a user who grants permission via System
 * Settings and immediately returns to the app will see a fresh check within
 * moments, but long enough that the 6 call sites during a single meeting-start
 * sequence (system-audio pipeline setup, meeting start, resume-capture, etc.)
 * all share the same result and can't disagree moment-to-moment.
 */
type CachedCapability = {
  result: MacScreenCaptureCapability;
  timestamp: number;
};
let screenCapabilityCache: CachedCapability | null = null;
const SCREEN_CAPABILITY_CACHE_TTL_MS = 3000;

/**
 * B5: Whether the dev-mode TCC bypass is enabled.
 *
 * Pre-fix this bypass was unconditional in dev mode: every `npm run app:dev`
 * launch reported screen-capture status as `'granted'` regardless of the
 * actual TCC state. Production bugs (the dominant "permissions granted but
 * no transcription" failure mode) were invisible during local dev.
 *
 * Now opt-in: default OFF in dev so devs see the real TCC status; set
 * `NATIVELY_DEV_BYPASS_SCREEN_TCC=1` to restore the legacy bypass for
 * smooth daily development.
 */
function isDevTccBypassEnabled(): boolean {
  return !app.isPackaged && process.env.NATIVELY_DEV_BYPASS_SCREEN_TCC === '1';
}

function getMacScreenCaptureStatus(): MacScreenCaptureStatus {
  if (process.platform !== 'darwin') return 'granted';

  // B5: opt-in dev bypass — see isDevTccBypassEnabled() for rationale.
  if (isDevTccBypassEnabled()) {
    console.log('[Main] Dev TCC bypass enabled (NATIVELY_DEV_BYPASS_SCREEN_TCC=1) — reporting screen capture as granted');
    return 'granted';
  }

  try {
    const status = systemPreferences.getMediaAccessStatus('screen') as MacScreenCaptureStatus;
    console.log(`[Main] Screen recording permission status: ${status} (packaged=${app.isPackaged})`);
    return status;
  } catch (error) {
    console.error('[Main] Failed to check screen recording permission:', error);
    return 'not-determined';
  }
}

/**
 * The Screen Recording gate, for system audio only. On macOS 14.2+ the Core
 * Audio tap does not need Screen Recording (see systemAudioPermission.ts), so a
 * denied grant no longer turns meetings mic-only there. If the tap fails and the
 * ScreenCaptureKit fallback runs without the grant, its silence raises the
 * Screen Recording banner through the sustained zero-fill diagnosis instead.
 */
/** macOS 14.2+: the System Audio Recording grant, read by the native module. */
function readSystemAudioRecordingPermission(): string {
  try {
    return String((loadNativeModule() as any)?.getSystemAudioRecordingPermission?.() ?? 'unknown');
  } catch {
    return 'unknown';
  }
}

async function resolveMacSystemAudioCapability(context: string, options?: { bypassCache?: boolean }): Promise<MacScreenCaptureCapability> {
  if (process.platform === 'darwin' && systemAudioGrant('darwin', process.getSystemVersion()) === 'system-audio-recording') {
    clearSystemAudioPermissionWarning();
    return { status: getMacScreenCaptureStatus(), capturable: true, effectiveDenied: false, sourceCount: 0 };
  }
  return resolveMacScreenCaptureCapability(context, options);
}

async function resolveMacScreenCaptureCapability(context: string, options?: { bypassCache?: boolean }): Promise<MacScreenCaptureCapability> {
  const isMac = process.platform === 'darwin';

  // Check cache first (unless explicitly bypassed)
  if (!options?.bypassCache && screenCapabilityCache) {
    const age = Date.now() - screenCapabilityCache.timestamp;
    if (age < SCREEN_CAPABILITY_CACHE_TTL_MS) {
      console.log(`[Main] Using cached screen capability result (age=${age}ms) for context: ${context}`);
      return screenCapabilityCache.result;
    }
  }

  const status = getMacScreenCaptureStatus();

  // B5: Mirror getMacScreenCaptureStatus's opt-in bypass policy. Default in
  // dev is to run the full capability resolution so devs see the real path.
  if (!isMac || isDevTccBypassEnabled()) {
    clearSystemAudioPermissionWarning();
    const result = { status, capturable: true, effectiveDenied: false, sourceCount: 0 };
    screenCapabilityCache = { result, timestamp: Date.now() };
    return result;
  }

  if (isMac && status === 'restricted') {
    const message = formatPermissionMessage('mac-screen-recording-restricted');
    rememberSystemAudioPermissionWarning(message);
    const result = {
      status,
      capturable: false,
      effectiveDenied: true,
      sourceCount: 0,
      message,
      titleKey: permissionTitleKey('mac-screen-recording-restricted'),
    };
    screenCapabilityCache = { result, timestamp: Date.now() };
    return result;
  }

  if (status !== 'denied') {
    clearSystemAudioPermissionWarning();
    const result = { status, capturable: true, effectiveDenied: false, sourceCount: 0 };
    screenCapabilityCache = { result, timestamp: Date.now() };
    return result;
  }

  try {
    const sources = await withTimeout(
      desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 1, height: 1 },
      }),
      15000,
      `screen-capture-probe-timeout-${context}`,
    );
    const sourceCount = sources.filter((source) => source.id.startsWith('screen:')).length;
    const capturable = sourceCount > 0;

    if (capturable) {
      clearSystemAudioPermissionWarning();
      console.warn(`[Main] Screen Recording status is denied during ${context}, but capture probe succeeded (sourceCount=${sourceCount}); continuing without permission banner.`);
    } else {
      const message = formatPermissionMessage('screen-recording-denied');
      rememberSystemAudioPermissionWarning(message);
      logDevScreenTccBypassHint();
      console.warn(`[Main] Screen Recording capture probe returned 0 screens during ${context} (status=denied, packaged=${app.isPackaged}) — showing permission banner.`);
    }

    const result = {
      status,
      capturable,
      effectiveDenied: !capturable,
      sourceCount,
      ...(capturable ? {} : { titleKey: permissionTitleKey('screen-recording-denied') }),
    };
    screenCapabilityCache = { result, timestamp: Date.now() };
    return result;
  } catch (error: any) {
    // Did the timeout fire?
    if (error?.message?.includes('screen-capture-probe-timeout')) {
      const message = formatPermissionMessage('screen-recording-denied');
      rememberSystemAudioPermissionWarning(message + ' (probe timed out)');
      logDevScreenTccBypassHint();
      console.warn(`[Main] Screen Recording capture probe timed out during ${context} — treating as denied.`);
      const result = { status, capturable: false, effectiveDenied: true, sourceCount: 0, message, titleKey: permissionTitleKey('screen-recording-denied'), error: error.message };
      screenCapabilityCache = { result, timestamp: Date.now() };
      return result;
    }
    const errorMessage = error instanceof Error ? error.message : String(error);
    const message = formatPermissionMessage('screen-recording-denied');
    rememberSystemAudioPermissionWarning(message);
    logDevScreenTccBypassHint();
    console.warn(`[Main] Screen Recording capture probe failed during ${context}: ${errorMessage}`);
    const result = { status, capturable: false, effectiveDenied: true, sourceCount: 0, message, titleKey: permissionTitleKey('screen-recording-denied'), error: errorMessage };
    screenCapabilityCache = { result, timestamp: Date.now() };
    return result;
  }
}

/**
 * Format a user-facing audio/permission message for the current platform.
 * macOS has TCC (Screen Recording, Microphone) panes under System Settings;
 * Windows has no equivalent for screen-capture (system audio loopback runs
 * via WASAPI without OS-level gating) and gates the microphone via
 * Settings → Privacy → Microphone. Reusing macOS copy on Windows is the
 * cross-contamination class behind issue #252.
 */
// Variants prefixed `mac-` are macOS-only and reference TCC / CoreAudio /
// ScreenCaptureKit concepts that don't exist on Windows. Call sites for those
// must themselves be gated behind `process.platform === 'darwin'` — the
// prefix makes that constraint visible during code review. Cross-platform
// variants have no prefix and branch internally on isMac.
type PermissionReason =
  | 'screen-recording-denied'
  | 'mac-screen-recording-restricted'
  | 'mac-screen-recording-revoked-rebuild'
  | 'mac-system-audio-recording-denied'
  | 'mic-denied'
  | 'mic-zero-fill'
  | 'mac-same-device-input-output'
  | 'system-audio-stuck'
  | 'output-route-mismatch';
function formatPermissionMessage(reason: PermissionReason, extra?: { device?: string; captured?: string }): string {
  const isMac = process.platform === 'darwin';
  switch (reason) {
    case 'screen-recording-denied':
      if (!isMac) {
        return "Interviewer audio won't be captured. Check your output device routing in Settings, then restart the meeting.";
      }
      // macOS: differentiate dev builds from packaged builds because TCC grants
      // are per (bundle-id, code-signature) tuple — granting to a signed packaged
      // build does NOT grant to the unsigned dev build (and vice versa).
      if (!app.isPackaged) {
        // The dev bypass env var deliberately does NOT appear in this string.
        // A shell variable is addressed to someone reading a terminal, not to
        // someone reading a ~510px overlay banner — it is printed to the
        // console instead (logDevScreenTccBypassHint, below). Bodies here are
        // budgeted at ~2 lines at 11px and must never restate their own title
        // (see permissionTitleKey).
        return 'Dev builds need their own grant. Enable Natively under Privacy & Security → Screen Recording, then restart.';
      }
      return "Interviewer audio won't be captured. Enable Natively under Privacy & Security → Screen Recording, then restart.";
    case 'mac-screen-recording-restricted':
      if (!isMac) return formatPermissionMessage('system-audio-stuck');
      return 'Device policy blocks screen capture. Ask your administrator to allow Natively.';
    case 'mac-screen-recording-revoked-rebuild':
      // Defense-in-depth: even though all call sites must be darwin-gated
      // (the `mac-` prefix marks this constraint), if a future contributor
      // calls this from a cross-platform path we degrade gracefully rather
      // than leak macOS UI strings to Windows users.
      if (!isMac) return formatPermissionMessage('system-audio-stuck');
      return 'System audio is arriving silent. Toggle Natively off and on under Privacy & Security → Screen Recording, then restart.';
    case 'mac-system-audio-recording-denied':
      // Defense-in-depth: see comment on `mac-screen-recording-revoked-rebuild`.
      if (!isMac) return formatPermissionMessage('system-audio-stuck');
      return "Interviewer audio won't be captured. Enable Natively under Privacy & Security → Screen & System Audio Recording, then restart.";
    // Windows has no per-app toggle for desktop (Win32) apps — "enable Natively"
    // sent users hunting for an entry that never exists. The gate is the
    // desktop-apps switch; its wording and page path differ between Windows 10
    // and 11, so they come from the same table the onboarding uses.
    case 'mic-denied':
    case 'mic-zero-fill': {
      if (isMac) {
        return reason === 'mic-denied'
          ? 'Enable Natively under Privacy & Security → Microphone, then restart.'
          : "Check the device isn't muted, and that Natively is enabled under Privacy & Security → Microphone.";
      }
      // os.release() is "10.0.<build>" on both releases; Windows 11 is build
      // 22000+. windowsMicPage takes the renderer's platformVersion scale
      // (Windows 11 = 13+), so map onto it.
      const build = Number.parseInt(os.release().split('.')[2] ?? '', 10);
      const page = windowsMicPage(Number.isFinite(build) && build < 22000 ? 10 : 13);
      // 'restricted' (DeniedBySystem) is the device-wide switch at the top of
      // the page; the desktop-apps switch does nothing while that one is off.
      let micStatus: string | undefined;
      try { micStatus = systemPreferences.getMediaAccessStatus('microphone'); } catch { /* unknown */ }
      const blocked = page.switches[windowsMicBlocker(micStatus) === 'device' ? 0 : 2];
      const where = `"${blocked}" in Windows ${page.path.join(' → ')}`;
      return reason === 'mic-denied'
        ? `Turn on ${where}, then restart.`
        : `Check the device isn't muted, and that ${where} is on.`;
    }
    case 'mac-same-device-input-output':
      // Defense-in-depth: see comment on `mac-screen-recording-revoked-rebuild`.
      // The CoreAudio Process Tap same-device limitation is macOS-specific;
      // on Windows WASAPI loopback works fine on the same device as the mic.
      if (!isMac) return formatPermissionMessage('system-audio-stuck');
      return `macOS can't tap ${extra?.device ?? 'this device'} while it's also the active mic. Switch input to the built-in mic, or output to the built-in speakers.`;
    case 'system-audio-stuck':
      return 'If your meeting app outputs to a different device (headset, virtual cable, second display), switch it to your default output.';
    case 'output-route-mismatch':
      // Both systems (outputRouteProbe.ts), one wording. A meeting reads the
      // Settings choice when it starts, so the choice alone changes nothing yet.
      return `Audio is playing on ${extra?.device ?? 'another device'}, but Natively is listening to ${extra?.captured ?? 'a different one'}. Choose ${extra?.device ?? 'that device'} as the output in Settings → Audio, then restart the meeting.`;
  }
}

/**
 * Sibling of `formatPermissionMessage`: the i18n KEY for the banner title that
 * belongs with each message. Kept separate — rather than folded into that
 * helper's return type — because `formatPermissionMessage` must keep returning
 * a bare `string`; it is used as an Error message elsewhere in this file.
 *
 * A key, not a rendered string, so the renderer can call `t(titleKey)`. Titles
 * are localised today; moving them into main.ts as bare English would silently
 * drop them from i18n. Bodies remain English-only, as they already are.
 *
 * NOTE: this cannot be a flat `Record<PermissionReason, string>` —
 * `screen-recording-denied` carries three distinct titles (Windows, macOS dev,
 * macOS packaged), so it branches on exactly the same conditions as
 * `formatPermissionMessage`'s switch. Keep the two in lockstep: no title may
 * be a restatement of the first sentence of its body.
 */
// Banner text for a capture that gave up (2026-11-09). It used to end in
// "Last error: <raw exception>", English engine text in a live-call banner; the
// raw error is logged where it happens instead. Worded like the wake-restart
// messages, which already say what to do.
const SYSTEM_AUDIO_GAVE_UP_MESSAGE = 'System audio capture stopped and could not restart. End and restart the meeting to recover.';
const MIC_GAVE_UP_MESSAGE = 'Microphone capture stopped and could not restart. Close other apps using the mic, then restart the meeting.';

function permissionTitleKey(reason: PermissionReason): string {
  const isMac = process.platform === 'darwin';
  switch (reason) {
    case 'screen-recording-denied':
      if (!isMac) return 'System Audio Unavailable';
      if (!app.isPackaged) return 'Screen Recording Blocked (Dev Build)';
      return 'Screen Recording Blocked';
    case 'mac-screen-recording-restricted':
      if (!isMac) return permissionTitleKey('system-audio-stuck');
      return 'Screen Recording Restricted';
    case 'mac-screen-recording-revoked-rebuild':
      if (!isMac) return permissionTitleKey('system-audio-stuck');
      return 'Screen Recording Grant Expired';
    case 'mac-system-audio-recording-denied':
      if (!isMac) return permissionTitleKey('system-audio-stuck');
      return 'System Audio Recording Blocked';
    case 'mic-denied':
      return 'Microphone Blocked';
    case 'mic-zero-fill':
      return 'Microphone Is Silent';
    case 'mac-same-device-input-output':
      if (!isMac) return permissionTitleKey('system-audio-stuck');
      return 'Input and Output Are the Same Device';
    case 'system-audio-stuck':
      return 'No System Audio for 8s';
    case 'output-route-mismatch':
      return 'Meeting Audio on Another Device';
  }
}

/**
 * Dev-only: force the permission banner to render so it can be styled and
 * reviewed without actually revoking a TCC grant.
 *
 *   NATIVELY_DEV_FORCE_PERMISSION_BANNER=1        → screen-recording-denied
 *   NATIVELY_DEV_FORCE_PERMISSION_BANNER=mic-denied  → any PermissionReason
 *
 * Gated on `!app.isPackaged` exactly like isDevTccBypassEnabled(), so it can
 * never fire in a shipped build even if the variable is somehow set. Copy and
 * title come from the real formatPermissionMessage/permissionTitleKey pair
 * rather than a hardcoded string, so what you see while testing is what a
 * genuinely-denied user sees.
 *
 * Unlike the real emitters this is NOT darwin-gated: the banner also serves
 * Windows (`screen-recording-denied` has a non-mac branch), and forcing it
 * there is the only way to eyeball that copy on a Mac dev machine.
 */
const FORCEABLE_PERMISSION_REASONS: readonly PermissionReason[] = [
  'screen-recording-denied',
  'mac-screen-recording-restricted',
  'mac-screen-recording-revoked-rebuild',
  'mic-denied',
  'mic-zero-fill',
  'mac-same-device-input-output',
  'system-audio-stuck',
];

function maybeForceDevPermissionBanner(appState: AppState): void {
  const raw = process.env.NATIVELY_DEV_FORCE_PERMISSION_BANNER;
  if (!raw || app.isPackaged) return;

  const requested = raw === '1' ? 'screen-recording-denied' : raw;
  const reason = FORCEABLE_PERMISSION_REASONS.find((r) => r === requested);
  if (!reason) {
    console.warn(
      `[DevBanner] Unknown NATIVELY_DEV_FORCE_PERMISSION_BANNER=${raw}. Expected 1 or one of: ${FORCEABLE_PERMISSION_REASONS.join(', ')}`,
    );
    return;
  }

  // The renderer subscribes on mount; initializeApp can complete before the
  // overlay's listener is attached, so delay past first paint. Same 800ms the
  // startup TCC prompt uses for the same reason.
  setTimeout(() => {
    console.warn(`[DevBanner] Forcing permission banner: ${reason} (dev only)`);
    appState.sendSystemAudioPermissionDenied(
      formatPermissionMessage(reason, { device: 'MacBook Pro Speakers' }),
      permissionTitleKey(reason),
    );
  }, 1500);
}

/**
 * The dev-only TCC bypass hint. It used to sit inline in the overlay banner
 * body, where it consumed a line of a two-line budget and was addressed to the
 * wrong reader: a shell variable is only actionable in a terminal. Printed to
 * the console at the denial site instead.
 */
function logDevScreenTccBypassHint(): void {
  if (process.platform !== 'darwin' || app.isPackaged) return;
  console.log(
    '[TCC] Dev bypass available: set NATIVELY_DEV_BYPASS_SCREEN_TCC=1 to skip the Screen Recording check in dev builds.',
  );
}

console.log = (...args: any[]) => {
  logToFile('[LOG] ' + redactArgsForLog(args));
  try {
    originalLog.apply(console, args);
  } catch { }
};

console.warn = (...args: any[]) => {
  logToFile('[WARN] ' + redactArgsForLog(args));
  try {
    originalWarn.apply(console, args);
  } catch { }
};

console.error = (...args: any[]) => {
  logToFile('[ERROR] ' + redactArgsForLog(args));
  try {
    originalError.apply(console, args);
  } catch { }
};

import { initializeIpcHandlers, triggerLicenceRecheck } from "./ipcHandlers"
import { WindowHelper } from "./WindowHelper"
import { SettingsWindowHelper } from "./SettingsWindowHelper"
import { ModelSelectorWindowHelper } from "./ModelSelectorWindowHelper"
import { NotesWindowHelper } from "./NotesWindowHelper"
import { LiveNotesSession } from "./services/meeting/liveNotesSession"
import { CropperWindowHelper } from "./CropperWindowHelper"
import { OverlayCompanions } from "./utils/overlayCompanions"
import { ScreenshotHelper } from "./ScreenshotHelper"
import { pngOf } from "./screenSources"
import { getImageOptimizer } from "./services/screen/ImageOptimizer"
import { removeLeftoverAttachedCopies } from "./utils/leftoverPictures"
import { KeybindManager } from "./services/KeybindManager"
import { clickThroughExitLive } from "./utils/clickThroughExit"
import { ProcessingHelper } from "./ProcessingHelper"

import { IntelligenceManager } from "./IntelligenceManager"
import { SystemAudioCapture } from "./audio/SystemAudioCapture"
import { MicrophoneCapture } from "./audio/MicrophoneCapture"
import { AudioDevices, type AudioDevice } from "./audio/AudioDevices"
import { isBuiltInMicrophoneName } from './audio/builtInMicrophone'
import { isInternalCaptureDevice, isOutputDeviceGone, resolveRequestedInputDevice } from "./audio/audioDeviceSelection.mjs"
import { loadNativeModule, nativeModuleFile } from "./audio/nativeModuleLoader"
import { pickActiveWindow, activeWindowCaptureArea } from "./activeWindowCapture"
import { GoogleSTT } from "./audio/GoogleSTT"
import { MissingKeySTT } from "./audio/MissingKeySTT"
import { MicEchoGuard } from "./audio/micEchoGuard"
import { RestSTT } from "./audio/RestSTT"
import { DeepgramStreamingSTT } from "./audio/DeepgramStreamingSTT"
import { isIntelligenceFlagEnabled } from "./intelligence/intelligenceFlags"
import { canDiarize, shouldDiarize, withVoiceEpoch } from "./audio/sttDiarization"
// Auto Answer lives in the private premium submodule; without it this is an inert stand-in
// and Auto Answer is unavailable (electron/premium/autoAnswer.ts).
import { loadAutoAnswerPremium, type AutoAnswerAccess, type AutoAnswerDecider, type AutoAnswerModelInstaller, type AutoAnswerSavingsLedger, type TrainingUploader } from "./premium/autoAnswer"
import { currentWhisperGlossaryPrompt, nameTerms, setSttContextTerms, setSttDictionaryTerms } from "./audio/sttContextTerms"
import { getUserDictionary } from "./audio/userDictionary"
import { LOCAL_STT_PROVIDERS, REPLAY_CAPABLE_PROVIDERS, SAYS_WHEN_OPEN, SttGapRecoveryCoordinator, recoveredLineMayBeAnswered, type CutOffLine, type RecoveredSegment, type SttSource } from "./audio/sttGapRecovery"
import { SttFailover, failoverNotice, type FailoverCause, type FailoverStatus } from "./audio/sttFailover"
import { waitForPendingWork } from "./audio/sttTailTiming"
import { createMeetingAudio } from "./audio/meetingAudio"
import { createResourceUsage } from "./services/telemetry/appHealth"
import type { SttReopen } from "./audio/sttReopen"
import { rendererCaptureFallbackHere } from "./audio/fallback/fallbackPolicy"
import { speechCodeToSend, speechProviderToSend } from "./services/telemetry/userRunAi.mjs"
import { errorFields } from "./services/telemetry/scrubCore.mjs"
import { resolveAutoAnswerThresholds } from "./context-intelligence/policies/mode-policy-registry"
import type { SpeechEdge } from "./audio/speechEdge"
import { SonioxStreamingSTT } from "./audio/SonioxStreamingSTT"
import { QwenRealtimeSTT } from "./audio/QwenRealtimeSTT"
import { ElevenLabsStreamingSTT } from "./audio/ElevenLabsStreamingSTT"
import { OpenAIStreamingSTT } from "./audio/OpenAIStreamingSTT"
import { NativelyProSTT } from "./audio/NativelyProSTT"
import { sttCredentialSignature, hasStaleSttProvider } from "./audio/sttCredentialSignature"
import { NvidiaNimStreamingSTT } from "./audio/NvidiaNimStreamingSTT"
import { AppleSpeechSTT } from "./audio/AppleSpeechSTT"
import { punctuationSourceFor } from "./llm/punctuationProvenance"
import { configureVisionCapabilityStore } from "./llm/visionCapabilityStore"
import { ThemeManager } from "./ThemeManager"
import { RAGManager } from "./rag/RAGManager"
import { DatabaseManager } from "./db/DatabaseManager"
import { observeMeetingDeletes } from "./db/meetingDeleteObservers"
import { isSpokenSavedLine } from "./intelligence/savedTranscriptOrigin"
import { buildSummaryTextForSearch } from "./rag/summaryTextForSearch"

/** Unified type for all STT providers with optional extended capabilities */
type STTProvider = (GoogleSTT | RestSTT | DeepgramStreamingSTT | SonioxStreamingSTT | QwenRealtimeSTT | ElevenLabsStreamingSTT | OpenAIStreamingSTT | NativelyProSTT | NvidiaNimStreamingSTT | AppleSpeechSTT) & {
  /** Local models return whether a trailing final is now in flight; cloud providers return void. */
  finalize?: () => void | boolean;
  setAudioChannelCount?: (count: number) => void;
  notifySpeechEnded?: () => void;
  /** RestSTT: upload a held speech end now (issue #698). */
  releaseHeldSpeech?: () => void;
};

type ScreenshotWindowMode = 'launcher' | 'overlay';

/** Payload for stt-status IPC events broadcast from main to renderer */
interface SttStatusPayload {
  // 'awaiting-audio' (B2) is the post-meeting-start / pre-verified-audio state:
  // STT WS may be connected but no isFinal transcript has arrived yet, so we
  // cannot honestly claim 'connected' in the UI. Renderers should display this
  // as a neutral "Listening for audio…" indicator, NOT green/active.
  state: 'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing';
  provider: string;
  error?: string;
  channel: 'user' | 'interviewer';
  reconnectAttempts?: number;
  /** A stand-in carries the channel while `provider` is down (audio/sttFailover.ts). */
  fallback?: { provider: string; notice: string };
  /**
   * A local model is slower than speech (LocalWhisperSTT 'local_stt_behind'):
   * text still comes, later and later. Not a state change; the overlay shows
   * its own "choose a lighter model" notice once per meeting.
   */
  behind?: true;
}

export interface LocalWhisperRecoveryNotice {
  recovered: true;
  badModelId: string;
  fallbackModelId: string;
  message: string;
}

/** Family-keyed recovery notice for the generalized ONNX load sentinel.
 *  Each `family` corresponds to one of the local model consumers wired to
 *  `electron/utils/onnxLoadSentinel.ts`. Renderer pulls via the
 *  `onnx-get-recovery-notice` IPC, one-shot drained through AppState. */
export type OnnxRecoveryFamily = 'whisper' | 'intent' | 'embeddings' | 'reranker';
export interface OnnxRecoveryNotice {
  family: OnnxRecoveryFamily;
  badModelId: string;
  message: string;
}

type ScreenshotCaptureKind = 'full' | 'selective';

interface ScreenshotCaptureSession {
  captureKind: ScreenshotCaptureKind;
  wasMainWindowVisible: boolean;
  windowMode: ScreenshotWindowMode;
  wasSettingsVisible: boolean;
  wasModelSelectorVisible: boolean;
  /** The notes window: hidden for the capture like the other Natively windows, back without focus after. */
  wasNotesVisible: boolean;
  overlayBounds: Electron.Rectangle | null;
  overlayDisplayId: number | null;
  restoreWithoutFocus: boolean;
  /** The windows are back already (Windows: once the picture is in memory). */
  restored?: boolean;
  // Stealth typing is torn down on the way into a capture: hideWindowsForScreenshot
  // -> hideMainWindow() -> WindowHelper.stopStealthTyping(). Only the WINDOW was
  // ever restored, so the overlay came back looking identical with the hook gone
  // and the user's next keystrokes went to the foreground meeting app. Record the
  // window it typed into (overlay or notes, null when off) here so
  // restoreWindowsAfterScreenshot can put it back there.
  stealthTypingTarget: StealthTypingTarget | null;
}

// Premium: Knowledge modules loaded conditionally
let KnowledgeOrchestratorClass: any = null;
let KnowledgeDatabaseManagerClass: any = null;
// Phase 1: shared comp-evidence detector for transcript-aware intent routing.
let textHasCompEvidence: ((text: string) => boolean) | null = null;
try {
    KnowledgeOrchestratorClass = require('../premium/electron/knowledge/KnowledgeOrchestrator').KnowledgeOrchestrator;
    KnowledgeDatabaseManagerClass = require('../premium/electron/knowledge/KnowledgeDatabaseManager').KnowledgeDatabaseManager;
    textHasCompEvidence = require('../premium/electron/knowledge/NegotiationConversationTracker').textHasCompEvidence;
} catch {
    console.log('[Main] Knowledge modules not available — profile intelligence disabled.');
    // F-ACC-14: tell the answer path this build has no Profile Intelligence.
    try { require('./premium/featureGate').markPremiumAbsent(); } catch { /* gate unavailable */ }
}

import { CredentialsManager } from "./services/CredentialsManager"
import { SettingsManager } from "./services/SettingsManager"
import type { StealthTypingTarget } from "./services/StealthKeyboardManager"
import { parseScreenshotDisplayPreference, resolveScreenshotDisplay } from "./screenshotDisplay"
import { buildTelemetrySinks } from "./services/telemetry/telemetrySinks"
import { asUser, tellClickThrough, tellRendererGone, tellSettingChange, watchDisplays, watchRendererProcess } from "./services/telemetry/settingsWindowsShortcuts"
import { PhoneMirrorService, shouldStartPhoneMirrorOnBoot } from "./services/PhoneMirrorService"
import { createPhoneVisibilityController } from "./services/phoneVisibility"
import { PHONE_IMAGE_PREFIX } from "./utils/phoneImage"
import {
  imageExtFromBytes,
  imageExtFromPath,
  OVERLAY_ATTACH_IMAGE_MAX_BYTES,
  OVERLAY_DROP_IMAGE_PREFIX,
  OVERLAY_PASTE_IMAGE_PREFIX,
} from "./utils/overlayImageAttach"
import { renderPhoneAnswer } from "./services/phoneMirrorMarkdown"
import { wireLiveAnswersToPhone } from "./services/phoneMirrorLiveAnswers"
import { describeFormulaImage, describePageCaptureFallback, describeDoubleCaptureFailure, describeUnreadableFormulas, PAGE_CAPTURE_FALLBACK_CHANNEL, PAGE_CAPTURE_STARTED_CHANNEL } from "./services/pageCaptureFallback"
import { AUTO_FORMULA_IMAGE_MAX_AGE_MS, FormulaScreenshotHandoff, markMissingFormulas, type FormulaShot } from "./services/formulaScreenshotHandoff"
import { setVerboseLoggingFlag } from "./verboseLog"
import { setCohereSharedWorkerChoice } from "./audio/whisper/cohere/sharedWorker"
import { ReleaseNotesManager } from "./update/ReleaseNotesManager"
import { OllamaManager } from './services/OllamaManager'
import { linkSessionToCalendar, cancelSessionCalendarLink } from './services/calendar/SessionCalendarLinker'
import { configureAssistService, getAssistService } from './services/assist/AssistService'
import { liveHelperDisplayKind, type LiveHelperAction } from './llm/liveHelpers'
import { autoAnswerDraftsAhead, autoAnswerStartsAtVerdict } from './llm/draftAheadGuard'
import { AutoAnswerModelAutoInstall, removedByUserNow } from './services/autoAnswerModelAutoInstall'
import { buildUserIdentity } from './services/assist/assistPeople'
import { notesMayUseModel } from './services/assist/assistPrivacy'
import { showLauncherForReminderDraft } from './services/assist/reminderDraftWindow'
import { wireExtensionMeetingTabs } from './services/meetingDetection/extensionMeetingTabs'
import { DesktopCallSpeakers, type DesktopCallReport } from './services/meetingDetection/desktopCallSpeakers'
import { meetingMuteSync, muteSourceName, type MuteSource } from './services/meeting/MeetingMuteSync'
import { TranscriptionPause, AudioLevelMeter, level as audioLevel } from './services/meeting/transcriptionPause'
import { ScreenShareContext } from './services/meeting/ScreenShareContext'
import { captureShareFrame, clearScreenShareFrames } from './services/meeting/screenShareCapture'
import { SHORTCUT_TOUR_ACTIONS } from './services/shortcutTourActions'
import { wireMeetingDetection, registerMeetingDetection, electronNotify, closeDetectedNotification, type MeetingStartRequest } from './services/meetingDetection/wireMeetingDetection'
import { createMeetingAutoStop, inactivityMinutes, registerQuitFlush, type MeetingAutoStop } from './services/meeting/wireMeetingAutoStop'
import { createStillListeningToast } from './services/meeting/stillListeningToast'
import { liveMeetings } from './services/meetingDetection/liveMeetings'
import { shareMicUsers, withSharedMicUsers } from './services/meetingDetection/sharedMicUsers'
/** The Zoom / Teams window reader's place in liveMeetings (its meeting, once the window names it). */
const DESKTOP_CALL_LIVE_SOURCE = Symbol('desktop-call-window')
import { ProviderStatusRegistry } from './services/ProviderStatusRegistry'
import { decideToggle, decideDockTransition } from './services/toggleStateReducer'
import { nativePromptsBlocked } from './services/stealthPromptGate'
import { createForeignWindowCaptureGuard, wrapAsyncDialogs, type ForeignWindowCaptureGuard } from './services/foreignWindowCaptureGuard'
import { createPresentationMirrorGuard, type PresentationMirrorGuard } from './services/presentationMirrorGuard'
import { createMirrorShowGate, type GateableWindow } from './services/mirrorShowGate'
import { NativeOomTrace } from './utils/NativeOomTrace'
import { setStealthHookAvailabilityProvider, setNoActivateClickDelivery } from './utils/windowsFocusPolicy'
import { hasLiveRenderer } from './utils/rendererLiveness'
import { DEFAULT_MEETING_SURFACE, planMeetingStart, planMeetingResume, planNotesClosed, type MeetingSurface } from './utils/meetingSurface'
import { resumeMetadata, resumedChatFrom, type ResumeBase } from './services/meeting/meetingResume'
import { isDefaultMeetingTitle } from './MeetingPersistence'
import {
  shouldPromoteToRegularAtStartup,
  dockMustStayHidden,
  planDisguiseTitleWrites,
  DOCK_ENFORCE_INTERVAL_MS,
  DOCK_ENFORCE_MAX_ATTEMPTS,
  DOCK_ENFORCE_STARTUP_MAX_ATTEMPTS,
} from './utils/macDockPolicy'
import { disguiseAppName } from './utils/disguiseAppName'
import { disguiseIconRelativePath, shouldSetMacDockIcon } from './utils/disguiseIcon'
import { createPageTitleGuard } from './utils/windowTitleGuard'
import { createStealthProtectionLoop } from './utils/stealthProtection'
import { resolveTrayIcon } from './utils/trayIcon'
import { appUserModelIdForDisguise, setOpenAtLogin } from './utils/windowsTaskbarPolicy'
import { decideOpenAtLoginDefault } from './utils/openAtLoginDefault'
import { shouldOpenExternally, isSameDocumentNavigation } from './utils/windowOpenPolicy'
import { ensureNativeModuleAbi } from './utils/nativeModuleGuard'
import { createSecondInstanceGate } from './utils/secondInstanceGate'
import { markMainHandlerReady, markStartupComplete, showStartupFailureNotice } from './utils/startupFailureNotice'
import { getPackMeetingClock } from './services/packs/packClockWiring'
import { applyGuideEvent, guideScreenshotTaken } from './services/firstRunGuideStore'

// Opt-in only: this trace writes allowlisted process metadata and IPC byte estimates
// for a copied-profile native OOM investigation. It is inert unless explicitly enabled.
const nativeOomTrace = new NativeOomTrace()

// Valid disguise modes. The persisted setting is untyped on disk and historical
// builds wrote values that are no longer part of the union (e.g. 'service'),
// which then match NO case in _applyDisguise() — leaving the dock app with no
// icon/name set (the "Disguise icon not found:" empty-path warning) while the
// window falls back to the terminal icon. That identity mismatch reads as an
// extra/duplicate dock tile. Coerce any out-of-union value to 'none' on load
// and at the runtime entry point so app, dock, and window always agree.
type DisguiseMode = 'terminal' | 'settings' | 'activity' | 'none'
const VALID_DISGUISE_MODES: readonly DisguiseMode[] = ['terminal', 'settings', 'activity', 'none'] as const
function normalizeDisguiseMode(value: unknown): DisguiseMode {
  return (VALID_DISGUISE_MODES as readonly string[]).includes(value as string)
    ? (value as DisguiseMode)
    : 'none'
}

// The real dependencies for buildTelemetrySinks(): the app version and the
// SettingsManager accessors for the persisted telemetry install id. Shared by
// the startup config site and the runtime setUndetectable() toggle so both
// rebuild the sink list identically. The settings store is typed with
// `keyof AppSettings`; the install id is read/written through a string-keyed
// view (same cast the original inline code used).
function telemetrySinkDeps() {
  const sm = SettingsManager.getInstance() as unknown as {
    get: (key: string) => unknown;
    set: (key: string, value: unknown) => void;
  };
  return {
    getVersion: () => app.getVersion(),
    getSetting: (key: string) => sm.get(key),
    setSetting: (key: string, value: unknown) => sm.set(key, value),
    // Installed copies send to our own server (desktopRelay.ts), which forwards with its keys.
    relay: require('./services/telemetry/desktopRelay').desktopRelayEnabled(),
  };
}

interface SttRebuildOptions {
  /**
   * Nobody asked for it (a trial starts or ends, a pack is used up): it must not
   * open the microphone in a meeting kept without audio (Ambient AI Chat).
   */
  keepWithoutAudio?: boolean;
}

/** Which capture channels actually started (F-105 per-channel isolation).
 *  Named rather than inline so tooling that extracts method bodies by
 *  brace-matching the signature is not confused by an inline object type. */
interface CaptureChannelStartResult {
  mic: boolean;
  system: boolean;
}

/** One answer for the call detection, the auto stop and the desktop call names. */
const sharedMicUsers = shareMicUsers(() => loadNativeModule()?.getMicUsers?.() ?? null);

export class AppState {
  private static instance: AppState | null = null
  private static constructing = false

  private windowHelper: WindowHelper
  public settingsWindowHelper: SettingsWindowHelper
  public modelSelectorWindowHelper: ModelSelectorWindowHelper
  public cropperWindowHelper: CropperWindowHelper
  /** Creates the picker, quick settings and cropper when the overlay first comes up. */
  public readonly overlayCompanions = new OverlayCompanions({
    popups: [
      () => this.windowHelper.smallWindows.open(this.modelSelectorWindowHelper.ahead()),
      () => this.windowHelper.smallWindows.open(this.settingsWindowHelper.ahead()),
    ],
    cropper: () => {
      if (process.platform === 'win32' || process.platform === 'darwin') this.windowHelper.smallWindows.open(this.cropperWindowHelper.ahead());
    },
    quitting: () => this._isQuitting,
  })
  // The notes window (`?window=notes`) and the text typed in it for the
  // running meeting (2026-10-15; services/meeting/liveNotesSession.ts).
  public notesWindowHelper: NotesWindowHelper
  private liveNotes: LiveNotesSession
  private screenshotHelper: ScreenshotHelper
  public processingHelper: ProcessingHelper

  private intelligenceManager: IntelligenceManager
  private themeManager: ThemeManager
  private ragManager: RAGManager | null = null
  private modeReferenceRetryPromise: Promise<void> | null = null
  private stabilityHeartbeatTimer: NodeJS.Timeout | null = null
  // Diagnostic-only, independently paced native-memory sampler. Normal product
  // heartbeats remain at 30 seconds; this exists only for a short-lived OOM run.
  private nativeOomTraceTimer: NodeJS.Timeout | null = null
  private knowledgeOrchestrator: any = null

  public recordNativeOomTrace(event: string, data: Record<string, unknown> = {}): void {
    nativeOomTrace.record(event, data)
  }

  public recordNativeOomOutboundIpc(webContentsId: number, channel: string, args: unknown[]): void {
    nativeOomTrace.recordOutboundIpc(webContentsId, channel, args)
  }

  public armNativeOomContentTrace(launcherPid: number): void {
    nativeOomTrace.armContentTrace(launcherPid)
  }

  public stopNativeOomContentTrace(reason: string): void {
    void nativeOomTrace.stopContentTrace(reason)
  }

  private tray: Tray | null = null
  private updateAvailable: boolean = false
  /** An updater check is running: its error is update_check 'error' (a download error is not). */
  private updateChecking: boolean = false
  private updateDownloadState: 'idle' | 'available' | 'downloading' | 'downloaded' = 'idle'
  private updateDownloadPromise: Promise<unknown> | null = null
  // Last `total` from download-progress; smaller than the file when the download was differential.
  private lastUpdateProgressTotal: number | null = null
  private downloadedUpdateInfo: any = null
  private disguiseMode: 'terminal' | 'settings' | 'activity' | 'none' = 'none'

  // View management
  private view: "queue" | "solutions" = "queue"
  private isUndetectable: boolean = false
  // macOS "Hide Dock icon" (issue #786): hides only the Dock tile, not the
  // menu-bar icon, and changes nothing else Undetectable mode does.
  private hideDockIcon: boolean = false

  private problemInfo: {
    problem_statement: string
    input_format: Record<string, any>
    output_format: Record<string, any>
    constraints: Array<Record<string, any>>
    test_cases: Array<Record<string, any>>
  } | null = null // Allow null

  private hasDebugged: boolean = false
  private isMeetingActive: boolean = false; // Guard for session state leaks
  private legacyCopyUpgrader: import('./audio/whisper/legacyCopyUpgrade').LegacyCopyUpgrader | null = null;
  /**
   * Set by initializeIpcHandlers. A meeting that starts with no AI to answer it
   * starts the free trial by itself (src/lib/trial/autoTrial.mjs). Returns at
   * once; `autoTrialSettled` says whether a start is still in flight.
   */
  public autoStartTrialForMeeting: (() => void) | null = null;
  public autoTrialSettled: (() => boolean) | null = null;
  private _meetingGeneration = 0;
  // Reads who speaks in a Zoom / Teams desktop call while a meeting runs
  // (services/meetingDetection/desktopCallSpeakers.ts). One per meeting.
  private desktopCallSpeakers: DesktopCallSpeakers | null = null;
  // Snapshot shared screens (services/meeting/ScreenShareContext.ts). One per meeting.
  private screenShareContext: ScreenShareContext | null = null;
  // The overlay's "Muted in Zoom" pill follows the meeting app's mute
  // (services/meeting/MeetingMuteSync.ts; the mic path reads it in wireMicCapture).
  private readonly _meetingMuteListener = meetingMuteSync.onChange((state) => {
    try {
      this.sendToWindow(this.getWindowHelper().getOverlayWindow(), 'meeting-mute-changed', { muted: state.muted, app: muteSourceName(state.app) });
    } catch { /* the overlay may not exist yet */ }
    console.log(`[Main] Meeting app mute: ${state.muted ? `muted in ${muteSourceName(state.app)}; the mic channel carries silence` : 'live'}`);
  });
  // Pause transcription from the notepad (services/meeting/transcriptionPause.ts):
  // both capture paths below send silence while paused. Reset by every meeting start and end.
  private readonly transcriptionPause = new TranscriptionPause();
  private readonly _transcriptionPauseListener = this.transcriptionPause.onChange((paused) => {
    try { this.meetingAutoStop.setPaused(paused); } catch { /* auto-stop never blocks a pause */ }
    this.sendToMeetingSurfaces('meeting-transcription-paused', { paused });
    console.log(`[Main] Transcription ${paused ? 'paused: both channels carry silence' : 'resumed'}`);
  });
  // The notepad's listening bars: the louder channel's level, only while that window is open.
  private readonly audioLevelMeter = new AudioLevelMeter((value) => {
    if (!this.notesWindowHelper?.isVisible()) return;
    this.sendToWindow(this.notesWindowHelper.getWindow(), 'meeting-audio-level', value);
  });
  // What each meeting says about its sound: meeting_audio, and the events of its
  // captures and speech connections (audio/meetingAudio.ts). It only listens:
  // none of its methods throws, returns anything or changes the audio.
  private readonly meetingAudio = createMeetingAudio({
    fallback: (() => {
      const native = loadNativeModule();
      return { mic: rendererCaptureFallbackHere(!!native?.MicrophoneCapture), system: rendererCaptureFallbackHere(!!native?.SystemAudioCapture) };
    })(),
    ownSpeechServer: () => this.usesOwnSpeechServer(),
    countDevices: async () => {
      const real = (devices: Array<{ id: string }>) => devices.filter((d) => d.id !== 'default').length;
      const inputs = await AudioDevices.list('input');
      const outputs = await AudioDevices.list('output');
      // The speaker may be another kind of device now; its name is read here anyway.
      this.noteSpeakerDevice(this.systemAudioCapture, outputs);
      return { inputs: real(inputs), outputs: real(outputs) };
    },
  });
  // The app's memory and CPU, per meeting and per run (telemetry/resourceCore.mjs):
  // fed by the stability heartbeat's own getAppMetrics() reading, no timer of its own.
  private readonly resourceUsage = createResourceUsage();
  /** The user typed an address for OpenAI's speech: a server of their own. */
  private usesOwnSpeechServer(): boolean {
    return !!require('./services/CredentialsManager').CredentialsManager.getInstance().getOpenAiSttBaseUrl();
  }
  /**
   * The app quits: a meeting still running sends its meeting_audio and its
   * resource_summary now, and the run its resource_summary, to be saved with
   * the events not sent yet. Nothing is measured here, so the quit waits for nothing.
   */
  public endMeetingAudioForQuit(): void {
    this.meetingAudio.end();
    try { this.resourceUsage.runEnded(); } catch { /* never in the way of the exit */ }
    try { KeybindManager.getInstance().writeNow(); } catch { /* never in the way of the exit */ }
  }
  /** The process ends without a before-quit (restart-app, Windows ending the session): the same, and what is still queued is saved here. */
  public saveMeetingAudioForExit(): void {
    this.endMeetingAudioForQuit();
    try { require('./services/telemetry/desktopRelay').stopAndSaveDesktopRelaySync(); } catch { /* never in the way of the exit */ }
  }
  // Serializes start/stop so two transitions can never interleave. This is the
  // ONLY mutual-exclusion layer: _meetingGeneration, the _audioInitPromise
  // abort-and-await and _pendingTeardown each guard a hazard INSIDE a
  // transition, not between two of them.
  private readonly _meetingLifecycle = new MeetingLifecycleQueue(
    (state) => this.logMeetingLifecycleState(state),
  );
  private _audioInitPromise: Promise<void> | null = null;
  // AbortController handle for the in-flight startMeeting() audio init, so endMeeting()
  // can cancel it (signal.aborted short-circuits the init's isCurrentMeeting() guards)
  // and await its completion before tearing down captures — preventing a fresh capture
  // from being constructed/started AFTER teardown (dangling native handle / HAL freeze).
  private _audioInitController: AbortController | null = null;
  // Re-entry guard for endMeeting(): set true across the early `await _audioInitPromise`
  // (which yields the event loop before `_pendingTeardown` exists), so a second Stop
  // click during that window can't double-run the teardown and truncate trailing finals.
  private _endMeetingInFlight = false;
  // True between Stop click and the end of STT drain. The transcript handler
  // (and only the transcript handler) treats `isMeetingActive || _isDraining`
  // as "accept trailing finals" — every other call site looks at
  // `isMeetingActive` alone, which flips to false synchronously on Stop so the
  // launcher's "Meeting ongoing" pill switches back to "Start Natively" the
  // instant the user clicks Stop, with no 250 ms green-→-blue stutter.
  private _isDraining: boolean = false;
  // Tracks remembered output device so reconfigureAudio can no-op when nothing changed.
  // Mirrors the existing _lastRequestedInputDeviceId for the input side.
  private _lastRequestedOutputDeviceId: string | undefined = undefined;
  // Promise representing in-flight endMeeting background teardown (STT.stop +
  // intelligenceManager.stopMeeting + RAG cleanup). startMeeting() awaits this
  // before booting a new session so the shared STT instances are not torn down
  // mid-meeting by a stale teardown task.
  private _pendingTeardown: Promise<void> | null = null;
  // First-launch shortcut tour (src/components/onboarding/ShortcutTour.tsx).
  // While it is up, the shortcuts it teaches are practice presses: they go to
  // the tour's renderer instead of hiding the launcher it is drawn in or taking
  // a real screenshot. Cleared the moment that renderer reloads or goes away,
  // so a crashed tour can never leave the real shortcuts disabled.
  private shortcutTourContents: Electron.WebContents | null = null;
  // Phone mirror Show / Hide (#667): see setVisibilityFromPhone.
  private phoneVisibility: ReturnType<typeof createPhoneVisibilityController> | null = null;
  private detachShortcutTour: (() => void) | null = null;

  public setShortcutTour(active: boolean, contents: Electron.WebContents): void {
    if (!active) {
      if (this.shortcutTourContents === contents) this.clearShortcutTour();
      return;
    }
    this.clearShortcutTour();
    this.shortcutTourContents = contents;
    const clear = () => {
      if (this.shortcutTourContents === contents) this.clearShortcutTour();
    };
    contents.on('did-start-loading', clear);
    contents.on('destroyed', clear);
    contents.on('render-process-gone', clear);
    // Removed with the routing, so re-arming (the tour re-subscribes when its
    // bindings load) never stacks listeners on the same WebContents.
    this.detachShortcutTour = () => {
      contents.removeListener('did-start-loading', clear);
      contents.removeListener('destroyed', clear);
      contents.removeListener('render-process-gone', clear);
    };
  }

  private clearShortcutTour(): void {
    this.shortcutTourContents = null;
    const detach = this.detachShortcutTour;
    this.detachShortcutTour = null;
    detach?.();
  }

  // Tracks meeting IDs currently being processed by processCompletedMeetingForRAG.
  // Without this guard, a rapid stop→start→stop cycle could enqueue the same
  // meeting for RAG twice (e.g. recovery retry + normal completion), duplicating
  // embedding work, slowing the meeting-end perceived latency, and racing the
  // SQLite INSERT OR IGNORE that protects against duplicates.
  private _ragProcessingInFlight: Set<string> = new Set();
  private _isQuitting: boolean = false;
  private _verboseLogging: boolean = false;
  // NOTE: what contextDebugLevel was before verbose logging raised it lives in
  // SettingsManager ('contextDebugLevelBeforeVerbose'), NOT in a field here.
  // An in-memory field is null again after a restart, so
  // ON -> quit -> relaunch -> OFF would skip the restore branch and pin
  // contextDebugLevel at 'verbose' forever — exactly the flattening of the
  // user's Intelligence-settings choice this exists to prevent.
  private _ambientChatEnabled: boolean = false;
  /**
   * The running meeting started without audio capture because Ambient AI Chat
   * was on, and nothing has started a capture since. Per meeting: the setting
   * itself can change mid-meeting, and a speech-engine change in Settings ›
   * Audio rebuilds and starts the pipeline anyway (startCaptureChannels clears
   * this). The overlay draws its "Not listening" notice from it
   * (meeting-audio-capture event, meeting:get-audio-capture).
   */
  private _meetingWithoutAudio: boolean = false;
  private _autoAnswerEnabled: boolean = false;
  // Tracks whether STT sample-rate has been applied for the current capture
  // session. Reset on every reconfigureAudio / new pipeline build so the next
  // first-chunk handler reads the freshly-detected native rate.
  private _sysSttRateApplied: boolean = false;
  private _micSttRateApplied: boolean = false;
  // Per-speaker throttle for the display-only `native-audio-transcript` IPC.
  // Finals are sent immediately; partials coalesce to latest-wins within
  // PARTIAL_TRANSCRIPT_THROTTLE_MS so a fast STT (e.g. OpenAI per-delta partials)
  // can't flood both windows with near-per-token IPC during a long meeting
  // (audit finding #7). The answer path (intelligenceManager.handleTranscript /
  // RAG feed) runs BEFORE this send and is unaffected — this only paces the
  // renderer's rolling transcript bar, which renders the latest preview anyway.
  private static readonly PARTIAL_TRANSCRIPT_THROTTLE_MS = 100;
  private _transcriptPartialThrottle = new Map<string, {
    timer: ReturnType<typeof setTimeout> | null;
    pending: { speaker: string; text: string; timestamp: number; final: boolean; confidence: number } | null;
  }>();
  private _disguiseTimers: NodeJS.Timeout[] = []; // Track forceUpdate timeouts
  private _dockDebounceTimer: NodeJS.Timeout | null = null; // Debounce dock state changes
  private _dockReassertTimers: NodeJS.Timeout[] = []; // Self-verifying dock-enforcement retry timers
  private _macDockIconOverridden = false; // app.dock.setIcon() has replaced the bundle icon (see utils/disguiseIcon.ts)
  private _ollamaBootstrapPromise: Promise<void> | null = null;
  private screenshotCaptureInProgress: boolean = false;
  /** From the hide for a picture until the windows are back: on Windows that is before it is saved. */
  private screenshotWindowsAway: boolean = false;
  private localWhisperRecoveryNotice: LocalWhisperRecoveryNotice | null = null;
  // Family-keyed stash for the generalized ONNX load-sentinel recovery
  // notices (intent / embeddings / reranker). Whisper keeps its dedicated
  // channel for backward-compat with the shipped renderer banner.
  private onnxRecoveryNotices: Partial<Record<OnnxRecoveryFamily, OnnxRecoveryNotice>> = {};


  // Processing events
  public readonly PROCESSING_EVENTS = {
    //global states
    UNAUTHORIZED: "procesing-unauthorized",
    NO_SCREENSHOTS: "processing-no-screenshots",

    //states for generating the initial solution
    INITIAL_START: "initial-start",
    PROBLEM_EXTRACTED: "problem-extracted",
    SOLUTION_SUCCESS: "solution-success",
    INITIAL_SOLUTION_ERROR: "solution-error",

    //states for processing the debugging
    DEBUG_START: "debug-start",
    DEBUG_SUCCESS: "debug-success",
    DEBUG_ERROR: "debug-error"
  } as const

  constructor() {
    // 1. Load boot-critical settings first (used by WindowHelpers)
    const settingsManager = SettingsManager.getInstance();
    this.isUndetectable = settingsManager.get('isUndetectable') ?? false;
    this.hideDockIcon = settingsManager.get('hideDockIcon') === true;
    this.disguiseMode = normalizeDisguiseMode(settingsManager.get('disguiseMode'));
    // Default OFF: ON means full content capture (transcripts, questions,
    // answers in plaintext), which must be opt-in. Crash breadcrumbs do not
    // depend on this flag — the console patch and logToFile() are
    // unconditional. See verboseLog.ts.
    this._verboseLogging = settingsManager.get('verboseLogging') ?? false;
    setVerboseLoggingFlag(this._verboseLogging);
    // Before any local speech channel is built or warmed: both read it once,
    // when they are created (Settings > Audio > Local Models).
    setCohereSharedWorkerChoice(settingsManager.get('localCohereSharedWorker'));
    // The user's name for answer code that must not load this file (services/userNameSource.ts).
    try { (require('./services/userNameSource') as typeof import('./services/userNameSource')).setUserNameSource(() => this.currentUserName()); } catch { /* answers then compose without it */ }
    this._ambientChatEnabled = settingsManager.get('ambientChatEnabled') ?? false;
    this._autoAnswerEnabled = settingsManager.get('autoAnswerEnabled') ?? false;
    // Send any shared Auto Answer meeting left over from an earlier run (quit
    // or offline at meeting end). A minute in, off the start-up path.
    setTimeout(() => { try { this.trainingUploader().start(); } catch { /* sharing is never a blocker */ } }, 60_000);
    // The Auto Answer model, in the background, for a paid user or a free sharer, never during a
    // trial (Evin 2026-12-13, autoAnswerModelEligibility): soon after start-up, so it is ready by
    // the first meeting after the trial or a purchase. No UI; a meeting cancels it.
    this.scheduleAutoAnswerModelInstall('launch', 15_000);
    // A model folder an earlier run could not delete (Windows held it open) goes now, before any meeting loads it.
    setTimeout(() => { try { this.deciderInstaller().pruneStale?.(); } catch { /* best effort */ } }, 10_000);
    // A trial already running (an update, a restart): Auto Answer on unless the user chose.
    setTimeout(() => { this.standDownTrialAutoAnswer('launch'); this.maybeTurnOnAutoAnswerForTrial('launch'); }, 3_000);
    console.log('[AutoAnswer] engine=simple (stoppage + judge)');
    console.log(`[AppState] Initialized with isUndetectable=${this.isUndetectable}, disguiseMode=${this.disguiseMode}, verboseLogging=${this._verboseLogging}, ambientChatEnabled=${this._ambientChatEnabled}, autoAnswerEnabled=${this._autoAnswerEnabled}`);

    // Context Intelligence debug logging (Developer settings). Bind the level
    // reader + log directory once; precedence (env > setting) and the
    // production content-mode rejection live in debug-config itself. The log
    // directory is the platform application-log dir (~/Library/Logs/<app> on
    // macOS) — spec'd location, kept out of userData so "clear logs" can never
    // touch app data.
    try {
      const { bindContextDebugConfig, describeContextDebugConfig } = require('./context-intelligence/debug/debug-config');
      const { bindContextDebugLogDirectory } = require('./context-intelligence/debug/jsonl-writer');
      bindContextDebugConfig({
        readStoredLevel: () => {
          try { return SettingsManager.getInstance().get('contextDebugLevel'); } catch { return undefined; }
        },
        isProductionBuild: app.isPackaged,
      });
      bindContextDebugLogDirectory(path.join(app.getPath('logs'), 'context-debug'));
      const dbg = describeContextDebugConfig();
      if (dbg.level !== 'off') {
        console.log(`[CONTEXT_DEBUG] level=${dbg.level} (source: ${dbg.levelSource})`);
      }
      if (dbg.contentInclusion) {
        console.warn('[CONTEXT_DEBUG_WARNING] Full local evidence logging is enabled. Logs may contain sensitive personal data.');
      }
    } catch (e) {
      console.warn('[AppState] context-debug binding failed (logging disabled):', (e as Error)?.message);
    }

    // Teach the no-activate window policy how to detect the native stealth
    // typing hook, BEFORE any window is created. On Windows the policy makes the
    // overlay unfocusable, which is only safe when there's a hook to type
    // through; if the hook is missing (no rebuilt binary, unsupported arch, EDR
    // block) the policy falls back to a focusable window so the input still
    // works (with a blur) instead of being dead. No-op off win32.
    setStealthHookAvailabilityProvider(() => {
      if (process.platform !== 'win32') return false;
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
        return StealthKeyboardManager.getInstance().isAvailable();
      } catch {
        return false;
      }
    });
    setNoActivateClickDelivery((win) => {
      if (process.platform !== 'win32') return false;
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { loadNativeModule } = require('./audio/nativeModuleLoader');
      const native = loadNativeModule();
      if (typeof native?.deliverClicksWithoutActivation !== 'function') return false;
      const delivered = native.deliverClicksWithoutActivation((win as BrowserWindow).getNativeWindowHandle());
      if (!delivered) {
        console.warn('[AppState] could not subclass a no-activate window; its clicks may be eaten when no Natively window is active');
      }
      return delivered;
    });

    // 2. Initialize Helpers with loaded state
    this.windowHelper = new WindowHelper(this)
    this.settingsWindowHelper = new SettingsWindowHelper()
    this.modelSelectorWindowHelper = new ModelSelectorWindowHelper()
    this.cropperWindowHelper = new CropperWindowHelper()
    this.notesWindowHelper = new NotesWindowHelper()

    // 3. Initialize other helpers
    this.screenshotHelper = new ScreenshotHelper(this.view)
    // Saved provider vision answers (2026-10-01). Before ProcessingHelper,
    // because its setModel at startup may refresh OpenRouter's catalogue, and
    // after dev:agent's userData override (module load, above whenReady).
    configureVisionCapabilityStore(path.join(app.getPath('userData'), 'vision-capabilities.json'))
    this.processingHelper = new ProcessingHelper(this)
    // One of the user's own AI keys was refused for good (invalid, out of
    // credit): the overlay says which and points at AI Providers
    // (overlay/ownKeyRefusedCopy.mjs). Before, it was skipped in silence.
    try {
      const llm = this.processingHelper.getLLMHelper?.();
      if (llm) llm.onOwnKeyRefused = (info) => this._broadcastToAllWindows('own-key-refused', info);
    } catch { /* a notice never blocks startup */ }

    this.windowHelper.setContentProtection(this.isUndetectable);
    this.settingsWindowHelper.setContentProtection(this.isUndetectable);
    this.modelSelectorWindowHelper.setContentProtection(this.isUndetectable);
    this.cropperWindowHelper.setContentProtection(this.isUndetectable);
    this.notesWindowHelper.setContentProtection(this.isUndetectable);
    // The overlay's Notes button shows whether the window is open.
    this.notesWindowHelper.onVisibilityChange((visible) => {
      this.sendToWindow(this.windowHelper.getOverlayWindow(), 'notes-window-visibility', visible);
      // The notepad's demand (FunnelTelemetry.notepadUsed): it came up.
      if (visible) { try { require('./services/FunnelTelemetry').funnelTelemetry.notepadUsed('opened'); } catch { /* analytics only */ } }
    });
    // The phone mirror's Show / Hide button (#667): it reads whether Natively
    // is on screen as the user sees it (a collapsing overlay is not), held
    // 300 ms so a screenshot's brief hide does not reach the phone, and its
    // taps run the Toggle Visibility path.
    this.phoneVisibility = createPhoneVisibilityController({
      source: this.windowHelper,
      toggle: () => this.revealAfterMirrorHide(() => this.toggleMainWindow(true)),
      publish: (visible, force, replyTo) => PhoneMirrorService.getInstance().setDesktopVisible(visible, force, replyTo),
    });
    this.windowHelper.onVisibilityChange(() => this.phoneVisibility?.windowChanged());
    this.phoneVisibility.start();
    PhoneMirrorService.getInstance().onPhoneOnlyStart(() => this.hideOverlayForPhoneOnly());
    // Closing the notepad never leaves the screen empty (utils/meetingSurface.ts):
    // after a Stop it brings up the launcher Stop held back (endMeeting); during
    // a notepad meeting it goes home, as the overlay's logo does, and the
    // launcher's "Meeting ongoing" brings the notepad back (resumeMeetingSurface).
    this.notesWindowHelper.onClosedByUser(() => {
      try { require('./services/FunnelTelemetry').funnelTelemetry.notepadUsed('closed'); } catch { /* analytics only */ }
      const inactive = this.isUndetectable ? true : undefined;
      const action = planNotesClosed(this.isMeetingActive, this.windowHelper.isOverlayHeldHidden());
      if (action === 'owed-launcher') this.windowHelper.showOwedLauncher(inactive);
      else if (action === 'launcher') this.windowHelper.setWindowMode('launcher', inactive);
    });

    // Warm the local Whisper worker in the background so the first recording
    // session starts instantly instead of waiting for model load from disk.
    // Only fires if local-whisper is selected AND a model is already cached.
    setImmediate(() => {
      try {
        const { CredentialsManager } = require('./services/CredentialsManager');
        if (CredentialsManager.getInstance().getSttProvider() === 'local-whisper') {
          const { isModelCached, MODEL_CATALOG_IDS } = require('./audio/whisper/modelManager');
          const { modelPreloader } = require('./audio/whisper/modelPreloader');
          const { resolveInferenceConfig } = require('./audio/whisper/inferenceConfig');
          // Startup validation gate: if the persisted modelId isn't in the
          // catalog (corrupted settings, model retired, fork diverged), reset
          // to the safest fallback BEFORE preload — otherwise the worker
          // crashes on init with a confusing "model not found" and the user
          // is locked out of audio until they manually clear settings.
          //
          // Also consume the Whisper load sentinel before validation/preload. If
          // it exists, the previous process died while loading that model natively
          // (before JS error handlers could persist a cooldown). Reset any
          // matching selection headlessly so one bad ONNX model cannot brick
          // startup.
          //
          // Validate BOTH the global setting AND the per-channel overrides
          // (when per-channel mode is enabled). Per-channel validation runs
          // here because the per-channel id is read at meeting-start time
          // (main.ts:1721-1726), not at this preload block — leaving it
          // un-validated here means a corrupt per-channel id would still
          // crash the meeting even though the global gate passes.
          const FALLBACK = 'Xenova/whisper-tiny.en';
          const poisoned = modelPreloader.consumePoisonedLoadSentinel?.();
          if (poisoned?.modelId) {
            let resetAny = false;
            for (const key of ['localWhisperModel', 'localWhisperModelMic', 'localWhisperModelSystem'] as const) {
              if (settingsManager.get(key) === poisoned.modelId) {
                settingsManager.set(key, FALLBACK);
                resetAny = true;
              }
            }
            if (resetAny) {
              const message = `Recovered from a local transcription model crash. Reset ${poisoned.modelId} to ${FALLBACK}.`;
              console.warn(`[AppState] ${message}`);
              this.setLocalWhisperRecoveryNotice({
                recovered: true,
                badModelId: poisoned.modelId,
                fallbackModelId: FALLBACK,
                message,
              });
            } else {
              console.warn(`[AppState] Previous local Whisper load for ${poisoned.modelId} did not finish cleanly; current settings no longer reference it.`);
            }
          }
          const rawModelId = settingsManager.get('localWhisperModel') ?? FALLBACK;
          const modelId = MODEL_CATALOG_IDS.has(rawModelId) ? rawModelId : FALLBACK;
          if (modelId !== rawModelId) {
            console.warn(`[AppState] Persisted localWhisperModel "${rawModelId}" not in catalog — resetting to ${modelId}`);
            settingsManager.set('localWhisperModel', modelId);
          }
          if (settingsManager.get('localWhisperPerChannelEnabled')) {
            for (const key of ['localWhisperModelMic', 'localWhisperModelSystem'] as const) {
              const raw = settingsManager.get(key);
              if (raw && !MODEL_CATALOG_IDS.has(raw)) {
                console.warn(`[AppState] Persisted ${key} "${raw}" not in catalog — resetting to ${FALLBACK}`);
                settingsManager.set(key, FALLBACK);
              }
            }
          }
          const { dtype } = resolveInferenceConfig();

          // Collect every model ID the user has selected (global + per-channel)
          // so we can auto-repair each one that's missing or corrupt.
          const { selectedLocalModelIds, localSttWarmupModelId } = require('./audio/whisper/modelManager');
          const modelIds = new Set<string>([modelId, ...selectedLocalModelIds((key: string) => settingsManager.get(key as any))]);

          // Which model to warm: mic-channel > global (mic is the user's own
          // voice — most latency-critical). The preloader is single-slot so we
          // pick the highest-priority cached candidate. The same rule re-aims
          // the warm-up when the selection changes in Settings (ipcHandlers).
          const primaryPreloadId: string = localSttWarmupModelId(
            (key: string) => settingsManager.get(key as any),
            (id: string) => isModelCached(id, dtype),
          ) ?? '';

          const { LocalModelDownloadService, resolveLocalModelProviderName } = require('./services/LocalModelDownloadService');
          for (const id of modelIds) {
            if (isModelCached(id, dtype)) {
              if (id === primaryPreloadId) {
                console.log(`[AppState] Preloading local Whisper model: ${id}`);
                modelPreloader.preload(id);
              }
            } else {
              // Files are missing or corrupt — auto-download in the background
              // so the user doesn't have to open Settings and click Download.
              console.log(`[AppState] Local Whisper model "${id}" not cached — starting background download`);
              // startWhenReady, not start: it first asks the system which
              // proxy applies, so the download works on a network that needs one.
              LocalModelDownloadService.getInstance().startWhenReady(resolveLocalModelProviderName(id), id).then(
                (result: { success: boolean; error?: string; alreadyDownloading?: boolean }) => {
                  if (!result.success && !result.alreadyDownloading) {
                    console.warn(`[AppState] Auto-download for "${id}" rejected:`, result.error);
                  }
                },
                (dlErr: any) => {
                  console.warn(`[AppState] Auto-download for "${id}" failed to start:`, dlErr?.message);
                },
              );
            }
          }
        }
      } catch (e) {
        // Non-fatal — recording still works, just with a cold-start delay
        console.warn('[AppState] Local Whisper preload skipped:', e);
      }
    });
    this.scheduleLegacyCopyUpgrades();

    // Generalized ONNX load-sentinel consume (intent / embeddings / reranker).
    // Runs UNCONDITIONALLY — these families are loaded on demand and a poisoned
    // disk sentinel must be consumed regardless of the user's STT selection.
    // Each consumer seeds its own in-memory poison flag so the first call
    // (warmup, embed, rerank) fast-fails and the user sees a degraded
    // experience instead of a crashloop.
    setImmediate(() => {
      try {
        const { consumeLocalEmbeddingSentinel } = require('./rag/providers/LocalEmbeddingProvider');
        const { consumeLocalRerankerSentinel } = require('./rag/LocalReranker');

        // Intent-classifier poison sentinel removed 2026-09-05 with the classifier.

        const embeddingPoisoned = consumeLocalEmbeddingSentinel();
        if (embeddingPoisoned) {
          const message = `Recovered from a local embedding crash. ${embeddingPoisoned.modelId} is skipped this launch — retrieval falls back to lexical.`;
          console.warn(`[AppState] ${message}`);
          this.setOnnxRecoveryNotice('embeddings', {
            family: 'embeddings',
            badModelId: embeddingPoisoned.modelId,
            message,
          });
        }

        const rerankerPoisoned = consumeLocalRerankerSentinel();
        if (rerankerPoisoned) {
          const message = `Recovered from a local reranker crash. ${rerankerPoisoned.modelId} is skipped this launch — retrieval falls back to cosine top-K.`;
          console.warn(`[AppState] ${message}`);
          this.setOnnxRecoveryNotice('reranker', {
            family: 'reranker',
            badModelId: rerankerPoisoned.modelId,
            message,
          });
        }
      } catch (e: any) {
        // Non-fatal — a missing or broken consume helper must never brick startup.
        console.warn('[AppState] ONNX sentinel consume skipped (non-fatal):', e?.message || e);
      }
    });

    // Initialize KeybindManager
    const keybindManager = KeybindManager.getInstance();
    keybindManager.setWindowHelper(this.windowHelper);
    keybindManager.setupIpcHandlers();
    keybindManager.onUpdate(() => {
      this.updateTrayMenu();
    });

    // Stealth keyboard tap (CGEventTap) IPC. Renderer drives the permission
    // flow + queries availability/state; the tap itself is toggled by the
    // global shortcut handler above. Only registered on macOS — on other
    // platforms these handlers no-op so the renderer can render fallback UI.
    //
    // removeHandler-then-handle on each channel is defensive against a
    // second `app.ready` firing (rare but possible during dev HMR / single-
    // instance second-launch path) — `ipcMain.handle` throws on duplicate
    // registration, which would propagate as a renderer IPC rejection and
    // silently leave isCgEventTapAvailableRef at its safe-false default.
    const registerStealthHandler = (channel: string, fn: (...args: any[]) => any) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, fn);
    };
    registerStealthHandler('get-system-audio-permission-warning', () => latestSystemAudioPermissionWarning);
    // Stealth typing is now available on BOTH desktop platforms: macOS via
    // CGEventTap, Windows via a WH_KEYBOARD_LL hook (both expose the same
    // native StealthKeyboardTap). The manager + renderer contract are
    // platform-agnostic; only the IME-probe handlers below are macOS-specific.
    if (process.platform === 'darwin' || process.platform === 'win32') {
      const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
      const stealth = StealthKeyboardManager.getInstance();
      // Only the overlay and the notes window may ENGAGE the system-wide
      // keyboard hook, each for itself. stealth-tap:start had no sender check,
      // so any renderer (settings, cropper, model-selector) — or a compromised
      // one — could turn on keystroke capture. Keystrokes only ever flow to the
      // window that started the session (StealthKeyboardManager's target), and
      // the target comes from the sender here, never from the renderer. This
      // is a start-authority gate, not a read gate; but engaging capture is
      // itself a capability that belongs to those two windows alone. stop()
      // stays ungated — disengaging is always safe.
      const senderIs = (win: BrowserWindow | null | undefined, event: any): boolean =>
        !!win && !win.isDestroyed() && win.webContents.id === event?.sender?.id;
      const typingTargetOf = (event: any): 'overlay' | 'notes' | null => {
        if (senderIs(this.windowHelper?.getOverlayWindow?.(), event)) return 'overlay';
        if (senderIs(this.notesWindowHelper?.getWindow?.(), event)) return 'notes';
        return null;
      };
      registerStealthHandler('stealth-tap:available', () => stealth.isAvailable());
      registerStealthHandler('stealth-tap:open-settings', () => { stealth.openSettings(); });
      registerStealthHandler('stealth-tap:stop', () => { stealth.stop(); });
      registerStealthHandler('stealth-tap:start', (event: any) => {
        const target = typingTargetOf(event);
        return target ? stealth.start(target) : false;
      });
      // Paste / copy / cut while typing through the hook (the hooks deliver
      // Ctrl/Cmd+V/C/X to the window being typed in). That window is never
      // focused, so the renderer's navigator.clipboard refuses; go through main.
      // The overlay and the notes window only, and only while a session that
      // window started is running: the clipboard can hold anything the user
      // copied, and a paste only ever comes from a key typed in that session.
      const typingSessionOf = (event: any): boolean => {
        const target = typingTargetOf(event);
        return !!target && stealth.isActive() && stealth.getTarget() === target;
      };
      registerStealthHandler('stealth-edit:read-clipboard', (event: any) =>
        typingSessionOf(event) ? clipboard.readText() : '',
      );
      registerStealthHandler('stealth-edit:write-clipboard', (event: any, text: unknown) => {
        if (typingSessionOf(event) && typeof text === 'string') clipboard.writeText(text);
      });
      if (process.platform === 'darwin') {
        // IME users (Pinyin, Hangul, Kanji, …) cannot compose under the tap
        // because CGEventTap fires below TIS. Renderer consults this before
        // click-to-engage so it can fall back to plain DOM focus when an IME
        // is in play. See electron/services/ImeDetector.ts for the rationale.
        registerStealthHandler('stealth-tap:should-auto-engage', () => {
          const { shouldAutoEngageStealthTap } = require('./services/ImeDetector');
          return shouldAutoEngageStealthTap();
        });
        // Force a fresh IME probe and return the refined value. Renderer calls
        // this on window focus so users who add a Pinyin/Hangul source mid-
        // session don't silently break CJK composition the next time the tap
        // would auto-engage (the cached value from mount-time would be stale).
        registerStealthHandler('stealth-tap:refresh-ime', () => {
          const { refreshImeDetection, shouldAutoEngageStealthTap } = require('./services/ImeDetector');
          refreshImeDetection();
          return shouldAutoEngageStealthTap();
        });
      } else {
        // Windows: same decision as macOS, different probe. The WH_KEYBOARD_LL
        // hook swallows keystrokes before IMM32/TSF can compose them, so a CJK
        // IME user who auto-engaged would lose the candidate window and be
        // limited to raw Latin. isAvailable() folds in the native
        // isImeKeyboardActive() probe, so declining here routes them through the
        // no-hook fallback (focusable overlay, real DOM focus, typing works with
        // a focus change) instead of silently mangling their input.
        //
        // Both handlers re-read on every call, so switching layouts mid-session
        // is reflected for the renderer's gating. (The window's no-activate
        // policy is fixed at creation — see StealthKeyboardManager.isAvailable.)
        registerStealthHandler('stealth-tap:should-auto-engage', () => stealth.isAvailable());
        registerStealthHandler('stealth-tap:refresh-ime', () => stealth.isAvailable());
      }
    } else {
      registerStealthHandler('stealth-tap:available', () => false);
      registerStealthHandler('stealth-tap:open-settings', () => {});
      registerStealthHandler('stealth-tap:stop', () => {});
      registerStealthHandler('stealth-tap:start', () => false);
      registerStealthHandler('stealth-edit:read-clipboard', () => '');
      registerStealthHandler('stealth-edit:write-clipboard', () => {});
      // Non-desktop: returns true so the renderer's stealthAutoEngageOkRef
      // stays true and the explicit isCgEventTapAvailableRef guard (added in
      // PR #250) is what actually gates blockInputFocus. Inverted relative
      // to availability on purpose — see ImeDetector.ts:67.
      registerStealthHandler('stealth-tap:should-auto-engage', () => true);
      registerStealthHandler('stealth-tap:refresh-ime', () => true);
    }

    keybindManager.onShortcutTriggered(async (actionId) => {
      console.log(`[Main] Global shortcut triggered: ${actionId}`);
      const tour = this.shortcutTourContents;
      if (tour && !tour.isDestroyed() && SHORTCUT_TOUR_ACTIONS.has(actionId)) {
        tour.send('onboarding:tour-shortcut', actionId);
        return;
      }
      try {
        if (actionId === 'dictation:toggle') {
          // Dictation (services/dictation): the mic to the clipboard. It never
          // presses keys or moves focus; the user pastes.
          require('./services/dictation/wireDictation').pressDictation();
        } else if (actionId === 'general:toggle-visibility') {
          this.revealAfterMirrorHide(() => this.toggleMainWindow(true));
        } else if (actionId === 'general:toggle-mouse-passthrough') {
          // Adapted from public PR #113 — verify premium interaction
          this.toggleOverlayMousePassthrough();
        } else if (actionId === 'general:take-screenshot') {
          // Route to renderer via global-shortcut so the renderer handles the
          // screenshot through the IPC invoke path (request/response guarantee).
          // The old pattern — main takes screenshot → fires screenshot-taken event →
          // renderer listener catches it — was unreliable in overlay mode because the
          // fire-and-forget event could be missed if the listener registration had any
          // timing gap. The invoke path used by generalHandlers.takeScreenshot() is
          // already proven to work for UI-button screenshots; reuse it here.
          const mainWindow = this.getMainWindow();
          this.sendToWindow(mainWindow, 'global-shortcut', { action: 'takeScreenshot' });
        } else if (actionId === 'general:selective-screenshot') {
          const mainWindow = this.getMainWindow();
          this.sendToWindow(mainWindow, 'global-shortcut', { action: 'selectiveScreenshot' });
        } else if (actionId === 'general:active-window-screenshot') {
          const mainWindow = this.getMainWindow();
          this.sendToWindow(mainWindow, 'global-shortcut', { action: 'activeWindowScreenshot' });
        } else if (actionId === 'general:capture-and-process') {
          // Single-trigger: capture current screen then immediately request AI analysis
          await this.captureScreenAndProcess();

        } else if (actionId === 'general:capture-dom') {
          // One hotkey, the right capture: if the companion browser extension is
          // connected, ask it to grab the active tab's page context (delivered to
          // the overlay via /dom). If it isn't reachable — not in a browser, SW
          // asleep, Phone Mirror off — fall back to a screenshot automatically so
          // the gesture always does something. See natively-browser/README.md.
          let captured = false;
          let domFailureReason = '';
          // Open before the request: in the ⌘Y→Enter motion the answer request
          // can arrive before the ack does (withFormulaScreenshot).
          const formulaShot = this.formulaScreenshots.open();
          // Announce the in-flight capture so a fast follow-up ⌘Enter (the
          // one-motion ⌘Y→Enter flow) waits for delivery instead of racing it.
          this.sendToWindow(
            this.windowHelper?.getOverlayWindow?.() ?? this.getMainWindow(),
            PAGE_CAPTURE_STARTED_CHANNEL,
            { at: Date.now() },
          );
          try {
            const svc = PhoneMirrorService.getInstance();
            // MV3 race fix: the extension's service worker may have been idle-killed
            // and is only just reconnecting (its wake-on-interaction handlers fire as
            // the user touches the browser right before capturing). Poll briefly for
            // an extension to connect before deciding — otherwise a just-woken SW
            // would fall straight through to a screenshot. waitForExtension resolves
            // immediately when one is already connected.
            const extReady = svc.isRunning() && (await svc.waitForExtension());
            if (extReady) {
              const result = await svc.requestDomCapture();
              captured = result.ok;
              if (captured) {
                // The extension only acks `done` after /dom returns 200, so by here
                // the overlay has already received the page context (it surfaces a
                // "Page context" pill and uses it on the next answer).
                console.log('[Main] DOM capture delivered to overlay');
                // The extension's own image of the formulas comes with the
                // text; a screenshot only when it could not draw them.
                if (result.formulaImages?.length) {
                  await this.attachFormulaImages(result.formulaImages, result.unreadableFormulas ?? 0, formulaShot);
                } else if (result.unreadableFormulas) {
                  await this.attachScreenshotForFormulas(result.unreadableFormulas, formulaShot);
                }
              } else {
                domFailureReason = String(result.reason || 'unknown');
                console.log('[Main] DOM capture unavailable (', result.reason, ') — falling back to screenshot');
              }
            } else {
              domFailureReason = 'browser extension not connected';
            }
          } catch (e: any) {
            domFailureReason = String(e?.message || e);
            console.warn('[Main] DOM capture error — falling back to screenshot:', e?.message || e);
          }
          // No formulas, or no page text: nothing for an answer to wait for.
          formulaShot.settle(null);
          if (!captured) {
            // Tell the overlay WHY the page capture became a screenshot. The
            // fallback is by design, but doing it silently made the hotkey look
            // broken — the user only saw "Screenshot attached" with no hint that
            // the extension wasn't connected / this site wasn't granted
            // (2026-08-18 report). The notice renders as a warn-tone status pill.
            const fallbackNotice = describePageCaptureFallback(domFailureReason);
            // Target the OVERLAY window explicitly: the only listener lives in
            // NativelyInterface, which mounts there — getMainWindow() returns
            // the launcher in launcher mode, where the notice would be dropped
            // (same reason /dom delivery resolves the overlay window).
            const noticeWindow = () => this.windowHelper?.getOverlayWindow?.() ?? this.getMainWindow();
            // Both legs of this fallback can fail, and the screenshot's throw used
            // to propagate to the outer handler and mask the DOM reason entirely —
            // the user saw an unrelated "Failed to capture screen" (or, since that
            // handler only logs, nothing at all). Report BOTH causes together, and
            // name the actionable one: a host that was never granted is fixed by
            // one click in the extension popup, not by screen-recording settings.
            try {
              await this.captureScreenAndProcess();
              // Only now is "a screenshot was attached instead" true — sending
              // the notice before the screenshot would lie when it also fails.
              this.sendToWindow(noticeWindow(), PAGE_CAPTURE_FALLBACK_CHANNEL, fallbackNotice);
            } catch (shotErr: any) {
              this.sendToWindow(
                noticeWindow(),
                PAGE_CAPTURE_FALLBACK_CHANNEL,
                describeDoubleCaptureFailure(domFailureReason, shotErr, process.platform),
              );
              // The extension reports an ungranted host as the outcome kind
              // 'needs-host-permission' (not Chrome's raw wording) — the shared
              // mapper matches both, so reuse it instead of a local regex that
              // silently drifted from what actually flows over the channel.
              const needsHost = fallbackNotice.kind === 'needs-host-permission';
              console.error(
                '[Main] Capture failed on BOTH paths.\n' +
                  `  • Page context: ${domFailureReason || 'unavailable'}\n` +
                  `  • Screenshot:   ${shotErr?.message || shotErr}\n` +
                  (needsHost
                    ? '  → Chrome has not granted this site to the extension. Click the Natively\n' +
                      '    extension icon and press Capture once to grant it (one site, one click).\n'
                    : '') +
                  '  → Screenshot capture additionally requires Screen Recording permission\n' +
                  '    (System Settings › Privacy & Security › Screen Recording).',
              );
            }
          }

        // --- STEALTH SHORTCUTS: no focus, no show, pure IPC dispatch ---

        // Chat actions — fire into the renderer without focusing the window
        } else if (actionId === 'chat:focusInput') {
          // Toggle stealth typing mode. While engaged, every keystroke is
          // captured at the OS input layer and routed to the renderer; the
          // foreground app (Zoom/browser/etc.) does NOT receive any key events
          // and never loses key/frontmost status. macOS uses a CGEventTap;
          // Windows uses a WH_KEYBOARD_LL hook — both close the gap that a
          // window-focus-based input path would open (the meeting app blurring
          // the instant the overlay took focus). See StealthKeyboardManager.
          // Platform-agnostic: the native module exports the same
          // StealthKeyboardTap on macOS and Windows. isAvailable() is false only
          // if the binary predates this feature (needs `npm run build:native`),
          // on Linux, or (win32) while a CJK IME is active.
          const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
          const mgr = StealthKeyboardManager.getInstance();
          // Capture the engaged state BEFORE showMainWindow: in launcher mode
          // showMainWindow routes through switchToLauncher, which stops stealth,
          // so a toggle() afterward would ALWAYS see inactive and always start
          // (never disengage, and re-engage with the overlay hidden). Branch on
          // the pre-show state instead of relying on toggle().
          const wasStealthActive = mgr.isAvailable() && mgr.isActive();
          this.showMainWindow(true);
          const overlay = this.windowHelper.getOverlayWindow();
          this.sendToWindow(overlay, 'ensure-expanded');
          if (mgr.isAvailable()) {
            // start() itself refuses on win32 if the overlay isn't visible, so
            // pressing this in launcher mode is a safe no-op there.
            if (wasStealthActive) mgr.stop();
            else mgr.start();
            return; // the hook/tap is the input path; never focus the overlay
          }

          // No native stealth path (stale binary, or Linux, or a CJK IME made
          // isAvailable() false). Surface the input and focus the window so the
          // user can actually type — EXCEPT on Windows, where the overlay is
          // WS_EX_NOACTIVATE and focusing it would steal the meeting app's
          // foreground (the regression this feature removes; there the user
          // rebuilds the native module to get capture). On macOS this focus()
          // is what promotes the non-activating panel to key window so the DOM
          // input receives keystrokes — dropping it unconditionally (as an
          // earlier revision did) broke the macOS no-tap fallback and left
          // Linux, which always takes this branch, unable to focus at all.
          if (overlay && !overlay.isDestroyed()) {
            this.sendToWindow(overlay, 'global-shortcut', { action: 'focusInput' });
            if (process.platform !== 'win32') overlay.focus();
          }
        } else if (
          actionId === 'chat:whatToAnswer' ||
          actionId === 'chat:clarify' ||
          actionId === 'chat:followUp' ||
          actionId === 'chat:answer' ||
          actionId === 'chat:codeHint' ||
          actionId === 'chat:brainstorm' ||
          actionId === 'chat:acceptSuggestion' ||
          actionId === 'chat:dynamicAction4' ||
          actionId === 'chat:scrollUp' ||
          actionId === 'chat:scrollDown' ||
          actionId === 'chat:scrollLeft' ||
          actionId === 'chat:scrollRight'
        ) {
          const actionMap: Record<string, string> = {
            'chat:whatToAnswer': 'whatToAnswer',
            'chat:clarify': 'clarify',
            'chat:followUp': 'followUp',
            'chat:answer': 'answer',
            'chat:codeHint': 'codeHint',
            'chat:brainstorm': 'brainstorm',
            'chat:acceptSuggestion': 'acceptSuggestion',
            'chat:dynamicAction4': 'dynamicAction4',
            'chat:scrollUp': 'scrollUp',
            'chat:scrollDown': 'scrollDown',
            'chat:scrollLeft': 'scrollLeft',
            'chat:scrollRight': 'scrollRight',
          };
          const action = actionMap[actionId];
          this.sendToMeetingSurfaces('global-shortcut', { action });

        // Window movement — move window position without focus change
        } else if (actionId === 'window:move-up') {
          this.windowHelper.moveWindowUp();
        } else if (actionId === 'window:move-down') {
          this.windowHelper.moveWindowDown();
        } else if (actionId === 'window:move-left') {
          this.windowHelper.moveWindowLeft();
        } else if (actionId === 'window:move-right') {
          this.windowHelper.moveWindowRight();

        // General actions that are now global (stealth)
        } else if (actionId === 'general:process-screenshots') {
          this.sendToMeetingSurfaces('global-shortcut', { action: 'processScreenshots' });
        } else if (actionId === 'general:reset-cancel') {
          this.sendToMeetingSurfaces('global-shortcut', { action: 'resetCancel' });
        }
      } catch (e: any) {
        if (e.message !== "Selection cancelled" && e.message !== "Screenshot capture already in progress") {
          console.error(`[Main] Error handling global shortcut ${actionId}:`, e);
        }
      }
    });

    // Inject WindowHelper into other helpers
    this.settingsWindowHelper.setWindowHelper(this.windowHelper);
    this.modelSelectorWindowHelper.setWindowHelper(this.windowHelper);





    // Initialize IntelligenceManager with LLMHelper
    this.intelligenceManager = new IntelligenceManager(this.processingHelper.getLLMHelper())
    // Only the Auto Answer dispatch ever adopts an answer drafted on interim
    // speech; a press answers afresh. With Auto Answer off those drafts were
    // billed and never shown (quota-burn 2026-12-11). With it on, Auto Answer
    // now decides first and then generates (autoAnswerDraftsAhead), so they
    // run only when drafting ahead is switched back on.
    try { this.intelligenceManager.setInterimDraftGate(() => autoAnswerDraftsAhead(process.env) && this.isAutoAnswerActive()) } catch (e) { console.warn('[AppState] interim draft gate wiring skipped:', e) }
    this.liveNotes = new LiveNotesSession({
      setLive: (text) => this.intelligenceManager.setLiveUserNotes(text),
      saveEnded: (meetingId, text) => { DatabaseManager.getInstance().setMeetingUserNotes(meetingId, text); },
      broadcast: (state) => this.sendToWindow(this.notesWindowHelper.getWindow(), 'live-notes-state', state),
    })

    // Initialize ThemeManager
    this.themeManager = ThemeManager.getInstance()

    // Restore toggle states that live in LLMHelper memory.
    // This MUST happen here — not inside initializeRAGManager() — so that
    // it runs unconditionally regardless of whether premium modules are available.
    // Previously, groqFastTextMode restore was inside the KnowledgeOrchestrator
    // block which silently skips when premium modules are absent.
    {
      const llmHelper = this.processingHelper.getLLMHelper();
      if (settingsManager.get('groqFastTextMode')) {
        llmHelper.setGroqFastTextMode(true);
        console.log('[AppState] Fast mode restored from settings');
      }
      // Unset fields are filled by CodexCliService.normalizeConfig from
      // DEFAULT_CODEX_CLI_CONFIG. No literals here: a second copy of the
      // defaults is how a ChatGPT-rejected fast model shipped (issue #558).
      llmHelper.setCodexCliConfig({
        enabled: !!settingsManager.get('codexCliEnabled'),
        path: settingsManager.get('codexCliPath'),
        model: settingsManager.get('codexCliModel'),
        timeoutMs: settingsManager.get('codexCliTimeoutMs'),
        sandboxMode: settingsManager.get('codexCliSandboxMode'),
        serviceTier: settingsManager.get('codexCliServiceTier'),
        modelReasoningEffort: settingsManager.get('codexCliModelReasoningEffort'),
      });
    }

    // Initialize RAGManager (requires database to be ready)
    this.initializeRAGManager()

    // Check and prep Ollama embedding model
    this.bootstrapOllamaEmbeddings()

    // A deleted meeting is deleted from the memory server too (now, or when it is next reachable).
    observeMeetingDeletes((target) => ({
      commit: () => require('./services/HindsightManager').HindsightManager.getInstance().meetingsDeleted(target),
      abort: () => {},
    }));

    // Prime the optional Hindsight long-term-memory server health cache (settings/env
    // config; Noop when unconfigured). Fire-and-forget — never blocks startup.
    // Stealth: do NOT auto-start Hindsight while undetectable — a local server
    // still does periodic health probes, and Cloud targets would open outbound
    // HTTPS to api.hindsight.app, both of which break undetectable network
    // silence. Toggle-off will (re)start it.
    if (!this.isUndetectable) {
      try {
        const { HindsightManager } = require('./services/HindsightManager');
        HindsightManager.getInstance().start().catch(() => { /* never blocks startup */ });
      } catch { /* optional */ }
    } else {
      console.log('[HindsightManager] Undetectable mode: Skipping auto-start (toggle-off will start it)');
    }

    this.setupIntelligenceEvents()

    ProviderStatusRegistry.getInstance().setBroadcaster((channel, payload) => {
      this.broadcast(channel, payload);
    });

    // Intent-classifier warmup is scheduled after the launcher is visible so
    // transformers/ONNX initialization cannot contend with the first paint.

    // --- NEW SYSTEM AUDIO PIPELINE (SOX + NODE GOOGLE STT) ---
    // LAZY INIT: Do not setup pipeline here to prevent launch volume surge.
    // this.setupSystemAudioPipeline()

    // Initialize Auto-Updater
    this.setupAutoUpdater()

    this.startStabilityHeartbeat();
    this.startNativeOomTraceSampling();
  }

  private startStabilityHeartbeat(): void {
    if (this.stabilityHeartbeatTimer) return;
    const emit = () => {
      try {
        const mem = process.memoryUsage();
        const flags = {
          ragConfidenceGate: isIntelligenceFlagEnabled('ragConfidenceGate'),
          ragLocalRerank: isIntelligenceFlagEnabled('ragLocalRerank'),
          ragSpeculativeRerank: isIntelligenceFlagEnabled('ragSpeculativeRerank'),
          okfKnowledgePacks: isIntelligenceFlagEnabled('okfKnowledgePacks'),
          okfHybridRetrieval: isIntelligenceFlagEnabled('okfHybridRetrieval'),
          jitFinalAnswerEnforced: isIntelligenceFlagEnabled('jitFinalAnswerEnforced'),
          hindsightMemory: isIntelligenceFlagEnabled('hindsightMemory'),
        };
        // PER-PROCESS memory breakdown (2026-07-10 leak diagnosis): the
        // main-process RSS above cannot tell us WHICH process is growing.
        // app.getAppMetrics() reports RSS per Chromium process (Browser=main,
        // GPU, Tab=renderer, Utility). This makes a native RSS climb
        // attributable: if the GPU process is the one ballooning on Windows,
        // the "Browser"/main RSS and the "GPU" RSS diverge here. Guarded so a
        // failure never breaks the heartbeat.
        let procMem: Array<{ type: string; rssMB: number; pid: number; win?: string }> = [];
        try {
          const { app: eApp, BrowserWindow, webContents } = require('electron');
          // Build a pid → window-label map so a leaking "Tab" (renderer) is
          // attributable to a SPECIFIC window (launcher / overlay / cropper /
          // settings / model-selector). getAppMetrics() only reports the process
          // TYPE + pid, not which renderer it is — so on the Windows repro we
          // couldn't tell WHICH renderer ballooned. Match each live webContents'
          // OS process id to its window URL's ?window= param.
          const pidToWin: Record<number, string> = {};
          try {
            for (const wc of (webContents?.getAllWebContents?.() || [])) {
              try {
                if (wc.isDestroyed?.()) continue;
                const ospid = wc.getOSProcessId?.();
                if (!ospid) continue;
                const url = wc.getURL?.() || '';
                const m = /[?&]window=([a-z-]+)/.exec(url);
                let label = m ? m[1] : (url.includes('index.html') || url.includes('localhost') ? 'launcher?' : 'renderer');
                // Devtools / about:blank helpers
                if (url.startsWith('devtools://')) label = 'devtools';
                pidToWin[ospid] = pidToWin[ospid] ? `${pidToWin[ospid]}+${label}` : label;
              } catch { /* per-wc best effort */ }
            }
          } catch { /* webContents enumeration best effort */ }
          const metrics = eApp.getAppMetrics?.() || [];
          // The same reading, summed for resource_summary and memory_high: no
          // second getAppMetrics() call, which would also restart the CPU interval.
          this.resourceUsage.sample(metrics);
          try {
            const total = metrics.reduce((n: number, m: any) => n + (m.memory?.workingSetSize || 0), 0) / 1024;
            require('./utils/lifecycleTracker').LifecycleTracker.getInstance().noteBeat(total);
          } catch { /* the marker is best effort */ }
          procMem = metrics
            .map((m: any) => ({
              type: m.type,
              rssMB: m.memory?.workingSetSize ? Math.round(m.memory.workingSetSize / 1024) : 0, // KB→MB
              pid: m.pid,
              ...(pidToWin[m.pid] ? { win: pidToWin[m.pid] } : {}),
            }))
            .sort((a: any, b: any) => b.rssMB - a.rssMB);
        } catch { /* getAppMetrics unavailable pre-ready — skip */ }

        this.sampleNativeOomTrace(mem);

        console.log('[StabilityHeartbeat]', {
          rssMB: mb(mem.rss),
          heapUsedMB: mb(mem.heapUsed),
          heapTotalMB: mb(mem.heapTotal),
          externalMB: mb(mem.external),
          arrayBuffersMB: mb(mem.arrayBuffers),
          freeMemMB: mb(os.freemem()),
          totalMemMB: mb(os.totalmem()),
          uptimeSec: Math.round(process.uptime()),
          isMeetingActive: this.isMeetingActive,
          flags,
          wal: collectWalSnapshot(),
          // Per-process working-set RSS (MB) — leak-attribution / stability signal.
          procMem,
        });
      } catch (e: any) {
        console.warn('[StabilityHeartbeat] skipped:', e?.message || e);
      }
    };
    setTimeout(emit, 10_000).unref?.();
    this.stabilityHeartbeatTimer = setInterval(emit, 30_000);
    this.stabilityHeartbeatTimer.unref?.();
  }

  private sampleNativeOomTrace(memory = process.memoryUsage()): void {
    if (!nativeOomTrace.isEnabled()) return;
    nativeOomTrace.sample(
      memory,
      (() => {
        try {
          return (app.getAppMetrics?.() || []) as unknown as Array<Record<string, unknown>>;
        } catch {
          return [];
        }
      })(),
      (() => {
        const launcher = this.windowHelper?.getLauncherWindow?.();
        if (!launcher || launcher.isDestroyed()) return undefined;
        const pid = launcher.webContents.getOSProcessId();
        return pid > 0 ? { webContentsId: launcher.webContents.id, pid } : undefined;
      })(),
      { freeMemory: os.freemem(), totalMemory: os.totalmem() },
    );
  }

  private startNativeOomTraceSampling(): void {
    if (!nativeOomTrace.isEnabled() || this.nativeOomTraceTimer) return;
    // A prior incident rose from 497 MB to more than 2 GB in roughly four
    // seconds; the ordinary 30-second heartbeat cannot observe that onset.
    this.nativeOomTraceTimer = setInterval(() => this.sampleNativeOomTrace(), 1000);
    this.nativeOomTraceTimer.unref?.();
  }

  public stopNativeOomTraceSampling(): void {
    if (!this.nativeOomTraceTimer) return;
    clearInterval(this.nativeOomTraceTimer);
    this.nativeOomTraceTimer = null;
  }

  private sendToWindow(win: BrowserWindow | null | undefined, channel: string, ...args: any[]): boolean {
    if (!win || win.isDestroyed()) return false;
    try {
      nativeOomTrace.recordOutboundIpc(win.webContents.id, channel, args);
      win.webContents.send(channel, ...args);
      return true;
    } catch {
      return false;
    }
  }

  private sendToMeetingSurfaces(channel: string, ...args: any[]): void {
    const sent = new Set<number>();
    const sendOnce = (win: BrowserWindow | null | undefined) => {
      if (!win || sent.has(win.id)) return;
      if (this.sendToWindow(win, channel, ...args)) sent.add(win.id);
    };
    sendOnce(this.windowHelper.getLauncherWindow());
    sendOnce(this.windowHelper.getOverlayWindow());
    // The notepad shows the meeting's status too (capture, transcription, pause):
    // in a notepad meeting the overlay is hidden all meeting.
    sendOnce(this.notesWindowHelper?.getWindow());
  }

  /** Pause or resume transcription (the notepad's pill); only while a meeting runs. */
  public setTranscriptionPaused(paused: boolean): boolean {
    if (paused && !this.isMeetingActive) return false;
    this.transcriptionPause.setPaused(paused);
    return true;
  }

  public isTranscriptionPaused(): boolean {
    return this.transcriptionPause.isPaused();
  }

  private sendToSettingsSurfaces(channel: string, ...args: any[]): void {
    const sent = new Set<number>();
    const sendOnce = (win: BrowserWindow | null | undefined) => {
      if (!win || sent.has(win.id)) return;
      if (this.sendToWindow(win, channel, ...args)) sent.add(win.id);
    };
    sendOnce(this.settingsWindowHelper.getSettingsWindow());
    sendOnce(this.windowHelper.getLauncherWindow());
  }

  /** Push a transcript payload to the overlay's rolling-transcript bar. The launcher shows none and is sent none. */
  private emitTranscriptToSurfaces(payload: { speaker: string; text: string; timestamp: number; final: boolean; confidence: number }): void {
    const helper = this.getWindowHelper();
    this.sendToWindow(helper.getOverlayWindow(), 'native-audio-transcript', payload);
    // The notes window's transcript panel (its ^ button), only while it is open.
    if (this.notesWindowHelper?.isVisible()) {
      this.sendToWindow(this.notesWindowHelper.getWindow(), 'native-audio-transcript', payload);
    }
    // Phone mirror shows the same live transcript (no-op when it isn't running).
    try {
      PhoneMirrorService.getInstance().publishTranscript(payload);
    } catch { /* mirror only */ }
  }

  /**
   * Display-only transcript IPC with partial throttling (audit finding #7).
   * Finals flush any pending partial then send immediately (preserving order);
   * partials coalesce to latest-wins within PARTIAL_TRANSCRIPT_THROTTLE_MS so a
   * chatty STT doesn't generate near-per-token IPC to two windows. Keyed per
   * speaker so interviewer + user channels throttle independently.
   */
  private sendThrottledTranscript(payload: { speaker: string; text: string; timestamp: number; final: boolean; confidence: number }): void {
    const key = payload.speaker;
    let state = this._transcriptPartialThrottle.get(key);
    if (!state) {
      state = { timer: null, pending: null };
      this._transcriptPartialThrottle.set(key, state);
    }

    if (payload.final) {
      // meeting_ended.transcripts: a count, never the text.
      try { require('./services/FunnelTelemetry').funnelTelemetry.transcriptFinal(); } catch { /* analytics never blocks a transcript */ }
      // Cancel any pending partial — the final supersedes it — then send now.
      if (state.timer) { clearTimeout(state.timer); state.timer = null; }
      state.pending = null;
      this.emitTranscriptToSurfaces(payload);
      return;
    }

    // Partial: remember the latest and ensure a flush is scheduled.
    state.pending = payload;
    if (state.timer) return; // a flush is already pending; latest-wins
    state.timer = setTimeout(() => {
      const s = this._transcriptPartialThrottle.get(key);
      if (!s) return;
      s.timer = null;
      const p = s.pending;
      s.pending = null;
      if (p) this.emitTranscriptToSurfaces(p);
    }, AppState.PARTIAL_TRANSCRIPT_THROTTLE_MS);
  }

  /** Drop any pending throttled partials + timers (called on meeting teardown). */
  private clearTranscriptThrottle(): void {
    for (const state of this._transcriptPartialThrottle.values()) {
      if (state.timer) { clearTimeout(state.timer); state.timer = null; }
      state.pending = null;
    }
    this._transcriptPartialThrottle.clear();
  }

  private sendSttStatus(payload: any): void {
    this.sendToMeetingSurfaces('stt-status', payload);
  }

  // Public so initializeApp's startup permission checks (UX1) can emit the
  // banner symmetrically with sendSystemAudioPermissionDenied. Other in-class
  // call sites are unaffected.
  public sendAudioCaptureFailed(payload: any): void {
    // A warning that says the channel is not heard is cleared again once it
    // carries real audio (noteCaptureAudio, audio/captureRecoveryLatch.mjs).
    this._captureRecovery.noteWarning(payload);
    this.sendToMeetingSurfaces('audio-capture-failed', payload);
    if (payload?.permission && payload.channel === 'system') this.meetingAudio.permissionDenied();
  }

  // Recovery for the overlay's audio banner (2026-11-09). A "stuck" or
  // "terminal" capture warning used to stay up until its ✕, also after the
  // channel came back by itself (a re-plugged mic, a grant given mid-meeting,
  // a capture rebuilt by a route change). The data paths report each chunk of
  // an armed channel here; once it has carried real signal for a few seconds
  // the surfaces are told, on the same channel, with `recovered: true`.
  private readonly _captureRecovery = new CaptureRecoveryLatch();
  private noteCaptureAudio(channel: 'mic' | 'system', nowMs: number, hasSignal: boolean): void {
    if (!this.isMeetingActive) return;
    if (!this._captureRecovery.noteAudio(channel, nowMs, hasSignal)) return;
    console.log(`[Main] ${channel} capture is carrying audio again — clearing its warning.`);
    this.sendToMeetingSurfaces('audio-capture-failed', { channel, recovered: true, message: '', attempt: 0, maxAttempts: 0 });
  }

  // `titleKey` is the i18n key for the banner heading (see permissionTitleKey).
  // Passed as a second IPC argument rather than by wrapping `message` in an
  // object so the channel's existing payload type is unchanged for any older
  // renderer bundle still on the one-argument callback signature.
  public sendSystemAudioPermissionDenied(message: string, titleKey?: string): void {
    this.sendToMeetingSurfaces('system-audio-permission-denied', message, titleKey);
    this.meetingAudio.permissionDenied();
  }

  public broadcast(channel: string, ...args: any[]): void {
    BrowserWindow.getAllWindows().forEach(win => {
      this.sendToWindow(win, channel, ...args);
    });
  }

  /**
   * Send `model-changed` to the windows that actually listen for it.
   *
   * Two of them: the overlay (NativelyInterface renders the active model) and
   * the model selector (it highlights the current row before it closes).
   * Everything else on screen ignores the channel, and `broadcast()` reached all
   * of them — the revert path's own comment calls this out, that the
   * "'model-changed' broadcast re-renders all open windows" and had to be pushed
   * into the background so it would not stutter the Stop click. Addressing the
   * two real listeners removes the cost instead of hiding it.
   *
   * Deduped by window id: the overlay and the model selector are distinct
   * windows today, but the helpers are free to return the same one (or the same
   * window twice through different accessors), and a double send makes the
   * renderer re-render twice for one change.
   */
  public sendModelChanged(modelId: string): void {
    const targets = [
      this.getWindowHelper().getOverlayWindow(),
      this.modelSelectorWindowHelper.getWindow(),
    ];
    const seen = new Set<number>();
    for (const win of targets) {
      if (!win || win.isDestroyed()) continue;
      if (seen.has(win.id)) continue;
      seen.add(win.id);
      this.sendToWindow(win, 'model-changed', modelId);
    }
  }

  public getIsMeetingActive(): boolean {
    return this.isMeetingActive;
  }

  /** A meeting start is queued or under way (MeetingLifecycleQueue.hasPendingStart). */
  public hasPendingMeetingStart(): boolean {
    return this._meetingLifecycle.hasPendingStart();
  }

  /** The microphone the last meeting asked for (dictation opens the same one), or undefined for the default. */
  public getLastInputDeviceId(): string | undefined {
    return this._lastRequestedInputDeviceId;
  }

  public isQuitting(): boolean {
    return this._isQuitting;
  }

  public setQuitting(value: boolean): void {
    this._isQuitting = value;
    // A native crash or a freeze from here on happened while quitting (diagnostics/).
    if (value) { try { updateDiagnosticState({ phase: 'quitting' }); } catch { /* diagnostics only */ } }
  }

  /**
   * A selected local model still running from an earlier version's heavier
   * copy moves to the current one by itself, outside meetings
   * (audio/whisper/legacyCopyUpgrade.ts, issue #668). First look 90 s after
   * launch, out of the way of startup; again after every meeting.
   */
  private scheduleLegacyCopyUpgrades(): void {
    const timer = setTimeout(() => {
      try {
        const { createLegacyCopyUpgrader } = require('./audio/whisper/legacyCopyUpgrade');
        const mm = require('./audio/whisper/modelManager');
        const { resolveInferenceConfig } = require('./audio/whisper/inferenceConfig');
        const { modelPreloader } = require('./audio/whisper/modelPreloader');
        const { LocalModelDownloadService, resolveLocalModelProviderName } = require('./services/LocalModelDownloadService');
        const service = LocalModelDownloadService.getInstance();
        const settings = SettingsManager.getInstance();
        this.legacyCopyUpgrader = createLegacyCopyUpgrader({
          // The same models the startup preload warms (the provider check too).
          selectedModelIds: () => CredentialsManager.getInstance().getSttProvider() === 'local-whisper'
            ? mm.selectedLocalModelIds((key: string) => settings.get(key as any))
            : [],
          isUpgradeAvailable: (id: string) => mm.isModelUpgradeAvailable(id, resolveInferenceConfig().dtype),
          isMeetingActive: () => this.isMeetingActive,
          downloadStatus: (id: string) => service.getState(resolveLocalModelProviderName(id), id)?.status ?? null,
          start: (id: string) => service.hasProvider(resolveLocalModelProviderName(id))
            ? service.startWhenReady(resolveLocalModelProviderName(id), id)
            : Promise.resolve({ success: false, error: 'the download service is not ready' }),
          cancel: (id: string) => { service.cancel(resolveLocalModelProviderName(id), id); },
          downloadBytes: (id: string) => mm.getModelSizeBytes(id),
          freeDiskBytes: () => {
            try {
              const s = fs.statfsSync(mm.getModelsDir());
              return Number(s.bavail) * Number(s.bsize);
            } catch {
              return null;
            }
          },
          // The warm worker loaded the old copy; load the new one in its place.
          // Never during a meeting: the meeting's own worker is not the warm one.
          onUpgraded: (id: string) => {
            if (this.isMeetingActive || !modelPreloader.isWarm(id)) return;
            modelPreloader.terminate();
            modelPreloader.preload(id);
          },
          log: (message: string) => console.log(message),
        });
        service.subscribe(({ entry }: { entry: { modelId: string; status: any } }) => {
          this.legacyCopyUpgrader?.onDownloadStatus(entry.modelId, entry.status);
        });
        void this.legacyCopyUpgrader!.run();
      } catch (e: any) {
        console.warn('[AppState] Lighter-copy update check skipped:', e?.message ?? e);
      }
    }, 90_000);
    (timer as any).unref?.();
  }

  /**
   * The Pro pack meeting clock. When a pack ends and the server confirms Pro
   * went with it, the same premium-only context a deactivated licence loses is
   * cleared here (the license-status-changed broadcast is the wiring's).
   */
  private packMeetingClock() {
    return getPackMeetingClock(() => {
      try { this.getKnowledgeOrchestrator()?.setKnowledgeMode(false); } catch { /* not running */ }
      try {
        const { ModesManager } = require('./services/ModesManager');
        ModesManager.getInstance().setActiveMode(null);
        this.broadcast('modes-active-cleared');
      } catch { /* no modes */ }
    });
  }

  /** powerMonitor 'suspend' (macOS and Windows): sleep is not meeting time. */
  public packClockSuspend(): void {
    try { this.packMeetingClock().suspend(); } catch { /* billing only */ }
  }

  /** powerMonitor 'resume' (macOS and Windows). */
  public packClockResume(): void {
    try { this.packMeetingClock().resume(); } catch { /* billing only */ }
  }

  private broadcastMeetingState(): void {
    // Pauses a background model update for the meeting, resumes it after.
    try { this.legacyCopyUpgrader?.onMeetingStateChanged(this.isMeetingActive); } catch { /* an update never touches a meeting */ }
    this.broadcast('meeting-state-changed', { isActive: this.isMeetingActive });
    // A new meeting starts without the last one's phone images, as the overlay
    // starts without its attachments (session-reset).
    if (this.isMeetingActive) this.phoneImages = [];
    try {
      PhoneMirrorService.getInstance().publishMeetingState(this.isMeetingActive);
    } catch { /* mirror only */ }
  }

  // Public so the reference-file upload IPC handler can kick a retry for a
  // file that landed in 'failed'/'lexical_only' during the embedder warm-up
  // window (the boot-time scheduler only sees files that existed at start).
  public scheduleModeReferenceIndexRetry(): void {
    if (this.modeReferenceRetryPromise) return;
    const pipeline = this.ragManager?.getEmbeddingPipeline();
    if (!pipeline) return;

    this.modeReferenceRetryPromise = pipeline.waitForReady(15000).then(async () => {
      const { ModesManager } = require('./services/ModesManager');
      const modesManager = ModesManager.getInstance();
      await modesManager.retryAllLexicalOnlyFiles().catch(() => { /* logged inside */ });
    }).catch(() => { /* provider unavailable — lexical fallback remains valid */ })
      .finally(() => { this.modeReferenceRetryPromise = null; });
  }

  private async bootstrapOllamaEmbeddings() {
    this._ollamaBootstrapPromise = (async () => {
      try {
        // SKIP when a cloud embedding provider is already available. Pulling the
        // 274MB `nomic-embed-text` on first launch is pure waste for users who
        // have an OpenAI/Gemini key (the RAG pipeline resolves to that cloud
        // provider anyway), and the background pull was racing the ModelSelector
        // window's forceRestartOllama `kill -9` — leaving a "Setting up AI
        // memory… 0%" pill stuck forever. Only bootstrap Ollama embeddings when
        // there is NO cloud key, i.e. Ollama is genuinely the intended provider.
        try {
          const { CredentialsManager } = require('./services/CredentialsManager');
          const cm = CredentialsManager.getInstance();
          const hasCloudEmbeddingKey =
            !!(cm.getOpenaiApiKey() || process.env.OPENAI_API_KEY) ||
            !!(cm.getGeminiApiKey() || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY);
          // The key check alone missed the Natively key and a trial: a
          // Natively-only user got `ollama serve` (and the model pull) on every
          // launch. It also overrode a hand-picked Ollama for users with an
          // OpenAI or Gemini key.
          const { EmbeddingProviderResolver } = require('./rag/EmbeddingProviderResolver');
          const { ollamaBootstrapSkipReason } = require('./rag/ollamaBootstrapGate');
          const skipReason = ollamaBootstrapSkipReason({
            config: buildEmbeddingConfig(),
            buildCandidates: EmbeddingProviderResolver.buildCandidates,
            hasCloudEmbeddingKey,
          });
          if (skipReason) {
            console.log(`[AppState] Skipping Ollama embeddings bootstrap — ${skipReason}.`);
            return;
          }
        } catch (guardErr: any) {
          // Credential or settings lookup failed — fall through and attempt the bootstrap.
          console.warn('[AppState] Ollama bootstrap guard failed (non-fatal):', guardErr?.message);
        }

        // PHASE-2C: capability resolver — even when no cloud key is
        // configured, the user may have explicitly disabled Ollama (or
        // configured a non-Ollama local provider). Without this gate, a fresh
        // install's `spawn ollama` is wasted work that fills the log with
        // ENOENT noise and can race the ModelSelector force-restart path.
        // Only attempt to bootstrap when the user has not opted out.
        try {
          const { SettingsManager } = require('./services/SettingsManager');
          const settings = SettingsManager.getInstance();
          // Best-effort check — any missing key returns undefined and is
          // treated as "no opt-out" (the bootstrap proceeds, matching
          // pre-fix behavior). This is intentionally permissive: we only
          // short-circuit when the user has clearly said NO.
          const explicitNoOllama =
            settings.get?.('disableOllamaBootstrap') === true ||
            settings.get?.('localProvider') === 'none' ||
            settings.get?.('localProvider') === 'cloud';
          if (explicitNoOllama) {
            console.log('[AppState] Skipping Ollama embeddings bootstrap — user has opted out (disableOllamaBootstrap/localProvider).');
            return;
          }
        } catch (settingsErr: any) {
          // Settings lookup is best-effort; failure here just falls through
          // to the prior behavior.
          console.warn('[AppState] Ollama bootstrap opt-out check failed (non-fatal):', settingsErr?.message);
        }

        const { OllamaBootstrap } = require('./rag/OllamaBootstrap');
        const bootstrap = new OllamaBootstrap();

        // Fire and forget — don't await this before showing the window
        const result = await bootstrap.bootstrap('nomic-embed-text', (status: string, percent: number) => {
          // Send progress to renderer via IPC
          this.broadcast('ollama:pull-progress', { status, percent });
        });

        if (result === 'pulled' || result === 'already_pulled') {
          this.broadcast('ollama:pull-complete');
          // Re-resolve the embedding provider given that Ollama might now be available
          if (this.ragManager) {
             console.log('[AppState] Ollama model ready, re-evaluating RAG pipeline provider');
             // One shared builder — this site used to omit geminiKeys (killing key
             // rotation) and would have omitted the Natively key the same way.
             // Whether Ollama is running is not part of the config, so without
             // this the call saw "config unchanged" and stayed on the bundled
             // model until restart (code review 2026-11-21).
             this.ragManager.getEmbeddingPipeline().markConfigStale();
             this.ragManager.initializeEmbeddings(buildEmbeddingConfig());
             this.scheduleModeReferenceIndexRetry();
          }
        } else if (result === 'failed') {
          // Without it the progress stays on the start page until the app is closed.
          this.broadcast('ollama-error', { message: 'Local AI memory could not be downloaded.' });
        }
      } catch (err) {
         console.error('[AppState] Failed to bootstrap Ollama:', err);
      }
    })();
  }

  private initializeRAGManager(): void {
    try {
      const db = DatabaseManager.getInstance();
      const sqliteDb = db.getDb();

      if (sqliteDb) {
        // Credentials, the Gemini rotation pool and the provider-scope policy are
        // all assembled by buildEmbeddingConfig() now — see the note there about
        // the four sites that used to hand-roll this and had already drifted.
        this.ragManager = new RAGManager({
            db: sqliteDb,
            dbPath: db.getDbPath(),
            extPath: db.getExtPath(),
            ...buildEmbeddingConfig(),
        });
        this.ragManager.setLLMHelper(this.processingHelper.getLLMHelper());

        // Modes reference files must use the same initialized EmbeddingPipeline as
        // the main RAG stack. A private, never-initialized pipeline marks every
        // upload as lexical_only even after Gemini/Ollama embeddings are ready.
        const { ModesManager } = require('./services/ModesManager');
        const modeEmbeddingPipeline = this.ragManager.getEmbeddingPipeline();
        ModesManager.getInstance().setSharedEmbeddingPipeline(modeEmbeddingPipeline);
        // Background re-indexing tells the Modes Manager badges, as uploads do.
        ModesManager.getInstance().setReferenceIndexStatusListener((event: { modeId: string; fileId: string; phase: 'indexing' | 'done' }) => {
          BrowserWindow.getAllWindows().forEach((win) => {
            if (!win.isDestroyed()) win.webContents.send('mode-file-index-status', event);
          });
        });
        this.scheduleModeReferenceIndexRetry();

        // Context Intelligence V3: hand the engine LAZY access to the meeting
        // retriever. IntelligenceManager was constructed before this block, so a
        // provider closure is passed rather than the instance — it also means a
        // later RAGManager re-init is picked up without re-wiring.
        try {
          this.intelligenceManager?.setMeetingRagProvider?.(
            () => this.ragManager ?? null,
          );
        } catch (e) { console.warn('[AppState] V3 meeting RAG wiring skipped:', e); }

        // A meeting's summary goes into search when its notes are SAVED, not
        // when the meeting ends (the notes do not exist yet at that point). The
        // listener reads this.ragManager lazily, like the provider above, so a
        // later re-init is picked up.
        try {
          this.intelligenceManager?.setMeetingNotesSavedListener?.((meetingId: string) => {
            const rag = this.ragManager;
            if (!rag) return;
            rag.indexMeetingSummary(meetingId).catch((e: any) =>
              console.warn('[AppState] Summary indexing failed (non-fatal):', e?.message || e));
          });
          // Its transcript too, for a meeting that never had a Stop.
          this.intelligenceManager?.setMeetingRecoveredListener?.((meetingId: string) => this.ragManager?.indexRecoveredMeeting(meetingId));
        } catch (e) { console.warn('[AppState] notes-saved wiring skipped:', e); }

        // Background indexing jobs (past-meeting re-index, clean-ups, the
        // provider-switch re-index) stand down while a meeting is running. They
        // ask here rather than keep their own flag: one meeting's teardown can
        // finish after the next meeting has started.
        try {
          this.ragManager.setMeetingActiveProbe?.(() => this.isMeetingActive);
        } catch (e) { console.warn('[AppState] meeting-active wiring skipped:', e); }

        console.log('[AppState] RAGManager initialized');
      }
    } catch (error) {
      console.error('[AppState] Failed to initialize RAGManager:', error);
    }

    // Initialize Knowledge Orchestrator
    try {
      const db = DatabaseManager.getInstance();
      const sqliteDb = db.getDb();

      if (sqliteDb && KnowledgeDatabaseManagerClass && KnowledgeOrchestratorClass) {
        const knowledgeDb = new KnowledgeDatabaseManagerClass(sqliteDb);
        this.knowledgeOrchestrator = new KnowledgeOrchestratorClass(knowledgeDb);

        // Role Insight owns its own tables in the same SQLite file. It needs the
        // raw handle, which KnowledgeDatabaseManager does not expose, so it is
        // attached here. Guarded: a failure disables only Role Insight.
        try {
          this.knowledgeOrchestrator.attachRoleInsight?.(sqliteDb);
        } catch (e) {
          console.warn('[AppState] Role Insight attach skipped:', e);
        }

        // Wire up LLM functions
        const llmHelper = this.processingHelper.getLLMHelper();

        // generateContent function for LLM calls
        // Join ALL content parts (some callers — e.g. live negotiation coaching —
        // pass [{text: systemPrefix}, {text: prompt}]; reading only [0] dropped the
        // prompt). Single-item callers (extraction, script) are unaffected.
        const joinContents = (contents: any[]) =>
          (Array.isArray(contents) ? contents : [contents])
            .map((c: any) => (typeof c === 'string' ? c : c?.text || ''))
            .filter(Boolean)
            .join('\n\n');
        this.knowledgeOrchestrator.setGenerateContentFn(async (contents: any[]) => {
          return await llmHelper.generateContentStructured(joinContents(contents), { dataScopes: ['profile_history'] });
        });

        // A model on this device works on one request at a time and gives each up after two minutes.
        if (typeof this.knowledgeOrchestrator.setOneCallAtATimeFn === 'function') {
          this.knowledgeOrchestrator.setOneCallAtATimeFn(() => llmHelper.structuredAnswersOneAtATime());
        }
        if (typeof this.knowledgeOrchestrator.setAnswersAtOnceFn === 'function') {
          this.knowledgeOrchestrator.setAnswersAtOnceFn(() => llmHelper.structuredAnswersAtOnce());
        }

        // Low-latency generation for LIVE negotiation coaching (spoken in real
        // time): Flash-first chain so the tactical note appears fast. The AOT
        // negotiation script + all extraction keep the quality-first fn above.
        if (typeof this.knowledgeOrchestrator.setLiveCoachingContentFn === 'function') {
          this.knowledgeOrchestrator.setLiveCoachingContentFn(async (contents: any[]) => {
            // Deliberately NOT on the fast path - this returns a tacticalNote + exactScript the user reads
            // and says aloud, so it is not an "invisible call". The fast rung also caps
            // output at 256 tokens, and a truncated coaching JSON degrades to a canned
            // fallback mid-negotiation with nothing pointing at the setting that caused it.
            return await llmHelper.generateContentStructured(joinContents(contents), { dataScopes: ['profile_history'] });
          });
        }

        // Company-research search provider (Tavily key → Natively API → none),
        // resolved per AOT run so keys added/changed mid-session take effect.
        // Same cascade the manual profile:research-company handler uses; without
        // this the JD-upload AOT pipeline always fell back to LLM-only dossiers.
        if (typeof this.knowledgeOrchestrator.setSearchProviderResolver === 'function') {
          const {
            resolveCompanySearchProvider,
          } = require('./services/resolveCompanySearchProvider');
          this.knowledgeOrchestrator.setSearchProviderResolver(resolveCompanySearchProvider);
        }

        // Is company research appropriate in the active mode? (Routing audit,
        // 2026-09-04.) The orchestrator's dossier gate was mode-blind, so a
        // Team Meet or Lecture turn containing a bare token like "reviews" or
        // "funding" could put a query on the wire to an external search
        // provider whenever a JD was still loaded from an earlier session.
        //
        // In exactly those modes the result is discarded: the intercept gate in
        // LLMHelper runs AFTER processQuestion returns, so the research had
        // already happened and its output was thrown away. The call could never
        // change the answer, only leak the query and spend the budget.
        //
        // Reuses the SAME predicate as that gate, so the two cannot drift: the
        // modes that discard the result are exactly the modes that no longer
        // request it. Resolved per call because the user switches modes
        // mid-session. Optional-capability guard matches the sibling wiring
        // above, so an older premium build without the setter is unaffected.
        if (typeof this.knowledgeOrchestrator.setCompanyResearchAllowedFn === 'function') {
          this.knowledgeOrchestrator.setCompanyResearchAllowedFn(() => {
            try {
              // Local require, matching every other ModesManager use in this
              // file: the module is not statically imported here.
              const { ModesManager } = require('./services/ModesManager');
              return ModesManager.getInstance().isPremiumKnowledgeInterceptAllowed();
            } catch {
              // Never let a mode-lookup failure disable a paid capability.
              return true;
            }
          });
        }

        // Embedding function — lazily delegate to the cascaded EmbeddingPipeline
        // (OpenAI → Gemini → Ollama → Local bundled model).
        // We await waitForReady() so uploads during boot wait for the pipeline
        // instead of immediately throwing 'not ready'.
        const self = this;
        const embedWithProducerMetadata = async (text: string) => {
          const pipeline = self.ragManager?.getEmbeddingPipeline();
          if (!pipeline) throw new Error('RAG pipeline not available');
          await pipeline.waitForReady();
          return await pipeline.getEmbeddingWithFallback(text);
        };
        this.knowledgeOrchestrator.setEmbedFn(async (text: string) => {
          return (await embedWithProducerMetadata(text)).embedding;
        });
        if (typeof this.knowledgeOrchestrator.setEmbedWithMetadataFn === 'function') {
          this.knowledgeOrchestrator.setEmbedWithMetadataFn(embedWithProducerMetadata);
        }
        // Ingest embeds its nodes a BATCH at a time through this (2026-09-19): ten
        // concurrent single-text requests per batch drew 429s from the embed route
        // and silently demoted a whole résumé's nodes to the bundled model's space.
        if (typeof (this.knowledgeOrchestrator as any).setEmbedBatchWithMetadataFn === 'function') {
          (this.knowledgeOrchestrator as any).setEmbedBatchWithMetadataFn(async (texts: string[]) => {
            const pipeline = self.ragManager?.getEmbeddingPipeline();
            if (!pipeline) throw new Error('RAG pipeline not available');
            await pipeline.waitForReady();
            return await pipeline.getEmbeddingsWithFallback(texts);
          });
        }
        // Report the active document-embedder's composite space so the orchestrator
        // can detect knowledge nodes embedded in an OLD space (e.g. after a
        // gemini-embedding-001 → -2 upgrade) and re-embed them, instead of silently
        // comparing v1 node vectors against v2 query vectors (same dims = no dim guard).
        if (typeof this.knowledgeOrchestrator.setActiveSpaceFn === 'function') {
          this.knowledgeOrchestrator.setActiveSpaceFn(() => {
            return self.ragManager?.getEmbeddingPipeline()?.getActiveSpaceKey();
          });
        }
        if (typeof this.knowledgeOrchestrator.setEmbedQueryFn === 'function') {
          this.knowledgeOrchestrator.setEmbedQueryFn(async (text: string) => {
            const pipeline = self.ragManager?.getEmbeddingPipeline();
            if (!pipeline) throw new Error('RAG pipeline not available');
            await pipeline.waitForReady();
            return await pipeline.getEmbeddingForQuery(text);
          });
        }
        // Fast on-device query embedder for the latency-critical knowledge path.
        // The orchestrator dimension-checks `dimensions` against the index and
        // only uses `embed` (bundled MiniLM, ~10ms) when compatible — otherwise
        // it falls back to the cloud embedFn above so retrieval stays correct.
        if (typeof this.knowledgeOrchestrator.setFastQueryEmbedFn === 'function') {
          this.knowledgeOrchestrator.setFastQueryEmbedFn(() => {
            const pipeline = self.ragManager?.getEmbeddingPipeline();
            return {
              dimensions: pipeline?.localDimensions ?? null,
              // Composite space of the local embedder — the orchestrator gates the
              // fast path on space identity (not just dimension), so a same-dim but
              // different-space collision can't silently produce garbage similarity.
              space: pipeline?.localSpaceKey ?? null,
              embed: async (text: string) => {
                if (!pipeline) return null;
                // Await readiness so the FIRST cold-session question still gets the
                // local fast path (the local fallback provider is only assigned
                // once the pipeline finishes init). Without this, the very query
                // prewarm targets would silently fall back to the cloud embedder.
                // Swallow errors — getEmbeddingForQueryLocalOnly returns null on
                // any failure and the orchestrator falls back to embedFn.
                try { await pipeline.waitForReady(); } catch { /* fall through */ }
                return await pipeline.getEmbeddingForQueryLocalOnly(text);
              },
            };
          });
        }

        // Kick a knowledge re-embed once the embedding pipeline is ready. CRITICAL:
        // the orchestrator's constructor fires refreshCache()→ensureEmbeddingSpace()
        // BEFORE setActiveSpaceFn is wired above, so that initial pass no-ops (no active
        // space yet). Without this explicit kick, a v1→v2 model upgrade would leave the
        // resume/JD nodes stranded in the old space — _spaceGatedNodes would exclude them
        // and semantic retrieval would silently return nothing until the user re-uploaded.
        // This is the knowledge-base analogue of RAGManager.scheduleAutoReindex's self-heal.
        if (typeof this.knowledgeOrchestrator.ensureEmbeddingSpace === 'function') {
          const ko = this.knowledgeOrchestrator;
          (async () => {
            try {
              await self.ragManager?.getEmbeddingPipeline()?.waitForReady();
              await ko.ensureEmbeddingSpace();
            } catch (e: any) {
              console.warn('[main] Knowledge ensureEmbeddingSpace kick failed (non-fatal):', e?.message || e);
            }
          })();
        }

        // Phase 1: transcript-aware intent hint. The orchestrator (premium) has
        // no SessionTracker reference (package boundary), so the app layer reads
        // the rolling ~180s transcript here and hands back a lightweight verdict.
        // We inspect only the last 1-2 INTERVIEWER turns for comp evidence — NOT
        // the whole window (that caused topic-bleed) and NOT the candidate's own
        // typed question (classified separately). Cheap + synchronous.
        if (typeof this.knowledgeOrchestrator.setConversationContextProvider === 'function') {
          this.knowledgeOrchestrator.setConversationContextProvider(() => {
            if (!textHasCompEvidence) return null;
            try {
              const items = self.intelligenceManager?.getContext(180) ?? [];
              const interviewerTurns = items.filter((i: any) => i.role === 'interviewer');
              const lastTwo = interviewerTurns.slice(-2);
              const lastInterviewerTurn = lastTwo.length ? lastTwo[lastTwo.length - 1].text : undefined;
              const recentInterviewerComp = lastTwo.some((i: any) => textHasCompEvidence!(i.text));
              return { recentInterviewerComp, lastInterviewerTurn };
            } catch {
              return null;
            }
          });
        }

        // Attach KnowledgeOrchestrator to LLMHelper
        llmHelper.setKnowledgeOrchestrator(this.knowledgeOrchestrator);

        // Restore persisted toggle states so UI reflects what the user left them as.
        // NOTE: groqFastTextMode is now restored unconditionally in the AppState constructor
        // so it is not repeated here.
        const sm = SettingsManager.getInstance();
        // Profile Intelligence is Pro or trial (services/proAccess.ts). A licence
        // or trial that ended while the app was closed leaves knowledgeMode true
        // on disk; restoring it would keep the résumé and JD in answers. The
        // setting is kept, so a renewed licence turns it back on next launch.
        let profileAllowed = false;
        try {
          const { isProOrTrialActive } = require('./services/proAccess') as typeof import('./services/proAccess');
          profileAllowed = isProOrTrialActive();
        } catch {
          profileAllowed = false;
        }
        if (sm.get('knowledgeMode') && !profileAllowed) {
          console.log('[AppState] Knowledge mode not restored: no Pro licence or active trial');
        }
        if (sm.get('knowledgeMode') && profileAllowed) {
          this.knowledgeOrchestrator.setKnowledgeMode(true);
          console.log('[AppState] Knowledge mode restored from settings');
          // Pre-warm the provider prompt cache off the hot path so the first
          // question of the session doesn't pay full cold-prefill TTFT. Gated
          // on knowledge mode being active AND a resume being present (only then
          // is a session likely imminent). Best-effort, non-blocking.
          // Not a local model: it takes GBs, and is loaded when a meeting starts.
          if (this.knowledgeOrchestrator.isKnowledgeMode() && !llmHelper.isUsingOllama()) {
            llmHelper.prewarmPromptCache().catch((_e: any): void => {});
          }
        }

        console.log('[AppState] KnowledgeOrchestrator initialized');
      }
    } catch (error) {
      console.error('[AppState] Failed to initialize KnowledgeOrchestrator:', error);
    }

    // The user's GitHub repositories (#781): resume any brief build cut off by
    // the last quit. Independent of the orchestrator; it only reads the résumé's
    // GitHub login through it when one exists.
    try {
      require('./services/repoBrief').initRepoBriefs(
        () => this.knowledgeOrchestrator?.getProfileData?.() ?? null,
        // In answers only with Pro (or the trial) and Profile Intelligence on,
        // as the résumé and job description (2026-12-07).
        () => {
          const { isProOrTrialActive } = require('./services/proAccess') as typeof import('./services/proAccess');
          return isProOrTrialActive() && this.knowledgeOrchestrator?.isKnowledgeModeSwitchedOn?.() === true;
        },
      );
    } catch (error) {
      console.error('[AppState] Failed to initialize repository briefs:', error);
    }
  }

  private setupAutoUpdater(): void {
    // Keep downloads user-initiated so the renderer's "Update Now" CTA is the
    // single source of truth. Signed/packaged builds can still apply a downloaded
    // update on quit; unsigned macOS builds use the manual GitHub DMG flow.
    const autoInstall = canAutoInstall()
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = autoInstall
    console.log(
      `[AutoUpdater] autoDownload=${autoUpdater.autoDownload} ` +
      `autoInstallOnAppQuit=${autoUpdater.autoInstallOnAppQuit} ` +
      `(canAutoInstall=${autoInstall}, signedBuild=${isSignedBuild()}, platform=${process.platform})`
    )

    // PHASE-2A: log current + feed config on startup so a mis-pointed `latest.yml`
    // is immediately diagnosable from the log (and from any user bug report).
    //
    // NOTE: electron-updater@6.x deprecated `getFeedURL()` — when no explicit URL
    // was set via `setFeedURL()`, the method returns the literal string
    // "Deprecated. Do not use it." instead of resolving from `package.json`.
    // Read the `publish` block directly so the diagnostic reflects truth.
    try {
      const pkgPath = path.join(app.getAppPath(), 'package.json')
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      const publish = pkg?.build?.publish || pkg?.publish
      let feedLabel: string
      if (Array.isArray(publish) && publish.length > 0) {
        // electron-builder allows a publish array (multi-channel). Log them all.
        feedLabel = publish
          .map((p: any) => `${p.provider || 'unknown'}:${p.owner ? `${p.owner}/${p.repo ?? ''}` : (p.url || '(default)')}`)
          .join(', ')
      } else if (publish && typeof publish === 'object') {
        feedLabel = `${publish.provider || 'unknown'}:${publish.owner ? `${publish.owner}/${publish.repo ?? ''}` : (publish.url || '(default)')}`
      } else if (publish) {
        feedLabel = String(publish)
      } else {
        feedLabel = 'auto (publish in package.json)'
      }
      console.log(
        `[AutoUpdater] currentVersion=${app.getVersion()} channel=${autoUpdater.channel} feed=${feedLabel}`
      )
    } catch (feedErr) {
      console.warn('[AutoUpdater] Could not read feed URL:', feedErr)
    }

    // Default to latest (stable) channel - matches latest.yml generated by electron-builder
    autoUpdater.channel = 'latest'
    // F-707: electron-updater's `channel` SETTER ends with
    // `this.allowDowngrade = true` (verified in the installed 6.x copy;
    // documented in its own JSDoc). So the line above silently disabled the
    // library-side downgrade filter that the quitAndInstall comment below says
    // it is belt-and-bracing. Nothing user-visible today only because
    // AppState.isRealUpgrade catches every downgrade — but that hand-rolled
    // numeric gate is then load-bearing, not redundant. Restore the class
    // default explicitly, AFTER the setter that clobbers it.
    autoUpdater.allowDowngrade = false
    console.log(`[AutoUpdater] Channel: ${autoUpdater.channel} (allowDowngrade=${autoUpdater.allowDowngrade})`)

    // 2026-12-17 (plan C3): update_check { result } for each finished check
    // (telemetry/accountEvents.ts). update_error stays the failure event, also for
    // download and install errors; 'error' here only for an error during a check.
    const accountEvents = require('./services/telemetry/accountEvents')
    autoUpdater.on("checking-for-update", () => {
      console.log("[AutoUpdater] Checking for update...")
      this.updateChecking = true
      this.broadcast("update-checking")
    })

    autoUpdater.on("update-available", async (info) => {
      // PHASE-2A: refuse non-upgrades (downgrade, equal, malformed). electron-updater
      // normally already filters this, but we belt-and-brace it: a stale latest.yml on
      // GitHub (or a republish with the wrong tag) must NEVER cause us to invite the
      // user to "update" to a version older than or equal to what they're running.
      const currentVersion = app.getVersion()
      const remoteVersion = (info?.version ?? '').toString().replace(/^v/, '')
      if (!AppState.isRealUpgrade(currentVersion, remoteVersion)) {
        console.warn(
          '[AutoUpdater] Ignoring non-upgrade update:',
          `current=${currentVersion} remote=${remoteVersion} channel=${autoUpdater.channel}`
        )
        this.updateAvailable = false
        this.updateDownloadState = 'idle'
        this.downloadedUpdateInfo = null
        this.updateChecking = false
        accountEvents.reportUpdateCheck('none')
        // Treat as "not available" so the UI doesn't show a stale banner.
        this.broadcast('update-not-available', {
          version: currentVersion,
          ignored: true,
          reason: 'non-upgrade',
          remote: remoteVersion
        })
        return
      }

      console.log("[AutoUpdater] Update available:", info.version)
      this.updateChecking = false
      accountEvents.reportUpdateCheck('available')
      this.updateAvailable = true
      this.updateDownloadState = 'available'
      this.downloadedUpdateInfo = null

      // Fetch structured release notes
      const releaseManager = ReleaseNotesManager.getInstance();
      const notes = await releaseManager.fetchReleaseNotes(info.version);

      // Notify renderer that an update is available with parsed notes if available
      this.broadcast("update-available", {
        ...info,
        parsedNotes: notes
      })
    })

    autoUpdater.on("update-not-available", (info) => {
      console.log("[AutoUpdater] Update not available:", info.version)
      this.updateChecking = false
      accountEvents.reportUpdateCheck('none')
      this.updateAvailable = false
      this.updateDownloadState = 'idle'
      this.downloadedUpdateInfo = null
      this.broadcast("update-not-available", info)
    })

    autoUpdater.on("error", (err) => {
      // update_error → our server (desktopRelay.ts): what failed, scrubbed of
      // folders and addresses. Most of these errors have no code of their own.
      try {
        const said = errorFields(err) as Record<string, unknown>;
        require('./services/telemetry/TelemetryService').telemetryService.track({
          name: 'update_error', status: 'error',
          properties: {
            error_type: said.error_type || 'Error', code: String((err as any)?.code ?? '').slice(0, 40), platform: process.platform,
            error_message: said.error_message,
            ...(said.http_status ? { http_status: said.http_status } : {}),
          },
        });
      } catch { /* telemetry never blocks the updater */ }
      if (this.updateChecking) { this.updateChecking = false; accountEvents.reportUpdateCheck('error') }
      console.error("[AutoUpdater] Error:", err)
      this.updateDownloadState = this.updateAvailable ? 'available' : 'idle'
      this.updateDownloadPromise = null
      // Include more details in the error message for debugging
      const errorMessage = err.message || err.toString() || 'Unknown update error'
      this.broadcast("update-error", errorMessage)
    })

    autoUpdater.on("download-progress", (progressObj) => {
      let log_message = "Download speed: " + progressObj.bytesPerSecond
      log_message = log_message + " - Downloaded " + progressObj.percent + "%"
      log_message = log_message + " (" + progressObj.transferred + "/" + progressObj.total + ")"
      console.log("[AutoUpdater] " + log_message)
      this.lastUpdateProgressTotal = progressObj.total
      this.broadcast("download-progress", progressObj)
    })

    autoUpdater.on("update-downloaded", (info) => {
      console.log("[AutoUpdater] Update downloaded:", info.version)
      accountEvents.reportUpdateDownloaded(info?.version)
      let downloadedFileBytes: number | null = null
      try {
        downloadedFileBytes = fs.statSync(info.downloadedFile).size
      } catch { /* summary reports the size as unknown */ }
      console.log(`[AutoUpdater] ${summarizeUpdateDownload(this.lastUpdateProgressTotal, downloadedFileBytes).message}`)
      this.updateDownloadState = 'downloaded'
      this.updateDownloadPromise = null
      // info.filePath is the public path of the staged update zip from Squirrel.Mac.
      // Use it over the private downloadedUpdateHelper.file API (see quitAndInstallUpdate).
      this.downloadedUpdateInfo = { ...info, updateFile: (info as any).filePath }
      this.broadcast("update-downloaded", this.downloadedUpdateInfo)
    })

    // Start checking for updates with a 10-second delay
    setTimeout(() => {
      if (process.env.NODE_ENV === "development") {
        console.log("[AutoUpdater] Development mode: Skipping auto check (use manual button)");
      } else if (this.isUndetectable) {
        // Stealth: no automatic egress (GitHub releases check). The manual
        // "check for updates" button stays user-initiated and untouched.
        console.log("[AutoUpdater] Undetectable mode: Skipping auto check (manual button still works)");
      } else if (app.isPackaged && !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) {
        // Every release has this file (electron-builder writes it for the
        // installer, zip and dmg targets); a copy packed with the "dir" target
        // has not, and the check could only fail (28 errors of 3 copies in two
        // days, 2026-12-28). The manual button still says so.
        console.log("[AutoUpdater] No app-update.yml, so not a release: Skipping auto check");
        accountEvents.reportUpdateCheck('no_update_file');
      } else {
        autoUpdater.checkForUpdatesAndNotify().catch(err => {
          console.error("[AutoUpdater] Failed to check for updates:", err);
        });
      }
    }, 10000);
  }

  private async checkForUpdatesManual(): Promise<void> {
    try {
      console.log('[AutoUpdater] Checking for updates manually via GitHub API...');
      const releaseManager = ReleaseNotesManager.getInstance();
      // Fetch latest release
      const notes = await releaseManager.fetchReleaseNotes('latest');

      if (notes) {
        const currentVersion = app.getVersion();
        const latestVersionTag = notes.version; // e.g., "v1.2.0" or "1.2.0"
        const latestVersion = latestVersionTag.replace(/^v/, '');

        console.log(`[AutoUpdater] Manual Check: Current=${currentVersion}, Latest=${latestVersion}`);

        if (this.isVersionNewer(currentVersion, latestVersion)) {
          console.log('[AutoUpdater] Manual Check: New version found!');
          require('./services/telemetry/accountEvents').reportUpdateCheck('available');
          this.updateAvailable = true;
          this.updateDownloadState = 'available';
          this.downloadedUpdateInfo = null;

          // Mock an info object compatible with electron-updater
          const info = {
            version: latestVersion,
            files: [] as any[],
            path: '',
            sha512: '',
            releaseName: notes.summary,
            releaseNotes: notes.fullBody
          };

          // Notify renderer
          this.broadcast("update-available", {
            ...info,
            parsedNotes: notes
          });
        } else {
          console.log('[AutoUpdater] Manual Check: App is up to date.');
          require('./services/telemetry/accountEvents').reportUpdateCheck('none');
          this.updateAvailable = false;
          this.updateDownloadState = 'idle';
          this.downloadedUpdateInfo = null;
          this.broadcast("update-not-available", { version: currentVersion });
        }
      }
    } catch (err) {
      console.error('[AutoUpdater] Manual update check failed:', err);
      require('./services/telemetry/accountEvents').reportUpdateCheck('error');
    }
  }

  private isVersionNewer(current: string, latest: string): boolean {
    // EC-01 fix: strip pre-release suffixes (e.g. "2.1.0-beta.1" → "2.1.0")
    // before splitting so Number() never returns NaN on comparison.
    const stripPre = (v: string) => v.replace(/-.*$/, '');
    const c = stripPre(current).split('.').map(Number);
    const l = stripPre(latest).split('.').map(Number);

    for (let i = 0; i < 3; i++) {
      const cv = c[i] || 0;
      const lv = l[i] || 0;
      if (lv > cv) return true;
      if (lv < cv) return false;
    }
    // F-708: same equal-after-stripping case as isRealUpgrade — a prerelease is
    // older than the stable of the same version, so beta -> stable is newer.
    if (/-/.test(current) && !/-/.test(latest)) return true;
    return false;
  }

  /**
   * PHASE-2A: Is `remote` strictly newer than `current` (both semver-ish)?
   *
   * Used as the GATE on the production autoUpdater path so a stale or repointed
   * `latest.yml` can never invite the user to "update" to a version <= theirs.
   *
   * Rules:
   *   - Accept only well-formed X[.Y[.Z[.B]]] (digits). Anything else → false.
   *   - Leading 'v' (e.g. "v2.8.0") and pre-release suffixes ("2.8.0-beta.1") are
   *     stripped before comparison so a stable build never accepts a beta as a
   *     downgrade (and vice versa).
   *   - Strict greater-than. Equal or older → false.
   */
  static isRealUpgrade(current: string, remote: string): boolean {
    const stripPre = (v: string) => v.replace(/^v/, '').replace(/-.*$/, '')
    const parse = (v: string): number[] | null => {
      const parts = stripPre(v).split('.')
      if (parts.length < 1 || parts.length > 4) return null
      const out: number[] = []
      for (const p of parts) {
        if (!/^\d+$/.test(p)) return null
        const n = parseInt(p, 10)
        if (!Number.isFinite(n) || n < 0) return null
        out.push(n)
      }
      // Pad to 4 parts for stable comparison (major.minor.patch.build).
      while (out.length < 4) out.push(0)
      return out
    }
    const c = parse(current)
    const r = parse(remote)
    if (!c || !r) return false
    for (let i = 0; i < 4; i++) {
      if (r[i] > c[i]) return true
      if (r[i] < c[i]) return false
    }
    // F-708: numerically equal after stripping pre-release suffixes. Stripping
    // BOTH operands makes 2.1.0-beta.2 -> 2.1.0 compare equal, so a user on a
    // prerelease was told "update not available" for the matching stable and
    // stayed stuck until the next minor. Prereleases DO ship here (tags
    // v2.1.0-beta.1/.2, generateUpdatesFilesForAllChannels: true).
    // A prerelease is by definition older than the stable of the same version,
    // so prerelease -> stable is a real upgrade. Every other equal case
    // (stable -> stable, stable -> prerelease, prerelease -> same prerelease)
    // stays false, preserving the downgrade protection this method exists for.
    const isPre = (v: string) => /-/.test(v.replace(/^v/, ''))
    if (isPre(current) && !isPre(remote)) return true
    return false
  }

  public async quitAndInstallUpdate(): Promise<void> {
    // PHASE-2A: belt-and-brace guard against applying a downgrade or no-op update.
    // The `update-downloaded` path can only be reached after `update-available`
    // passed isRealUpgrade, but renderer/UI bugs could call this IPC directly.
    const currentVersion = app.getVersion()
    const downloadedVersion = (this.downloadedUpdateInfo?.version ?? '').toString().replace(/^v/, '')
    if (!downloadedVersion) {
      console.error('[AutoUpdater] quitAndInstall called but no downloaded update info')
      return
    }
    if (!AppState.isRealUpgrade(currentVersion, downloadedVersion)) {
      console.warn(
        '[AutoUpdater] Refusing to apply non-upgrade update:',
        `current=${currentVersion} downloaded=${downloadedVersion}`
      )
      this.broadcast('update-error', `Refusing non-upgrade update (${currentVersion} → ${downloadedVersion})`)
      return
    }
    console.log('[AutoUpdater] quitAndInstall called - applying update...')

    // Real in-place install + relaunch. Available on signed macOS builds and on
    // all packaged Windows/Linux builds (see canAutoInstall()). Squirrel.Mac will
    // unpack the staged ZIP, swap the .app, and relaunch.
    if (canAutoInstall()) {
      console.log('[AutoUpdater] Performing real quitAndInstall (signed/auto-installable build)')
      // PHASE-2E: tag this quit so the next-launch marker doesn't report it
      // as a "previous session crashed" event.
      try {
        const { LifecycleTracker } = require('./utils/lifecycleTracker');
        LifecycleTracker.getInstance().setQuitReason('updater-quit-install', {
          fromVersion: app.getVersion(),
          toVersion: downloadedVersion,
        });
      } catch { /* best-effort */ }
      setImmediate(() => {
        try {
          // isSilent=false (show installer UI on Windows), forceRunAfter=true (relaunch).
          autoUpdater.quitAndInstall(false, true)
        } catch (err) {
          console.error('[AutoUpdater] quitAndInstall failed:', err)
          app.exit(0)
        }
      })
      return
    }

    // FALLBACK (unsigned macOS / non-installable build): we can't swap+relaunch in
    // place, so open the folder holding the downloaded update and quit so the user
    // can install it by hand.
    if (process.platform === 'darwin') {
      try {
        // Prefer the public info.filePath from the update-downloaded event where
        // available. Fall back to the private API only if for some reason the event
        // path is absent (shouldn't happen for a packaged build).
        // F-710: actually USE the public path captured on update-downloaded.
        // It was stored specifically to avoid the private APIs (see the
        // assignment in the update-downloaded handler) and then never read
        // anywhere, leaving this fallback wholly dependent on two undocumented
        // electron-updater internals — if either is renamed in a minor bump,
        // updateFile is undefined, shell.openPath is skipped, and the app just
        // quits leaving the user with no file and no message.
        const updateFile =
          this.downloadedUpdateInfo?.updateFile ??
          (autoUpdater as any).downloadedUpdateHelper?.file ??
          (autoUpdater as any).updateInfo?.filePath ??
          undefined
        console.log('[AutoUpdater] Downloaded update file:', updateFile)

        if (updateFile) {
          const updateDir = path.dirname(updateFile)
          // Open the directory containing the update in Finder
          await shell.openPath(updateDir)
          console.log('[AutoUpdater] Opened update directory:', updateDir)

          // Quit the app so user can install new version
          setTimeout(() => app.quit(), 1000)
          return
        }
      } catch (err) {
        console.error('[AutoUpdater] Failed to open update directory:', err)
      }

      // openPath failed or updateFile was absent — just quit so the user can
      // manually find the staged zip in ~/Library/Caches/electron-update/…
      // or redownload from GitHub releases. Never call quitAndInstall on an
      // unsigned macOS build — Squirrel.Mac will fail silently.
      setTimeout(() => app.quit(), 1000)
      return
    }

    // Last-resort fallback: Windows/Linux — quitAndInstall works there without a
    // Developer ID signature because NSIS/Squirrel handles it differently.
    setImmediate(() => {
      try {
        autoUpdater.quitAndInstall(false, true)
      } catch (err) {
        console.error('[AutoUpdater] quitAndInstall failed:', err)
        app.exit(0)
      }
    })
  }

  /** Whether this build can do a real in-place auto-install (see canAutoInstall()). */
  public canAutoUpdate(): boolean {
    return canAutoInstall()
  }

  public async checkForUpdates(): Promise<void> {
    console.log('[AutoUpdater] Manual check for updates requested')
    try {
      // Use app.isPackaged, not NODE_ENV, matching every other updater gate in
      // this file (see canAutoInstall()) — a stray NODE_ENV=development in a
      // packaged build's environment must not silently downgrade the real
      // electron-updater flow to the manual GitHub-API-only check.
      if (!app.isPackaged) {
        await this.checkForUpdatesManual()
      } else {
        await autoUpdater.checkForUpdatesAndNotify()
      }
    } catch (err: any) {
      console.error('[AutoUpdater] checkForUpdates failed:', err)
      const errorMessage = err.message || err.toString() || 'Update check failed'
      this.broadcast("update-error", errorMessage)
    }
  }

  public async downloadUpdate(): Promise<void> {
    if (this.updateDownloadState === 'downloaded' && this.downloadedUpdateInfo) {
      console.log('[AutoUpdater] Download already completed — re-broadcasting downloaded update')
      this.broadcast('update-downloaded', this.downloadedUpdateInfo)
      return
    }

    if (this.updateDownloadState === 'downloading') {
      console.log('[AutoUpdater] Download already in progress — ignoring duplicate request')
      await this.updateDownloadPromise
      return
    }

    if (!this.updateAvailable) {
      const message = 'No update is currently available to download.'
      console.warn(`[AutoUpdater] ${message}`)
      this.broadcast('update-error', message)
      return
    }

    console.log('[AutoUpdater] Starting download...')
    this.updateDownloadState = 'downloading'
    this.lastUpdateProgressTotal = null
    try {
      // Errors during download are surfaced via autoUpdater.on("error") which
      // already broadcasts "update-error". Do not broadcast here to avoid duplicates.
      this.updateDownloadPromise = autoUpdater.downloadUpdate().catch(err => {
        console.error('[AutoUpdater] downloadUpdate failed:', err)
        this.updateDownloadState = this.updateAvailable ? 'available' : 'idle'
        this.updateDownloadPromise = null
        throw err
      })
      await this.updateDownloadPromise
    } catch (err: any) {
      console.error('[AutoUpdater] downloadUpdate exception:', err)
      this.updateDownloadState = this.updateAvailable ? 'available' : 'idle'
      this.updateDownloadPromise = null
    }
  }

  // New Property for System Audio & Microphone
  private systemAudioCapture: SystemAudioCapture | null = null;
  private microphoneCapture: MicrophoneCapture | null = null;
  private audioTestCapture: MicrophoneCapture | null = null; // For audio settings test
  private _audioTestStarting = false;               // P2-12: in-flight guard against concurrent calls
  private googleSTT: STTProvider | null = null; // Interviewer
  private googleSTT_User: STTProvider | null = null; // User
  // The credentials each live STT provider was built with (sttCredentialSignature).
  // Providers keep the key they were built with for the whole app run, so a key
  // saved without a provider change (trial → bought key) must rebuild them.
  private readonly _sttBuiltFor = new WeakMap<object, string>();

  /**
   * Transcript gap recovery (audio/sttGapRecovery.ts): the last 120 s of each
   * source's PCM, outages opened by provider errors or the stall watchdog,
   * and the missed audio transcribed again in the background and put back at
   * its original time. Per source: the provider actually running, and
   * whether its connection streams (the stall watchdog's scope).
   */
  private readonly _sttGapProvider: Record<SttSource, { effective: string; streaming: boolean }> = {
    mic: { effective: '', streaming: false },
    system: { effective: '', streaming: false },
  };
  /**
   * Mid-meeting failover (audio/sttFailover.ts), per source: while the live
   * cloud provider is down past the reconnect policy, another transcriber the
   * user set up carries the live stream until it is back.
   */
  private readonly _sttFailover: Record<SttSource, SttFailover | null> = { mic: null, system: null };
  /** Interviewer words just heard, to tell speaker bleed on the mic from the user (F-CTX-12). */
  private readonly _micEcho = new MicEchoGuard();
  /** Puts a sentence whose connection was lost into the meeting, per source; set with its provider. */
  private readonly _sttKeepCutOff: Record<SttSource, ((line: CutOffLine) => void) | null> = { mic: null, system: null };
  private readonly sttGap = new SttGapRecoveryCoordinator({
    transcribers: (source) => {
      const { buildRecoveryTranscribers } = require('./audio/sttRecoveryTranscribers');
      let localOnly = false;
      try { localOnly = !!this.processingHelper?.getLLMHelper?.()?.isLocalOnly?.(); } catch { /* not local-only */ }
      return buildRecoveryTranscribers(source, { effectiveProvider: this._sttGapProvider[source].effective, localOnly });
    },
    onRecovered: (seg) => this.insertRecoveredTranscript(seg),
    onCutOff: (source, line) => this._sttKeepCutOff[source]?.(line),
    restartStt: (source, unanswered) => {
      const stt = source === 'system' ? this.googleSTT : this.googleSTT_User;
      if (!stt || !this.isMeetingActive) return;
      // A stand-in carries the channel (sttFailover.ts): stt.stop() would end
      // it too, silently, and the failover probe already restarts the
      // primary (F-ACC-09 D2).
      if (this._sttFailover[source]?.active) return;
      stt.stop();
      stt.start();
      // Natively cannot be asked for the lost seconds afterwards, as gap recovery asks the
      // others: its new connection hears them first.
      if (!REPLAY_CAPABLE_PROVIDERS.has(this._sttGapProvider[source].effective)) for (const pcm of unanswered()) stt.write(pcm);
    },
    // Not while a stand-in carries the channel: a slow one (batch, local)
    // looks exactly like a stall.
    watchdogEnabled: (source) => this._sttGapProvider[source].streaming && !this._sttFailover[source]?.active,
    saysWhenOpen: (source) => SAYS_WHEN_OPEN.has(this._sttGapProvider[source].effective),
    // Our relay (natively-api, lib/echoGate.js); with any other provider the echo comes as text.
    holdsEchoBack: () => this._sttGapProvider.mic.effective === 'natively',
    micLineOpen: () => (this.googleSTT_User as { isLineOpen?: () => boolean } | null)?.isLineOpen?.() ?? true,
  });

  /**
   * A recovered line goes into the session at the time it was said. A recent
   * one from the other side also goes to Auto Answer, whose judge decides
   * whether it is a question (F-ACC-09 D5: a question asked during an outage
   * was never answered). Only when inserted: one the live transcript already
   * has is not judged twice.
   */
  private insertRecoveredTranscript(seg: RecoveredSegment): void {
    if (!this.isMeetingActive && !this._isDraining) return;
    const speaker = seg.source === 'system' ? 'interviewer' : 'user';
    const inserted = this.intelligenceManager.insertRecoveredTranscript({
      speaker,
      text: seg.text,
      timestamp: seg.timestamp,
      final: true,
      origin: 'stt',
      marker: 'recovered',
      sttProvider: seg.transcriberId,
      punctuationSource: punctuationSourceFor(seg.transcriberId, true),
    });
    if (!inserted) return;
    // A recovered line is transcript the meeting has too (meeting_ended.transcripts).
    try { require('./services/FunnelTelemetry').funnelTelemetry.transcriptFinal(); } catch { /* analytics never blocks a transcript */ }
    this.meetingAudio.finalLine(seg.source);
    if (this.ragManager) {
      this.ragManager.feedLiveTranscript([{ speaker, text: seg.text, timestamp: seg.timestamp }]);
    }
    // Auto Answer judges the whole clip, not the part the transcript lacked.
    if (this.isAutoAnswerActive() && !seg.mostlyKnown && recoveredLineMayBeAnswered(seg, Date.now())) {
      this.simpleAutoAnswer.ingest({
        speaker: 'interviewer',
        text: seg.heard,
        timestamp: seg.timestamp,
        final: true,
        confidence: 1,
        origin: 'stt',
        sttProvider: seg.transcriberId,
        punctuationSource: punctuationSourceFor(seg.transcriberId, true),
      } as any);
    }
  }
  // ── AUTO ANSWER (Settings > General, default OFF) ────────────────────────
  // `handleSuggestionTrigger` — the method IntelligenceEngine documents as
  // "the primary auto-trigger path" — had no production caller: the only call
  // site was the __e2e__:ask harness. The speculative prefetch that runs on
  // interviewer PARTIALS never reaches the UI by design (runWhatShouldISay
  // returns silently when `speculative`), it only warms a cache that
  // handleSuggestionTrigger was supposed to consume. So automatic answers were
  // dead in production and every answer came from the hotkey.
  //
  // The trigger is a FINAL interviewer transcript, NOT the native VAD's
  // `speech_ended`. Driving it off the VAD fires `speech_hangover` (600 ms for
  // system audio) + debounce after the audio stops, and `getLastInterviewerTurn()`
  // only ever returns a FINAL turn (SessionTracker.addTranscript returns null on
  // !final). For the REST providers `speech_ended` is what *starts* the upload
  // (RestSTT.notifySpeechEnded), so the final cannot exist yet by construction,
  // and streaming providers lose the race intermittently. Firing with a stale
  // turn is worse than not firing: handleSuggestionTrigger Jaccard-compares it
  // against the in-flight speculative run, rejects on the mismatch, bumps
  // currentGenerationId — cancelling the correctly-prefetched answer — and then
  // generates one for the PREVIOUS question.
  /**
   * The DEFAULT engine (user decision 2026-08-25): "legacy trigger, judge
   * brain" — interviewer stoppage → one judge call → dispatch/offer/silent.
   * See SimpleAutoAnswer.ts. V3 stays reachable via
   * NATIVELY_AUTO_ANSWER_ENGINE=v3 for A/B.
   */
  /**
   * DEV-ONLY transcript trace. Every routine log in this app carries lengths
   * and reasons, never words (pinned by SensitiveLogRedaction), which makes a
   * live run hard to read: you can see that a candidate was judged, not WHAT
   * was judged. This is the one deliberate exception, and it reuses the
   * Context-Intelligence content gate rather than adding a second concept —
   * dev build AND NATIVELY_CONTEXT_DEBUG=verbose AND
   * NATIVELY_CONTEXT_DEBUG_INCLUDE_CONTENT=1, evaluated per call so toggling
   * the setting needs no restart, and failing CLOSED when unbound or packaged.
   */
  private contentTraceEnabled(): boolean {
    try {
      const { getContentInclusionEnabled } = require('./context-intelligence/debug/debug-config');
      return getContentInclusionEnabled() === true;
    } catch { return false; }
  }

  private readonly simpleAutoAnswer = loadAutoAnswerPremium().createEngine({
    // Pro, trial, or a free user who shares training data (autoAnswerAccess.ts).
    // Checked per decision, so a licence that lapses or consent that is
    // withdrawn mid-meeting stops the next answer, not just the next toggle.
    isEnabled: () => this.isAutoAnswerActive(),
    isMeetingActive: () => this.isMeetingActive,
    meetingGeneration: () => this._meetingGeneration,
    engineAccepting: () => this.intelligenceManager.canAutoAnswer(),
    answerStreamActive: () => this.intelligenceManager.isAnswerStreaming(),
    // 180 s — the SAME window the answer itself is written from
    // (IntelligenceEngine's getContext(180)). At 60 s the judge could not see
    // the problem statement when ruling on a follow-up two minutes later,
    // while the answer could; the offline benches all ran on the wider view.
    recentTurns: () => this.intelligenceManager.getLiveTranscriptBrain().getHotWindow(180) as any,
    logContent: (label: string, text: string) => {
      if (!this.contentTraceEnabled()) return;
      console.log(`[AutoAnswer:text] ${label}\n    “${text}”`);
    },
    dispatch: (question, { reuseSpeculative }) => {
      return this.intelligenceManager.runAutoAnswer(question, { reuseSpeculative }).catch((error) => {
        console.warn('[Main] Automatic interviewer answer failed:', error);
      });
    },
    cancelAutomaticAnswer: (reason) => this.intelligenceManager.cancelAutomaticAnswer(reason),
    // Speculative prefetch (2026-08-25): key the engine's own interim
    // speculation to this candidate, and let the engine start the answer while
    // the judge is still deciding. Since 2026-12-12 Auto Answer decides first
    // and then generates: without prefetchAnswer the engine starts no answer
    // until the decider has said to answer (autoAnswerDraftsAhead).
    noteCandidate: (id, gen) => this.intelligenceManager.noteAutoAnswerCandidate(id, gen),
    speculativeSnapshot: () => this.intelligenceManager.getSpeculativeSnapshot(),
    ...(autoAnswerDraftsAhead(process.env) ? {
      prefetchAnswer: (id, text) => this.intelligenceManager.prefetchAutoAnswer(id, text),
    } : {}),
    // Decide first, then generate at once: a "yes" verdict held for the
    // turn-end timer starts the answer, and the commit shows it.
    ...(autoAnswerStartsAtVerdict(process.env) ? {
      startHeldAnswer: (id: string, text: string) => this.intelligenceManager.prefetchAutoAnswer(id, text),
    } : {}),
    // The retrieval query's embedding, started when the interviewer stops rather
    // than when the final lands (~0.7 s later). Filler words are stripped as the
    // orchestrator strips them from the question, so the texts line up.
    warmQuery: (text) => {
      try {
        const { stripSttFillers } = require('./context-intelligence/question/turn-classifier');
        this.ragManager?.getEmbeddingPipeline()?.warmQueryEmbedding(stripSttFillers(text) || text);
      } catch { /* speculative */ }
    },
    ...((process.env.NATIVELY_AUTO_ANSWER_JUDGE || '').toLowerCase() === 'off' ? {} : {
      // The decision cascade (premium/electron/autoAnswer/decider) wraps the LLM judge. Packaged
      // builds default to NATIVELY_AUTO_ANSWER_DECIDER=off, which calls the judge exactly as
      // before; shadow (the dev default) keeps the judge authoritative and only records the
      // decider beside it.
      judgeCandidate: async (req, signal) => await this.autoAnswerDecider().judgeCandidate(req, signal),
    }),
    modeName: () => {
      try {
        const { ModesManager } = require('./services/ModesManager');
        return ModesManager.getInstance().getActiveMode()?.name ?? null;
      } catch { return null; }
    },
    // Who the USER is, so "Raj, can you…" in a team meet stays quiet: the
    // active résumé's name, else the connected Calendar account's.
    userName: () => this.currentUserName(),
    telemetry: (event) => {
      try {
        const { telemetryService } = require('./services/telemetry/TelemetryService');
        const { name, meetingGeneration, provider, ...properties } = event;
        telemetryService.track({ name, provider, properties: { meetingGeneration, ...properties } });
      } catch { /* telemetry must never break the pipeline */ }
      this.autoAnswerUsage.observe(event);
      // Every install (trial and free too): Auto Answer counts on meeting_ended (src/lib/funnel/autoAnswerMeeting.mjs).
      try {
        const { funnelTelemetry } = require('./services/FunnelTelemetry');
        funnelTelemetry.autoAnswerEvent(event, event.name === 'auto_answer_candidate' ? { mode: this.autoAnswerModeLabel(), model: () => this.autoAnswerModelVariant() } : undefined);
      } catch { /* analytics never blocks a meeting */ }
    },
    log: (line) => { if (this._verboseLogging) console.log(line); },
    // review#10 parity (2026-08-25): boot on the registry's no-mode default
    // (the stricter MEETING bar), not the compiled-in interview constants.
  }, resolveAutoAnswerThresholds(null));
  private autoAnswerEmbedder: { embed(text: string): Promise<number[]> } | null = null;
  private _autoAnswerDecider: AutoAnswerDecider | null = null;
  /**
   * The shipped, public half of the Auto Answer model (resources/models/auto-answer-decider:
   * manifest + tokenizer). Packaged: <resources>/models (extraResources, both installers).
   * Development: the repo's resources/models. The graph itself is a paid download into userData
   * (deciderModelInstaller.ts), never shipped.
   */
  private bundledDeciderResourcesDir(): string | null {
    const leaf = 'auto-answer-decider';
    const roots: string[] = [];
    if (process.resourcesPath) roots.push(path.join(process.resourcesPath, 'models'));
    try {
      const appPath = app.getAppPath();
      roots.push(path.join(appPath, 'resources', 'models'), path.join(appPath, '..', 'resources', 'models'), path.join(appPath, '..', '..', 'resources', 'models'));
    } catch { /* no app path */ }
    for (const r of roots) {
      try { if (fs.existsSync(path.join(r, leaf, 'manifest.json'))) return path.join(r, leaf); } catch { /* next */ }
    }
    return null;
  }
  private _deciderInstaller: AutoAnswerModelInstaller | null = null;
  /**
   * The Auto Answer model download (Evin 2026-11-13): private, for any Natively API key, a
   * standalone Pro licence, a live free trial, or any install with a signed install token
   * (Evin 2026-12-13: it downloads in the background at first launch; the server caps trial and
   * install links at 3 a day). Which graph comes from deciderRuntime.ts
   * (int8 on onnxruntime 1.24.3 in a utility process; 4-bit on Intel Macs and macOS 13).
   */
  public deciderInstaller(): AutoAnswerModelInstaller {
    if (this._deciderInstaller) return this._deciderInstaller;
    const { nativelyApiBase } = require('./services/nativelyApiBase') as typeof import('./services/nativelyApiBase');
    const { TRIAL_SENTINEL_KEY } = require('./config/constants') as typeof import('./config/constants');
    this._deciderInstaller = loadAutoAnswerPremium().createModelInstaller({
      bundledDir: this.bundledDeciderResourcesDir() ?? path.join(process.resourcesPath || app.getAppPath(), 'models', 'auto-answer-decider'),
      installRoot: path.join(app.getPath('userData'), 'models', 'auto-answer-decider'),
      platform: process.platform,
      arch: process.arch,
      release: os.release(),
      apiBase: nativelyApiBase(),
      credential: () => {
        // A key or licence is sent only while it still counts as paid (review 2026-12-14): a refused
        // key or a lapsed licence would get 401/403 from the server, which never tries the install
        // token, so a free sharer with a dead key saved would never get the model. Not yet accepted
        // (a fresh key, a failed first check): the install token below still fetches it.
        try {
          const key = require('./services/CredentialsManager').CredentialsManager.getInstance().getNativelyApiKey();
          if (typeof key === 'string' && key.trim() && key !== TRIAL_SENTINEL_KEY && this.acceptedNativelyKeyPresent()) return { kind: 'api_key', key: key.trim() };
        } catch { /* no credentials store */ }
        try {
          const { isLicencePremium } = require('./services/proAccess') as typeof import('./services/proAccess');
          const { LicenseManager } = require('../premium/electron/services/LicenseManager');
          const lic = isLicencePremium() ? LicenseManager.getInstance().getProLicenceForDownload?.() : null;
          if (lic) return { kind: 'pro', key: lic.key, provider: lic.provider };
        } catch { /* open-source build: no premium module */ }
        try {
          const cm = require('./services/CredentialsManager').CredentialsManager.getInstance();
          const { trialTimeIsUp } = require('./services/proAccess') as typeof import('./services/proAccess');
          if (cm.getNativelyApiKey() === TRIAL_SENTINEL_KEY && !trialTimeIsUp()) {
            const token = cm.getTrialToken();
            if (typeof token === 'string' && token.trim()) return { kind: 'trial', key: token.trim() };
          }
        } catch { /* no credentials store */ }
        // Any install (Evin 2026-12-13): a free user who shares transcripts has no key, licence or
        // trial, and an ended trial's token is refused. The signed install token is fetched when the
        // download starts; it registers the install only, so it works with Usage statistics off.
        try {
          const installId = require('./services/InstallPingManager').getOrCreateInstallId();
          if (typeof installId === 'string' && installId) {
            return {
              kind: 'install',
              installId,
              token: () => require('./services/FunnelTelemetry').funnelTelemetry.installToken(installId),
            };
          }
        } catch { /* no install id */ }
        return null;
      },
      log: { info: (m) => console.log(m), warn: (m) => console.warn(m) },
    });
    return this._deciderInstaller;
  }

  private _deciderSavings: AutoAnswerSavingsLedger | null = null;
  /** Judge calls and local decisions per day, for the Settings before/after card (numbers only). */
  public deciderSavings(): AutoAnswerSavingsLedger {
    if (this._deciderSavings) return this._deciderSavings;
    let file: string | null = null;
    try { file = path.join(app.getPath('userData'), 'auto-answer-savings.json'); } catch { /* no userData */ }
    this._deciderSavings = loadAutoAnswerPremium().createSavingsLedger({ file });
    return this._deciderSavings;
  }

  /**
   * Download the Auto Answer model. Settings' Download and the background
   * install share this: progress goes to every window (the Settings card), and
   * a finished install starts the before/after card and the next decider.
   */
  public async installAutoAnswerModel(signal?: AbortSignal) {
    const send = (install: unknown) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('auto-answer-model:progress', install);
      }
    };
    const result = await this.deciderInstaller().install(send, signal);
    if (result.state === 'installed') {
      this.deciderSavings().markInstalled();
      this.resetAutoAnswerDecider();
      // The older copy that decided until now goes once its worker has stopped (Windows keeps an open
      // graph; the utility process's stop grace is 3.5 s, deciderUtilityHost.ts).
      setTimeout(() => { try { this.deciderInstaller().pruneStale?.(); } catch { /* next launch */ } }, 5_000);
    }
    return result;
  }

  private _modelAutoInstall: AutoAnswerModelAutoInstall | null = null;
  /**
   * The background install of the Auto Answer model (2026-12-12): every install
   * from the first launch (Evin 2026-12-13), Auto Answer on or not, between
   * meetings, never after a Remove, never in a development run.
   * Auto Answer decides first now, so the on-device decider (~0.06 s) instead
   * of the cloud judge (~0.85 s) is answer time. See autoAnswerModelAutoInstall.ts.
   */
  private modelAutoInstall(): AutoAnswerModelAutoInstall {
    if (this._modelAutoInstall) return this._modelAutoInstall;
    this._modelAutoInstall = new AutoAnswerModelAutoInstall({
      env: process.env,
      devBuild: () => !app.isPackaged,
      eligibility: () => this.autoAnswerModelEligibility(),
      meetingActive: () => this.isMeetingActive,
      removedByUser: () => {
        const settings = SettingsManager.getInstance();
        let removedAfterUse = false;
        try { removedAfterUse = this.deciderSavings().wasRemovedAfterUse?.() === true; } catch { /* no ledger */ }
        const r = removedByUserNow({
          flag: settings.get('autoAnswerModelRemovedByUser'),
          installed: this.deciderInstaller().status().state === 'installed',
          removedAfterUse,
        });
        if (r.seed) { try { settings.set('autoAnswerModelRemovedByUser', true); } catch { /* settings degraded */ } }
        return r.removed;
      },
      status: () => this.deciderInstaller().status(),
      install: (signal) => this.installAutoAnswerModel(signal),
      retryLater: (reason, delayMs) => this.scheduleAutoAnswerModelInstall(reason, delayMs),
      linkBudgetLeft: () => this.deciderInstaller().linkBudgetLeft?.() !== false,
      now: () => Date.now(),
      log: (line) => console.log(line),
    });
    return this._modelAutoInstall;
  }

  /**
   * Who gets the model in the background (Evin 2026-12-13): a Pro licence or a Natively API key the
   * server accepted; a free user who shares transcripts; never during a free trial.
   */
  private autoAnswerModelEligibility(): import('./services/autoAnswerModelAutoInstall').BackgroundDownloadEligibility {
    const { backgroundDownloadEligibility } = require('./services/autoAnswerModelAutoInstall') as typeof import('./services/autoAnswerModelAutoInstall');
    let paid = false;
    let trialActive = false;
    try {
      const { isLicencePremium, trialTimeIsUp } = require('./services/proAccess') as typeof import('./services/proAccess');
      paid = isLicencePremium();
      trialActive = !trialTimeIsUp();
    } catch { /* no licence module: free */ }
    if (!paid) paid = this.acceptedNativelyKeyPresent();
    let sharing = false;
    try { sharing = this.getAutoAnswerAccess().uploads === true; } catch { sharing = false; }
    // An earlier version was on this computer (an app update): a trial user who had it gets the new one,
    // also when the new model reads a different input (hadEarlierModel counts any older download).
    let hadModel = false;
    try {
      const inst = this.deciderInstaller();
      hadModel = inst.hadEarlierModel ? inst.hadEarlierModel() : inst.previousDir?.() != null;
    } catch { hadModel = false; }
    return backgroundDownloadEligibility({ paid, trialActive, sharing, hadModel });
  }

  /** A quiet moment for the background install, re-checked when the timer fires. */
  private scheduleAutoAnswerModelInstall(reason: string, delayMs: number): void {
    setTimeout(() => { try { this.modelAutoInstall().maybeStart(reason); } catch { /* an optimisation, never a blocker */ } }, delayMs);
  }

  /** Settings' Download: the user's own request, so a Remove no longer holds and a meeting no longer cancels it. */
  public noteAutoAnswerModelRequested(): void {
    try { SettingsManager.getInstance().set('autoAnswerModelRemovedByUser', false); } catch { /* settings degraded */ }
    try { this._modelAutoInstall?.userTookOver(); } catch { /* none running */ }
  }

  /** Settings' Remove: stop any background download and never bring the model back on our own. */
  public noteAutoAnswerModelRemoved(): void {
    try { SettingsManager.getInstance().set('autoAnswerModelRemovedByUser', true); } catch { /* settings degraded */ }
    try { this._modelAutoInstall?.cancel(); } catch { /* none running */ }
  }

  /** After a model install or removal: drop the decider so the next meeting starts on the new model. */
  public resetAutoAnswerDecider(): void {
    try { this._autoAnswerDecider?.dispose(); } catch { /* best effort */ }
    this._autoAnswerDecider = null;
  }

  private autoAnswerDecider(): AutoAnswerDecider {
    if (this._autoAnswerDecider) return this._autoAnswerDecider;
    const autoAnswer = loadAutoAnswerPremium();
    this._autoAnswerDecider = autoAnswer.createDecider({
      platform: process.platform,
      env: process.env,
      isPackaged: app.isPackaged,
      // This app's model, or the older download that still fits while the new one comes (an app update).
      installedModelDir: () => this.deciderInstaller().usableDir?.() ?? this.deciderInstaller().installedDir(),
      llmJudge: async (req, signal) => {
        const llm = this.processingHelper?.getLLMHelper?.();
        if (!llm) return null;
        const prompt = autoAnswer.buildJudgePrompt(req);
        // Counted for the before/after card: one judge call, sized by its prompt (never its text).
        try { this.deciderSavings().recordJudgeCall(prompt.length); } catch { /* a counter never blocks */ }
        return await llm.generateJudgeVerdict(prompt, { signal });
      },
      // TelemetryService, the path the engine's auto_answer_* events take: enums and numbers, never text.
      telemetry: (event) => {
        if (event.decisionBackend === 'local' && !event.escalated && event.decisionMode === 'on') {
          try { this.deciderSavings().recordLocalDecision(); } catch { /* a counter never blocks */ }
        }
        try {
          const { telemetryService } = require('./services/telemetry/TelemetryService');
          const { name, ...properties } = event;
          telemetryService.track({ name, properties });
        } catch { /* telemetry must never break the pipeline */ }
        // On-device vs judge, counted on meeting_ended for every install.
        try { require('./services/FunnelTelemetry').funnelTelemetry.autoAnswerDecided(event); } catch { /* analytics never blocks a meeting */ }
      },
    });
    return this._autoAnswerDecider;
  }

  /**
   * End meetings automatically when the call ends (services/meeting/
   * MeetingEndDetector.ts): the call's app lets go of the microphone and the
   * calendar or a quick model check agrees, its browser tab closes, or nothing
   * is said for 15 min (30 with Undetectable on; an overlay notice with Keep
   * going comes first). It stops through endMeeting(), the user's own Stop, so
   * the notes are written; the silence stop under Undetectable without
   * bringing up the launcher.
   */
  private readonly meetingAutoStop: MeetingAutoStop = createMeetingAutoStop({
    platform: process.platform,
    self: { pid: process.pid, execPath: process.execPath },
    // Lazy: the native module loads on first use, not at construction.
    native: { getMicUsers: sharedMicUsers },
    live: liveMeetings,
    metadata: () => this.intelligenceManager?.liveMeetingMetadata?.() ?? null,
    activityCount: () => this.intelligenceManager?.getAnswerCount?.() ?? 0,
    speakerNames: () => {
      let me = 'Me';
      let them = 'Speaker 1';
      try {
        const { calendarSpeakerLabels } = require('./services/calendar/calendarSessionMatch');
        const labels = calendarSpeakerLabels(this.intelligenceManager?.liveMeetingMetadata?.()?.calendarEvent, this.currentUserName() ?? undefined);
        if (labels?.me) me = labels.me;
        if (labels?.speaker_1) them = labels.speaker_1;
      } catch { /* the channel names */ }
      return { me, them };
    },
    settings: () => ({
      enabled: SettingsManager.getInstance().get('meetingAutoStopEnabled') ?? true,
      inactivityMinutes: inactivityMinutes(SettingsManager.getInstance().get('meetingInactivityStopMinutes')),
    }),
    muted: () => meetingMuteSync.appShowsMute(),
    // The Auto Answer judge's ladder: the user's fast model, then a small
    // model per provider, each honouring the data-scope settings. Bounded by
    // the check's own 4 s deadline through `signal`.
    generate: (prompt, signal) => {
      const llm = this.processingHelper?.getLLMHelper?.();
      if (!llm) return Promise.reject(new Error('no model'));
      return llm.generateJudgeVerdict(prompt, { signal });
    },
    stopMeeting: (reason, _detail, opts) => {
      if (!this.isMeetingActive) return;
      console.log(`[Main] Auto-stop: ending the meeting (${reason}${opts?.quiet ? ', quiet' : ''}).`);
      this.endMeeting({ quiet: opts?.quiet === true }).catch((err) => console.error('[Main] Auto-stop endMeeting failed:', err));
    },
    notify: (stopsAt, info) => {
      this.sendToWindow(this.getWindowHelper().getOverlayWindow(), 'meeting-auto-stop-notice', { stopsAt });
      // A notepad meeting has no overlay on screen: the notepad shows it too.
      if (this.notesWindowHelper?.isVisible()) this.sendToWindow(this.notesWindowHelper.getWindow(), 'meeting-auto-stop-notice', { stopsAt });
      // And the OS notification, for a meeting running behind a hidden overlay.
      if (stopsAt !== null && info) this.stillListeningToast.show(info.silentMinutes);
      else this.stillListeningToast.close();
    },
  });

  /**
   * "Still in a meeting?" (services/meeting/stillListeningToast.ts): the OS
   * notification beside the overlay's stop notice; Keep listening is Keep
   * going. Never while Undetectable or a disguise is on (the meeting
   * detection offer's gate): those get the overlay notice and the quiet stop.
   */
  private readonly stillListeningToast = createStillListeningToast({
    platform: process.platform,
    create: (options) => {
      const { Notification } = require('electron');
      return Notification.isSupported() ? new Notification(options) : null;
    },
    blocked: () => nativePromptsBlocked(() => this.isUndetectable) || this.getDisguise() !== 'none' || this.isPhoneOnlyOutputActive(),
    onKeepListening: () => this.meetingAutoStop.keepGoing(),
  });

  /** All windows of a running meeting ended from outside: it ends by itself after a short wait (utils/windowlessMeeting.ts). */
  public readonly windowlessMeeting = createWindowlessMeetingWatch({
    meetingActive: () => this.isMeetingActive && !this._isQuitting,
    anyLivePage: () => {
      const w = this.windowHelper;
      return [w.getLauncherWindow(), w.getOverlayWindow(), w.getPillWindow(), w.getToggleWindow(), this.notesWindowHelper?.getWindow()].some(hasLiveRenderer);
    },
    end: () => {
      console.warn('[Main] Every window of the meeting has lost its page: ending the meeting.');
      this.endMeeting({ windowless: true }).catch((err) => console.error('[Main] endMeeting without windows failed:', err));
    },
  });

  public getMeetingAutoStop(): MeetingAutoStop {
    return this.meetingAutoStop;
  }

  /** The user's name, for the assist features (services/assist): who "you" is in the notes. */
  public getCurrentUserName(): string | null {
    return this.currentUserName();
  }

  /** The surface the running meeting started on (startMeeting). */
  private meetingSurface: MeetingSurface = DEFAULT_MEETING_SURFACE;
  /** Where the running meeting opened (the first-run guide draws its steps there). */
  public getMeetingSurface(): MeetingSurface { return this.meetingSurface; }

  /**
   * The launcher's "Meeting ongoing" (set-window-mode 'overlay' mid-meeting):
   * back to the meeting's own surface, the notepad for a notepad meeting
   * (utils/meetingSurface.planMeetingResume), the overlay otherwise.
   */
  public resumeMeetingSurface(inactive?: boolean): void {
    const plan = planMeetingResume(this.meetingSurface);
    this.windowHelper.setWindowMode('overlay', inactive, { hidden: plan.overlayHidden });
    if (plan.openNotes) this.notesWindowHelper.open({ activate: false });
  }

  /** The user's name: the active résumé's, else the connected Calendar account's. */
  /** The user's name for recipes that sign as them (notepad recipes, 2026-10-31). */
  public getUserName(): string | null {
    return this.currentUserName();
  }

  private currentUserName(): string | null {
    try {
      const orchestrator = this.knowledgeOrchestrator ?? this.processingHelper?.getLLMHelper?.()?.getKnowledgeOrchestrator?.();
      const resume = (orchestrator as any)?.activeResume?.structured_data;
      const fromResume = resume?.identity?.name || resume?.name;
      if (typeof fromResume === 'string' && fromResume.trim()) return fromResume;
      const { CalendarManager } = require('./services/CalendarManager');
      return CalendarManager.getInstance().getConnectionStatus().name ?? null;
    } catch { return null; }
  }

  /**
   * The same Auto Answer events, sent to Pro operational telemetry: one row per
   * automatic answer, one per meeting, counts and labels only. The engine hook
   * above also writes them to TelemetryService, whose only active sink is a
   * local JSONL file. See AutoAnswerUsageTelemetry.ts.
   */
  /**
   * Shares the transcripts of meetings where Auto Answer ran, when the user
   * agreed (free users must, to use Auto Answer; Pro may opt in). See
   * premium/electron/autoAnswer/training/TrainingTranscriptUploader.ts. Created on first use.
   */
  private _trainingUploader: TrainingUploader | null = null;
  public trainingUploader(): TrainingUploader {
    if (this._trainingUploader) return this._trainingUploader;
    const T = loadAutoAnswerPremium();
    const { nativelyApiBase } = require('./services/nativelyApiBase');
    const { nativelyIdentityHeaders } = require('./services/nativelyIdentity') as typeof import('./services/nativelyIdentity');
    const { withNoticesVersion } = require('./services/notices/noticeHooks') as typeof import('./services/notices/noticeHooks');
    const up = T.createTrainingUploader({
      dir: path.join(app.getPath('userData'), 'training-outbox'),
      apiBase: () => nativelyApiBase(),
      // a keyed answer carries the server's notice set version (server notices)
      fetchImpl: withNoticesVersion((...args: Parameters<typeof fetch>) => fetch(...args)),
      installId: () => { try { return require('./services/InstallPingManager').getOrCreateInstallId(); } catch { return undefined; } },
      // The same callers the shared-notes route accepts: key, trial token, or the
      // signed install token (free users without a trial).
      callerHeaders: async (): Promise<Record<string, string>> => {
        try {
          const cm = require('./services/CredentialsManager').CredentialsManager.getInstance();
          const key = cm.getNativelyApiKey();
          if (key) return { ...nativelyIdentityHeaders(), 'x-natively-key': key };
          const trial = cm.getTrialToken?.();
          if (trial) return { ...nativelyIdentityHeaders(), 'x-trial-token': trial };
        } catch { /* fall through to the install token */ }
        const id = (() => { try { return require('./services/InstallPingManager').getOrCreateInstallId(); } catch { return undefined; } })();
        if (!id) return {};
        const token = await require('./services/FunnelTelemetry').funnelTelemetry.installToken(id);
        return token ? { ...nativelyIdentityHeaders(), 'x-install-token': token } : {};
      },
      appVersion: app.getVersion(),
      platform: process.platform,
      access: () => this.getAutoAnswerAccess(),
      consent: () => SettingsManager.getInstance().get('autoAnswerTrainingConsent') ?? null,
    });
    // The user's own name joins the meeting's known names (calendar, call roster).
    T.setTrainingMeetingSink((m) => up.offerMeeting({ ...m, knownNames: [...(m.knownNames ?? []), this.currentUserName() ?? ''].filter(Boolean) }));
    this._trainingUploader = up;
    return up;
  }

  /** The active mode as Auto Answer's telemetry labels it: its template id, 'custom:<template>' for a user mode, null for none. */
  private autoAnswerModeLabel(): string | null {
    try {
      const { ModesManager } = require('./services/ModesManager');
      const am = ModesManager.getInstance().getActiveMode();
      if (!am) return null;
      return am.isBuiltin ? am.templateType : `custom:${am.templateType}`;
    } catch { return null; }
  }

  /** The installed on-device Auto Answer model's variant ('int8' / 'q4'), or null when none is installed (funnel meeting_ended). */
  private autoAnswerModelVariant(): string | null {
    try {
      const s = this.deciderInstaller().status();
      return s.state === 'installed' ? s.variant : null;
    } catch { return null; }
  }

  /** Answer content reached the overlay: the first after an automatic answer is its first word (funnel meeting_ended). */
  private funnelAutoAnswerShown(): void {
    try { require('./services/FunnelTelemetry').funnelTelemetry.autoAnswerShown(); } catch { /* analytics never blocks an answer */ }
  }

  private readonly autoAnswerUsage = loadAutoAnswerPremium().createUsageTelemetry({
    sink: (row) => {
      // The same setting TelemetryService honours.
      if (SettingsManager.getInstance().get('telemetryEnabled') === false) return;
      const { usageOutbox } = require('./services/UsageOutbox');
      usageOutbox.recordTelemetry(row);
    },
    // The template id (a fixed enum, never the user's mode name); a user mode
    // is marked custom because it can carry any prompt.
    mode: () => {
      const { ModesManager } = require('./services/ModesManager');
      const am = ModesManager.getInstance().getActiveMode();
      if (!am) return null;
      return am.isBuiltin ? am.templateType : `custom:${am.templateType}`;
    },
    answerModel: () => {
      const selection = this.processingHelper?.getLLMHelper?.()?.getDirectAssistSelection?.();
      if (!selection) return null;
      // A custom or cURL provider's "model" is the user's own config id.
      return selection.provider === 'custom' || selection.provider === 'curl'
        ? { provider: selection.provider }
        : { provider: selection.provider, model: selection.model };
    },
  });

  /**
   * A manual What-to-Answer started (hotkey / button). It answers the interviewer
   * speech heard so far, so Auto Answer must not answer that speech again.
   */
  public onManualWhatToAnswer(): number {
    // What streams next is the manual answer, not the automatic one.
    this.autoAnswerUsage.stopAwaitingAnswer();
    try { require('./services/FunnelTelemetry').funnelTelemetry.autoAnswerManualPress(this.isAutoAnswerActive(), { mode: this.autoAnswerModeLabel(), model: () => this.autoAnswerModelVariant() }); } catch { /* analytics never blocks an answer */ }
    return this.simpleAutoAnswer.onManualAnswerStarted({ answersHeardSpeech: true }) || 0;
  }

  /**
   * How that press ended (classifyAnswerPress). 'failed' and 'message' recorded
   * no answer and were not stopped by the user (a failed request, a provider
   * error shown as text): Auto Answer gets the speech back. 'empty' is a press
   * the user stopped or another press overtook; 'answered' answered it.
   */
  public onManualWhatToAnswerEnded(press: number, kind: 'answered' | 'message' | 'empty' | 'failed'): void {
    if (!press) return;
    this.simpleAutoAnswer.onManualPressOutcome(press, !(kind === 'failed' || kind === 'message'));
  }

  /** Per-mode ternary thresholds (V3 Amendment 4), resolved from the mode policy registry. */
  public applyAutoAnswerThresholds(modeTemplateType: string | null | undefined): void {
    try {
      this.simpleAutoAnswer.setThresholds(resolveAutoAnswerThresholds(modeTemplateType));
    } catch { /* keep the current thresholds */ }
  }

  /** The active mode changed mid-meeting: speech held for the next ask belongs to the old mode (F-CTX-03). */
  public onAutoAnswerModeChanged(): void {
    try { this.simpleAutoAnswer.onModeChanged(); } catch { /* keep Auto Answer running */ }
  }

  private cancelAutoAnswer(): void {
    this.simpleAutoAnswer.onMeetingStop();
    // Nothing asks the on-device model until Auto Answer starts again, and that
    // start loads it (warmUp). It stayed in memory until the app quit, about
    // 250 MB after the first meeting (measured 2026-12-24).
    this.resetAutoAnswerDecider();
  }

  /** Stable id prefix so the renderer can replace the card in place and retract it by id. */
  /**
   * The Auto Answer offer card ("Answer this?" + Tab) was removed on the
   * user's instruction (2026-08-25): "if it has a doubt always answer, no need
   * to ask… if the percentage is above 20 then surely show the answer."
   * Asking permission mid-interview costs a keystroke and a decision at the
   * worst possible moment; an answer you can ignore in a glance costs nothing.
   * The engine now only answers or stays silent — see ANSWER_FLOOR.
   */

  /** before-quit: end the on-device model before the process winds down. */
  public disposeAutoAnswerForShutdown(): void {
    // A quit while the on-device model loads left the crash marker of that load
    // behind, and the next launch then ran without the model.
    this.resetAutoAnswerDecider();
  }

  /**
   * Voice labels (sttDiarization.ts) follow the user's choice, and only it:
   * the mic when "People sharing your microphone" (Settings › Audio) is on;
   * the meeting audio only behind the speakerDiarizationV1 flag (default off,
   * Auto Answer's judge, Deepgram only as before). Off otherwise, in both directions. Providers are
   * built once and reused across meetings, so a choice made at build time
   * outlived the setting (turned off, labels were still asked for; turned on,
   * nothing until a restart). Called for a fresh provider and at every meeting
   * start, before the streams open, so applying it never reconnects. Any
   * provider that can label voices on a live stream takes it: Natively
   * (through its relay), Deepgram, Soniox; the rest are left alone.
   */
  private applyVoiceLabels(stt: unknown, speaker: 'interviewer' | 'user'): void {
    if (!canDiarize(stt)) return;
    try {
      stt.setDiarization(shouldDiarize(speaker, {
        roomSpeakers: SettingsManager.getInstance().get('roomSpeakersEnabled') === true,
        // The flag's scope is unchanged: Deepgram only, as it always was.
        remoteFlag: stt instanceof DeepgramStreamingSTT && isIntelligenceFlagEnabled('speakerDiarizationV1'),
      }));
    } catch { /* flag / setting read non-fatal: labels stay as they were */ }
  }

  private createSTTProvider(speaker: 'interviewer' | 'user'): STTProvider | null {
    const { CredentialsManager } = require('./services/CredentialsManager');
    const sttProvider = CredentialsManager.getInstance().getSttProvider();
    const sttLanguage = CredentialsManager.getInstance().getSttLanguage();

    // 'none' means the user has explicitly disabled STT (no provider selected).
    // Return null so the pipeline skips STT without falling back to Google.
    if (sttProvider === 'none') {
      console.log(`[Main] STT provider is 'none' — audio capture will proceed but transcription is disabled.`);
      this.meetingAudio.sttBuilt(speaker === 'interviewer' ? 'system' : 'mic', 'none');
      return null;
    }

    let stt: STTProvider;

    if (sttProvider === 'natively') {
      const nativelyKey = CredentialsManager.getInstance().getNativelyApiKey();
      if (!nativelyKey) {
        // No key: nothing is transcribed and the overlay says which key is
        // missing. Never Google unless Google is the choice (F-PRV-01).
        console.warn(`[Main] No Natively API Key configured for ${speaker}; transcription is off until one is saved`);
        stt = new MissingKeySTT(sttProvider) as unknown as STTProvider;
      } else {
        // 'system' for interviewer (system audio), 'mic' for user (microphone).
        // The server uses ${key}:${channel} as the session key so both streams
        // can coexist without triggering concurrent_session_blocked.
        //
        // Phase 7/8: pass appVersion + platform for the regional-relay
        // session-create body. The class reads the relay feature flags from
        // SettingsManager itself and derives the control-plane base URL from
        // its own host, so the construction site stays tiny. The relay path is
        // flag-gated OFF by default — this is inert until regionalSttRelayEnabled.
        stt = new NativelyProSTT(
          nativelyKey,
          speaker === 'interviewer' ? 'system' : 'mic',
          {
            appVersion: app.getVersion(),
            platform: process.platform === 'darwin' ? 'mac'
              : process.platform === 'win32' ? 'windows'
              : 'linux',
          },
        );
      }
    } else if (sttProvider === 'deepgram') {
      const apiKey = CredentialsManager.getInstance().getDeepgramApiKey();
      if (apiKey) {
        console.log(`[Main] Using DeepgramStreamingSTT for ${speaker}`);
        // Voice labels, when asked for, are switched on below for every
        // provider that can label voices (sttDiarization.ts).
        stt = new DeepgramStreamingSTT(apiKey, CredentialsManager.getInstance().getSttModel('deepgram'));
      } else {
        console.warn(`[Main] No API key for Deepgram STT; transcription is off until one is saved`);
        stt = new MissingKeySTT(sttProvider) as unknown as STTProvider;
      }
    } else if (sttProvider === 'soniox') {
      const apiKey = CredentialsManager.getInstance().getSonioxApiKey();
      if (apiKey) {
        console.log(`[Main] Using SonioxStreamingSTT for ${speaker}`);
        stt = new SonioxStreamingSTT(apiKey);
      } else {
        console.warn(`[Main] No API key for Soniox STT; transcription is off until one is saved`);
        stt = new MissingKeySTT(sttProvider) as unknown as STTProvider;
      }
    } else if (sttProvider === 'qwen') {
      const apiKey = CredentialsManager.getInstance().getQwenAsrApiKey();
      if (apiKey) {
        console.log(`[Main] Using QwenRealtimeSTT for ${speaker}`);
        stt = new QwenRealtimeSTT(apiKey);
      } else {
        console.warn('[Main] No Qwen ASR API key; transcription is off until one is saved');
        stt = new MissingKeySTT(sttProvider) as unknown as STTProvider;
      }
    } else if (sttProvider === 'elevenlabs') {
      const apiKey = CredentialsManager.getInstance().getElevenLabsApiKey();
      if (apiKey) {
        console.log(`[Main] Using ElevenLabsStreamingSTT for ${speaker}`);
        stt = new ElevenLabsStreamingSTT(apiKey);
      } else {
        console.warn(`[Main] No API key for ElevenLabs STT; transcription is off until one is saved`);
        stt = new MissingKeySTT(sttProvider) as unknown as STTProvider;
      }
    } else if (sttProvider === 'openai') {
      // OpenAI: WebSocket Realtime (gpt-live-transcribe → gpt-4o-transcribe → gpt-4o-mini-transcribe) with whisper-1 REST fallback.
      // If a custom OpenAI-compatible base URL is configured (e.g. Speaches), the STT class
      // skips the Realtime WS path and uses REST against the custom endpoint.
      const apiKey = CredentialsManager.getInstance().getOpenAiSttApiKey();
      const baseUrl = CredentialsManager.getInstance().getOpenAiSttBaseUrl();
      if (apiKey) {
        console.log(`[Main] Using OpenAIStreamingSTT for ${speaker}${baseUrl ? ` (custom endpoint: ${baseUrl})` : ' (WebSocket+REST fallback)'}`);
        stt = new OpenAIStreamingSTT(apiKey, baseUrl, CredentialsManager.getInstance().getSttModel('openai'));
      } else {
        console.warn(`[Main] No API key for OpenAI STT; transcription is off until one is saved`);
        stt = new MissingKeySTT(sttProvider) as unknown as STTProvider;
      }
    } else if (sttProvider === 'nvidia_nim') {
      const key = CredentialsManager.getInstance().getNvidiaNimApiKey();
      const model = CredentialsManager.getInstance().getNvidiaNimSttModel();
      if (key) {
        console.log(`[Main] Using NvidiaNimStreamingSTT for ${speaker} (${model})`);
        stt = new NvidiaNimStreamingSTT(key, model);
      } else {
        console.warn(`[Main] No NVIDIA NIM API key for ${speaker}; transcription is off until one is saved`);
        stt = new MissingKeySTT(sttProvider) as unknown as STTProvider;
      }
    } else if (sttProvider === 'groq' || sttProvider === 'azure' || sttProvider === 'ibmwatson') {
      let apiKey: string | undefined;
      let region: string | undefined;
      let modelOverride: string | undefined;

      if (sttProvider === 'groq') {
        apiKey = CredentialsManager.getInstance().getGroqSttApiKey();
        modelOverride = CredentialsManager.getInstance().getGroqSttModel();
      } else if (sttProvider === 'azure') {
        apiKey = CredentialsManager.getInstance().getAzureApiKey();
        region = CredentialsManager.getInstance().getAzureRegion();
      } else if (sttProvider === 'ibmwatson') {
        apiKey = CredentialsManager.getInstance().getIbmWatsonApiKey();
        region = CredentialsManager.getInstance().getIbmWatsonRegion();
      }

      if (apiKey) {
        console.log(`[Main] Using RestSTT (${sttProvider}) for ${speaker}`);
        const rest = new RestSTT(sttProvider, apiKey, modelOverride, region, speaker);
        // Groq bills every request as 10 s (issue #698): the user's own short
        // utterances may wait to share one. Never the interviewer's — Auto
        // Answer and Answer wait on them. Released when the interviewer talks.
        if (speaker === 'user') rest.setHoldSpeechEnds(true);
        stt = rest;
      } else {
        console.warn(`[Main] No API key for ${sttProvider} STT; transcription is off until one is saved`);
        stt = new MissingKeySTT(sttProvider) as unknown as STTProvider;
      }
    } else if (sttProvider === 'apple-speech') {
      stt = new AppleSpeechSTT();
    } else if (sttProvider === 'local-whisper') {
      const { LocalWhisperSTT } = require('./audio/LocalWhisperSTT');
      const sm = SettingsManager.getInstance();
      const globalModel = sm.get('localWhisperModel') ?? 'Xenova/whisper-tiny.en';
      // Per-channel override: when enabled the two STT instances may load
      // different models (e.g. Moonshine Tiny for mic, Moonshine Base for
      // system audio). Falls back to globalModel if the per-channel slot is
      // empty or the feature is disabled.
      let modelId = globalModel;
      if (sm.get('localWhisperPerChannelEnabled')) {
        const override = speaker === 'interviewer'
          ? sm.get('localWhisperModelSystem')
          : sm.get('localWhisperModelMic');
        if (override) modelId = override;
      }
      console.log(`[Main] Using LocalWhisperSTT for ${speaker}, model: ${modelId}`);
      const lws = new LocalWhisperSTT(modelId);
      // Channel label disambiguates the two concurrent instances in latency logs.
      lws.setChannel(speaker === 'interviewer' ? 'system' : 'mic');
      stt = lws as any;
    } else if (sttProvider === 'google') {
      stt = new GoogleSTT(speaker);
    } else {
      // An id this build does not know (a damaged settings file): not Google.
      console.warn(`[Main] Unknown STT provider '${sttProvider}' for ${speaker}; transcription is off`);
      stt = new MissingKeySTT(sttProvider) as unknown as STTProvider;
    }

    stt.setRecognitionLanguage(sttLanguage);

    // WTA audit F9 (2026-08-18): effective provider id for punctuation
    // provenance — derived from the CONSTRUCTED instance, not the settings
    // value, because several ladder branches above silently fall back to
    // GoogleSTT (missing key, unknown provider). RestSTT keeps the settings
    // id (groq/azure/ibmwatson — all map to 'unavailable' anyway); the
    // local-whisper branch falls through to its settings id.
    const effectiveSttId: string =
      stt instanceof DeepgramStreamingSTT ? 'deepgram'
      : stt instanceof SonioxStreamingSTT ? 'soniox'
      : stt instanceof QwenRealtimeSTT ? 'qwen'
      : stt instanceof OpenAIStreamingSTT ? 'openai'
      : stt instanceof ElevenLabsStreamingSTT ? 'elevenlabs'
      : stt instanceof NativelyProSTT ? 'natively'
      : stt instanceof GoogleSTT ? 'google'
      // No key saved: no connection to watch, nothing to recover (F-PRV-01).
      : stt instanceof MissingKeySTT ? 'none'
      : sttProvider;

    // Gap recovery (sttGapRecovery.ts): which provider replays a missed span,
    // and whether the stall watchdog applies. Streaming connections only: a
    // REST provider (Groq, Azure, IBM, OpenAI on a custom endpoint) has no
    // connection to stall, and a local model none to drop.
    const gapSource: SttSource = speaker === 'interviewer' ? 'system' : 'mic';
    this._sttGapProvider[gapSource] = {
      effective: effectiveSttId,
      streaming: ['deepgram', 'soniox', 'qwen', 'elevenlabs', 'natively', 'nvidia_nim', 'google'].includes(effectiveSttId)
        || (effectiveSttId === 'openai' && !CredentialsManager.getInstance().getOpenAiSttBaseUrl()),
    };
    // 'none' here is a provider without a saved key (MissingKeySTT).
    this.meetingAudio.sttBuilt(gapSource, effectiveSttId, { streaming: this._sttGapProvider[gapSource].streaming, noKey: effectiveSttId === 'none' });
    // Local Whisper: the user's dictionary as its prompt (sttContextTerms.ts).
    // Empty without a dictionary, which leaves the model exactly as before.
    if (sttProvider === 'local-whisper' && typeof (stt as any).setContext === 'function') {
      try { (stt as any).setContext(currentWhisperGlossaryPrompt()); } catch { /* a hint, never a blocker */ }
    }

    // Voice labels: off unless asked for (applyVoiceLabels). Applied here for
    // a fresh provider and again at every meeting start.
    this.applyVoiceLabels(stt, speaker);

    // Auto Answer V3 provider endpoints (Deepgram speech_final / UtteranceEnd,
    // Soniox <end>, OpenAI server VAD). Interviewer channel only; additive
    // event that only the controller consumes. Providers without the event
    // simply never emit it — the quiet window remains the floor.
    if (speaker === 'interviewer') {
      (stt as any).on?.('endpoint', (ev: { type: 'speech_final' | 'utterance_end'; confidence?: number }) => {
        if (!this.isAutoAnswerActive()) return;
        this.simpleAutoAnswer.onProviderEndpoint();
      });
    }

    // Wire Transcript Events. One handler for the provider's segments and,
    // while it is down, its stand-in's (sttFailover.ts; `sttId` says whose).
    type Segment = { text: string, isFinal: boolean, confidence: number, speakerId?: string, voiceEpoch?: number };
    let liveSegment: { segment: Segment; sttId: string } | null = null;
    // `cutOff`: from keepCutOff below, not from a connection that works.
    const onSegment = (segment: Segment, sttId: string = effectiveSttId, cutOff: boolean = false) => {
      // Accept transcripts while a meeting is active OR while we're draining
      // trailing finals after Stop. `_isDraining` covers the ~250 ms grace
      // window between Stop click and STT socket close so the user's last
      // sentence isn't silently dropped.
      if (!this.isMeetingActive && !this._isDraining) {
        return;
      }
      if (segment.isFinal && segment.text?.trim()) this.meetingAudio.finalLine(gapSource);

      // Mic voice ids carry the provider connection they came from: voice
      // numbers restart on a reconnect (sttDiarization.withVoiceEpoch). The
      // meeting-audio channel keeps the plain id its consumers read.
      const speakerId = segment.speakerId && speaker === 'user'
        ? withVoiceEpoch(segment.speakerId, segment.voiceEpoch)
        : segment.speakerId;

      if (this.isMeetingActive) this.meetingAutoStop.noteTranscript(speaker, segment.text, segment.isFinal);
      // Any text proves the connection works: closes an open outage (sttGapRecovery.ts).
      if (!cutOff) this.sttGap.onTranscript(gapSource, segment.text, segment.isFinal);
      liveSegment = segment.isFinal ? null : { segment, sttId };

      // Speaker bleed (audio/micEchoGuard.ts, F-CTX-12): a mic final that
      // repeats what the interviewer just said is their voice through the
      // user's speakers, not the user. It stays out of the session ([ME]
      // context, refinement follow-ups) and retrieval; the display still gets it.
      if (speaker === 'interviewer') this._micEcho.noteInterviewer(segment.text, segment.isFinal, Date.now());
      const micEcho = speaker === 'user' && segment.isFinal && this._micEcho.isEcho(segment.text, Date.now());
      if (micEcho) console.log(`[STT] mic final repeats the interviewer (${segment.text.length} chars): not counted as the user`);

      if (!micEcho) {
        this.intelligenceManager.handleTranscript({
          speaker: speaker,
          ...(speakerId ? { speakerId } : {}),
          text: segment.text,
          timestamp: Date.now(),
          final: segment.isFinal,
          confidence: segment.confidence,
          // Defect B (2026-08-01): this is the ONLY real spoken-audio seam —
          // provenance 'stt' makes these segments memory-eligible; typed chat
          // and assistant answers (other origins) are excluded from extraction.
          origin: 'stt',
          // WTA audit F9: provider identity + punctuation provenance, so
          // downstream question scoring can treat a missing '?' as NEUTRAL
          // when this provider never guaranteed punctuation.
          sttProvider: sttId,
          punctuationSource: punctuationSourceFor(sttId, segment.isFinal),
        });
      }

      // Auto Answer (Settings > General, default OFF). Engine per the A/B
      // switch: legacy = the PR #497 debounce on interviewer finals only;
      // v3 = every segment, any speaker, the controller decides (V2 §24).
      // Same gate: the raw STT stream, so a stoppage that judged the "wrong"
      // words can be traced back to the segments that built it.
      if (this.contentTraceEnabled()) {
        console.log(`[STT:${speaker}${segment.isFinal ? '' : '~'}] ${segment.text}`);
      }

      if (this.isAutoAnswerActive()) {
        try { this.trainingUploader().noteAutoAnswerRan(); } catch { /* never a blocker */ }
        // Natively's service writes what waited for the network as live text: a question of two minutes ago is history.
        if (speaker !== 'interviewer' || !this.sttGap.isLateText(gapSource)) this.simpleAutoAnswer.ingest({
          speaker,
          text: segment.text,
          timestamp: Date.now(),
          final: segment.isFinal,
          confidence: segment.confidence,
          origin: 'stt',
          sttProvider: sttId,
          punctuationSource: punctuationSourceFor(sttId, segment.isFinal),
        } as any);
      }

      // Feed final transcript to JIT RAG indexer
      if (segment.isFinal && this.ragManager && !micEcho) {
        this.ragManager.feedLiveTranscript([{
          speaker: speaker,
          text: segment.text,
          timestamp: Date.now()
        }]);
      }

      const payload = {
        speaker: speaker,
        ...(speakerId ? { speakerId } : {}),
        text: segment.text,
        timestamp: Date.now(),
        final: segment.isFinal,
        confidence: segment.confidence
      };
      // Display-only send, partial-throttled (finals pass through immediately).
      // The answer path above (handleTranscript / RAG feed) is unaffected.
      this.sendThrottledTranscript(payload);

      // Feed final recruiter (system audio) transcripts to the premium
      // negotiation tracker. Issue #272: gate by active mode template so the
      // tracker never accumulates negotiation state in modes where salary is
      // out of scope (technical-interview, team-meet, lecture). Output gating
      // in LLMHelper is the primary defense; gating at the source stops state
      // from carrying over to any future read site. Fails open if ModesManager
      // is unavailable.
      if (segment.isFinal && speaker === 'interviewer') {
        let trackerFeedAllowed = true;
        try {
          const { ModesManager } = require('./services/ModesManager');
          trackerFeedAllowed = ModesManager.getInstance().isPremiumKnowledgeInterceptAllowed();
        } catch (_err) {
          // fail open — preserve existing behaviour for modes that need the tracker
        }
        if (trackerFeedAllowed) {
          this.knowledgeOrchestrator?.feedInterviewerUtterance?.(segment.text);
        }
      }
    };

    // The sentence on screen when its connection was lost: a line like any other,
    // or, when that was a while ago (a stall), one at the time it was said.
    this._sttKeepCutOff[gapSource] = ({ text, atMs, late }) => {
      const { segment, sttId } = liveSegment ?? { segment: null, sttId: effectiveSttId };
      if (!late) {
        onSegment({ confidence: 1, ...segment, text, isFinal: true }, sttId, true);
        return;
      }
      this.insertRecoveredTranscript({
        source: gapSource, text, heard: text, timestamp: atMs, endTimestamp: atMs, marker: 'recovered', transcriberId: sttId, reason: 'stall', mostlyKnown: false,
      });
    };

    // Failover (audio/sttFailover.ts): while this provider is down past the
    // reconnect policy below, the next transcriber the user set up (another
    // cloud key, else a local model on disk; gap recovery's own privacy plan)
    // carries the live stream, until this one is back.
    this._sttFailover[gapSource]?.stop();
    const rawStop = stt.stop.bind(stt);
    // Why the primary last handed over, for the notice: set just before
    // engage(), which reports the stand-in synchronously.
    let failoverCause: FailoverCause = 'other';
    const failover = new SttFailover({
      source: gapSource,
      primary: effectiveSttId,
      candidates: () => {
        if (LOCAL_STT_PROVIDERS.has(effectiveSttId)) return [];
        let localOnly = false;
        try { localOnly = !!this.processingHelper?.getLLMHelper?.()?.isLocalOnly?.(); } catch { /* not local-only */ }
        return require('./audio/sttRecoveryTranscribers').failoverCandidates(gapSource, { effectiveProvider: effectiveSttId, localOnly });
      },
      create: (id) => require('./audio/sttRecoveryTranscribers').createPrivateSttInstance(id, gapSource),
      // A provider that reports no confidence counts as sure, as the providers' own do.
      onTranscript: (seg, id) => onSegment({ ...seg, confidence: typeof seg.confidence === 'number' ? seg.confidence : 1 }, id),
      onStatus: (st: FailoverStatus) => {
        // A stand-in, a recovery or the end of the line: whichever, a
        // "reconnecting" still waiting to be shown is out of date.
        reconnectNotice.settle();
        if (st.phase === 'fallback' && st.fallback) {
          _lastState = 'connected';
          _consecutiveErrors = 0;
          this.sendSttStatus({
            state: 'connected',
            provider: sttProvider,
            channel: speaker,
            fallback: { provider: st.fallback, notice: failoverNotice(effectiveSttId, st.fallback, failoverCause) },
          });
        } else if (st.reason === 'exhausted') {
          _lastState = 'failed';
          reportSpeechFailed({ kind: 'gave_up', quota: failoverCause === 'quota' });
          this.sendSttStatus({ state: 'failed', provider: sttProvider, channel: speaker, error: 'No other transcription provider could take over.' } as SttStatusPayload);
        } else if (st.reason === 'recovered') {
          // Back on the user's own provider: the notice goes.
          _lastState = 'connected';
          _consecutiveErrors = 0;
          this.sendSttStatus({ state: 'connected', provider: sttProvider, channel: speaker } as SttStatusPayload);
        }
      },
      onSwitch: (change) => this.meetingAudio.sttSwitched(gapSource, change),
      // The probe: a fresh connection for a primary that latched off. Not
      // through stt.stop(), which also ends the stand-in.
      restartPrimary: () => {
        if (!this.isMeetingActive) return;
        rawStop();
        stt.start();
      },
      log: (line) => console.log(`[STTFailover] ${line}`),
    });
    this._sttFailover[gapSource] = failover;
    // Every teardown of this provider (meeting end, reconfigure, sleep/wake)
    // ends its stand-in too.
    (stt as any).stop = () => {
      failover.stop();
      // The provider object outlives the meeting (the next one reuses it): a
      // "reconnecting" shown or waiting, and the once-only "behind", end here.
      reconnectNotice.settle();
      _behindReported = false;
      this.meetingAudio.sttStopped(gapSource);
      return rawStop();
    };
    // How long a connection takes, for the diagnostics: from every start, also the provider's own.
    const rawStart = stt.start.bind(stt);
    (stt as any).start = () => {
      this.meetingAudio.sttStarted(gapSource);
      return rawStart();
    };
    stt.on('connected', (about?: { reopen?: SttReopen | 'none' }) => this.meetingAudio.sttConnected(gapSource, about?.reopen));
    // Not while a stand-in leads: what is on screen is its sentence.
    stt.on('connected', (about?: { reopen?: SttReopen | 'none'; cut?: boolean }) => { if (!failover.active) this.sttGap.onConnected(gapSource, about?.reopen, about?.cut); });
    // Google: its next stream opens with the next sound, and it never says so.
    stt.on('stream-lost', () => { if (!failover.active) this.sttGap.onConnected(gapSource, 'closed'); });
    stt.on('transcript', (segment: { text: string, isFinal: boolean, confidence: number, speakerId?: string, voiceEpoch?: number, cut?: boolean }) => {
      // While a stand-in leads, the primary's partials wait; its first final
      // means it is back (and is dropped when the stand-in already said it).
      if (!failover.acceptPrimary(segment)) return;
      if (segment.cut) this.sttGap.onCutOffText(gapSource, segment.text);
      onSegment(segment, effectiveSttId, !!segment.cut);
    });

    // Consecutive failure counter — reset on any successful final transcript
    let _consecutiveErrors = 0;

    // B2: Track state so we broadcast 'connected' on recovery from failed/reconnecting.
    // Initialize to 'awaiting-audio' so the renderer's UI starts in the neutral
    // "Listening for audio…" state until the first isFinal transcript proves
    // the pipeline is actually flowing. Pre-fix this was 'reconnecting' which
    // implied a recovery state from the get-go.
    let _lastState: 'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing' = 'awaiting-audio';

    // "Transcription Reconnecting" only for an outage that lasts
    // (audio/sttReconnectNotice.mjs, 2026-11-09): sent on the first retryable
    // error, it flashed over a live call for every socket that dropped and was
    // back a second later. It now waits 5 s, or for the provider to say the
    // outage is sustained; a reconnect, a final, a stand-in, a failure or a
    // teardown cancels the wait. `_lastState` turns 'reconnecting' only when
    // the notice is actually sent.
    const reconnectNotice = new SttReconnectNotice({
      // A wait that started in one meeting never shows in the next.
      epoch: () => this._meetingGeneration,
      show: (payload: SttStatusPayload) => {
        // Not for a channel a stand-in carries, nor for a provider that was
        // torn down or replaced while the notice waited (meeting end,
        // reconfigure): its outage is over with it.
        const current: unknown = speaker === 'interviewer' ? this.googleSTT : this.googleSTT_User;
        if (failover.active || !this.isMeetingActive || current !== stt) return false;
        _lastState = 'reconnecting';
        this.sendSttStatus(payload);
      },
    });
    // A local model slower than speech is said once per meeting: stop() (every
    // meeting end) resets it.
    let _behindReported = false;
    // speech_failed (funnel, at most once per cause per day): every place below
    // that tells the overlay "failed" says why, as one word. Ids and verdicts
    // only, never the error message (src/lib/funnel/speechFailure.mjs).
    const reportSpeechFailed = (stop: { kind?: string; quota?: boolean }) => {
      try {
        require('./services/FunnelTelemetry').funnelTelemetry.speechFailed(
          speechFailureCause(stop), effectiveSttId, speaker === 'user' ? 'mic' : 'system');
      } catch { /* analytics never blocks a meeting */ }
    };

    stt.on('error', (raw: unknown) => {
      // Every check below reads err.message; a provider that emits a bare
      // string or object (ElevenLabs did, for quota/auth) made this handler
      // throw before any status reached the overlay.
      const err: Error = raw instanceof Error
        ? raw
        : Object.assign(new Error(typeof raw === 'string' ? raw : ((raw as any)?.message || (raw as any)?.error || JSON.stringify(raw) || 'Unknown STT error')), { code: (raw as any)?.code });
      // Read by sttErrorClassifier.mjs (pure, tested): auth/account verdicts
      // and providers that have stopped (`terminal`) end as "failed" at once;
      // quota may hand over to a stand-in; the rest reconnect.
      const verdict = classifySttError(err);
      if (verdict.kind === 'idle') {
        // A provider's no-audio limit (Google's gRPC 11 silence timeout): the
        // lazy-reconnect path recovers on the next chunk. One line, no trace.
        console.warn(`[Main] STT (${speaker}) idle-timed-out (provider's no-audio limit), reconnecting on next chunk.`);
        return;
      }

      console.error(`[Main] STT (${speaker}) Error:`, err);
      // stt_error → our server → Axiom/Sentry (desktopRelay.ts): the verdict,
      // never a provider's message. Once per streak for a retryable drop (it
      // reconnects every few seconds), every time for the verdicts that stop
      // it. Speech on this computer that could not start says why with a fixed
      // word of ours: its code is the same for every cause.
      if (verdict.kind !== 'retry' || _consecutiveErrors === 0) {
        try {
          const provider = speechProviderToSend(effectiveSttId, { ownServer: this.usesOwnSpeechServer() });
          require('./services/telemetry/TelemetryService').telemetryService.track({
            name: 'stt_error', provider, status: 'error',
            properties: { kind: verdict.kind, http_status: verdict.httpStatus || 0, channel: speaker === 'user' ? 'mic' : 'system', code: speechCodeToSend(provider, (err as any)?.code), streak: _consecutiveErrors, ...(verdict.kind === 'local_unavailable' && (err as any).reason ? { reason: (err as any).reason } : {}) },
          });
        } catch { /* telemetry never blocks a meeting */ }
      }

      const errorMessage = verdict.errorMessage;
      const isQuotaError = verdict.kind === 'quota';
      const isAuthError = verdict.kind === 'auth';
      // A local STT worker that could not start (no ONNX slot within 20s, or
      // the model never reported ready) is terminal for this meeting: nothing
      // restarts a LocalWhisperSTT instance, so "reconnecting" would be a lie
      // the user stares at until they end the call (LOCAL_STT_UNAVAILABLE_CODE).
      const isLocalSttUnavailable = verdict.kind === 'local_unavailable';

      if (isAuthError || isLocalSttUnavailable) {
        _consecutiveErrors = 0;
        reconnectNotice.settle();
        _lastState = 'failed';
        reportSpeechFailed({ kind: verdict.kind });
        this.sendSttStatus( {
          state: 'failed',
          provider: sttProvider,
          error: errorMessage,
          channel: speaker,
        } as SttStatusPayload);
        return;
      }

      // A local model that is merely behind (LocalWhisperSTT
      // LOCAL_STT_BEHIND_CODE, at most every 30 s) is not an outage: its text
      // still comes, only late. Counted as one, it raised "Transcription
      // Reconnecting" every 30 s, the next final cleared it, and five of them
      // ended in "Transcription Stopped" over a transcript that was still
      // arriving. Its own notice instead, once: choose a lighter model. No
      // gap recovery either: that would run a second local model over the same
      // audio on an already overloaded CPU.
      if ((err as any)?.code === 'local_stt_behind') {
        if (!_behindReported) {
          _behindReported = true;
          this.sendSttStatus({ state: _lastState, provider: sttProvider, channel: speaker, behind: true } as SttStatusPayload);
        }
        return;
      }

      // A stand-in carries this channel (sttFailover.ts): the provider keeps
      // retrying quietly, and there is no outage to recover. (A pending
      // "reconnecting" is declined by its show(), and engaging settled it.)
      if (failover.active) return;

      // Retryable: network drop, timeout, 5xx, 400, 429, WS drop. The audio
      // from here until text comes back is kept for recovery (sttGapRecovery.ts).
      this.sttGap.onProviderError(gapSource);
      if (verdict.kind === 'retry') this.meetingAudio.sttRetry(gapSource, err, verdict.httpStatus);
      _consecutiveErrors++;
      const maxErrors = 5;

      if (_consecutiveErrors >= maxErrors || isQuotaError) {
        // Past the reconnect policy: another transcriber takes the live stream
        // when the user has one set up (it reports its own status).
        reconnectNotice.settle();
        failoverCause = isQuotaError ? 'quota' : 'other';
        if (failover.engage(isQuotaError ? 'quota' : 'errors')) return;
        _lastState = 'failed';
        reportSpeechFailed({ kind: 'gave_up', quota: isQuotaError });
        this.sendSttStatus( {
          state: 'failed',
          provider: sttProvider,
          error: isQuotaError
            ? errorMessage
            : `STT provider failed (${_consecutiveErrors} consecutive errors): ${errorMessage}`,
          channel: speaker,
          reconnectAttempts: _consecutiveErrors,
        } as SttStatusPayload);
      } else {
        reconnectNotice.retrying( {
          state: 'reconnecting',
          provider: sttProvider,
          error: errorMessage,
          channel: speaker,
          reconnectAttempts: _consecutiveErrors,
        } as SttStatusPayload);
      }
    });

    // Track successful transcripts — resets consecutive error counter
    // Broadcasts 'connected' whenever we recover from reconnecting/failed
    stt.on('transcript', (segment: { text: string, isFinal: boolean, confidence: number }) => {
      if (segment.isFinal) {
        _consecutiveErrors = 0; // Success — reset counter
        reconnectNotice.settle();
        if (_lastState !== 'connected') {
          _lastState = 'connected';
          this.sendSttStatus( {
            state: 'connected',
            provider: sttProvider,
            channel: speaker,
          } as SttStatusPayload);
        }
      }
    });

    // Non-fatal telemetry from providers (e.g. OpenAIStreamingSTT emits this
    // when the pre-session ring buffer evicts leading audio while waiting for
    // the WebSocket handshake). Surface it in the main-process log so the
    // signal isn't silently dropped — the event is informational, not a status
    // change, so we don't push it through the stt-status channel.
    stt.on('warning', (w: { code?: string; message?: string; droppedBytes?: number }) => {
      console.warn(`[Main] STT (${speaker}) warning: ${w?.code ?? 'unknown'}`,
        { provider: sttProvider, message: w?.message, droppedBytes: w?.droppedBytes });
    });

    // Apple may need to install the selected language asset before either
    // channel can produce text. Surface that phase instead of leaving the user
    // on a generic "Listening…" state for several minutes with no explanation.
    if (stt instanceof AppleSpeechSTT) {
      stt.on('status', (message: string) => {
        if (!message?.trim()) return;
        _lastState = 'preparing';
        this.sendSttStatus({
          state: 'preparing',
          provider: sttProvider,
          error: message,
          channel: speaker,
        } as SttStatusPayload);
      });
      stt.on('ready', () => {
        if (_lastState !== 'preparing') return;
        _lastState = 'awaiting-audio';
        this.sendSttStatus({
          state: 'awaiting-audio',
          provider: sttProvider,
          channel: speaker,
        } as SttStatusPayload);
      });
    }

    // A streaming provider's session is (re)open (2026-11-09): Deepgram,
    // Soniox, OpenAI, ElevenLabs, Qwen and NVIDIA NIM emit 'connected' when it
    // is ready for audio. Only a final transcript used to clear
    // "Transcription Reconnecting", so after a reconnect it stayed up through
    // any silence that followed. Back to the neutral awaiting-audio state, as
    // NativelyPro's handshake does below. Only from 'reconnecting': a 'failed'
    // channel waits for real text, or a provider that opens and then fails
    // again would flap between "stopped" and nothing. The error count is NOT
    // reset here (NativelyPro's server handshake is a stronger signal than a
    // socket opening), so an open-then-fail loop still ends in 'failed'.
    // Google STT (gRPC, reconnects lazily on the next chunk) and the REST and
    // local providers have no session to open; they clear on the next final.
    if (!(stt instanceof NativelyProSTT)) {
      stt.on('connected', () => {
        reconnectNotice.settle();
        if (failover.active || _lastState !== 'reconnecting') return;
        _lastState = 'awaiting-audio';
        this.sendSttStatus({
          state: 'awaiting-audio',
          provider: sttProvider,
          channel: speaker,
        } as SttStatusPayload);
      });
    }

    // Auto language detection: NativelyProSTT emits 'languageDetected' when the
    // backend resolves the language from the first audio batch. Notify the renderer
    // so the settings UI can show what was detected.
    if (stt instanceof NativelyProSTT) {
      stt.on('connected', () => {
        _consecutiveErrors = 0;
        reconnectNotice.settle();
        // A stand-in leads: its own status (and backup notice) stays.
        if (failover.active) return;
        if (_lastState !== 'connected') {
          _lastState = 'awaiting-audio';
          this.sendSttStatus({
            state: 'awaiting-audio',
            provider: sttProvider,
            channel: speaker,
          } as SttStatusPayload);
        }
      });

      stt.on('languageDetected', (bcp47: string) => {
        console.log(`[Main] STT language auto-detected (${speaker}): ${bcp47}`);
        const helper = this.getWindowHelper();
        this.sendToWindow(helper.getMainWindow(), 'stt-language-auto-detected', bcp47);
        this.sendToWindow(helper.getLauncherWindow(), 'stt-language-auto-detected', bcp47);
      });

      // Persistent-reconnect signal: NativelyProSTT now retries indefinitely
      // with a 30s backoff cap, but we want the user to know after ~5 attempts
      // (~30–90s of dead transcript) that the issue is sustained, not a blip.
      // Reuse the stt-status channel with state='reconnecting' and a higher
      // attempts count so the renderer's existing banner picks it up.
      stt.on('persistent-reconnect', (info: { attempts: number }) => {
        console.warn(`[Main] STT persistent reconnect (${speaker}): ${info.attempts} consecutive attempts.`);
        // Sustained: shown now, without the 5 s wait (sttReconnectNotice.mjs).
        reconnectNotice.persistent( {
          state: 'reconnecting',
          provider: sttProvider,
          error: `Reconnecting to transcription service — ${info.attempts} consecutive attempts. Check your network connection.`,
          channel: speaker,
          reconnectAttempts: info.attempts,
        } as SttStatusPayload);
      });
    }

    // B2: Emit 'awaiting-audio' once the STT provider is wired up but before
    // any audio has flowed. Renderers that joined mid-session sync to this
    // unverified state and display "Listening for audio…" until the first
    // isFinal transcript fires the 'connected' transition above.
    this.sendSttStatus({
      state: 'awaiting-audio',
      provider: sttProvider,
      channel: speaker,
    } as SttStatusPayload);

    this._sttBuiltFor.set(stt as object, this.currentSttCredentialSignature());
    return stt;
  }

  /** The stored STT credentials as a signature: the provider and, for Natively, the key in use. */
  private currentSttCredentialSignature(): string {
    const { CredentialsManager } = require('./services/CredentialsManager');
    const cm = CredentialsManager.getInstance();
    return sttCredentialSignature(cm.getSttProvider(), cm.getNativelyApiKey());
  }

  /** True when a live STT provider was built for credentials that are no longer the stored ones. */
  private hasStaleSttProviders(): boolean {
    const live = [this.googleSTT, this.googleSTT_User].filter((s): s is STTProvider => !!s);
    if (live.length === 0) return false;
    try {
      return hasStaleSttProvider(live.map((s) => this._sttBuiltFor.get(s as object)), this.currentSttCredentialSignature());
    } catch (e: any) {
      console.warn('[Main] STT credential check failed:', e?.message ?? e);
      return false;
    }
  }

  /**
   * Rebuild the STT providers when the stored credentials changed under them
   * (sttCredentialSignature.ts). For callers that change a key without changing
   * the provider: the Natively key save, a trial ending into a purchase.
   * In a meeting this rebuilds the live streams; outside one it drops the
   * providers and the next meeting builds them with the current key.
   */
  public async rebuildSttIfCredentialsChanged(reason: string, opts?: SttRebuildOptions): Promise<boolean> {
    if (!this.hasStaleSttProviders()) return false;
    console.log(`[Main] ${reason}: STT providers were built for other credentials, rebuilding`);
    await this.reconfigureSttProvider(opts);
    return true;
  }

  /**
   * At meeting start, before any stream opens: drop providers built for other
   * credentials, so the setup below builds them with the current key. The
   * safety net for every path that saves a key without rebuilding.
   */
  private dropStaleSttProviders(reason: string): void {
    if (!this.hasStaleSttProviders()) return;
    console.log(`[Main] ${reason}: STT providers were built for other credentials, rebuilding them`);
    for (const stt of [this.googleSTT, this.googleSTT_User]) {
      if (!stt) continue;
      try { stt.stop(); stt.removeAllListeners(); } catch (e) { console.warn('[Main] Stale STT teardown threw:', e); }
    }
    this.googleSTT = null;
    this.googleSTT_User = null;
  }

  /**
   * REFACTOR: wireSystemCapture / wireMicCapture.
   *
   * Previously the listener-wiring blocks for SystemAudioCapture were
   * duplicated three times (setupSystemAudioPipeline + happy-path of
   * reconfigureAudio + fallback-path of reconfigureAudio), each with its own
   * closure-local chunk counter (`_sysChunkCount` / `_rcfgSysChunkCount` /
   * `_dfltSysChunkCount`) and slightly different log prefix. That made it
   * impossible to know which counter was active from the logs.
   *
   * Consolidation: a single helper attaches all four listeners against the
   * given capture instance. The `label` parameter only affects logging so
   * the originating call site is still identifiable. setupAudioRecoveryHandler
   * is also called here so every wire-up path gets recovery for free.
   */
  private wireSystemCapture(capture: SystemAudioCapture, label: string = ''): void {
    const prefix = label ? `[Main] ${label} ` : '[Main] ';
    let chunkCount = 0;
    // Rate of the PCM this capture emits, for gap recovery (read once, then on change).
    let gapRate = 0;
    const countHeard = this.listenForMeetingAudio('system', capture, () => capture.getActiveBackend());
    let firstChunkAtMs = 0;
    // Callers assign this.systemAudioCapture before wiring; the old capture's
    // quiet time must not be read as this one's (route-mismatch watcher).
    if (this.systemAudioCapture === capture) {
      this._systemAudioQuietSinceMs = 0;
      this._systemAudioHeardSignal = false;
      this._systemAudioStartedAtMs = 0;
    }
    // Watchdog: if no chunks arrive within 8s of capture start, the most likely
    // causes are (a) Screen Recording permission was revoked between the TCC
    // check and SCK init, (b) the meeting app routes audio to a device the
    // CoreAudio Tap isn't bound to, or (c) the system is genuinely silent.
    // Production-grade apps surface this so the user knows their interviewer's
    // audio isn't being picked up — instead of staring at an empty transcript.
    //
    // B11: timeout extended from 8000 → 12000ms. The ScreenCaptureKit fallback
    // path (macOS <14.4 hosts or where CoreAudio Tap init fails) takes 5-7s
    // to deliver its first audio buffer on a warm system, and ~8-10s on a
    // slower/contended host. The previous 8s timeout had only a 1-3s margin
    // and produced false-positive "0 chunks in 8s" banners during legitimate
    // SCK cold-start.
    const STUCK_WATCHDOG_MS = 12000;
    const systemAudioHealth = new SystemAudioHealthClassifier({ watchdogMs: STUCK_WATCHDOG_MS });
    const handleSystemAudioHealthDecision = (decision: any) => {
      if (!decision || decision.type === 'none') return;
      if (decision.type === 'log') {
        const logger = decision.level === 'info' ? console.log : console.warn;
        logger(`${prefix}${decision.message}`);
        // F10 (code-review 2026-08-14): sustained zero-fill is the signature
        // of a mid-meeting Screen Recording revocation on macOS — the tap
        // keeps "running" but every IO callback yields zero frames. The
        // 'mac-screen-recording-revoked-rebuild' diagnostic existed in the
        // PermissionReason machinery but NOTHING emitted it, so revoked users
        // were told to change devices (or nothing) instead of re-granting the
        // TCC permission. Probe the actual grant (bypassCache — the revocation
        // just happened, a cached 'granted' would defeat the check) and emit
        // the correct banner when the silence is explained by a lost grant.
        // Probe failure or a healthy grant keeps the log-only behavior.
        // ScreenCaptureKit only: a Core Audio tap does not use Screen Recording.
        if (decision.reason === 'sustained-zero-valued-silence' && process.platform === 'darwin' && zeroFillMeansScreenRecordingLost(capture.getActiveBackend())) {
          void resolveMacScreenCaptureCapability('sustained zero-fill diagnosis', { bypassCache: true })
            .then((cap) => {
              if (!cap.effectiveDenied) return;
              if (this.systemAudioCapture !== capture) return; // capture replaced mid-probe
              if (!this.isMeetingActive) return;
              const msg = formatPermissionMessage('mac-screen-recording-revoked-rebuild');
              console.warn(`${prefix}SystemAudioCapture ${msg}`);
              this.sendAudioCaptureFailed({
                channel: 'system',
                message: msg,
                titleKey: permissionTitleKey('mac-screen-recording-revoked-rebuild'),
                attempt: 0,
                maxAttempts: 3,
                terminal: false,
                stuck: true,
                // A blocked permission: the overlay shows it even when hidden (quietly).
                permission: true,
              });
            })
            .catch(() => { /* probe failed — keep log-only behavior */ });
        }
        // Core Audio tap: silence explained only by a declined System Audio
        // Recording grant (an explicit "denied"; "unknown" stays log-only, as a
        // quiet call does).
        if (decision.reason === 'sustained-zero-valued-silence' && process.platform === 'darwin' && zeroFillMeansSystemAudioRecordingDenied(capture.getActiveBackend(), readSystemAudioRecordingPermission(), getMacScreenCaptureStatus())) {
          if (this.systemAudioCapture === capture && this.isMeetingActive) {
            const msg = formatPermissionMessage('mac-system-audio-recording-denied');
            console.warn(`${prefix}SystemAudioCapture ${msg}`);
            this.sendAudioCaptureFailed({
              channel: 'system',
              message: msg,
              titleKey: permissionTitleKey('mac-system-audio-recording-denied'),
              attempt: 0,
              maxAttempts: 3,
              terminal: false,
              stuck: true,
              // A blocked permission: the overlay shows it even when hidden (quietly).
              permission: true,
            });
          }
        }
        return;
      }
      // darwin-only. SystemAudioHealthClassifier is platform-agnostic — it raises
      // `same-device-input-output` from the route alone — but the limitation is
      // not: the CoreAudio Process Tap cannot tap a device that is also the
      // active mic, while Windows WASAPI loopback handles that case fine (the
      // same reasoning already written on the `mac-same-device-input-output`
      // branch of formatPermissionMessage).
      //
      // Without this gate a Windows user is warned about a condition that is not
      // a problem for them, and told to change devices for no reason. The
      // helper's own !isMac fallback keeps the COPY correct — they would see the
      // generic "No System Audio for 8s" text rather than macOS instructions —
      // but the right fix is not to raise the warning at all off darwin.
      if (
        process.platform === 'darwin'
        && decision.type === 'warn-user'
        && decision.reason === 'same-device-input-output'
      ) {
        const msg = formatPermissionMessage('mac-same-device-input-output', { device: decision.device });
        console.warn(`${prefix}SystemAudioCapture ${msg}`);
        this.sendAudioCaptureFailed( {
          channel: 'system',
          message: msg,
          titleKey: permissionTitleKey('mac-same-device-input-output'),
          attempt: 0,
          maxAttempts: 3,
          terminal: decision.terminal,
          stuck: decision.stuck,
        });
      }
    };
    let stuckTimer: NodeJS.Timeout | null = null;
    const armStuckWatchdog = () => {
      handleSystemAudioHealthDecision(systemAudioHealth.handle({ kind: 'capture-started', nowMs: Date.now() }));
      // A restart of this same wrapper (mic recovery pauses and resumes system
      // audio) is a new stream: its age and quiet time start over too.
      firstChunkAtMs = 0;
      if (this.systemAudioCapture === capture) {
        this._systemAudioQuietSinceMs = 0;
        this._systemAudioHeardSignal = false;
        this._systemAudioStartedAtMs = Date.now();
      }
      if (stuckTimer) clearTimeout(stuckTimer);
      const armed: NodeJS.Timeout = stuckTimer = setTimeout(async () => {
        if (this.systemAudioCapture !== capture) return; // capture was replaced
        if (chunkCount > 0) return;                       // already producing
        if (!this.isMeetingActive) return;                // meeting ended

        // Bluetooth devices like AirPods register with separate identifiers
        // for input (cpal device name) and output (CoreAudio UID with
        // optional :input/:output suffix). When the user has the same
        // physical device on both sides of the pipeline, macOS cannot run a
        // CoreAudio Process Tap on it while it's also the active microphone
        // — the tap initializes "successfully" but every IO callback yields
        // zero frames. Surface the actual cause instead of a generic
        // "route mismatch" hint so the user knows what to change.
        // The same-device-input-output limitation is a CoreAudio Process Tap
        // constraint — only relevant on macOS. detectSameInputOutputDevice
        // is itself macOS-specific; skip the check on other platforms.
        const sameDeviceName = process.platform === 'darwin'
          ? await this.detectSameInputOutputDevice()
          : null;
        // While the devices were listed: sound came, or the capture was stopped, started again or replaced.
        if (stuckTimer !== armed || this.systemAudioCapture !== capture || !this.isMeetingActive) return;
        if (sameDeviceName) {
          handleSystemAudioHealthDecision(systemAudioHealth.handle({
            kind: 'same-device-route-detected',
            nowMs: Date.now(),
            device: sameDeviceName,
          }));
          return;
        }

        handleSystemAudioHealthDecision(systemAudioHealth.handle({ kind: 'watchdog-tick', nowMs: Date.now() }));
      }, STUCK_WATCHDOG_MS);
    };

    // Synchronous disarm closure exposed on the capture instance so endMeeting()
    // and abortStaleAudioInit() can cancel the stuck watchdog BEFORE stop()/destroy()
    // — without relying on the on('stop') event firing synchronously. Otherwise a
    // short meeting that produced 0 chunks can fire a false "system-audio-stuck"
    // banner up to 12s after the user already stopped.
    const disarmStuckWatchdog = () => {
      if (stuckTimer) { clearTimeout(stuckTimer); stuckTimer = null; }
      handleSystemAudioHealthDecision(systemAudioHealth.handle({ kind: 'capture-stopped', nowMs: Date.now() }));
    };
    (capture as any).__disarmStuckWatchdog = disarmStuckWatchdog;
    capture.on('start', armStuckWatchdog);
    capture.on('stop', disarmStuckWatchdog);
    // A system-audio 'error' means the native thread has ended (init failed,
    // or the OS stopped the stream), and the wrapper emits no 'stop' for it.
    // Left armed, the watchdog fired 12 s later on the dead capture (the one
    // recovery leaves in place after giving up) and logged "0 chunks ...
    // treating as initial silence" over a capture that never started.
    capture.on('error', disarmStuckWatchdog);
    capture.on('data', (chunk: Buffer) => {
      const now = Date.now();
      handleSystemAudioHealthDecision(systemAudioHealth.handle({ kind: 'chunk', nowMs: now, chunk }));
      // The classifier just stamped this chunk if it carried real signal.
      if (this.systemAudioCapture === capture && this._captureRecovery.isArmed('system')) {
        this.noteCaptureAudio('system', now, systemAudioHealth.lastMeaningfulSignalAtMs === now);
      }
      chunkCount++;
      if (chunkCount === 1 && stuckTimer) {
        clearTimeout(stuckTimer);
        stuckTimer = null;
      }
      // Route-mismatch watcher input: when this capture last carried real
      // signal (its first chunk, until it ever does) and whether it ever has.
      if (this.systemAudioCapture === capture) {
        const heardAt = systemAudioHealth.lastMeaningfulSignalAtMs;
        this._systemAudioQuietSinceMs = heardAt ?? (firstChunkAtMs || now);
        this._systemAudioHeardSignal = heardAt != null;
      }
      // A capture that has delivered audio for a minute proves the last
      // recovery worked, so later unrelated failures get a fresh 3-attempt
      // budget. Before, three failures spread over hours exhausted it for the
      // rest of the meeting (and the fourth now raises a terminal banner).
      if (firstChunkAtMs === 0) {
        firstChunkAtMs = now;
      } else if (
        this._systemAudioRecoveryAttempts > 0
        && now - firstChunkAtMs >= 60_000
        && this.systemAudioCapture === capture
        && !this._systemAudioRecoveryInProgress
      ) {
        this._systemAudioRecoveryAttempts = 0;
        this._systemAudioConsecutiveFailures = 0;
      }
      if (!this._sysSttRateApplied && this.googleSTT && this.systemAudioCapture === capture) {
        const rate = capture.getSampleRate();
        this.googleSTT.setSampleRate(rate);
        this.googleSTT.setAudioChannelCount?.(1);
        this._sttFailover.system?.setSampleRate(rate);
        this._sttFailover.system?.setAudioChannelCount(1);
        this._sysSttRateApplied = true;
        console.log(`${prefix}Interviewer STT rate locked from first chunk: ${rate}Hz`);
      }
      if (chunkCount <= 3 || chunkCount % 500 === 0) {
        // `googleSTT` is the interviewer provider of any kind. Name the one
        // createSTTProvider actually built (Google when a key is missing), not
        // the field: issue #668 read "googleSTT=active" on Local STT.
        const sttLabel = this.googleSTT
          ? `${this._sttGapProvider.system.effective || 'unknown'}${this._sttFailover.system?.active ? ' (stand-in carrying)' : ''}`
          : 'NULL';
        console.log(`${prefix}SystemAudio->STT: chunk #${chunkCount}, ${chunk.length}B, stt=${sttLabel}`);
      }


      // Instance-identity guard, mirroring the watchdog (capture-replaced
      // check above) and the rate lock: a capture that lost ownership of
      // this.systemAudioCapture mid-rebuild (recovery / route-change / resume
      // interleaving) must not keep pumping PCM into the live STT socket —
      // interleaved with the owner's audio it garbles the interviewer
      // transcript (F-102).
      if (this.systemAudioCapture === capture) {
        const captured = chunk;
        // Paused from the notepad: silence of the same length (transcriptionPause.ts).
        chunk = this.transcriptionPause.gate(chunk);
        this.audioLevelMeter.note('system', this.transcriptionPause.isPaused() ? 0 : audioLevel(chunk));
        this.googleSTT?.write(chunk);
        // Gap recovery's ring buffer (sttGapRecovery.ts): a copy, nothing waits.
        if (this.sttGap.isActive()) {
          if (!gapRate) gapRate = capture.getSampleRate();
          this.sttGap.onAudio('system', chunk, gapRate);
        }
        // A stand-in while the provider is down (sttFailover.ts); nothing otherwise.
        this._sttFailover.system?.write(chunk);
        // Counted last, when this chunk is on its way (meetingAudio.ts).
        countHeard(captured, chunk === captured && !!this.googleSTT);
      }
    });
    capture.on('sample_rate_changed', (rate: number) => {
      console.log(`${prefix}SystemAudioCapture rate updated dynamically to ${rate}Hz`);
      gapRate = rate;
      if (this.systemAudioCapture === capture) {
        this.googleSTT?.setSampleRate(rate);
        this._sttFailover.system?.setSampleRate(rate);
      }
    });
    capture.on('speech_ended', () => {
      if (this.systemAudioCapture === capture) {
        this.googleSTT?.notifySpeechEnded?.();
        this._sttFailover.system?.notifySpeechEnded();
        // The user's held words (RestSTT, issue #698) go up with the interviewer's.
        this.googleSTT_User?.releaseHeldSpeech?.();
        // Auto Answer: the local VAD saw the interviewer stop. For a provider
        // with no end-of-turn event of its own this is the only early signal;
        // the controller guards against a half-transcribed turn by ignoring the
        // stop while an interim is dangling. Excluded: providers whose FINAL
        // is produced by the end of the segment itself, with no interim to
        // guard on — the REST ones (Groq Whisper, Azure, IBM Watson), OpenAI
        // (its whisper-1 REST fallback; its Realtime mode emits its own
        // endpoint anyway) and the local models (their own VAD closes the
        // segment, then inference runs). For those the stop always precedes
        // the text, so it would judge the turn without its last words: they
        // get the stop as a hint for the final that FOLLOWS it instead
        // (F-LAT-07; the engine ignores it once the interviewer speaks again).
        if (this.isAutoAnswerActive() && this.isMeetingActive) {
          try {
            const { CredentialsManager } = require('./services/CredentialsManager');
            // While the provider is down its stand-in's words count (sttFailover.ts), and most of those come after the stop.
            const provider = this._sttFailover.system?.fallbackId ?? CredentialsManager.getInstance().getSttProvider();
            if (loadAutoAnswerPremium().acceptsLocalSpeechEndHint(provider)) {
              this.simpleAutoAnswer.onLocalSpeechEnd();
            } else if (provider && provider !== 'none') {
              this.simpleAutoAnswer.onLocalSpeechEndBeforeFinal();
            }
          } catch { /* an endpoint hint must never break capture */ }
        }
      }
    });
    capture.on('speech_edge', (edge: SpeechEdge) => {
      // Auto Answer's stall cap: the interviewer talking again ends the stop
      // it would otherwise promote a frozen interim on.
      if (this.systemAudioCapture === capture && edge?.channel === 'interviewer' && edge.speaking) {
        this.simpleAutoAnswer.onLocalSpeechStart();
        // The user's held words (RestSTT, issue #698) go up before the
        // interviewer's reply, so the transcript keeps its order.
        this.googleSTT_User?.releaseHeldSpeech?.();
      }
    });
    // setupAudioRecoveryHandler registers its own 'error' listener — do not
    // add a duplicate logger here or the same error reports twice.
    this.setupAudioRecoveryHandler();
  }

  /**
   * Tells the diagnostics (audio/meetingAudio.ts) when a capture starts, stops
   * and fails, and returns what counts its chunks. Called first when a capture
   * is wired, so an error is told before a recovery replaces the capture.
   */
  private listenForMeetingAudio(channel: SttSource, capture: SystemAudioCapture | MicrophoneCapture, backend: () => string): (chunk: Buffer, sentToStt: boolean) => void {
    const handle = { backend };
    // Asked of the capture once per start, at its first chunk: every later chunk has the same rate, or says so.
    let rate = 0;
    capture.on('start', () => {
      rate = 0;
      this.meetingAudio.captureOpened(channel, handle);
      if (channel === 'mic') this.noteMicDevice();
    });
    capture.on('stop', () => this.meetingAudio.captureStopped(channel, handle));
    capture.on('error', (err: Error) => this.meetingAudio.captureFailed(channel, err, handle));
    capture.on('sample_rate_changed', (changed: number) => { rate = changed; });
    return (chunk, sentToStt) => {
      if (!rate) { try { rate = capture.getSampleRate(); } catch { /* counted at the usual rate */ } }
      this.meetingAudio.audio(channel, chunk, rate, sentToStt, handle);
    };
  }

  /** The microphone in use: the one the meeting asked for, else the system's default. Only its kind is kept. */
  private noteMicDevice(): void {
    this.meetingAudio.device('mic', this._lastRequestedInputDeviceId || this._lastObservedDefaultInputId);
  }

  /** The speaker `capture` listens to, by its name in `outputs`. Only its kind is kept. Never throws: a meeting is saved right after it. */
  private noteSpeakerDevice(capture: SystemAudioCapture | null, outputs: AudioDevice[]): void {
    if (!capture) return;
    try { this.meetingAudio.device('system', this.getEffectiveOutputDeviceName(capture.getRequestedDeviceId() ?? undefined, outputs)); } catch { /* its kind stays as it was */ }
  }

  private wireMicCapture(capture: MicrophoneCapture, label: string = ''): void {
    const prefix = label ? `[Main] ${label} ` : '[Main] ';
    let chunkCount = 0;
    // Rate of the PCM this capture emits, for gap recovery (read once, then on change).
    let gapRate = 0;
    const countHeard = this.listenForMeetingAudio('mic', capture, () => '');
    // Mirror of the system-audio stuck watchdog: if the cpal callback never
    // produces samples within STUCK_WATCHDOG_MS of start (USB mic that
    // disappears on open, exclusive-mode contention with another app,
    // default device returning a handle that's actually muted), surface a
    // clear UI signal instead of letting the user transcript silently die.
    //
    // B11: timeout extended from 8000 → 12000ms to mirror the system-audio
    // watchdog. cpal cold-start on USB hot-replug or Bluetooth HFP transition
    // can take 5-9s on contended hardware.
    //
    // Counted from when the microphone is open: start() returns before that, and
    // one that does not open is told by its own error. Counted from start(), a
    // slow one got both notices, 3 s apart (issue #886).
    const STUCK_WATCHDOG_MS = 12000;
    let stuckTimer: NodeJS.Timeout | null = null;
    const armStuckWatchdog = () => {
      if (stuckTimer) clearTimeout(stuckTimer);
      stuckTimer = setTimeout(() => {
        if (this.microphoneCapture !== capture) return;
        if (chunkCount > 0) return;
        if (!this.isMeetingActive) return;
        console.warn(`${prefix}MicrophoneCapture produced 0 chunks in ${STUCK_WATCHDOG_MS / 1000}s — likely silent capture (device contention, hot-unplug, or muted input).`);
        this.sendAudioCaptureFailed( {
          channel: 'mic',
          message: `No audio from your microphone for ${STUCK_WATCHDOG_MS / 1000}s. Check it is unmuted and not in use by another app.`,
          attempt: 0,
          maxAttempts: 3,
          terminal: false,
          stuck: true,
        });
      }, STUCK_WATCHDOG_MS);
    };
    // Mirror wireSystemCapture: expose a synchronous disarm closure so the mic
    // stuck watchdog can be cancelled BEFORE stop()/destroy() during teardown.
    let opening = 0;
    const disarmStuckWatchdog = () => {
      opening++;
      if (stuckTimer) { clearTimeout(stuckTimer); stuckTimer = null; }
    };
    const armStuckWatchdogOnceOpen = () => {
      const mine = ++opening;
      // A recovery tells of one that does not open only after its third try, which takes
      // a minute when each one hangs: there it counts from the start, unless a warning is up.
      if (this._micRecoveryInProgress && !this._captureRecovery.isArmed('mic')) armStuckWatchdog();
      capture.whenOpen().then(
        () => { if (mine === opening) armStuckWatchdog(); },
        () => { if (mine === opening) disarmStuckWatchdog(); }, // its own error tells it
      );
    };
    (capture as any).__disarmStuckWatchdog = disarmStuckWatchdog;
    capture.on('start', armStuckWatchdogOnceOpen);
    capture.on('stop', disarmStuckWatchdog);
    // Inter-chunk gap tracking — see wireSystemCapture for rationale.
    let lastChunkAt = 0;
    // Mic TCC / muted-input zero-fill detector. cpal will happily open a mic
    // stream and deliver silent (peak=0) buffers when:
    //   - macOS Microphone permission was revoked between TCC check and start,
    //   - the OS muted the input via the menu bar mic indicator,
    //   - the hardware mic is physically muted (some Jabra/Bose headsets),
    //   - exclusive-mode contention with a meeting app (Zoom/Teams) on Windows.
    // Same shape as the system tap zero-fill: chunks arrive on cadence but every
    // sample is 0. Without this, the user just sees an empty user transcript
    // and assumes the meeting itself is broken.
    const ZEROFILL_OBSERVATION_MS = 12000;
    let firstChunkAt = 0;
    let zerofillLatched = false;
    let zerofillTriggered = false;
    // One-shot guard for the mid-meeting HFP-degradation backstop below.
    let hfpDegradationChecked = false;
    capture.on('data', (chunk: Buffer) => {
      const now = Date.now();
      if (lastChunkAt > 0) {
        const gap = now - lastChunkAt;
        if (gap > 2000 && gap < 8000) {
          console.warn(`${prefix}Mic chunk gap ${gap}ms — likely transient device change (USB hot-plug, BT reconnect). Resuming.`);
        }
      }
      lastChunkAt = now;
      chunkCount++;
      if (chunkCount === 1 && stuckTimer) {
        clearTimeout(stuckTimer);
        stuckTimer = null;
      }
      // The raw chunk (before the meeting-mute and pause gates), measured only
      // while a mic warning is up: the same peak-to-peak floor as the zero-fill
      // detector below.
      if (this.microphoneCapture === capture && this._captureRecovery.isArmed('mic')) {
        this.noteCaptureAudio('mic', now, peakToPeakInt16LE(chunk) > 100);
      }
      if (!this._micSttRateApplied && this.googleSTT_User && this.microphoneCapture === capture) {
        const rate = capture.getSampleRate();
        this.googleSTT_User.setSampleRate(rate);
        this.googleSTT_User.setAudioChannelCount?.(1);
        this._sttFailover.mic?.setSampleRate(rate);
        this._sttFailover.mic?.setAudioChannelCount(1);
        this._micSttRateApplied = true;
        console.log(`${prefix}User STT rate locked from first mic chunk: ${rate}Hz`);
        // The native module prints its device format to stdout only; this puts
        // it in natively_debug.log (see micRateDiagnostics.ts for why).
        const micFormat = describeMicRate({
          emittedRate: rate,
          nativeRate: capture.getNativeSampleRate(),
          channels: capture.getChannelCount(),
        });
        (micFormat.unusual ? console.warn : console.log)(`${prefix}${micFormat.line}`);
      }

      // HFP-degradation backstop. The proactive reconfigureAudio check handles
      // the common case (default mic + Bluetooth output) at meeting start; this
      // catches what it can't see statically: the OS default mic resolving to a
      // Bluetooth device while output is the laptop speakers, or a device
      // dropping into HFP mid-meeting. The NATIVE rate is ground truth — macOS
      // opens a built-in/USB mic at 44.1/48kHz, but a Bluetooth mic in HFP "call
      // mode" reports ≤24kHz. So ≤24kHz native means the mic is degraded
      // regardless of how it's named ('default' lists as "Default Microphone",
      // never the hardware name — which is why the name check alone missed
      // AirPods). Checked once per capture (hfpDegradationChecked), after open.
      // Darwin-only: Windows BT mics don't exhibit this exact rate collapse.
      if (!hfpDegradationChecked && process.platform === 'darwin' && this.microphoneCapture === capture) {
        hfpDegradationChecked = true;
        void (async () => { try {
          const nativeRate = capture.getNativeSampleRate?.() ?? 0;
          if (nativeRate > 0 && nativeRate <= 24000) {
            const builtIn = this.findBuiltInInputDevice(await AudioDevices.list('input'));
            // The meeting can end in that wait, or go on with another mic.
            if (!this.isMeetingActive || this.microphoneCapture !== capture) return;
            const alreadyBuiltIn =
              !!builtIn &&
              !!this._lastRequestedInputDeviceId &&
              this.normalizeDeviceName(builtIn.name) ===
                this.normalizeDeviceName(this._lastRequestedInputDeviceId);

            if (builtIn && !alreadyBuiltIn) {
              // Auto-switch to the built-in mic — the "just works" path. The BT
              // device stays the audio OUTPUT (A2DP), so the user keeps hearing
              // the meeting in their earbuds. reconfigureAudio tears down +
              // recreates the mic capture; the wait above has left the data
              // handler, so the live stream is not re-entered.
              console.warn(`${prefix}Mic native rate ${nativeRate}Hz indicates Bluetooth HFP (degraded). Auto-switching to built-in mic "${builtIn.name}".`);
              await this.reconfigureAudio(builtIn.id, this._lastRequestedOutputDeviceId, { insteadOf: capture });
            } else if (!builtIn) {
              console.warn(`${prefix}Mic in HFP (native ${nativeRate}Hz) but no built-in mic to switch to.`);
              this.sendAudioCaptureFailed({
                channel: 'mic',
                message: `Your mic is in low-quality Bluetooth call mode. Switch output to the speakers, or use another mic.`,
                attempt: 0,
                maxAttempts: 0,
                terminal: false,
                stuck: false,
                // Advice the overlay shows once per meeting, lowest priority.
                // Without the flag it was dropped with the transient recovery
                // reports and never reached the user.
                advisory: true,
              });
            }
          }
        } catch (e) {
          console.warn(`${prefix}HFP degradation check failed (non-fatal):`, e);
        } })();
      }

      if (!zerofillLatched && !zerofillTriggered) {
        if (firstChunkAt === 0) firstChunkAt = now;
        // B10: peak-to-peak detection — see wireSystemCapture for full rationale.
        // Pre-fix `abs(sample) > 8` false-latched on DC bias from muted-but-biased
        // mics (USB/Bluetooth hardware bias of ±10..±50 is common), permanently
        // disabling the detector. Peak-to-peak (max - min) is DC-offset invariant.
        let minS = 32767;
        let maxS = -32768;
        const stride = Math.max(2, (chunk.length >> 5) & ~1);
        for (let i = 0; i + 1 < chunk.length; i += stride) {
          const s = chunk.readInt16LE(i);
          if (s < minS) minS = s;
          if (s > maxS) maxS = s;
        }
        const peakToPeak = maxS - minS;
        if (peakToPeak > 100) {
          zerofillLatched = true;
        } else if (now - firstChunkAt >= ZEROFILL_OBSERVATION_MS) {
          zerofillTriggered = true;
          console.warn(`${prefix}Mic chunks all zero-filled (peak-to-peak < 100) for ${ZEROFILL_OBSERVATION_MS / 1000}s — TCC denial or device-mute suspected.`);
          this.sendAudioCaptureFailed( {
            channel: 'mic',
            message: formatPermissionMessage('mic-zero-fill'),
            titleKey: permissionTitleKey('mic-zero-fill'),
            attempt: 0,
            maxAttempts: 3,
            terminal: false,
            stuck: true,
            // Most often a blocked mic permission: shown even on a hidden overlay.
            permission: true,
          });
        }
      }

      // Instance-identity guard — same rationale as the system-audio data
      // path (F-102): only the capture that owns this.microphoneCapture may
      // feed the user STT socket.
      if (this.microphoneCapture === capture) {
        // Muted in the meeting app ("Follow the meeting app's mute"): silence of
        // the same length, so the stream keeps its timing. The checks above
        // still read the real chunk.
        // Paused from the notepad, the same: silence (transcriptionPause.ts).
        const heard = this.transcriptionPause.gate(meetingMuteSync.gate(chunk));
        this.audioLevelMeter.note('mic', this.transcriptionPause.isPaused() ? 0 : audioLevel(heard));
        this.googleSTT_User?.write(this.sttGap.forMicConnection(heard));
        // Gap recovery's ring buffer (sttGapRecovery.ts): a copy, nothing waits.
        if (this.sttGap.isActive()) {
          if (!gapRate) gapRate = capture.getSampleRate();
          this.sttGap.onAudio('mic', heard, gapRate, heard !== chunk);
        }
        // A stand-in while the provider is down (sttFailover.ts); nothing otherwise.
        this._sttFailover.mic?.write(heard);
        // The chunk as it was captured, counted last (meetingAudio.ts).
        countHeard(chunk, heard === chunk && !!this.googleSTT_User);
      }
    });
    capture.on('sample_rate_changed', (rate: number) => {
      console.log(`${prefix}MicrophoneCapture rate updated dynamically to ${rate}Hz`);
      gapRate = rate;
      if (this.microphoneCapture === capture) {
        this.googleSTT_User?.setSampleRate(rate);
        this._sttFailover.mic?.setSampleRate(rate);
      }
    });
    capture.on('speech_ended', () => {
      if (this.microphoneCapture === capture) {
        this.googleSTT_User?.notifySpeechEnded?.();
        this._sttFailover.mic?.notifySpeechEnded();
      }
    });
    capture.on('speech_edge', (edge: SpeechEdge) => {
    });
    // setupMicRecoveryHandler registers its own 'error' listener.
    this.setupMicRecoveryHandler();
  }

  private async setupSystemAudioPipeline(): Promise<void> {
    // REMOVED EARLY RETURN: if (this.systemAudioCapture && this.microphoneCapture) return; // Already initialized

    try {
      // 1. Initialize Captures if missing
      // If they already exist (e.g. from reconfigureAudio), they are already wired to write to this.googleSTT/User
      //
      // B6: ALWAYS re-evaluate screen-recording permission at pipeline setup,
      // regardless of whether a SystemAudioCapture wrapper already exists.
      // Pre-fix this check was gated on `!this.systemAudioCapture`, so a stale
      // wrapper that survived from a prior meeting (mid-stream reconfigureAudio
      // failure, deferred teardown, etc.) would prevent the permission re-check,
      // and a between-meeting TCC revoke would cause the next meeting to
      // silently zero-fill with no banner — the exact pattern the audit
      // identified for "permissions granted (then revoked), no transcription."
      const screenCapability = await resolveMacSystemAudioCapability('system audio pipeline setup');

      if (screenCapability.effectiveDenied) {
        const message = screenCapability.message ?? formatPermissionMessage('screen-recording-denied');
        console.warn('[Main] Screen Recording permission denied at pipeline setup. Tearing down any stale system audio capture; meeting will run mic-only.');
        this.sendSystemAudioPermissionDenied(message, screenCapability.titleKey ?? permissionTitleKey('screen-recording-denied'));
        this.broadcastDeviceSelection({
          kind: 'output',
          requested: null,
          actual: null,
          fellBack: true,
          reason: 'screen-recording-permission-denied',
        });
        // B6: tear down any stale capture so the 2nd meeting after a
        // between-meeting TCC revoke doesn't continue feeding the STT
        // pipeline zero-filled audio against a now-denied permission.
        if (this.systemAudioCapture) {
          try {
            await this.systemAudioCapture.destroy();
          } catch (destroyErr) {
            console.warn('[Main] Stale system audio capture destroy failed during permission-denied path:', destroyErr);
          }
          this.systemAudioCapture = null;
          this._sysSttRateApplied = false;
        }
      } else if (!this.systemAudioCapture) {
        // B3: wrap construction + wiring in its own try/catch so a native-module
        // failure (NAPI throw, HAL/WASAPI resource exhaustion, internal error
        // from SystemAudioCapture ctor) doesn't silently leave systemAudioCapture
        // null with no watchdog armed and no UI signal. Pre-fix the throw was
        // caught by the outer catch at the bottom of the function, which only
        // console.error'd — the caller then proceeded with a null capture, the
        // STT WS connected, the user saw "Listening for audio…" forever, and
        // no banner ever surfaced.
        try {
          this.systemAudioCapture = new SystemAudioCapture();
          this.wireSystemCapture(this.systemAudioCapture);
          // Transparency: tell the renderer which device is actually being captured
          // even on the no-metadata default path. Previously only reconfigureAudio
          // broadcast this, so a meeting started without an explicit device choice
          // left the UI in the dark about whether system audio was using the
          // expected output route.
          this.broadcastDeviceSelection({
            kind: 'output',
            requested: null,
            actual: 'default',
            fellBack: false,
          });
        } catch (capErr) {
          console.error('[Main] SystemAudioCapture construction failed:', capErr);
          this.systemAudioCapture = null;
          this.sendAudioCaptureFailed({
            channel: 'system',
            message: 'System audio capture could not start. Restart Natively.',
            attempt: 0,
            maxAttempts: 0,
            terminal: true,
            stuck: false,
          });
        }
      }
      // If !effectiveDenied && this.systemAudioCapture already exists, the
      // existing wrapper is assumed correct (its watchdogs will detect any
      // zero-fill or stuck state and surface via audio-capture-failed).

      if (!this.microphoneCapture) {
        // B3: same defense for mic ctor throws (USB device disappears on open,
        // exclusive-mode steal). Outer try/catch only logged; user got no banner.
        try {
          this.microphoneCapture = new MicrophoneCapture();
          this.wireMicCapture(this.microphoneCapture);
        } catch (capErr) {
          console.error('[Main] MicrophoneCapture construction failed:', capErr);
          this.microphoneCapture = null;
          this.sendAudioCaptureFailed({
            channel: 'mic',
            message: 'The microphone could not be opened. Check it is connected and free, then restart Natively.',
            attempt: 0,
            maxAttempts: 0,
            terminal: true,
            stuck: false,
          });
        }
      }

      // 2. Initialize STT Services if missing
      // STT init wraps each createSTTProvider in its own try/catch so a single
      // provider failure (bad API key, missing credentials file, network error
      // during constructor) doesn't break the entire pipeline AND the user gets
      // a specific UI signal instead of the generic "no transcript" experience.
      const { CredentialsManager } = require('./services/CredentialsManager');
      const sttProv = CredentialsManager.getInstance().getSttProvider();

      if (!this.googleSTT) {
        console.log(`[Main] Creating interviewer STT provider: ${sttProv}`);
        try {
          this.googleSTT = this.createSTTProvider('interviewer');
        } catch (sttErr) {
          console.error(`[Main] Interviewer STT init failed (${sttProv}):`, sttErr);
          this.googleSTT = null;
        }
        // 'none' is no transcription BY CHOICE (createSTTProvider returns null
        // for it), not a provider that failed: the overlay says "Transcription
        // Not Configured" for that. Reported as a failure, it left a red banner
        // up that only a click removes, beside "Free trial started" once the
        // trial that starts with the meeting had brought transcription up.
        if (!this.googleSTT && sttProv !== 'none') {
          this.sendAudioCaptureFailed( {
            channel: 'system',
            message: `Speech-to-text provider "${sttProv}" could not start for system audio. Check its API key in Settings.`,
            attempt: 0,
            maxAttempts: 0,
            terminal: true,
            stuck: false,
            // A provider fault: the channel carrying audio says nothing about it.
            clearsOnRecovery: false,
          });
        }
      }

      if (!this.googleSTT_User) {
        console.log(`[Main] Creating user STT provider: ${sttProv}`);
        try {
          this.googleSTT_User = this.createSTTProvider('user');
        } catch (sttErr) {
          console.error(`[Main] User STT init failed (${sttProv}):`, sttErr);
          this.googleSTT_User = null;
        }
        if (!this.googleSTT_User && sttProv !== 'none') {
          this.sendAudioCaptureFailed( {
            channel: 'mic',
            message: `Speech-to-text provider "${sttProv}" could not start for your microphone. Check its API key in Settings.`,
            attempt: 0,
            maxAttempts: 0,
            terminal: true,
            stuck: false,
            // A provider fault: the channel carrying audio says nothing about it.
            clearsOnRecovery: false,
          });
        }
      }

      // STT sample rate is now applied lazily on the first chunk arrival
      // (see the 'data' handlers above). Pre-configuring here was racy because
      // SystemAudioCapture's monitor doesn't exist until start() and returns
      // the constructor default (48000) until the native bg-init thread
      // publishes the real rate — which on Windows after Fix #2 is known
      // synchronously, but on macOS CoreAudio Tap takes ~5-7s to propagate.
      this._sysSttRateApplied = false;
      this._micSttRateApplied = false;

      if (this._verboseLogging) console.log('[Main] Full Audio Pipeline (System + Mic) Initialized (Ready)');

    } catch (err) {
      console.error('[Main] Failed to setup System Audio Pipeline:', err);
    }
  }

  /**
   * PERF: Pre-construct STT provider objects at app launch so the meeting-start
   * critical path doesn't pay for createSTTProvider (which does CredentialsManager
   * lookup + listener wiring + per-provider class init).
   *
   * NOTE: this only constructs the JS objects. Provider sockets are still opened
   * lazily on first .write() / .start() — opening idle sockets at app launch
   * would burn provider quota and is provider-specific behavior we don't want
   * to assume. The actual streaming-WebSocket cold-start is a separate (larger)
   * optimization that should be done per-provider.
   *
   * Safe to call multiple times: existence guards in setupSystemAudioPipeline
   * prevent duplicate construction.
   */
  public prewarmSttProviders(): void {
    if (this.googleSTT && this.googleSTT_User) return;
    try {
      if (!this.googleSTT) {
        console.log('[Main] Pre-warming interviewer STT provider...');
        this.googleSTT = this.createSTTProvider('interviewer');
      }
      if (!this.googleSTT_User) {
        console.log('[Main] Pre-warming user STT provider...');
        this.googleSTT_User = this.createSTTProvider('user');
      }
    } catch (err) {
      // Pre-warm failure is non-fatal; setupSystemAudioPipeline will retry on
      // first meeting start with full error handling.
      console.warn('[Main] STT pre-warm failed (will retry on meeting start):', err);
    }
  }

  /**
   * Restart system + mic captures after a macOS sleep/wake cycle.
   *
   * Why this exists: when the laptop sleeps (lid close, "Sleep" menu, idle
   * timeout), CoreAudio invalidates the AggregateDevice handle, the SCK
   * stream silently dies, and the Process Tap stops delivering buffers. On
   * resume the OS doesn't notify our IO proc, so the captures sit there
   * looking healthy (chunkCount > 0 from before sleep, isRecording=true)
   * but never produce another chunk. The 8s no-chunks watchdog *would*
   * eventually fire, but only on the path where chunkCount stays at 0 — it
   * doesn't help mid-meeting after we've already seen audio.
   *
   * The WS connection is similarly half-dead: TCP keepalive won't notice
   * for 2+ hours on macOS, and meanwhile the renderer shows a frozen
   * transcript and a "Connected" badge.
   *
   * Cleanest fix: on system resume, if a meeting is active, destroy and
   * recreate both captures using the same device IDs the user originally
   * picked. The STT WS will close as a side effect of the capture stop and
   * reconnect via the existing scheduleReconnect path. Total dead air is
   * ~500ms — a small price for guaranteed recovery.
   */
  public async restartCapturesAfterResume(): Promise<void> {
    if (!this.isMeetingActive) {
      console.log('[Main] System resume — no active meeting, nothing to restart.');
      return;
    }
    // An Ambient AI Chat meeting has no captures to restart. Going on would
    // open the mic and system audio and start transcribing on every wake.
    if (this._meetingWithoutAudio) {
      console.log('[Main] System resume — this meeting runs without audio (Ambient AI Chat), nothing to restart.');
      return;
    }
    console.log('[Main] System resume — restarting captures so CoreAudio/cpal handles are fresh.');
    // Stop (or a new meeting) can land in every wait below. What is built after
    // one belongs to the meeting that was running at wake-up and to no other:
    // it used to leave the microphone open and transcribing with no meeting.
    const resumeGeneration = this._meetingGeneration;
    const isResumeMeeting = () => this.isMeetingActive && this._meetingGeneration === resumeGeneration;

    // B7: reset ALL audio recovery state BEFORE recreating captures. State is
    // tied to a SPECIFIC capture instance's failure history; once we destroy
    // + recreate, the fresh captures must get a clean slate. Mirrors the
    // fuller reset done in startMeeting. Pre-fix:
    //   1. Counter saturation (attempts == 3) caused the early-return guards
    //      in setupMicRecoveryHandler / setupAudioRecoveryHandler to drop
    //      the FIRST post-wake error event silently — cpal frequently
    //      emits a transient 'error' on wake, which was the exact bug.
    //   2. A pre-sleep recovery in flight (`_*RecoveryInProgress = true`)
    //      AND its pending `_*RecoveryTimer` would still be referenced by
    //      the abandoned recovery promise after wake, so a stale recovery
    //      could land on a freshly recreated capture.
    this._systemAudioRecoveryInProgress = false;
    this._systemAudioRecoveryAttempts = 0;
    this._systemAudioConsecutiveFailures = 0;
    if (this._systemAudioRecoveryTimer) {
      clearTimeout(this._systemAudioRecoveryTimer);
      this._systemAudioRecoveryTimer = null;
    }
    this._micRecoveryInProgress = false;
    this._micRecoveryAttempts = 0;
    if (this._micRecoveryTimer) {
      clearTimeout(this._micRecoveryTimer);
      this._micRecoveryTimer = null;
    }

    // STT sockets do NOT reliably survive a sleep/wake cycle: the WebSocket can be
    // half-open (no FIN observed) so writes after wake silently go nowhere and no
    // transcript ever arrives. Recreating the captures alone (below) left the OLD
    // STT instances in place, relying on an assumed-but-not-coded reconnect (audit
    // finding #5). Explicitly tear them down here — same pattern as
    // _doReconfigureSttProvider — and recreate fresh instances after the captures
    // are back, so the data path wires to live sockets. Captures are already
    // stopped/destroyed below, so no audio events race this teardown.
    if (this.googleSTT) {
      try { this.googleSTT.stop(); this.googleSTT.removeAllListeners(); } catch (e) { console.warn('[Main] Resume: googleSTT teardown threw:', e); }
      this.googleSTT = null;
    }
    if (this.googleSTT_User) {
      try { this.googleSTT_User.stop(); this.googleSTT_User.removeAllListeners(); } catch (e) { console.warn('[Main] Resume: googleSTT_User teardown threw:', e); }
      this.googleSTT_User = null;
    }

    // Mic first. MicrophoneCapture is lazy-init: start() constructs the cpal
    // input stream. Do this before starting the CoreAudio system tap so cpal
    // does not negotiate input while the aggregate device IO proc is active.
    // Mic usually survives sleep, but recreate to be safe; cpal exclusive mode
    // on Windows can silently drop the stream.
    const micFailed = (err: unknown) => {
      console.error('[Main] Resume: failed to restart mic capture:', err);
      this.meetingAudio.captureFailed('mic', err);
      this.sendAudioCaptureFailed( {
        channel: 'mic',
        message: 'Microphone did not restart after wake. Close other apps using the mic, then restart the meeting.',
        attempt: 0,
        maxAttempts: 0,
        terminal: true,
        stuck: false,
      });
    };
    const sleptMic = this.microphoneCapture;
    if (sleptMic) {
      try {
        await sleptMic.destroy();
      } catch (e) {
        console.warn('[Main] Resume: mic capture destroy threw:', e);
      }
      if (!isResumeMeeting()) return;
    }
    try {
      if (this.microphoneCapture !== sleptMic) {
        // The user picked another microphone meanwhile (reconfigureAudio).
        console.warn('[Main] Resume: mic capture rebuilt by another flow mid-await — keeping theirs.');
      } else {
        this.microphoneCapture = null;
        this.microphoneCapture = new MicrophoneCapture(this._lastRequestedInputDeviceId);
        this._micSttRateApplied = false;
        this.wireMicCapture(this.microphoneCapture, '(Resume)');
        this.microphoneCapture.start();
        this.whenMicFailsToOpen(this.microphoneCapture, micFailed);
      }
    } catch (err) {
      micFailed(err);
    }

    // System audio (CoreAudio Tap is the most fragile across sleep cycles).
    // Start it after the mic stream has been constructed to avoid CoreAudio HAL
    // contention during resume as well as initial meeting start.
    const sleptSystemAudio = this.systemAudioCapture;
    if (sleptSystemAudio) {
      try {
        await sleptSystemAudio.destroy();
      } catch (e) {
        console.warn('[Main] Resume: system capture destroy threw:', e);
      }
      if (!isResumeMeeting()) return;
      if (this.systemAudioCapture === sleptSystemAudio) this.systemAudioCapture = null;
    }
    try {
      const screenCapability = await resolveMacSystemAudioCapability('resume capture restart');
      if (!isResumeMeeting()) return;
      if (screenCapability.effectiveDenied) {
        this.sendSystemAudioPermissionDenied(
          screenCapability.message ?? formatPermissionMessage('screen-recording-denied'),
          screenCapability.titleKey ?? permissionTitleKey('screen-recording-denied'),
        );
        this.broadcastDeviceSelection({
          kind: 'output',
          requested: this._lastRequestedOutputDeviceId || null,
          actual: null,
          fellBack: true,
          reason: 'screen-recording-permission-denied',
        });
      } else if (this.systemAudioCapture) {
        // Ownership revalidation — same rationale as the route-change and
        // recovery flows (F-102): another rebuild assigned the field while we
        // awaited the capability check; keep theirs instead of orphaning it.
        console.warn('[Main] Resume: capture rebuilt by another flow mid-await — keeping theirs.');
      } else {
        this.systemAudioCapture = new SystemAudioCapture(this._lastRequestedOutputDeviceId);
        this._sysSttRateApplied = false;
        this.wireSystemCapture(this.systemAudioCapture, '(Resume)');
        this.systemAudioCapture.start();
      }
    } catch (err) {
      if (!isResumeMeeting()) return;
      console.error('[Main] Resume: failed to restart system capture:', err);
      this.meetingAudio.captureFailed('system', err);
      this.sendAudioCaptureFailed( {
        channel: 'system',
        message: 'System audio capture failed to restart after wake. End and restart the meeting to recover.',
        attempt: 0,
        maxAttempts: 0,
        terminal: true,
        stuck: false,
      });
    }

    // Recreate the STT providers we tore down above so the freshly-restarted
    // captures feed live sockets (audit finding #5). Mirrors the STT block in
    // setupSystemAudioPipeline + the .start() in _doReconfigureSttProvider. Each
    // is guarded so a single provider failure doesn't abort the other channel; a
    // failed createSTTProvider leaves the field null and the capture's `?.write`
    // becomes a no-op rather than throwing. We only recreate ones we nulled, so
    // there is no risk of double-starting an existing provider.
    if (!this.googleSTT) {
      try {
        this.googleSTT = this.createSTTProvider('interviewer');
        this.googleSTT?.start();
      } catch (sttErr) {
        console.error('[Main] Resume: interviewer STT recreate failed:', sttErr);
        this.googleSTT = null;
      }
    }
    if (!this.googleSTT_User) {
      try {
        this.googleSTT_User = this.createSTTProvider('user');
        this.googleSTT_User?.start();
      } catch (sttErr) {
        console.error('[Main] Resume: user STT recreate failed:', sttErr);
        this.googleSTT_User = null;
      }
    }
    this.sttClientsReplaced();
  }

  /**
   * Broadcast which device the main process actually opened, vs what the
   * renderer requested. Renderer subscribes to this so it can show a banner
   * when fallback to default occurred (e.g. saved AirPods name no longer in
   * the cpal list because they're disconnected). Without this signal the UI
   * shows "AirPods selected" but capture is silently using built-in mic.
   */
  private broadcastDeviceSelection(payload: {
    kind: 'input' | 'output';
    requested: string | null;
    actual: string | null;
    fellBack: boolean;
    reason?: string;
  }): void {
    console.log(`[Main] device-selection-applied:`, payload);
    this.sendToSettingsSurfaces('device-selection-applied', payload);
    // The overlay (NativelyInterface) clears a stale "system audio gave up"
    // banner when a rebuild lands on a working device. Not via
    // sendToMeetingSurfaces: the launcher already got it above.
    const overlay = this.windowHelper.getOverlayWindow();
    if (overlay) this.sendToWindow(overlay, 'device-selection-applied', payload);
  }

  /**
   * Normalize a device id from the renderer/localStorage into the canonical
   * "use the system default" form (undefined). Treats null, empty string, and
   * the literal sentinel "default" as equivalent to "no preference".
   *
   * This matters because Rust's `list_input_devices()` returns ("default",
   * "Default Microphone") as the first option, so the renderer's "Default"
   * dropdown choice gets persisted as the literal string "default" — which
   * is truthy in JS and would otherwise:
   *   - defeat the default-output watcher's `_lastRequestedOutputDeviceId`
   *     guard (it skipped polling for users on Default because the field
   *     was the truthy string "default" instead of undefined),
   *   - leave the reconfigureAudio device-id comparison dependent on the
   *     exact string the renderer happened to send,
   *   - cause the mic recovery handler to attempt recreation with the
   *     literal "default" string (which Rust handles correctly, but only
   *     because of explicit special-casing in microphone.rs/sck.rs).
   * Centralizing the normalization here keeps every downstream consumer on
   * the same page about what "default" actually means.
   */
  private normalizeDeviceId(id: string | null | undefined): string | undefined {
    if (!id) return undefined;
    const trimmed = id.trim();
    if (!trimmed) return undefined;
    if (trimmed.toLowerCase() === 'default') return undefined;
    return trimmed;
  }

  /**
   * Detect the case where the requested input and output devices are the same
   * physical hardware (typically AirPods on both sides). Input IDs come from
   * cpal (device name), output IDs come from CoreAudio (UID with optional
   * :input/:output suffix), so direct string comparison won't catch the
   * conflict. We resolve the output UID to a friendly name via the list of
   * outputs and compare it to the input name (case-insensitive). Returns the
   * friendly name when a same-device conflict is detected, undefined otherwise.
   */
  private async detectSameInputOutputDevice(): Promise<string | undefined> {
    const inputId = this._lastRequestedInputDeviceId;
    const outputId = this._lastRequestedOutputDeviceId;
    if (!inputId || !outputId) return undefined;
    // On the worker thread: a device that is slow to answer held the app here for as long as it took.
    return this.checkSameInputOutputDevice(inputId, outputId, await AudioDevices.list('output'));
  }

  /**
   * Pure variant of detectSameInputOutputDevice that takes the IDs as args
   * instead of reading from instance state. Used by reconfigureAudio so the
   * conflict check runs against the INCOMING request before instance state
   * is mutated, which would otherwise interact badly with the skip-if-
   * unchanged early-exit.
   */
  private checkSameInputOutputDevice(inputId: string, outputId: string, outputs: AudioDevice[]): string | undefined {
    // Strip the macOS CoreAudio :input/:output suffix before any comparison —
    // a single Bluetooth device can appear with both suffixes.
    const stripSuffix = (s: string) => s.replace(/:(input|output)$/i, '');
    const inputBase = stripSuffix(inputId).toLowerCase();
    const outputBase = stripSuffix(outputId).toLowerCase();
    if (inputBase === outputBase) {
      return stripSuffix(inputId);
    }

    // Resolve the output UID to its friendly name and compare to the input
    // name (input IDs from cpal ARE the device name, e.g. "Evin's AirPods Pro").
    try {
      const outputName = this.getEffectiveOutputDeviceName(outputId, outputs);
      if (outputName && outputName.toLowerCase() === inputId.toLowerCase()) {
        return outputName;
      }
    } catch {
      // Native module unavailable — fall through to "no conflict detected".
    }
    return undefined;
  }

  /**
   * Resolve an explicit output device id — or the current default output route
   * when the user selected Default — to the friendly output name. This is only
   * for HFP/default-input decision-making; it must not pin the persisted Default
   * output selection to a concrete device id. `outputs`: from AudioDevices.list().
   */
  private getEffectiveOutputDeviceName(outputDeviceId: string | undefined, outputs: AudioDevice[]): string {
    const stripSuffix = (s: string) => s.replace(/:(input|output)$/i, '');

    try {
      const resolveOutputName = (id?: string): string => {
        if (!id) return '';
        const outputBase = stripSuffix(id).toLowerCase();
        return outputs.find(
          d => stripSuffix(d.id).toLowerCase() === outputBase,
        )?.name ?? '';
      };

      const explicitName = resolveOutputName(outputDeviceId);
      if (explicitName) return explicitName;

      const NativeModule: any = loadNativeModule();
      if (NativeModule && typeof NativeModule.getDefaultOutputDeviceId === 'function') {
        const defaultOutputId = NativeModule.getDefaultOutputDeviceId() || undefined;
        return resolveOutputName(defaultOutputId);
      }
      return '';
    } catch {
      return '';
    }
  }

  /**
   * Pick the best mic to use when the requested input conflicts with the
   * audio output (same physical device — typically AirPods on both sides).
   * Built-in mics get first preference because they are always available
   * and never participate in the Bluetooth aggregate that's blocking the
   * tap. Falls back to any other input that isn't the conflicting device.
   * Returns undefined if nothing else is plugged in.
   */
  private pickFallbackInputDevice(conflictingName: string, inputs: AudioDevice[]): AudioDevice | undefined {
    try {
      const stripSuffix = (s: string) => s.replace(/:(input|output)$/i, '');
      const conflictBase = stripSuffix(conflictingName).toLowerCase();
      const isConflicting = (d: { id: string; name: string }) =>
        stripSuffix(d.id).toLowerCase() === conflictBase ||
        d.name.toLowerCase() === conflictBase;
      // Built-in mics on macOS show up as "MacBook Pro Microphone" / "MacBook
      // Air Microphone" / "Built-in Microphone" / "iMac Microphone". Match
      // loosely so we don't miss future Apple naming changes.
      const isBuiltIn = (d: { id: string; name: string }) =>
        /macbook|built[- ]?in|imac|mac\s+studio|mac\s+mini/i.test(d.name);

      return inputs.find(d => !isConflicting(d) && isBuiltIn(d))
          ?? inputs.find(d => !isConflicting(d));
    } catch {
      return undefined;
    }
  }

  /**
   * Loosely normalize a device name for comparison (lowercase, trim, collapse
   * unicode dashes, strip a :input/:output suffix). Mirrors the Rust-side
   * normalize_device_name so a single Bluetooth device that appears with
   * different suffixes/casing across the input and output lists compares equal.
   */
  private normalizeDeviceName(name: string): string {
    return (name || '')
      .replace(/:(input|output)$/i, '')
      .replace(/[–—−]/g, '-')
      .trim()
      .toLowerCase();
  }

  /**
   * Heuristic: is this device name a Bluetooth headset/earbud that macOS will
   * force into HFP ("Hands-Free"/call mode) when used as a microphone? In HFP
   * the mic collapses to ~16/24kHz, heavily band-limited telephone-grade audio
   * that wrecks STT accuracy (the AirPods "0 transcripts on Google" bug). We
   * match the explicit "Hands-Free" profile suffix macOS appends plus the
   * common BT families. Name-based because cpal/CoreAudio don't expose the
   * transport type at this layer.
   */
  private isBluetoothInputName(name: string): boolean {
    const n = this.normalizeDeviceName(name);
    if (!n) return false;
    if (n.includes('hands-free') || n.includes('handsfree') || n.includes('(hfp')) return true;
    const families = [
      'airpods', 'beats', 'bose', 'sony wh', 'sony wf', 'wh-1000', 'wf-1000',
      'jabra', 'galaxy buds', 'pixel buds', 'soundcore', 'jbl', 'sennheiser',
      'momentum', 'oneplus', 'one plus', 'buds', 'earbuds', 'earbud', 'tws',
      'bluetooth',
    ];
    return families.some(f => n.includes(f));
  }

  /** Find the built-in mic among these input devices, if present. */
  private findBuiltInInputDevice(inputs: AudioDevice[]): AudioDevice | undefined {
    return inputs.find(d => isBuiltInMicrophoneName(d.name, process.platform));
  }

  /**
   * Follow the meeting app's microphone (Settings › Audio, off by default):
   * when the user has NOT pinned an input device, and a call app is capturing
   * from a named device, capture from the same one. Returns the device id to
   * open, which is `requested` unchanged whenever the feature is off, a device
   * is pinned, the OS does not name the app's device (macOS < 14, Windows), or
   * the app's device is not one we can open. Our own capture only; one shot at
   * meeting start. REQUIRES physical verification: that a CoreAudio device name
   * opens as the same cpal device.
   */
  private async followedInputDeviceId(requested?: string | null): Promise<string | null | undefined> {
    try {
      if (SettingsManager.getInstance().get('followMeetingAppMicDevice') !== true) return requested;
      const norm = this.normalizeDeviceId(requested);
      const userPinned = !!norm && norm.toLowerCase() !== 'default';
      if (userPinned) return requested;
      const { meetingAppInputDevice, deviceToFollow } = require('./services/meetingDetection/followMicDevice') as typeof import('./services/meetingDetection/followMicDevice');
      const micUsers = (loadNativeModule() as any)?.getMicUsers?.() ?? null;
      const target = meetingAppInputDevice(process.platform, micUsers, { pid: process.pid, execPath: process.execPath });
      if (!target) return requested;
      // Only a device we actually enumerate as an input, matched by name.
      const known = (await AudioDevices.list('input')).some((d) => d.id.toLowerCase() === target.toLowerCase() || d.name.toLowerCase() === target.toLowerCase());
      const follow = deviceToFollow({ enabled: true, userPinned: false, currentDeviceId: norm ?? 'default', target });
      if (follow && known) {
        console.log(`[Main] Following the meeting app's microphone: "${target}"`);
        return target;
      }
      return requested;
    } catch (e: any) {
      console.warn('[Main] follow-mic-device skipped:', e?.message);
      return requested;
    }
  }

  /**
   * The saved output for the captures a meeting builds, or none while it is not
   * connected. The native side opens the default for a missing device anyway
   * (core_audio.rs, loopback_target.rs), but with its id on record the meeting
   * does not follow the default from there: headphones connected later take the
   * other side with them. (macOS lets go of the id after two looks of the
   * default-output watcher, pickedOutputIsGone, but not when they come back
   * before that; Windows keeps it.) The choice stays saved for the next meeting.
   * Listed on a worker thread, and only when a device is picked.
   */
  private async connectedOutputDeviceId(requested?: string | null): Promise<string | null | undefined> {
    const id = this.normalizeDeviceId(requested);
    if (!id || id === 'sck' || !isOutputDeviceGone(id, await AudioDevices.list('output'))) return requested;
    console.warn(`[Main] Output device "${id}" is not connected. Following the system default.`);
    return undefined;
  }

  /** The last lists asked for by listAudioDevices(). */
  private _deviceLists: Promise<unknown> = Promise.resolve();

  /**
   * The devices connected now, from a worker thread: one that is slow to answer held the
   * whole app as a meeting started and at each switch of the microphone (2027-01-01).
   * One request after the other, so what was asked for last is also applied last.
   */
  private listAudioDevices(): Promise<[inputs: AudioDevice[], outputs: AudioDevice[]]> {
    const lists = this._deviceLists.then(() => Promise.all([AudioDevices.list('input'), AudioDevices.list('output')]));
    this._deviceLists = lists.catch((): void => undefined);
    return lists;
  }

  /** `insteadOf`: nothing happens if the meeting has another microphone open by then. */
  private async reconfigureAudio(
    inputDeviceId?: string | null,
    outputDeviceId?: string | null,
    options: { start?: boolean; insteadOf?: MicrophoneCapture } = {},
  ): Promise<void> {
    console.log(`[Main] Reconfiguring Audio: Input=${inputDeviceId}, Output=${outputDeviceId}`);

    const generation = this._meetingGeneration;
    const keepsOutput = outputDeviceId === this._lastRequestedOutputDeviceId;
    const [inputs, outputs] = await this.listAudioDevices();
    // The meeting can end in that wait: what is built after it would be nobody's.
    if (!this.isMeetingActive || this._meetingGeneration !== generation) return;
    if (options.insteadOf && this.microphoneCapture !== options.insteadOf) return;
    // Or the output can be let go of (pickedOutputIsGone), and must not come back with this.
    if (keepsOutput) outputDeviceId = this._lastRequestedOutputDeviceId;

    // PERF: skip the entire destroy+recreate cycle when neither device changed
    // since the last reconfigure AND both captures already exist. Each
    // destroy()+new() costs 50–200ms (macOS CoreAudio Tap re-init, Windows
    // WASAPI device contention, CPAL stream open). The common case — user
    // starts a second meeting with the same mic/speakers — hits this path.
    let wantedInput = this.normalizeDeviceId(inputDeviceId);
    const wantedOutput = this.normalizeDeviceId(outputDeviceId);

    // Auto-fallback for the "same device on both sides" conflict (most common
    // with AirPods used for both listening and the meeting mic). macOS won't
    // tap a device while it's also the active microphone — the system audio
    // capture would silently produce zero-filled buffers and the interviewer
    // transcript would stay empty. Switch the mic to a non-conflicting input
    // (built-in preferred) so the user can keep their headphones for audio
    // output without touching system settings.
    //
    // This check runs BEFORE the skip-if-unchanged comparison so the skip
    // path uses the post-fallback wantedInput. Otherwise a stale identical
    // request could short-circuit a needed re-resolution (e.g., user
    // unplugged the built-in fallback after the first reconfigure).
    let micAutoSwitched = false;
    if (wantedInput && wantedOutput) {
      const conflict = this.checkSameInputOutputDevice(wantedInput, wantedOutput, outputs);
      if (conflict) {
        const fallback = this.pickFallbackInputDevice(conflict, inputs);
        if (fallback) {
          console.warn(`[Main] I/O conflict detected (${conflict} on both sides). Auto-switching mic to "${fallback.name}".`);
          wantedInput = this.normalizeDeviceId(fallback.id);
          micAutoSwitched = true;
        } else {
          console.warn(`[Main] I/O conflict detected (${conflict}) but no alternate input available — system audio will likely be silent.`);
        }
      }
    }

    // HFP avoidance: a Bluetooth mic forces macOS into HFP "call mode" the moment
    // it is opened for input — collapsing it to ~16/24kHz telephone-grade audio
    // that ruins STT (the AirPods bug). Prefer the built-in mic so the Bluetooth
    // device stays in high-quality A2DP for OUTPUT (the user keeps hearing the
    // meeting in their earbuds) — the "just works" path that matches competitors.
    //
    // Detection must handle the dominant real case: inputDeviceId === 'default'.
    // The 'default' list entry is literally named "Default Microphone" (Rust
    // list_input_devices), NOT the underlying hardware, so a name check on the
    // input alone never sees "AirPods". Reliable signals:
    //   (a) the input EXPLICITLY names a Bluetooth device, OR
    //   (b) the input is 'default' AND the OUTPUT is a Bluetooth device — macOS
    //       routes the default mic to that BT device in HFP whenever it is the
    //       active output. (Output = built-in speakers → default mic stays on the
    //       built-in mic, so we must NOT switch.)
    // The wireMicCapture native-rate backstop (≤24kHz after open) catches any
    // residual case this static check can't see. Skipped if the same-device
    // switch above fired, or no built-in mic exists (e.g. Mac mini / desktop).
    if (!micAutoSwitched) {
      try {
        const explicitName = wantedInput
          ? inputs.find(d => d.id === wantedInput)?.name ?? ''
          : '';
        const inputIsExplicitBt = !!explicitName && this.isBluetoothInputName(explicitName);

        const outputName = this.getEffectiveOutputDeviceName(wantedOutput, outputs);
        this.meetingAudio.device('system', outputName);
        const outputIsBt = !!outputName && this.isBluetoothInputName(outputName);
        const outputResolutionUnknown = !!wantedOutput && !outputName;
        const inputIsDefault = !wantedInput;
        const willBeHfp = inputIsExplicitBt || (inputIsDefault && (outputIsBt || outputResolutionUnknown));

        if (willBeHfp) {
          const fromLabel = inputIsExplicitBt ? explicitName : (outputName || 'Bluetooth mic');
          const builtIn = this.findBuiltInInputDevice(inputs);
          if (builtIn && this.normalizeDeviceName(builtIn.name) !== this.normalizeDeviceName(fromLabel)) {
            console.warn(`[Main] Bluetooth mic ("${fromLabel}") would force HFP (low quality). Auto-switching mic to "${builtIn.name}" to keep it in A2DP.`);
            wantedInput = this.normalizeDeviceId(builtIn.id);
            micAutoSwitched = true;
          } else if (!builtIn) {
            console.warn(`[Main] Bluetooth mic ("${fromLabel}") will run in HFP — no built-in mic available to switch to.`);
          }
        }
      } catch (e) {
        console.warn('[Main] HFP avoidance check failed (non-fatal):', e);
      }
    }

    // Availability gate. Rust's resolve_input_device() HARD-ERRORS on an
    // unknown input id — there is no default fallback on that path, and the
    // error does not surface until MicrophoneCapture.start(), long after the
    // constructor-shaped fallback ladder below has already "succeeded". So a
    // saved device that is simply gone (unplugged dock mic, a renamed
    // interface, or the NativelySystemAudioTap aggregate that used to be
    // offerable in the picker) took the mic channel down for the entire
    // meeting.
    //
    // Answer availability from the enumeration instead: it opens no capture
    // stream, so it cannot start the mic, and it lets us hand the renderer a
    // fellBack:true broadcast — which is what raises the amber "couldn't be
    // opened — using <device> instead" banner whose Reset button already clears
    // preferredInputDeviceId. The self-heal UI existed; this is the wiring that
    // finally reaches it.
    //
    // NOT free of HAL contact: nativeModuleLoader.ts documents that on macOS
    // listing the inputs instantiates cpal::default_host() and registers this
    // process with the CoreAudio HAL, which lights the orange menu-bar mic
    // indicator. That is why the list is made HERE — inside reconfigureAudio, at
    // meeting start — and must not be hoisted to app launch.
    let unavailableInput: { requested: string; reason: string } | null = null;
    if (wantedInput) {
      const resolution = resolveRequestedInputDevice(wantedInput, inputs);
      // Only 'missing' — a device the enumeration positively did not contain.
      // 'unverifiable' means the enumeration itself told us nothing (native
      // module absent, or Rust swallowed a host.input_devices() error and
      // returned just the synthetic default row); discarding a working mic on
      // that would be treating absence of evidence as evidence of absence.
      if (resolution.status === 'missing') {
        const reason = `Input device "${wantedInput}" is not available (found: ${
          resolution.available.length ? resolution.available.join(', ') : 'none'
        }).`;
        console.warn(`[Main] ${reason} Falling back to the system default microphone.`);
        unavailableInput = { requested: wantedInput, reason };
        wantedInput = undefined;
        // Broadcast here rather than only at the construction site below: the
        // skip-if-unchanged early return sits between the two, so on a second
        // meeting with the same stale preference the construction site is
        // never reached and the banner would never appear.
        this.broadcastDeviceSelection({
          kind: 'input',
          requested: unavailableInput.requested,
          actual: 'default',
          fellBack: true,
          reason: unavailableInput.reason,
        });
      }
    }

    if (
      this.systemAudioCapture &&
      this.microphoneCapture &&
      this._lastRequestedInputDeviceId === wantedInput &&
      this._lastRequestedOutputDeviceId === wantedOutput
    ) {
      console.log('[Main] Audio reconfigure skipped — device IDs unchanged.');
      return;
    }

    // Remember the (possibly fallback-overridden) input id so the mic-recovery
    // handler can recreate with the same selection if the cpal stream errors
    // out mid-meeting.
    this._lastRequestedInputDeviceId = wantedInput;
    this._lastRequestedOutputDeviceId = wantedOutput;
    // Reset mic recovery counter for the new device choice.
    this._micRecoveryAttempts = 0;

    // 1. System Audio (Output Capture)
    if (this.systemAudioCapture) {
      // destroy() calls stop() AND removeAllListeners(), preventing EventEmitter listener leaks.
      // Using stop()+null would orphan all 'data', 'speech_ended', 'sample_rate_changed'
      // closures (they still hold a ref to `this`) and trigger them on the next meeting.
      const oldSystemAudioCapture = this.systemAudioCapture;
      this.systemAudioCapture = null;
      await oldSystemAudioCapture.destroy();
    }

    const screenCapability = await resolveMacSystemAudioCapability('audio reconfigure');
    if (!this.isMeetingActive || this._meetingGeneration !== generation) return;
    if (screenCapability.effectiveDenied) {
      const message = screenCapability.message ?? formatPermissionMessage('screen-recording-denied');
      console.warn('[Main] Skipping SystemAudioCapture reconfigure — Screen Recording permission denied. Meeting will run mic-only.');
      this.sendSystemAudioPermissionDenied(message, screenCapability.titleKey ?? permissionTitleKey('screen-recording-denied'));
      this.broadcastDeviceSelection({
        kind: 'output',
        requested: wantedOutput || null,
        actual: null,
        fellBack: true,
        reason: 'screen-recording-permission-denied',
      });
    } else {
      try {
        console.log('[Main] Initializing SystemAudioCapture...');
        this.systemAudioCapture = new SystemAudioCapture(wantedOutput);
        this._sysSttRateApplied = false;
        this.wireSystemCapture(this.systemAudioCapture, '(Reconfigured)');
        console.log('[Main] SystemAudioCapture initialized.');
        this.broadcastDeviceSelection({
          kind: 'output',
          requested: wantedOutput || null,
          actual: wantedOutput || 'default',
          fellBack: false,
        });
      } catch (err) {
        console.warn('[Main] Failed to initialize SystemAudioCapture with preferred ID. Falling back to default.', err);
        try {
          this.systemAudioCapture = new SystemAudioCapture(); // Default
          this._sysSttRateApplied = false;
          this.wireSystemCapture(this.systemAudioCapture, '(Default)');
          this.broadcastDeviceSelection({
            kind: 'output',
            requested: wantedOutput || null,
            actual: 'default',
            fellBack: true,
            reason: (err as Error)?.message || 'unknown',
          });
        } catch (err2) {
          console.error('[Main] Failed to initialize SystemAudioCapture (Default):', err2);
          this.broadcastDeviceSelection({
            kind: 'output',
            requested: wantedOutput || null,
            actual: null,
            fellBack: true,
            reason: `Both preferred and default failed: ${(err2 as Error)?.message || 'unknown'}`,
          });
        }
      }
    }

    // 2. Microphone (Input Capture)
    if (this.microphoneCapture) {
      // destroy() calls stop() AND removeAllListeners(), preventing EventEmitter listener leaks.
      const oldMicrophoneCapture = this.microphoneCapture;
      this.microphoneCapture = null;
      await oldMicrophoneCapture.destroy();
      // A slow one takes seconds to close. The meeting can have ended by then, or
      // another change of device have built its own microphone.
      if (!this.isMeetingActive || this._meetingGeneration !== generation || this.microphoneCapture) return;
    }

    try {
      console.log('[Main] Initializing MicrophoneCapture...');
      this.microphoneCapture = new MicrophoneCapture(wantedInput);
      this._micSttRateApplied = false;
      this.wireMicCapture(this.microphoneCapture, '(Reconfigured)');
      console.log('[Main] MicrophoneCapture initialized.');
      // When the availability gate above rewrote wantedInput to the default,
      // this is still a FALLBACK from the user's point of view. Reporting
      // fellBack:false here would clear the amber notice the gate just raised
      // (SettingsOverlay drops any notice for a kind that reports success).
      this.broadcastDeviceSelection({
        kind: 'input',
        requested: unavailableInput ? unavailableInput.requested : (wantedInput || null),
        actual: wantedInput || 'default',
        fellBack: !!unavailableInput,
        ...(unavailableInput ? { reason: unavailableInput.reason } : {}),
      });
    } catch (err) {
      // UNREACHABLE for a bad device id, and deliberately left in place: the
      // wrapper is lazy, so `new MicrophoneCapture(id)` only throws when the
      // native module itself is missing — never for a device that is absent or
      // unopenable. "Absent" is handled by the availability gate above.
      // "Present but unopenable" (an AirPods/XM5 returning an unsupported cpal
      // sample format) surfaces later from start(), where setupMicRecoveryHandler
      // retargets to the default. This ladder still covers the native-module
      // failure case, so removing it is a separate change, not a cleanup.
      console.warn('[Main] Failed to initialize MicrophoneCapture with preferred ID. Falling back to default.', err);
      try {
        this.microphoneCapture = new MicrophoneCapture(); // Default
        this._micSttRateApplied = false;
        this.wireMicCapture(this.microphoneCapture, '(Default)');
        this.broadcastDeviceSelection({
          kind: 'input',
          requested: wantedInput || null,
          actual: 'default',
          fellBack: true,
          reason: (err as Error)?.message || 'unknown',
        });
      } catch (err2) {
        // Third-level fallback: enumerate every available input device and try
        // each in order. Common case where this matters: user has only
        // Bluetooth-HFP mics available (AirPods/Sony XM5), one of which
        // returns an unsupported sample format from cpal. Without this,
        // both `wantedInput` and `default` could be the SAME failing device,
        // and the user is left with a meeting that has zero mic input.
        console.warn('[Main] Default mic also failed. Enumerating remaining input devices to try each.', err2);
        const tried = new Set<string>([
          wantedInput ?? '',
          'default',
        ].filter(Boolean));
        const candidates = inputs
          .map((d) => d.id)
          .filter((id) => id && !tried.has(id));
        let success = false;
        let lastErr: unknown = err2;
        for (const candidateId of candidates) {
          try {
            console.log(`[Main] Trying mic fallback candidate: ${candidateId}`);
            this.microphoneCapture = new MicrophoneCapture(candidateId);
            this._micSttRateApplied = false;
            this.wireMicCapture(this.microphoneCapture, `(Fallback:${candidateId})`);
            this.broadcastDeviceSelection({
              kind: 'input',
              requested: wantedInput || null,
              actual: candidateId,
              fellBack: true,
              reason: `Preferred and default failed; using ${candidateId}.`,
            });
            success = true;
            break;
          } catch (errN) {
            lastErr = errN;
            console.warn(`[Main] Fallback candidate ${candidateId} failed:`, errN);
          }
        }
        if (!success) {
          console.error('[Main] All input devices failed to initialize.', lastErr);
          this.microphoneCapture = null;
          this.broadcastDeviceSelection({
            kind: 'input',
            requested: wantedInput || null,
            actual: null,
            fellBack: true,
            reason: `All ${candidates.length + 2} input devices failed: ${(lastErr as Error)?.message || 'unknown'}`,
          });
          // Surface to UI so the user knows the meeting will be system-audio-only.
          this.sendAudioCaptureFailed( {
            channel: 'mic',
            message: 'No working microphone found. Reconnect your audio devices, or restart the app.',
            attempt: 0,
            maxAttempts: 0,
            terminal: true,
            stuck: false,
          });
        }
      }
    }

    // The STT rebuild builds captures without starting them: it starts them
    // itself once its STT providers exist.
    if (options.start === false) return;
    if (this.isMeetingActive) {
      // Per-channel isolated start (F-105); mic first for HAL ordering.
      this.startCaptureChannels('reconfigureAudio');
    }
  }

  /**
   * Serialization mutex for reconfigureSttProvider.
   *
   * Crash/hang fix (2026-06-05): a single "save Natively API key" action can
   * fire up to TWO reconfigure calls back-to-back — one from the
   * `set-natively-api-key` handler (which auto-promotes the STT provider to
   * 'natively' and reconfigures), and one from the renderer's follow-up
   * `set-stt-provider('natively')` call. Each call tears down and rebuilds the
   * native captures (SystemAudioCapture / MicrophoneCapture → CoreAudio /
   * ScreenCaptureKit / WASAPI). Two interleaved teardown+construct sequences
   * against the same native device handles is a native-resource race that
   * deadlocks the OS audio stack or crashes the process — manifesting as the
   * "app hangs / freezes the system right after entering the key" reports on
   * BOTH macOS and Windows (the bug is in this cross-platform JS orchestration,
   * not in any OS-specific native code).
   *
   * Every other capture-mutating flow in this class is already guarded
   * (`_systemAudioRecoveryInProgress`, `_defaultOutputSwitchInProgress`); this
   * path was the one gap. We serialize rather than drop: the second caller
   * genuinely needs to apply the latest provider config, so it awaits the
   * in-flight reconfigure and then runs its own against fresh state.
   */
  private _sttReconfigureChain: Promise<void> = Promise.resolve();

  /**
   * Reconfigure STT provider mid-session (called from IPC when user changes provider)
   * Destroys existing STT instances and recreates them with the new provider.
   *
   * Concurrency: serialized via `_sttReconfigureChain`. Concurrent callers are
   * queued and run one-at-a-time, so the native captures are never torn down /
   * rebuilt in parallel. A throw in one queued reconfigure must not break the
   * chain for the next caller, so the chain link swallows the error here and
   * re-throws to THIS caller only.
   */
  public async reconfigureSttProvider(opts?: SttRebuildOptions): Promise<void> {
    const run = this._sttReconfigureChain.then(
      () => this._doReconfigureSttProvider(opts),
      // Previous link rejected — its error already surfaced to its own caller.
      // Don't let it poison this link; proceed with our reconfigure.
      () => this._doReconfigureSttProvider(opts),
    );
    // Keep the chain alive regardless of this run's outcome so a failure never
    // wedges all future reconfigures.
    this._sttReconfigureChain = run.then(
      (): void => undefined,
      (): void => undefined,
    );
    return run;
  }

  private async _doReconfigureSttProvider(opts?: SttRebuildOptions): Promise<void> {
    console.log('[Main] Reconfiguring STT Provider...');

    // The meeting's own audio start-up may still be running: it takes seconds,
    // and the trial that starts with a meeting asks for this rebuild in the
    // first one. Stopping and rebuilding the captures under it is the hazard
    // endMeeting() guards the same way, so wait for it. The start-up never
    // waits on a rebuild, so this cannot deadlock; a meeting that ends
    // meanwhile aborts the start-up, and the checks below then find no meeting.
    if (this._audioInitPromise) {
      try { await this._audioInitPromise; } catch { /* its own failure is already reported */ }
    }

    // Everything below that waits (the two capture stops, the pipeline setup,
    // which on macOS asks the screen-capture permission) is a place where Stop
    // can land. What is built after such a wait belongs to the meeting this
    // rebuild began in, and to no other: see the checks around the setup.
    const rebuildGeneration = this._meetingGeneration;
    const isRebuildMeeting = () => this.isMeetingActive && this._meetingGeneration === rebuildGeneration;

    // RC-01 fix: pause audio captures FIRST so their EventEmitter queues drain
    // before we null-out the STT instances. Without this, buffered 'data' events
    // still in-flight call this.googleSTT?.write() while googleSTT is already null.
    if (this.isMeetingActive) {
      // Wait for native teardown before restarting below. This keeps the lazy
      // mic start from constructing a new cpal stream while the previous
      // CoreAudio tap / mic handle is still releasing on setImmediate.
      await Promise.all([
        Promise.resolve(this.systemAudioCapture?.stop()).catch((e) => {
          console.warn('[Main] Reconfigure STT: system capture stop threw:', e);
        }),
        (async () => {
          // This path immediately restarts the same wrapper below. Disable the
          // asynchronous pre-warm so stop() cannot race a freshly-started instance
          // by constructing an extra cpal stream in its post-teardown .then().
          this.microphoneCapture?.disablePreWarm();
          await this.microphoneCapture?.stop();
        })().catch((e) => {
          console.warn('[Main] Reconfigure STT: mic capture stop threw:', e);
        }),
      ]);
    }

    // Now safe to destroy STT instances — no more audio events incoming
    if (this.googleSTT) {
      this.googleSTT.stop();
      this.googleSTT.removeAllListeners();
      this.googleSTT = null;
    }
    if (this.googleSTT_User) {
      this.googleSTT_User.stop();
      this.googleSTT_User.removeAllListeners();
      this.googleSTT_User = null;
    }

    // Only reinitialize the pipeline when a meeting is already active.
    // Outside a meeting, defer pipeline creation to startMeeting() so we never
    // eagerly construct a MicrophoneCapture (which calls build_input_stream on
    // macOS and immediately triggers the orange mic indicator even without .play()).
    // Nor in a meeting kept without audio, when nobody asked for it: "Turn on mic" builds it then.
    if (isRebuildMeeting() && !(opts?.keepWithoutAudio && this._meetingWithoutAudio)) {
      // No captures at all means this meeting never built them (Ambient AI
      // Chat on, or both failed to open). Build them on the devices the
      // meeting asked for: setupSystemAudioPipeline alone opens the system
      // defaults. Not started here; the start below does that once the STT
      // providers exist.
      const meetingAudio = this._meetingAudioRequest;
      if (meetingAudio && !this.systemAudioCapture && !this.microphoneCapture) {
        await this.reconfigureAudio(
          await this.followedInputDeviceId(meetingAudio.inputDeviceId),
          await this.connectedOutputDeviceId(meetingAudio.outputDeviceId),
          { start: false },
        );
      }
      await this.setupSystemAudioPipeline();
      if (isRebuildMeeting()) {
        // Per-channel isolated start (F-105); mic first for HAL ordering.
        this.startCaptureChannels('reconfigureSttProvider');
        this.sttClientsReplaced();
      } else if (!this.isMeetingActive) {
        // Stop landed during the setup. endMeeting() had already dropped the
        // captures, so the setup built new ones, for nobody. Starting them
        // here opened the microphone and transcription with no meeting (and
        // billed a trial's voice minutes) until the next one.
        this.releaseOrphanedRebuild();
      }
      // Otherwise another meeting has started since: its own start-up owns the
      // pipeline now, and starts it.
    }

    console.log('[Main] STT Provider reconfigured');

    // Broadcast the new STT config state to all windows so they can update banners / warnings
    const { CredentialsManager: CM } = require('./services/CredentialsManager');
    const newProvider = CM.getInstance().getSttProvider();
    this.broadcast('stt-config-changed', { configured: newProvider !== 'none', provider: newProvider });
  }

  /**
   * The running meeting has new transcription clients: the computer woke up, or
   * another key or provider. The old ones took the sentence they were in with them;
   * the recovery keeps it and has its end transcribed again (2026-12-25). It starts
   * here in a meeting that began without transcription in the cloud: a new user's
   * first, where the trial switches it on.
   */
  private sttClientsReplaced(): void {
    try {
      const { CredentialsManager } = require('./services/CredentialsManager');
      const provider = CredentialsManager.getInstance().getSttProvider();
      const cloud = provider !== 'none' && !LOCAL_STT_PROVIDERS.has(provider);
      if (cloud && !this.sttGap.isActive()) { this.sttGap.startMeeting(); return; }
      if (this.googleSTT) this.sttGap.onReplaced('system', cloud);
      if (this.googleSTT_User) this.sttGap.onReplaced('mic', cloud);
    } catch { /* recovery is extra; the meeting runs without it */ }
  }

  /**
   * A transcription rebuild finished its setup after the meeting had ended:
   * release what it built, back to the state a rebuild OUTSIDE a meeting
   * leaves (no captures, no transcription clients; the next meeting builds
   * its own). Nothing here was started, so this is the same destroy the
   * meeting start-up runs on what it built for a meeting that was cancelled.
   */
  private releaseOrphanedRebuild(): void {
    console.warn('[Main] Reconfigure STT: the meeting ended during the rebuild; releasing what was built.');
    (this.systemAudioCapture as any)?.__disarmStuckWatchdog?.();
    (this.microphoneCapture as any)?.__disarmStuckWatchdog?.();
    const dyingSystemCapture = this.systemAudioCapture;
    const dyingMicrophoneCapture = this.microphoneCapture;
    this.systemAudioCapture = null;
    this.microphoneCapture = null;
    // destroy() releases the native handle on a later tick. The next meeting
    // must not build a capture on the same device before that (the hazard
    // endMeeting() describes), so this joins the teardown startMeeting awaits.
    const priorTeardown = this._pendingTeardown;
    this._pendingTeardown = Promise.all([
      Promise.resolve(priorTeardown).catch((): void => undefined),
      Promise.resolve(dyingSystemCapture?.destroy()).catch((e) => {
        console.warn('[Main] Reconfigure STT: orphaned system capture teardown threw:', e);
      }),
      Promise.resolve(dyingMicrophoneCapture?.destroy()).catch((e) => {
        console.warn('[Main] Reconfigure STT: orphaned mic capture teardown threw:', e);
      }),
    ]).then((): void => undefined);
    if (this.googleSTT) {
      this.googleSTT.stop();
      this.googleSTT.removeAllListeners();
      this.googleSTT = null;
    }
    if (this.googleSTT_User) {
      this.googleSTT_User.stop();
      this.googleSTT_User.removeAllListeners();
      this.googleSTT_User = null;
    }
  }

  /**
   * PR #173: Audio Recovery Handler
   *
   * Listens for 'audio-capture-failed' emit from SystemAudioCapture and
   * transparently restarts the full capture + STT pipeline without ending the
   * meeting session. Prevents silent audio loss when macOS CoreAudio or SCK
   * drops the capture stream mid-session (e.g. device re-plug, Display Sleep).
   */
  private _systemAudioRecoveryInProgress = false;
  private _systemAudioRecoveryAttempts = 0;
  private _systemAudioRecoveryTimer: NodeJS.Timeout | null = null;
  private _systemAudioLastFailureAt: number | null = null;
  private _systemAudioSuccessfulRestarts = 0;
  private _systemAudioConsecutiveFailures = 0;

  private setupAudioRecoveryHandler(): void {
    if (!this.systemAudioCapture) return;

    this.systemAudioCapture.on('error', async (err: Error) => {
      const recoveryMeetingGeneration = this._meetingGeneration;
      const isRecoveryCurrentMeeting = () => this.isMeetingActive && this._meetingGeneration === recoveryMeetingGeneration;
      if (!isRecoveryCurrentMeeting()) return; // Only attempt recovery during active meetings

      // Cross-flow mutex with handleDefaultOutputChanged. Both flows
      // destroy+recreate `this.systemAudioCapture`; without this guard, a
      // route change racing with a recovery would leave one of the two `fresh`
      // captures orphaned (still running, emitting chunks to nothing). The
      // route change will rebuild the capture on its next watcher tick, so
      // dropping the recovery attempt here is safe — the new capture won't
      // carry the original error condition.
      // Bail BEFORE incrementing _systemAudioConsecutiveFailures so the
      // counter only reflects errors we actually attempted to recover from.
      if (this._defaultOutputSwitchInProgress) {
        console.warn('[AudioRecovery] Route change in progress — deferring recovery to that flow.');
        return;
      }

      const now = Date.now();
      this._systemAudioLastFailureAt = now;
      this._systemAudioConsecutiveFailures++;

      // Cap at 3 consecutive recovery attempts to avoid infinite restart loops
      if (this._systemAudioRecoveryInProgress || this._systemAudioRecoveryAttempts >= 3) {
        console.warn(
          `[AudioRecovery] Skipping recovery — already in progress or max attempts (${this._systemAudioRecoveryAttempts}/3) reached.`,
        );
        // Native init failures (CoreAudio tap + SCK both failing, WASAPI init
        // timeout) arrive asynchronously through this handler AFTER the
        // recovery's synchronous start() "succeeded", so the catch below never
        // sees them. The error that lands here after the third recovery is the
        // only evidence that recovery is exhausted — make it terminal, or the
        // renderer (which hides non-terminal banners) shows nothing at all.
        // Attempts is bumped past 3 so this fires once; every reset site
        // (meeting start, route change, wake) re-arms it by zeroing the counter.
        if (!this._systemAudioRecoveryInProgress && this._systemAudioRecoveryAttempts === 3 && isRecoveryCurrentMeeting()) {
          this._systemAudioRecoveryAttempts++;
          // Wait out one default-output watcher tick (4s) first. Unplugging
          // the device the capture was bound to fails it AND changes the
          // default output; the route flow then rebuilds the capture and zeroes
          // the counter, and a "gave up" banner would sit over working audio.
          const failedCapture = this.systemAudioCapture;
          setTimeout(() => {
            if (!isRecoveryCurrentMeeting()) return;
            if (this.systemAudioCapture !== failedCapture || this._systemAudioRecoveryAttempts !== 4) return;
            // The banner says what happened and what to do; the raw error is
            // for the log (support reads it there), not for a live call.
            console.error(`[AudioRecovery] System audio capture gave up after 3 attempts. Last error: ${err.message}`);
            this.sendAudioCaptureFailed({
              channel: 'system',
              message: SYSTEM_AUDIO_GAVE_UP_MESSAGE,
              attempt: 3,
              maxAttempts: 3,
              terminal: true,
            });
          }, 5000).unref?.();
        }
        return;
      }

      this._systemAudioRecoveryInProgress = true;
      this._systemAudioRecoveryAttempts++;
      console.warn(
        `[AudioRecovery] SystemAudioCapture error — attempting recovery #${this._systemAudioRecoveryAttempts}: ${err.message}`,
      );

      // Surface the failure to the UI so the user sees the actual cause (e.g.
      // "ScreenCaptureKit access denied", "No displays found") instead of just
      // a generic STT 'reconnecting' indicator. This event is non-fatal — the
      // recovery attempt may still succeed.
      this.sendAudioCaptureFailed( {
        channel: 'system',
        message: err.message,
        attempt: this._systemAudioRecoveryAttempts,
        maxAttempts: 3,
      });

      try {
        // Brief delay so the OS can release the device before re-acquisition
        await new Promise<void>(resolve => {
          this._systemAudioRecoveryTimer = setTimeout(resolve, 1500);
        });
        this._systemAudioRecoveryTimer = null;
        if (!isRecoveryCurrentMeeting()) {
          return;
        }

        // Recovery via destroy+recreate, NOT stop()+start():
        //   - SystemAudioCapture.stop() defers the native teardown via setImmediate
        //     so the synchronously-following start() runs while the Rust capture_thread
        //     is still Some, and Rust's start() returns "Capture already running".
        //   - The deferred stop also leaves the SCK/CoreAudio Tap holding device
        //     resources, so even if start() succeeded the BG thread couldn't
        //     re-acquire them.
        // The destroy MUST be awaited: destroy() resolves only after the
        // deferred monitor.stop() has released the CoreAudio/WASAPI handles.
        // Firing it without awaiting let the fresh capture's start() race the
        // dying monitor for the HAL property-listener lock ("0 chunks in 8s")
        // — the warm-TCC-cache capability await below resolves in microtasks,
        // which drain before the deferred stop's setImmediate (F-104,
        // live-reproduced in scripts/audit/F-104-repro.mjs). Null the field
        // first so watcher ticks and other flows observe the teardown.
        const oldCapture = this.systemAudioCapture;
        this.systemAudioCapture = null;
        this._sysSttRateApplied = false;
        await oldCapture?.destroy();

        const screenCapability = await resolveMacSystemAudioCapability('system audio recovery');
        if (!isRecoveryCurrentMeeting()) {
          return;
        }
        if (screenCapability.effectiveDenied) {
          this.sendSystemAudioPermissionDenied(
            screenCapability.message ?? formatPermissionMessage('screen-recording-denied'),
            screenCapability.titleKey ?? permissionTitleKey('screen-recording-denied'),
          );
          this.broadcastDeviceSelection({
            kind: 'output',
            requested: this._lastRequestedOutputDeviceId || null,
            actual: null,
            fellBack: true,
            reason: 'screen-recording-permission-denied',
          });
          return;
        }

        // Ownership revalidation — same rationale as the route-change flow
        // (F-102): if another rebuild assigned the field while we awaited,
        // constructing ours would orphan one of the two captures.
        if (this.systemAudioCapture) {
          console.warn('[AudioRecovery] Capture rebuilt by another flow mid-await — keeping theirs.');
          return;
        }
        const fresh = new SystemAudioCapture(this._lastRequestedOutputDeviceId);
        this.systemAudioCapture = fresh;
        this.wireSystemCapture(fresh, '(Recovery)');
        fresh.start();

        this._systemAudioSuccessfulRestarts++;
        this._systemAudioConsecutiveFailures = 0;
        // start() only queues native init; whether it worked shows up as
        // "(Recovery) SystemAudio->STT: chunk #1" or as the next error here.
        console.log(
          `[AudioRecovery] SystemAudioCapture recreated; native init running (total restarts: ${this._systemAudioSuccessfulRestarts}).`,
        );
      } catch (recoveryErr: any) {
        console.error(`[AudioRecovery] Recovery attempt #${this._systemAudioRecoveryAttempts} failed:`, recoveryErr);
        // If we've exhausted recovery, tell the renderer the failure is now terminal
        // for this meeting so it can stop showing "reconnecting" and surface a
        // mic-only banner instead.
        if (this._systemAudioRecoveryAttempts >= 3 && isRecoveryCurrentMeeting()) {
          console.error(`[AudioRecovery] System audio capture gave up after 3 attempts. Last error: ${recoveryErr?.message || err.message}`);
          this.sendAudioCaptureFailed( {
            channel: 'system',
            message: SYSTEM_AUDIO_GAVE_UP_MESSAGE,
            attempt: this._systemAudioRecoveryAttempts,
            maxAttempts: 3,
            terminal: true,
          });
          this._systemAudioRecoveryAttempts++; // terminal sent — see the skip branch above
        }
      } finally {
        this._systemAudioRecoveryInProgress = false;
      }
    });
  }

  /**
   * Default-output-device watcher.
   *
   * macOS CoreAudio Tap is per-device — it captures audio from one specific
   * output device. When SystemAudioCapture is created with no device id (the
   * common case), the Rust side binds the tap to whatever the system default
   * output WAS at meeting start. If the user later changes their default
   * output (plugs in headphones, switches AirPods, routes to a virtual cable),
   * the tap stays bound to the original device and captures silence — the
   * interviewer transcript suddenly stops with no obvious cause.
   *
   * Production-grade fix: poll the platform default output id every few
   * seconds while a meeting is active. When the id changes, recreate the
   * SystemAudioCapture so the tap follows the new route. This only runs when
   * we're using the default route (no explicit user-selected output device);
   * if the user picked a specific device, we honor that choice and don't
   * second-guess it.
   *
   * Cost: one napi call (CoreAudio HAL property read) every 4s — negligible.
   */
  private _defaultOutputWatcherInterval: NodeJS.Timeout | null = null;
  private _lastObservedDefaultOutputId: string | null = null;
  /** The default the diagnostics were told of: a change is seen again at each tick until the capture has moved. */
  private _toldDefaultOutputId = '';
  // F2 (code-review 2026-08-14): rebuild-failure budget for the route-change
  // handler. A throw mid-rebuild rolls back the observation so the next tick
  // retries — but a DETERMINISTIC failure (e.g. native module missing, F-107)
  // must not retry-log every 4s forever, so retries are capped like the
  // recovery flow's 3-attempt budget. Reset on any successful rebuild.
  private _routeChangeRebuildFailures = 0;
  private _defaultOutputSwitchInProgress = false;

  private startDefaultOutputWatcher(): void {
    if (this._defaultOutputWatcherInterval) return; // already running
    const NativeModule: any = loadNativeModule();
    if (!NativeModule || typeof NativeModule.getDefaultOutputDeviceId !== 'function') {
      // Older binary without the export — silently skip; the rest of the
      // pipeline still works, just without auto-recovery on route changes.
      console.log('[DefaultOutputWatcher] Native getDefaultOutputDeviceId unavailable — skipping route-change watcher.');
      return;
    }
    try {
      this._lastObservedDefaultOutputId = NativeModule.getDefaultOutputDeviceId() || '';
    } catch {
      this._lastObservedDefaultOutputId = '';
    }
    this._playsOnId = this._lastObservedDefaultOutputId ?? '';
    console.log(`[DefaultOutputWatcher] Started. Initial default output: ${this._lastObservedDefaultOutputId || '(none)'}`);

    this._defaultOutputWatcherInterval = setInterval(async () => {
      if (this._isQuitting) return;
      if (!this.isMeetingActive) return;
      this.noteWhereItPlays(NativeModule);
      // The crash fallback (captureStartGuard, macOS) opens system audio on
      // strict ScreenCaptureKit whatever was requested: it captures every
      // output already, so an output change needs no rebuild (each would be a
      // full SCK teardown and restart, an audio gap of seconds). It never lands
      // on the tap either, so the SCK re-probe watcher has nothing to undo.
      if (systemAudioForceSck()) return;
      if (this._defaultOutputSwitchInProgress) return;
      if (!this.systemAudioCapture) return;
      // Only watch when we're on the default route. If the user explicitly
      // picked an output device, respect that choice, as long as it is there.
      if (this._lastRequestedOutputDeviceId) {
        const capture = this.systemAudioCapture;
        const boundId = capture.getBoundOutputId();
        if (!await this.pickedOutputIsGone(this._lastRequestedOutputDeviceId, boundId) || this.systemAudioCapture !== capture) return;
        console.warn('[DefaultOutputWatcher] The picked output device is gone. Following the default output.');
        this.sttGap.outputChanged();
        this._lastRequestedOutputDeviceId = undefined;
        // Already on the default when the device was missing from the start: no rebuild then.
        this._lastObservedDefaultOutputId = boundId;
      }

      let currentId = '';
      try {
        currentId = NativeModule.getDefaultOutputDeviceId() || '';
      } catch (err) {
        // CoreAudio momentarily unavailable during route change — skip this tick.
        return;
      }
      if (!currentId) return;
      if (currentId === this._lastObservedDefaultOutputId) return;

      console.warn(`[DefaultOutputWatcher] Default output changed: ${this._lastObservedDefaultOutputId} → ${currentId}. Rebinding CoreAudio Tap.`);
      if (this._toldDefaultOutputId !== currentId) {
        this._toldDefaultOutputId = currentId;
        this.meetingAudio.deviceChanged('output');
      }
      // The observation is committed INSIDE handleDefaultOutputChanged, after
      // its bail-outs. Advancing it here made any bail (in practice: the
      // recovery mutex) swallow the route change permanently — this equality
      // check then skipped every subsequent tick, and the tap stayed bound to
      // the abandoned device for the rest of the meeting (F-103).
      this.handleDefaultOutputChanged(currentId).catch(err => {
        console.error('[DefaultOutputWatcher] Failed to rebind tap:', err);
      });
    }, 4000);
  }

  /** Loudspeakers or a headset now? Also asked where the capture itself needs no rebuild (a picked device, ScreenCaptureKit). */
  private _playsOnId = '';
  private noteWhereItPlays(NativeModule: any): void {
    let id = '';
    try { id = NativeModule.getDefaultOutputDeviceId() || ''; } catch { return; }
    if (!id || id === this._playsOnId) return;
    const first = !this._playsOnId;
    this._playsOnId = id;
    if (!first) this.sttGap.outputChanged();
  }

  /**
   * macOS: a tap on an unplugged device ends without an error, so the other side
   * went untranscribed. (Windows reports it, and the recovery opens the default.)
   * `boundId` is empty for a capture that hears every device: nothing to lose.
   * 'sck' names the way of capturing, not a device. While every display sleeps it
   * runs on a tap, and the re-probe below brings it back only while it is asked for.
   * Missing twice: a Bluetooth device can vanish for a moment when it changes mode.
   * Listed on the worker thread: a device that is slow to answer would hold the app
   * at every look. One look at a time, and an answer that comes after the meeting or
   * the pick has changed, or while the app quits, counts for nothing.
   */
  private _pickedOutputMissing = 0;
  private _pickedOutputLookRunning = false;
  private async pickedOutputIsGone(pickedId: string, boundId: string): Promise<boolean> {
    if (process.platform !== 'darwin' || !boundId || pickedId === 'sck' || this._pickedOutputLookRunning) return false;
    const watcher = this._defaultOutputWatcherInterval;
    this._pickedOutputLookRunning = true;
    const outputs = await AudioDevices.list('output').finally(() => { this._pickedOutputLookRunning = false; });
    if (this._isQuitting || !this.isMeetingActive) return false;
    if (this._defaultOutputWatcherInterval !== watcher || this._lastRequestedOutputDeviceId !== pickedId) return false;
    this._pickedOutputMissing = isOutputDeviceGone(pickedId, outputs) ? this._pickedOutputMissing + 1 : 0;
    return this._pickedOutputMissing > 1;
  }

  private stopDefaultOutputWatcher(): void {
    if (this._defaultOutputWatcherInterval) {
      clearInterval(this._defaultOutputWatcherInterval);
      this._defaultOutputWatcherInterval = null;
    }
    this._pickedOutputMissing = 0;
    this._playsOnId = '';
    this._lastObservedDefaultOutputId = null;
    this._toldDefaultOutputId = '';
    this.stopOutputRouteMismatchWatcher();
  }

  // ── Output-route mismatch (Windows 2026-10-21, macOS 2026-12-24) ──────────
  // System audio hears one output device. A meeting app on a different one (the
  // eCommunications default Teams/Zoom use on Windows, or a device picked in the
  // app's own settings) gave a transcript with no interviewer and no banner.
  // outputRouteProbe.ts finds where the meeting is playing on each system;
  // outputRouteMismatch.mjs decides when that is evidence enough to re-target
  // the capture (Windows only) or warn. On macOS the watcher above follows the
  // default output, so this one only warns there.
  private _outputRouteMismatchInterval: NodeJS.Timeout | null = null;
  private readonly _outputRouteMismatch = new OutputRouteMismatchDetector();
  /** When the live system capture last carried real signal (or first chunked); 0 = no chunk yet. */
  private _systemAudioQuietSinceMs = 0;
  /** When the live system capture was started; 0 = not yet. */
  private _systemAudioStartedAtMs = 0;
  /** The live system capture has carried real signal at least once. */
  private _systemAudioHeardSignal = false;
  private _outputRouteProbe: OutputRouteProbe | null = null;
  private _outputRouteProbeInFlight = false;

  private startOutputRouteMismatchWatcher(): void {
    if (this._outputRouteMismatchInterval) return;
    const NativeModule: any = loadNativeModule();
    const probeRoutes = createOutputRouteProbe(process.platform, NativeModule, { pid: process.pid, execPath: process.execPath });
    if (!probeRoutes) {
      console.log('[OutputRouteMismatch] No output-route probe on this system — skipping.');
      return;
    }
    this._outputRouteProbe = probeRoutes;
    this._outputRouteMismatch.reset();
    this._outputRouteMismatchInterval = setInterval(() => {
      this.checkOutputRouteMismatch(NativeModule, probeRoutes).catch((err) => {
        console.warn('[OutputRouteMismatch] Probe failed:', err);
      });
    }, 1000);
    this._outputRouteMismatchInterval.unref?.();
  }

  private stopOutputRouteMismatchWatcher(): void {
    if (this._outputRouteMismatchInterval) {
      clearInterval(this._outputRouteMismatchInterval);
      this._outputRouteMismatchInterval = null;
    }
    this._outputRouteProbe?.release();
    this._outputRouteProbe = null;
  }

  private async checkOutputRouteMismatch(NativeModule: any, probeRoutes: OutputRouteProbe): Promise<void> {
    if (this._isQuitting || !this.isMeetingActive) return;
    if (this._defaultOutputSwitchInProgress || this._systemAudioRecoveryInProgress) return;
    if (this._outputRouteProbeInFlight) return;
    const capture = this.systemAudioCapture;
    if (!capture) return;
    // Only spend the probe while the capture is quiet — a mismatch is invisible
    // while it is carrying the interviewer, and the detector needs no history
    // older than its 5s window.
    const quietSinceMs = () => captureQuietSinceMs(this._systemAudioQuietSinceMs, this._systemAudioStartedAtMs, capture.getBoundOutputId());
    const nowMs = Date.now();
    const quietSince = quietSinceMs();
    if (quietSince === 0 || nowMs - quietSince < 1000) {
      probeRoutes.release();
      return;
    }

    let evidence: RouteEvidence | null;
    this._outputRouteProbeInFlight = true;
    try {
      evidence = await probeRoutes.read({
        nowMs,
        quietMs: nowMs - quietSince,
        heardSignal: this._systemAudioHeardSignal,
        explicit: !!this._lastRequestedOutputDeviceId,
        requestedId: capture.getRequestedDeviceId(),
        boundId: capture.getBoundOutputId(),
        warned: this._outputRouteMismatch.warned,
      });
    } finally {
      this._outputRouteProbeInFlight = false;
    }
    // The world may have moved while the worker ran.
    if (this._isQuitting || !this.isMeetingActive || this.systemAudioCapture !== capture) return;
    if (this._defaultOutputSwitchInProgress || this._systemAudioRecoveryInProgress) return;

    if (!evidence) return;
    const { capturedId, peaks, defaultId, commsId } = evidence;
    const decision = this._outputRouteMismatch.observe({
      nowMs: Date.now(),
      // Read again: the capture may have heard the call meanwhile.
      quietSinceMs: quietSinceMs(),
      heardSignal: this._systemAudioHeardSignal,
      capturedId,
      explicit: !!this._lastRequestedOutputDeviceId,
      defaultId,
      commsId,
      peaks,
    });
    if (decision.type === 'none') return;

    let names = new Map<string, string>();
    try {
      names = new Map((NativeModule.getOutputDevices?.() || []).map((d: { id: string; name: string }) => [d.id, d.name]));
    } catch { /* names are cosmetic */ }
    const playing = names.get(decision.deviceId) || 'another output device';
    const listening = names.get(capturedId) || 'the default output';

    if (decision.type === 'switch') {
      console.warn(`[OutputRouteMismatch] Audio is playing on "${playing}" while the capture on "${listening}" is silent — re-targeting system audio.`);
      this.sttGap.outputChanged();
      this.handleDefaultOutputChanged(undefined, decision.deviceId).catch((err) => {
        console.error('[OutputRouteMismatch] Re-target failed:', err);
      });
      return;
    }
    const message = formatPermissionMessage('output-route-mismatch', { device: playing, captured: listening });
    console.warn(`[OutputRouteMismatch] ${message}`);
    this.sendAudioCaptureFailed({
      channel: 'system',
      message,
      titleKey: permissionTitleKey('output-route-mismatch'),
      attempt: 0,
      maxAttempts: 3,
      terminal: false,
      stuck: true,
      // Other sound on the captured device is not the meeting coming back.
      clearsOnRecovery: false,
    });
  }

  // Default-input follow (electron/audio/defaultInputFollow.ts has the rules).
  // A default-mic change is handed to the mic recovery as an 'error' on the
  // current capture: that path already pauses system audio around the reopen,
  // guards the meeting generation, rewires with wireMicCapture and reopens on
  // this._lastRequestedInputDeviceId (empty = the new default).
  private _defaultInputWatcherInterval: NodeJS.Timeout | null = null;
  private _lastObservedDefaultInputId = '';
  private _micOpening: Promise<void> | null = null;
  /** The last look found no microphone at all. */
  private _defaultInputGone = false;

  private startDefaultInputWatcher(): void {
    if (this._defaultInputWatcherInterval) return;
    const NativeModule: any = loadNativeModule();
    if (!NativeModule || typeof NativeModule.getDefaultInputDeviceId !== 'function') {
      console.log('[DefaultInputWatcher] Native getDefaultInputDeviceId unavailable — skipping.');
      return;
    }
    // On a worker thread: the device is asked for its name, and one that is slow to answer
    // held the app at every look (2027-01-01). An older native module asks here.
    const read = async (): Promise<string> => {
      try {
        return (await (NativeModule.defaultInputDeviceIdInBackground ?? NativeModule.getDefaultInputDeviceId)()) || '';
      } catch { return ''; }
    };

    let listing = false;
    let listed: { current: string; inputs: AudioDevice[] } | null = null;
    // One question at a time; the first is what the default is now.
    let asking = true;
    void read().then((current) => {
      asking = false;
      if (this._defaultInputWatcherInterval !== watcher) return;
      this._lastObservedDefaultInputId = current;
      this.noteMicDevice();
      console.log(`[DefaultInputWatcher] Started. Initial default input: ${current || '(none)'}`);
    });
    const look = async (): Promise<void> => {
      if (asking || this._isQuitting) return;
      let answered = '';
      if (this.isMeetingActive && this.microphoneCapture) {
        asking = true;
        answered = await read();
        asking = false;
        if (this._isQuitting || this._defaultInputWatcherInterval !== watcher) return;
      }
      const mic = this.microphoneCapture;
      const current = this.isMeetingActive && mic ? answered : '';
      const returned = !!current && this._defaultInputGone && mic!.isSilent();
      // Kept while a recovery has taken the mic away, or runs: those ticks decide nothing.
      if (this.isMeetingActive && mic && !current) this._defaultInputGone = true;
      else if (current && !returned) this._defaultInputGone = false;
      const moved = !!current && (current !== this._lastObservedDefaultInputId || returned);
      // The devices are listed only when the default actually moved, on a worker thread.
      // Then everything is looked at again: the mic, the pick and the default can have changed.
      if (moved && listed?.current !== current) {
        if (listing) return;
        listing = true;
        void AudioDevices.list('input').then((inputs) => {
          listing = false;
          if (this._defaultInputWatcherInterval !== watcher) return;
          listed = { current, inputs };
          void look();
        });
        return;
      }
      const inputs = listed?.inputs ?? [];
      listed = null;
      const changedToBluetooth = moved && this.isBluetoothInputName(current);
      const want = current.toLowerCase();
      const selectable = !isInternalCaptureDevice(current) && inputs.some((d) => d.id.toLowerCase() === want || d.name.toLowerCase() === want);
      const decision = defaultInputDecision({
        meetingActive: this.isMeetingActive,
        pinnedInput: this._lastRequestedInputDeviceId,
        hasCapture: !!mic,
        busy: this._micRecoveryInProgress || this._defaultOutputSwitchInProgress || this._systemAudioRecoveryInProgress,
        previous: this._lastObservedDefaultInputId,
        current,
        openOn: mic && !mic.isSilent() ? mic.getOpenDeviceName() : '',
        returned,
        currentIsBluetooth: changedToBluetooth,
        builtInAvailable: changedToBluetooth && !!this.findBuiltInInputDevice(inputs),
        currentSelectable: selectable,
      });
      if (decision === 'skip') return;
      const previous = this._lastObservedDefaultInputId;
      this._lastObservedDefaultInputId = current;
      this._defaultInputGone = false;
      this.meetingAudio.deviceChanged('input');
      if (decision === 'observe') {
        console.log(`[DefaultInputWatcher] Default input changed: ${previous || '(none)'} → ${current}; staying on the current mic.`);
        return;
      }
      console.warn(`[DefaultInputWatcher] Default input ${returned ? 'is back' : 'changed'}: ${previous || '(none)'} → ${current}. Reopening the mic on it.`);
      // Its own three attempts, also after the last microphone was given up on.
      this._micRecoveryAttempts = 0;
      mic!.emit('error', new Error(`Default microphone changed to "${current}"`));
    };
    const watcher = setInterval(() => void look(), 4000);
    this._defaultInputWatcherInterval = watcher;
  }

  private stopDefaultInputWatcher(): void {
    if (this._defaultInputWatcherInterval) {
      clearInterval(this._defaultInputWatcherInterval);
      this._defaultInputWatcherInterval = null;
    }
    this._lastObservedDefaultInputId = '';
    this._defaultInputGone = false;
  }

  // ── ScreenCaptureKit re-probe (macOS, 2026-09-11) ─────────────────────────
  // When the user chose the SCK backend and a system-initiated stop (display
  // sleep, a display reconfiguration during a screen share) made the recovery
  // land on the CoreAudio fallback — SCK cannot enumerate a display while
  // every display is asleep — nothing ever brought SCK back once displays
  // returned: the user who picked SCK because the CoreAudio tap does not work
  // with their Bluetooth/USB device (#540) stayed on it for the rest of the
  // meeting. Poll while the meeting runs on the 'sck' route: if the live
  // capture reports the CoreAudio backend and a display is available again,
  // rebuild on SCK. Bounded so a display that flaps cannot rebuild forever.
  private _sckReprobeInterval: NodeJS.Timeout | null = null;
  private _sckReprobeRebuilds = 0;
  private static readonly SCK_REPROBE_INTERVAL_MS = 10_000;
  private static readonly SCK_REPROBE_MAX_REBUILDS = 3;

  private startSckReprobeWatcher(): void {
    if (process.platform !== 'darwin') return;
    if (this._sckReprobeInterval) return;
    if (this._lastRequestedOutputDeviceId !== 'sck') return;
    const NativeModule: any = loadNativeModule();
    if (!NativeModule || typeof NativeModule.screenCaptureDisplaysAvailable !== 'function') {
      console.log('[SckReprobe] Native screenCaptureDisplaysAvailable unavailable — skipping re-probe watcher.');
      return;
    }
    this._sckReprobeRebuilds = 0;
    console.log('[SckReprobe] Started (SCK backend requested).');
    this._sckReprobeInterval = setInterval(() => {
      if (this._isQuitting || !this.isMeetingActive) return;
      if (this._lastRequestedOutputDeviceId !== 'sck') return;
      if (this._defaultOutputSwitchInProgress || this._systemAudioRecoveryInProgress) return;
      const capture = this.systemAudioCapture;
      if (!capture) return;
      const backend = capture.getActiveBackend();
      if (backend === 'sck') { this._sckReprobeRebuilds = 0; return; } // healthy
      if (backend !== 'coreaudio') return;                               // still initialising
      if (this._sckReprobeRebuilds >= AppState.SCK_REPROBE_MAX_REBUILDS) return;
      let displays = false;
      try { displays = !!NativeModule.screenCaptureDisplaysAvailable(); } catch { return; }
      if (!displays) return;
      this._sckReprobeRebuilds++;
      console.log(`[SckReprobe] Displays are back and the capture is on the CoreAudio fallback — rebuilding on ScreenCaptureKit (attempt ${this._sckReprobeRebuilds}/${AppState.SCK_REPROBE_MAX_REBUILDS}).`);
      this.rebuildSystemCaptureForSck().catch((err) => {
        console.error('[SckReprobe] Rebuild failed:', err);
      });
    }, AppState.SCK_REPROBE_INTERVAL_MS);
    this._sckReprobeInterval.unref?.();
  }

  private stopSckReprobeWatcher(): void {
    if (this._sckReprobeInterval) {
      clearInterval(this._sckReprobeInterval);
      this._sckReprobeInterval = null;
    }
  }

  /**
   * Destroy + recreate the system capture on the SCK backend. Same ownership
   * discipline as handleDefaultOutputChanged (F-102/F-103/F-104): the shared
   * cross-flow mutex, an awaited destroy, and a re-validation after every await.
   */
  private async rebuildSystemCaptureForSck(): Promise<void> {
    const meetingGeneration = this._meetingGeneration;
    const isCurrentMeeting = () => this.isMeetingActive && this._meetingGeneration === meetingGeneration;
    if (this._isQuitting || !isCurrentMeeting()) return;
    if (this._defaultOutputSwitchInProgress || this._systemAudioRecoveryInProgress) return;
    this._defaultOutputSwitchInProgress = true;
    try {
      const oldCapture = this.systemAudioCapture;
      this.systemAudioCapture = null;
      this._sysSttRateApplied = false;
      await oldCapture?.destroy();
      if (this._isQuitting || !isCurrentMeeting()) return;
      if (this.systemAudioCapture) {
        console.warn('[SckReprobe] Capture rebuilt by another flow mid-await — keeping theirs.');
        return;
      }
      const fresh = new SystemAudioCapture('sck');
      this.systemAudioCapture = fresh;
      this.wireSystemCapture(fresh, '(SckReprobe)');
      fresh.start();
      // A fresh backend gets a fresh recovery budget.
      this._systemAudioRecoveryAttempts = 0;
      this._systemAudioConsecutiveFailures = 0;
      console.log('[SckReprobe] Capture rebuilt on ScreenCaptureKit.');
    } finally {
      this._defaultOutputSwitchInProgress = false;
    }
  }

  // Public wrapper for the before-quit hook so shutdown can cancel the
  // interval without poking into a private method. Mirrors the meeting-end
  // path's stopDefaultOutputWatcher() call but is invoked from a context that
  // does not own a `this` reference inside the AppState class.
  public stopDefaultOutputWatcherForShutdown(): void {
    this.stopDefaultOutputWatcher();
    this.stopSckReprobeWatcher();
    this.stopDefaultInputWatcher();
  }

  /**
   * @param bindToDeviceId set by the Windows output-route-mismatch watcher: bind
   *   the rebuilt capture to this endpoint instead of following the default.
   */
  private async handleDefaultOutputChanged(currentId?: string, bindToDeviceId?: string): Promise<void> {
    const meetingGeneration = this._meetingGeneration;
    const isCurrentMeeting = () => this.isMeetingActive && this._meetingGeneration === meetingGeneration;
    if (this._isQuitting) return;
    if (!isCurrentMeeting()) return;
    if (this._defaultOutputSwitchInProgress) return;
    // Cross-flow mutex: also bail if the recovery handler is mid-rebuild.
    // Both flows destroy + recreate `this.systemAudioCapture` and both await
    // resolveMacScreenCaptureCapability. Without this guard, the two `await`s
    // can interleave such that the recovery's `fresh` instance is assigned to
    // `this.systemAudioCapture`, then the route-change's `fresh` overwrites it
    // — leaving recovery's instance orphaned (still running, emitting chunks,
    // holding a CoreAudio Tap, double-writing to STT). Dropping this cycle is
    // safe: the watcher's setInterval will re-fire and pick up the route
    // change once recovery's instance is in place.
    if (this._systemAudioRecoveryInProgress) {
      console.log('[DefaultOutputWatcher] Recovery in progress — deferring route-change rebuild.');
      return;
    }
    // Commit the observation only now that this cycle will actually attempt
    // the rebuild. This is what makes the deferral above safe: the watcher's
    // next tick still sees a changed id and re-fires this handler once
    // recovery's instance is in place (live-reproduced in
    // scripts/audit/F-103-repro.mjs).
    // Kept so the ownership bail below can UNDO this commit — see there.
    const previousObservedOutputId = this._lastObservedDefaultOutputId;
    if (currentId !== undefined) {
      this._lastObservedDefaultOutputId = currentId;
    }
    this._defaultOutputSwitchInProgress = true;
    try {
      // Same destroy+recreate pattern as setupAudioRecoveryHandler — never
      // stop+start, since the deferred native teardown races the synchronous
      // start. Reset the recovery counter so a subsequent unrelated failure
      // gets its full 3-attempt budget.
      const oldCapture = this.systemAudioCapture;
      this.systemAudioCapture = null;
      this._sysSttRateApplied = false;
      this._systemAudioRecoveryAttempts = 0;
      this._systemAudioConsecutiveFailures = 0;
      // Awaited for the same reason as the recovery flow (F-104): the fresh
      // capture must not start while the dying monitor still holds the HAL
      // property-listener lock.
      await oldCapture?.destroy();

      const screenCapability = await resolveMacSystemAudioCapability('default output route change');
      if (this._isQuitting) return;
      if (!isCurrentMeeting()) {
        return;
      }
      if (screenCapability.effectiveDenied) {
        this.sendSystemAudioPermissionDenied(
          screenCapability.message ?? formatPermissionMessage('screen-recording-denied'),
          screenCapability.titleKey ?? permissionTitleKey('screen-recording-denied'),
        );
        this.broadcastDeviceSelection({
          kind: 'output',
          requested: null,
          actual: null,
          fellBack: true,
          reason: 'screen-recording-permission-denied',
        });
        return;
      }

      // Ownership revalidation: we nulled the field before awaiting. If it is
      // non-null now, another rebuild flow (restartCapturesAfterResume takes
      // no mutex) assigned while we awaited — it owns the capture, and
      // constructing ours would orphan one of the two: started, wired, never
      // destroyed, double-writing the live STT socket (F-102, live-reproduced
      // in scripts/audit/F-102-repro.mjs).
      if (this.systemAudioCapture) {
        console.warn('[DefaultOutputWatcher] Capture rebuilt by another flow mid-await — keeping theirs.');
        // ROLL BACK the observation. Their instance is NOT necessarily bound to
        // the new default: restartCapturesAfterResume constructs
        // `new SystemAudioCapture(this._lastRequestedOutputDeviceId)` — the OLD
        // device — and holds the field non-null across its own `await destroy()`,
        // so it wins this race on a wake+route-switch. Leaving the new id
        // committed made the watcher's `currentId !== _lastObservedDefaultOutputId`
        // check false forever, so the tap was never rebound for the rest of the
        // meeting: the F-103 failure reached straight through the F-102 guard.
        // Restoring the previous id lets the next watcher tick retry, which is
        // safe here precisely because their capture is non-null (the tick's own
        // `if (!this.systemAudioCapture) return` guard cannot spin on it).
        this._lastObservedDefaultOutputId = previousObservedOutputId;
        return;
      }
      // Pass undefined (not the new device id) so CoreAudio picks up the new
      // default at construction time. This is intentional: binding to a
      // stable id would defeat the whole point of "follow the user's route".
      // The one exception is a Windows route-mismatch re-target, which names
      // the endpoint the meeting is actually playing on.
      const fresh = new SystemAudioCapture(bindToDeviceId);
      this.systemAudioCapture = fresh;
      this.wireSystemCapture(fresh, bindToDeviceId ? '(RouteMismatch)' : '(RouteChanged)');
      fresh.start();
      // Tell the renderer what's happening so any "interviewer went silent"
      // banners can clear once chunks resume.
      this.broadcastDeviceSelection({
        kind: 'output',
        requested: null,
        actual: bindToDeviceId ?? 'default',
        fellBack: false,
        reason: bindToDeviceId ? 'output-route-mismatch' : 'output-route-changed',
      });
      console.log(bindToDeviceId
        ? '[OutputRouteMismatch] System audio re-targeted to the endpoint the meeting is playing on.'
        : '[DefaultOutputWatcher] CoreAudio Tap rebound to new default output.');
      this._routeChangeRebuildFailures = 0;
    } catch (err) {
      // F2 (code-review 2026-08-14): the observation was committed BEFORE the
      // fallible span (destroy → capability probe → construct → start), so a
      // throw here used to leave the new id committed with no capture built —
      // every subsequent tick saw currentId === committed and the route change
      // was permanently re-swallowed (the exact F-103 failure, back on the
      // error path). Roll the observation back so the next 4s tick retries,
      // bounded so a deterministic throw cannot retry-log forever.
      this._routeChangeRebuildFailures += 1;
      if (this._routeChangeRebuildFailures <= 3) {
        this._lastObservedDefaultOutputId = previousObservedOutputId;
        console.error(`[DefaultOutputWatcher] Route-change rebuild failed (attempt ${this._routeChangeRebuildFailures}/3) — will retry on next tick:`, err);
      } else {
        // Budget exhausted: keep the commit (stop retrying) and tell the
        // renderer the tap is not following the route, mirroring the
        // permission-denied broadcast shape so banners can react.
        console.error('[DefaultOutputWatcher] Route-change rebuild failed after 3 attempts — giving up until the next route change:', err);
        this.broadcastDeviceSelection({
          kind: 'output',
          requested: null,
          actual: null,
          fellBack: true,
          reason: 'output-route-rebuild-failed',
        });
      }
    } finally {
      this._defaultOutputSwitchInProgress = false;
    }
  }

  // Mic-side equivalent of setupAudioRecoveryHandler. Pre-fix the cpal err_fn
  // (USB unplug, device-format change, exclusive-mode steal) only logged to
  // stderr — JS never learned the mic stream had stopped producing samples
  // and the user's voice silently disappeared from the transcript.
  private _micRecoveryInProgress = false;
  private _micRecoveryAttempts = 0;
  private _micRecoveryTimer: NodeJS.Timeout | null = null;
  /** Last input device id passed to reconfigureAudio; used by mic recovery. */
  private _lastRequestedInputDeviceId: string | undefined = undefined;
  /**
   * The devices the current meeting asked for (startMeeting's metadata.audio).
   * A meeting started with Ambient AI Chat on builds no captures; when
   * Settings › Audio later rebuilds the pipeline mid-meeting, it opens these
   * rather than the system defaults.
   */
  private _meetingAudioRequest: { inputDeviceId?: string | null; outputDeviceId?: string | null } | null = null;

  private setupMicRecoveryHandler(): void {
    if (!this.microphoneCapture) return;

    this.microphoneCapture.on('error', async (err: Error) => {
      // Guard with both live isMeetingActive and the meeting generation. The
      // live flag drops errors after Stop, while the generation check prevents
      // an old meeting's delayed recovery timer from restarting the mic after a
      // new meeting has begun.
      const micRecoveryMeetingGeneration = this._meetingGeneration;
      const isMicRecoveryCurrentMeeting = () => this.isMeetingActive && this._meetingGeneration === micRecoveryMeetingGeneration;
      if (!isMicRecoveryCurrentMeeting()) return;

      if (this._micRecoveryInProgress || this._micRecoveryAttempts >= 3) {
        console.warn(
          `[MicRecovery] Skipping recovery — already in progress or max attempts (${this._micRecoveryAttempts}/3) reached.`,
        );
        return;
      }

      this._micRecoveryInProgress = true;

      // Pause system audio ONCE, outside the attempt loop but INSIDE the try —
      // a throw from stop() must still reach the finally that clears
      // _micRecoveryInProgress, or every later recovery is blocked for the rest
      // of the process. The CoreAudio process-tap + aggregate teardown is a
      // synchronous HAL operation that, on a Bluetooth output route, can stall
      // coreaudiod's global HAL lock for seconds — freezing the machine — when a
      // tap is created and destroyed within ~1-2s (the hazard
      // _audioTestSystemProbeTimer is debounced for). Pausing per-attempt would
      // do three such cycles ~1.5s apart.
      const systemCapturePausedForMicRecovery = !!this.systemAudioCapture;
      const systemCapturePausedByMicRecovery = this.systemAudioCapture;

      try {
        if (systemCapturePausedByMicRecovery) {
          (systemCapturePausedByMicRecovery as any)?.__disarmStuckWatchdog?.();
          await systemCapturePausedByMicRecovery.stop();
        }

        // ATTEMPT LOOP — one inbound 'error' drives all three attempts.
        //
        // Pre-fix this handler did exactly one attempt per inbound event and
        // relied on a later 'error' to trigger the next. That event never came:
        // the recovery's own MicrophoneCapture.start() emits 'error'
        // SYNCHRONOUSLY before throwing, re-entering this handler while
        // _micRecoveryInProgress is still true, so the guard above dropped it.
        // The counter froze at 1 — the mic stayed dead for the rest of the
        // meeting and the 3-attempt terminal banner below could never fire.
        //
        // The bound is a LOCAL, not `this._micRecoveryAttempts`: the field is
        // reset to 0 by the power-resume handler, reconfigureAudio and
        // startMeetingTransition, and power-resume also clears
        // _micRecoveryInProgress and the timer this loop awaits. A shared bound
        // would let a parked loop run past three attempts while a second
        // concurrent loop rebuilds the same this.microphoneCapture field.
        let attempts = 0;
        while (attempts < 3) {
          attempts++;
          this._micRecoveryAttempts = attempts;
          console.warn(
            `[MicRecovery] MicrophoneCapture error — attempting recovery #${this._micRecoveryAttempts}: ${err.message}`,
          );

          try {
            await new Promise<void>(resolve => {
              this._micRecoveryTimer = setTimeout(resolve, 1500);
            });
            this._micRecoveryTimer = null;
            if (!isMicRecoveryCurrentMeeting()) {
              return;
            }

            // A picked mic is opened by its name. Listed on a worker thread first: the
            // native side then asks that one device only, and none at all for a mic
            // that is gone (2027-01-01).
            const inputs = this._lastRequestedInputDeviceId ? await AudioDevices.list('input') : [];
            if (!isMicRecoveryCurrentMeeting()) return;

            // Tear down + recreate the mic. mic.start() opens the cpal input
            // stream, and whenOpen() waits for it. System audio is
            // already paused (above the loop) so cpal does not negotiate the mic
            // stream while the CoreAudio aggregate device IO proc is active —
            // same HAL ordering invariant as startMeeting.
            {
              const deadMic = this.microphoneCapture;
              if (deadMic) {
                await deadMic.destroy();
                // Stop, or another rebuild (wake-up, a device change), can land
                // in that wait: what the field holds now is not ours to replace.
                if (!isMicRecoveryCurrentMeeting() || this.microphoneCapture !== deadMic) return;
                this.microphoneCapture = null;
              }
              this._micSttRateApplied = false;

              this.microphoneCapture = new MicrophoneCapture(this._lastRequestedInputDeviceId);
              const freshMic = this.microphoneCapture;

              // Use the canonical wiring path (wireMicCapture) instead of hand-rolling
              // data/sample_rate_changed/speech_ended. Hand-rolled wiring drifts: this
              // recovery path used to omit the stuck-watchdog and zero-fill detector
              // (lines 1612-1693 of wireMicCapture), so after a mic recovery the user
              // would silently get zero-filled audio with no UI signal — exactly the
              // failure mode the watchdog was built to surface. setupMicRecoveryHandler
              // is invoked at the tail of wireMicCapture so we don't need a separate
              // call here either. Mirrors the system-audio recovery pattern at L2413.
              this.wireMicCapture(this.microphoneCapture, '(Recovery)');

              try {
                if (resolveRequestedInputDevice(this._lastRequestedInputDeviceId, inputs).status === 'missing') throw new Error('the device is not connected');
                this.microphoneCapture.start();
                await freshMic.whenOpen();
              } catch (startErr) {
                // FALL BACK ON THE SURFACE THAT ACTUALLY THROWS.
                //
                // This used to be `try { new MicrophoneCapture(id) } catch {
                // new MicrophoneCapture() }` — unreachable. The wrapper is
                // LAZY: its constructor never touches the HAL (doing so would
                // light the macOS orange mic indicator outside a meeting), so a
                // missing or unopenable device cannot be detected until start()
                // opens it (start() throws, or whenOpen() rejects). Every recovery attempt therefore
                // retried the identical dead device id forever.
                const failedDeviceId = this._lastRequestedInputDeviceId;
                if (!failedDeviceId) throw startErr;

                console.warn(
                  `[MicRecovery] Saved input device "${failedDeviceId}" could not be opened — falling back to the system default.`,
                  startErr,
                );
                // Re-target rather than destroy+recreate: keeps the
                // wireMicCapture wiring we just installed, and the await drains
                // any deferred orphan teardown so it cannot race the fresh
                // device open on the HAL.
                await this.microphoneCapture.retargetDevice(null);
                // As above. Stop has already destroyed this one.
                if (!isMicRecoveryCurrentMeeting() || this.microphoneCapture !== freshMic) return;
                this._lastRequestedInputDeviceId = undefined;
                this.microphoneCapture.start();
                await freshMic.whenOpen();
                if (!isMicRecoveryCurrentMeeting() || this.microphoneCapture !== freshMic) return;
                this.broadcastDeviceSelection({
                  kind: 'input',
                  requested: failedDeviceId,
                  actual: 'default',
                  fellBack: true,
                  reason: (startErr as Error)?.message || 'device could not be opened',
                });
              }
            }
          } catch (recoveryErr: any) {
            console.error(`[MicRecovery] Recovery attempt #${this._micRecoveryAttempts} failed:`, recoveryErr);
            // B4: surface a terminal failure to the CURRENT meeting after the same
            // 3-attempt cap that setupAudioRecoveryHandler uses for system audio
            // (see L2456-2464). Pre-fix, mic recovery exhausted attempts only via
            // console.error and the next 'error' was silently dropped by the
            // early-return guard at the top of this handler — user heard nothing
            // was being transcribed but no banner ever showed. Meeting-generation
            // check mirrors isRecoveryCurrentMeeting() in the system-side handler.
            if (this._micRecoveryAttempts >= 3 && isMicRecoveryCurrentMeeting()) {
              console.error(`[MicRecovery] Microphone capture gave up after 3 attempts. Last error: ${recoveryErr?.message || err.message}`);
              this.sendAudioCaptureFailed({
                channel: 'mic',
                message: MIC_GAVE_UP_MESSAGE,
                attempt: this._micRecoveryAttempts,
                maxAttempts: 3,
                terminal: true,
              });
            }
            continue;
          }

          if (!isMicRecoveryCurrentMeeting()) return;
          this._micRecoveryAttempts = 0;
          console.log('[MicRecovery] MicrophoneCapture restarted successfully.');
          return;
        }
      } finally {
        // Restart the exact system wrapper WE paused, once, whatever the mic
        // outcome. If a route-change watcher or system-audio recovery
        // rebuilt/restarted system audio while mic recovery was in flight, that
        // owner should keep control; starting whatever happens to be in
        // this.systemAudioCapture could resurrect a stale wrapper or
        // double-start a freshly-owned one.
        if (
          systemCapturePausedForMicRecovery &&
          systemCapturePausedByMicRecovery &&
          this.systemAudioCapture === systemCapturePausedByMicRecovery &&
          !this._defaultOutputSwitchInProgress &&
          !this._systemAudioRecoveryInProgress &&
          isMicRecoveryCurrentMeeting()
        ) {
          try {
            systemCapturePausedByMicRecovery.start();
          } catch (restartErr) {
            console.error('[MicRecovery] Failed to restart system audio after mic recovery pause:', restartErr);
            // Nothing retries it: the overlay hides non-terminal, non-stuck
            // reports, so this one never reached the user while the
            // interviewer went untranscribed. Terminal; the raw error is logged above.
            this.sendAudioCaptureFailed({
              channel: 'system',
              message: SYSTEM_AUDIO_GAVE_UP_MESSAGE,
              attempt: 0,
              maxAttempts: 0,
              terminal: true,
              stuck: false,
            });
          }
        }
        this._micRecoveryInProgress = false;
      }
    });
  }


  public async startAudioTest(deviceId?: string): Promise<void> {
    // P2-12: guard against two concurrent calls both passing the async permission check
    // before either has created a capture — the second call would orphan the first capture.
    // The second runs after the first, which may have been stopped meanwhile
    // (another device picked, the tab left and opened again).
    if (this._audioTestStarting) {
      this._audioTestNext = { deviceId };
      return;
    }
    // Block audio test while a meeting is live. Both code paths construct
    // their own MicrophoneCapture instance against the same device; on Windows
    // cpal grants exclusive access, so the second open silently degrades, and
    // on macOS the meeting's capture and the test capture compete for the
    // same input handle — symptom: meeting transcript stalls until the test
    // is closed. Reject the request loudly via the IPC error path so the
    // renderer can disable the Test button instead of letting the user think
    // their mic is broken.
    if (this.isMeetingActive) {
      throw new Error('Audio test is unavailable while a meeting is active. End the meeting first, then test your microphone.');
    }
    this._audioTestStarting = true;
    try {
      let next: { deviceId?: string } | null = { deviceId };
      while (next) {
        this._audioTestNext = null;
        try {
          await this._startAudioTestImpl(next.deviceId);
        } catch (err) {
          if (!this._audioTestNext) throw err;
        }
        next = this._audioTestNext;
      }
    } finally {
      this._audioTestStarting = false;
      this._audioTestNext = null;
    }
  }

  /** Asked for while another start was still running; a stop takes it back. */
  private _audioTestNext: { deviceId?: string } | null = null;

  // UX4: system-audio probe runs in parallel with the mic test so users can
  // verify their system-audio capture path BEFORE starting a meeting.
  // Without this, the only signals were post-meeting watchdogs (8-12s after
  // meeting start), which is too late for a smooth "verify and proceed"
  // onboarding flow.
  private audioTestSystemCapture: SystemAudioCapture | null = null;
  // UX4 hardening (code-review HIGH): bumped on every startAudioTest call
  // AND every stopAudioTest call. The system-audio probe awaits
  // resolveMacScreenCaptureCapability for ~seconds; if the user closes the
  // Audio tab during that await, stopAudioTest fires but the subsequent
  // `new SystemAudioCapture(); start()` would orphan a capture with no
  // shutdown path. Snapshot this token before the await and bail if it has
  // changed by the time the await resolves.
  private _audioTestEpoch = 0;
  // HANG FIX: pending timer for the debounced system-audio probe. The CoreAudio
  // process-tap + aggregate-device teardown is a synchronous HAL operation that,
  // on a Bluetooth output route (e.g. AirPods), can stall coreaudiod's global HAL
  // lock for seconds — freezing the whole machine — when a tap is created and then
  // destroyed within ~1-2s. Rapidly opening the Audio tab and switching away does
  // exactly that. By deferring tap CREATION behind this timer (cleared on
  // stopAudioTest), a quick tab switch never creates the tap at all, so there is
  // nothing to tear down. The mic-level probe stays eager; only the system probe
  // (which owns the CoreAudio tap) is debounced.
  private _audioTestSystemProbeTimer: NodeJS.Timeout | null = null;

  private async _startAudioTestImpl(deviceId?: string): Promise<void> {
    console.log(`[Main] Starting Audio Test on device: ${deviceId || 'default'}`);
    this.stopAudioTest(); // Stop any existing test (also bumps _audioTestEpoch)
    // UX4 hardening: snapshot epoch BEFORE the system-audio probe's awaited
    // permission probe. If stopAudioTest fires while we're awaiting, the
    // post-await check below catches it and skips system-capture construction.
    const startEpoch = ++this._audioTestEpoch;
    const isCurrentTest = () => this._audioTestEpoch === startEpoch;

    const micAllowed = await ensureMacMicrophoneAccess('audio test');
    // Settings closed, or a meeting started, while macOS was asking: allowing it
    // then must not open the microphone for a test nobody is looking at.
    if (!isCurrentTest() || this.isMeetingActive) return;
    if (!micAllowed) {
      // The title is prepended here, not folded back into the body. Banner
      // copy is now remedy-only ("Enable Natively under…") because the UI
      // renders the fault as a separate title; an Error carries no title, so
      // thrown/logged text would otherwise state a fix without ever naming
      // what failed.
      throw new Error(`${permissionTitleKey('mic-denied')}: ${formatPermissionMessage('mic-denied')}`);
    }

    const broadcastTargets = (): BrowserWindow[] =>
      [
        this.settingsWindowHelper.getSettingsWindow(),
        this.getWindowHelper().getLauncherWindow(),
        this.getWindowHelper().getOverlayWindow(),
      ].filter((win): win is BrowserWindow => !!win && !win.isDestroyed());

    const computeRmsLevel = (chunk: Buffer): number => {
      let sum = 0;
      const step = 10;
      const len = chunk.length;
      for (let i = 0; i < len; i += 2 * step) {
        const val = chunk.readInt16LE(i);
        sum += val * val;
      }
      const count = len / (2 * step);
      if (count <= 0) return 0;
      const rms = Math.sqrt(sum / count);
      return Math.min(rms / 10000, 1.0);
    };

    const attachAudioTestListeners = (capture: MicrophoneCapture) => {
      capture.on('data', (chunk: Buffer) => {
        const targets = broadcastTargets();
        if (targets.length === 0) return;
        const level = computeRmsLevel(chunk);
        for (const target of targets) {
          this.sendToWindow(target, 'audio-test-level', level);
        }
      });

      capture.on('error', (err: Error) => {
        console.error('[Main] AudioTest Error:', err);
      });
    };

    // UX4: parallel system-audio probe. Wired AFTER the mic capture so a
    // missing screen-recording grant doesn't block the mic level meter.
    // Listeners include a TCC zero-fill detector (peak-to-peak < 100 for
    // the entire probe = TCC silently denied even though SCK started).
    const attachSystemTestListeners = (capture: SystemAudioCapture) => {
      capture.on('data', (chunk: Buffer) => {
        const targets = broadcastTargets();
        if (targets.length === 0) return;
        const level = computeRmsLevel(chunk);
        for (const target of targets) {
          this.sendToWindow(target, 'audio-test-system-level', level);
        }
      });
      capture.on('error', (err: Error) => {
        console.error('[Main] AudioTest System Error:', err);
        for (const target of broadcastTargets()) {
          this.sendToWindow(target, 'audio-test-system-error', err.message || String(err));
        }
      });
    };

    try {
      this.audioTestCapture = new MicrophoneCapture(deviceId || undefined);
      attachAudioTestListeners(this.audioTestCapture);
      this.audioTestCapture.start();
      await this.audioTestCapture.whenOpen();
    } catch (err) {
      console.warn('[Main] Failed to start audio test on preferred device. Falling back to default.', err);
      // RC-02 fix: explicitly stop and null the failed capture before creating
      // the fallback to prevent a brief double-microphone-capture window.
      try {
        this.audioTestCapture?.disablePreWarm();
        this.audioTestCapture?.stop();
      } catch { /* ignore errors on already-failed capture */ }
      this.audioTestCapture = null;
      try {
        this.audioTestCapture = new MicrophoneCapture();
        attachAudioTestListeners(this.audioTestCapture);
        this.audioTestCapture.start();
        await this.audioTestCapture.whenOpen();
      } catch (fallbackErr) {
        console.error('[Main] Failed to start audio test:', fallbackErr);
        throw fallbackErr;
      }
    }

    // Independent system-audio probe — failure here does NOT abort the mic
    // test. The renderer renders the system-level bar greyed-out + a
    // permission-denied notice if the screen capture probe couldn't start.
    try {
      const screenCapability = await resolveMacSystemAudioCapability('audio test');
      // UX4 hardening: bail if a stopAudioTest fired during the await.
      // Constructing+starting a SystemAudioCapture after stop would orphan
      // the capture with no shutdown path.
      if (!isCurrentTest()) {
        console.log('[Main] Audio test was stopped during permission probe — skipping system capture construction.');
        return;
      }
      if (screenCapability.effectiveDenied) {
        for (const target of broadcastTargets()) {
          this.sendToWindow(
            target,
            'audio-test-system-error',
            screenCapability.message ?? formatPermissionMessage('screen-recording-denied'),
          );
        }
      } else {
        // HANG FIX: defer the CoreAudio tap creation behind a debounce. If the
        // user switches away from the Audio tab within this window, stopAudioTest
        // clears the timer and the tap is NEVER created — so coreaudiod never has
        // to tear down a freshly-created Bluetooth aggregate-device tap (the
        // operation that stalls the system-wide HAL lock and hangs the machine).
        // 600ms is long enough to absorb an accidental click-through, short enough
        // that a deliberate visit to the Audio tab still shows the system meter
        // promptly.
        if (this._audioTestSystemProbeTimer) {
          clearTimeout(this._audioTestSystemProbeTimer);
          this._audioTestSystemProbeTimer = null;
        }
        this._audioTestSystemProbeTimer = setTimeout(() => {
          this._audioTestSystemProbeTimer = null;
          // Re-check the epoch: a stopAudioTest (tab switch / close) bumps it and
          // would have cleared this timer, but guard anyway against races.
          if (!isCurrentTest()) {
            console.log('[Main] Audio test stopped during system-probe debounce — skipping CoreAudio tap creation.');
            return;
          }
          try {
            this.audioTestSystemCapture = new SystemAudioCapture();
            attachSystemTestListeners(this.audioTestSystemCapture);
            // INVARIANT: SystemAudioCapture.start() MUST remain synchronous (its
            // native CoreAudio init runs on a background thread and start()
            // returns instantly). Because nothing awaits between start() and the
            // isCurrentTest() re-check below, no stopAudioTest can interleave, so
            // this guard cannot itself trigger a create-then-immediately-destroy
            // teardown — the exact HAL stall this debounce exists to avoid. If
            // start() is ever made async/awaiting, this inline stop() would run
            // right after the tap is created and REINTRODUCE the hang; in that
            // case, defer/cancel here instead of calling stop() inline.
            this.audioTestSystemCapture.start();
            if (!isCurrentTest()) {
              try { this.audioTestSystemCapture?.stop(); } catch { /* ignore */ }
              this.audioTestSystemCapture = null;
            }
          } catch (probeErr: any) {
            console.warn('[Main] Deferred system-audio probe failed to start:', probeErr);
            for (const target of broadcastTargets()) {
              this.sendToWindow(
                target,
                'audio-test-system-error',
                probeErr?.message || 'System audio probe failed to start.',
              );
            }
          }
        }, 600);
      }
    } catch (sysErr: any) {
      console.warn('[Main] Failed to start system-audio probe:', sysErr);
      for (const target of broadcastTargets()) {
        this.sendToWindow(
          target,
          'audio-test-system-error',
          sysErr?.message || 'System audio probe failed to start.',
        );
      }
    }
  }

  public stopAudioTest(): void {
    // UX4 hardening: bump epoch so any in-flight _startAudioTestImpl that's
    // awaiting resolveMacScreenCaptureCapability sees the change and skips
    // constructing the system capture (avoids orphaned-capture race).
    this._audioTestEpoch++;
    this._audioTestNext = null;
    // HANG FIX: cancel a pending debounced system-audio probe. If the user
    // switched away from the Audio tab before the 600ms timer fired, the
    // CoreAudio tap was never created — clearing the timer here ensures it
    // never will be for this (now stale) test, so there is no Bluetooth
    // aggregate-device teardown to stall coreaudiod.
    if (this._audioTestSystemProbeTimer) {
      clearTimeout(this._audioTestSystemProbeTimer);
      this._audioTestSystemProbeTimer = null;
    }
    // Also disable pre-warm so stop() doesn't pre-warm a new monitor that would
    // keep the DSP thread alive after the settings panel is closed. Mirrors
    // the endMeeting() pattern where disablePreWarm() is called before stop().
    this.audioTestCapture?.disablePreWarm();
    if (this.audioTestCapture) {
      console.log('[Main] Stopping Audio Test');
      this.audioTestCapture.stop();
      this.audioTestCapture = null;
    }
    // UX4: also stop the parallel system probe.
    if (this.audioTestSystemCapture) {
      try {
        this.audioTestSystemCapture.stop();
      } catch (e) {
        console.warn('[Main] Stopping system audio test threw:', e);
      }
      this.audioTestSystemCapture = null;
    }
  }

  /**
   * Flush the user-mic provider so its trailing final is produced. Returns
   * whether the provider reports a final now IN FLIGHT (local models can —
   * they know a segment was just flushed to the worker); cloud providers
   * return void and read as `pending: false`. The renderer's Answer/Stop tail
   * wait uses this to decide between its short grace and its full window.
   */
  public finalizeMicSTT(): { pending: boolean } {
    // We only want to finalize the user microphone, because the context is Manual Answer
    // A stand-in that transcribes while it is down has the end of the question.
    const standIn = this._sttFailover.mic?.finalize() === true;
    if (this.googleSTT_User?.finalize) {
      console.log('[Main] Finalizing STT');
      const r: unknown = this.googleSTT_User.finalize();
      return { pending: r === true || standIn };
    }
    return { pending: standIn };
  }

  /**
   * Start the mic and system capture channels with per-channel failure
   * isolation (F-105). MicrophoneCapture.start() rethrows by design (the
   * native open is lazy and happens inside start()); running the four starts
   * as one bare sequence meant a mic throw skipped the system channel AND
   * every downstream step (live indexing, route watcher), leaving a
   * wired-but-never-started capture that emits no 'start' — so the stuck
   * watchdog never armed and the whole meeting sat dead behind one generic
   * banner. Live-reproduced in scripts/audit/F-105-repro.mjs.
   *
   * Mic first — its start opens the cpal input stream; doing that before the
   * CoreAudio tap avoids HAL contention (same ordering invariant as every call
   * site this replaces). The mic opens on a thread of its own, and the system
   * capture's thread waits for it (native microphone::wait_until_open).
   */
  private startCaptureChannels(context: string): CaptureChannelStartResult {
    const started = { mic: false, system: false };
    // Whether the capture itself is what failed: after it the speech provider starts.
    let captureStarted = false;
    const mic = this.microphoneCapture;
    const micFailed = (err: unknown, capture: boolean) => {
      console.error(`[Main] ${context}: mic channel failed to start:`, err);
      if (capture) this.meetingAudio.captureFailed('mic', err);
      this.sendAudioCaptureFailed({
        channel: 'mic',
        // The cause is in the log line above.
        message: 'Microphone failed to start. The meeting continues with system audio only.',
        attempt: 0,
        maxAttempts: 0,
        terminal: true,
        stuck: false,
      });
    };
    try {
      this.microphoneCapture?.start();
      captureStarted = true;
      if (mic) this.whenMicFailsToOpen(mic, (err) => micFailed(err, true));
      this.googleSTT_User?.start();
      started.mic = true;
    } catch (err) {
      micFailed(err, !captureStarted);
    }
    captureStarted = false;
    try {
      this.systemAudioCapture?.start();
      captureStarted = true;
      this.googleSTT?.start();
      started.system = true;
    } catch (err) {
      console.error(`[Main] ${context}: system channel failed to start:`, err);
      if (!captureStarted) this.meetingAudio.captureFailed('system', err);
      this.sendAudioCaptureFailed({
        channel: 'system',
        // The cause is in the log line above.
        message: 'System audio failed to start. The meeting continues with microphone only.',
        attempt: 0,
        maxAttempts: 0,
        terminal: true,
        stuck: false,
      });
    }
    // Every start of a meeting's captures comes through here, so this is where
    // a meeting begun without audio (Ambient AI Chat) becomes one with it: only
    // when a capture actually started, or the overlay would say it is listening
    // to nothing.
    const hears = () => {
      const begunWithout = this._meetingWithoutAudio;
      this.setMeetingWithoutAudio(false);
      if (begunWithout) this.meetingHearsNow();
    };
    if (this.isMeetingActive && started.system && this.systemAudioCapture) hears();
    else if (this.isMeetingActive && started.mic && mic) {
      // The mic alone: not before it is really open.
      const generation = this._meetingGeneration;
      void mic.whenOpen().then(() => {
        if (this.isMeetingActive && this._meetingGeneration === generation && this.microphoneCapture === mic) hears();
      }, () => { /* reported above */ });
    }
    return started;
  }

  /**
   * The mic opens after start() has returned. `failed`: it could not, and it is still the
   * meeting's. Told once: a meeting's start goes through startCaptureChannels twice.
   */
  private whenMicFailsToOpen(mic: MicrophoneCapture, failed: (err: unknown) => void): void {
    const opening = mic.whenOpen();
    if (opening === this._micOpening) return;
    this._micOpening = opening;
    opening.catch((err) => {
      if (this.isMeetingActive && this.microphoneCapture === mic) failed(err);
    });
  }

  /**
   * A meeting begun without audio has it from here on: what its start left out.
   * Without the automatic end it recorded until somebody stopped it, hours after
   * the call; the call's window was not read for the names and the mute (2026-12-25).
   */
  private meetingHearsNow(): void {
    this.meetingAutoStop.start({ ambientChat: false, undetectable: this.isUndetectable });
    if (this.transcriptionPause.isPaused()) this.meetingAutoStop.setPaused(true);
    this.startDesktopCallSpeakers(null, this._meetingGeneration);
  }

  /**
   * Public meeting-start entry point. Reachable concurrently from renderer IPC,
   * calendar auto-start, global shortcuts and the tray, so every request goes
   * through the transition queue: duplicate starts coalesce, and a start
   * requested while a stop is in flight queues behind it instead of
   * interleaving. The ordered body below is unchanged — see
   * MeetingLifecycleQueue for why this wrapper is the only thing added.
   */
  public startMeeting(metadata?: any): Promise<void> {
    return this._meetingLifecycle.start(() => this.startMeetingTransition(metadata));
  }

  /**
   * One structured line per lifecycle boundary. Database availability is
   * included because a closed singleton is invisible at the call site —
   * saveMeeting() silently no-ops rather than throwing — so this is the signal
   * that distinguishes "meeting failed" from "meeting saved into a dead DB".
   */
  private logMeetingLifecycleState(state: MeetingLifecycleState): void {
    let dbAvailable: boolean | 'unknown' = 'unknown';
    try {
      const { DatabaseManager } = require('./db/DatabaseManager');
      dbAvailable = DatabaseManager.getInstance().isAvailable();
    } catch {
      // Diagnostics must never be able to block a start or stop.
    }
    console.log(
      `[MeetingLifecycle] state=${state} generation=${this._meetingGeneration} ` +
      `dbAvailable=${dbAvailable} platform=${process.platform}`,
    );
  }

  private async startMeetingTransition(metadata?: any): Promise<void> {
    console.log('[Main] Starting Meeting...', metadata);
    this._meetingAudioRequest = metadata?.audio
      ? { inputDeviceId: metadata.audio.inputDeviceId, outputDeviceId: metadata.audio.outputDeviceId }
      : null;
    this.simpleAutoAnswer.onMeetingStart();

    // If a previous endMeeting() is still draining STT in the background, wait
    // for it to finish before we boot a new session — otherwise the BG teardown
    // could call STT.stop() on instances the new meeting just started using.
    // In the common case (Stop, then Start seconds later) this awaits an
    // already-resolved promise and is free.
    if (this._pendingTeardown) {
      try {
        await this._pendingTeardown;
      } catch {
        // teardown already logs; safe to swallow here
      }
      this._pendingTeardown = null;
    }

    // Resume (2026-11-02, services/meeting/meetingResume.ts): this meeting
    // continues a saved one under its id. Read after the teardown above, so a
    // meeting stopped a moment ago is already saved.
    const resumeId = typeof metadata?.resumeMeetingId === 'string' && metadata.resumeMeetingId ? metadata.resumeMeetingId as string : null;
    let resumeBase: ResumeBase | null = null;
    if (resumeId) {
      resumeBase = this.intelligenceManager.loadResumeBase(resumeId);
      if (!resumeBase) {
        const err = new Error('That meeting could not be found.') as Error & { code?: string };
        err.code = 'resume-not-found';
        throw err;
      }
    }

    // Started in the second after the launcher landed, the overlay's page is only just loading
    // (utils/overlayPageLoads.ts): a permission warning or the resumed chat sent to it was lost.
    await this.windowHelper.overlayListens();

    // PR #173: Reset audio recovery state for fresh session
    this._systemAudioRecoveryInProgress = false;
    this._systemAudioRecoveryAttempts = 0;
    this._systemAudioConsecutiveFailures = 0;
    this._micRecoveryAttempts = 0;
    if (this._systemAudioRecoveryTimer) {
      clearTimeout(this._systemAudioRecoveryTimer);
      this._systemAudioRecoveryTimer = null;
    }

    // Ambient AI Chat (Settings > General) skips mic/system audio capture
    // entirely for the whole meeting (see the `!this._ambientChatEnabled`
    // gate around setupSystemAudioPipeline() below) — so neither permission
    // is ever touched in that mode. Checking/warning about them here anyway
    // used to throw on a denied mic grant (blocking "Start Natively" outright)
    // and always surface the "Interviewer audio will not be captured" banner,
    // even though no audio was ever going to be captured by design.
    // 2026-12-17 (plan C3): permission_state for what changed since the last read
    // (read only, never a prompt). A refused microphone leaves no capture_failed,
    // so this is where it shows. In Ambient AI Chat nothing is asked: read now.
    if (this._ambientChatEnabled) require('./services/telemetry/accountEvents').checkPermissions('meeting_start');
    if (!this._ambientChatEnabled) {
      const micAllowed = await ensureMacMicrophoneAccess('meeting start');
      // After the prompt (macOS asks here the first time), before a refusal throws.
      require('./services/telemetry/accountEvents').checkPermissions('meeting_start');
      if (!micAllowed) {
        const message = formatPermissionMessage('mic-denied');
        // Tag the thrown error so the renderer's start-meeting caller (still on
        // the launcher — the overlay/meeting surface hasn't been shown yet, so
        // the in-overlay audio banner would not be visible) can recognise this
        // as a recoverable mic-permission denial and re-open the permissions
        // card instead of failing silently with only a console.error. Pre-fix,
        // a denied/revoked mic grant made "Start Natively" do nothing on screen.
        const err = new Error(message) as Error & { code?: string; channel?: string };
        err.code = 'mic-permission-denied';
        err.channel = 'mic';
        throw err;
      }

      // Check Screen Recording permission required for system audio capture
      // (ScreenCaptureKit needs this; the macOS 14.2+ Core Audio tap does not, and
      // resolveMacSystemAudioCapability skips the gate there).
      // NOTE: The 'not-determined' TCC dialog is triggered once at app startup
      // (in initializeApp) so it never pops up mid-meeting here. We only act on
      // explicit 'denied' — in that case warn the user but let the meeting continue
      // with microphone-only transcription.
      if (process.platform === 'darwin') {
        const screenCapability = await resolveMacSystemAudioCapability('meeting start');
        console.log(`[Main] macOS screen recording permission status: ${screenCapability.status}; capturable=${screenCapability.capturable}; sources=${screenCapability.sourceCount}`);
        if (screenCapability.effectiveDenied) {
          // Permission was explicitly denied — warn the user via the UI but do NOT
          // auto-open System Settings. Forcing that window open every meeting start
          // is extremely disruptive, especially when mic transcription is still working.
          // The UI will show a non-blocking banner; the user can fix it deliberately.
          const message = screenCapability.message ?? formatPermissionMessage('screen-recording-denied');
          console.warn('[Main]', message);
          this.sendSystemAudioPermissionDenied(message, screenCapability.titleKey ?? permissionTitleKey('screen-recording-denied'));
          // NOTE: Do NOT call shell.openExternal() here — it hijacks focus on every meeting
          // start. The UI banner (system-audio-permission-denied IPC event) handles this.
        } else if (
          systemAudioGrant('darwin', process.getSystemVersion()) === 'system-audio-recording'
          && systemAudioRecordingBlocked(readSystemAudioRecordingPermission(), screenCapability.status)
        ) {
          // The tap still starts (the grant can be given at any time, and a
          // wrong read must not cost the user their audio); the banner explains
          // the silence that follows.
          console.warn('[Main] System Audio Recording is denied and Screen Recording is not granted: the tap will be silent.');
          this.sendSystemAudioPermissionDenied(
            formatPermissionMessage('mac-system-audio-recording-denied'),
            permissionTitleKey('mac-system-audio-recording-denied'),
          );
        }
        // 'not-determined': Handled at startup. SCK/CoreAudio will trigger the TCC
        // dialog itself when it first attempts to access screen content.
      }
    }

    // Reset overlay position BEFORE the switch so the new meeting starts in
    // a predictable centered position regardless of where the previous
    // session left it. (Moved up from below so setWindowMode('overlay') reads
    // the reset bounds.)
    this.windowHelper.resetOverlayPosition();

    // The overlay or the notepad (Settings › Overlay's switcher,
    // utils/meetingSurface.ts). A notepad meeting is in overlay mode with the
    // overlay hidden, and the notepad opens below once the page is this meeting's.
    let startPlan = planMeetingStart(DEFAULT_MEETING_SURFACE, false);
    // A resumed meeting opens what it was taken on, whatever the switcher says now.
    try { startPlan = planMeetingStart(resumeBase ? resumeBase.surface : SettingsManager.getInstance().get('meetingSurface'), this.notesWindowHelper.wasLeftOpen()); } catch { /* the overlay, as always */ }
    // Kept for the launcher's "Meeting ongoing" (resumeMeetingSurface): a
    // switch in Settings mid-meeting does not move this meeting.
    this.meetingSurface = startPlan.overlayHidden ? 'notepad' : 'overlay';

    // ─── WINDOW SWAP BEFORE STATE BROADCAST ───────────────────────────────
    // Switch to the overlay BEFORE flipping `isMeetingActive` to true. If we
    // broadcast meeting-state-changed:{isActive:true} while the launcher is
    // still visible, the launcher's CTA pill briefly crossfades blue→green
    // before the renderer's follow-up setWindowMode('overlay') hides it —
    // visible as a flash. Switching first means the launcher hides before
    // the state event arrives, so the user only ever sees the overlay.
    this.windowHelper.reviveDeadPages(); // a start from the phone or the calendar, after they were ended from outside
    this.windowHelper.setWindowMode('overlay', undefined, { hidden: startPlan.overlayHidden });

    const meetingGeneration = ++this._meetingGeneration;
    this.isMeetingActive = true;
    // A shared Cohere speech model waiting out its minute after the last
    // meeting stays loaded for this one (modelPreloader.meetingEnded()).
    this.tellSpeechPreloader('meetingStarted');
    this.autoAnswerUsage.meetingStarted();
    // The meeting keeps the bandwidth: a background model download waits for the next quiet moment.
    try { this._modelAutoInstall?.onMeetingStart(); } catch { /* none running */ }
    try { this.trainingUploader().meetingStarted(); } catch { /* sharing is never a blocker */ }
    // Auto Answer switched on from before it became Pro-or-sharing (2026-11-13),
    // or a licence that has since lapsed: it stays paused (isAutoAnswerActive
    // is false) and the overlay asks once, at the start of this meeting, to
    // share or upgrade. Nothing is uploaded unless the user agrees.
    try {
      // Switched on only by a trial that is over, with nothing allowing it: back to off, no prompt.
      this.standDownTrialAutoAnswer('meeting_start');
      // Not for Auto Answer the trial switched on (the trial still runs): after the trial the own-keys card asks instead.
      if (this._autoAnswerEnabled && !SettingsManager.getInstance().get('autoAnswerOnByTrial') && !this.getAutoAnswerAccess().allowed) {
        setTimeout(() => this._broadcastToAllWindows('auto-answer:access-required', { reason: 'meeting_start' }), 1500);
      }
    } catch { /* a prompt, never a blocker */ }
    // A Pro mode switched off, or the résumé the trial's end removed, while
    // nothing was on screen to say so (services/proStandDownNotice.ts): the
    // overlay says it at the start of every meeting until it is closed.
    // Pro back in the meantime (a pack's included): forgotten instead.
    try {
      const { readProStandDownNotice, clearProStandDownNotice } = require('./services/proStandDownNotice') as typeof import('./services/proStandDownNotice');
      const { isProOrTrialActive } = require('./services/proAccess') as typeof import('./services/proAccess');
      const sm = SettingsManager.getInstance();
      const notice = readProStandDownNotice(sm);
      if (notice && isProOrTrialActive()) {
        clearProStandDownNotice(sm);
        // An overlay already holding it takes it down too.
        this._broadcastToAllWindows('pro:stand-down-notice', null);
      } else if (notice) setTimeout(() => this._broadcastToAllWindows('pro:stand-down-notice', notice), 1500);
    } catch { /* a notice, never a blocker */ }
    // Load the Auto Answer decider before the first question, so that decision
    // is not the one waiting on a ~0.5 s model load (no-op when off or absent).
    try { if (this.isAutoAnswerActive()) this.autoAnswerDecider().warmUp(); } catch { /* optional */ }
    // A Pro pack is sold as meeting hours: report this meeting's time, whatever
    // transcribes it (services/packs/PackMeetingClock.ts). No-op without a
    // Natively API key, and one request per meeting for a key that is not a pack.
    try { this.packMeetingClock().meetingStarted(); } catch (e) { console.warn('[Main] pack clock not started:', (e as Error)?.message); }
    // The user's name as a transcription hint, before any STT connects (sttContextTerms.ts).
    try { setSttContextTerms(nameTerms(this.currentUserName())); } catch { /* a hint, never a blocker */ }
    // The user's dictionary (Settings > Audio) beside it, for every provider with a vocabulary input.
    try { setSttDictionaryTerms(getUserDictionary()); } catch { /* a hint, never a blocker */ }
    // The transcript goes to disk as it grows, so a quit or crash mid-meeting
    // is recovered at the next launch (services/meeting/LiveMeetingJournal.ts).
    let liveMeetingId: string | null = null;
    try { liveMeetingId = this.intelligenceManager.beginLiveMeeting(undefined, { surface: this.meetingSurface, resume: resumeBase }); } catch (e) { console.warn('[Main] live meeting journal unavailable:', (e as Error)?.message); }
    // Salary offers and the tone of the last call stay with that call; a resumed one keeps its own.
    try { this.knowledgeOrchestrator?.beginMeeting?.(liveMeetingId); } catch { /* coaching never blocks a meeting */ }
    // The notes window's page belongs to this meeting now; someone who keeps
    // the window open gets it back, without it taking focus. A resume keeps
    // the meeting's notes on the page.
    try {
      this.liveNotes.meetingStarted(resumeBase ? { meetingId: resumeBase.meetingId, text: resumeBase.userNotes ?? '' } : undefined);
      this.notesWindowHelper.reopenForMeeting(startPlan.openNotes);
    } catch (e) { console.warn('[Main] notes window not reopened:', (e as Error)?.message); }
    this.transcriptionPause.setPaused(false);
    this.audioLevelMeter.reset();
    // Before any capture starts, and with the meeting's id set (beginLiveMeeting above).
    this.meetingAudio.begin({ audioOff: this._ambientChatEnabled });
    this.resourceUsage.meetingStarted();
    this.meetingAutoStop.start({ ambientChat: this._ambientChatEnabled, undetectable: this.isUndetectable });
    // A "meeting detected" offer still up (panel, notification, countdown) is answered.
    try { require('./services/meetingDetection/wireMeetingDetection').getMeetingOffers()?.clear('meeting started'); } catch { /* nothing offered */ }
    // A dictation still recording lets go of the microphone: the meeting owns it now.
    try { require('./services/dictation/wireDictation').cancelDictation(); } catch { /* no dictation */ }
    // Gap recovery for cloud transcription; a local model has no connection to lose.
    try {
      const { CredentialsManager } = require('./services/CredentialsManager');
      const provider = CredentialsManager.getInstance().getSttProvider();
      if (provider !== 'none' && !LOCAL_STT_PROVIDERS.has(provider)) this.sttGap.startMeeting();
      else this.sttGap.endMeeting();
    } catch { /* recovery is extra; the meeting runs without it */ }
    // What it opened on, and whether the notepad is up from the start (a notepad
    // meeting, or the user left it open), for the notepad's demand (2026-11-01).
    try { require('./services/FunnelTelemetry').funnelTelemetry.meetingStarted(this.intelligenceManager.getAnswerCount(), this.meetingSurface, startPlan.openNotes || this.notesWindowHelper.isVisible(), !!resumeBase); } catch { /* analytics never blocks a meeting */ }
    try { updateDiagnosticState({ meeting: true }); } catch { /* diagnostics never block a meeting */ }
    // No AI set up: the free trial starts by itself. Below the funnel line on
    // purpose, so `meeting_started.ai` still says what the meeting began with.
    // Fire and forget: the overlay is told when it starts or cannot.
    try { this.autoStartTrialForMeeting?.(); } catch { /* a trial never blocks a meeting */ }
    this.broadcastMeetingState()
    if (resumeBase) {
      // The saved meeting's title and calendar link: already linked, so no
      // new link and no "last time" lookup (it would find this very meeting).
      this.intelligenceManager.setMeetingMetadata({
        ...resumeMetadata(resumeBase, isDefaultMeetingTitle),
        resumedFrom: resumeBase.meetingId,
        // Retention "never" still holds for the new part (MeetingPersistence.mustNotPersist).
        ...(metadata?.doNotPersist === true ? { doNotPersist: true } : {}),
      });
    } else if (metadata) {
      this.intelligenceManager.setMeetingMetadata(metadata);
      // Which calendar event this is (title, attendees, 1:1 speaker names,
      // follow-up recipients). Decides at once from the cached list; never
      // delays the start. See services/calendar/SessionCalendarLinker.ts.
      linkSessionToCalendar(metadata, () => this.isMeetingActive);
      // "Last time" for a recurring meeting: looked up after the start, never
      // delaying it (services/assist/AssistService.noteMeetingStarted).
      try { getAssistService()?.noteMeetingStarted(metadata, () => this.isMeetingActive && this._meetingGeneration === meetingGeneration); } catch { /* a recap never blocks a start */ }
    }
    // Zoom / Teams read-only signals: who speaks, the meeting ID, mute, a shared screen.
    // A resume's metadata is the session's own (set above), not the start request.
    this.startDesktopCallSpeakers(resumeBase ? null : (metadata ?? null), meetingGeneration);
    // Every meeting gets its own conversation history, whether or not a mode
    // is active (the dynamic-action session id below exists only WITH a mode,
    // and without one every meeting shared one history — 2026-09-24).
    this.intelligenceManager.beginMeetingConversation(`conv_${crypto.randomUUID()}`);

    // Phase 3 — bind dynamic action engine to this meeting + active mode.
    // Action store is per-(sessionId, modeId), so a fresh sessionId here gives
    // us per-meeting isolation. Re-binding on mode switch is handled in the
    // modes:set-active IPC handler.
    let _meetingTelemetrySessionId: string | undefined;
    try {
      const { ModesManager } = require('./services/ModesManager');
      const activeMode = ModesManager.getInstance().getActiveMode();
      if (activeMode) {
        const sessionId = `session_${crypto.randomUUID()}`;
        _meetingTelemetrySessionId = sessionId;
        this.intelligenceManager.setDynamicActionContext({
          sessionId,
          modeId: activeMode.id,
          modeTemplateType: activeMode.templateType,
        });
        this.applyAutoAnswerThresholds(activeMode.templateType);
      } else {
        // No active mode: the registry's no-mode default (meeting bar), not
        // whatever the previous mode left behind (review#10).
        this.applyAutoAnswerThresholds(null);
      }
    } catch (err) {
      // Auxiliary feature — never block meeting start.
      console.warn('[Main] failed to bind dynamic action context at meeting start:', (err as Error)?.message);
    }

    // Phase 6 — meeting_start telemetry (no transcript / no PII).
    try {
      const { telemetryService } = require('./services/telemetry/TelemetryService');
      const { ModesManager } = require('./services/ModesManager');
      const am = ModesManager.getInstance().getActiveMode();
      telemetryService.track({
        name: 'meeting_start',
        sessionId: _meetingTelemetrySessionId,
        modeId: am?.id,
        properties: { modeTemplateType: am?.templateType, hasMetadata: Boolean(metadata) },
      });
    } catch { /* non-fatal */ }

    // The overlay empties its tray on the session-reset below, so the screenshots
    // go too: Code hint and Brainstorm read this queue when nothing is attached,
    // and sent the last meeting's screens with this meeting's question.
    try { this.clearQueues(); } catch (e) { console.warn('[Main] screenshots of the last meeting not cleared:', (e as Error)?.message); }

    // Emit session reset to clear UI state immediately. A resume hands the
    // overlay the saved meeting's answers, so its chat carries on where it
    // stopped (meetingResume.resumedChatFrom; renderer src/lib/resumedChat.mjs).
    this.sendToWindow(this.getWindowHelper().getOverlayWindow(), 'session-reset', resumeBase ? { resumedChat: resumedChatFrom(resumeBase.usage) } : undefined);
    this.sendToWindow(this.getWindowHelper().getLauncherWindow(), 'session-reset');

    // LOCAL-MODEL WARMUP: a local Ollama model is loaded now (8-12s for a 7-9B
    // model), DURING the meeting-start / audio-init window instead of on the user's
    // first live question — where it would otherwise blow the first-token deadline
    // and surface the canned fallback — and held until the meeting ends. A cloud
    // model is asked nothing. Never blocks start.
    try {
      void this.processingHelper.getLLMHelper()?.meetingStarted();
    } catch { /* non-fatal — warmup must never block meeting start */ }

    // ★ ASYNC AUDIO INIT: Return INSTANTLY so the IPC response goes back
    // to the renderer immediately, allowing the UI to switch to overlay
    // without waiting for SCK/audio initialization (which takes 5-7 seconds).
    const audioInitController = new AbortController();
    this._audioInitController = audioInitController;
    const audioInitSignal = audioInitController.signal;
    this._audioInitPromise = (async () => {
      const isCurrentMeeting = () => this.isMeetingActive && this._meetingGeneration === meetingGeneration && !audioInitSignal.aborted;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      let systemCaptureOwnedByInit = this.systemAudioCapture;
      let microphoneCaptureOwnedByInit = this.microphoneCapture;
      let systemSttOwnedByInit = this.googleSTT;
      let userSttOwnedByInit = this.googleSTT_User;
      let ragManagerOwnedByInit = this.ragManager;
      let systemSttStartedByInit = false;
      let userSttStartedByInit = false;
      let liveIndexingStartedByInit = false;
      const abortStaleAudioInit = () => {
        if (this.systemAudioCapture === systemCaptureOwnedByInit) {
          (this.systemAudioCapture as any)?.__disarmStuckWatchdog?.();
          this.systemAudioCapture?.destroy();
          this.systemAudioCapture = null;
        }
        if (this.microphoneCapture === microphoneCaptureOwnedByInit) {
          (this.microphoneCapture as any)?.__disarmStuckWatchdog?.();
          this.microphoneCapture?.destroy();
          this.microphoneCapture = null;
        }
        if (systemSttStartedByInit) {
          if (this.googleSTT === systemSttOwnedByInit) this.googleSTT?.stop();
        }
        if (userSttStartedByInit) {
          if (this.googleSTT_User === userSttOwnedByInit) this.googleSTT_User?.stop();
        }
        if (liveIndexingStartedByInit) {
          if (this.ragManager === ragManagerOwnedByInit) this.ragManager?.stopLiveIndexing?.();
        }
      };

      if (!isCurrentMeeting()) {
        console.warn('[Main] Meeting was cancelled before audio pipeline could start — aborting init.');
        return;
      }
      try {
        // Ambient AI Chat (Settings > General): audio capture is the ONLY
        // thing this setting changes. Everything else about a meeting —
        // window, persistence, RAG, quick actions — proceeds identically;
        // skipping reconfigureAudio()/setupSystemAudioPipeline() here just
        // means systemAudioCapture/microphoneCapture/googleSTT/googleSTT_User
        // stay whatever they already were (null on a clean boot or after a
        // prior meeting's teardown), so the start() calls below are already
        // safe no-ops via `?.` — no other code path needs to know about this.
        if (this._ambientChatEnabled) {
          // Loud, unambiguous marker. On 2026-07-30 this flag flipped on and
          // every meeting for the next five hours persisted with an empty
          // transcript and a skeleton summary — 15 meetings of silent data
          // loss that read as "meeting notes are broken". If capture is
          // intentionally off, the log should say so at the exact moment a
          // meeting starts without it.
          console.warn('[Main] Meeting starting WITHOUT audio capture — Ambient AI Chat is ON (Settings > General). Transcript, summary and usage will be empty for this meeting.');
        }
        this.setMeetingWithoutAudio(this._ambientChatEnabled);
        if (!this._ambientChatEnabled) {
          // A key saved since these providers were built (trial → bought key
          // keeps the provider, so nothing rebuilt them) would leave them
          // dialling with the old credentials: drop them before any stream opens.
          this.dropStaleSttProviders('Meeting start');
          systemSttOwnedByInit = this.googleSTT;
          userSttOwnedByInit = this.googleSTT_User;
          // Voice labels follow Settings › Audio as it is NOW, not as it was
          // when these (reused) providers were built (applyVoiceLabels). FIRST,
          // before anything below can start a stream: the meeting is already
          // active, so reconfigureAudio() starts the channels itself, and a
          // label change on a live stream restarts it and can lose the
          // meeting's opening words. A provider that does not exist yet gets
          // the setting when it is built.
          this.applyVoiceLabels(this.googleSTT, 'interviewer');
          this.applyVoiceLabels(this.googleSTT_User, 'user');

          // Check for audio configuration preference
          if (metadata?.audio) {
            // Follow the meeting app's microphone when the setting is on and no device is pinned (no-op otherwise).
            const followedInput = await this.followedInputDeviceId(metadata.audio.inputDeviceId);
            const connectedOutput = await this.connectedOutputDeviceId(metadata.audio.outputDeviceId);
            if (!isCurrentMeeting()) {
              abortStaleAudioInit();
              return;
            }
            await this.reconfigureAudio(followedInput, connectedOutput);
            if (!isCurrentMeeting()) {
              abortStaleAudioInit();
              return;
            }
            systemCaptureOwnedByInit = this.systemAudioCapture;
            microphoneCaptureOwnedByInit = this.microphoneCapture;
            systemSttOwnedByInit = this.googleSTT;
            userSttOwnedByInit = this.googleSTT_User;
            ragManagerOwnedByInit = this.ragManager;
          }

          // LAZY INIT: Ensure pipeline is ready (if not reconfigured above)
          await this.setupSystemAudioPipeline();
          if (!isCurrentMeeting()) {
            abortStaleAudioInit();
            return;
          }
          systemCaptureOwnedByInit = this.systemAudioCapture;
          microphoneCaptureOwnedByInit = this.microphoneCapture;
          systemSttOwnedByInit = this.googleSTT;
          userSttOwnedByInit = this.googleSTT_User;
          ragManagerOwnedByInit = this.ragManager;

          // Per-channel isolated start (F-105) — mic first for the HAL
          // ordering invariant; a mic failure no longer prevents the system
          // channel, live indexing, or the route watcher from starting.
          const channelsStarted = this.startCaptureChannels('startMeeting');
          userSttStartedByInit = channelsStarted.mic;
          systemSttStartedByInit = channelsStarted.system;
        } else {
          console.log('[Main] Ambient AI Chat enabled — skipping mic/system audio capture and STT for this session.');
        }

        // Start JIT RAG live indexing
        if (this.ragManager) {
          this.ragManager.startLiveIndexing('live-meeting-current');
          liveIndexingStartedByInit = true;
        }

        if (!isCurrentMeeting()) {
          abortStaleAudioInit();
          return;
        }

        // Watch for default-output route changes so the CoreAudio Tap follows
        // the user when they swap output devices mid-meeting (AirPods plug,
        // headphones, virtual cable). No-op if the user picked a specific
        // output or if the native binary lacks the getDefaultOutputDeviceId
        // export.
        this.startDefaultOutputWatcher();
        this.startSckReprobeWatcher();
        this.startDefaultInputWatcher();
        this.startOutputRouteMismatchWatcher();

        if (this._verboseLogging) {
          const requestedInput = metadata?.audio?.inputDeviceId || 'default';
          const requestedOutput = metadata?.audio?.outputDeviceId || 'default';
          const backend = requestedOutput === 'sck' ? 'sck' : 'coreaudio';
          const sysRate = this.systemAudioCapture?.getSampleRate() || 48000;
          const micRate = this.microphoneCapture?.getSampleRate() || 48000;
          console.log(`[Main][debug] Audio pipeline: input=${requestedInput} output=${requestedOutput} backend=${backend} sysRate=${sysRate}Hz micRate=${micRate}Hz`);
        }
        console.log('[Main] Audio pipeline started successfully.');
      } catch (err) {
        // An endMeeting()-driven abort (or a generation change) is expected — it is
        // NOT a real audio failure, so we must not surface a "pipeline failed" banner
        // for a Stop the user initiated themselves.
        const isAbort = (err as Error)?.message === 'audio_init_aborted' || !isCurrentMeeting();
        if (!isAbort) {
          console.error('[Main] Error initializing audio pipeline:', err);
          // Notify UI so user knows microphone/audio failed to start
          this.broadcast('meeting-audio-error', (err as Error).message || 'Audio pipeline failed to start');
        } else {
          abortStaleAudioInit();
        }
      } finally {
        if (this._meetingGeneration === meetingGeneration) this._audioInitPromise = null;
        if (this._audioInitController === audioInitController) {
          this._audioInitController = null;
        }
      }
    })(); // Defer to next event loop tick — ensures IPC response reaches renderer before audio init
  }

  /**
   * Public meeting-stop entry point. Same rationale as startMeeting(): all
   * requests are serialized through the transition queue. The existing
   * `_endMeetingInFlight` guard below is retained — it protects the
   * synchronous teardown block specifically, which the queue does not replace.
   */
  /**
   * @param opts.quiet the silence auto-stop while Undetectable is on
   *   (wireMeetingAutoStop.ts): the meeting ends as on Stop, but the launcher is
   *   entered hidden, so nothing appears unprompted; the Show/Hide shortcut or
   *   opening the app brings it back.
   * @param opts.windowless all windows were ended from outside
   *   (utils/windowlessMeeting.ts): the launcher is empty, so it stays hidden
   *   until the app is opened again, which loads it.
   */
  public endMeeting(opts?: { quiet?: boolean; windowless?: boolean }): Promise<void> {
    return this._meetingLifecycle.stop(() => this.endMeetingTransition(opts));
  }

  /**
   * The Zoom / Teams desktop call, read from the app's window while the
   * meeting runs (services/meetingDetection/desktopCallSpeakers.ts). Read-only:
   * nothing here presses, opens, types or focuses anything in the other app.
   * Each read gives:
   *   - who speaks, so the saved transcript names the other side's lines (the
   *     same roster the Meet page fills; used at save only with "Speaker
   *     labels" on). The session takes the call's key when no tab gave one.
   *   - the meeting ID when the window shows it: listed as a live meeting, so
   *     calendar linking picks the right one of overlapping events;
   *   - the user's own name there, for "Me" when the calendar gives none;
   *   - whether the user is muted ("Follow the meeting app's mute");
   *   - whether someone else is sharing a screen ("Snapshot shared screens").
   * macOS reads need the Accessibility permission, never asked for here.
   */
  private startDesktopCallSpeakers(metadata: any, generation: number): void {
    this.desktopCallSpeakers?.stop();
    this.desktopCallSpeakers = null;
    this.screenShareContext?.stop();
    this.screenShareContext = null;
    liveMeetings.set(DESKTOP_CALL_LIVE_SOURCE, null);
    const settings = SettingsManager.getInstance();
    meetingMuteSync.setEnabled(settings.get('followMeetingMute') ?? true);
    meetingMuteSync.setMeetingActive(true);
    if (this._ambientChatEnabled) return;
    const current = () => generation === this._meetingGeneration && this.isMeetingActive;
    // The session's metadata, made on first use: a meeting started without any
    // (the "Start Natively?" notification passes none) still keeps what the
    // window shows and the shared screens in its saved notes.
    const liveMeta = (): any => {
      if (metadata && typeof metadata === 'object') return metadata;
      const existing = this.intelligenceManager.liveMeetingMetadata();
      if (existing && typeof existing === 'object') return (metadata = existing);
      metadata = {};
      this.intelligenceManager.setMeetingMetadata(metadata);
      return metadata;
    };
    try {
      const userData = app.getPath('userData');
      clearScreenShareFrames(userData);
      this.screenShareContext = new ScreenShareContext({
        // Off while Undetectable is on: automatic capture can bring up the OS's
        // own capture notices (macOS's recording prompts, a capture border on
        // Windows), which Undetectable must never risk.
        enabled: () => SettingsManager.getInstance().get('screenShareSnapshots') === true && !nativePromptsBlocked(() => this.isUndetectable),
        capture: (title) => captureShareFrame(title, userData),
        describe: async (imagePath, hint) => {
          const { transcribeScreenForMemory } = require('./services/screen/screenTranscription');
          // Automatic frames stay off the user's Codex / Antigravity quota.
          return transcribeScreenForMemory([imagePath], hint, { allowOAuthRecord: false });
        },
        remove: (file) => fs.rm(file, { force: true }, () => {}),
        onEntries: (entries) => {
          if (current()) liveMeta().sharedScreens = entries;
        },
      });
    } catch (e: any) {
      console.warn('[Main] shared-screen snapshots unavailable:', e?.message);
    }
    let muteSource: MuteSource | null = null;
    const onFacts = (report: DesktopCallReport | null) => {
      if (!current()) return;
      if (report && (report.selfName || report.meetingKey || report.participantCount !== null)) {
        const meta = liveMeta();
        if (report.selfName) meta.callSelfName = report.selfName;
        if (report.meetingKey) meta.callMeetingKey = report.meetingKey;
        if (report.participantCount !== null) meta.callParticipantCount = report.participantCount;
      }
      // The app's own recording indicator, saved with the meeting (read-only).
      if (report && report.recording !== null) liveMeta().callRecording = report.recording;
      // The meeting the window names, as a live meeting: SessionCalendarLinker
      // links the event whose link is this one, whatever else overlaps it.
      liveMeetings.set(DESKTOP_CALL_LIVE_SOURCE, report?.meetingKey ? [{
        key: report.meetingKey,
        provider: report.app,
        via: 'app',
        title: report.app === 'zoom' ? 'Zoom' : 'Microsoft Teams',
        audible: true,
        seenAt: report.at,
        rosterKey: report.rosterKey,
      }] : null);
      if (report) {
        muteSource = report.app === 'zoom' ? 'zoom-app' : 'teams-app';
        meetingMuteSync.report(muteSource, report.selfMuted);
      } else if (muteSource) {
        meetingMuteSync.clear(muteSource);
      }
      this.screenShareContext?.update(report ? { app: report.app, share: report.share, at: report.at } : null);
    };
    try {
      const native = withSharedMicUsers(loadNativeModule() as any, sharedMicUsers);
      const dumpDir = process.env.NATIVELY_DUMP_CALL_TREE === '1' && !app.isPackaged
        ? path.join(app.getPath('userData'), 'call-tree-dumps')
        : null;
      const speakers = new DesktopCallSpeakers({
        platform: process.platform,
        native,
        self: { pid: process.pid, execPath: process.execPath },
        selfNames: () => {
          const name = this.currentUserName();
          return name ? [name] : [];
        },
        onCall: (key) => {
          if (!current()) return;
          const meta = liveMeta();
          if (!meta.callKey) meta.callKey = key;
        },
        onFacts,
        // Development only: records the trees a real call produces, to pin as
        // test fixtures (they hold participants' names; never in a packaged build).
        dump: dumpDir
          ? (appName, platform, tree) => {
              fs.mkdirSync(dumpDir, { recursive: true });
              fs.writeFileSync(path.join(dumpDir, `${appName}-${platform}-${Date.now()}.json`), JSON.stringify(tree, null, 1));
            }
          : undefined,
      });
      speakers.start();
      this.desktopCallSpeakers = speakers;
    } catch (e: any) {
      console.warn('[Main] desktop call reading unavailable:', e?.message);
    }
  }

  /** Stops the desktop call reader and what hangs off it (mute, live meeting, snapshots). */
  private stopDesktopCallSpeakers(): void {
    this.desktopCallSpeakers?.stop();
    this.desktopCallSpeakers = null;
    this.screenShareContext?.stop();
    this.screenShareContext = null;
    liveMeetings.set(DESKTOP_CALL_LIVE_SOURCE, null);
    meetingMuteSync.setMeetingActive(false);
  }

  /**
   * Tells the local speech model preloader that a meeting started or ended.
   * Never lets a fault there reach the meeting: the worst outcome of a missed
   * call is a model that stays loaded, or is loaded again, between meetings.
   * No OS call on either platform.
   */
  private tellSpeechPreloader(event: 'meetingStarted' | 'meetingEnded'): void {
    try {
      const { modelPreloader } = require('./audio/whisper/modelPreloader');
      modelPreloader[event]();
    } catch (e: any) {
      console.warn(`[Main] Speech model preloader ${event} failed:`, e?.message ?? e);
    }
  }

  /**
   * A meeting may start soon: with speech on this computer, its model is loaded
   * again if it was unloaded unused (modelPreloader.meetingLooksNear). Nothing
   * is looked up for a user of an online service. No OS call.
   */
  speechModelMayBeNeeded(why: 'call' | 'focus'): void {
    try {
      if (CredentialsManager.getInstance().getSttProvider() !== 'local-whisper') return;
      const { modelPreloader } = require('./audio/whisper/modelPreloader');
      modelPreloader.meetingLooksNear(why, () => {
        const { isModelCached, localSttWarmupModelId } = require('./audio/whisper/modelManager');
        const { dtype } = require('./audio/whisper/inferenceConfig').resolveInferenceConfig();
        const settings = SettingsManager.getInstance();
        return localSttWarmupModelId((key: string) => settings.get(key as any), (id: string) => isModelCached(id, dtype));
      });
    } catch (e: any) {
      console.warn(`[Main] Speech model (${why}) failed:`, e?.message ?? e);
    }
  }

  private async endMeetingTransition(opts?: { quiet?: boolean; windowless?: boolean }): Promise<void> {
    cancelSessionCalendarLink();
    // No more speaking reports once Stop is pressed; the save closes what was open.
    // The mic is live again (no meeting-app mute outside a meeting).
    this.stopDesktopCallSpeakers();
    // Idempotency guard: a double-click on Stop, or a Stop racing with a
    // global-shortcut reset, can deliver two endMeeting() calls within ms of
    // each other. Without this, both invocations would run the synchronous
    // teardown block (overwriting the in-flight `_pendingTeardown` promise
    // reference, breaking startMeeting()'s await on it, and both `finally`
    // handlers could clear `_isDraining` prematurely — truncating the trailing
    // transcript finals from the first teardown).
    if (this._endMeetingInFlight || (!this.isMeetingActive && this._pendingTeardown)) {
      console.log('[Main] endMeeting() ignored — teardown already in flight.');
      await this._pendingTeardown?.catch((): void => {});
      return;
    }
    this.setMeetingWithoutAudio(false);

    this.cancelAutoAnswer();
    this.autoAnswerUsage.meetingEnded();
    this.meetingAutoStop.end();
    try { require('./services/FunnelTelemetry').funnelTelemetry.meetingEnded(this.intelligenceManager.getAnswerCount()); } catch { /* analytics never blocks a meeting */ }
    try { updateDiagnosticState({ meeting: false }); } catch { /* diagnostics never block a meeting */ }
    // Cover the window between here and `_pendingTeardown` assignment, during which
    // the new in-flight-audio-init await below yields the event loop.
    this._endMeetingInFlight = true;
    console.log('[Main] Ending Meeting...');

    // Phase 6 — meeting_stop telemetry. Emit BEFORE any teardown so a crash
    // in stop logic still records the stop event.
    try {
      const { telemetryService } = require('./services/telemetry/TelemetryService');
      const { ModesManager } = require('./services/ModesManager');
      const am = ModesManager.getInstance().getActiveMode();
      telemetryService.track({
        name: 'meeting_stop',
        modeId: am?.id,
        properties: { modeTemplateType: am?.templateType, ...(opts?.windowless ? { reason: 'windows_ended' } : {}) },
      });
    } catch { /* non-fatal */ }
    // The "Last time" recap goes with the meeting (services/assist).
    try { getAssistService()?.noteMeetingEnded(); } catch { /* nothing showing */ }
    // A paused meeting ends unpaused (the notepad's Pause, transcriptionPause.ts).
    this.transcriptionPause.setPaused(false);

    // Reset Mouse Passthrough so the next meeting overlay starts fresh and focusable
    if (this.overlayMousePassthrough) {
      this.setOverlayMousePassthrough(false);
    }

    // ─── WINDOW SWAP BEFORE STATE BROADCAST ───────────────────────────────
    // Mirror startMeeting()'s ordering: swap the window BEFORE flipping
    // `isMeetingActive` and broadcasting. If the overlay receives
    // `meeting-state-changed:{isActive:false}` while it is still visible, the
    // overlay's React tree may begin unmount/cleanup paths (cancel streams,
    // clear effects) while still painted — combined with a same-instance theme
    // switch, that interleaving produces the half-painted overlay symptom the
    // user can only escape via force-quit. Hide first, then broadcast.
    //
    // Stealth: show the launcher WITHOUT focus while undetectable (same
    // centerAndShowWindow pattern) — the user often stops transcription while
    // the proctored test continues, and an activating show would blur the
    // test page. Normal mode is unchanged (active show + focus).
    //
    // The notepad open at Stop (2026-10-31): its notes are written now, so it
    // stays in front and the launcher waits until it is closed (onClosedByUser).
    //
    // A quiet stop (the silence auto-stop under Undetectable, 2026-12-18): the
    // user did not press Stop, so no window comes up on its own; the launcher
    // is owed until the Show/Hide shortcut asks for it or the app is opened
    // again (macOS 'activate', Windows 'second-instance'). Undetectable has no
    // tray, taskbar button or Dock tile, so without a working shortcut the
    // launcher is shown as before (inactive) rather than leaving nothing to
    // click (the #529 class).
    let quietStop = opts?.quiet === true && this.isUndetectable;
    if (quietStop && !this.windowHelper.canRestoreWithToggleShortcut()) {
      quietStop = false;
      console.log('[Main] Quiet stop: Show/Hide shortcut not registered, showing the launcher (inactive) instead.');
    } else if (quietStop) console.log('[Main] Quiet stop: Undetectable is on, the launcher stays hidden.');
    this.windowHelper.setWindowMode('launcher', this.isUndetectable ? true : undefined, { hidden: quietStop || opts?.windowless === true || this.notesWindowHelper.isVisible() });

    // ─── CLEAR THE OVERLAY TREE WHILE IT IS HIDDEN ─────────────────────────
    // The overlay BrowserWindow is PERSISTENT — created once with show:false
    // and thereafter only hide()/show()'d; its React tree is never unmounted
    // between meetings. The line above just hid it. If we don't clear it now,
    // the previous meeting's messages + expanded width survive into the next
    // meeting and are briefly VISIBLE the instant startMeeting() show()s the
    // window again — then torn down ON SCREEN (chat-list unmount + height
    // recompute + the shellWidth→OS-resize shrink) when the start-side
    // session-reset finally lands a few frames after show(). That on-screen
    // teardown is the "old UI flashes, then a choppy collapse" the user sees.
    //
    // Clearing HERE — after the window is hidden, with a whole meeting of idle
    // time before the next show() — means the overlay's mounted state is
    // already the clean collapsed baseline by the next meeting, so its FIRST
    // visible frame is clean and there is nothing to resize/tear down on
    // screen. The renderer's onSessionReset handler does the full synchronous
    // clear (messages, shellWidth→collapsed, code-expansion refs/timers); the
    // only change is that it now runs while hidden instead of while visible.
    //
    // Safe: the overlay is already hidden above and shows nothing post-stop —
    // trailing transcript finals (_isDraining), meeting save, and the
    // title/summary all run against the DB / other windows, never this tree.
    // The start-side session-reset (in startMeeting) is kept as a safety net
    // for the cold-start / crash-recovery path where endMeeting never ran; on
    // the normal Stop→Start path it is now a no-op (state already clean).
    this.sendToWindow(this.getWindowHelper().getOverlayWindow(), 'session-reset');
    // The overlay drops this meeting's audio warnings as it ends; nothing armed
    // for them may clear a warning in the next one.
    this._captureRecovery.reset();

    // ─── UX STATE FLIP — SYNCHRONOUS ───────────────────────────────────────
    // Now flip the UX-facing meeting flag and broadcast. The launcher's
    // "Meeting ongoing" pill reverts to "Start Natively" immediately;
    // trailing transcript finals are still accepted via `_isDraining`.
    this.isMeetingActive = false;
    // The shared Cohere speech model is kept for a minute, then given back.
    // Told here, while this meeting's channels still have it loaded.
    this.tellSpeechPreloader('meetingEnded');
    this._meetingGeneration++;
    this._isDraining = true;
    this.sttGap.endMeeting();
    // After the meeting's save and summary have had their turn.
    this.scheduleAutoAnswerModelInstall('meeting_ended', 30_000);
    // A model held in the user's Ollama for this meeting: given back in five minutes.
    try { this.processingHelper.getLLMHelper()?.meetingEnded(); } catch { /* never in the way of the end */ }
    try { void this.packMeetingClock().meetingEnded(); } catch (e) { console.warn('[Main] pack clock not stopped:', (e as Error)?.message); }
    this.broadcastMeetingState();

    // ─── ABORT + AWAIT IN-FLIGHT AUDIO INIT (before any capture teardown) ───
    // If startMeeting()'s async audio init is still mid-`setupSystemAudioPipeline()`
    // it can construct/start a FRESH native capture AFTER our stop()/destroy() runs,
    // leaving a dangling CoreAudio/SCK handle — or both the dying and fresh captures
    // grab the HAL property-listener lock at once and freeze the main thread mid-paint.
    // abort() is synchronous (flips audioInitSignal.aborted so the init's
    // isCurrentMeeting() guards short-circuit and it tears down its own captures);
    // the await is INSTANT in the common case (_audioInitPromise is already null once
    // init completed) and only blocks in the narrow cold-start-then-immediate-Stop
    // window — where waiting is exactly what prevents the freeze. The launcher UI
    // already reverted above via broadcastMeetingState(), so perceived responsiveness
    // is unaffected.
    this._audioInitController?.abort();
    try {
      await this._audioInitPromise;
    } catch {
      // The init body may reject with the `audio_init_aborted` sentinel on abort — expected.
    }
    this._audioInitPromise = null;
    // The await (the only yield point before `_pendingTeardown` is assigned) is done;
    // the remaining teardown runs synchronously, so re-entry is no longer possible here
    // and the `_pendingTeardown`-based guard above takes over once it's set.
    this._endMeetingInFlight = false;

    // ─── SYNCHRONOUS: things the user expects "right now" on Stop click ────
    // Disarm the stuck-capture watchdogs BEFORE stop() — stop() flips isRecording
    // and schedules a deferred native teardown, so we cannot rely on the on('stop')
    // listener firing in time to cancel the 12s timer. Without this, a short meeting
    // that captured 0 chunks can fire a false "system-audio-stuck" banner after the
    // user already stopped. clearTimeout(null) is a no-op, so this is always safe.
    (this.systemAudioCapture as any)?.__disarmStuckWatchdog?.();
    (this.microphoneCapture as any)?.__disarmStuckWatchdog?.();

    // ─── CAPTURE TEARDOWN — DESTROY + RECREATE, NOT STOP + REUSE ───────────
    // Snapshot the live capture wrappers, then null the fields SYNCHRONOUSLY.
    // This is the fix for the second-meeting UI freeze: if we leave the
    // wrappers in place, a fast Stop→Start on the SAME device skips the
    // reconfigureAudio destroy+recreate path ("reconfigure skipped — device
    // IDs unchanged") and setupSystemAudioPipeline's `if (!this.microphoneCapture)`
    // guard, so MicrophoneCapture.start() ends up SYNCHRONOUSLY constructing a
    // fresh `new RustMicCapture` on the main thread WHILE the previous meeting's
    // deferred `monitor.stop()` is still releasing the same CoreAudio device —
    // both grab the HAL property-listener lock and deadlock the main thread.
    // Nulling here forces the next meeting down the serialized reconstruction
    // path, and the destroy() promises below are threaded into _pendingTeardown
    // (awaited by the next startMeeting) so the dying native handle is fully
    // released BEFORE any new capture is constructed on the same device.
    //
    // destroy() = disablePreWarm + (deferred) stop + removeAllListeners + null
    // monitor. It returns within ~1ms (the native teardown is on setImmediate);
    // we do NOT await it here — endMeeting still returns instantly.
    this.meetingAudio.capturesClosing();
    const dyingSystemCapture = this.systemAudioCapture;
    const dyingMicrophoneCapture = this.microphoneCapture;
    this.systemAudioCapture = null;
    this.microphoneCapture = null;
    const captureTeardownPromise = Promise.all([
      Promise.resolve(dyingSystemCapture?.destroy()).catch((e) => {
        console.error('[Main] System capture teardown failed:', e);
      }),
      Promise.resolve(dyingMicrophoneCapture?.destroy()).catch((e) => {
        console.error('[Main] Microphone capture teardown failed:', e);
      }),
    ]).then(() => {});

    // Stop the default-output watcher — no point polling CoreAudio while
    // there's no active capture to rebind.
    this.stopDefaultOutputWatcher();
    this.stopSckReprobeWatcher();
    this.stopDefaultInputWatcher();

    // Tell STT to mark the audio stream as ended; trailing finals will arrive
    // over the next ~150ms while we're already returning to the renderer.
    this.googleSTT?.finalize?.();
    this.googleSTT_User?.finalize?.();
    // Natively Pro: the server asks its provider for the last finals now
    // (a sentence spoken just before Stop was otherwise lost whole).
    for (const s of [this.googleSTT, this.googleSTT_User]) if (s instanceof NativelyProSTT) s.finish();
    // A failover stand-in carrying a channel (audio/sttFailover.ts) gets the
    // same: told the audio is over, and waited for (bounded, per provider)
    // before the providers stop and the transcript is saved. Resolves at once
    // when no stand-in runs, so a normal Stop saves as promptly as before.
    const standInDrain = Promise.all([
      this._sttFailover.system?.drain(),
      this._sttFailover.mic?.drain(),
    ]).then((): void => undefined, (): void => undefined);

    // ─── BACKGROUND: STT drain + meeting save + RAG embed ────────────────
    // Note: `isMeetingActive` was already flipped to false synchronously above
    // (so the launcher UI updates instantly). `_isDraining` is true during the
    // 250 ms grace window so the transcript handler keeps accepting trailing
    // finals — without that, the user's last sentence vanishes. We expose the
    // in-flight teardown as `_pendingTeardown` so a fast start→stop→start
    // sequence awaits this completion in startMeeting() before booting a new
    // session on the (still-shared) STT instances.
    const ragManager = this.ragManager;
    this._pendingTeardown = (async () => {
      // CRITICAL ORDERING: await the native capture teardown FIRST, before any
      // of the STT/RAG drain below. startMeeting() awaits this whole
      // _pendingTeardown promise before it constructs/starts a new capture, so
      // resolving captureTeardownPromise inside it guarantees the previous
      // meeting's `monitor.stop()` has released the CoreAudio device before the
      // next meeting opens it — closing the HAL-lock deadlock window. It is
      // awaited up front (not in parallel) so even a slow native release blocks
      // the next start rather than racing it.
      await captureTeardownPromise;
      try {
        // 0. Revert to Default Model. Moved into BG: getDefaultModel() and the
        //    provider list reads touch disk, and the 'model-changed' broadcast
        //    re-renders all open windows — both block the main thread/renderer
        //    during the Stop-click critical path. Doing it here means the
        //    revert lands ~250 ms after Stop, by which point the launcher is
        //    already painted and the overlay is hidden, so the user never
        //    sees a stutter.
        try {
          const { CredentialsManager } = require('./services/CredentialsManager');
          const cm = CredentialsManager.getInstance();
          const defaultModel = cm.getDefaultModel();
          const all = [...(cm.getCurlProviders() || []), ...(cm.getCustomProviders() || [])];
          console.log(`[Main] Reverting model to default: ${defaultModel}`);
          this.processingHelper.getLLMHelper().setModel(defaultModel, all);
          this.sendModelChanged(defaultModel);
        } catch (e) {
          console.error('[Main] Failed to revert model:', e);
        }

        // 1. Grace window for STT trailing finals (Google/Soniox/Deepgram all
        //    reply to finalize() within 100–200ms). 250ms is conservative.
        await new Promise(resolve => setTimeout(resolve, 250));
        // 1a. A REST provider (Groq: ~10 s chunks, issue #698) answers only
        //     after its upload: wait for one in flight or queued, up to 5 s.
        //     So does OpenAI on a custom endpoint or its whisper-1 fallback
        //     (nothing is pending on its live connection).
        //     Natively Pro waits for the server's `finished` (finish() above;
        //     it gives up by itself after NATIVELY_FINISH_WAIT_MS).
        const restStts = [this.googleSTT, this.googleSTT_User].filter((s): s is RestSTT | OpenAIStreamingSTT | NativelyProSTT => s instanceof RestSTT || s instanceof OpenAIStreamingSTT || s instanceof NativelyProSTT);
        for (const deadline = Date.now() + 5_000; Date.now() < deadline && restStts.some((s) => s.hasPendingWork());) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        // 1a'. A local model answers only when its pass has run: seconds
        //     after Stop for the last sentence. Saved before that, the
        //     sentence was lost, and stop() below ended the worker with the
        //     pass in flight (Cohere 2B: the last 12 s spoken, 2026-12-16).
        //     Each channel is waited for while it reports work on its way, up
        //     to its own limit (LocalWhisperSTT.meetingEndWaitMs: 15 s, 30 s
        //     on a shared Cohere worker); no
        //     wait at all when nothing is pending. A new meeting started
        //     meanwhile waits for this teardown, so it can start that much later.
        const localLastWords = await waitForPendingWork(
          [this.googleSTT, this.googleSTT_User].flatMap((s) => {
            const limitMs = (s as { meetingEndWaitMs?: unknown } | null)?.meetingEndWaitMs;
            return s && typeof limitMs === 'number' ? [{ stt: s, limitMs }] : [];
          }),
        );
        if (localLastWords.timedOut) {
          console.warn(`[Main] The local model had not finished the last sentence after ${localLastWords.waitedMs} ms; the meeting is saved without it`);
        } else if (localLastWords.waitedMs > 0) {
          console.log(`[Main] Waited ${localLastWords.waitedMs} ms for the local model's last sentence`);
        }
        // 1b. A stand-in's last words (no wait when none was running).
        await standInDrain;

        // 2. Tear down STT sockets now that finals have arrived.
        this.googleSTT?.stop();
        this.googleSTT_User?.stop();

        // 2b. What the meeting heard (audio/meetingAudio.ts): after the last
        //     lines, before stopMeeting() lets go of the meeting's id. The
        //     captures are closed, so reading the speaker's name costs no audio.
        //     Two seconds at most: the meeting is saved after it.
        if (dyingSystemCapture) {
          const outputs = await Promise.race([AudioDevices.list('output'), new Promise<undefined>((r) => { setTimeout(r, 2000); })]);
          if (outputs) this.noteSpeakerDevice(dyingSystemCapture, outputs);
        }
        this.meetingAudio.end();
        this.resourceUsage.meetingEnded();

        // 3. Snapshot transcript + persist placeholder + queue title/summary LLM.
        //    intelligenceManager.stopMeeting itself runs LLM in background.
        const stopResult = await this.intelligenceManager.stopMeeting();
        const meetingId = stopResult?.meetingId ?? null;
        // The notes window says its notes are going into the meeting notes.
        try { this.liveNotes.meetingEnded(meetingId); } catch { /* the window keeps its text */ }
        // The first-run guide's step 5 opens exactly this meeting (services/firstRunGuideStore.ts).
        try { applyGuideEvent({ type: 'meeting_saved', meetingId }); } catch (e) { console.warn('[Main] guide not told about the saved meeting:', (e as Error)?.message); }

        // 5. RAG cleanup — same logic as before, just inside the BG IIFE.
        if (meetingId) {
          if (ragManager) {
            await ragManager.stopLiveIndexing();
            console.log('[Main] Live RAG indexing stopped.');
          }
          // Zero-eligible sessions (manual chat only — deep-run 2 issue 11)
          // skip RAG entirely: the transcript re-read below has no provenance
          // columns, so chat/assistant text would be chunked and embedded as
          // meeting content.
          if ((stopResult?.memoryEligibleCount ?? 1) > 0) {
            await this.processCompletedMeetingForRAG(meetingId);
          } else {
            console.log('[Main] No memory-eligible transcript — skipping meeting RAG processing.');
          }
          if (ragManager && !this.isMeetingActive) {
            ragManager.deleteMeetingData('live-meeting-current');
            console.log('[Main] JIT RAG provisional chunks cleaned up.');
          } else if (this.isMeetingActive) {
            console.log('[Main] New meeting started during cleanup — skipping live-meeting-current deletion.');
          }
        } else {
          if (ragManager) {
            await ragManager.stopLiveIndexing().catch((): void => {});
            if (!this.isMeetingActive) ragManager.deleteMeetingData('live-meeting-current');
          }
        }
      } catch (err) {
        console.error('[Main] Background meeting teardown failed:', err);
      } finally {
        // Sends nothing when it was sent above.
        this.meetingAudio.end();
        this.resourceUsage.meetingEnded();
        // stopMeeting does this; here for a teardown that failed before it.
        try { require('./services/telemetry/TelemetryService').telemetryService.setMeetingId(null); } catch { /* diagnostics only */ }
        this._isDraining = false;
        this.clearTranscriptThrottle();
      }
    })();
    // endMeeting returns NOW — the IPC handler resolves and the renderer's
    // "Stop" button transitions instantly. Total endMeeting wall-clock time
    // is now bounded by the synchronous block above (~1–5ms typical).
  }

  private async processCompletedMeetingForRAG(meetingId: string): Promise<void> {
    if (!this.ragManager) return;

    // In-flight guard: rapid teardown paths (recovery retry + normal completion,
    // or back-to-back endMeeting calls) can enqueue the same meeting twice
    // before the first completes. Each invocation re-reads the transcript,
    // re-chunks, and re-queues embeddings — duplicating ~100ms-2s of work and
    // racing the SQLite INSERT-OR-IGNORE. Short-circuit if already in flight.
    if (this._ragProcessingInFlight.has(meetingId)) {
      console.log(`[AppState] RAG processing for ${meetingId} already in flight — skipping duplicate.`);
      return;
    }
    this._ragProcessingInFlight.add(meetingId);

    try {
      // Use the explicit meetingId passed from endMeeting() — deterministic, never
      // picks up a concurrently started meeting the way getRecentMeetings(1) could.
      const meeting = DatabaseManager.getInstance().getMeetingDetails(meetingId);
      if (!meeting || !meeting.transcript || meeting.transcript.length === 0) return;

      // Convert transcript to RAG format — speech only. The saved rows now
      // carry each line's origin, so typed chat and the assistant's answers no
      // longer get chunked and embedded as meeting content in a session that
      // also has speech (the zero-eligible skip above only covered chat-only
      // sessions). Filtered BEFORE preprocessing, which merges consecutive
      // lines by speaker and would fuse a typed line into a spoken one.
      const segments = meeting.transcript.filter(isSpokenSavedLine).map(t => ({
        speaker: t.speaker,
        text: t.text,
        timestamp: t.timestamp
      }));
      if (segments.length === 0) return;

      // The summary, if the notes already exist. They usually do not: this
      // runs as soon as the meeting ends, while the notes are still being
      // written. The summary is indexed by the notes-saved listener instead
      // (see setMeetingNotesSavedListener where the RAG manager is created).
      const summary = buildSummaryTextForSearch(meeting.detailedSummary, meeting.summary) || undefined;

      const result = await this.ragManager.processMeeting(meeting.id, segments, summary);
      console.log(`[AppState] RAG processed meeting ${meeting.id}: ${result.chunkCount} chunks`);

    } catch (error) {
      console.error('[AppState] Failed to process meeting for RAG:', error);
    } finally {
      this._ragProcessingInFlight.delete(meetingId);
    }
  }

  private setupIntelligenceEvents(): void {
    // Where answers go: the OVERLAY, in every window mode (2026-11-06). Only the
    // overlay's interface (NativelyInterface) listens on any channel below.
    // They followed getMainWindow(), which is the launcher whenever the window
    // mode is 'launcher' — so a What to answer pressed then (from the phone,
    // or the overlay's own key handler) showed "Thinking" in the overlay and
    // the answer went to the launcher, which drops it: the card never filled.
    // A meeting's start resets the overlay (session-reset), so an answer left
    // in it while it was hidden never carries into the next meeting.
    const answerWindow = (): BrowserWindow | null => {
      const overlay = this.windowHelper.getOverlayWindow();
      return overlay && !overlay.isDestroyed() ? overlay : this.getMainWindow();
    }

    // Sprint 9: time-batched IPC token sends.
    //
    // Each LLM streaming token previously fired one webContents.send → one
    // structured-clone serialization → one IPC message. For a 400-token
    // answer at 100 tok/s that's 400 IPC messages over 4 seconds. With
    // Groq at 200+ tok/s the rate gets uncomfortable.
    //
    // Coalesce per-tick: a token arriving in the current libuv iteration
    // adds to a per-kind buffer. The first add schedules a setImmediate
    // flush that drains all buffers in one webContents.send per kind
    // (carrying an items array). Net: ~3-5× fewer IPC messages on hot
    // streams with no perceptible latency cost (sub-frame).
    //
    // The old per-token channels (intelligence-suggested-answer-token, etc.)
    // are NO LONGER USED for these 5 streams. The single
    // 'intelligence-token-batch' channel replaces them. The old channel
    // names + preload bridges are kept (defense-in-depth, no callers).
    type BatchKind = 'suggested_answer' | 'refined_answer' | 'recap' | 'clarify' | 'follow_up_questions';
    const tokenBatches = new Map<BatchKind, any[]>();
    let batchFlushScheduled = false;
    // The queued flush must be CANCELLABLE, and a manual flush must re-open the
    // gate. Without the handle, a token that arrives between a final-answer
    // handler's flushBatchesNow() and its own send is swallowed by the stale
    // immediate: queueBatch calls scheduleBatchFlush, which early-returns
    // because batchFlushScheduled is still true, and the already-queued
    // immediate then delivers that token AFTER the final answer. That is exactly
    // the "(…, final answer, trailing tokens)" ordering the comment below this
    // block says must never reach the renderer — it clobbers the just-finalized
    // bubble.
    let pendingFlushHandle: NodeJS.Immediate | null = null;
    const flushBatchesNow = () => {
      if (pendingFlushHandle) {
        clearImmediate(pendingFlushHandle);
        pendingFlushHandle = null;
      }
      // Reset here, not only in the immediate's callback: a manual flush has
      // done the work the queued one was going to do, so the next queueBatch
      // must be able to arm a fresh immediate rather than be dropped.
      batchFlushScheduled = false;
      const win = answerWindow();
      if (!win) { tokenBatches.clear(); return; }
      for (const [kind, items] of tokenBatches.entries()) {
        if (items.length > 0) {
          this.sendToWindow(win, 'intelligence-token-batch', { kind, items });
        }
      }
      tokenBatches.clear();
    };
    const scheduleBatchFlush = () => {
      if (batchFlushScheduled) return;
      batchFlushScheduled = true;
      pendingFlushHandle = setImmediate(() => {
        pendingFlushHandle = null;
        batchFlushScheduled = false;
        flushBatchesNow();
      });
    };
    const queueBatch = (kind: BatchKind, item: any) => {
      let arr = tokenBatches.get(kind);
      if (!arr) { arr = []; tokenBatches.set(kind, arr); }
      arr.push(item);
      scheduleBatchFlush();
    };
    // ORDER: every final-answer handler must call this BEFORE its own send so
    // the renderer sees (..., last tokens, final answer) and not (..., final
    // answer, trailing tokens) — the latter would clobber the just-finalized
    // row with appended text from a pending setImmediate batch.
    const flushBatchesBeforeFinal = flushBatchesNow;

    // The paired phone gets every answer the overlay gets, streamed as it is
    // written: Auto Answer, the buttons, coaching cards, corrected code.
    // Before, only the button IPC handlers published, once finished.
    wireLiveAnswersToPhone(this.intelligenceManager, () => PhoneMirrorService.getInstance())

    // Forward intelligence events to renderer
    this.intelligenceManager.on('assist_update', (insight: string) => {
      // Send to both if both exist, though mostly overlay needs it
      const helper = this.getWindowHelper();
      this.sendToWindow(helper.getLauncherWindow(), 'intelligence-assist-update', { insight });
      this.sendToWindow(helper.getOverlayWindow(), 'intelligence-assist-update', { insight });
    })

    // Phase 3 — Cluely-style dynamic action card. Forward to all open windows
    // (launcher + overlay) so whichever surface the user has up shows the card.
    this.intelligenceManager.on('dynamic_action_emitted', (action: any) => {
      const helper = this.getWindowHelper();
      this.sendToWindow(helper.getLauncherWindow(), 'intelligence-dynamic-action', { action });
      this.sendToWindow(helper.getOverlayWindow(), 'intelligence-dynamic-action', { action });
      // Phase 6 — telemetry: log detection (sanitized: NO transcript text, NO
      // evidence body — only ids, type, mode, confidence). The TelemetryService
      // sanitizer also strips transcript-shaped fields defensively.
      try {
        const { telemetryService } = require('./services/telemetry/TelemetryService');
        telemetryService.track({
          name: 'dynamic_action_detected',
          sessionId: action?.sessionId,
          modeId: action?.modeId,
          properties: {
            actionId: action?.id,
            actionType: action?.type,
            modeTemplateType: action?.modeTemplateType,
            confidence: action?.confidence,
            priority: action?.priority,
          },
        });
      } catch { /* non-fatal */ }
    })

    this.intelligenceManager.on('suggested_answer', (answer: string, question: string, confidence: number, generationId?: number, sourceLabel?: string, stopReason?: string) => {
      // Phase 4 defense-in-depth (forensic-report §6b): forward the optional
      // generationId the engine emits. Id-less emits (legacy answerLLM path,
      // code-hint, brainstorm) continue to ship without it — the renderer
      // treats them as always-accepted, same as id-less token batches today.
      // Campaign-3 (fix/answer-policy-engine, 2026-07-19, founder §2.6):
      // forward the optional sourceLabel the engine computes from the
      // TurnPlan. Falls back to 'General knowledge' for legacy emitters
      // (fallback paths, code-hint, brainstorm) that don't compute it.
      flushBatchesBeforeFinal();
      this.autoAnswerUsage.answerShown();
      this.funnelAutoAnswerShown();
      const win = answerWindow()
      // emittedAt (2026-07-31): WTA supersession is generation-relative only —
      // a slow generation stays "current" through any number of manual turns
      // and mode switches, so a minutes-old answer appeared with no marker of
      // what it answered (the live "late CGPA answer" report). The renderer
      // uses this stamp to drop or visibly label stale finals.
      this.sendToWindow(win, 'intelligence-suggested-answer', { answer, question, confidence, generationId, sourceLabel: sourceLabel ?? 'General knowledge', emittedAt: Date.now(), ...(stopReason ? { stopReason } : {}) })

    })

    this.intelligenceManager.on('suggested_answer_token', (token: string, question: string, confidence: number, generationId?: number) => {
      // Sprint 9: batch instead of per-token webContents.send.
      // generationId (audit finding #3): carried per-item so the renderer can
      // drop a batch belonging to a superseded live answer. Undefined for the
      // other live streams (code hint / brainstorm) — id-less items are accepted.
      queueBatch('suggested_answer', { token, question, confidence, generationId });
      this.autoAnswerUsage.answerShown();
      this.funnelAutoAnswerShown();
    })

    // Orphaned-scaffold fix: a what-to-answer stream that already showed a
    // coding scaffold ended with no final answer (superseded/declined/errored).
    // Tell the renderer to drop the open scaffold row. Flush pending token
    // batches first so a late scaffold batch can't re-mount the row afterwards.
    // The generation id rides along so the overlay ignores a late discard from
    // a replaced run instead of clearing the newer answer (F-CTX-09, 2026-11-13).
    this.intelligenceManager.on('suggested_answer_discard', (reason: string, generationId?: number, byAutoAnswer?: boolean) => {
      this.autoAnswerUsage.stopAwaitingAnswer();
      try { require('./services/FunnelTelemetry').funnelTelemetry.autoAnswerDiscarded(); } catch { /* analytics never blocks an answer */ }
      flushBatchesBeforeFinal();
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-suggested-answer-discard', { reason, ...(typeof generationId === 'number' ? { generationId } : {}), ...(byAutoAnswer ? { byAutoAnswer } : {}) })
    })

    // Verified code execution (background): a ✓ badge when the shown code passed
    // its executed test cases, and a NEW corrected message when it failed and a
    // re-verified fix was produced. Both arrive AFTER the answer was shown.
    this.intelligenceManager.on('code_verified', (info: { question: string; passed: number; total: number; language: string; generationId: number }) => {
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-code-verified', info)
    })
    this.intelligenceManager.on('code_correction', (info: { question: string; answer: string; note: string; reVerified: boolean; generationId: number }) => {
      flushBatchesBeforeFinal();
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-code-correction', info)
    })

    // Sprint 7: dedicated negotiation-coaching channel. Engine emits this
    // INSTEAD of suggested_answer / suggested_answer_token when it detects
    // the coaching sentinel, so the renderer no longer needs JSON.parse-
    // every-token detection.
    this.intelligenceManager.on('negotiation_coaching', (payload: unknown) => {
      // Sprint 9: flush any pending batched tokens first so the renderer
      // sees them before the coaching card swap.
      flushBatchesBeforeFinal();
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-negotiation-coaching', { payload })
    })

    this.intelligenceManager.on('refined_answer_token', (token: string, intent: string) => {
      // Sprint 9: batch.
      queueBatch('refined_answer', { token, intent });
    })

    this.intelligenceManager.on('refined_answer', (answer: string, intent: string) => {
      flushBatchesBeforeFinal();
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-refined-answer', { answer, intent })

    })

    this.intelligenceManager.on('recap', (summary: string) => {
      flushBatchesBeforeFinal();
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-recap', { summary })
    })

    this.intelligenceManager.on('recap_token', (token: string) => {
      // Sprint 9: batch.
      queueBatch('recap', { token });
    })

    this.intelligenceManager.on('clarify', (clarification: string) => {
      flushBatchesBeforeFinal();
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-clarify', { clarification })
    })

    this.intelligenceManager.on('clarify_token', (token: string) => {
      // Sprint 9: batch.
      queueBatch('clarify', { token });
    })

    this.intelligenceManager.on('follow_up_questions_update', (questions: string) => {
      flushBatchesBeforeFinal();
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-follow-up-questions-update', { questions })
    })

    this.intelligenceManager.on('follow_up_questions_token', (token: string) => {
      // Sprint 9: batch.
      queueBatch('follow_up_questions', { token });
    })

    // The live helpers (What did I miss?, Define, Sound smart) are shown in
    // the row of the action they read like: Recap's card or Clarify's line
    // (llm/liveHelpers.ts liveHelperDisplayKind). Same batching, same finals.
    this.intelligenceManager.on('live_helper_token', (token: string, action: LiveHelperAction) => {
      queueBatch(liveHelperDisplayKind(action), { token });
    })

    this.intelligenceManager.on('live_helper', (text: string, action: LiveHelperAction) => {
      flushBatchesBeforeFinal();
      const win = answerWindow()
      if (liveHelperDisplayKind(action) === 'clarify') this.sendToWindow(win, 'intelligence-clarify', { clarification: text })
      else this.sendToWindow(win, 'intelligence-recap', { summary: text })
    })

    // The user's own buttons (llm/customButtons.ts) are shown in Recap's card,
    // like Define and What did I miss?.
    this.intelligenceManager.on('custom_button_token', (token: string) => {
      queueBatch('recap', { token });
    })

    this.intelligenceManager.on('custom_button', (text: string) => {
      flushBatchesBeforeFinal();
      this.sendToWindow(answerWindow(), 'intelligence-recap', { summary: text })
    })

    this.intelligenceManager.on('manual_answer_started', () => {
      // MODE 5 (submit-manual-question): an answer to a question the caller
      // supplies, not to the speech heard. Inside the feedback window it says
      // the automatic answer missed; Auto Answer keeps what it heard (unlike
      // onManualWhatToAnswer). No renderer calls it today.
      this.simpleAutoAnswer.onManualAnswerStarted();
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-manual-started')
    })

    this.intelligenceManager.on('manual_answer_result', (answer: string, question: string) => {
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-manual-result', { answer, question })

    })

    this.intelligenceManager.on('mode_changed', (mode: string) => {
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-mode-changed', { mode })
      // A candidate parked because the engine was busy may now dispatch.
      if (mode === 'idle') this.simpleAutoAnswer.onEngineIdle()
    })

    this.intelligenceManager.on('error', (error: Error, mode: string) => {
      console.error(`[IntelligenceManager] Error in ${mode}:`, error)
      // Words that arrived before the failure go first, as for a final answer.
      // Sent after it, they opened a new row under the failure line that
      // nothing ever closed.
      flushBatchesBeforeFinal()
      const win = answerWindow()
      this.sendToWindow(win, 'intelligence-error', { error: error.message, mode })
    })
  }





  /**
   * Adopt a Google service-account key file for Speech-to-Text.
   *
   * Adopts NOTHING unless the file parses as a real service-account key.
   * `new SpeechClient({ keyFilename })` does not validate at construction — a
   * bad path throws later, from inside the STT stream and again from the
   * `before-quit` teardown, which reads as a fatal app crash rather than a bad
   * setting. Validating here keeps a stale, mistyped or wrong-JSON path from
   * ever reaching the SDK, and leaves any previously-working credential in
   * place instead of clobbering it with a broken one.
   *
   * The verdict is returned rather than a bare boolean so callers can tell a
   * POSITIVE rejection ("this json is an OAuth client secret") from a failure
   * to read ("the volume is not mounted"). Callers must not delete persisted
   * state on the latter — see googleServiceAccount.ts.
   */
  public updateGoogleCredentials(keyPath: string): ServiceAccountVerdict {
    const verdict = classifyServiceAccountFile(keyPath);
    if (!verdict.usable) {
      console.error(
        `[AppState] Ignoring Google Service Account path (${verdict.reason}`
        + `${verdict.detail ? `: ${verdict.detail}` : ''}): ${keyPath}`,
      );
      return verdict;
    }

    console.log(`[AppState] Updating Google Credentials to: ${keyPath}`);
    // Set global environment variable so new instances pick it up
    process.env.GOOGLE_APPLICATION_CREDENTIALS = keyPath;

    if (this.googleSTT) {
      this.googleSTT.setCredentials(keyPath);
    }

    if (this.googleSTT_User) {
      this.googleSTT_User.setCredentials(keyPath);
    }
    return verdict;
  }

  // The notepad's mic picker (2026-10-20): each switch rebuilds the native
  // mic capture (CoreAudio on macOS, WASAPI on Windows), so they run one at a
  // time, as reconfigureSttProvider's do.
  private _inputSwitchChain: Promise<unknown> = Promise.resolve();

  /**
   * Switch the running meeting's microphone (the notepad's transcript panel).
   * Outside a meeting nothing runs: the next meeting reads the same saved
   * choice. The output side keeps its current device.
   */
  public switchMeetingInputDevice(deviceId: string | null): Promise<boolean> {
    if (deviceId !== null && (typeof deviceId !== 'string' || !deviceId || deviceId.length > 512 || isInternalCaptureDevice(deviceId))) {
      return Promise.resolve(false);
    }
    const run = async (): Promise<boolean> => {
      if (!this.isMeetingActive) return false;
      // An Ambient AI Chat meeting captures nothing. reconfigureAudio builds
      // and starts both captures (and the pre-warmed speech engines), so a
      // mic pick here began recording a meeting the user chose to keep
      // unrecorded. The renderer has saved the choice for the next meeting,
      // as outside one.
      if (this._meetingWithoutAudio) {
        console.log('[Main] Meeting mic switch skipped: this meeting runs without audio (Ambient AI Chat).');
        return false;
      }
      await this.reconfigureAudio(deviceId, this._lastRequestedOutputDeviceId);
      return true;
    };
    const next = this._inputSwitchChain.then(run, run);
    this._inputSwitchChain = next.catch(() => undefined);
    return next;
  }

  public setRecognitionLanguage(key: string): void {
    console.log(`[AppState] Setting recognition language to: ${key}`);
    const { CredentialsManager } = require('./services/CredentialsManager');
    CredentialsManager.getInstance().setSttLanguage(key);

    // 'auto' is forwarded verbatim (changed 2026-08-24). The old collapse to
    // 'english-us' for every non-Natively provider was stale: each provider
    // implements its own 'auto' branch and has for some time —
    //   GoogleSTT            en-US + fr/es/de alternativeLanguageCodes
    //   DeepgramStreamingSTT language 'multi' (nova-3 multilingual)
    //   ElevenLabsStreaming  language_code omitted
    //   NvidiaNimStreaming   null → the model's own multi default
    //   SonioxStreaming      no hint + enable_language_identification
    //   LocalWhisperSTT      auto-detect (Nemotron: its own Auto prompt,
    //                        NEMOTRON_AUTO_LANG_ID — see languageTable.ts)
    //   RestSTT              language form-field omitted
    // Collapsing here silently answered "Auto Detect" with English on all of
    // them, and — now that getSttLanguage() defaults to 'auto' — would have
    // pinned every untouched install to English instead.
    //
    // createSTTProvider() also passes the raw persisted key at construction
    // time, so removing the collapse makes both call sites agree; they used to
    // disagree for exactly this value.
    this.googleSTT?.setRecognitionLanguage(key);
    this.googleSTT_User?.setRecognitionLanguage(key);
    this._sttFailover.system?.setRecognitionLanguage(key);
    this._sttFailover.mic?.setRecognitionLanguage(key);
    this.sttGap.onLanguageChanged('system');
    this.sttGap.onLanguageChanged('mic');
    this.processingHelper.getLLMHelper().setSttLanguage(key);
  }

  public static getInstance(): AppState {
    if (!AppState.instance) {
      // A call made while the constructor is still running (an event Windows
      // delivers inside a synchronous call, see utils/secondInstanceGate.ts)
      // would build a second AppState inside the first: every IPC handler
      // registered twice and a failed launch. The caller fails instead.
      if (AppState.constructing) {
        throw new Error('AppState.getInstance() called while AppState is being constructed');
      }
      AppState.constructing = true
      try {
        AppState.instance = new AppState()
      } finally {
        AppState.constructing = false
      }
    }
    return AppState.instance
  }

  // Non-constructing read of the singleton. The browser-window-created handler
  // MUST use this, not getInstance(): a window born while the AppState constructor
  // runs (the cropper was, until 2026-12-24)
  // would otherwise re-enter getInstance() with instance still null and nest a
  // second AppState — duplicate IPC registrations, repeated init, death spiral.
  public static peekInstance(): AppState | null {
    return AppState.instance;
  }

  /** The notes window's text and phase (services/meeting/liveNotesSession.ts). */
  public getLiveNotes(): LiveNotesSession {
    return this.liveNotes;
  }

  // Getters and Setters
  public getMainWindow(): BrowserWindow | null {
    return this.windowHelper.getMainWindow()
  }

  public setLocalWhisperRecoveryNotice(notice: LocalWhisperRecoveryNotice): void {
    this.localWhisperRecoveryNotice = notice;
  }

  public takeLocalWhisperRecoveryNotice(): LocalWhisperRecoveryNotice | null {
    const notice = this.localWhisperRecoveryNotice;
    this.localWhisperRecoveryNotice = null;
    return notice;
  }

  public setOnnxRecoveryNotice(family: OnnxRecoveryFamily, notice: OnnxRecoveryNotice): void {
    this.onnxRecoveryNotices[family] = notice;
  }

  public takeOnnxRecoveryNotice(family: OnnxRecoveryFamily): OnnxRecoveryNotice | null {
    const notice = this.onnxRecoveryNotices[family];
    if (notice) delete this.onnxRecoveryNotices[family];
    return notice ?? null;
  }

  public getWindowHelper(): WindowHelper {
    return this.windowHelper
  }

  public getIntelligenceManager(): IntelligenceManager {
    return this.intelligenceManager
  }

  public getThemeManager(): ThemeManager {
    return this.themeManager
  }

  public getRAGManager(): RAGManager | null {
    return this.ragManager;
  }

  public getKnowledgeOrchestrator(): any {
    return this.knowledgeOrchestrator;
  }

  public getView(): "queue" | "solutions" {
    return this.view
  }

  public setView(view: "queue" | "solutions"): void {
    this.view = view
    this.screenshotHelper.setView(view)
  }

  public isVisible(): boolean {
    return this.windowHelper.isVisible()
  }

  public getScreenshotHelper(): ScreenshotHelper {
    return this.screenshotHelper
  }

  public getProblemInfo(): any {
    return this.problemInfo
  }

  public setProblemInfo(problemInfo: any): void {
    this.problemInfo = problemInfo
  }

  public getScreenshotQueue(): string[] {
    return this.screenshotHelper.getScreenshotQueue()
  }

  public getExtraScreenshotQueue(): string[] {
    return this.screenshotHelper.getExtraScreenshotQueue()
  }

  // Window management methods

  public createWindow(opts?: { forMeeting?: boolean }): void {
    this.windowHelper.createWindow(opts)
  }

  public hideMainWindow(): void {
    this.windowHelper.hideMainWindow()
  }

  public showMainWindow(inactive?: boolean): void {
    if (this.windowHelper) {
      this.windowHelper.showMainWindow(inactive)
    }
  }

  public toggleMainWindow(onCurrentDisplay = false): void {
    console.log(
      "Screenshots: ",
      this.screenshotHelper.getScreenshotQueue().length,
      "Extra screenshots: ",
      this.screenshotHelper.getExtraScreenshotQueue().length
    )

    const mode = this.windowHelper.getCurrentWindowMode();

    if (mode === 'launcher') {
      // In launcher mode, just physically hide/show the window
      this.windowHelper.toggleMainWindow(onCurrentDisplay);
    } else {
      // Restore an independently hidden overlay without collapsing its UI.
      // Normal Cmd+B collapse/expand still belongs to the renderer, which
      // also cancels its pending hide timer when it expands again.
      if (onCurrentDisplay && !this.windowHelper.isVisible() && this.windowHelper.isOverlayExpanded()) {
        this.windowHelper.toggleMainWindow(onCurrentDisplay);
        return;
      }
      if (onCurrentDisplay && !this.windowHelper.isOverlayExpanded()) {
        this.windowHelper.prepareShortcutRestore();
      }
      // In overlay mode, send toggle-expand IPC to expand/collapse the UI
      const targetWindow = this.windowHelper.getOverlayWindow();
      this.sendToWindow(targetWindow, 'toggle-expand');
    }
  }

  public setWindowDimensions(width: number, height: number): void {
    this.windowHelper.setWindowDimensions(width, height)
  }

  /** Forget the screenshots taken so far, with the smaller copies made of them for the AI. */
  public clearQueues(): void {
    this.screenshotHelper.clearQueues()
    getImageOptimizer().cleanupAll()

    // Clear problem info
    this.problemInfo = null

    // Reset view to initial state
    this.setView("queue")
  }

  /**
   * Presentation-mirror hide (#630): the same hide and restore a screenshot
   * uses, without the capture. Restores without focus.
   */
  public hideWindowsForMirroring(): ScreenshotCaptureSession {
    const session = this.createScreenshotCaptureSession('full', false);
    this.hideWindowsForScreenshot(session);
    return session;
  }

  public restoreWindowsAfterMirroring(session: ScreenshotCaptureSession): void {
    this.restoreWindowsAfterScreenshot(session);
  }

  /**
   * A window opened by itself while mirrored and was hidden again. Restore the
   * later state (its window mode: a meeting that started mid-mirror comes back
   * as the overlay) and keep the main window and notepad if either hide saw them.
   */
  public mergeMirroringHides(earlier: ScreenshotCaptureSession, later: ScreenshotCaptureSession): ScreenshotCaptureSession {
    return {
      ...later,
      wasMainWindowVisible: earlier.wasMainWindowVisible || later.wasMainWindowVisible,
      wasNotesVisible: earlier.wasNotesVisible || later.wasNotesVisible,
      stealthTypingTarget: later.stealthTypingTarget ?? earlier.stealthTypingTarget,
    };
  }

  /** Whether a window hideWindowsForMirroring() would hide is on screen. */
  public isAnyMirrorHideableWindowVisible(): boolean {
    const shown = (win: BrowserWindow | null | undefined) => !!win && !win.isDestroyed() && win.isVisible();
    return this.windowHelper.isVisible()
      || shown(this.settingsWindowHelper.getSettingsWindow())
      || shown(this.modelSelectorWindowHelper.getWindow())
      || this.notesWindowHelper.isVisible();
  }

  /**
   * Toggle Visibility and the tray's Show (#630). The presentation-mirror
   * guard first restores whatever it hid (main window, notepad, Settings),
   * through the screenshot restore; `show` runs only when the main window is
   * still hidden after that. Running the toggle on a just-restored window
   * would hide it again.
   *
   * The first press of a mirror then tells the user, in the window just
   * shown, that the screen is mirrored and Natively is on the other display
   * too. Without that it vanished and came back with no word on why.
   */
  /**
   * Show or Hide from the phone mirror (#667): the same toggle as Toggle
   * Visibility (Cmd+B / Ctrl+B) and the tray's Toggle Window, mirror reveal
   * included. The phone sends the state it wants, so a repeat or a stale
   * label does nothing (services/phoneVisibility.ts).
   */
  public setVisibilityFromPhone(visible: boolean, requestId?: string): void {
    this.phoneVisibility?.request(visible, requestId);
  }

  /** Whether Phone-only output (#878) is currently keeping desktop windows hidden. */
  public isPhoneOnlyOutputActive(): boolean {
    try {
      return PhoneMirrorService.getInstance().isPhoneOnlyOutputActive();
    } catch {
      return false;
    }
  }

  /**
   * Phone-only output (#878) just took effect: an overlay on screen goes away.
   * The Launcher is left alone, so Settings stays while the user switches it on
   * or scans the pairing code there.
   */
  private hideOverlayForPhoneOnly(): void {
    if (!this.isPhoneOnlyOutputActive()) return;
    if (this.windowHelper.getCurrentWindowMode() === 'overlay' && this.windowHelper.isVisible()) this.hideMainWindow();
  }

  /** Switch Phone-only output (#878) on or off, from Settings or from the phone. */
  public async setPhoneOnlyOutput(enabled: boolean): Promise<import('./services/PhoneMirrorService').PhoneMirrorInfo> {
    const svc = PhoneMirrorService.getInstance();
    const info = await svc.setPhoneOnlyOutput(enabled);
    this.hideOverlayForPhoneOnly();
    return info;
  }

  private revealAfterMirrorHide(show: () => void): void {
    const reveal = presentationMirrorGuard?.noteUserReveal();
    if (!(reveal?.restored && this.windowHelper.isVisible())) show();
    if (reveal?.firstWhileMirrored && this.windowHelper.isVisible()) {
      this.sendMirrorNotice('shown-while-mirrored');
    }
  }

  /**
   * The windows the presentation-mirror guard hides and restores (#630), so
   * the ones mirrorShowGate holds off a mirrored screen: launcher, overlay and
   * its pill and toggle, Settings, the model selector and the notepad.
   */
  public isMirrorGuardedWindow(win: GateableWindow): boolean {
    const guarded = [
      this.windowHelper.getLauncherWindow(),
      this.windowHelper.getOverlayWindow(),
      this.windowHelper.getPillWindow(),
      this.windowHelper.getToggleWindow(),
      this.settingsWindowHelper.getSettingsWindow(),
      this.modelSelectorWindowHelper.getWindow(),
      this.notesWindowHelper.getWindow(),
    ];
    return guarded.some((w) => !!w && (w as unknown) === win);
  }

  /**
   * The presentation-mirror notices (#630), shown by the main window:
   *   - 'shown-after-mirror': the mirror ended and the windows the guard hid
   *     are back. Only then: during the mirror the notice would be on the
   *     projector too.
   *   - 'shown-while-mirrored': the user showed Natively while mirrored, so it
   *     is on the projector anyway; the notice says so, and how to hide it.
   */
  public sendMirrorNotice(kind: 'shown-after-mirror' | 'shown-while-mirrored'): void {
    const win = this.windowHelper.getCurrentWindowMode() === 'overlay'
      ? this.windowHelper.getOverlayWindow()
      : this.windowHelper.getLauncherWindow();
    if (win && !win.isDestroyed()) win.webContents.send('stealth:mirror-notice', kind);
  }

  public areWindowsAwayForScreenshot(): boolean {
    return this.screenshotWindowsAway;
  }

  private createScreenshotCaptureSession(
    captureKind: ScreenshotCaptureKind,
    restoreFocus: boolean
  ): ScreenshotCaptureSession {
    const settingsWindow = this.settingsWindowHelper.getSettingsWindow();
    const modelSelectorWindow = this.modelSelectorWindowHelper.getWindow();

    return {
      captureKind,
      wasMainWindowVisible: this.windowHelper.isVisible(),
      windowMode: this.windowHelper.getCurrentWindowMode(),
      wasSettingsVisible: !!settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.isVisible(),
      wasModelSelectorVisible: !!modelSelectorWindow && !modelSelectorWindow.isDestroyed() && modelSelectorWindow.isVisible(),
      wasNotesVisible: this.notesWindowHelper.isVisible() || this.notesWindowHelper.isOpening(),
      overlayBounds: this.windowHelper.getLastOverlayBounds(),
      overlayDisplayId: this.windowHelper.getLastOverlayDisplayId(),
      restoreWithoutFocus: process.platform === 'darwin' || !restoreFocus,
      stealthTypingTarget: this.activeStealthTypingTarget()
    };
  }

  /**
   * The window stealth typing feeds right now, null when it is off. Isolated so a
   * missing or stale manager module can never break a screenshot: capture is the
   * priority, the restore is best-effort.
   */
  private activeStealthTypingTarget(): StealthTypingTarget | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
      const stealth = StealthKeyboardManager.getInstance();
      return stealth.isActive() ? stealth.getTarget() : null;
    } catch {
      return null;
    }
  }

  /**
   * Re-engage the stealth-typing hook the capture tore down, for the window it
   * fed. Availability is NOT re-checked here: start() already refuses on win32
   * unless that window is visible, and returns false rather than throwing, so it
   * is the single source of truth for whether engaging is legal right now.
   */
  private restoreStealthTypingAfterScreenshot(target: StealthTypingTarget): void {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
      StealthKeyboardManager.getInstance().start(target);
    } catch (e) {
      console.error('[AppState] failed to restore stealth typing after screenshot:', e);
    }
  }

  private getDisplayById(displayId: number | null): Electron.Display | undefined {
    if (displayId === null) return undefined;
    return screen.getAllDisplays().find(display => display.id === displayId);
  }

  private getTargetDisplayForFullScreenshot(session: ScreenshotCaptureSession): Electron.Display {
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    let overlayDisplay: Electron.Display = cursorDisplay;
    if (session.windowMode === 'overlay' && session.overlayBounds) {
      overlayDisplay = screen.getDisplayMatching(session.overlayBounds);
    } else {
      overlayDisplay = this.getDisplayById(session.overlayDisplayId) ?? cursorDisplay;
    }

    // Settings › Overlay › Screenshot screen. With three monitors the overlay's
    // screen is often not the one the question is on (customer, 2026-10-29).
    const preference = parseScreenshotDisplayPreference(SettingsManager.getInstance().get('screenshotDisplay'));
    return resolveScreenshotDisplay(preference, screen.getAllDisplays(), overlayDisplay, cursorDisplay);
  }

  private hideWindowsForScreenshot(session: ScreenshotCaptureSession): void {
    // A popup still loading must not come up in the middle of the capture.
    this.modelSelectorWindowHelper.cancelPendingOpen();
    this.settingsWindowHelper.cancelPendingOpen();

    if (session.wasNotesVisible) {
      this.notesWindowHelper.hide(false);
    }

    if (session.wasModelSelectorVisible) {
      this.modelSelectorWindowHelper.hideWindow();
    }

    if (session.wasSettingsVisible) {
      this.settingsWindowHelper.closeWindow();
    }

    if (session.wasMainWindowVisible) {
      this.hideMainWindow();
    }
  }

  private restoreWindowsAfterScreenshot(session: ScreenshotCaptureSession): void {
    const activate = !session.restoreWithoutFocus;
    // The meeting ended or began while the picture was taken (Stop on the phone, the
    // automatic end): the window that belongs to it now is up already.
    const sameMode = this.windowHelper.getCurrentWindowMode() === session.windowMode;
    const shouldRestoreMainWindow = session.wasMainWindowVisible && sameMode;

    if (shouldRestoreMainWindow) {
      if (session.windowMode === 'overlay') {
        this.windowHelper.switchToOverlay(!activate);
      } else {
        this.windowHelper.switchToLauncher(!activate);
      }
    }

    if (session.wasSettingsVisible) {
      const settingsWindow = this.settingsWindowHelper.getSettingsWindow();
      if (settingsWindow && !settingsWindow.isDestroyed()) {
        const { x, y } = settingsWindow.getBounds();
        this.settingsWindowHelper.showWindow(x, y, { activate });
      }
    }

    if (session.wasModelSelectorVisible && sameMode) {
      const modelSelectorWindow = this.modelSelectorWindowHelper.getWindow();
      if (modelSelectorWindow && !modelSelectorWindow.isDestroyed()) {
        const { x, y } = modelSelectorWindow.getBounds();
        this.modelSelectorWindowHelper.showWindow(x, y, { activate });
      }
    }

    if (session.wasNotesVisible) {
      this.notesWindowHelper.open({ activate: false });
    }

    // LAST, and the ordering is forced in BOTH directions:
    //   - start() refuses on win32 unless its window is already visible, so it
    //     cannot run before the main-window and notes restores above;
    //   - start() calls hideAuxWindowsForStealth(), so running it before the
    //     Settings / ModelSelector restores would find those windows already
    //     hidden, do nothing, and they would then be re-shown UNDER an engaged
    //     hook — visible windows whose input is dead because every keystroke is
    //     routed to the overlay. That is exactly the state the helper exists to
    //     prevent.
    // Consequence, named rather than hidden: Settings + stealth collapses to
    // stealth-only, which is a valid state, rather than a window that looks
    // usable and is not.
    // Not for an overlay that stays hidden because the meeting ended meanwhile: macOS engages the
    // tap all the same, and what is typed elsewhere would go to a window nobody sees (2026-12-26).
    if (session.stealthTypingTarget && (sameMode || session.stealthTypingTarget !== 'overlay')) {
      this.restoreStealthTypingAfterScreenshot(session.stealthTypingTarget);
    }
  }

  private async withScreenshotCaptureSession<T>(
    captureKind: ScreenshotCaptureKind,
    restoreFocus: boolean,
    capture: (session: ScreenshotCaptureSession) => Promise<T>
  ): Promise<T> {
    if (!this.getMainWindow()) {
      throw new Error("No main window available");
    }

    if (this.screenshotCaptureInProgress) {
      throw new Error("Screenshot capture already in progress");
    }

    const session = this.createScreenshotCaptureSession(captureKind, restoreFocus);
    this.screenshotCaptureInProgress = true;
    this.screenshotWindowsAway = true;
    // The phone mirror's Show / Hide button ignores this hide, and a tap
    // during it waits for the restore (#667).
    this.phoneVisibility?.holdStart();

    try {
      this.hideWindowsForScreenshot(session);
      // setOpacity(0) makes the window invisible to the compositor immediately
      // (within the current frame). hide() removes it from the event dispatch
      // tree synchronously. One compositor frame flush (~16ms) is enough for
      // macOS to stop including the window in the next capture frame. We wait
      // 80ms to give the GPU render server one full v-sync cycle + overhead,
      // which consistently avoids the black-frame artifact without the
      // excessive 150ms latency the old value imposed.
      await new Promise(resolve => setTimeout(resolve, process.platform === 'darwin' ? 80 : 40));
      return await capture(session);
    } finally {
      try {
        if (!session.restored) this.restoreWindowsAfterScreenshot(session);
      } finally {
        this.screenshotCaptureInProgress = false;
        this.screenshotWindowsAway = false;
        this.phoneVisibility?.holdEnd();
      }
    }
  }

  /**
   * Windows: the picture is in memory, so the windows come back now and not after it
   * was packed and saved (they were gone for 0.21 s instead of 0.08 s). macOS: when it
   * is saved, as before.
   */
  private screenshotPictureTaken(session: ScreenshotCaptureSession, platform: NodeJS.Platform = process.platform): void {
    if (platform !== 'win32' || session.restored) return;
    session.restored = true;
    this.screenshotWindowsAway = false; // the mirror guard looks at the windows again
    this.restoreWindowsAfterScreenshot(session);
  }

  // Screenshot management methods
  public async takeScreenshot(restoreFocus: boolean = true): Promise<string> {
    return this.withScreenshotCaptureSession('full', restoreFocus, (session) =>
      this.screenshotHelper.takeScreenshot(this.getTargetDisplayForFullScreenshot(session), () => this.screenshotPictureTaken(session))
    )
  }

  /**
   * Capture the current screen and immediately request AI analysis (the
   * "capture-and-process" single-trigger). Extracted so both the
   * `general:capture-and-process` hotkey and the `general:capture-dom`
   * screenshot fallback share one path.
   */
  private async captureScreenAndProcess(): Promise<void> {
    const screenshotPath = await this.takeScreenshot(false);
    const preview = await this.getImagePreview(screenshotPath);
    guideScreenshotTaken();
    if (!this.isPhoneOnlyOutputActive()) {
      // Ensure the window is visible so the user can see the response without stealing focus
      this.showMainWindow(true);
      // win.focus() can cause macOS to re-activate the app. Re-hide the dock
      // if we are in undetectable mode.
      if (process.platform === 'darwin' && this.isUndetectable) {
        if (app.dock) app.dock.hide();  // app.dock is macOS-only (undefined elsewhere); darwin+isUndetectable gated at 6599
      } else if (process.platform === 'darwin' && this.hideDockIcon) {
        // "Hide Dock icon" (#786): the same re-activation can reveal the tile.
        this.reassertDockPolicy();
      }
    }
    const mainWindow = this.getMainWindow();
    this.sendToWindow(mainWindow, 'capture-and-process', {
      path: screenshotPath,
      preview,
    });
  }

  /** ⌘/Ctrl+Y formula screenshots for answers already on their way (#645). */
  private readonly formulaScreenshots = new FormulaScreenshotHandoff();

  /**
   * The ⌘/Ctrl+Y page text arrived without `count` formulas the page draws only
   * as SVG (issue #645: HackerRank's MathJax output has no text at all). Take a
   * screenshot of the page for them, without starting an answer: attached in
   * the overlay, or handed to the answer request that already claimed it.
   */
  private async attachScreenshotForFormulas(count: number, shot: FormulaShot): Promise<void> {
    const overlay = () => this.windowHelper?.getOverlayWindow?.() ?? this.getMainWindow();
    try {
      const screenshotPath = await this.takeScreenshot(false);
      guideScreenshotTaken();
      const preview = shot.claimed ? '' : await this.getImagePreview(screenshotPath);
      // Decided after the last await: a claim can arrive during either one.
      const inOverlay = shot.deliverToOverlay();
      if (inOverlay) {
        // No preview yet when a claim was made and then released by its timeout.
        this.sendToWindow(overlay(), 'screenshot-attached', {
          path: screenshotPath,
          preview: preview || await this.getImagePreview(screenshotPath),
        });
      }
      shot.settle([screenshotPath]);
      this.sendToWindow(overlay(), PAGE_CAPTURE_FALLBACK_CHANNEL, describeUnreadableFormulas(count));
      console.log(`[Main] Page had ${count} unreadable formula(s) — screenshot ${inOverlay ? 'attached in the overlay' : 'handed to the waiting answer'}`);
    } catch (err: any) {
      shot.settle(null);
      this.sendToWindow(overlay(), PAGE_CAPTURE_FALLBACK_CHANNEL, describeUnreadableFormulas(count, 'failed', process.platform));
      console.warn('[Main] Screenshot for unreadable formulas failed:', err?.message || err);
    }
  }

  /**
   * Save the images the extension drew of the page's formulas with no text
   * and attach them: in the overlay, or handed to the answer request that
   * already claimed them (⌘/Ctrl+Y). A popup capture has no `shot`.
   */
  public async attachFormulaImages(
    images: Array<{ data: Buffer; ext: 'jpg' | 'png' | 'webp'; formulas?: [number, number] }>,
    unreadable: number,
    shot?: FormulaShot,
  ): Promise<void> {
    const overlay = () => this.windowHelper?.getOverlayWindow?.() ?? this.getMainWindow();
    try {
      // Kept apart from the screenshot queue, so these never push out the user's own.
      const paths = await this.screenshotHelper.addFormulaImages(images);
      // Decided after the last await: a claim can arrive during the writes.
      const inOverlay = shot ? shot.deliverToOverlay() : true;
      shot?.settle(paths);
      if (inOverlay) {
        // The overlay replaces an earlier capture's formula images with these.
        const formulaCapture = crypto.randomUUID();
        for (const imagePath of paths) {
          let preview = '';
          try {
            preview = await this.getImagePreview(imagePath);
          } catch {
            // Only the thumbnail; the answer reads the file.
          }
          this.sendToWindow(overlay(), 'screenshot-attached', { path: imagePath, preview, formulaCapture });
        }
      }
      this.sendToWindow(overlay(), PAGE_CAPTURE_FALLBACK_CHANNEL, describeFormulaImage(unreadable));
      console.log(`[Main] Formula image(s) from the extension: ${paths.length}, ${inOverlay ? 'attached in the overlay' : 'handed to the waiting answer'}`);
    } catch (err: any) {
      shot?.settle(null);
      this.sendToWindow(overlay(), PAGE_CAPTURE_FALLBACK_CHANNEL, describeUnreadableFormulas(Math.max(1, unreadable), 'not-taken'));
      console.warn('[Main] Saving the formula image failed:', err?.message || err);
    }
  }

  /**
   * The automatic capture's image of the formulas with no text (#645), saved
   * and handed to the answer that pulled the capture. Never attached in the
   * overlay: that answer has already copied its attachments, and in the tray
   * the images would ride the next question. Opened before the first await,
   * so the answer request, sent right after, finds it while the files are
   * written. No screenshot when there is no image: the page is not on screen.
   */
  public async handFormulaImagesToAnswer(
    images: Array<{ data: Buffer; ext: 'jpg' | 'png' | 'webp'; formulas?: [number, number] }>,
    unreadable: number,
  ): Promise<void> {
    const shot = this.formulaScreenshots.open({ maxAgeMs: AUTO_FORMULA_IMAGE_MAX_AGE_MS });
    try {
      const paths = await this.screenshotHelper.addFormulaImages(images);
      shot.settle(paths);
      console.log(`[Main] Formula image(s) from the automatic capture: ${paths.length} for this answer${unreadable ? `, ${unreadable} formula(s) in none` : ''}`);
    } catch (err: any) {
      shot.settle(null);
      console.warn('[Main] Saving the automatic capture\'s formula image failed:', err?.message || err);
    }
  }

  /** `imagePaths` for an answer request carrying `pageText`, with its capture's formula screenshot when needed. */
  public withFormulaScreenshot(pageText: string | undefined, imagePaths: string[] | undefined): Promise<string[] | undefined> {
    return this.formulaScreenshots.addTo(pageText, imagePaths);
  }

  /** `pageText` with each formula marker no image in `imagePaths` shows made [formula not captured]. */
  public formulaTextFor(pageText: string, imagePaths: string[] | undefined): string {
    return markMissingFormulas(pageText, imagePaths, (p) => this.screenshotHelper.formulaRangeOf(p));
  }

  public async takeSelectiveScreenshot(restoreFocus: boolean = true): Promise<string> {
    return this.withScreenshotCaptureSession('selective', restoreFocus, async () => {
      let captureArea: Electron.Rectangle | undefined;

      if (process.platform === 'win32' || process.platform === 'darwin') {
        // showCropper() reports "cancelled" as null; captureArea is declared
        // `| undefined`. Both are falsy, so the `if (!captureArea)` throw below
        // behaves identically — this only reconciles the two sentinels.
        captureArea = (await this.cropperWindowHelper.showCropper()) ?? undefined;

        if (!captureArea) {
          throw new Error("Selection cancelled");
        }
        // The selection window was hidden this moment and is on the screen until the next
        // frame. On Windows the copy starts at once (desktopCapturer took far longer to).
        if (process.platform === 'win32') await new Promise(resolve => setTimeout(resolve, 40));
      }

      // The windows come back once it is saved: the overlay does not hold a question
      // for this picture (NativelyInterface tracks the other two kinds only).
      return this.screenshotHelper.takeSelectiveScreenshot(captureArea)
    })
  }

  /**
   * Active Window Screenshot (#849): the screen cropped to the window the user
   * is working in. The window is read BEFORE the capture session hides
   * Natively's windows: hiding a focused launcher hands focus to another app.
   */
  public async takeActiveWindowScreenshot(restoreFocus: boolean = true): Promise<string> {
    const platform = process.platform;
    if (platform !== 'darwin' && platform !== 'win32') {
      throw new Error(`Active window screenshot is not supported on ${platform}`);
    }
    const native = loadNativeModule();
    if (typeof native?.getFrontWindows !== 'function') {
      throw new Error('Active window screenshot needs an app update (the native module has no window list).');
    }
    // macOS: the frontmost app, so its window is taken and never a background
    // app's (Windows marks the foreground window in the list itself).
    const frontmostPid = platform === 'darwin' && typeof native.getFrontmostAppPid === 'function'
      ? native.getFrontmostAppPid()
      : null;
    const target = pickActiveWindow(native.getFrontWindows(24), platform, process.pid, frontmostPid);
    const area = target
      ? activeWindowCaptureArea(target, platform, screen.getAllDisplays(), (r) => screen.screenToDipRect(null, r))
      : null;
    if (!target || !area) {
      throw new Error('No window to capture. Click the window you want, then press the shortcut again.');
    }
    console.log(`[AppState] Active window screenshot: ${target.owner || 'unknown app'} at ${JSON.stringify(area)}`);
    return this.withScreenshotCaptureSession('selective', restoreFocus, (session) =>
      this.screenshotHelper.takeSelectiveScreenshot(area, () => this.screenshotPictureTaken(session))
    )
  }

  public async getImagePreview(filepath: string): Promise<string> {
    return this.screenshotHelper.getImagePreview(filepath)
  }

  // Images the phone sent (uploads, and desktop captures it asked for), kept
  // for the phone's own typed questions: the overlay gets each one through
  // screenshot-attached, but a phone question never goes through the overlay.
  // Cleared at meeting start, when the overlay drops its attachments too.
  private phoneImages: Array<{ path: string; at: number; used: boolean }> = []
  private static readonly PHONE_IMAGE_TTL_MS = 15 * 60 * 1000

  /** Save a photo or screenshot sent from the phone and attach it to the next answer. */
  public async receivePhoneImage(image: { data: Buffer; ext: 'jpg' | 'png' | 'webp' }): Promise<string> {
    // The prefix tells the vision path it is a phone photo/screenshot, which it
    // sends at a higher resolution than a capture of this screen.
    const imagePath = await this.screenshotHelper.addExternalImage(image.data, image.ext, {
      namePrefix: PHONE_IMAGE_PREFIX,
    })
    await this.attachImageToMeeting(imagePath)
    return imagePath
  }

  /**
   * Attach an OS-clipboard image to the overlay tray (issue #351).
   * Empty clipboard → `{ empty: true }`. Otherwise saves via addExternalImage
   * and broadcasts `screenshot-attached` like a normal capture.
   */
  public async attachClipboardImage(): Promise<{ empty: true } | { success: true; path: string }> {
    const img = clipboard.readImage()
    if (!img || img.isEmpty()) return { empty: true }
    const png = await pngOf(img)
    if (!png || png.length === 0) return { empty: true }
    const imagePath = await this.screenshotHelper.addExternalImage(Buffer.from(png), 'png', {
      namePrefix: OVERLAY_PASTE_IMAGE_PREFIX,
    })
    await this.sendAttachedImage(imagePath)
    return { success: true, path: imagePath }
  }

  /**
   * Attach a local image file (Finder/Explorer drag-drop) to the overlay tray
   * (issue #351). The path must already look like a still image; bytes are
   * copied into the screenshot queue so the original file can move or delete.
   */
  public async attachLocalImageFile(filePath: string): Promise<{ success: true; path: string }> {
    if (!imageExtFromPath(filePath)) throw new Error('Unsupported image type')
    // A dropped file is read whole into memory, so a folder or a huge file
    // named .png stops here.
    const stat = await fs.promises.stat(filePath)
    if (!stat.isFile()) throw new Error('Not a file')
    if (stat.size > OVERLAY_ATTACH_IMAGE_MAX_BYTES) throw new Error('Image too large')
    const data = await fs.promises.readFile(filePath)
    // The bytes decide, not the name: a HEIC or a PDF renamed .png would fail
    // the thumbnail and every vision request later.
    const ext = imageExtFromBytes(data)
    if (!ext) throw new Error('Not a PNG, JPEG or WebP image')
    const imagePath = await this.screenshotHelper.addExternalImage(data, ext, {
      namePrefix: OVERLAY_DROP_IMAGE_PREFIX,
    })
    await this.sendAttachedImage(imagePath)
    return { success: true, path: imagePath }
  }

  /**
   * Attach an image to the next answer the way a capture taken on this machine
   * is (the overlay lists it and sends it with its next request), and remember
   * it for the phone's next typed question. Returns whether a meeting surface
   * received it. Only the phone comes here, so the attachment is quiet: the
   * overlay lists it without showing itself on the desktop the phone is
   * standing in for.
   */
  public async attachImageToMeeting(imagePath: string): Promise<boolean> {
    const delivered = await this.sendAttachedImage(imagePath, { quiet: true })
    this.phoneImages.push({ path: imagePath, at: Date.now(), used: false })
    if (this.phoneImages.length > 5) this.phoneImages = this.phoneImages.slice(-5)
    return delivered
  }

  /**
   * List an image on the launcher's and overlay's trays so the next answer
   * sends it. A pasted or dropped image (#351) stops here: phoneImages holds
   * what the phone sent, and a phone question must not carry a desktop paste.
   * `quiet` adds it to the trays without the overlay showing itself.
   */
  private async sendAttachedImage(imagePath: string, opts: { quiet?: boolean } = {}): Promise<boolean> {
    let preview = ''
    try {
      preview = await this.getImagePreview(imagePath)
    } catch {
      // The preview is only the thumbnail; answers read the file itself.
    }
    const helper = this.getWindowHelper()
    const sent = new Set<number>()
    let delivered = false
    for (const win of [helper.getLauncherWindow(), helper.getOverlayWindow()]) {
      if (!win || sent.has(win.id)) continue
      const payload = opts.quiet ? { path: imagePath, preview, quiet: true } : { path: imagePath, preview }
      if (this.sendToWindow(win, 'screenshot-attached', payload)) {
        sent.add(win.id)
        delivered = true
      }
    }
    return delivered
  }

  /** The phone took this image off the tray: no phone question may use it after this. */
  public dropPhoneImage(imagePath: string): void {
    for (const img of this.phoneImages) if (img.path === imagePath) img.used = true
  }

  /** Images the phone sent that no phone question has used yet (recent, still on disk); marks them used. */
  public takePhoneChatImages(): string[] {
    const now = Date.now()
    const fresh = this.phoneImages.filter(
      (img) => !img.used && now - img.at < AppState.PHONE_IMAGE_TTL_MS && fs.existsSync(img.path),
    )
    for (const img of fresh) img.used = true
    return fresh.map((img) => img.path)
  }

  public async deleteScreenshot(
    path: string
  ): Promise<{ success: boolean; error?: string }> {
    return this.screenshotHelper.deleteScreenshot(path)
  }

  public getScreenshotDirectories(): string[] {
    return this.screenshotHelper.getScreenshotDirectories()
  }

  // New methods to move the window
  public moveWindowLeft(): void {
    this.windowHelper.moveWindowLeft()
  }

  public moveWindowRight(): void {
    this.windowHelper.moveWindowRight()
  }
  public moveWindowDown(): void {
    this.windowHelper.moveWindowDown()
  }
  public moveWindowUp(): void {
    this.windowHelper.moveWindowUp()
  }

  public centerAndShowWindow(): void {
    this.windowHelper.centerAndShowWindow()
  }

  public createTray(): void {
    this.showTray();
  }

  public showTray(): void {
    if (this.tray) return;

    // The template (16 px + @2x beside it) loads as-is so the @2x representation
    // survives; only the full-size fallback art is resized. See utils/trayIcon.ts.
    const choice = resolveTrayIcon({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
      exists: (p) => {
        try {
          return require('fs').existsSync(p);
        } catch (e) {
          console.error('[Tray] Error checking for icon:', e);
          return false;
        }
      },
    });
    console.log(choice.template ? '[Tray] Using template icon:' : '[Tray] Template icon not found, using default:', choice.path);

    const loadedTrayIcon = nativeImage.createFromPath(choice.path);
    const trayIcon = choice.resizeTo16 ? loadedTrayIcon.resize({ width: 16, height: 16 }) : loadedTrayIcon;
    trayIcon.setTemplateImage(choice.template);

    this.tray = new Tray(trayIcon)
    this.tray.setToolTip('Natively') // This tooltip might also need update if we change global shortcut, but global shortcut is removed.
    this.updateTrayMenu();

    // Double-click to show window
    this.tray.on('double-click', () => {
      this.centerAndShowWindow()
    })
  }

  public updateTrayMenu() {
    if (!this.tray) return;

    const keybindManager = KeybindManager.getInstance();
    const screenshotAccel = keybindManager.getKeybind('general:take-screenshot') || 'CommandOrControl+H';

    console.log('[Main] updateTrayMenu called. Screenshot Accelerator:', screenshotAccel);

    // Update tooltip for verification
    this.tray.setToolTip('Natively');

    // Helper to format accelerator for display (e.g. CommandOrControl+H -> Cmd+H)
    const formatAccel = (accel: string) => {
      return accel
        .replace('CommandOrControl', 'Cmd')
        .replace('Command', 'Cmd')
        .replace('Control', 'Ctrl')
        .replace('OrControl', '') // Cleanup just in case
        .replace(/\+/g, '+');
    };

    const displayScreenshot = formatAccel(screenshotAccel);
    // We can also get the toggle visibility shortcut if desired
    const toggleKb = keybindManager.getKeybind('general:toggle-visibility');
    const toggleAccel = toggleKb || 'CommandOrControl+B';
    const displayToggle = formatAccel(toggleAccel);

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Show Natively',
        click: () => {
          this.revealAfterMirrorHide(() => this.centerAndShowWindow())
        }
      },
      {
        label: `Toggle Window (${displayToggle})`,
        click: () => {
          this.revealAfterMirrorHide(() => this.toggleMainWindow(true))
        }
      },
      {
        type: 'separator'
      },
      {
        label: `Take Screenshot (${displayScreenshot})`,
        accelerator: screenshotAccel,
        click: async () => {
          try {
            const screenshotPath = await this.takeScreenshot()
            const preview = await this.getImagePreview(screenshotPath)
            guideScreenshotTaken()
            const mainWindow = this.getMainWindow()
            this.sendToWindow(mainWindow, 'screenshot-taken', {
              path: screenshotPath,
              preview,
            })
          } catch (error) {
            console.error("Error taking screenshot from tray:", error)
          }
        }
      },
      {
        type: 'separator'
      },
      {
        label: 'Quit',
        accelerator: 'Command+Q',
        click: () => {
          app.quit()
        }
      }
    ])

    this.tray.setContextMenu(contextMenu)
  }

  public hideTray(): void {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }

  /**
   * Whether a tray icon currently exists. The launcher's win32/linux close
   * handler hides to the tray only while this is true; with no tray (Windows
   * undetectable mode destroys it) the close quits instead, because nothing
   * on screen could bring the window back — see src/lib/launcherCloseDecision.mjs.
   */
  public hasTray(): boolean {
    return this.tray !== null && !this.tray.isDestroyed();
  }

  public setHasDebugged(value: boolean): void {
    this.hasDebugged = value
  }

  public getHasDebugged(): boolean {
    return this.hasDebugged
  }

  public setUndetectable(state: boolean): void {
    const decision = decideToggle(this.isUndetectable, state);

    // RC-2 fix: even when the value is unchanged, RE-BROADCAST the authoritative
    // state so a renderer whose optimistic toggle drifted out of sync (dropped/
    // duplicate event, concurrent shortcut press) heals itself. Previously this
    // path returned silently, leaving the UI showing the wrong state until the
    // user toggled to a *different* value (the "toggle does nothing" symptom).
    // The expensive macOS dock/focus side-effects below still only run on a real
    // change, so we don't thrash the dock on a no-op.
    if (!decision.changed) {
      this._broadcastToAllWindows('undetectable-changed', this.isUndetectable);
      return;
    }

    console.log(`[Stealth] setUndetectable(${state}) called`);

    this.isUndetectable = state
    this.windowHelper.setContentProtection(state)
    this.settingsWindowHelper.setContentProtection(state)
    this.modelSelectorWindowHelper.setContentProtection(state)
    this.cropperWindowHelper.setContentProtection(state)
    this.notesWindowHelper.setContentProtection(state)
    foreignWindowCaptureGuard?.sync(state)
    presentationMirrorGuard?.sync(state)
    // A meeting already running: its silence limit and quiet stop follow.
    try { this.meetingAutoStop.setUndetectable(state) } catch { /* auto-stop never blocks stealth */ }
    // A "Still in a meeting?" notification already up is an OS window in a screen share: gone.
    if (state) try { this.stillListeningToast.close() } catch { /* best-effort */ }

    // Content-protection re-assertion loop (Final Round StealthService pattern):
    // setContentProtection is silently undoable (activation-policy flips,
    // late-created windows), so while undetectable a 500ms idempotent loop
    // keeps every window protected. Stopped on the way out; timers are
    // unref'd so they can never keep the process alive.
    if (state) this.startStealthProtectionLoop();
    else this.stopStealthProtectionLoop()

    if (process.platform === 'win32') {
      this.windowHelper.syncOverlayInteractionPolicy();
      this.settingsWindowHelper.syncActivationPolicy();
      this.modelSelectorWindowHelper.syncActivationPolicy();
      this.notesWindowHelper.syncActivationPolicy();
      // The tray must follow undetectable state on Windows too. On macOS the
      // _enforceDockState loop hides the tray alongside the dock and restores
      // both on the way out — but that loop returns immediately off darwin, and
      // it holds the ONLY showTray()/hideTray() call sites besides startup. So
      // nothing drove the tray on Windows: launching with undetectable ON never
      // created it, and toggling back OFF never created it either, leaving the
      // user with no tray menu (show window / quit) until they restarted in
      // normal mode. hideTray() is null-guarded and showTray() is idempotent,
      // so this is safe to call on every real state change.
      if (state) this.hideTray();
      else this.showTray();
      // Undetectable also means "no taskbar button" — the launcher is the only
      // window without skipTaskbar (it needs one in normal mode). macOS achieves
      // the equivalent by dropping the Dock tile.
      this.windowHelper.syncLauncherTaskbarForStealth();
    }

    // Persist state via SettingsManager
    SettingsManager.getInstance().set('isUndetectable', state);

    // Rebuild the telemetry sink list to match the new stealth state. Turning
    // undetectable ON drops the remote sinks (PostHog/Axiom/Sentry) so the app
    // stops opening outbound connections to third-party analytics hosts; turning
    // it OFF restores them (when their env credentials are present). configure
    // with only `sinks` swaps the list in place — enabled/localEnabled/log path
    // are untouched. Guarded: telemetry must never break a stealth toggle.
    try {
      const { telemetryService } = require('./services/telemetry/TelemetryService');
      telemetryService.configure({ sinks: buildTelemetrySinks(state, telemetrySinkDeps()) });
    } catch (err) {
      console.warn('[Stealth] telemetry sink reconfigure threw (non-fatal):', err);
    }
    // After the sinks above: turning it on goes out with the stealth sinks only
    // (our relay, which holds during a meeting). Never throws.
    tellSettingChange('undetectable', !state, state);

    // Stealth network policy: silence periodic/automatic egress while
    // undetectable; restore on the way out. Queued events are RETAINED locally
    // (outbox/funnel stop only halts dispatch) and drain on resume. Each leg is
    // individually guarded — networking must never break a stealth toggle.
    // Explicit user actions (manual update check, manual downloads, calendar
    // connect) are untouched; product traffic (LLM answers) stays on the
    // user's configured providers by design — this policy covers background /
    // automatic traffic. STT is not swapped here (no round-5 hot-swap).
    if (state) {
      try { require('./services/UsageOutbox').usageOutbox.stop(); } catch (err) {
        console.warn('[Stealth] usage-outbox stop threw (non-fatal):', err);
      }
      try { require('./services/FunnelTelemetry').funnelTelemetry.stop(); } catch (err) {
        console.warn('[Stealth] funnel stop threw (non-fatal):', err);
      }
      try {
        this.processingHelper.getLLMHelper().getModelVersionManager().stopScheduler();
      } catch (err) {
        console.warn('[Stealth] model-discovery scheduler stop threw (non-fatal):', err);
      }
      // Capture-mode diagnostics (LockedIn-style build gate): pre-2004
      // Windows accepts the exclusion call but renders a black box, so log
      // which invisibility this machine can actually deliver. Informational
      // only — the protection calls are unchanged.
      try {
        const { resolveWindowsCaptureMode } = require('./utils/windowsCaptureMode');
        const version = typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : undefined;
        console.log(
          `[Stealth] capture mode: ${resolveWindowsCaptureMode(process.platform, version)} (${process.platform}${version ? ` ${version}` : ''})`,
        );
      } catch (err) {
        console.warn('[Stealth] capture-mode resolve threw (non-fatal):', err);
      }
      // Pro reconciler skipped while stealth is on (see startup timer below)
      // Toggle-off runs a catch-up reconcile in setUndetectable.
      // Hindsight: stop local/Cloud server while stealth is on (health probes
      // + Cloud HTTPS egress break undetectable network silence).
      try { require('./services/HindsightManager').HindsightManager.getInstance().stopSync(); } catch (err) {
        console.warn('[Stealth] Hindsight stop threw (non-fatal):', err);
      }
    } else {
      try {
        const { usageOutbox } = require('./services/UsageOutbox');
        usageOutbox.start(() => CredentialsManager.getInstance().getNativelyApiKey());
      } catch (err) {
        console.warn('[Stealth] usage-outbox restart threw (non-fatal):', err);
      }
      try { require('./services/FunnelTelemetry').funnelTelemetry.start(); } catch (err) {
        console.warn('[Stealth] funnel restart threw (non-fatal):', err);
      }
      try {
        this.processingHelper.getLLMHelper().getModelVersionManager().resumeScheduler();
      } catch (err) {
        console.warn('[Stealth] model-discovery scheduler resume threw (non-fatal):', err);
      }
      // Catch-up license reconcile skipped while stealth was on (see startup
      // timer below) — run it now that network is allowed again. Non-fatal.
      try {
        const { getProEntitlementReconciler } = require('./services/proEntitlementWiring');
        void getProEntitlementReconciler().run('stealth-toggle-off');
      } catch (err) {
        console.warn('[Stealth] pro-reconcile catch-up threw (non-fatal):', err);
      }
      // Hindsight: restart local/Cloud server now that network is allowed again.
      try { require('./services/HindsightManager').HindsightManager.getInstance().start().catch(() => {}); } catch (err) {
        console.warn('[Stealth] Hindsight restart threw (non-fatal):', err);
      }
    }

    // Cancel all pending disguise timers to prevent their app.setName() calls
    // from re-registering the dock icon after we hide it
    if (state) {
      for (const timer of this._disguiseTimers) {
        clearTimeout(timer);
      }
      this._disguiseTimers = [];
    }

    // Cancel any pending content-protection re-assert from a PREVIOUS toggle —
    // a fresh toggle supersedes it, and we don't want a stale follow-up pushing
    // an outdated sharingType after the user has changed their mind.
    for (const timer of this._dockReassertTimers) {
      clearTimeout(timer);
    }
    this._dockReassertTimers = [];

    // Broadcast state change to all relevant windows
    this._broadcastToAllWindows('undetectable-changed', state);

    // --- STEALTH MODE LOGIC ---
    // The dock hide/show is debounced: rapid toggles update isUndetectable
    // immediately (so content protection, IPC broadcasts and the guard above are
    // always current), but the actual macOS dock/tray/focus operation only fires
    // once the user stops toggling. The debounce window MUST be longer than a
    // human's fast toggle cadence (~250-350ms/click); at the old 150ms it
    // expired between clicks and every click fired its own dock op, churning the
    // activation policy. 350ms collapses a burst into a single settled
    // transition, after which _enforceDockState() verifies it actually stuck.
    if (process.platform === 'darwin') {
      if (this._dockDebounceTimer) {
        clearTimeout(this._dockDebounceTimer);
        this._dockDebounceTimer = null;
      }

      this._dockDebounceTimer = setTimeout(() => {
        this._dockDebounceTimer = null;

        // Read the settled state — may differ from the `state` captured above
        // if the user toggled again before the timer fired.
        const settled = this.isUndetectable;

        // Pre-toggle focus bookkeeping so the dock transition doesn't hand
        // keyboard focus to whatever app is behind us.
        const activeWindow = this.windowHelper.getMainWindow();
        const settingsWindow = this.settingsWindowHelper.getSettingsWindow();
        let targetFocusWindow = activeWindow;
        if (settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.isVisible()) {
          targetFocusWindow = settingsWindow;
        }
        const modelSelectorWindow = this.modelSelectorWindowHelper.getWindow();
        const isModelSelectorVisible = modelSelectorWindow && !modelSelectorWindow.isDestroyed() && modelSelectorWindow.isVisible();

        if (targetFocusWindow && targetFocusWindow === settingsWindow) {
          this.settingsWindowHelper.setIgnoreBlur(true);
        }
        if (isModelSelectorVisible) {
          /* this.modelSelectorWindowHelper.setIgnoreBlur(true); */
        }

        // Drive the dock/tray to the settled state via a SELF-VERIFYING loop.
        // Issuing app.dock.hide()/show() once is unreliable after a burst of
        // toggles: macOS coalesces rapid activation-policy flips and can DROP
        // the final call (the symptom: "still shows in dock even in undetectable
        // mode"). enforceDockState() re-reads app.dock.isVisible() — the OS
        // ground truth — and re-applies until reality matches intent.
        this._enforceDockState(settled, targetFocusWindow, 0);

        if (targetFocusWindow && targetFocusWindow === settingsWindow) {
          setTimeout(() => { this.settingsWindowHelper.setIgnoreBlur(false); }, 500);
        }
        if (isModelSelectorVisible) {
          setTimeout(() => { /* this.modelSelectorWindowHelper.setIgnoreBlur(false); */ }, 500);
        }
      }, 350);
    }
  }

  // Self-verifying dock/tray enforcement. macOS asynchronously coalesces and
  // sometimes DROPS rapid app.dock.hide()/show() calls (each flips the app's
  // activation policy), so a single fire-and-forget call is not reliable after a
  // toggle burst. We poll app.dock.isVisible() — the OS ground truth — and
  // re-apply the desired state until it sticks (or the user changes intent).
  // Also re-asserts content protection on every hide, because the activation-
  // policy flip can reset each window's NSWindowSharingType.
  private _enforceDockState(
    wantUndetectable: boolean,
    targetFocusWindow: BrowserWindow | null,
    attempt: number,
    maxAttempts: number = DOCK_ENFORCE_MAX_ATTEMPTS,
  ): void {
    if (process.platform !== 'darwin') return;

    // Abort if the user toggled again since this enforcement was scheduled —
    // the newer toggle owns the dock now (and cleared these timers anyway).
    if (this.isUndetectable !== wantUndetectable) return;

    // The Dock tile is hidden in undetectable mode AND, outside it, when the
    // user turned on "Hide Dock icon" (#786). Read live on every attempt, so a
    // setting change mid-loop is picked up by the next pass.
    const wantDockHidden = dockMustStayHidden(process.platform, wantUndetectable, this.hideDockIcon);

    // app.dock.isVisible() is the OS ground truth. decideDockTransition tells us
    // whether the dock needs changing given the desired state and what's
    // currently applied (currentlyHidden = !visible).
    const currentlyHidden = !app.dock!.isVisible();  // app.dock is macOS-only (undefined elsewhere); non-darwin early-returns at 6933
    const { shouldApply } = decideDockTransition(wantDockHidden, currentlyHidden);

    if (shouldApply) {
      if (wantDockHidden) {
        const nativelyWasFocused =
          targetFocusWindow != null &&
          !targetFocusWindow.isDestroyed() &&
          targetFocusWindow.isFocused();

        console.log(`[Stealth] app.dock.hide() (enforce attempt ${attempt}${wantUndetectable ? '' : ', hide-dock-icon'})`);
        if (app.dock) app.dock.hide();  // app.dock is macOS-only (undefined elsewhere); non-darwin early-returns at 6933

        // Re-assert content protection: the activation-policy flip can reset
        // the windows' sharingType, silently undoing screen-capture stealth.
        // (Outside undetectable mode this re-applies "off" — harmless.)
        this.reassertAllContentProtection();

        // Keep focus on Natively (win.focus(), not app.focus()) so dock.hide()'s
        // implicit app-deactivation doesn't hand control to the app behind us.
        if (nativelyWasFocused && targetFocusWindow && !targetFocusWindow.isDestroyed()) {
          targetFocusWindow.focus();
        }
      } else {
        console.log(`[Stealth] app.dock.show() (enforce attempt ${attempt})`);
        if (app.dock) app.dock.show();  // app.dock is macOS-only (undefined elsewhere); non-darwin early-returns at 6933
        // Do NOT call focus() — let the user's current app retain focus.
      }
    }

    // The menu-bar icon follows undetectable mode ONLY, independent of the
    // Dock: with "Hide Dock icon" on, turning undetectable off leaves the Dock
    // hidden (nothing to apply above) but must still bring the tray back.
    // Both calls are idempotent (showTray returns early when a tray exists).
    if (wantUndetectable) {
      this.hideTray();
    } else {
      this.showTray();
    }

    // Verify it actually stuck. macOS may apply the policy change a tick later
    // (or drop it), so re-check a few times even when this pass looked correct.
    // Timers are tracked so the next toggle cancels stale enforcement.
    if (attempt < maxAttempts) {
      const t = setTimeout(() => {
        this._dockReassertTimers = this._dockReassertTimers.filter((x) => x !== t);
        this._enforceDockState(wantUndetectable, targetFocusWindow, attempt + 1, maxAttempts);
      }, DOCK_ENFORCE_INTERVAL_MS);
      this._dockReassertTimers.push(t);
    }
  }

  // Force-reapply the current content-protection state to every window helper,
  // bypassing their dedupe guards. See setUndetectable() for why this is needed
  // after macOS dock/activation-policy transitions.
  private reassertAllContentProtection(): void {
    this.windowHelper.reassertContentProtection();
    this.settingsWindowHelper.reassertContentProtection();
    this.modelSelectorWindowHelper.reassertContentProtection();
    this.cropperWindowHelper.reassertContentProtection();
    this.notesWindowHelper.reassertContentProtection();
  }

  public getUndetectable(): boolean {
    return this.isUndetectable
  }

  // Converge a persisted-ON undetectable session to actually-stealth at startup.
  //
  // WHY this is needed separately from the pre-emptive app.dock.hide() in
  // initializeApp(): that hide runs BEFORE createWindow(), but creating and
  // showing the launcher window re-registers the app with macOS and re-shows the
  // dock icon, silently undoing the pre-emptive hide. The old startup code
  // assumed "dock already hidden, no action needed" — which is false — and never
  // ran any enforcement, so a persisted-ON launch came up NOT undetectable until
  // the user toggled off/on (which routes through the robust _enforceDockState
  // loop). This method runs that SAME self-verifying enforcement at startup:
  // re-assert content protection (window show can flip the activation policy and
  // reset sharingType) and drive the dock to hidden, retrying against the OS
  // ground truth so a late ready-to-show dock re-show is corrected.
  public applyInitialUndetectableState(): void {
    // Longer retry budget than the toggle path (~2.3s vs ~1.3s): at startup the
    // dock re-show lands at the launcher's ready-to-show, which on a cold launch
    // can arrive later than the toggle path's retry window. Extra isVisible()
    // re-checks are cheap and stop early via the isUndetectable guard.
    this.reassertUndetectableStealth(DOCK_ENFORCE_STARTUP_MAX_ATTEMPTS);
    // Persisted-ON launch: start the content-protection loop too (the toggle
    // path starts it in setUndetectable, which a cold launch never passes
    // through). Inert when not undetectable.
    if (this.isUndetectable) this.startStealthProtectionLoop();
  }

  // Re-drive the app back to a fully-stealth state after any operation that can
  // silently undo it — used by both startup convergence (above) and, critically,
  // every launcher window show (WindowHelper.switchToLauncher).
  //
  // WHY launcher shows leak stealth: the launcher is a REGULAR macOS window (no
  // `type: 'panel'`, no skipTaskbar — unlike the overlay NSPanel). Calling
  // .show()+.focus() on it while the app is in accessory policy with the dock
  // tile hidden re-activates the app as a foreground app, which makes macOS
  // re-register it and REVEAL the dock tile — silently undoing app.dock.hide().
  // This is the "Natively icon appears in the dock after Stop meeting" bug:
  // endMeeting() swaps overlay→launcher, the activating show re-shows the tile,
  // and nothing re-asserted stealth afterward. It is intermittent because macOS
  // asynchronously coalesces and sometimes drops activation-policy/dock calls.
  //
  // This routes through the SAME self-verifying _enforceDockState() loop the
  // toggle path uses: it polls app.dock.isVisible() (the OS ground truth) and
  // re-applies dock.hide() + content protection until reality matches intent,
  // so it cannot be defeated by a dropped call or a late re-show. Cheap and safe
  // to call redundantly — it no-ops immediately off-darwin or when not
  // undetectable, and stops early via the isUndetectable guard inside the loop.
  public reassertUndetectableStealth(maxAttempts: number = DOCK_ENFORCE_MAX_ATTEMPTS): void {
    if (process.platform !== 'darwin') return;
    if (!this.isUndetectable) return;
    // Collapse any in-flight enforcement chain from a PRIOR re-assert before
    // starting a fresh one — same discipline as setUndetectable(). Without this,
    // a burst of launcher shows (rapid Stop→Start→Stop, or a cold-start
    // convergence overlapping a ready-to-show switchToLauncher) would spawn
    // several overlapping _enforceDockState chains. They are idempotent and
    // self-cancelling (all want dock hidden; each stops early once app.dock
    // reports hidden or the isUndetectable guard flips), so this is not a
    // correctness fix — it just avoids redundant isVisible() polling. The newest
    // re-assert owns the dock; the intent (want-hidden) is unchanged, so
    // cancelling the older timers loses nothing.
    for (const timer of this._dockReassertTimers) {
      clearTimeout(timer);
    }
    this._dockReassertTimers = [];
    this.reassertAllContentProtection();
    const focusWindow = this.windowHelper.getMainWindow();
    this._enforceDockState(true, focusWindow, 0, maxAttempts);
  }

  // Re-drive the Dock to whatever the settings want after an operation that can
  // reveal a hidden tile (a launcher show, an app activation, a process.title
  // write). Undetectable mode delegates to reassertUndetectableStealth() above,
  // unchanged. Outside it, "Hide Dock icon" (#786) runs the same self-verifying
  // loop with wantUndetectable=false, so the tile is re-hidden while the tray,
  // content protection and focus behaviour stay those of normal mode. With
  // neither setting on it does nothing — a normal user's Dock is never touched.
  public reassertDockPolicy(maxAttempts: number = DOCK_ENFORCE_MAX_ATTEMPTS): void {
    if (process.platform !== 'darwin') return;
    if (this.isUndetectable) {
      this.reassertUndetectableStealth(maxAttempts);
      return;
    }
    if (!this.hideDockIcon) return;
    for (const timer of this._dockReassertTimers) {
      clearTimeout(timer);
    }
    this._dockReassertTimers = [];
    this._enforceDockState(false, this.windowHelper.getMainWindow(), 0, maxAttempts);
  }

  public getHideDockIcon(): boolean {
    // Windows has no Dock: report the setting as off there rather than a value
    // that changes nothing.
    return process.platform === 'darwin' && this.hideDockIcon;
  }

  /**
   * macOS "Hide Dock icon" (#786). Persists the choice, then converges the Dock
   * through the same debounced, self-verifying path the undetectable toggle
   * uses. Returns false off macOS (nothing is saved there), so the caller can
   * report the platform rather than pretend it applied.
   */
  public setHideDockIcon(enabled: boolean): boolean {
    if (process.platform !== 'darwin') return false;
    this.hideDockIcon = enabled;
    SettingsManager.getInstance().set('hideDockIcon', enabled);
    console.log(`[AppState] hideDockIcon set to ${enabled}`);

    // In undetectable mode the tile is hidden either way; nothing to drive.
    // The setting takes effect when undetectable is turned off.
    if (this.isUndetectable) return true;

    // Same debounce as setUndetectable: a fast on/off/on burst collapses into
    // one settled Dock transition instead of churning the activation policy.
    if (this._dockDebounceTimer) {
      clearTimeout(this._dockDebounceTimer);
      this._dockDebounceTimer = null;
    }
    for (const timer of this._dockReassertTimers) {
      clearTimeout(timer);
    }
    this._dockReassertTimers = [];
    this._dockDebounceTimer = setTimeout(() => {
      this._dockDebounceTimer = null;
      this._enforceDockState(this.isUndetectable, this.windowHelper.getMainWindow(), 0);
    }, 350);
    return true;
  }

  // --- Mouse Passthrough (Adapted from public PR #113 — verify premium interaction) ---
  private overlayMousePassthrough: boolean = false;

  public setOverlayMousePassthrough(state: boolean): void {
    const decision = decideToggle(this.overlayMousePassthrough, state);

    // RC-2 fix (see setUndetectable): always reconcile the renderer with the
    // authoritative state, even on a no-op, so the UI can never stay desynced.
    if (!decision.changed) {
      this._broadcastToAllWindows('overlay-mouse-passthrough-changed', this.overlayMousePassthrough);
      return;
    }

    console.log(`[Overlay] setOverlayMousePassthrough(${state}) called`);

    // Click-through is refused when its exit shortcut cannot fire (issue #845):
    // the overlay could then be neither clicked nor reached by a key.
    if (state && !this.armClickThroughExit()) {
      this._broadcastToAllWindows('overlay-mouse-passthrough-changed', false);
      return;
    }

    this.overlayMousePassthrough = state;
    // A comparison, and a write on the next turn; touches no window.
    tellClickThrough(state);
    if (!state) {
      try {
        KeybindManager.getInstance().setClickThroughActive(false);
      } catch (err) {
        console.error('[Main] setClickThroughActive(false) on passthrough toggle threw:', err);
      }
    }
    this.windowHelper.syncOverlayInteractionPolicy();

    // Immediately revalidate global shortcuts after the window interaction-policy
    // changes.  The OS can silently drop Carbon/IOKit hotkey registrations when
    // window focusability or visibility changes; revalidating surgically
    // re-registers any that were lost without clobbering the others.
    //
    // Wrapped for the same reason as the resume/unlock/display callers: shortcut
    // recovery is a best-effort side task of toggling passthrough, and must never
    // be able to take the main process — or the toggle itself — down with it.
    try {
      KeybindManager.getInstance().revalidateShortcuts();
    } catch (err) {
      console.error('[Main] revalidateShortcuts on passthrough toggle threw:', err);
    }

    this._broadcastToAllWindows('overlay-mouse-passthrough-changed', state);
  }

  // Readies the click-through exit shortcut (with global shortcuts off it is
  // registered only while click-through is on; a dropped hot key is restored)
  // and says whether it can fire. If not, the registration is given back and the caller refuses.
  // A check that throws allows click-through, as before this check existed.
  private armClickThroughExit(): boolean {
    const exitId = 'general:toggle-mouse-passthrough';
    try {
      const keybinds = KeybindManager.getInstance();
      const hotkeyRegistered = keybinds.armClickThroughExitHotkey();
      const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
      const live = clickThroughExitLive({
        platform: process.platform,
        hotkeyRegistered,
        hookSwallowsChord: StealthKeyboardManager.getInstance().guardSwallowsAppChord(exitId),
      });
      if (!live) {
        keybinds.setClickThroughActive(false);
        console.warn(`[Overlay] Click-through refused: its exit shortcut (${keybinds.getKeybind(exitId) || 'unbound'}) cannot fire, likely held by another app.`);
      }
      return live;
    } catch (err) {
      console.error('[Main] click-through exit check threw; allowing click-through:', err);
      return true;
    }
  }

  public toggleOverlayMousePassthrough(): boolean {
    this.setOverlayMousePassthrough(!this.overlayMousePassthrough);
    // The state it ended in: turning on can be refused (armClickThroughExit).
    return this.overlayMousePassthrough;
  }

  public getOverlayMousePassthrough(): boolean {
    return this.overlayMousePassthrough;
  }

  public getVerboseLogging(): boolean {
    return this._verboseLogging;
  }

  public setVerboseLogging(enabled: boolean): boolean {
    this._verboseLogging = enabled;
    setVerboseLoggingFlag(enabled);

    // A degraded store REFUSES writes. Returning the result rather than
    // dropping it is what stops the UI reporting success on a setting that
    // reverts at restart — see RefusedSettingWriteReported2026_08_21.
    const settings = SettingsManager.getInstance();
    const persisted = settings.set('verboseLogging', enabled);

    // Structured per-turn JSONL follows the switch, but contextDebugLevel is
    // an INDEPENDENT three-value setting with its own selector in Intelligence
    // settings (context-debug:set-level). Writing it unconditionally here
    // would wipe whatever the user chose there. Raise it only when turning
    // logging ON, and on the way out restore exactly what we displaced.
    try {
      if (enabled) {
        const current = settings.getContextDebugLevel();
        if (current !== 'verbose') {
          settings.set('contextDebugLevelBeforeVerbose', current);
          settings.setContextDebugLevel('verbose');
        }
      } else {
        const displaced = settings.get('contextDebugLevelBeforeVerbose');
        if (displaced) {
          settings.setContextDebugLevel(displaced);
          settings.set('contextDebugLevelBeforeVerbose', undefined);
        }
      }
    } catch (e: any) {
      console.warn(`[AppState] contextDebugLevel sync failed: ${e?.message || e}`);
    }

    console.log(`[AppState] verboseLogging set to ${enabled} (persisted=${persisted})`);
    // Notify all renderer windows so they can start/stop forwarding their console output
    this.broadcast('verbose-logging-changed', enabled);
    return persisted;
  }

  public getAmbientChatEnabled(): boolean {
    return this._ambientChatEnabled;
  }

  public isMeetingWithoutAudio(): boolean {
    return this._meetingWithoutAudio;
  }

  private setMeetingWithoutAudio(withoutAudio: boolean): void {
    if (this._meetingWithoutAudio === withoutAudio) return;
    this._meetingWithoutAudio = withoutAudio;
    this.sendToMeetingSurfaces('meeting-audio-capture', { withoutAudio });
  }

  public setAmbientChatEnabled(enabled: boolean): void {
    this._ambientChatEnabled = enabled;
    SettingsManager.getInstance().set('ambientChatEnabled', enabled);
    console.log(`[AppState] ambientChatEnabled set to ${enabled}`);
    if (!enabled) void this.startAudioForMeetingWithoutAudio();
  }

  /**
   * Ambient AI Chat turned off during a meeting that started with it on (the
   * overlay's "Turn on mic"): give the meeting the capture its start skipped,
   * on the devices the meeting asked for, as the meeting start would. Queued
   * behind any mic switch so a double click cannot build the pipeline twice.
   * startCaptureChannels clears _meetingWithoutAudio, which drops the overlay's
   * "Mic is off" banner, and starts the rest (meetingHearsNow).
   */
  private startAudioForMeetingWithoutAudio(): Promise<unknown> {
    const run = async (): Promise<void> => {
      if (!this.isMeetingActive || !this._meetingWithoutAudio) return;
      const generation = this._meetingGeneration;
      const current = () => generation === this._meetingGeneration && this.isMeetingActive && this._meetingWithoutAudio;
      const micAllowed = await ensureMacMicrophoneAccess('ambient chat off');
      // 2026-12-17 (plan C3): the answer to that prompt, as permission_state when it changed.
      require('./services/telemetry/accountEvents').checkPermissions('request');
      if (!micAllowed) {
        this.sendAudioCaptureFailed({
          channel: 'mic',
          message: formatPermissionMessage('mic-denied'),
          titleKey: permissionTitleKey('mic-denied'),
          attempt: 0,
          maxAttempts: 0,
          terminal: true,
          stuck: false,
        });
        return;
      }
      if (!current()) return;
      console.log('[Main] Ambient AI Chat turned off mid-meeting — starting mic/system audio capture.');
      // ponytail: the speech engines pre-warmed at launch are reused and keep
      // the voice labels last applied to them (applyVoiceLabels runs only at
      // meeting start); a Settings › Audio label change since launch waits for
      // the next meeting.
      // setupSystemAudioPipeline alone opens the system defaults; build the
      // captures on the meeting's devices first (as reconfigureSttProvider does).
      const meetingAudio = this._meetingAudioRequest;
      if (meetingAudio && !this.systemAudioCapture && !this.microphoneCapture) {
        await this.reconfigureAudio(
          await this.followedInputDeviceId(meetingAudio.inputDeviceId),
          await this.connectedOutputDeviceId(meetingAudio.outputDeviceId),
          { start: false },
        );
      }
      if (current()) await this.setupSystemAudioPipeline();
      if (current()) {
        this.startCaptureChannels('ambientChatOff');
        this.sttClientsReplaced();
      } else if (!this.isMeetingActive) {
        // Stop landed during the setup: release what it built for nobody.
        this.releaseOrphanedRebuild();
      }
    };
    const next = this._inputSwitchChain.then(run, run);
    this._inputSwitchChain = next.catch((err) => console.error('[Main] Starting audio after Ambient AI Chat off failed:', err));
    return this._inputSwitchChain;
  }

  public getStealthShortcutGuardEnabled(): boolean {
    try { return SettingsManager.getInstance().get('stealthShortcutGuard') !== false; } catch { return true; }
  }

  /**
   * Toggle the Windows shortcut-guard (always-on hook that swallows the
   * app's own chords so they can't leak while stealth typing is off). Persists
   * the setting and applies it live. No-op effect off Windows (the runtime side
   * short-circuits), but the preference still persists.
   */
  public setStealthShortcutGuardEnabled(enabled: boolean): void {
    SettingsManager.getInstance().set('stealthShortcutGuard', enabled);
    console.log(`[AppState] stealthShortcutGuard set to ${enabled}`);
    if (process.platform === 'win32') {
      try {
        const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
        StealthKeyboardManager.getInstance().setShortcutGuardEnabled(enabled);
      } catch (e) {
        console.error('[AppState] failed to apply stealthShortcutGuard at runtime:', e);
      }
    }
  }

  public getAutoAnswerEnabled(): boolean {
    return this._autoAnswerEnabled;
  }

  /**
   * Returns whether the value was PERSISTED. SettingsManager.set refuses when
   * the store is degraded (R-15); the in-memory flag is left untouched in that
   * case so memory, disk and the renderer's toggle cannot disagree.
   */
  /** Who may run Auto Answer now (autoAnswerAccess.ts): Pro/trial, or free + current sharing consent. */
  public getAutoAnswerAccess(): AutoAnswerAccess {
    const { autoAnswerAccess } = loadAutoAnswerPremium();
    let proOrTrial = false;
    try {
      const { isProOrTrialActive } = require('./services/proAccess') as typeof import('./services/proAccess');
      proOrTrial = isProOrTrialActive();
    } catch { /* no licence module: treated as free */ }
    // Any accepted Natively API key counts as paid for Auto Answer (Evin 2026-12-13).
    if (!proOrTrial) proOrTrial = this.acceptedNativelyKeyPresent();
    return autoAnswerAccess({ proOrTrial, consent: SettingsManager.getInstance().get('autoAnswerTrainingConsent') });
  }

  /** False in builds without the premium submodule: Auto Answer is not part of them. */
  public isAutoAnswerAvailable(): boolean {
    return loadAutoAnswerPremium().available;
  }

  /** The toggle is on AND the user may run Auto Answer. Everything that acts on Auto Answer asks this. */
  public isAutoAnswerActive(): boolean {
    if (!this._autoAnswerEnabled) return false;
    // Asked on every transcript segment: the licence/trial check reads the
    // trial clock (which can write the credential store), so the answer is
    // held for 5 s. A consent change clears it at once.
    const now = Date.now();
    if (this._autoAnswerAccessMemo && now - this._autoAnswerAccessMemo.at < 5_000) return this._autoAnswerAccessMemo.allowed;
    let allowed = false;
    try { allowed = this.getAutoAnswerAccess().allowed; } catch { allowed = false; }
    this._autoAnswerAccessMemo = { at: now, allowed };
    return allowed;
  }
  private _autoAnswerAccessMemo: { at: number; allowed: boolean } | null = null;

  /** Record (or, with null, withdraw) the user's agreement to share Auto Answer meeting transcripts. */
  public setAutoAnswerTrainingConsent(granted: boolean): boolean {
    const { newTrainingConsent } = loadAutoAnswerPremium();
    const persisted = SettingsManager.getInstance().set('autoAnswerTrainingConsent', granted ? newTrainingConsent() : null);
    if (!persisted) return false;
    this._autoAnswerAccessMemo = null;
    // Withdrawn and not Pro: the next decision is already refused by
    // isAutoAnswerActive(); drop anything already armed too.
    if (!granted && !this.getAutoAnswerAccess().allowed) this.cancelAutoAnswer();
    try { if (!granted) this.trainingUploader().withdraw(); else void this.trainingUploader().flush(); } catch { /* best effort */ }
    console.log(`[AppState] autoAnswerTrainingConsent ${granted ? 'granted' : 'withdrawn'}`);
    // A free user who now shares may have the model (Evin 2026-12-13); withdrawn, the file stays.
    if (granted) this.scheduleAutoAnswerModelInstall('sharing_on', 5_000);
    return true;
  }

  /**
   * The Auto Answer offer card (autoAnswerOffer.ts, Evin 2026-12-13): remembered after a key or
   * licence is activated ('paid') or own keys are chosen ('free'), shown by the launcher.
   */
  public noteAutoAnswerOffer(event: import('./services/autoAnswerOffer').AutoAnswerOfferEvent): void {
    try {
      const { offerForEvent } = require('./services/autoAnswerOffer') as typeof import('./services/autoAnswerOffer');
      const kind = offerForEvent(event);
      // The trial is over and its own switch-on no longer runs (free needs sharing): back to off, so
      // Settings does not read "on" while nothing answers. The free card switches it on again.
      if (event === 'own_keys_chosen' && SettingsManager.getInstance().get('autoAnswerOnByTrial') && !this.getAutoAnswerAccess().allowed) {
        this.setAutoAnswerEnabled(false);
      }
      if (!SettingsManager.getInstance().set('autoAnswerOfferPending', kind)) return;
      console.log(`[AutoAnswer] offer card queued: ${kind} (${event})`);
      // A purchase: the model downloads in the background (Evin 2026-12-13; skipped unless eligible).
      if (kind === 'paid') this.scheduleAutoAnswerModelInstall('purchase', 5_000);
      this._broadcastToAllWindows('auto-answer:offer-changed', { offer: this.getAutoAnswerOffer() });
    } catch { /* an offer, never a blocker */ }
  }

  /** The offer card to show now, or null. A moot offer (nothing left to offer) is forgotten here. */
  public getAutoAnswerOffer(): import('./services/autoAnswerOffer').AutoAnswerOfferKind | null {
    try {
      const { offerState } = require('./services/autoAnswerOffer') as typeof import('./services/autoAnswerOffer');
      const sm = SettingsManager.getInstance();
      const pending = sm.get('autoAnswerOfferPending');
      const st = offerState({
        pending,
        available: this.isAutoAnswerAvailable(),
        autoAnswerEnabled: this.getAutoAnswerEnabled(),
        access: this.getAutoAnswerAccess(),
        paid: this.paidForAutoAnswer(),
      });
      if (st.moot && pending != null) sm.set('autoAnswerOfferPending', null);
      return st.show;
    } catch { return null; }
  }

  /**
   * The offer card's main button. `shown` is the card the user saw: when it is no longer the card
   * to show, nothing is recorded. Paid: Auto Answer on, sharing only if the box stayed ticked.
   * Free: the button is "share and turn on". The ONLY place the card records consent.
   */
  public acceptAutoAnswerOffer(shown: unknown, share: unknown): { success: boolean; error?: string } {
    // The user's click on the card: Auto Answer switched on here is theirs
    // (setting_changed by:'user'). Synchronous, so the mark ends with it.
    return asUser(() => {
      const { acceptPlan } = require('./services/autoAnswerOffer') as typeof import('./services/autoAnswerOffer');
      const plan = acceptPlan(shown, this.getAutoAnswerOffer(), share);
      if (!plan.ok) return { success: false, error: plan.error };
      if (plan.recordConsent && !this.setAutoAnswerTrainingConsent(true)) return { success: false, error: 'settings_unavailable' };
      if (!this.getAutoAnswerAccess().allowed) return { success: false, error: 'not_allowed' };
      if (plan.turnOn && !this.setAutoAnswerEnabled(true)) return { success: false, error: 'settings_unavailable' };
      this.clearAutoAnswerOffer();
      return { success: true };
    });
  }

  /** "Never": the card is done. "Not now" keeps it for the ledger to bring back. Records nothing. */
  public closeAutoAnswerOffer(never: boolean): void {
    if (never) this.clearAutoAnswerOffer();
  }

  private clearAutoAnswerOffer(): void {
    try { SettingsManager.getInstance().set('autoAnswerOfferPending', null); } catch { /* settings degraded */ }
    this._broadcastToAllWindows('auto-answer:offer-changed', { offer: null });
  }

  /** A Natively API key the server accepted, still saved: paid for Auto Answer, whatever the plan (Evin 2026-12-13). */
  public rememberAcceptedNativelyKey(key: string): void {
    try {
      const { withAcceptedKey, acceptedFingerprints, keyFingerprint } = require('./services/autoAnswerOffer') as typeof import('./services/autoAnswerOffer');
      const sm = SettingsManager.getInstance();
      const marker = sm.get('autoAnswerAcceptedKeyFingerprint');
      if (acceptedFingerprints(marker).includes(keyFingerprint(key))) return;
      sm.set('autoAnswerAcceptedKeyFingerprint', withAcceptedKey(marker, key));
      // A paid user now: the model downloads in the background (Evin 2026-12-13).
      this.scheduleAutoAnswerModelInstall('key_accepted', 5_000);
      // A paid card waiting for this (a key whose first check failed): the launcher looks again.
      this._broadcastToAllWindows('auto-answer:offer-changed', { offer: this.getAutoAnswerOffer() });
    } catch { /* settings degraded: the key still works, Auto Answer falls back to Pro-or-sharing */ }
  }

  /** The server refused this key (401/403: cancelled, switched off): it no longer counts as paid for Auto Answer. */
  public forgetAcceptedNativelyKey(key: string): void {
    try {
      const { withoutAcceptedKey, acceptedFingerprints, keyFingerprint } = require('./services/autoAnswerOffer') as typeof import('./services/autoAnswerOffer');
      const sm = SettingsManager.getInstance();
      const marker = sm.get('autoAnswerAcceptedKeyFingerprint');
      if (acceptedFingerprints(marker).includes(keyFingerprint(key))) sm.set('autoAnswerAcceptedKeyFingerprint', withoutAcceptedKey(marker, key));
    } catch { /* settings degraded */ }
  }

  private acceptedNativelyKeyPresent(): boolean {
    try {
      const { acceptedKeyCounts } = require('./services/autoAnswerOffer') as typeof import('./services/autoAnswerOffer');
      const { CredentialsManager } = require('./services/CredentialsManager');
      const cm = CredentialsManager.getInstance();
      // The key IN USE only (review 2026-12-14): an ended pack held beside it no longer counts.
      return acceptedKeyCounts(SettingsManager.getInstance().get('autoAnswerAcceptedKeyFingerprint'), cm.getNativelyApiKey?.());
    } catch { return false; }
  }

  /** Paid for real (review 2026-12-14): a Pro licence, or the accepted Natively key in use. Not a trial, not sharing. */
  private paidForAutoAnswer(): boolean {
    try {
      const { isLicencePremium } = require('./services/proAccess') as typeof import('./services/proAccess');
      if (isLicencePremium()) return true;
    } catch { /* no licence module */ }
    return this.acceptedNativelyKeyPresent();
  }

  /** Auto Answer the trial switched on, after the trial, with nothing allowing it: back to off (autoAnswerTrialDefault.ts). */
  private standDownTrialAutoAnswer(reason: string): boolean {
    try {
      // A credential store that exists but could not be read hides the trial and the key: never
      // switch a paying user's Auto Answer off on that.
      if (require('./services/CredentialsManager').CredentialsManager.getInstance().mayLackStoredKeys?.() === true) return false;
      const { trialAutoAnswerStandsDown } = require('./services/autoAnswerTrialDefault') as typeof import('./services/autoAnswerTrialDefault');
      const { trialTimeIsUp } = require('./services/proAccess') as typeof import('./services/proAccess');
      const down = trialAutoAnswerStandsDown({
        enabled: this.getAutoAnswerEnabled(),
        onByTrial: SettingsManager.getInstance().get('autoAnswerOnByTrial') === true,
        trialActive: !trialTimeIsUp(),
        allowed: this.getAutoAnswerAccess().allowed,
      });
      if (!down || !this.setAutoAnswerEnabled(false)) return false;
      console.log(`[AutoAnswer] trial over: Auto Answer the trial switched on is off again (${reason})`);
      return true;
    } catch { return false; }
  }

  /**
   * During the free trial Auto Answer is on (Evin 2026-12-13) unless the user switched it
   * themselves (autoAnswerTrialDefault.ts). Asked at launch and when a trial starts.
   */
  public maybeTurnOnAutoAnswerForTrial(reason: string): boolean {
    try {
      const { trialTurnsAutoAnswerOn } = require('./services/autoAnswerTrialDefault') as typeof import('./services/autoAnswerTrialDefault');
      const { trialTimeIsUp } = require('./services/proAccess') as typeof import('./services/proAccess');
      const on = trialTurnsAutoAnswerOn({
        stored: SettingsManager.getInstance().get('autoAnswerEnabled'),
        trialActive: !trialTimeIsUp(),
        available: this.isAutoAnswerAvailable(),
      });
      if (!on || !this.setAutoAnswerEnabled(true)) return false;
      SettingsManager.getInstance().set('autoAnswerOnByTrial', true);
      console.log(`[AutoAnswer] switched on for the free trial (${reason})`);
      return true;
    } catch { return false; }
  }

  public setAutoAnswerEnabled(enabled: boolean): boolean {
    const persisted = SettingsManager.getInstance().set('autoAnswerEnabled', enabled);
    if (!persisted) {
      console.warn(`[AppState] autoAnswerEnabled=${enabled} NOT persisted — settings store degraded; keeping ${this._autoAnswerEnabled}`);
      return false;
    }
    const wasOn = this._autoAnswerEnabled;
    this._autoAnswerEnabled = enabled;
    // Any switch but the trial's own (which marks itself right after) is the user's choice.
    try { if (SettingsManager.getInstance().get('autoAnswerOnByTrial')) SettingsManager.getInstance().set('autoAnswerOnByTrial', false); } catch { /* settings degraded */ }
    tellSettingChange('auto_answer', wasOn, enabled);
    // Drop anything already armed: turning the toggle off mid-meeting must not
    // let one more auto-answer land a second later.
    if (!enabled) this.cancelAutoAnswer();
    else if (this.isMeetingActive) { try { if (this.isAutoAnswerActive()) this.autoAnswerDecider().warmUp(); } catch { /* optional */ } }
    else this.scheduleAutoAnswerModelInstall('auto_answer_enabled', 5_000);
    console.log(`[AppState] autoAnswerEnabled set to ${enabled}`);
    return true;
  }

  public setDisguise(mode: 'terminal' | 'settings' | 'activity' | 'none'): void {
    mode = normalizeDisguiseMode(mode);
    this.disguiseMode = mode;
    SettingsManager.getInstance().set('disguiseMode', mode);
    // A disguise blocks the "Still in a meeting?" notification; one already up goes.
    if (mode !== 'none') try { this.stillListeningToast.close() } catch { /* best-effort */ }

    // NO runtime activation-policy churn here — and this is deliberate.
    //
    // Duplicate Dock tiles come from activation-policy churn (rapid
    // regular↔accessory/UIElement flips), not from the rename — see
    // utils/macDockPolicy.ts. The old code bracketed this rename in
    // accessory→regular "to be safe", but that round-trip is exactly such a flip,
    // and it also deactivates the whole application for a tick — the
    // always-on-top overlay/launcher windows leave the foreground layer and snap
    // back, producing a visible disappear/reappear flicker on every disguise
    // switch. With no policy change the app never deactivates, so there is also
    // nothing to re-focus.
    //
    // Stealth: the Settings UI locks the disguise picker while undetectable is
    // on, and _applyDisguise() skips app.setName()/app.dock.setIcon() and
    // re-hides the tile after its process.title write if it ever runs then.
    this._applyDisguise(mode);
  }

  public applyInitialDisguise(): void {
    this._applyDisguise(this.disguiseMode);
  }

  /** Windows: the taskbar ID (and so icon and grouping) of one window. */
  public applyTaskbarIdentity(win: BrowserWindow, mode = this.disguiseMode): void {
    if (process.platform !== 'win32' || win.isDestroyed()) return;
    win.setAppDetails({ appId: appUserModelIdForDisguise(mode, app.isPackaged) });
  }

  // Attach (idempotently) a page-title-updated guard to a window: while
  // undetectable, the renderer's <title> ("Natively") must not override the
  // disguise window title. The page loads async (after createWindow), and
  // Electron's default page-title-updated behaviour pushes the HTML <title>
  // into the window title, clobbering the disguise — a proctor enumerating
  // window titles would read "Natively". In normal mode the guard is inert:
  // the page title "Natively" is the expected title there.
  public guardWindowTitle(win: BrowserWindow | null | undefined): void {
    if (!win || win.isDestroyed()) return;
    const wc = win.webContents;
    const marker = wc as unknown as { __nativelyTitleGuard?: boolean };
    if (marker.__nativelyTitleGuard) return;
    marker.__nativelyTitleGuard = true;
    wc.on('page-title-updated', createPageTitleGuard({
      isUndetectable: () => this.isUndetectable,
      disguiseTitle: () => disguiseAppName(this.disguiseMode, process.platform).trim(),
      setTitle: (title) => { if (!win.isDestroyed()) win.setTitle(title); },
    }));
  }

  // Periodic content-protection backstop while undetectable (Final Round's
  // StealthService pattern: creation hook + show/restore listeners + a 500ms
  // idempotent re-apply loop). setContentProtection is set-once per window but
  // silently undoable — activation-policy flips (dock hide/show) reset
  // sharingType, and a lost creation-hook registration leaves a window bare.
  // The loop only runs while undetectable and never throws; see
  // utils/stealthProtection.ts.
  private _stealthProtection = createStealthProtectionLoop({
    isUndetectable: () => this.isUndetectable,
    getWindows: () => this.stealthProtectedWindows(),
  });

  /** All windows under content-protection while undetectable. */
  private stealthProtectedWindows(): Array<{ label: string; win: unknown }> {
    return [
      { label: 'launcher', win: this.windowHelper.getLauncherWindow() },
      { label: 'overlay', win: this.windowHelper.getOverlayWindow() },
      { label: 'overlay-pill', win: this.windowHelper.getPillWindow() },
      { label: 'overlay-toggle', win: this.windowHelper.getToggleWindow() },
      { label: 'settings', win: this.settingsWindowHelper.getSettingsWindow() },
      { label: 'model-selector', win: this.modelSelectorWindowHelper.getWindow() },
      { label: 'cropper', win: this.cropperWindowHelper.getCropperWindow() },
      { label: 'notes', win: this.notesWindowHelper.getWindow() },
    ];
  }

  /** Attach show/restore content-protection guards to one window (idempotent). */
  public guardWindowProtection(win: BrowserWindow | null | undefined): void {
    this._stealthProtection.attachWindow(win);
  }

  /** Start the periodic re-assertion loop. Idempotent; stealth-only. */
  public startStealthProtectionLoop(): void {
    this._stealthProtection.start();
  }

  /** Stop the periodic re-assertion loop. Idempotent. */
  public stopStealthProtectionLoop(): void {
    this._stealthProtection.stop();
  }

  private _applyDisguise(mode: 'terminal' | 'settings' | 'activity' | 'none'): void {
    const appName = disguiseAppName(mode, process.platform);
    const isWin = process.platform === 'win32';
    const isMac = process.platform === 'darwin';

    // macOS 'none' is the macOS-drawn render of assets/Natively.icon, not full-bleed icon.png — see utils/disguiseIcon.ts.
    const iconRelativePath = disguiseIconRelativePath(mode, process.platform);
    const iconPath = app.isPackaged
      ? path.join(process.resourcesPath, iconRelativePath)
      : path.join(app.getAppPath(), iconRelativePath);

    console.log(`[AppState] Applying disguise: ${mode} (${appName}) on ${process.platform}`);

    // 1. Update process title (affects Activity Monitor / Task Manager).
    // On macOS this write re-checks the app in with LaunchServices, which
    // UNHIDES a hidden Dock tile — see planDisguiseTitleWrites below.
    // "Hide Dock icon" (#786) keeps the tile hidden outside undetectable too.
    const titlePlan = planDisguiseTitleWrites(process.platform, this.isUndetectable, this.hideDockIcon);
    const titleWritten = !(titlePlan.skipUnchangedWrite && process.title === appName);
    if (titleWritten) process.title = appName;

    // 2. Update app name (affects macOS Menu / Dock label). On macOS
    // app.setName() only stores the name; still skipped when undetectable so the
    // stealth path makes no identity changes beyond the title above.
    if (!this.isUndetectable) {
      app.setName(appName);
    }

    if (isMac) {
      process.env.CFBundleName = appName.trim();
    }

    // 3. Update App User Model ID (Windows Taskbar grouping). Undisguised, it
    // is the installer shortcut's ID so the running window groups with a
    // pinned Natively instead of adding a second button; each disguise keeps
    // its own ID so it never groups with the real app. See windowsTaskbarPolicy.
    //
    // The disguise ID goes on each window (setAppDetails), never on the app:
    // Electron stamps the APP's ID onto "<exe product name>.lnk" whenever a
    // notification shows — the installer's own Natively.lnk — so a reminder
    // while disguised would re-point the real shortcut at the disguise. And
    // app.setAppUserModelId never reaches a window already on the taskbar,
    // which kept its old icon after a live switch.
    if (isWin) {
      app.setAppUserModelId(appUserModelIdForDisguise('none', app.isPackaged));
      for (const win of BrowserWindow.getAllWindows()) this.applyTaskbarIdentity(win, mode);
    }

    // 4. Update Icons
    if (fs.existsSync(iconPath)) {
      const image = nativeImage.createFromPath(iconPath);

      if (isMac) {
        // Skip dock icon update when dock is hidden to avoid potential flicker
        if (!this.isUndetectable) {
          // Packaged + undisguised keeps the live Liquid Glass bundle icon — see utils/disguiseIcon.ts.
          if (app.dock && !image.isEmpty() && shouldSetMacDockIcon(mode, app.isPackaged, this._macDockIconOverridden)) {
            app.dock.setIcon(image);  // app.dock is macOS-only (undefined elsewhere); isMac gated at 7244
            this._macDockIconOverridden = true;
          }
        }
      } else {
        // Windows/Linux: Update all window icons
        this.windowHelper.getLauncherWindow()?.setIcon(image);
        this.windowHelper.getOverlayWindow()?.setIcon(image);
        this.settingsWindowHelper.getSettingsWindow()?.setIcon(image);
      }
    } else {
      console.warn(`[AppState] Disguise icon not found: ${iconPath}`);
    }

    // 5. Update Window Titles. guardWindowTitle() keeps the renderer's
    // <title> ("Natively") from clobbering the disguise title while undetectable
    // (the page loads async, after this). In normal mode the guard is inert.
    const launcher = this.windowHelper.getLauncherWindow();
    if (launcher && !launcher.isDestroyed()) {
      this.guardWindowTitle(launcher);
      this.guardWindowProtection(launcher);
      launcher.setTitle(appName.trim());
      this.sendToWindow(launcher, 'disguise-changed', mode);
    }

    const overlay = this.windowHelper.getOverlayWindow();
    if (overlay && !overlay.isDestroyed()) {
      this.guardWindowTitle(overlay);
      this.guardWindowProtection(overlay);
      overlay.setTitle(appName.trim());
      this.sendToWindow(overlay, 'disguise-changed', mode);
    }

    const settingsWin = this.settingsWindowHelper.getSettingsWindow();
    if (settingsWin && !settingsWin.isDestroyed()) {
      this.guardWindowTitle(settingsWin);
      this.guardWindowProtection(settingsWin);
      settingsWin.setTitle(appName.trim());
      this.sendToWindow(settingsWin, 'disguise-changed', mode);
    }

    // Model-selector and cropper: same guard + disguise title. Both are born
    // outside _applyDisguise's original three, when the overlay first comes up or
    // on first use (utils/overlayCompanions.ts), possibly after the last disguise
    // apply (the browser-window-created handler guards those). Without
    // this they settle on the renderer's <title>Natively</title> while
    // undetectable. In normal mode the guard is inert and the title is the
    // expected "Natively".
    const modelSelectorWin = this.modelSelectorWindowHelper.getWindow();
    if (modelSelectorWin && !modelSelectorWin.isDestroyed()) {
      this.guardWindowTitle(modelSelectorWin);
      this.guardWindowProtection(modelSelectorWin);
      modelSelectorWin.setTitle(appName.trim());
      this.sendToWindow(modelSelectorWin, 'disguise-changed', mode);
    }

    const cropperWin = this.cropperWindowHelper.getCropperWindow();
    if (cropperWin && !cropperWin.isDestroyed()) {
      this.guardWindowTitle(cropperWin);
      this.guardWindowProtection(cropperWin);
      cropperWin.setTitle(appName.trim());
      this.sendToWindow(cropperWin, 'disguise-changed', mode);
    }

    // The notes window is created lazily, maybe after the last disguise apply.
    const notesWin = this.notesWindowHelper.getWindow();
    if (notesWin) {
      this.guardWindowTitle(notesWin);
      this.guardWindowProtection(notesWin);
      notesWin.setTitle(appName.trim());
      this.sendToWindow(notesWin, 'disguise-changed', mode);
    }

    // Cancel any stale forceUpdate timeouts from previous disguise changes
    for (const timer of this._disguiseTimers) {
      clearTimeout(timer);
    }
    this._disguiseTimers = [];

    // Periodically re-assert process.title only — it can drift on some systems.
    // NOTE: We intentionally do NOT call app.setName() here — it was already called
    // synchronously above, and repeated calls on macOS cause the system to briefly
    // show a second dock tile while re-registering the app identity.
    const scheduleUpdate = (ms: number) => {
      const ts = setTimeout(() => {
        process.title = appName;
        this._disguiseTimers = this._disguiseTimers.filter(t => t !== ts);
      }, ms);
      this._disguiseTimers.push(ts);
    };

    // Not while the macOS Dock must stay hidden: each re-assert unhides the
    // tile, and the +5000ms one landed after startup enforcement had finished,
    // leaving the icon up in undetectable mode for the rest of the session.
    if (titlePlan.scheduleReasserts) {
      scheduleUpdate(200);
      scheduleUpdate(1000);
      scheduleUpdate(5000);
    }

    // A write above has already unhidden the tile; hide it again now.
    // reassertDockPolicy() is reassertUndetectableStealth() in undetectable
    // mode, and re-hides the tile alone under "Hide Dock icon".
    if (titlePlan.reassertStealthAfterWrite && titleWritten) {
      this.reassertDockPolicy();
    }
  }

  // Helper: broadcast an IPC event to all windows
  private _broadcastToAllWindows(channel: string, ...args: any[]): void {
    const windows = [
      this.windowHelper.getMainWindow(),
      this.windowHelper.getLauncherWindow(),
      this.windowHelper.getOverlayWindow(),
      this.settingsWindowHelper.getSettingsWindow(),
      this.modelSelectorWindowHelper.getWindow(),
      this.notesWindowHelper.getWindow(),
    ];
    const sent = new Set<number>();
    for (const win of windows) {
      if (win && !win.isDestroyed() && !sent.has(win.id)) {
        sent.add(win.id);
        this.sendToWindow(win, channel, ...args);
      }
    }
  }

  public getDisguise(): string {
    return this.disguiseMode;
  }
}

// Application initialization

// ─── SINGLE-INSTANCE LOCK, THEN NATIVE ABI GUARD — BOTH AT MODULE SCOPE ─────
//
// Order is the whole point. `ensureNativeModuleAbi()` REBUILDS native modules
// (better-sqlite3, keytar) in dev when they were compiled against the system
// Node ABI instead of Electron's — the NODE_MODULE_VERSION crash you get after
// `npm rebuild`, `npm install --ignore-scripts`, or a system Node upgrade.
// Two instances running that rebuild concurrently corrupt each other's output;
// that has already broken a build here once. Taking the lock FIRST means the
// duplicate is gone before any rebuild can start.
//
// Both moved out of initializeApp() and above it: the lock has to be the first
// thing startup does, and the guard has to be able to abort startup before the
// app touches a native module. Nothing here may be async — a duplicate that
// yields to the event loop lives long enough to register a second tray icon on
// macOS Tahoe + Spotlight launches.
//
// The guard is cheap and self-limiting on the happy path: it require()s the two
// modules, returns immediately when the ABI matches, and NEVER rebuilds in a
// packaged build — there it logs and exits, because a packaged mismatch means
// the release pipeline shipped the wrong .node binaries and no runtime fix is
// honest.
/*
  Agent UI testing (CLAUDE.md, "Agent UI testing via CDP"). An agent-driven
  instance must not fight the developer's own app for the single-instance lock,
  and must not write into the real profile. scripts/dev-agent.mjs is the only
  thing that sets NATIVELY_AGENT_USER_DATA.

  Both concessions are gated on !app.isPackaged. A packaged build must keep the
  lock and the real profile whatever the environment says, or a stray env var in
  a user's shell would silently give them a second app writing to a throwaway
  directory — and CLAUDE.md forbids enabling this in packaged builds outright.
*/
// The packaged userData pin now lives in utils/pinUserData.ts, imported at the
// very top of this file — it must run before import-time readers (e.g.
// CredentialsManager), which an inline statement here could never beat. The
// dev-only agent override below still runs at module scope, after all imports,
// so it keeps winning over the pin.
const agentUserData = !app.isPackaged ? process.env.NATIVELY_AGENT_USER_DATA : undefined;
if (agentUserData) {
  // Before whenReady and before anything reads userData, or the log file and
  // the DB would already have been opened against the real profile.
  app.setPath('userData', agentUserData);
}

// Graphics acceleration off after a window crash loop (Windows, see
// utils/gpuFallback.ts). Here because it reads the profile (so after the
// override above) and can only be turned off before app ready.
const gpuOffThisRun: boolean = (() => {
  try {
    return applyGpuFallbackAtStartup({
      file: gpuFallbackPath(app.getPath('userData')),
      platform: process.platform,
      electronVersion: process.versions.electron,
      disable: () => app.disableHardwareAcceleration(),
      log: (line) => console.warn(line),
    }).apply;
  } catch {
    return false;
  }
})();
if (gpuOffThisRun) {
  try {
    const { LifecycleTracker } = require('./utils/lifecycleTracker');
    LifecycleTracker.getInstance().noteGpuOff();
  } catch { /* telemetry only */ }
}

/** A crash loop: hardware acceleration off from the next launch (Windows). Never throws. */
function recordGpuFallbackSafely(reason: GpuFallbackReason): GpuRecordOutcome | null {
  try {
    const outcome = recordGpuFallback({
      file: gpuFallbackPath(app.getPath('userData')),
      platform: process.platform,
      electronVersion: process.versions.electron,
      appVersion: app.getVersion(),
      reason,
      runningWithGpuOff: gpuOffThisRun,
    });
    logToFile(`[GpuFallback] ${reason}: ${outcome}${outcome === 'recorded' ? ' (graphics acceleration off from the next launch)' : ''}`);
    return outcome;
  } catch {
    return null;
  }
}
const gpuCrashLoop = new GpuCrashLoopDetector();

// Skipping the lock is what lets an agent instance run beside the developer's.
const gotSingleInstanceLock = agentUserData ? true : app.requestSingleInstanceLock();
_startupLogLock = gotSingleInstanceLock ? 'held' : 'lost';
logStartupPhase('single-instance-lock', {
  gotLock: gotSingleInstanceLock,
  agentMode: Boolean(agentUserData),
});
if (!gotSingleInstanceLock) {
  console.log('[Main] Another instance is already running. Exiting this instance.');
  // process.exit(0), not app.quit() and not app.exit(0). app.quit() before
  // whenReady can be deferred or no-op'd (it tries to close all windows first,
  // and none exist yet). This path must terminate synchronously and
  // unconditionally, before the ABI guard below can run in a second process.
  process.exit(0);
}

// Windows: Electron ends the app before its first window when the sandbox may
// not read the install folder; the missing permission is added first
// (utils/installDirAccess.ts). After the lock: a second instance never gets ready.
const installDirInput = (): InstallDirInput => ({
  platform: process.platform,
  packaged: app.isPackaged,
  installDir: path.dirname(process.execPath),
  userDataDir: app.getPath('userData'),
  version: app.getVersion(),
});
repairInstallDirAccess({ ...installDirInput(), log: (line) => console.warn(line) });

// Native crashes write a minidump from here on, in every process; the app reads
// each one at its next scan and reports a content-free summary
// (diagnostics/crashReports.ts). After the lock, so a second instance that
// exits above starts nothing, and after the userData override above, which the
// dump folder follows. Before app ready, so the GPU and every window are watched.
const RUN_STARTED_AT_MS = Date.now();
startCrashReporter((line) => console.warn(line));
// Which local models are loaded, for the crash notes, the freeze watch and the
// lifecycle marker (a run that vanishes says so).
try {
  onLocalModelsChanged((models, modelIds) => {
    updateDiagnosticState({ models, modelIds });
    try { require('./utils/lifecycleTracker').LifecycleTracker.getInstance().noteModels(models, modelIds); } catch { /* telemetry only */ }
  });
} catch { /* diagnostics only */ }

let crashScanTimer: ReturnType<typeof setTimeout> | null = null;
let crashScanDueAt = 0;
let crashScanAskedAt = 0;
// One helper can crash thousands of times in a run: a few reports say it all.
const childGoneRepeats = createRepeatGate();
const nativeCrashRepeats = createRepeatGate([1, 2, 3, 4, 5, 10, 100, 1000]);
/**
 * Reads new crash dumps after `delayMs` (debounced: a later request moves the
 * scan later, so a burst of crashes is read once, after the last; crashes that
 * never stop move it by a minute at most). Never throws.
 */
function scheduleCrashScan(delayMs: number): void {
  try {
    const now = Date.now();
    if (!crashScanTimer) crashScanAskedAt = now;
    const due = crashScanDueAtFor({ now, delayMs, firstAskedAt: crashScanAskedAt, dueAt: crashScanTimer ? crashScanDueAt : 0 });
    if (crashScanTimer && due <= crashScanDueAt) return;
    if (crashScanTimer) clearTimeout(crashScanTimer);
    crashScanDueAt = due;
    crashScanTimer = setTimeout(() => {
      crashScanTimer = null;
      void scanCrashDumps({
        platform: process.platform,
        crashDumpsDir: app.getPath('crashDumps'),
        userDataDir: app.getPath('userData'),
        runStartedAtMs: RUN_STARTED_AT_MS,
        report: (props) => {
          try {
            if (!nativeCrashRepeats(props)) return;
            require('./services/telemetry/TelemetryService').telemetryService.track({ name: 'native_crash', ...(props.exception === DUMP_WITHOUT_CRASH ? {} : { status: 'error' }), properties: props });
          } catch { /* telemetry only */ }
        },
        log: (line) => logToFile(line),
      });
    }, due - now);
    crashScanTimer.unref?.();
  } catch { /* diagnostics only */ }
}

const freezeStateOf = (s: DiagnosticState): FreezeState => ({ meeting: s.meeting, models: s.models, modelIds: s.modelIds, phase: s.phase });

/** How the last launch ended, when not the normal way (telemetry/previousRun.ts), and this launch's id for the next one. Never throws. */
function reportPreviousRunSafely(): void {
  try {
    const tracker = require('./utils/lifecycleTracker').LifecycleTracker.getInstance();
    const id = require('./services/telemetry/desktopRelay').launchId();
    const before = tracker.readPreviousSessionMarker();
    tracker.noteLaunchId(id);
    let bootAt: number | null = null;
    try { bootAt = Date.now() - os.uptime() * 1000; } catch { /* unknown */ }
    let freeze = null;
    try { freeze = takePreviousRunFreeze(app.getPath('userData')); } catch { /* none */ }
    require('./services/telemetry/previousRun').reportPreviousRun(before, summarizeRunEnd(before, app.getVersion(), { lastLogAt: tracker.getPriorLogWrite(), bootAt, freeze }), freeze);
  } catch { /* telemetry only */ }
}

/** Whether anyone is at the computer, and its last sleep, wake, lock or unlock: a freeze nobody saw is another one. */
function computerStateNow(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  try { out.computer_state = require('electron').powerMonitor.getSystemIdleState(60); } catch { /* unknown */ }
  try {
    const power = require('./utils/lifecycleTracker').LifecycleTracker.getInstance().lastPowerEvent();
    if (power) { out.power_event = power.event; out.power_event_sec = secondsSince(Date.parse(power.at)); }
  } catch { /* unknown */ }
  return out;
}

/** The native module's file for the freeze watch's thread, once it knows which thread is the main one; null without it. */
function mainStackSource(): string | null {
  try {
    const native = loadNativeModule();
    if (typeof native?.noteMainThread !== 'function') return null;
    native.noteMainThread();
    return nativeModuleFile();
  } catch { return null; }
}

/** The main-thread freeze watch (diagnostics/freezeWatch.ts), once startup is done. Never throws. */
function startFreezeWatchSafely(): void {
  try {
    const userDataDir = app.getPath('userData');
    const started = startFreezeWatch({
      userDataDir,
      pid: process.pid,
      runStartedAt: new Date(RUN_STARTED_AT_MS).toISOString(),
      version: app.getVersion(),
      initialState: freezeStateOf(getDiagnosticState()),
      nativeFile: mainStackSource(),
      onFreeze: (ms, state, suspects, how) => {
        const sec = Math.round(ms / 100) / 10;
        logToFile(`[FreezeWatch] the main process did not answer for ${sec} s (meeting=${state.meeting}, models=${state.models.join(',') || 'none'}, phase=${state.phase}${suspects.length ? `; began as ${suspects.join(', ')} started` : ''}${how.calls.length ? `; stuck in ${how.calls.join(', ')}` : ''}${how.stack.length ? `; stood at ${how.stack.slice(0, 8).join(' < ')}` : ''})`);
        const seen = { freeze_sec: sec, meeting: state.meeting, models: state.models, model_ids: state.modelIds ?? [], phase: state.phase, cpu_used_sec: Math.round(how.cpuMs / 100) / 10, watch_late_sec: Math.round(how.lateMs / 100) / 10, slow_calls: how.calls, ipc_before: suspects, last_events: lastEvents(), ...frameFields(how.stack), moved: how.moved, page_ins: how.pageIns, computer_busy_pct: how.computerPct, ...computerStateNow(), ...memoryNow() };
        recordFreezeLocally(userDataDir, seen);
        try {
          require('./services/telemetry/TelemetryService').telemetryService.track({
            name: 'main_freeze',
            // Ten seconds and more is a bug to look at (Sentry); a shorter one is kept with the rest.
            ...(ms >= 10_000 ? { status: 'error' } : {}),
            properties: seen,
          });
        } catch { /* telemetry only */ }
      },
      log: (line) => logToFile(line),
    });
    if (started) onDiagnosticState((s) => setFreezeWatchState(freezeStateOf(s)));
  } catch { /* diagnostics only */ }
}

ensureNativeModuleAbi();

// The 'second-instance' handler in initializeApp. Shows the window from a
// fresh task once start-up has created it, and never builds AppState
// (utils/secondInstanceGate.ts: on Windows the event can fire mid-constructor).
const secondInstanceGate = createSecondInstanceGate({
  peek: () => AppState.peekInstance(),
  defer: (fn) => { setImmediate(fn); },
  onError: (err) => console.error('[Main] second-instance handler failed:', err),
});

// What the previous run left about its audio starts (captureStartGuard), read
// with its lifecycle marker before app ready and acted on after.
let previousRunForCaptureGuard: { crashed: boolean; audioStart: AudioStartState | undefined } = { crashed: false, audioStart: undefined };

async function initializeApp() {
  logStartupPhase('initializeApp:start');

  // When a duplicate launch is attempted (e.g. user invokes Spotlight again
  // while Natively is running), focus and recenter the existing window so the
  // launch is visibly handled instead of silently absorbed.
  //
  // Never AppState.getInstance() here: on Windows this event can fire inside a
  // synchronous call on the main thread, the AppState constructor included,
  // and building AppState from it nested a second one and failed the launch
  // (utils/secondInstanceGate.ts). The gate shows the window from a fresh task
  // once start-up has created it.
  app.on('second-instance', () => {
    secondInstanceGate.onSecondInstance();
  });

  // No renderer may open another Electron window: a target="_blank" link used
  // to spawn a default BrowserWindow — its own taskbar button on Windows and no
  // content protection, even in undetectable mode. https goes to the default
  // browser (the 'open-external' rule); everything else is dropped. Registered
  // before whenReady so it covers every window. See utils/windowOpenPolicy.ts.
  //
  // Nor may a renderer move its own window to another page (audit 2026-12-02):
  // a link with no target in an AI answer loaded the website inside the
  // launcher with the preload attached, so the outside page got
  // window.electronAPI. 'will-navigate' keeps every window on the app's own
  // document and sends an https link to the default browser the same way;
  // 'will-redirect' is refused outright.
  app.on('web-contents-created', (_event, contents) => {
    watchRendererProcess(contents);
    contents.setWindowOpenHandler((details) => {
      // The app's own request to put a small window into the pill's process
      // (utils/smallWindowProcess.ts): a one-time name, about:blank only.
      const small = AppState.getInstance().getWindowHelper().smallWindows.answer(contents, details);
      if (small) return small;
      sendLinkOutside(details.url, 'window.open');
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (isSameDocumentNavigation(contents.getURL(), url)) return;
      event.preventDefault();
      sendLinkOutside(url, 'navigation');
    });
    contents.on('will-redirect', (event, url) => {
      if (isSameDocumentNavigation(contents.getURL(), url)) return;
      event.preventDefault();
      console.warn('[Main] Blocked redirect', { protocol: url.split(':')[0] });
    });

    function sendLinkOutside(url: string, what: 'window.open' | 'navigation'): void {
      if (shouldOpenExternally(url)) {
        // Through the funnel service, so a checkout link opened this way leaves
        // tagged and counted exactly like one sent through 'open-external'.
        // Every other link is opened unchanged; if the service cannot be
        // loaded the link still opens.
        const open = (target: string) => shell.openExternal(target);
        let handled: Promise<boolean> | null = null;
        try { handled = require('./services/FunnelTelemetry').funnelTelemetry.openOutgoing(url, 'other', open); } catch { /* analytics never blocks a link */ }
        (handled ?? open(url).then(() => true, () => false))
          .then((opened: boolean) => {
            if (!opened) console.warn('[Main] openExternal failed');
            else tellLauncherCheckoutOpened(url, () => AppState.getInstance().getWindowHelper().getLauncherWindow());
          })
          .catch(() => { /* already reported */ });
      } else {
        console.warn(`[Main] Blocked ${what}`, { protocol: url.split(':')[0] });
      }
    }
  });

  // Attach the window-title guard to EVERY BrowserWindow at creation time, so
  // lazily-created or re-created windows (overlay pill/toggle, settings popup,
  // model-selector, and windows re-created on macOS activate or
  // render-process-gone) are covered even when _applyDisguise has already run.
  // _applyDisguise alone only guards windows that exist at disguise-apply time;
  // anything created after that (the visible meeting pill, the settings popover
  // used to leave undetectable mode) would otherwise settle on the renderer's
  // <title>Natively</title>. The guard is idempotent (marker on webContents) and
  // inert in normal mode (reads isUndetectable at event time). Registered before
  // whenReady so it covers every window, including the first.
  //
  // MUST use peekInstance(), never getInstance(): a window born while the
  // AppState constructor runs (the cropper was, until 2026-12-24)
  // would re-enter getInstance() with instance
  // still null and nest a second AppState — duplicate IPC registrations
  // ("second handler for 'keybinds:get-all'"), repeated init, death spiral.
  app.on('browser-window-created', (_event, win) => {
    try {
      const appState = AppState.peekInstance();
      appState?.guardWindowTitle(win);
      appState?.guardWindowProtection(win);
      appState?.applyTaskbarIdentity(win);
    } catch (err) {
      console.error('[Main] browser-window-created title guard failed:', err);
    }
  });

  // PHASE-2E: install lifecycle tracking BEFORE app.whenReady() so we never
  // miss a renderer crash, GPU crash, or worker death that occurs during
  // initial window creation.
  try {
    const { LifecycleTracker } = require('./utils/lifecycleTracker');
    const consoleLog: (msg: string, meta?: Record<string, unknown>) => void = (msg, meta) => {
      // Use the same redaction policy as logToFile — never log secrets.
      const safeMeta = meta
        ? Object.fromEntries(
            Object.entries(meta).map(([k, v]) => {
              if (/key|secret|token|password|auth|credential/i.test(k)) return [k, '[REDACTED]'];
              return [k, v];
            })
          )
        : undefined;
      console.log(msg, safeMeta ?? '');
      logToFile(msg + ' ' + (safeMeta ? JSON.stringify(safeMeta) : ''));
    };
    LifecycleTracker.getInstance().install(consoleLog);
    // Surface "previous session crashed" — useful for the user-facing
    // diagnostics UI, and free insurance for the very report that triggered
    // this work.
    const prev = LifecycleTracker.getInstance().readPreviousSessionMarker();
    previousRunForCaptureGuard = {
      crashed: !!prev && LifecycleTracker.getInstance().didPreviousSessionCrash(),
      audioStart: prev?.audioStart,
    };
    // Audio capture start breadcrumbs go on this run's marker (captureStartGuard).
    setCaptureStartSink({
      starting: (channel, route) => { LifecycleTracker.getInstance().noteAudioStart(channel, route); noteAudioStarting(channel, true); },
      stage: (channel, stage) => LifecycleTracker.getInstance().noteAudioStage(channel, stage),
      settled: (channel) => { LifecycleTracker.getInstance().clearAudioStart(channel); noteAudioStarting(channel, false); },
    });
    if (prev && LifecycleTracker.getInstance().didPreviousSessionCrash()) {
      console.warn(
        `[Lifecycle] previous session ended unexpectedly: ` +
        `pid=${prev.pid} lastEvent=${prev.lastEvent} reason=${prev.quitReason ?? 'unknown'} ` +
        `startedAt=${prev.startedAt} lastEventAt=${prev.lastEventAt}` +
        (prev.lastIncident ? ` lastIncident=${prev.lastIncident.event}@${prev.lastIncident.at}` : '') +
        // 2026-11-16: what the crash report sends about it, so the log and the report agree.
        ` report=${JSON.stringify(summarizeRunEnd(prev, app.getVersion())?.props ?? null)}`
      );
    }
  } catch (err) {
    console.warn('[Main] LifecycleTracker install failed (non-fatal):', err);
  }

  // 2. Wait for app to be ready
  logStartupPhase('before-app-whenReady');
  await app.whenReady()
  // A run that died while system audio was starting moves macOS system audio
  // to ScreenCaptureKit for this app version (captureStartGuard). Before any
  // meeting can start.
  try {
    applyCaptureFallback({
      file: captureFallbackPath(app.getPath('userData')),
      platform: process.platform,
      previousRunCrashed: previousRunForCaptureGuard.crashed,
      previousAudioStart: previousRunForCaptureGuard.audioStart,
      currentVersion: app.getVersion(),
      // Read only on macOS, and only consulted when the crashed step is unknown.
      screenRecordingGranted: process.platform === 'darwin' && (() => {
        try { return systemPreferences.getMediaAccessStatus('screen') === 'granted'; } catch { return false; }
      })(),
      log: (line) => console.warn(line),
    });
  } catch (err) {
    console.warn('[CaptureStartGuard] fallback decision failed (non-fatal):', err);
  }
  nativeOomTrace.initialize()
  nativeOomTrace.record('app-ready', {
    pid: process.pid,
    platform: process.platform,
    electron: process.versions.electron,
  })
  logStartupPhase('after-app-whenReady', { userData: app.getPath('userData') });
  noteStartedFrom(installDirInput());

  // 2a-verify. Context OS flag-parity assertion (2026-07-14 real-app
  // source-switch repair): no-op unless NATIVELY_VERIFICATION_MODE=1 is
  // explicitly set (internal benchmark/CI/soak runs only). Fails fast and
  // loudly if this Electron process's effective flags don't match what a
  // verification run assumes — the exact class of drift that let the
  // benchmark and the real app silently exercise different Context OS
  // behavior on the same build.
  //
  // HARD EXIT (code-review 2026-07-14 round 2): a throw here would otherwise
  // propagate into initializeApp()'s generic top-level .catch(), which logs
  // but never exits — leaving a half-initialized, windowless process alive
  // indefinitely. That defeats the whole point for a CI/soak harness, which
  // needs an unambiguous nonzero exit code, not a hang it has to time out on.
  // Mirrors the existing [nativeArch] gate precedent (main.ts ~line 219):
  // print the reason, then app.exit(1) (or process.exit(1) if Electron's
  // app isn't available, e.g. under a bare-Node verification harness).
  try {
    const { assertVerificationFlagsOrThrow } = require('./intelligence/intelligenceFlags') as typeof import('./intelligence/intelligenceFlags');
    assertVerificationFlagsOrThrow();
  } catch (verifyErr: any) {
    console.error('[ContextOS] verification flag assertion failed — exiting:', verifyErr?.message || verifyErr);
    if (typeof app?.exit === 'function') {
      app.exit(1);
    } else {
      process.exit(1);
    }
  }

  // 2a. PRE-EMPTIVE dock hide for a persisted-undetectable launch: the packaged
  // bundle has no LSUIElement, so the process is born with a Dock tile. Hide it
  // before any window exists; applyInitialUndetectableState() later converges it.
  // The disguise title is written FIRST, while the born tile is still up: on
  // macOS a process.title write re-checks the app in as a Foreground app, and
  // doing it after the hide (as _applyDisguise used to) made born tile → hide →
  // re-shown → re-hide within ~150ms, which left a duplicate tile up for the
  // whole session. _applyDisguise then skips the identical rewrite.
  //
  // Normal mode deliberately does NOTHING here. It used to clamp to 'accessory'
  // and promote back to 'regular' after createWindow(), on the theory that the
  // startup rename painted a second tile. Measured on the real build
  // (2026-09-23) that round-trip was itself the duplicate-tile bug: a bundle
  // born 'regular' went regular→accessory→regular, and with the DockHide() that
  // setVisibleOnAllWorkspaces used to run per window, startup left 4 tiles and
  // 2 after quit. With neither, the app shows exactly one tile. (app.setName()
  // on macOS only stores a string; it re-registers nothing.) See
  // utils/macDockPolicy.ts.
  // We read isUndetectable directly from settings here — AppState singleton isn't
  // constructed yet, so we cannot call appState.getUndetectable().
  if (process.platform === 'darwin') {
    // SettingsManager is already statically imported — no require() needed.
    const isUndetectableOnStartup = SettingsManager.getInstance().get('isUndetectable') ?? false;
    if (isUndetectableOnStartup) {
      process.title = disguiseAppName(normalizeDisguiseMode(SettingsManager.getInstance().get('disguiseMode')), process.platform);
      if (app.dock) app.dock.hide();  // app.dock is macOS-only (undefined elsewhere); darwin gated at 7445
    }
  }

  // 2b. "Open Natively when you log in" is on by default for fresh installs,
  // written to the OS once; after that the Settings toggle owns it. The marker
  // is persisted BEFORE the login item is written, so a store that refuses
  // writes can't re-enable it on every launch. See utils/openAtLoginDefault.ts.
  try {
    const settings = SettingsManager.getInstance();
    const decision = decideOpenAtLoginDefault({
      platform: process.platform,
      state: settings.get('openAtLoginDefault'),
      freshInstall: settings.isFreshInstall(),
      isPackaged: app.isPackaged,
      inApplicationsFolder: process.platform === 'darwin' ? app.isInApplicationsFolder() : false,
      isPortable: process.platform === 'win32' && !!process.env.PORTABLE_EXECUTABLE_FILE,
    });
    const persisted = decision.nextState === null || settings.set('openAtLoginDefault', decision.nextState);
    if (decision.enable && persisted) {
      setOpenAtLogin(app, process.platform, true, app.getPath('exe'));
      console.log('[Startup] Open at login turned on (fresh-install default)');
    }
  } catch (err) {
    console.warn('[Startup] Open-at-login default skipped:', err);
  }

  // 3. Initialize Managers
  // Phase 6 — bind TelemetryService to the Electron userData path. The
  // singleton was constructed with cwd-relative paths at module-load time
  // (before app.whenReady), so we reconfigure here. Honors the user's
  // telemetry-enabled setting (default: on, local-only JSONL).
  logStartupPhase('telemetry-configure:start');
  try {
    const { telemetryService } = require('./services/telemetry/TelemetryService');
    const userDataPath = app.getPath('userData');
    const telemetryEnabledSetting = SettingsManager.getInstance().get('telemetryEnabled');

    // Remote sinks are built from env (set at app launch / packaged build). Each
    // is added ONLY when its credential is present, so unset = silently local-only.
    // In undetectable mode the remote sinks are suppressed entirely (see
    // buildTelemetrySinks): the user is hiding from an OS-level proctor, and an
    // outbound connection to an analytics host would give the app away over the
    // network. Local JSONL always remains.
    const release = (typeof app.getVersion === 'function' ? app.getVersion() : undefined) || process.env.APP_VERSION || 'unknown';
    const isUndetectable = SettingsManager.getInstance().get('isUndetectable') ?? false;
    const sinks = buildTelemetrySinks(isUndetectable, telemetrySinkDeps());
    require('./services/telemetry/desktopRelay').startDesktopRelay();
    mainTelemetryConfigured = true;

    telemetryService.configure({
      userDataPath,
      enabled: telemetryEnabledSetting !== false, // default true
      localEnabled: true,
      sinks,
    });
    const remote = sinks.filter(s => s.name !== 'local-jsonl').map(s => s.name);
    console.log(`[Telemetry] sinks: local-jsonl${remote.length ? ' + ' + remote.join(' + ') : ' (remote unconfigured)'} release=${release}${isUndetectable ? ' [undetectable: remote sinks suppressed]' : ''}`);
    telemetryService.track({ name: 'app_start', properties: { platform: process.platform, release } });
    reportPreviousRunSafely();
    logStartupPhase('telemetry-configure:complete', { release, remoteSinks: remote, undetectable: isUndetectable });
  } catch (err) {
    console.warn('[Init] TelemetryService configure threw (non-fatal):', err);
  }
  // 2026-12-17 (plan C3): what the system allows the app (permission_state, read
  // without a prompt; macOS mic, screen, accessibility, Windows mic), and
  // app_updated at the first launch on a new version. After configure, so both
  // follow the Usage statistics switch.
  try {
    const accountEvents = require('./services/telemetry/accountEvents');
    accountEvents.startPermissionWatch(process.platform, systemPreferences);
    accountEvents.checkPermissions('launch');
    const settings = SettingsManager.getInstance();
    accountEvents.reportAppVersion({
      current: (typeof app.getVersion === 'function' ? app.getVersion() : undefined) || '',
      stored: settings.get('lastAppVersion'),
      previousRun: require('./utils/lifecycleTracker').LifecycleTracker.getInstance().readPreviousSessionMarker()?.version,
      freshInstall: settings.isFreshInstall(),
      store: (version: string) => settings.set('lastAppVersion', version),
    });
  } catch (err) {
    console.warn('[Init] permission and version events not started (non-fatal):', (err as Error)?.message);
  }
  // Which device and Pro licence our requests come from. Whether Usage statistics
  // is on or off; it reads a little later, so nothing here waits for it.
  try { require('./services/nativelyIdentityWiring').startNativelyIdentity(); } catch (err) {
    console.warn('[Init] identity headers not started (non-fatal):', (err as Error)?.message);
  }

  // Initialize CredentialsManager and load keys explicitly
  // This fixes the issue where keys (especially in production) aren't loaded in time for RAG/LLM
  logStartupPhase('credentials-init:start');
  const { CredentialsManager } = require('./services/CredentialsManager');
  CredentialsManager.getInstance().init();
  logStartupPhase('credentials-init:complete');

  // 4. Initialize State
  logStartupPhase('app-state:get-instance:start');
  const appState = AppState.getInstance()
  logStartupPhase('app-state:get-instance:complete')

  // Explicitly load credentials into helpers
  appState.processingHelper.loadStoredCredentials();

  // Seed the un-deletable General mode once at startup. Idempotent.
  try {
    const { ModesManager } = require('./services/ModesManager');
    ModesManager.getInstance().ensureSeeded();
  } catch (err) {
    console.warn('[Init] ModesManager.ensureSeeded threw (non-fatal):', err);
  }

  // Initialize IPC handlers before window creation
  initializeIpcHandlers(appState)

  // Deterministic fault injection for the init-failure contract (F-110):
  // inert unless the env var is set. Sits inside initializeApp's unguarded
  // stretch so scripts/audit/F-110-repro.mjs can prove that a mid-init throw
  // terminates the process instead of leaving a windowless zombie that holds
  // the single-instance lock.
  if (process.env.NATIVELY_TEST_INIT_FAULT === '1') {
    throw new Error('NATIVELY_TEST_INIT_FAULT injected init failure');
  }

  // Start the in-app review session ledger. This is intentionally main-process
  // owned so renderer reloads don't double-count app sessions. Also sync the
  // backend prompt-state once so cross-install dismissals/reviews are honored.
  try {
    const { ReviewService, getReviewApiKey, getReviewHardwareId } = require('./services/ReviewService');
    const reviewService = ReviewService.getInstance();
    reviewService.recordSessionStart();
    const apiKey = getReviewApiKey();
    getReviewHardwareId()
      .then((hwid: string | null) => reviewService.syncWithBackend(apiKey, hwid))
      .then(() => {
        // A review or "Never ask" from another install lands here, after the
        // card ledger's one-time import: retire the review card now too.
        const { CardLedger } = require('./services/cards/CardLedger');
        const { settleReviewCard } = require('./services/cards/mainLegacy');
        const ledger = settleReviewCard(CardLedger.getInstance(), reviewService.getLocalState());
        if (ledger) {
          BrowserWindow.getAllWindows().forEach((win) => {
            if (!win.isDestroyed()) win.webContents.send('cards:changed', ledger);
          });
        }
      })
      .catch(() => {});
  } catch (err) {
    console.warn('[Init] ReviewService recordSessionStart failed (non-fatal):', err);
  }

  // Card ledger (toaster policy): count this real app start and, once, seed
  // it from the pre-ledger review / donation / trial history.
  try {
    const { CardLedger } = require('./services/cards/CardLedger');
    const { gatherMainLegacy } = require('./services/cards/mainLegacy');
    const cardLedger = CardLedger.getInstance();
    cardLedger.recordLaunch();
    cardLedger.importLegacy('main', gatherMainLegacy());
  } catch (err) {
    console.warn('[Init] CardLedger startup failed (non-fatal):', err);
  }

  // Generic, provider-agnostic local-model download service. Owns the
  // in-flight state for Whisper (today) and any future local model family
  // (vision, embeddings, …). Instantiated BEFORE createWindow so the
  // Settings overlay can call `getDownloadState` on first mount without
  // waiting for IPC registration. The service rehydrates from disk
  // synchronously in its constructor.
  try {
    const { LocalModelDownloadService, createWhisperDownloadProvider, createNemotronDownloadProvider } = require('./services/LocalModelDownloadService');
    const downloadService = LocalModelDownloadService.getInstance();
    downloadService.registerProvider(createWhisperDownloadProvider());
    downloadService.registerProvider(createNemotronDownloadProvider());
    // No reranker download provider. It existed to lazily fetch the 283MB
    // bge-reranker-base on first mode activation; that model was removed on
    // 2026-09-04 (it measured WORSE than no reranker at all), and the 24MB
    // ms-marco that replaced it is BUNDLED, so there is nothing to fetch.
    // Every other reranker comes through the catalogue installer instead.
  } catch (e: any) {
    console.warn('[main] LocalModelDownloadService init failed (non-fatal):', e?.message);
  }

  // Ollama is an external optional provider. Do not spawn it on startup unless
  // the user explicitly selected/opted into it; Natively's packaged fallback
  // stack must work without Ollama installed.
  try {
    const settingsManager = SettingsManager.getInstance();
    const defaultModel = CredentialsManager.getInstance().getDefaultModel();
    const shouldStartOllama =
      settingsManager.get('autoStartOllama') === true ||
      defaultModel.startsWith('ollama-') ||
      defaultModel.startsWith('ollama:') ||
      process.env.NATIVELY_AUTO_START_OLLAMA === '1';
    if (shouldStartOllama) {
      OllamaManager.getInstance().ensureRunning({
        reason: settingsManager.get('autoStartOllama') === true ? 'auto-start-setting' : 'startup-selected',
        selectedModel: defaultModel,
      }).then(() => OllamaManager.getInstance().replaceIfDeafAfterLaunch(appState.processingHelper.getLLMHelper()))
        .catch((err: any) => console.warn('[OllamaManager] Startup ensureRunning failed (non-fatal):', err?.message || err));
    } else {
      OllamaManager.getInstance().skipStartup('Ollama not selected; startup skipped');
      console.log('[OllamaManager] Skipping Ollama startup; Ollama provider not selected');
    }
  } catch (err: any) {
    console.warn('[OllamaManager] Startup selection check failed (non-fatal):', err?.message || err);
    OllamaManager.getInstance().skipStartup('Ollama startup skipped after selection check failure');
  }

  // NOTE: CredentialsManager.init() and loadStoredCredentials() are already called
  // above before this block — do NOT call them again here to avoid double key-load.

  // Anonymous install ping - one-time, non-blocking
  // See electron/services/InstallPingManager.ts for privacy details
  const { sendAnonymousInstallPing } = require('./services/InstallPingManager');
  sendAnonymousInstallPing();

  // Usage outbox — durable delivery of client-reported (BYOK) usage events.
  //
  // Started AFTER credentials are loaded, but the key is passed as a GETTER
  // rather than a value: a user who pastes their Natively key ten minutes from
  // now must not need a restart before their queued events can drain.
  //
  // ON BY DEFAULT since 2026-08-27. It was gated behind an unset env var from
  // 2026-08-14 until then, which meant the whole ledger shipped inert and
  // collected nothing in production for the entire period. Setting
  // NATIVELY_USAGE_OUTBOX_ENABLED=0 turns it back off, but only where an
  // environment can actually be set (dev, CI, a terminal launch) — a packaged
  // app inherits none. The production kill switch is server-side; see
  // UsageOutbox.isEnabled().
  try {
    const { usageOutbox } = require('./services/UsageOutbox');
    usageOutbox.start(() => CredentialsManager.getInstance().getNativelyApiKey());
    // Drain anything queued while the app was closed, without waiting a full
    // dispatch interval. Deliberately not awaited — startup must not block on it.
    setTimeout(() => { void usageOutbox.dispatchOnce(); }, 5000);

    // §5 application lifecycle. recordAppStarted/recordAppShutdown were written
    // on 2026-08-14 and had ZERO callers until 2026-08-27 — the functions
    // existed, the taxonomy reserved app_started/app_shutdown, and nothing ever
    // emitted either. Started is recorded here rather than at whenReady so it
    // means "the app came up far enough to be usable", which is the only
    // reading a launch-failure investigation can act on.
    const { recordAppStarted } = require('./services/usageInstrumentation');
    recordAppStarted();
  } catch (err: any) {
    console.warn('[UsageOutbox] startup failed (non-fatal):', err?.message || err);
  }

  // Funnel telemetry: install → trial → paid, for every install, keyed on the
  // random install id (the usage outbox above reports only for installs that
  // hold a key). Off in unpackaged builds and when the user has turned
  // telemetry off; see electron/services/FunnelTelemetry.ts.
  try {
    require('./services/FunnelTelemetry').funnelTelemetry.start();
  } catch (err: any) {
    console.warn('[Funnel] startup failed (non-fatal):', err?.message || err);
  }

  // Extensions. Until this call nothing constructed an ExtensionManager, so no
  // extension could run in a shipped build regardless of what the on-disk
  // registry said.
  //
  // This does NOT enable anything. `install()` records enabled:false
  // unconditionally, `loadEnabled()` starts only what the user switched on, and
  // the rerank seam still requires BOTH the `extensionRerankers` flag (default
  // off) AND exactly one enabled reranker extension. Wiring the source in is
  // what makes those gates reachable, not what opens them.
  //
  // Deliberately not awaited: an extension that is slow to start must not delay
  // a usable window, and every failure inside is already isolated per extension.
  try {
    const { wireExtensions, startExtensions } = require('./services/extensions/appWiring');
    const extensionManager = wireExtensions({ isUndetectable: () => appState.getUndetectable() });
    void startExtensions(extensionManager);
  } catch (err: any) {
    // A subsystem that cannot be built leaves the built-in reranker in place,
    // which is the correct degradation. It must never stop the app starting.
    console.warn('[extensions] wiring failed (non-fatal):', err?.message || err);
  }

  // Load the Google Service Account key for Speech-to-Text: the persisted path
  // first, then GOOGLE_APPLICATION_CREDENTIALS (set in a terminal but not for a
  // Spotlight launch).
  //
  // Each candidate is tried IN TURN, not picked with `||` and then validated.
  // A `||` picks the store's value whenever it is non-empty — including when it
  // is stale — so a user with a moved key file and a WORKING env var would have
  // the env var never evaluated and (worse, in the previous revision of this
  // block) deleted. Trying them in order means a bad first candidate costs
  // nothing.
  //
  // Eviction is limited to DEFINITE rejections. "Cannot read it" is not "it is
  // gone": a key on an unmounted external volume or an unconnected network share
  // reports ENOENT exactly like a deleted file, and deleting the stored path
  // there would destroy a credential that comes back when the volume mounts.
  // See googleServiceAccount.ts.
  {
    const cm = () => CredentialsManager.getInstance();
    const candidates: Array<{ source: 'store' | 'env'; path: string }> = [];
    const storedPath = cm().getGoogleServiceAccountPath();
    const envPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (storedPath) candidates.push({ source: 'store', path: storedPath });
    if (envPath && envPath !== storedPath) candidates.push({ source: 'env', path: envPath });

    let adoptedPath: string | null = null;
    for (const candidate of candidates) {
      const verdict = appState.updateGoogleCredentials(candidate.path);
      if (verdict.usable) {
        console.log(`[Init] Loaded Google Service Account path from the ${candidate.source}`);
        adoptedPath = candidate.path;
        break;
      }
      // Definite rejection → drop it so the next boot doesn't retry a path we
      // KNOW is wrong (this is what evicts the .env.example placeholder that
      // older builds persisted). Indefinite → leave everything alone.
      if (verdict.definite) {
        console.warn(
          `[Init] Discarding unusable Google Service Account path from the ${candidate.source} `
          + `(${verdict.reason}): ${describeServiceAccountRejection(verdict.reason)}`,
        );
        if (candidate.source === 'store') {
          cm().setGoogleServiceAccountPath('');
        } else {
          delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
        }
      } else {
        console.warn(
          `[Init] Google Service Account path from the ${candidate.source} is not readable right now; `
          + 'keeping it for the next launch (it may be on a volume that is not mounted yet)',
        );
      }
    }

    if (adoptedPath) {
      // Persist an env-var-sourced path so Spotlight launches also work later.
      if (cm().getGoogleServiceAccountPath() !== adoptedPath) {
        cm().setGoogleServiceAccountPath(adoptedPath);
      }
      // Keep the env var in sync with what we actually adopted, so the Google
      // SDK's own ADC lookup cannot pick a different (rejected) file.
      process.env.GOOGLE_APPLICATION_CREDENTIALS = adoptedPath;
    }
  }

  console.log("App is ready")

  // DEV-ONLY: thinking-budget sweep. Runs after credentials are loaded (so the
  // LIVE Gemini key is available — the .env key is billing-dead), prints the
  // table + writes userData/thinking-budget-bench-results.json, then quits.
  //   THINKING_BENCH=1 npm run electron:build
  //   THINKING_BENCH=1 THINKING_BENCH_BUDGETS=0,256,512,1024 THINKING_BENCH_REPEATS=2 npm run electron:build
  if (process.env.THINKING_BENCH === '1') {
    (async () => {
      try {
        const llmHelper = appState.processingHelper?.getLLMHelper?.();
        if (!llmHelper) { console.error('[ThinkingBudgetBench] LLMHelper unavailable'); app.quit(); return; }
        const { runThinkingBudgetBench } = require('./services/dev/ThinkingBudgetBench');
        const budgets = (process.env.THINKING_BENCH_BUDGETS || '0,128,512,1024,-1').split(',').map((s: string) => Number(s.trim()));
        const repeats = Number(process.env.THINKING_BENCH_REPEATS || '1');
        const model = process.env.THINKING_BENCH_MODEL || 'gemini-3.1-flash-lite';
        // Give the embedding/provider init a moment to settle.
        await new Promise(r => setTimeout(r, 2000));
        await runThinkingBudgetBench(llmHelper, { budgets, repeats, model, log: (s: string) => console.log(s) });
      } catch (e: any) {
        console.error('[ThinkingBudgetBench] failed:', e?.message || e);
      } finally {
        console.log('[ThinkingBudgetBench] done — quitting.');
        app.quit();
      }
    })();
    return; // skip the rest of startup (no meeting/STT prewarm needed for the bench)
  }

  // DEV-ONLY: thinking MATRIX (budgets × levels) on a focused problem subset.
  //   THINKING_MATRIX=1 THINKING_BENCH_MODEL=gemini-3.7-flash THINKING_BENCH_DATASET=$(pwd)/electron/services/dev/cf10.json npm run electron:build
if (process.env.THINKING_MATRIX === '1') {
    (async () => {
      try {
        const llmHelper = appState.processingHelper?.getLLMHelper?.();
        if (!llmHelper) { console.error('[ThinkingMatrix] LLMHelper unavailable'); app.quit(); return; }
        const { runThinkingMatrix } = require('./services/dev/ThinkingBudgetBench');
        const model = process.env.THINKING_BENCH_MODEL || 'gemini-3.1-flash-lite';
        const delayMs = Number(process.env.THINKING_BENCH_DELAY_MS || '500');
        const configs = process.env.THINKING_MATRIX_CONFIGS || undefined;
        await new Promise(r => setTimeout(r, 2000));
        await runThinkingMatrix(llmHelper, { model, delayMs, configs, log: (s: string) => console.log(s) });
      } catch (e: any) {
        console.error('[ThinkingMatrix] failed:', e?.message || e);
      } finally {
        console.log('[ThinkingMatrix] done — quitting.');
        app.quit();
      }
    })();
    return;
  }

  // PERF: pre-construct STT provider objects so the meeting-start critical
  // path doesn't pay for class init + listener wiring. Runs after all
  // credentials are loaded (so the provider can read its API key) and is
  // non-blocking — failures are logged and retried at meeting start.
  try {
    appState.prewarmSttProviders();
  } catch (err) {
    console.warn('[Init] STT pre-warm threw (non-fatal):', err);
  }

  // Mic-indicator discipline: at this point in the launch path we MUST NOT
  // have any live MicrophoneCapture instances. microphoneCapture is the
  // meeting-time capture (constructed in setupSystemAudioPipeline, gated on
  // isMeetingActive). audioTestCapture is the Settings > Audio test capture
  // (constructed in startAudioTest, user-initiated). If either is non-null
  // at app launch — before any user has started a meeting or opened Audio
  // settings — the macOS CoreAudio HAL is being touched prematurely, and the
  // orange menu-bar mic-in-use indicator will be on for the lifetime of the
  // process. This is a regression guard; log and continue (don't crash).
  if (process.platform === 'darwin') {
    try {
      const mc = (appState as unknown as { microphoneCapture: unknown }).microphoneCapture;
      const at = (appState as unknown as { audioTestCapture: unknown }).audioTestCapture;
      if (mc !== null && mc !== undefined) {
        console.warn(
          '[INVARIANT] MicrophoneCapture exists at app launch (pre-meeting). ' +
          'This will keep the macOS mic-in-use indicator on. Investigate the ' +
          'construction site — setupSystemAudioPipeline must remain LAZY.'
        );
      }
      if (at !== null && at !== undefined) {
        console.warn(
          '[INVARIANT] audioTestCapture exists at app launch. This means ' +
          'Settings > Audio test was started without user action — investigate.'
        );
      }
    } catch (e) {
      // Non-fatal: this is a debug aid, not a safety check.
      console.error('[INVARIANT] mic-capture invariant check threw:', e);
    }
  }

  logStartupPhase('create-window:start');
  appState.createWindow()
  logStartupPhase('create-window:complete', {
    windowCount: BrowserWindow.getAllWindows().length,
  });
  // A second launch that came in while starting up is shown now.
  secondInstanceGate.onStartupWindowCreated();

  // Apply the disguise NOW that the windows exist. This is the single disguise
  // application; the earlier (pre-createWindow) call was removed to avoid
  // duplicate app.setName()/process.title writes in normal mode which could
  // churn the dock tile. The browser-window-created handler ensures every
  // window (including lazily-created pill/toggle/settings/model-selector/cropper
  // and re-created windows) gets the title guard at creation time.
  appState.applyInitialDisguise();

  // A saved Natively key whose plan includes Pro, with no Pro licence on this
  // device, used to stay that way forever (activation ran once, at key save, and a
  // 5xx ended it). Reconcile shortly after launch — late enough to stay off the
  // startup path, and the reconciler makes no request at all unless a real key is
  // stored and Pro is inactive. See services/ProEntitlementReconciler.ts.
  const proReconcileTimer = setTimeout(() => {
    try {
      const { getProEntitlementReconciler } = require('./services/proEntitlementWiring');
      void getProEntitlementReconciler().run('startup');
    } catch (e: any) {
      console.warn('[Main] Pro entitlement reconcile could not start:', e?.message);
    }
  }, 8000);
  proReconcileTimer.unref?.();

  // Pictures of the screen an earlier run left behind (it crashed or was killed).
  const leftoverPicturesTimer = setTimeout(() => {
    Promise.all([appState.getScreenshotHelper().removeLeftovers(), getImageOptimizer().removeLeftovers(), removeLeftoverAttachedCopies(app.getPath('userData'))])
      .then((removed) => { const n = removed.reduce((a, b) => a + b, 0); if (n > 0) console.log(`[Main] Removed ${n} pictures left by an earlier run`); })
      .catch((e) => console.warn('[Main] leftover screen pictures not removed:', e?.message));
  }, 12_000);
  leftoverPicturesTimer.unref?.();

  // Opt-in: NATIVELY_LOG_GPU_STATUS=1 logs Chromium's GPU feature status once
  // at boot (whether gpu_compositing/rasterization are 'enabled' vs.
  // 'software'/'disabled') — useful when diagnosing a renderer that freezes
  // or fails to composite. Off by default to avoid unconditional boot noise.
  if (process.env.NATIVELY_LOG_GPU_STATUS === '1') {
    try {
      const status = app.getGPUFeatureStatus();
      console.log('[GPU] featureStatus', JSON.stringify(status));
    } catch (e: any) {
      console.warn('[GPU] getGPUFeatureStatus failed:', e?.message || e);
    }
  }

  // Run the local-fallback preflight AFTER the launcher paints. We schedule
  // it via setTimeout so the visible launch is not blocked by:
  //   - the native audio module check
  //   - looking for the local models' packages, libraries and files
  // The preflight itself never blocks the main thread for more than a few
  // hundred ms; we add a second safety net: if the app is quitting when
  // the timer fires, skip the preflight (its writes to ProviderStatusRegistry
  // would still succeed but its reads of process.resourcesPath / app.getPath
  // can throw during teardown). Also wrapped in try/catch so a synchronous
  // throw in the require() or in runLocalFallbackPreflight cannot crash
  // the main process. Idempotent: runLocalFallbackPreflight is single-flighted.
  const preflightTimer = setTimeout(() => {
    if (appState.isQuitting?.()) {
      console.log('[LocalFallbackPreflight] skipped — app is quitting');
      return;
    }
    // Sweep retired model caches first, so the preflight below never reports
    // a model nothing opens any more. Non-fatal by construction.
    try {
      const { purgeObsoleteModelCaches } = require('./audio/whisper/modelManager');
      purgeObsoleteModelCaches();
    } catch (err: any) {
      console.warn('[modelManager] obsolete cache sweep failed (non-fatal):', err?.message || err);
    }
    try {
      const llmHelper = appState.processingHelper.getLLMHelper();
      const { runLocalFallbackPreflight } = require('./services/LocalFallbackPreflight');
      runLocalFallbackPreflight({ ollamaSelected: llmHelper.isUsingOllama?.() === true })
        .catch((err: any) => console.warn('[LocalFallbackPreflight] failed to run (non-fatal):', err?.message || err));
    } catch (err: any) {
      console.warn('[LocalFallbackPreflight] scheduling failed (non-fatal):', err?.message || err);
    }
  }, Number(process.env.NATIVELY_LOCAL_PREFLIGHT_DELAY_MS || '1500'));
  // Don't let the preflight timer keep the process alive past quit.
  if (preflightTimer && typeof preflightTimer.unref === 'function') preflightTimer.unref();

  // The zero-shot intent classifier warmup that used to sit here was removed
  // on 2026-09-05 with the classifier itself; its cache is swept above.
  // See docs/natively-router-final-answer-2026-09-05.md.

  // One-shot promotion to 'regular', only to ADD a missing tile: the dev
  // Electron.app is patched to LSUIElement=1 and is born without one. A packaged
  // bundle is born 'regular', so it is left alone (re-promoting is churn), and
  // undetectable mode is never promoted.
  if (shouldPromoteToRegularAtStartup(process.platform, appState.getUndetectable(), app.dock?.isVisible() ?? false, appState.getHideDockIcon())) {
    app.setActivationPolicy('regular');
  }

  // Apply initial stealth state based on isUndetectable setting.
  if (!appState.getUndetectable()) {
    // Normal mode: show tray (dock is already showing — no need to call dock.show() again)
    appState.showTray();
    // "Hide Dock icon" (#786): a packaged bundle is born 'regular' with a tile,
    // and the launcher's first show re-registers it, so converge through the
    // self-verifying loop with the startup budget, as undetectable does below.
    // No-op unless the setting is on (and off macOS).
    appState.reassertDockPolicy(DOCK_ENFORCE_STARTUP_MAX_ATTEMPTS);
  } else {
    // Persisted undetectable: the pre-emptive app.dock.hide() above is NOT
    // sufficient — createWindow() + the launcher's first show re-registers the
    // app and re-shows the dock. Converge through the same self-verifying
    // enforcement the runtime toggle uses, so the app comes up actually
    // undetectable without the user having to toggle off/on. The enforcement
    // loop re-checks app.dock.isVisible() across several retries, which also
    // catches the dock re-show that lands at the launcher's ready-to-show.
    appState.applyInitialUndetectableState();
  }
  // Register global shortcuts using KeybindManager
  KeybindManager.getInstance().registerGlobalShortcuts()

  // Shortcut-guard (Windows only, default on): an always-on hook that
  // swallows + self-dispatches the app's own chords so a dropped RegisterHotKey
  // registration can't leak a shortcut character into the foreground app even
  // when stealth typing is off. Enabled AFTER shortcuts register so the chord
  // table is populated. An explicit false remains the opt-out.
  if (process.platform === 'win32') {
    try {
      if (appState.getStealthShortcutGuardEnabled()) {
        const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
        StealthKeyboardManager.getInstance().setShortcutGuardEnabled(true);
      }
    } catch (e) {
      console.error('[Main] failed to init stealth shortcut-guard:', e);
    }
  }

  // Main's own calendar refresh (CalendarManager.refreshInBackground): the
  // reminders no longer depend on the Launcher's renderer asking for the list.
  const refreshCalendarInBackground = (reason: 'resume' | 'unlock') => {
    try {
      void require('./services/CalendarManager').CalendarManager.getInstance().refreshInBackground(reason);
    } catch (err) {
      console.warn(`[Main] calendar refresh on ${reason} failed (non-fatal):`, err);
    }
  };

  // System sleep/wake handling. macOS invalidates CoreAudio AggregateDevice
  // handles on sleep — without this the Process Tap silently stops delivering
  // buffers on resume and the user sits in front of a frozen transcript with
  // no idea why. Fire restartCapturesAfterResume on resume; it's a no-op if
  // no meeting is active. The 'lock-screen' event isn't useful here (the OS
  // doesn't tear down audio on lock) so we don't subscribe to it.
  try {
    const { powerMonitor } = require('electron') as typeof import('electron');
    powerMonitor.on('resume', () => {
      console.log('[Main] powerMonitor: system resumed from sleep.');
      // The Pro pack meeting clock accrues again from now; the sleep is not billed.
      appState.packClockResume();
      // A laptop closed for days may come back with a licence that lapsed,
      // was refunded or was cancelled meanwhile: ask the server.
      try {
        triggerLicenceRecheck('resume');
      } catch (err) {
        console.warn('[Main] licence re-check on resume failed (non-fatal):', err);
      }
      // Tell the Provider Performance Profile that the next few turns are not
      // representative: a machine coming back from sleep re-associates Wi-Fi,
      // re-opens TLS sessions and re-warms DNS, and a first-token measurement
      // taken across that would teach the deadline that this provider is slow.
      // Deliberately hung off the EXISTING subscription rather than a second
      // powerMonitor listener — two listeners on the same event is how two
      // subsystems come to disagree about whether a resume happened.
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { getRuntimeSignals } = require('./llm/performance/runtimeSignals');
        getRuntimeSignals().noteSystemResumed();
      } catch (err) {
        console.warn('[Main] performance profile resume note failed (non-fatal):', err);
      }
      appState.restartCapturesAfterResume().catch((err) =>
        console.error('[Main] restartCapturesAfterResume threw:', err)
      );
      // Sleep/wake is one of the named causes of the OS silently dropping a
      // global-shortcut (RegisterHotKey on Windows, Carbon/IOKit on macOS)
      // registration — see KeybindManager.HEALTH_CHECK_INTERVAL_MS. Until the
      // 10 s health poll re-registers, pressing the chord falls through to the
      // foreground app: e.g. CommandOrControl+Enter drops a newline into the
      // focused answer field, CommandOrControl+1..7 type digits, etc. Revalidate
      // immediately on resume so that leak window closes at wake, not up to 10 s
      // later. revalidateShortcuts() only re-registers what was actually lost
      // (never unregisters), so this is safe and idempotent on both platforms.
      try {
        KeybindManager.getInstance().revalidateShortcuts();
      } catch (err) {
        console.error('[Main] revalidateShortcuts on resume threw:', err);
      }
      // Calendar reminders: their timers stood still in sleep. Re-planned at
      // once, then the list refreshed (not while Undetectable is on).
      refreshCalendarInBackground('resume');
    });
    powerMonitor.on('suspend', () => {
      console.log('[Main] powerMonitor: system suspending. Captures will be recreated on resume if a meeting is active.');
      appState.packClockSuspend();
    });
    // Unlocking the session is another moment the OS may have dropped global
    // shortcut registrations (a lock can outlast a short sleep that never fired
    // 'resume'). Same idempotent recovery as resume/display — it shrinks the
    // stealth-OFF leak window further without an always-on keyboard hook. Unlike
    // audio (which the OS doesn't tear down on lock, so 'lock-screen' is ignored
    // for captures), shortcuts genuinely can be dropped here.
    powerMonitor.on('unlock-screen', () => {
      try {
        KeybindManager.getInstance().revalidateShortcuts();
      } catch (err) {
        console.error('[Main] revalidateShortcuts on unlock-screen threw:', err);
      }
      refreshCalendarInBackground('unlock');
    });
  } catch (err) {
    console.warn('[Main] powerMonitor unavailable — sleep/wake recovery disabled:', err);
  }

  // A display add/remove (docking, external monitor, and on Windows the virtual-
  // desktop / workspace switches that ride on it) is the other named cause of
  // the OS silently dropping global-shortcut registrations. Same leak as the
  // resume path: until the 10 s health poll notices, the app's own chord
  // falls through to whatever app is focused. Revalidate on the display change
  // so the recovery is immediate. Idempotent (only re-registers what was lost),
  // safe on both platforms; display-added/removed are far less chatty than
  // display-metrics-changed, which fires continuously during window drags.
  try {
    const revalidateOnDisplayChange = () => {
      try {
        KeybindManager.getInstance().revalidateShortcuts();
      } catch (err) {
        console.error('[Main] revalidateShortcuts on display change threw:', err);
      }
    };
    screen.on('display-added', revalidateOnDisplayChange);
    screen.on('display-removed', revalidateOnDisplayChange);
  } catch (err) {
    console.warn('[Main] screen display listeners unavailable — display-change shortcut recovery disabled:', err);
  }
  // displays_changed (one per burst, only when the count or the main scale
  // moved) and the overlay off-screen check after it. Listeners only; never throws.
  watchDisplays(screen);

  // The quick settings popup, the model picker and the cropper are created when
  // the overlay first comes up (AppState.overlayCompanions), not here: hidden at
  // launch they held about 100 MB for as long as the app was open (2026-12-24).

  // Restore Phone Mirror service if it was enabled in a previous session.
  // Failure here is non-fatal — the user can re-enable from Settings.
  //
  // DIAGNOSTIC (2026-07-11): NATIVELY_DISABLE_PHONE_MIRROR=1 stops the PhoneMirror
  // WebSocket server from ever starting. On the Windows repro, the launcher
  // renderer's native RSS explodes (497→2008MB in ~4s, flat JS heap) within
  // seconds of `[PhoneMirror] companion extension connected` — the same trigger
  // in 3 separate logs. This flag lets the (frozen) user boot WITHOUT the WS
  // server so the phone/companion extension can't connect. If the leak vanishes,
  // PhoneMirror connect is confirmed as the trigger.
  const disablePhoneMirrorOnBoot = process.env.NATIVELY_DISABLE_PHONE_MIRROR === '1';
  // Photos and screenshots sent from the phone join the screenshot queue and
  // attach to the next answer, like a capture taken on this machine.
  PhoneMirrorService.getInstance().setPhoneImageHandler((image) => appState.receivePhoneImage(image));
  // A popup capture's formula images (#645); ⌘/Ctrl+Y gets them from its request.
  PhoneMirrorService.getInstance().setFormulaImageHandler((images, unreadable) => {
    void appState.attachFormulaImages(images, unreadable);
  });
  // Answers reach the phone rendered as the overlay renders them: markdown,
  // tables, math and the [[GIST]] chip.
  PhoneMirrorService.getInstance().setAnswerRenderer(renderPhoneAnswer);
  if (
    shouldStartPhoneMirrorOnBoot({
      disablePhoneMirror: disablePhoneMirrorOnBoot,
      phoneMirrorEnabled: !!SettingsManager.getInstance().get('phoneMirrorEnabled'),
    })
  ) {
    PhoneMirrorService.getInstance()
      .start({ exposeOnLan: !!SettingsManager.getInstance().get('phoneMirrorExposeOnLan'), persist: false })
      .catch((err) => console.error('[Init] PhoneMirror auto-start failed:', err));
  } else if (disablePhoneMirrorOnBoot) {
    console.warn('[LeakTest] NATIVELY_DISABLE_PHONE_MIRROR=1 → PhoneMirror WS server NOT started this run');
  }
  // Each connected browser reports its open meeting tabs, so a session links to
  // its calendar event by the meeting link itself (services/meetingDetection).
  const meetingDetectionOn = SettingsManager.getInstance().get('meetingDetectionEnabled') ?? true;
  wireExtensionMeetingTabs(PhoneMirrorService.getInstance(), meetingDetectionOn);

  // The assist features (services/assist/AssistService.ts): Brief me, the
  // daily brief and You owe, the catch-up after back-to-back meetings, and the
  // "Last time" recap when a recurring meeting starts. Local reads; the one
  // model call (talking points) runs only on the user's button, through the
  // provider routing the notes use, and only when the notes may go there.
  configureAssistService({
    // Gmail (Settings › Connectors): recent threads with the attendees, when connected and allowed. [] otherwise.
    recentEmails: (emails) => require('./services/outputs/gmailIpc').gmailBriefContext(emails),
    loadMeetings: (sinceMs) => {
      try { return require('./db/DatabaseManager').DatabaseManager.getInstance().getMeetingsWithNotesSince(sinceMs, 400); } catch { return []; }
    },
    kvGet: (key) => {
      try { return require('./db/DatabaseManager').DatabaseManager.getInstance().getAppState(key); } catch { return null; }
    },
    kvSet: (key, value) => {
      try { require('./db/DatabaseManager').DatabaseManager.getInstance().setAppState(key, value); } catch { /* kept for this run only */ }
    },
    identity: () => {
      let email: string | undefined;
      let calendarName: string | undefined;
      try {
        const status = require('./services/CalendarManager').CalendarManager.getInstance().getConnectionStatus();
        email = status?.email;
        calendarName = status?.name;
      } catch { /* no calendar */ }
      return buildUserIdentity({ names: [appState.getCurrentUserName(), calendarName], emails: [email] });
    },
    setting: (key) => (SettingsManager.getInstance() as any).get(key),
    meetingActive: () => appState.getIsMeetingActive(),
    modelAllowed: () => {
      try {
        const scopes = SettingsManager.getInstance().get('providerDataScopes') as { post_call_summary?: boolean } | undefined;
        const llm = appState.processingHelper?.getLLMHelper?.();
        return notesMayUseModel(scopes, !!llm?.isUsingOllama?.());
      } catch { return false; }
    },
    generateTalkingPoints: async (system, user, shape, validate) => {
      const llm = appState.processingHelper?.getLLMHelper?.();
      if (!llm) return null;
      const { generateStructured, NOTE_CALL_TIMEOUT_MS } = require('./services/meeting/generateStructured');
      const result = await generateStructured({
        schemaName: 'meeting brief talking points',
        jsonShapeHint: shape,
        systemPrompt: system,
        userContent: user,
        validate,
        llmHelper: llm,
        disableRepairRetry: true,
        callOpts: { timeoutMs: NOTE_CALL_TIMEOUT_MS },
      });
      return result.ok && Array.isArray(result.data) ? result.data : null;
    },
    broadcast: (channel, payload) => {
      for (const w of BrowserWindow.getAllWindows()) {
        try { if (!w.isDestroyed()) w.webContents.send(channel, payload); } catch { /* window going away */ }
      }
    },
  });

  // Starts a meeting the way the Launcher's button does (saved devices,
  // retention, the mic-permission recovery) when a notification asks: the
  // meeting-detected one and the calendar reminder. The launcher's renderer
  // runs the start (App.tsx, meeting:start-request); with no live launcher,
  // main starts it.
  const requestMeetingStart = (req: MeetingStartRequest) => {
    const launcher = appState.getWindowHelper().getLauncherWindow();
    if (launcher && hasLiveRenderer(launcher)) {
      launcher.webContents.send('meeting:start-request', req);
      return;
    }
    // macOS keeps the app running after its windows are closed. Without them
    // the meeting recorded with nothing on screen.
    if (!launcher) appState.createWindow({ forMeeting: true });
    appState
      .startMeeting(req.calendarEventId ? { title: req.title, calendarEventId: req.calendarEventId, source: 'calendar' } : undefined)
      .catch((err) => {
        console.error('[Main] Meeting start from a notification failed:', err);
        if (!launcher) appState.getWindowHelper().switchToLauncher(true);
      });
  };

  // When a call starts in Zoom, Teams, Meet (…), offer to start Natively.
  const meetingDetector = wireMeetingDetection({
    platform: process.platform,
    native: withSharedMicUsers(loadNativeModule(), sharedMicUsers),
    self: { pid: process.pid, execPath: process.execPath },
    isMeetingActive: () => appState.getIsMeetingActive(),
    onCallSeen: () => appState.speechModelMayBeNeeded('call'),
    muted: () => meetingMuteSync.appShowsMute() || appState.getMeetingAutoStop().goesOnWithoutMic,
    promptsBlocked: () => nativePromptsBlocked(() => appState.getUndetectable()) || appState.getDisguise() !== 'none',
    events: () => {
      try {
        return require('./services/CalendarManager').CalendarManager.getInstance().getCachedEvents(30 * 60_000);
      } catch {
        return null;
      }
    },
    requestStart: requestMeetingStart,
    notify: electronNotify,
    closeNotification: closeDetectedNotification,
    // The launcher's "meeting detected" panel (App.tsx MeetingOfferToast). It
    // shows whenever the launcher is on screen; the notification is skipped
    // only while the user is looking at the launcher.
    showPanel: (offer) => {
      const launcher = appState.getWindowHelper().getLauncherWindow();
      if (launcher && hasLiveRenderer(launcher)) launcher.webContents.send('meeting:offer', offer);
    },
    launcherFocused: () => {
      const launcher = appState.getWindowHelper().getLauncherWindow();
      return !!launcher && hasLiveRenderer(launcher) && launcher.isVisible() && !launcher.isMinimized() && launcher.isFocused();
    },
    autoStart: () => SettingsManager.getInstance().get('meetingAutoStartEnabled') === true,
    lastTimeLine: (event) => require('./services/meeting/recurringMeetings').lastTimeNotificationLine(event),
  });
  registerMeetingDetection(meetingDetector, PhoneMirrorService.getInstance());

  // Dictation (Settings › Audio, off by default): its shortcut records the
  // mic, transcribes it with the user's speech provider, tidies it with their
  // model and puts it on the clipboard. Refused while a meeting runs.
  try {
    const { wireDictation, registerDictation } = require('./services/dictation/wireDictation');
    const dictationWiring = {
      platform: process.platform,
      appVersion: app.getVersion(),
      isEnabled: () => SettingsManager.getInstance().get('dictationEnabled') === true,
      isMeetingActive: () => appState.getIsMeetingActive(),
      promptsBlocked: () => nativePromptsBlocked(() => appState.getUndetectable()) || appState.getDisguise() !== 'none',
      llm: () => appState.processingHelper?.getLLMHelper?.() ?? null,
      inputDeviceId: () => appState.getLastInputDeviceId(),
      accelerator: () => KeybindManager.getInstance().getKeybind('dictation:toggle') ?? '',
    };
    registerDictation(wireDictation(dictationWiring), dictationWiring);
  } catch (err) {
    console.warn('[Main] Dictation unavailable:', (err as Error)?.message);
  }

  // A meeting still running when the app quits (or Windows ends the session,
  // or macOS shuts down) is written to disk for the next launch to recover and
  // write notes for; no notes are generated during the quit itself
  // (services/meeting/LiveMeetingJournal.ts). Between those moments the
  // transcript reaches disk at least every 15 s anyway.
  registerQuitFlush({
    platform: process.platform,
    app: app as any,
    powerMonitor: (() => { try { return require('electron').powerMonitor; } catch { return null; } })(),
    existingWindows: () => BrowserWindow.getAllWindows() as any,
    flush: (endedBy) => {
      // Notes typed after a meeting ended reach that meeting's copy too.
      try { appState.getLiveNotes().flushEndedSave(); } catch { /* best effort */ }
      return appState.getIntelligenceManager().flushLiveMeeting(endedBy);
    },
    onWindowsSessionEnd: () => appState.saveMeetingAudioForExit(),
  });
  meetingDetector.setEnabled(meetingDetectionOn);

  // One-time macOS screen recording permission prompt.
  //
  // We must fire this AFTER createWindow() so that:
  //   1. The Natively launcher window is visible and focused when the TCC dialog
  //      appears — macOS anchors the dialog to the frontmost app window on Ventura+.
  //      Without a visible window the dialog can appear behind other apps (Sequoia).
  //   2. In stealth/undetectable mode the dock icon is hidden, but the window is
  //      still visible — the dialog still has a surface to attach to.
  //
  // The 800ms delay lets the launcher's ready-to-show animation complete so the
  // window is fully composited before the system sheet appears above it.
  //
  // TCC caches the decision permanently after the first response — this block
  // runs exactly ONCE on the first launch of each unique packaged binary.
  // On every subsequent launch the status is 'granted' or 'denied', and we skip.
  if (process.platform === 'darwin') {
    setTimeout(async () => {
      try {
        const screenStatus = systemPreferences.getMediaAccessStatus('screen');
        console.log(`[Init] Screen recording permission status at startup: ${screenStatus}`);

        if (isDevTccBypassEnabled()) {
          // B5: Legacy dev bypass — see isDevTccBypassEnabled() docstring.
          // Without the env var, dev users get the same startup TCC flow as
          // production so production bugs are reproducible locally.
          console.log('[Init] Dev TCC bypass enabled — skipping startup screen-recording check');
          return;
        }

        if (screenStatus === 'not-determined') {
          // First launch: trigger the one-time TCC dialog by making a minimal
          // desktopCapturer call. macOS will show the permission sheet anchored
          // to our window. The user's response is stored permanently in the TCC
          // database — we do NOT check status immediately after because the dialog
          // is still open; the status will be read correctly next time `startMeeting`
          // is called (which is the correct gate for system audio access).
          console.log('[Init] Screen recording not-determined — showing one-time TCC dialog...');
          try {
            await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
          } catch (e) {
            // On some Electron builds getSources throws when permission is pending —
            // that's fine; the TCC dialog has still been triggered.
            console.log('[Init] getSources threw (expected during TCC pending state):', (e as Error).message);
          }
          // NOTE: Do NOT read afterStatus here — TCC response is async (dialog still open).
          // startMeeting() reads the status when the user actually tries to use audio.

        } else if (screenStatus === 'denied' && !appState.getAmbientChatEnabled()) {
          // Ambient AI Chat (Settings > General) means meetings never capture
          // system audio at all, so a denied Screen Recording grant is moot —
          // skip the banner rather than warning about a capability the app
          // isn't going to use.
          const screenCapability = await resolveMacSystemAudioCapability('startup permission check');
          if (screenCapability.effectiveDenied) {
            // Returning user who previously denied — show the banner immediately at startup
            // so they know system audio won't work before they even start a meeting.
            console.warn('[Init] Screen recording was previously denied — notifying UI banner.');
            appState.sendSystemAudioPermissionDenied(
              screenCapability.message ?? formatPermissionMessage('screen-recording-denied'),
              screenCapability.titleKey ?? permissionTitleKey('screen-recording-denied'),
            );
          }
        } else {
          // 'granted' or 'restricted' — nothing to do for screen recording.
          console.log(`[Init] Screen recording permission already resolved: ${screenStatus}`);
        }

        // UX1: also check Microphone permission at startup. The existing
        // screen-recording check above gave returning users with a denied
        // grant immediate feedback; do the same for the mic so users know
        // before they start a meeting that audio capture is blocked.
        // Symmetric to the screen-recording branch above.
        try {
          const micStatus = systemPreferences.getMediaAccessStatus('microphone');
          console.log(`[Init] Microphone permission status at startup: ${micStatus}`);
          // Ambient AI Chat never touches the mic either — see the
          // screen-recording branch above for why these banners are skipped.
          if (appState.getAmbientChatEnabled()) {
            // skip — no banner
          } else if (micStatus === 'denied') {
            console.warn('[Init] Microphone was previously denied — notifying UI banner.');
            appState.sendAudioCaptureFailed({
              channel: 'mic',
              message: formatPermissionMessage('mic-denied'),
              titleKey: permissionTitleKey('mic-denied'),
              attempt: 0,
              maxAttempts: 0,
              terminal: true,
              stuck: false,
            });
          } else if (micStatus === 'restricted') {
            console.warn('[Init] Microphone is restricted by device policy at startup.');
            appState.sendAudioCaptureFailed({
              channel: 'mic',
              message: 'Microphone is blocked by device policy. Ask your administrator to allow it for Natively.',
              attempt: 0,
              maxAttempts: 0,
              terminal: true,
              stuck: false,
            });
          }
          // 'granted' or 'not-determined' — no banner. 'not-determined' is
          // resolved at first meeting start via ensureMacMicrophoneAccess.
        } catch (micErr) {
          console.warn('[Init] Startup microphone permission check failed:', micErr);
        }
      } catch (e) {
        console.warn('[Init] Startup screen recording permission check failed:', e);
      }
    }, 800);
  }

  // Undetectable while the screen is mirrored to a projector or another
  // display (#630, presentationMirrorGuard.ts): the windows are hidden until
  // the mirror ends or the user presses Toggle Visibility. Polled while
  // Undetectable is on; display changes and window shows check at once.
  // mirrorShowGate holds a window that opens by itself (a meeting starting)
  // before it reaches the screen; the show check is the fallback.
  try {
    // Deferred a tick: a show handler runs inside the show path, which still
    // has its own visibility bookkeeping to finish.
    let checkQueued = false;
    const queueMirrorCheck = () => {
      if (checkQueued) return;
      checkQueued = true;
      setTimeout(() => {
        checkQueued = false;
        presentationMirrorGuard?.check();
      }, 0);
    };
    const mirrorShowGate = createMirrorShowGate({
      isGuarded: (win) => appState.isMirrorGuardedWindow(win),
      shouldHold: () => presentationMirrorGuard?.shouldHoldShow() ?? false,
      onHeld: queueMirrorCheck,
      log: (message) => console.log(message),
    });
    presentationMirrorGuard = createPresentationMirrorGuard({
      readMirrorState: () => {
        const { loadNativeModule } = require('./audio/nativeModuleLoader');
        const fn = loadNativeModule()?.getDisplayMirrorState;
        return typeof fn === 'function' ? fn() : null;
      },
      isUndetectable: () => appState.getUndetectable(),
      anyWindowVisible: () => appState.isAnyMirrorHideableWindowVisible(),
      isBusy: () => appState.areWindowsAwayForScreenshot(),
      hideAll: () => appState.hideWindowsForMirroring(),
      restore: (session) => appState.restoreWindowsAfterMirroring(session),
      merge: (earlier, later) => appState.mergeMirroringHides(earlier, later),
      releaseHeld: () => mirrorShowGate.releaseAll(),
      onShownAfterMirror: () => appState.sendMirrorNotice('shown-after-mirror'),
      // Never what keeps the process alive at quit.
      setInterval: (fn, ms) => {
        const handle = setInterval(fn, ms);
        handle.unref?.();
        return handle;
      },
      clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      log: (message) => console.log(message),
    });
    const watchShow = (win: BrowserWindow) => {
      mirrorShowGate.install(win);
      win.on('show', queueMirrorCheck);
    };
    BrowserWindow.getAllWindows().forEach(watchShow);
    app.on('browser-window-created', (_event, win) => watchShow(win));
    screen.on('display-added', queueMirrorCheck);
    screen.on('display-removed', queueMirrorCheck);
    presentationMirrorGuard.sync(appState.getUndetectable());
  } catch (e) {
    console.error('[Main] Failed to start the presentation mirror guard:', e);
  }

  // Undetectable also covers the process's non-BrowserWindow windows: file
  // pickers, message boxes, tooltips, popups (foreignWindowCaptureGuard.ts).
  try {
    foreignWindowCaptureGuard = createForeignWindowCaptureGuard({
      native: () => {
        const { loadNativeModule } = require('./audio/nativeModuleLoader');
        return loadNativeModule();
      },
      ownHandles: () => BrowserWindow.getAllWindows()
        .filter((w) => !w.isDestroyed())
        .map((w) => w.getNativeWindowHandle()),
      isUndetectable: () => appState.getUndetectable(),
      log: (message) => console.warn(message),
    });
    wrapAsyncDialogs(require('electron').dialog, foreignWindowCaptureGuard);
    foreignWindowCaptureGuard.sync(appState.getUndetectable());
    // An activation change resets sharing state on macOS; re-apply at once
    // rather than waiting for the next interval tick.
    const resweep = () => { foreignWindowCaptureGuard?.sweep(); };
    app.on('did-become-active', resweep);
    app.on('browser-window-focus', resweep);
  } catch (e) {
    console.error('[Main] Failed to start the foreign-window capture guard:', e);
  }
  // 2026-12-17 (plan C3): a window gaining focus re-reads the permissions (at most
  // once every 10 s; someone back from System Settings or Windows Settings) and
  // sends permission_state only for a kind whose state changed.
  app.on('browser-window-focus', () => { require('./services/telemetry/accountEvents').checkPermissions('focus'); });
  app.on('browser-window-focus', () => appState.speechModelMayBeNeeded('focus'));

  // Notes saved before the GitHub #662 fix can hold a model's "empty" reply
  // ("empty summary array.", "None"). Cleaned once, off the boot path, after the
  // originals are backed up to userData/backups (placeholderNotesMigration).
  setTimeout(() => {
    try {
      const { runPlaceholderNotesMigration } = require('./services/meeting/placeholderNotesMigration');
      const { SettingsManager } = require('./services/SettingsManager');
      const settings = SettingsManager.getInstance();
      const db = DatabaseManager.getInstance();
      const changed: string[] = runPlaceholderNotesMigration({
        isDone: () => settings.get('placeholderNotesCleaned') === true,
        markDone: () => { settings.set('placeholderNotesCleaned', true); },
        listSummaries: () => db.listMeetingSummaries(),
        replaceDetailedSummary: (id: string, detailed: any) => db.replaceDetailedSummary(id, detailed),
        rekeyNotesRating: (id: string, fromHash: string, toHash: string) => db.rekeyNotesRating(id, fromHash, toHash),
        backup: (rows: Array<{ id: string; summaryJson: string }>) => {
          const dir = path.join(app.getPath('userData'), 'backups');
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, `placeholder-notes-${Date.now()}.json`), JSON.stringify(rows, null, 1));
        },
      });
      if (changed.length) console.log(`[Main] Removed "empty" placeholders from the saved notes of ${changed.length} meeting(s).`);
    } catch (e: any) {
      console.warn('[Main] Placeholder notes cleanup skipped:', e?.message);
    }
  }, 9000);

  // Initialize CalendarManager
  try {
    const { CalendarManager } = require('./services/CalendarManager');
    const calMgr = CalendarManager.getInstance();
    // Reminders are system notifications (with a chime): their own OS window,
    // outside content protection, saying "Natively". Not while Undetectable or
    // a disguise is on (as meeting detection and dictation), and no Start while
    // a Natively meeting runs. Checked when each one fires, not when it is
    // scheduled, since either can change during the wait.
    calMgr.setNotificationSuppressor(
      () => nativePromptsBlocked(() => appState.getUndetectable()) || appState.getDisguise() !== 'none',
      () => appState.getIsMeetingActive(),
    );
    calMgr.init();
    // Re-fetched every few minutes by main itself (none while Undetectable:
    // no calendar traffic then, like the Launcher's poll).
    calMgr.startBackgroundRefresh(() => nativePromptsBlocked(() => appState.getUndetectable()));

    // The Launcher card and Settings › Calendar follow the connection wherever it changes.
    require('./services/calendar/calendarConnectionBroadcast').broadcastCalendarConnection(calMgr, () => BrowserWindow.getAllWindows());

    // Notes name the user by first name ("Evin"), not the account's full name.
    // Meetings saved before that are carried over once per account name, after
    // their originals are backed up to userData/backups (calendarNameMigration).
    // Off the boot path, and again whenever Calendar connects (a new account).
    const runCalendarNameMigration = () => {
      try {
        const status = calMgr.getConnectionStatus();
        if (!status?.connected || !status.name) return;
        const { runCalendarNameMigration: run } = require('./services/calendar/calendarNameMigration');
        const { SettingsManager } = require('./services/SettingsManager');
        const settings = SettingsManager.getInstance();
        const db = DatabaseManager.getInstance();
        const changed: string[] = run({
          fullName: status.name,
          getDoneFor: () => settings.get('calendarFirstNameMigratedFor'),
          setDoneFor: (name: string) => { settings.set('calendarFirstNameMigratedFor', name); },
          listMentioning: (text: string) => db.listMeetingSummariesMentioning(text),
          replaceDetailedSummary: (id: string, detailed: any) => db.replaceDetailedSummary(id, detailed),
          backup: (rows: Array<{ id: string; summaryJson: string }>) => {
            const dir = path.join(app.getPath('userData'), 'backups');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, `calendar-first-name-${Date.now()}.json`), JSON.stringify(rows, null, 1));
          },
        });
        if (changed.length) console.log(`[Main] Saved notes now use the first name in ${changed.length} meeting(s).`);
      } catch (e: any) {
        console.warn('[Main] Calendar first-name migration skipped:', e?.message);
      }
    };
    setTimeout(runCalendarNameMigration, 8000);
    calMgr.on('connection-changed', (connected: boolean) => { if (connected) runCalendarNameMigration(); });

    calMgr.on('start-meeting-requested', (event: any) => {
      console.log('[Main] Start meeting requested from calendar notification', event?.id);
      // Through the renderer's start path, like the Launcher's button (it used
      // to start in main: default devices, and a mic denial went unhandled).
      requestMeetingStart({ title: event.title, calendarEventId: event.id, via: 'reminder' });
    });

    calMgr.on('open-requested', () => {
      appState.centerAndShowWindow();
    });

    // The reminder's "Running late": the launcher opens the draft for this
    // event (App -> Launcher -> assist/AssistToday.tsx). Nothing is sent.
    calMgr.on('reminder-draft-requested', (event: any) => {
      showLauncherForReminderDraft({
        launcher: appState.getWindowHelper().getLauncherWindow(),
        meetingActive: appState.getIsMeetingActive(),
        undetectable: appState.getUndetectable(),
        centerAndShow: () => appState.centerAndShowWindow(),
        reassertStealth: () => appState.reassertUndetectableStealth(),
        reassertDock: () => appState.reassertDockPolicy(),
      }, event);
    });

    console.log('[Main] CalendarManager initialized');
  } catch (e) {
    console.error('[Main] Failed to initialize CalendarManager:', e);
  }

  // Meetings left in the old "Natively" profile folder come across to this one
  // (db/legacyMeetingImport.ts: 2.9.2 moved the folder and the old app, still
  // installed, keeps writing to the old name). Packaged only: a dev or agent
  // instance has its own folder on purpose. Off the boot path: it opens a
  // second database on the main process.
  if (app.isPackaged) {
    const legacyImportTimer = setTimeout(() => {
      try {
        const { importLegacyProfiles } = require('./db/legacyMeetingImport');
        // Batches land a few milliseconds apart; the list re-reads once per burst.
        let notifyTimer: ReturnType<typeof setTimeout> | null = null;
        const notifyMeetingsChanged = () => {
          if (notifyTimer) return;
          notifyTimer = setTimeout(() => {
            notifyTimer = null;
            BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.webContents.send('meetings-updated'); });
          }, 200);
        };
        importLegacyProfiles({
          platform: process.platform,
          appDataDir: app.getPath('appData'),
          userDataDir: app.getPath('userData'),
          dest: DatabaseManager.getInstance().getDb(),
          onBatch: notifyMeetingsChanged,
          log: (message: string) => console.log(message),
        }).then((results: Array<{ imported: number }>) => {
          // The copied meetings have a transcript and no search index yet. The
          // import left the request in the database; this only saves waiting
          // for the next launch.
          if (results.some((r) => r.imported > 0)) appState.getRAGManager()?.scheduleChunkBackfill();
        }).catch((e: any) => {
          console.warn('[Main] Old-profile meeting import skipped:', e?.message || e);
        });
      } catch (e: any) {
        console.warn('[Main] Old-profile meeting import skipped:', e?.message || e);
      }
    }, 3000);
    legacyImportTimer.unref?.();
  }

  // Recover unprocessed meetings (persistence check)
  appState.getIntelligenceManager().recoverUnprocessedMeetings().catch(err => {
    console.error('[Main] Failed to recover unprocessed meetings:', err);
  });

  logStartupPhase('initializeApp:complete');
  try { require('./utils/lifecycleTracker').LifecycleTracker.getInstance().markStartedUp(); } catch { /* best-effort */ }
  markStartupComplete();
  updateDiagnosticState({ phase: 'running' });
  // A freeze from here on is reported; dumps left by earlier crashes are read
  // once the launch has settled (diagnostics/).
  startFreezeWatchSafely();
  scheduleCrashScan(30_000);
  // How the app is set up and which local models it loads (telemetry/setupCore.mjs): a little later, off the start-up path.
  try {
    const setup = require('./services/telemetry/setupSnapshot') as typeof import('./services/telemetry/setupSnapshot');
    setup.startSetupDiagnostics({
      app, screen, powerMonitor: require('electron').powerMonitor, platform: process.platform, gpuOff: gpuOffThisRun,
      ai: async () => (await appState.processingHelper.getLLMHelper()?.describeSetup()) ?? {},
      graphics: () => askWindowForGraphics(appState.getWindowHelper().getLauncherWindow()),
      embedding: () => appState.getRAGManager()?.getEmbeddingPipeline().getActiveProviderDescription(),
    });
    setup.startLocalModelDiagnostics(() => getDiagnosticState().phase === 'quitting');
  } catch { /* diagnostics never stop a launch */ }

  // An Intel build on an Apple Silicon Mac now starts (lib/nativeArch.cjs
  // verifyAll); once per version it offers the Apple Silicon build, never
  // while Undetectable is on or a meeting runs (utils/appleSiliconNotice.ts).
  const appleSiliconNoticeTimer = setTimeout(() => {
    void maybeShowAppleSiliconNotice({
      platform: process.platform,
      isPackaged: app.isPackaged,
      translated: () => (app as any).runningUnderARM64Translation === true,
      undetectableOn: () => appState.getUndetectable(),
      meetingActive: () => appState.getIsMeetingActive(),
      currentVersion: app.getVersion(),
      userDataDir: app.getPath('userData'),
      showMessageBox: (opts) => require('electron').dialog.showMessageBox(opts),
      openExternal: (url) => shell.openExternal(url),
      log: (line) => console.log(line),
    });
  }, APPLE_SILICON_NOTICE_DELAY_MS);
  appleSiliconNoticeTimer.unref?.();

  // Refresh each keyed provider's model catalogue once it is older than its TTL
  // (LiveModelCatalogService.ttlFor), off the launch path, then re-check hourly:
  // an app left running for days otherwise kept its launch-time catalogue. The
  // check is TTL-gated, so most ticks make no network call. Both timers are
  // cleared on quit so they never start network calls mid-shutdown.
  const runCatalogRefresh = () => {
    try {
      const { LiveModelCatalogService } = require('./services/LiveModelCatalogService');
      LiveModelCatalogService.getInstance().refreshAllConfiguredProviders().catch((err: any) => {
        console.warn('[Main] Background live model catalog refresh encountered error:', err?.message);
      });
    } catch (e: any) {
      console.warn('[Main] Could not initiate background live model catalog refresh:', e?.message);
    }
  };
  const catalogRefreshTimer = setTimeout(runCatalogRefresh, 15000);
  // Hourly; mirrors LiveModelCatalogService.BACKGROUND_CHECK_MS without a
  // second require outside the try above.
  const catalogRefreshInterval = setInterval(runCatalogRefresh, 60 * 60 * 1000);
  catalogRefreshInterval.unref?.();
  app.once('before-quit', () => {
    clearTimeout(catalogRefreshTimer);
    clearInterval(catalogRefreshInterval);
  });

  // The local MCP server (Settings › Connections): back on only if the user left
  // it on. Off the launch path; stopped in will-quit.
  const mcpStartTimer = setTimeout(() => {
    try { require('./services/outputs/outputsIpc').startMcpServerIfEnabled(); } catch { /* optional */ }
  }, 4000);
  mcpStartTimer.unref?.();
  app.once('before-quit', () => clearTimeout(mcpStartTimer));

  // Server notices (2026-12-20): the first check is off the launch path, after
  // the identity source and credentials above are ready. A development run
  // without NATIVELY_NOTICES_URL leaves it off. On quit the pending state is
  // written at once and queued events are sent if the network allows.
  const noticesStartTimer = setTimeout(() => {
    try { require('./services/notices/NoticeService').NoticeService.getInstance().start(); } catch (err) {
      console.warn('[Init] server notices not started (non-fatal):', (err as Error)?.message);
    }
  }, 5000);
  noticesStartTimer.unref?.();
  const stopNotices = () => {
    try { require('./services/notices/NoticeService').NoticeService.getInstance().shutdown(); } catch { /* never in the way of the exit */ }
  };
  app.once('before-quit', () => {
    clearTimeout(noticesStartTimer);
    stopNotices();
  });
  // restart-app and a Windows session end can exit without before-quit
  process.once('exit', stopNotices);

  maybeForceDevPermissionBanner(appState);

  // Note: We do NOT force dock show here anymore, respecting stealth mode.

  app.on("activate", () => {
    console.log("App activated")
    if (process.platform === 'darwin') {
      if (appState.getUndetectable()) {
        // A LaunchServices re-open of the running app (clicking its pinned
        // Dock icon, `open -a`, Spotlight) has ALREADY made it a Foreground
        // app when this fires — measured: the tile came back ~5 ms before the
        // event and stayed. Not calling dock.show() is not enough; drive the
        // Dock back to hidden. (Identified in PR #595.)
        appState.reassertUndetectableStealth();
      } else if (appState.getHideDockIcon()) {
        // "Hide Dock icon" (#786): the re-open made the tile reappear the same
        // way; hide it again instead of showing it.
        appState.reassertDockPolicy();
      } else if (!appState.getIsMeetingActive()) {
        // Do NOT call dock.show() while a meeting is running — the dock icon
        // appearing mid-meeting is a critical stealth failure.
        if (app.dock) app.dock.show();  // app.dock is macOS-only (undefined elsewhere); darwin gated at 8080
      }
    }

    // A window whose page was ended from outside is up and empty, and counts as visible.
    appState.getWindowHelper().reviveDeadPages()

    // If no window exists, create it
    if (appState.getMainWindow() === null) {
      appState.createWindow()
    } else {
      // If the window exists but is hidden, clicking the dock icon should restore it
      if (!appState.isVisible()) {
        appState.toggleMainWindow();
      }
    }
  })

  // Quit when all windows are closed, except on macOS
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit()
    }
  })

  function stopAppManagedHindsight(reason: string): void {
    try {
      const { HindsightManager } = require('./services/HindsightManager');
      HindsightManager.getInstance().stopSync();
    } catch { /* optional */ }
  }

  function checkpointDatabase(reason: string): void {
    try {
      const { DatabaseManager } = require('./db/DatabaseManager');
      DatabaseManager.getInstance().checkpoint();
    } catch (e) {
      console.warn(`[main] DatabaseManager.checkpoint failed during ${reason} (non-fatal):`, e);
    }
  }

  app.on('will-quit', () => {
    // Flush the Provider Performance Profile before anything else touches the
    // disk. Its writes are debounced and the timer is unref'd (a cache must
    // never hold the event loop open), so without this the last few turns of a
    // session are lost on every graceful quit — which is precisely the turns a
    // user just told us about by quitting after them.
    try {
      const { getProviderPerformanceStore } = require('./llm/performance/ProviderPerformanceStore');
      getProviderPerformanceStore().dispose();
    } catch { /* a cache that cannot flush is not a reason to block quit */ }
    try { require('./services/FunnelTelemetry').funnelTelemetry.stop(); } catch { /* never blocks a quit */ }
    // Extension utilityProcesses are children of this process. One left running
    // keeps the app alive after every window has closed, which presents as a
    // hang on quit rather than as an error anyone sees. Fire-and-forget:
    // will-quit is synchronous, and stop() already hard-kills after asking for
    // a graceful dispose.
    try {
      const { disposeExtensions } = require('./services/extensions/appWiring');
      void disposeExtensions();
    } catch { /* teardown must never block a quit */ }
    // The local MCP server: drop its connections and stop listening. Its server is
    // unref'd, so even an unfinished close never holds the quit on either system.
    try { require('./services/outputs/outputsIpc').stopMcpServerOnQuit(); } catch { /* never blocks a quit */ }
    appState.stopNativeOomTraceSampling();
    nativeOomTrace.stop('will-quit');
    stopAppManagedHindsight('will-quit');
    checkpointDatabase('will-quit');
  });

  // Crash-loop guard: reload timestamps per webContentsId.
  const rendererReloadHistory = new Map<number, number[]>();
  const RENDERER_RELOAD_MAX = 3;            // max auto-reloads ...
  const RENDERER_RELOAD_WINDOW_MS = 60_000; // ... within this rolling window

  app.on('render-process-gone', (_event, webContents, details) => {
    const urlNow = (() => { try { return webContents?.getURL?.() || ''; } catch { return ''; } })();
    logCrashConsole('render-process-gone', {
      details,
      webContentsId: webContents?.id,
      webContentsUrl: urlNow || null,
    });
    console.warn('[main] render-process-gone:', details);
    // renderer_gone: the window's ?window= name, the reason, the exit code. Never throws.
    tellRendererGone(urlNow, details, webContents);
    // A crash left a dump: read it once it is written (diagnostics/crashReports.ts).
    if (isProcessCrashReason(details?.reason)) scheduleCrashScan(20_000);
    appState.windowlessMeeting.pageGone();

    // RECOVERY (2026-07-10): a renderer crash (e.g. the Fontations font trap on
    // macOS 26/27 — see the disable-features mitigation at top-of-module) kills
    // only the render process; the BrowserWindow and the main process survive.
    // Previously we only logged + closed the DB, leaving a blank/dead launcher
    // that the user reads as "the app crashed and won't come back." Now we
    // reload the dead webContents with a crash-loop backoff.
    //
    // CRITICAL: do NOT emergencyCloseDatabase on the RECOVER path. That call is
    // irreversible (it nulls the singleton DB with no reopen path), so closing
    // it here would hand the reloaded renderer a dead main-process DB (no
    // history/modes/persistence). The renderer does not own the DB — main does,
    // synchronously — so a renderer crash cannot corrupt it. We only close the
    // DB on TERMINAL paths (quit / non-crash / give-up).
    const reason = details?.reason;
    const isCrash =
      reason === 'crashed' ||
      reason === 'abnormal-exit' ||
      reason === 'oom' ||
      reason === 'integrity-failure';

    // Never fight an intentional teardown, and don't reload a clean/intentional
    // exit or an intentional kill.
    if (!isCrash || appState.isQuitting?.()) {
      // Only release the handle when the APP itself is going away — that is the
      // case the WAL-lock cleanup was written for.
      //
      // REGRESSION FIX (2026-08-07): a single renderer exiting cleanly while the
      // app keeps running (reason 'killed' / 'clean-exit', not quitting) used to
      // land here and close the database anyway, leaving the surviving app on a
      // dead handle for the rest of the session.
      if (appState.isQuitting?.()) {
        // The memory server too: it was stopped for any page of a running app,
        // and stayed off until the next start (2026-12-25).
        stopAppManagedHindsight('render-process-gone');
        emergencyCloseDatabase('render-process-gone');
      } else {
        logToFile(`[main] render-process-gone: non-crash reason=${reason} — not reloading, DB left open`);
      }
      return;
    }

    // Only auto-reload real user-facing windows. Transient/hidden helpers
    // (cropper = screenshot overlay; model-selector = hidden preload with a
    // known forceRestartOllama side-effect) should NOT be blindly reloaded.
    // Both replace their own dead window with a new hidden one instead, and
    // the notes window with one that shows again (discardDeadWindow in each
    // helper): at most three times a minute, and never while quitting. A rebuilt picker loads its list as the startup one
    // does, so it restarts Ollama only if Ollama is not answering. Reload
    // launcher / settings / overlay / aux floating chrome.
    const isRecoverableWindow =
      urlNow === '' /* URL unavailable — assume the main launcher */ ||
      /[?&]window=(launcher|settings|overlay|overlay-pill|overlay-toggle)\b/.test(urlNow) ||
      !/[?&]window=/.test(urlNow) /* no window tag → the default launcher */;
    if (!isRecoverableWindow) {
      logToFile(`[main] render-process-gone: not auto-reloading transient window (${urlNow})`);
      return;
    }

    const id = webContents?.id;
    if (typeof id !== 'number' || !webContents || webContents.isDestroyed?.()) {
      // WebContents gone entirely — recreate the launcher via the existing
      // helper (idempotent: no-ops if a launcher already exists). Keep the DB
      // OPEN so the recreated renderer is fully functional.
      try {
        appState.createWindow();
        logToFile('[main] render-process-gone: webContents destroyed, recreated launcher window');
      } catch (e: any) {
        logToFile(`[main] render-process-gone: window recreate failed: ${e?.message || e}`);
      }
      return;
    }

    const now = Date.now();
    const history = (rendererReloadHistory.get(id) || []).filter(
      (t) => now - t < RENDERER_RELOAD_WINDOW_MS
    );

    if (history.length >= RENDERER_RELOAD_MAX) {
      // Crash loop: stop reloading. NOW it is terminal — release the DB cleanly
      // and surface a single dialog. Do not loop.
      rendererReloadHistory.delete(id);
      logCrashConsole('render-process-gone-loop-giveup', {
        webContentsId: id,
        reloadsInWindow: history.length,
        windowMs: RENDERER_RELOAD_WINDOW_MS,
      });
      // Windows: the next launch starts with graphics acceleration off
      // (utils/gpuFallback.ts). Written before the dialog, which blocks.
      const gpuOutcome = recordGpuFallbackSafely('renderer_crash_loop');
      // A system dialog would show in a screen share (stealthPromptGate.ts),
      // and this one can fire mid-meeting. While Undetectable is on it is
      // logged instead; the app still exits below, just without a message.
      if (nativePromptsBlocked(() => appState.getUndetectable())) {
        logToFile('[main] render-process-gone-loop-giveup: error dialog skipped (Undetectable is on)');
      } else {
        try {
          // dialog is not imported at module top — require it lazily (matches
          // the native-arch gate handler's pattern above).
          const { dialog } = require('electron');
          holdFreezeWatch(() => dialog.showErrorBox('Natively — display error', crashLoopDialogMessage(gpuOutcome)));
        } catch { /* dialog best-effort */ }
      }
      // showErrorBox is modal and blocks until the user clicks OK, so the
      // terminal sequence runs AFTER they have seen the message. We told them
      // to restart, so actually end the process — leaving it alive here meant
      // the app kept running on a closed database if they ignored the dialog.
      stopAppManagedHindsight('render-process-gone-loop-giveup');
      terminateAfterFatalError('render-process-gone-loop-giveup', 1);
      return;
    }

    // Under the cap → reload. Keep the DB OPEN (main owns it; it is healthy).
    history.push(now);
    rendererReloadHistory.set(id, history);
    logToFile(
      `[main] render-process-gone: auto-reloading webContents ${id} ` +
      `(attempt ${history.length}/${RENDERER_RELOAD_MAX} within ${RENDERER_RELOAD_WINDOW_MS}ms)`
    );
    try {
      webContents.reloadIgnoringCache();
    } catch (e: any) {
      logToFile(`[main] render-process-gone: reload failed: ${e?.message || e}`);
    }
  });

  app.on('child-process-gone', (_event, details) => {
    logCrashConsole('child-process-gone', { details });
    console.warn('[main] child-process-gone:', details);
    // A Chromium child (GPU / Utility / etc.) dying is NOT terminal for the
    // main process — Chromium relaunches those services and the app keeps
    // running (live-verified: SIGKILLed GPU is respawned within seconds).
    // emergencyCloseDatabase() is irreversible (nulls the singleton with no
    // reopen path — see the render-process-gone note above), so closing here
    // turned every recoverable child restart into silent, session-wide
    // persistence loss. Only close on an actual teardown, where the child
    // exodus is part of the quit.
    // At quit the app ends its own model processes before it saves the meeting that is
    // still running: closing here would lose that save. will-quit writes it all out.
    if (appState.isQuitting?.() && isOwnHelper(details)) return;
    if (appState.isQuitting?.()) {
      stopAppManagedHindsight('child-process-gone');
      emergencyCloseDatabase('child-process-gone');
      return;
    }
    // Three GPU process crashes within an hour (Chromium's own rule): Windows
    // starts the next launch with graphics acceleration off (utils/gpuFallback.ts).
    if (details?.type === 'GPU' && isProcessCrashReason(details?.reason) && gpuCrashLoop.note()) {
      recordGpuFallbackSafely('gpu_crash_loop');
    }
    if (isProcessCrashReason(details?.reason)) {
      // child_gone at once (which helper, why, its exit code; the local speech
      // model's own process is 'speech', utils/modelWorkerHost.ts), then the dump.
      try {
        const props = childGoneProps(details, { ...getDiagnosticState(), lastEvents: lastEvents(), childStartedAt: require('./utils/modelWorkerHost').helperStartedAt(details?.name), runStartedAt: RUN_STARTED_AT_MS });
        const nth = props ? childGoneRepeats(props) : 0;
        if (props && nth) require('./services/telemetry/TelemetryService').telemetryService.track({ name: 'child_gone', status: 'error', properties: { ...props, nth, ...memoryNow() } });
      } catch { /* telemetry never into crash handling */ }
      scheduleCrashScan(20_000);
    }
  });

  // TODO(electron43): dead event on Electron 43; remove after verifying child-process-gone covers GPU crashes on macOS+Windows
  // The `as any` is type-only: Electron 43 dropped 'gpu-process-crashed' from its
  // typings, so no overload matches. The listener is deliberately KEPT registered
  // (removing it would be a behaviour change).
  app.on('gpu-process-crashed' as any, (_event: Electron.Event, killed: boolean) => {
    logCrashConsole('gpu-process-crashed', { killed });
    // Deprecated alias of child-process-gone {type:'GPU'} — same policy:
    // a GPU restart is recoverable; never destroy the DB for it.
    if (appState.isQuitting?.()) {
      emergencyCloseDatabase('gpu-process-crashed');
    }
  });

  app.on('gpu-info-update', () => {
    logToFile('[DIAG:gpu-info-update] GPU process info changed');
  });

  // "Restart and update" on macOS closes every window before before-quit is sent:
  // an overlay that is up must not take that for a click on its close button.
  nativeUpdater?.once('before-quit-for-update', () => appState.setQuitting(true));

  // Local embedding workers must be idle before the process exits (2026-09-22):
  // quitting while one was inside a native ONNX call aborted the app with
  // SIGABRT (see LocalEmbeddingProvider.shutdownForQuit). Deferred ONCE and
  // bounded so a wedged worker cannot hold the quit hostage. Same code path on
  // macOS and Windows: both run the worker on a Node worker_thread that
  // process exit tears down.
  //
  // 2026-10-14: the same is true of EVERY ONNX worker, not only the embedder —
  // local STT (a quit during a meeting lands mid-inference almost by
  // definition), a model download in its final load, the reranker, the router.
  // Process exit stops a worker thread exactly as terminate() does. So the
  // quit is now deferred whenever any of them is alive: the embedder first
  // finishes the batch it owes (losing it loses indexed chunks), then every
  // live worker is asked to exit and the quit waits until they have. An idle
  // worker is gone in milliseconds; a busy one when its current native call
  // returns. If one outlasts the bound the quit goes ahead anyway.
  let localEmbeddingQuitDrainStarted = false;
  const LOCAL_EMBEDDING_QUIT_DRAIN_MS = 5_000;
  // A worker reads the stop request only once its current native call returns.
  // Measured per call on an M4 (2026-10-14): Whisper Medium encoder ~4.3 s,
  // Large v3 Turbo 8-11 s, both on 4 threads; slower machines take longer, and
  // loading a large model is one call too. Quitting before it returns aborts
  // the app, so the bound covers the slowest model this app offers. Idle
  // workers exit in milliseconds, so an ordinary quit is not slowed.
  const ONNX_WORKER_QUIT_WAIT_MS = 15_000;
  let localEmbeddingQuitDrainRunning = false;
  /** The shortcut and typing hook ends for good, and the keyboard goes back. Joins its thread; safe to call twice. */
  const endKeyboardHookForQuit = (): void => {
    if (process.platform === 'darwin' || process.platform === 'win32') {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { StealthKeyboardManager } = require('./services/StealthKeyboardManager');
        StealthKeyboardManager.getInstance().stopForQuit();
      } catch (e) {
        console.error('[main] Failed to stop StealthKeyboardManager during shutdown:', e);
      }
    }
  };
  /** True when the quit was deferred; before-quit returns and re-runs on app.quit(). */
  const deferQuitForLocalEmbeddingDrain = (event: Electron.Event): boolean => {
    // Quit asked for again meanwhile: the drain quits when it is done. Letting
    // this one through ended the app inside the native call the drain waits for.
    if (localEmbeddingQuitDrainRunning) {
      event.preventDefault();
      return true;
    }
    if (localEmbeddingQuitDrainStarted) return false;
    localEmbeddingQuitDrainStarted = true;
    try {
      const { LocalEmbeddingProvider } = require('./rag/providers/LocalEmbeddingProvider');
      const { liveOnnxWorkerCount, retireAllOnnxWorkers } = require('./utils/onnxWorkerShutdown');
      // A model held in the user's Ollama stays there after us unless it is given back.
      const llmHelper = appState.processingHelper?.getLLMHelper?.();
      const givesBackOllama = !!llmHelper?.holdsOllamaModel?.();
      if (!LocalEmbeddingProvider.hasInFlightWorkForQuit() && liveOnnxWorkerCount() === 0 && !givesBackOllama) return false;
      event.preventDefault();
      localEmbeddingQuitDrainRunning = true;
      appState.setQuitting(true);
      endKeyboardHookForQuit(); // now, not after the wait: it swallowed the shortcuts meanwhile
      const startedAt = Date.now();
      console.log(`[Main] Quit deferred: stopping ${liveOnnxWorkerCount()} local model worker(s) before exit...`);
      void LocalEmbeddingProvider.shutdownAllForQuit(LOCAL_EMBEDDING_QUIT_DRAIN_MS)
        .then((outcomes: string[]) => console.log(`[Main] Local embedding workers stopped for quit in ${Date.now() - startedAt}ms: ${outcomes.join(', ')}`))
        .catch((e: unknown) => console.warn('[Main] Local embedding quit drain failed; quitting anyway:', e))
        .then(() => (givesBackOllama ? llmHelper!.releaseOllamaModels() : undefined))
        .then(() => retireAllOnnxWorkers(ONNX_WORKER_QUIT_WAIT_MS))
        .then((r: { asked: number; stillAlive: number }) => {
          if (r.asked > 0) console.log(`[Main] Local model workers stopped for quit in ${Date.now() - startedAt}ms: ${r.asked - r.stillAlive}/${r.asked} exited`);
          if (r.stillAlive > 0) console.warn(`[Main] ${r.stillAlive} local model worker(s) still inside a native call at the quit deadline; quitting anyway.`);
        })
        .catch((e: unknown) => console.warn('[Main] Local model worker quit stop failed; quitting anyway:', e))
        .finally(() => {
          localEmbeddingQuitDrainRunning = false;
          app.quit();
        });
      return true;
    } catch (e) {
      localEmbeddingQuitDrainRunning = false;
      console.warn('[Main] Local embedding quit drain unavailable; quitting normally:', e);
      return false;
    }
  };

  // Scrub API keys from memory on quit to minimize exposure window
  app.on("before-quit", (event) => {
    if (deferQuitForLocalEmbeddingDrain(event)) return;
    console.log("App is quitting, cleaning up resources...");
    appState.setQuitting(true);

    // Flush any queued context-debug JSONL writes. Best-effort and async —
    // completed lines are already durable (append-per-record), so a hard kill
    // loses at most the in-flight tail.
    try {
      const { flushContextDebugWriter } = require('./context-intelligence/debug/jsonl-writer');
      void flushContextDebugWriter();
    } catch { /* debug logging only */ }

    // Stop the default-output watcher immediately after setting the quitting
    // flag so any straggler interval tick observes _isQuitting before native
    // audio handles start tearing down.
    try {
      appState.stopDefaultOutputWatcherForShutdown?.();
      appState.disposeAutoAnswerForShutdown?.();
      // The Chromium capture fallback's hidden window, if one was made.
      require('./audio/fallback/captureHost').disposeCaptureHost();
    } catch (e) {
      console.error('[main] Failed to stop DefaultOutputWatcher during shutdown:', e);
    }

    // A meeting still running when the app quits never reaches endMeeting, so
    // its funnel end is recorded here: written to the queue file synchronously
    // and sent at the next launch. Does nothing when no meeting is running.
    // (Its transcript is written for recovery by registerQuitFlush, above.)
    try { require('./services/FunnelTelemetry').funnelTelemetry.meetingEnded(appState.getIntelligenceManager().getAnswerCount()); } catch { /* analytics never blocks a quit */ }
    // What it heard, into the queue that stopAndSaveDesktopRelaySync() writes below.
    appState.endMeetingAudioForQuit();

    // 2026-07-08: TRUNCATE the SQLite WAL file early in shutdown.
    // On a force-quit (e.g. user ⌘Q during a meeting, macOS sending
    // SIGKILL after a hang, or `kill -9` from the auto-update flow) the
    // `-wal` file may be left mid-transaction. The next launch's
    // `new Database(dbPath)` then either:
    //   1. Hangs on a kernel lock the OS believes is held by the dead
    //      process (the user sees a frozen launcher), or
    //   2. Reads partial data, fails a migration, and degrades to
    //      `db: null` silently.
    // PRAGMA wal_checkpoint(TRUNCATE) is synchronous and fast (<5ms
    // typically) and writes any pending WAL frames to the main .db
    // before exit. Idempotent and safe to call even when db is null.
    checkpointDatabase('before-quit');
    // Diagnostics still queued for our server: saved for the next launch. No
    // last send here: a quit does not wait for it, and a send that got out
    // after the save would go again from the saved copy at the next launch.
    try { require('./services/telemetry/desktopRelay').stopAndSaveDesktopRelaySync(); } catch { /* best effort */ }

    // Stop an app-managed Hindsight server SYNCHRONOUSLY (kills the detached process group
    // → no orphaned Python/Postgres). No-op unless we spawned one. Must be sync: the app
    // can exit before any async kill completes.
    stopAppManagedHindsight('before-quit');

    // Review-prompt service: close any in-flight session so total_usage_ms
    // captures this run, then flush the debounced state write (250ms window)
    // synchronously so a user dismissing the prompt 100ms before quit isn't
    // re-prompted on next launch. Idempotent with the renderer's
    // beforeunload path (which also calls review:flush-session).
    try {
      const { ReviewService, getReviewApiKey, getReviewHardwareId } = require('./services/ReviewService');
      const reviewService = ReviewService.getInstance();
      const totals = reviewService.beforeQuit();
      if (totals.counted) {
        const apiKey = getReviewApiKey();
        getReviewHardwareId()
          .then((hwid: string | null) => reviewService.reportUsage(apiKey, hwid, totals.usage_ms))
          .catch(() => {});
      }
    } catch { /* optional */ }

    // Local-model download service: synchronously flush the in-flight state
    // map to disk and terminate every live worker. Without this, a quit
    // mid-download (e.g. user force-quits while a 1.5GB Whisper Medium is
    // downloading) leaves the service's state file in a stale
    // 'downloading' state forever, AND any workers keep running until the
    // process is actually reaped. The next launch rehydrates to
    // 'interrupted' (or 'complete' if the bytes actually landed).
    try {
      const { LocalModelDownloadService } = require('./services/LocalModelDownloadService');
      LocalModelDownloadService.getInstance().pauseForShutdown();
    } catch { /* optional */ }

    // ROUND 2 FIX (#9): synchronously stop the CGEventTap worker thread
    // BEFORE V8 starts tearing down. The tap callback holds an
    // Arc<ThreadsafeFunction> that calls into napi from a non-V8 thread;
    // if V8 is mid-teardown when the callback runs, napi's release path
    // crashes. stop() joins the worker, guaranteeing no in-flight callbacks
    // remain by the time we return.
    //
    // ORDERING NOTE: this MUST happen before any subsequent napi-touching
    // cleanup (cropper.dispose, ollama.stop, phoneMirror.dispose). Those
    // can spawn their own native threads or release napi resources, which
    // would race with our worker if it's still alive.
    // Stop BEFORE the napi-touching cleanup below on Windows too: the Windows
    // hook worker holds an Arc<ThreadsafeFunction> and calls into napi from a
    // non-V8 thread exactly like the macOS tap, so a keystroke firing during
    // V8 teardown would race the same way. (This guard was darwin-only.) stop()
    // alone was not enough there: it left the shortcut-guard's hook running.
    endKeyboardHookForQuit();

    // Dispose CropperWindowHelper to clean up IPC listeners and prevent memory leaks
    // This is critical to prevent resource leaks and ensure proper cleanup
    if (appState?.cropperWindowHelper) {
      appState.cropperWindowHelper.dispose();
    }

    // Cancel any pending RAG auto-reindex timer (could fire ~15s — or the long
    // drain-poll — after quit) and terminate the VectorStore worker thread.
    try {
      const rag = appState.getRAGManager();
      rag?.cancelPendingReindex();
      void rag?.dispose();
    } catch (e) {
      console.error('[main] Failed to dispose RAGManager during shutdown:', e);
    }

    // Kill Ollama if we started it
    OllamaManager.getInstance().stop();

    // Stop any in-flight Settings > Audio test so the OS mic indicator turns
    // off cleanly on quit. Without this, a user who quits while on the Audio
    // tab leaves `audioTestCapture` running on the deferred setImmediate path,
    // and the CoreAudio HAL handle can outlive V8 teardown — keeping the
    // orange mic-in-use indicator briefly visible in the macOS menu bar after
    // the process exits. Idempotent (no-op if no test is running).
    try {
      appState.stopAudioTest();
    } catch (e) {
      console.error('[main] Failed to stop audio test during shutdown:', e);
    }

    // Tear down the Phone Mirror service so the OS port is freed cleanly.
    PhoneMirrorService.getInstance().dispose().catch((err) =>
      console.error('[Main] PhoneMirror dispose failed:', err)
    );

    // Best-effort WAL checkpoint so a crash/force-quit followed by immediate
    // relaunch has less recovery work and fewer chances to trip over a large
    // or stale natively.db-wal. Must be synchronous and must never block quit.
    // 2026-07-08: now uses the new `close()` method which checkpoints AND
    // closes the better-sqlite3 connection so the file lock is released
    // before the process exits. A stale lock on a brand-new user profile
    // would cause the next launch to hang on `new Database(dbPath)`.
    //
    // The shutdown is recorded first: record() is a synchronous INSERT into the
    // same file and swallows its own errors, so after the close (it ran in
    // will-quit) the row was lost with no signal. Only the graceful path emits
    // it: SIGTERM/SIGINT call app.exit(), which skips before-quit, and a killed
    // app records no shutdown.
    try {
      const { recordAppShutdown } = require('./services/usageInstrumentation');
      recordAppShutdown();
    } catch { /* instrumentation must never block a quit */ }
    try {
      const { DatabaseManager } = require('./db/DatabaseManager');
      const dbMgr = DatabaseManager.getInstance();
      dbMgr.checkpoint?.();
      dbMgr.close?.();
    } catch (e) {
      console.error('[Main] Failed to checkpoint/close database during shutdown:', e);
    }

    try {
      const { CredentialsManager } = require('./services/CredentialsManager');
      CredentialsManager.getInstance().scrubMemory();
      appState.processingHelper.getLLMHelper().scrubKeys();
      console.log('[Main] Credentials scrubbed from memory on quit');
    } catch (e) {
      console.error('[Main] Failed to scrub credentials on quit:', e);
    }

    // Clean up screenshot queues to prevent residual PNG files on disk.
    // Must run on the LIVE AppState helper: clearQueues() only deletes the
    // files listed in the instance's in-memory queues, and a fresh
    // `new ScreenshotHelper()` starts with empty queues (the constructor
    // never scans the directory) — so the old code deleted nothing while
    // logging success, and captured meeting screenshots accumulated forever
    // (F-111, live-reproduced in scripts/audit/F-111-repro.mjs).
    try {
      appState.getScreenshotHelper()?.clearQueues();
      getImageOptimizer().cleanupAll();
      console.log('[Main] Screenshot queues cleared on quit');
    } catch (e) {
      console.error('[Main] Failed to clear screenshot queues on quit:', e);
    }

    // PHASE-2E: mark this as a clean exit so the next-launch marker doesn't
    // show "previous session crashed". Last write wins — placed at the end
    // of the cleanup handler so a throw earlier in the chain still leaves
    // the marker with the originating quit reason.
    try {
      const { LifecycleTracker } = require('./utils/lifecycleTracker');
      // Only mark clean if no specific quit reason was set (e.g. an
      // updater install). Those should retain their explicit reason.
      LifecycleTracker.getInstance().markCleanExit();
    } catch { /* best-effort */ }
  })



  // app.dock?.hide() // REMOVED: User wants Dock icon visible
  app.commandLine.appendSwitch("disable-background-timer-throttling")
}

// Start the application
initializeApp().catch((err) => {
  // Close DB BEFORE writing the process report so the next launch never
  // sees a stale WAL from this half-open app. The helper is idempotent
  // and safe even if DatabaseManager.getInstance() throws (early-boot
  // failure where the DB was never opened).
  try { emergencyCloseDatabase('initializeApp-failed'); } catch { /* best-effort */ }
  const reportPath = isNativeArchGateCrash(err)
    ? null
    : writeProcessReport('initializeApp-failed');
  logCrashConsole('initializeApp-failed', {
    error: formatCrashError(err),
    reportPath,
    skippedReport: isNativeArchGateCrash(err) ? 'native-arch-gate' : undefined,
  });
  console.error(err);
  // Startup never completed and the database handle is gone. The native-arch
  // gate renders its own dialog and exits from its dedicated handler, so skip
  // it here and let that path own the user-facing message.
  if (!isNativeArchGateCrash(err)) {
    showStartupFailureNotice(err);
    terminateAfterFatalError('initializeApp-failed', 1, err);
  }
})
