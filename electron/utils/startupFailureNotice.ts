/**
 * What a person sees when Natively cannot start (2026-12-22).
 *
 * Until now a failed start-up exited without a word: the 3.3.x telemetry has
 * Windows installs whose every launch died loading a file (err_dlopen_failed,
 * module_not_found), and about a third of them never opened the app again.
 * Now a failure before start-up finishes shows one short system dialog: what
 * to try, and a reference (which file, why) that support can read back.
 *
 * Skipped, with the same text in the log instead:
 *   - Undetectable saved on: a system dialog shows in a screen share
 *     (stealthPromptGate.ts). Settings are not loaded this early, so the saved
 *     flag is read from disk, as the native-arch gate does.
 *   - Development builds: the console already has the error, and a modal
 *     would block agent and test launches.
 *   - The native-arch gate's own error: it shows its own dialog.
 *   - After start-up finished: a later crash is not a failed start.
 * At most one dialog per process.
 *
 * It also closes a hole. An import that throws while main.js is still loading
 * (a missing module) ran before main.ts had registered its uncaughtException
 * handler, so nothing ended the process: the app stayed alive with no window
 * until the user found it in the Task Manager or Activity Monitor.
 * installEarlyStartupExit() (registered by nativeArchGate.ts, the first import)
 * shows the notice and exits for exactly that window of time; main.ts marks
 * when its own handler takes over.
 *
 * Platforms: the dialog is Electron's showErrorBox, which works before 'ready'
 * on macOS and Windows. The advice differs only where the cause does (an
 * antivirus quarantine or the Visual C++ runtime on Windows, a refused code
 * signature on macOS); the platform is injected so tests run both.
 */

import fs from 'node:fs';
import { fatalErrorFacts, loadFailureFactsOf } from '../../src/lib/funnel/runEnd.mjs';

export interface StartupFailureFacts {
  /** Which file failed to load (runEnd.mjs LOAD_MODULES). */
  module?: string;
  /** Why (runEnd.mjs LOAD_ERRORS). */
  load?: string;
  /** For any other failure: the error's code or class, for the reference line. */
  code?: string;
}

export interface StartupNoticeText {
  title: string;
  detail: string;
}

const SITE = 'natively.software';

function machineName(platform: NodeJS.Platform): string {
  switch (platform) {
    case 'darwin': return 'macOS';
    case 'win32': return 'Windows';
    default: return 'Your system';
  }
}

/** The dialog's text for one failure. Pure: platform and facts in, text out. */
export function startupFailureText(platform: NodeJS.Platform, facts: StartupFailureFacts): StartupNoticeText {
  const title = "Natively couldn't start";
  const reinstall = `If it still doesn't start, download Natively again from ${SITE} and reinstall it.`;
  let body: string;
  switch (facts.load) {
    case 'blocked_by_antivirus':
      body = `Your antivirus blocked one of Natively's files. Allow Natively in your antivirus, then download Natively again from ${SITE} and reinstall it.`;
      break;
    case 'blocked_by_policy':
      body = platform === 'win32'
        ? "A security policy on this computer blocked one of Natively's files. On a work computer, ask your IT team to allow Natively."
        : `${machineName(platform)} blocked one of Natively's files. Download Natively again from ${SITE} and reinstall it.`;
      break;
    case 'code_signature':
      body = `${machineName(platform)} refused to open one of Natively's files. Download Natively again from ${SITE} and reinstall it.`;
      break;
    case 'out_of_memory':
      body = `${platform === 'darwin' ? 'Your Mac' : 'Your computer'} ran low on memory while Natively was starting. Close some apps or restart your computer, then open Natively again.`;
      break;
    case 'access_denied':
    case 'file_in_use':
      body = `Another program blocked one of Natively's files, often an antivirus or a backup tool. Restart your computer and open Natively again. ${reinstall}`;
      break;
    case 'wrong_arch':
      body = `This copy of Natively was made for a different processor. Download the right version from ${SITE} and reinstall it.`;
      break;
    default:
      if (facts.module) {
        body = `Natively couldn't load one of its files. Restart your computer and open Natively again. ${reinstall}`;
        // Windows error 126 on a file that is there: a DLL it needs is not.
        // The ONNX runtime needs the Visual C++ runtime, which some machines lack.
        if (platform === 'win32' && facts.load === 'missing_dependency') {
          body += " If that doesn't help either, install the latest Microsoft Visual C++ Redistributable (x64) from Microsoft's website.";
        }
      } else {
        body = `Something went wrong while Natively was starting, so it closed. Open Natively again. If it keeps happening, restart your computer. ${reinstall}`;
      }
  }
  const reference = facts.module
    ? `Reference: ${facts.module}, ${facts.load ?? 'other'}`
    : `Reference: startup${facts.code ? `, ${facts.code}` : ''}`;
  return { title, detail: `${body}\n\n${reference}` };
}

export function isNativeArchError(err: unknown): boolean {
  return err instanceof Error && /^\[nativeArch(?::packaged)?\]/.test(err.message);
}

