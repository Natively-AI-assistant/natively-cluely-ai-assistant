/**
 * Native crash reports (2026-12-22).
 *
 * WHY: a crash in native code (the audio module, onnxruntime, Electron itself,
 * a graphics driver) kills a process without a JavaScript error. Before this,
 * such a run reached us only as `app_run_ended how: 'vanished'` or a bare
 * `renderer_gone reason: 'crashed'`, and a user's .ips file when they thought
 * to send one. Electron's crash reporter writes a minidump for every such
 * crash, in every process, on both systems.
 *
 * WHAT LEAVES THE MACHINE: never the dump (it holds memory, so it may hold
 * what the user said or typed). The app reads each new dump itself
 * (minidumpCore.summarizeMinidump: which process, the exception, the crashing
 * file and offset, a short call chain of file+offset, the thread's name) and
 * sends that summary as one `native_crash` event through the desktop relay,
 * which stores it with the rest of the app's diagnostics and raises it in
 * Sentry. Analytics off: nothing is sent (the relay's own rule). The dumps
 * stay in the crash folder (app.getPath('crashDumps')), which crashpad keeps
 * pruned; the summaries are also kept in userData/crash-reports.json and in
 * natively_debug.log, so a debug export carries them.
 *
 * Uploads are off (uploadToServer: false): nothing goes to any crash server.
 * The system's own crash report (macOS .ips) is still written
 * (ignoreSystemCrashHandler stays false).
 *
 * Same code on macOS and Windows; the dump folders differ (crashReportsCore
 * dumpFolders), and both systems' layouts are tested.
 */
import fs from 'node:fs';
import path from 'node:path';
import { summarizeMinidump, type MinidumpSummary } from './minidumpCore.mjs';
import {
  crashEventProps,
  crashLogLine,
  dumpFolders,
  parseSeen,
  pickDumps,
  serializeSeen,
  type DumpFile,
} from './crashReportsCore.mjs';
import { getDiagnosticState, onDiagnosticState } from './diagnosticState';
import { onEventTrail } from './eventTrail';

export const CRASH_SEEN_FILE = 'crash-reports-seen.json';
export const CRASH_HISTORY_FILE = 'crash-reports.json';
const HISTORY_MAX = 50;
const RSS_NOTE_MS = 60_000;

interface CrashReporterLike {
  start(options: Record<string, unknown>): void;
  addExtraParameter(key: string, value: string): void;
}

let reporter: CrashReporterLike | null = null;
let rssTimer: ReturnType<typeof setInterval> | null = null;
let scanning: Promise<number> | null = null;

/**
 * Starts the crash reporter: call before app 'ready', after userData is
 * final (the dump folder follows it), so every child process is watched.
 * Never throws.
 */
export function startCrashReporter(log: (line: string) => void = console.warn, impl?: CrashReporterLike): boolean {
  if (reporter) return true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const crashReporter = impl ?? (require('electron') as { crashReporter: CrashReporterLike }).crashReporter;
    crashReporter.start({ uploadToServer: false });
    reporter = crashReporter;
  } catch (err) {
    log(`[CrashReports] crash reporter not started: ${(err as Error)?.message ?? err}`);
    return false;
  }
  // The app's own process notes what it is doing, so its dump says so.
  onDiagnosticState((s) => {
    note('natively_meeting', s.meeting ? 'yes' : 'no');
    note('natively_models', s.models.join(','));
    note('natively_model_ids', s.modelIds.join(','));
    note('natively_phase', s.phase);
    note('natively_capture', s.audioStarting.join(','));
  });
  onEventTrail((names) => note('natively_events', names.join(',')));
  const noteRss = () => {
    try { note('natively_rss_mb', String(Math.round(process.memoryUsage().rss / 1048576))); } catch { /* */ }
  };
  noteRss();
  rssTimer = setInterval(noteRss, RSS_NOTE_MS);
  rssTimer.unref?.();
  return true;
}

function note(key: string, value: string): void {
  try { reporter?.addExtraParameter(key, value); } catch { /* a note never breaks the app */ }
}