/** The facts a thrown value gives: which file and why, else its code or class. */
export function startupFailureFactsOf(err: unknown, fileExists?: (file: string) => boolean): StartupFailureFacts {
  const load = loadFailureFactsOf(err, { fileExists });
  if (load.module) return { module: load.module, load: load.load };
  const f = fatalErrorFacts(err);
  const code = f.code ?? (f.name && f.name !== 'Error' ? f.name : undefined);
  return code ? { code: code.slice(0, 40) } : {};
}

export interface StartupFailureNoticeDeps {
  platform: NodeJS.Platform;
  isPackaged: () => boolean;
  /** Undetectable as saved on disk. */
  undetectableOn: () => boolean;
  showErrorBox: (title: string, detail: string) => void;
  log?: (message: string) => void;
  fileExists?: (file: string) => boolean;
}

export interface StartupFailureNotice {
  /** Show the notice for a failure before start-up finished. True if a dialog was shown. */
  show(err: unknown): boolean;
  markStartupComplete(): void;
  isStartupComplete(): boolean;
}

export function createStartupFailureNotice(deps: StartupFailureNoticeDeps): StartupFailureNotice {
  let decided = false;
  let startupComplete = false;
  const log = (m: string) => { try { deps.log?.(m); } catch { /* never from a crash path */ } };
  return {
    show(err: unknown): boolean {
      if (startupComplete || decided || isNativeArchError(err)) return false;
      decided = true;
      let text: StartupNoticeText;
      try {
        text = startupFailureText(deps.platform, startupFailureFactsOf(err, deps.fileExists));
      } catch {
        text = startupFailureText(deps.platform, {});
      }
      const oneLine = `${text.title}: ${text.detail.replace(/\s+/g, ' ')}`;
      let packaged = false;
      try { packaged = deps.isPackaged(); } catch { packaged = false; }
      if (!packaged) {
        log(`[Startup] ${oneLine} (no dialog in a development build)`);
        return false;
      }
      let hidden = false;
      // Unreadable settings still get the dialog, as with the arch gate.
      try { hidden = deps.undetectableOn() === true; } catch { hidden = false; }
      if (hidden) {
        log(`[Startup] ${oneLine} (dialog skipped: Undetectable is on)`);
        return false;
      }
      log(`[Startup] ${oneLine}`);
      try {
        deps.showErrorBox(text.title, text.detail);
        return true;
      } catch (e) {
        log(`[Startup] could not show the dialog: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    },
    markStartupComplete(): void { startupComplete = true; },
    isStartupComplete(): boolean { return startupComplete; },
  };
}

// ── The app's own instance ───────────────────────────────────────────────

let notice: StartupFailureNotice | null = null;

function appNotice(): StartupFailureNotice {
  if (notice) return notice;
  // Lazy: this module is loaded by the first import of main.ts, and under
  // plain Node (tests) `electron` is not the Electron API.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const electron = require('electron');
  notice = createStartupFailureNotice({
    platform: process.platform,
    isPackaged: () => electron.app?.isPackaged === true,
    undetectableOn: () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { savedUndetectableOn } = require('../services/stealthPromptGate');
      return savedUndetectableOn(electron.app.getPath('userData'));
    },
    showErrorBox: (title, detail) => electron.dialog.showErrorBox(title, detail),
    log: (m) => console.error(m),
    fileExists: (file) => {
      try { return fs.existsSync(file); } catch { return true; }
    },
  });
  return notice;
}

/** main.ts: a fatal error before start-up finished. Never throws. */
export function showStartupFailureNotice(err: unknown): boolean {
  try { return appNotice().show(err); } catch { return false; }
}

/** main.ts, where start-up finishes (initializeApp:complete). */
export function markStartupComplete(): void {
  try { appNotice().markStartupComplete(); } catch { /* best-effort */ }
}

let mainHandlerReady = false;
let earlyExitInstalled = false;

/** main.ts, right after it registers its own uncaughtException handler. */
export function markMainHandlerReady(): void {
  mainHandlerReady = true;
}

export function isMainHandlerReady(): boolean {
  return mainHandlerReady;
}

/**
 * The decision the early handler makes, separate so it can be tested: act
 * only while main.ts's handler is not there yet, and never for the arch gate.
 */
export function earlyStartupExitApplies(err: unknown, mainReady: boolean): boolean {
  return !mainReady && !isNativeArchError(err);
}

/**
 * nativeArchGate.ts (the first import), after the lifecycle tracker's handler
 * so the run is marked fatal before the exit: an uncaught exception while
 * main.js is still loading shows the notice and ends the process.
 */
export function installEarlyStartupExit(): void {
  if (earlyExitInstalled) return;
  earlyExitInstalled = true;
  process.on('uncaughtException', (err) => {
    if (!earlyStartupExitApplies(err, mainHandlerReady)) return;
    try { console.error('[Startup] failed while loading:', err); } catch { /* best-effort */ }
    showStartupFailureNotice(err);
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      require('electron').app.exit(1);
    } catch {
      process.exit(1);
    }
  });
}