export interface CrashScanDeps {
  platform: NodeJS.Platform;
  crashDumpsDir: string;
  userDataDir: string;
  /** When this run started (ms): a dump written since then is from one of this run's windows or helpers. */
  runStartedAtMs: number;
  now?: () => number;
  report: (props: Record<string, unknown>, summary: MinidumpSummary) => void;
  log?: (line: string) => void;
  /** The app's state now, for a window's or helper's crash from this run (default: diagnosticState). */
  live?: () => { meeting: boolean; models: string[]; modelIds?: string[] };
}

async function listDumps(dirs: string[]): Promise<DumpFile[]> {
  const out: DumpFile[] = [];
  for (const dir of dirs) {
    let names: string[] = [];
    try { names = await fs.promises.readdir(dir); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith('.dmp')) continue;
      const file = path.join(dir, name);
      try {
        const st = await fs.promises.stat(file);
        if (st.isFile()) out.push({ name, path: file, size: st.size, mtimeMs: st.mtimeMs });
      } catch { /* gone meanwhile */ }
    }
  }
  return out;
}

function appendHistory(userDataDir: string, entry: Record<string, unknown>): void {
  const file = path.join(userDataDir, CRASH_HISTORY_FILE);
  let list: unknown[] = [];
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(v?.reports)) list = v.reports;
  } catch { /* none yet, or unreadable: start again */ }
  list.push(entry);
  const body = JSON.stringify({ v: 1, reports: list.slice(-HISTORY_MAX) }, null, 1);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, body);
  fs.renameSync(tmp, file);
}

/**
 * Reads the dumps not yet reported and reports each (at most
 * MAX_REPORTS_PER_LAUNCH a call). Returns how many it reported. A scan
 * already running is joined, not repeated. Never throws.
 */
export function scanCrashDumps(deps: CrashScanDeps): Promise<number> {
  if (scanning) return scanning;
  scanning = scanOnce(deps).finally(() => { scanning = null; });
  return scanning;
}

async function scanOnce(deps: CrashScanDeps): Promise<number> {
  const log = deps.log ?? (() => {});
  const now = deps.now ?? Date.now;
  try {
    const seenFile = path.join(deps.userDataDir, CRASH_SEEN_FILE);
    let seen = new Set<string>();
    try { seen = parseSeen(await fs.promises.readFile(seenFile, 'utf8')); } catch { /* first scan */ }
    const files = await listDumps(dumpFolders(deps.platform, deps.crashDumpsDir));
    const { report, skip } = pickDumps(files, seen, now());
    if (!report.length && !skip.length) return 0;
    for (const f of skip) seen.add(f.name);
    let sent = 0;
    for (const f of report) {
      // Marked seen before it is read: a dump that crashes the reader (it never
      // should) is not read again at every launch.
      seen.add(f.name);
      try { await fs.promises.writeFile(seenFile, serializeSeen(seen)); } catch { /* next scan reads it again */ }
      let summary: MinidumpSummary | null = null;
      try { summary = summarizeMinidump(await fs.promises.readFile(f.path)); } catch { summary = null; }
      if (!summary) { log(`[CrashReports] ${f.name}: not a readable minidump`); continue; }
      const thisRun = f.mtimeMs >= deps.runStartedAtMs;
      const live = thisRun && summary.process !== 'browser' ? (deps.live ?? getDiagnosticState)() : null;
      const props = crashEventProps(summary, now(), live);
      log(crashLogLine(summary, f.name));
      try {
        appendHistory(deps.userDataDir, { at: new Date(now()).toISOString(), file: f.name, crashed_at: summary.crashed_at, ...props });
      } catch { /* the event still goes */ }
      try { deps.report(props, summary); sent++; } catch { /* */ }
    }
    try { await fs.promises.writeFile(seenFile, serializeSeen(seen)); } catch { /* */ }
    return sent;
  } catch (err) {
    log(`[CrashReports] scan failed: ${(err as Error)?.message ?? err}`);
    return 0;
  }
}

/** Notes a main-thread freeze in the local history too (the debug export carries it). */
export function recordFreezeLocally(userDataDir: string, entry: Record<string, unknown>): void {
  try { appendHistory(userDataDir, { at: new Date().toISOString(), kind: 'main_freeze', ...entry }); } catch { /* */ }
}

/** Tests only. */
export function __resetCrashReportsForTests(): void {
  if (rssTimer) clearInterval(rssTimer);
  rssTimer = null;
  reporter = null;
  scanning = null;
}
