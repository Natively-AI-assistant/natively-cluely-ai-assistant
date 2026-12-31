/**
 * Main-thread freeze detector (2026-12-22).
 *
 * The main process runs the app's JavaScript, the audio pipeline's JS side,
 * IPC and every window's commands. When it stops answering, every window
 * stops with it (a spinning cursor on macOS, "Not responding" on Windows),
 * and many people end it from the Dock, Task Manager or a restart. Those runs
 * then look like silent deaths (how: 'vanished') with nothing to say why.
 *
 * A worker thread watches a heartbeat the main thread writes twice a second
 * into shared memory. When the beat stops for FREEZE_REPORT_MS while
 * the worker's own timer keeps time (so the machine was not asleep, nor the
 * app napped), that is a freeze:
 *   - from FREEZE_MARKER_MS on, the worker keeps freeze-marker.json in
 *     userData up to date, so a freeze the user ends by force is read at the
 *     next launch (app_run_ended frozen / freeze_sec);
 *   - when the beat comes back, the main thread is told how long it lasted
 *     (the main_freeze diagnostic) and the marker is removed. With it goes how
 *     much processor time the whole main process used meanwhile and how late
 *     this worker itself was woken: about as much as the freeze lasted = busy,
 *     next to none = it waited for the system, late = the system held the app back.
 *     And where the main thread stood (native-module/src/main_stack.rs), looked at
 *     as the freeze is noticed and once more a second later.
 * Both carry what the app was doing (meeting, local models, phase), which the
 * main thread hands the worker whenever it changes.
 *
 * A blocking dialog the app opens on purpose holds the watch (holdFreezeWatch).
 * Same code on macOS and Windows: worker_threads, a SharedArrayBuffer, fs.
 */
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';

export const FREEZE_MARKER_FILE = 'freeze-marker.json';
export const FREEZE_REPORT_MS = 6_000;
export const FREEZE_MARKER_MS = 10_000;
// Both threads wake for this as long as the app runs, so no oftener than the 6 s above need.
export const FREEZE_BEAT_MS = 500;
export const FREEZE_TICK_MS = 1_000;
/** The watching thread itself held up for longer than this: it slept with the computer, nothing before counts. */
export const FREEZE_STALL_MS = 3_000;
export const MAX_FREEZE_REPORTS_PER_RUN = 10;

export interface FreezeState {
  meeting: boolean;
  models: string[];
  /** Which models they are (diagnosticState modelIds). */
  modelIds?: string[];
  phase: string;
}

/** What tells a busy main process from a waiting one, and both from one the system held back. */
export interface FreezeKind {
  /** Processor time the main process used during the freeze, all its threads. */
  cpuMs: number;
  /** The longest the watching thread itself was woken too late meanwhile. */
  lateMs: number;
  /** The calls it was stuck in and for how many seconds, 'native:MicrophoneCapture.start=18.1' (timeCall). */
  calls: string[];
  /** Where it stood, nearest first, as a crash report names places; [] when that cannot be read. */
  stack: string[];
  /** A second later it stood elsewhere: it worked on. Null when it was not looked at twice. */
  moved: boolean | null;
  /** Pages the main process had to fetch from the disk meanwhile: many = its memory had been moved out. */
  pageIns: number;
  /** How busy the whole computer was meanwhile, percent; null when not known. */
  computerPct: number | null;
}

export interface FreezeMarker {
  pid: number;
  runStartedAt: string;
  version: string;
  startedAt: string;
  lastSeenAt: string;
  state: FreezeState;
  /** Where the main thread stood (FreezeKind stack). */
  stack?: string[];
}

/**
 * The worker, as source (eval): no file to ship or unpack, nothing from the
 * app bundle. Slot 0 of `beats`: the main thread's last beat, in ms of the
 * process's monotonic clock (process.hrtime, the same in every thread; it runs
 * on while the computer sleeps, on macOS too: measured on Electron 43). Slot 1:
 * non-zero while the app blocks on purpose.
 *
 * `floor`: nothing before it can be judged. It moves up whenever this thread
 * was itself held up (sleep where the clock runs on, App Nap, a starved
 * machine) or the app was blocking on purpose, so the beat from before such a
 * span never reads as a freeze that lasted through it.
 *
 * The native module is opened as the watch starts, not in a freeze: the main
 * thread may then be loading a library itself, and opening waits for it. Naming a
 * place can wait for the same lock, so the marker is written before the look, and
 * the time of a look never counts as a computer that slept.
 */
export const FREEZE_WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const os = require('node:os');
const w = workerData;
const beats = new BigInt64Array(w.beats);
const mono = () => Number(process.hrtime.bigint() / 1000000n);
let state = w.state;
let lastTick = mono();
let floor = lastTick;
let from = 0;
let marked = false;
let lastWrite = 0;
const cpuMs = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
let cpuAt = cpuMs();
let late = 0;
let native = null;
if (w.nativeFile) { try { native = require(w.nativeFile); } catch {} }
let stack = [];
let moved = null;
let looks = 0;
let before = null;
const load = () => { let busy = 0, all = 0; for (const c of os.cpus()) { for (const k in c.times) all += c.times[k]; busy += c.times.user + c.times.sys + c.times.nice + c.times.irq; } return { busy, all, pages: process.resourceUsage().majorPageFault }; };
function look() {
  looks++;
  try {
    const seen = native.mainThreadStack() || [];
    if (!stack.length) stack = seen;
    else if (seen.length) moved = seen.slice(0, 6).join() !== stack.slice(0, 6).join();
  } catch { native = null; }
}
function since() {
  try {
    const now = load();
    const all = now.all - before.all;
    return { pageIns: Math.max(0, now.pages - before.pages), computerPct: all > 0 ? Math.round(100 * (now.busy - before.busy) / all) : null };
  } catch { return { pageIns: 0, computerPct: null }; }
}
parentPort.on('message', (m) => { if (m && m.type === 'state') state = m.state; });
function removeMarker() { try { fs.rmSync(w.markerFile, { force: true }); } catch {} }
function writeMarker(now) {
  const wall = Date.now();
  const body = JSON.stringify({ pid: w.pid, runStartedAt: w.runStartedAt, version: w.version,
    startedAt: new Date(wall - (now - from)).toISOString(), lastSeenAt: new Date(wall).toISOString(), state, stack });
  const tmp = w.markerFile + '.' + w.pid + '.tmp';
  try { fs.writeFileSync(tmp, body); fs.renameSync(tmp, w.markerFile); } catch {}
  lastWrite = now;
}
function reset(now) {
  if (marked) removeMarker();
  from = 0; marked = false; floor = now;
  cpuAt = cpuMs(); late = 0;
  stack = []; moved = null; looks = 0; before = null;
}
const timer = setInterval(() => {
  const now = mono();
  const gap = now - lastTick;
  lastTick = now;
  if (gap > w.stallMs || Atomics.load(beats, 1) !== 0n) { reset(now); return; }
  const last = Math.max(Number(Atomics.load(beats, 0)), floor);
  const silent = now - last;
  // What the computer did up to here, to be set against what it did by the end.
  if (silent >= 2 * w.tickMs && !before) { try { before = load(); } catch {} }
  if (silent >= w.reportMs) {
    if (!from) from = last;
    if (native && looks < 2) {
      if (!marked) { writeMarker(now); marked = true; }
      look();
      lastTick = mono();
    }
    if (silent >= w.markerMs && (!marked || now - lastWrite >= w.rewriteMs)) { writeMarker(now); marked = true; }
  } else if (from) {
    parentPort.postMessage({ type: 'freeze', ms: Math.max(0, last - from), from, state,
      cpuMs: Math.max(0, cpuMs() - cpuAt), lateMs: Math.max(late, gap - w.tickMs), stack, moved, ...since() });
    reset(now);
    return;
  }
  if (silent < w.tickMs) { cpuAt = cpuMs(); late = 0; before = null; } else late = Math.max(late, gap - w.tickMs);
}, w.tickMs);
parentPort.on('close', () => clearInterval(timer));
`;

const monoNow = (): bigint => process.hrtime.bigint() / 1_000_000n;

// What the main thread began just before a freeze: IPC handlers note their
// channel name as they start (noteWorkStart). A freeze that began within
// moments of one is most likely that handler's synchronous work.
const RECENT_MAX = 32;
const recent: { label: string; at: number }[] = [];

/** Notes the start of a piece of main-thread work (an IPC channel name, never its arguments). */
export function noteWorkStart(label: string): void {
  if (!beats) return;
  recent.push({ label: String(label).slice(0, 60), at: Number(monoNow()) });
  if (recent.length > RECENT_MAX) recent.shift();
}

/** The work begun from shortly before the freeze's last beat to just after it, newest last, each once. */
export function suspectsFor(fromMono: number, entries: { label: string; at: number }[] = recent): string[] {
  const out: string[] = [];
  for (const e of entries) {
    if (e.at >= fromMono - 100 && e.at <= fromMono + beatMs + 150 && !out.includes(e.label)) out.push(e.label);
  }
  return out.slice(-4);
}

// What the main thread waited in: a call into the system (the native module) or
// the part of an IPC handler that runs before its first await. suspectsFor says
// what began beside a freeze; this says what lasted through it. On globalThis:
// the build gives several bundles their own copy of this module.
interface SlowCall { label: string; at: number; ms: number }
const SLOW_CALL_MS = 1_000;
const slowCalls: { watching: boolean; list: SlowCall[] } =
  ((globalThis as any).__nativelySlowCallsV1__ ??= { watching: false, list: [] });

/** Runs `fn`, and remembers it by name when it held this thread for a second or more. */
export function timeCall<T>(label: string, fn: () => T): T {
  if (!slowCalls.watching) return fn();
  const at = Number(monoNow());
  try {
    return fn();
  } finally {
    const ms = Number(monoNow()) - at;
    if (ms >= SLOW_CALL_MS) {
      slowCalls.list.push({ label: String(label).slice(0, 60), at, ms });
      if (slowCalls.list.length > RECENT_MAX) slowCalls.list.shift();
    }
  }
}

/** The slow calls that ran during a freeze, in the order they ended, each with its seconds. */
export function slowCallsDuring(fromMono: number, ms: number, calls: SlowCall[] = slowCalls.list): string[] {
  return calls
    .filter((c) => c.at <= fromMono + ms && c.at + c.ms >= fromMono)
    .slice(-4)
    .map((c) => `${c.label}=${Math.round(c.ms / 100) / 10}`);
}

let worker: Worker | null = null;
let beatMs = FREEZE_BEAT_MS;
let beats: BigInt64Array | null = null;
let beatTimer: ReturnType<typeof setInterval> | null = null;
let reports = 0;
let previous: FreezeMarker | null | undefined;

function parseMarker(raw: string): FreezeMarker | null {
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || !Number.isInteger(v.pid)) return null;
    if (typeof v.startedAt !== 'string' || typeof v.lastSeenAt !== 'string') return null;
    return {
      pid: v.pid,
      runStartedAt: typeof v.runStartedAt === 'string' ? v.runStartedAt : '',
      version: typeof v.version === 'string' ? v.version : '',
      startedAt: v.startedAt,
      lastSeenAt: v.lastSeenAt,
      state: {
        meeting: v.state?.meeting === true,
        models: Array.isArray(v.state?.models) ? v.state.models.filter((m: unknown) => typeof m === 'string').slice(0, 12) : [],
        ...(Array.isArray(v.state?.modelIds) ? { modelIds: v.state.modelIds.filter((m: unknown) => typeof m === 'string').slice(0, 8) } : {}),
        phase: typeof v.state?.phase === 'string' ? v.state.phase.slice(0, 40) : '',
      },
      ...(Array.isArray(v.stack) && v.stack.length ? { stack: v.stack.filter((f: unknown) => typeof f === 'string').slice(0, 24) } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * The marker a previous run left (it froze and was ended by force), read once
 * and removed. Whoever asks first (this module's start, or the run summary)
 * gets it; later calls return the same.
 */
export function takePreviousRunFreeze(userDataDir: string): FreezeMarker | null {
  if (previous !== undefined) return previous;
  const file = path.join(userDataDir, FREEZE_MARKER_FILE);
  let raw: string | null = null;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { /* none */ }
  previous = raw ? parseMarker(raw) : null;
  if (raw !== null) {
    try { fs.rmSync(file, { force: true }); } catch { /* best-effort */ }
  }
  return previous;
}

export interface FreezeWatchOptions {
  userDataDir: string;
  pid: number;
  runStartedAt: string;
  version: string;
  initialState: FreezeState;
  /** `suspects`: IPC channels begun just before the freeze (suspectsFor). `how`: busy, waiting or held back (FreezeKind). */
  onFreeze: (ms: number, state: FreezeState, suspects: string[], how: FreezeKind) => void;
  log?: (line: string) => void;
  /** The native module's file, for where the main thread stands (nativeModuleLoader nativeModuleFile); its noteMainThread must have run. */
  nativeFile?: string | null;
  /** Tests only: shorter thresholds. */
  timing?: { reportMs?: number; markerMs?: number; tickMs?: number; beatMs?: number };
}

/** Starts the watch once. Never throws. */
export function startFreezeWatch(opts: FreezeWatchOptions): boolean {
  if (worker) return true;
  try {
    takePreviousRunFreeze(opts.userDataDir);
    const t = opts.timing ?? {};
    beatMs = t.beatMs ?? FREEZE_BEAT_MS;
    const sab = new SharedArrayBuffer(16);
    beats = new BigInt64Array(sab);
    Atomics.store(beats, 0, monoNow());
    beatTimer = setInterval(() => { if (beats) Atomics.store(beats, 0, monoNow()); }, beatMs);
    beatTimer.unref?.();
    const w = new Worker(FREEZE_WORKER_SOURCE, {
      eval: true,
      workerData: {
        beats: sab,
        markerFile: path.join(opts.userDataDir, FREEZE_MARKER_FILE),
        pid: opts.pid,
        runStartedAt: opts.runStartedAt,
        version: opts.version,
        state: opts.initialState,
        reportMs: t.reportMs ?? FREEZE_REPORT_MS,
        markerMs: t.markerMs ?? FREEZE_MARKER_MS,
        // How often a freeze in progress refreshes the marker's lastSeenAt.
        rewriteMs: Math.min(5_000, t.markerMs ?? FREEZE_MARKER_MS),
        tickMs: t.tickMs ?? FREEZE_TICK_MS,
        stallMs: t.tickMs ? t.tickMs * 6 : FREEZE_STALL_MS,
        nativeFile: opts.nativeFile || '',
      },
    });
    worker = w;
    slowCalls.watching = true;
    w.unref();
    w.on('message', (m: any) => {
      if (m?.type !== 'freeze' || reports >= MAX_FREEZE_REPORTS_PER_RUN) return;
      reports++;
      let suspects: string[] = [];
      let calls: string[] = [];
      try { suspects = suspectsFor(Number(m.from) || 0); } catch { /* */ }
      try { calls = slowCallsDuring(Number(m.from) || 0, Number(m.ms) || 0); } catch { /* */ }
      try { opts.onFreeze(Number(m.ms) || 0, m.state, suspects, {
        cpuMs: Number(m.cpuMs) || 0, lateMs: Number(m.lateMs) || 0, calls,
        stack: Array.isArray(m.stack) ? m.stack : [], moved: typeof m.moved === 'boolean' ? m.moved : null,
        pageIns: Number(m.pageIns) || 0, computerPct: typeof m.computerPct === 'number' ? m.computerPct : null,
      }); } catch { /* diagnostics only */ }
    });
    w.on('error', (err) => opts.log?.(`[FreezeWatch] worker failed: ${(err as Error)?.message ?? err}`));
    // Only this worker's own exit clears the slot: a stopped one exits after a new one may have started.
    w.on('exit', () => { if (worker === w) worker = null; });
    return true;
  } catch (err) {
    opts.log?.(`[FreezeWatch] not started: ${(err as Error)?.message ?? err}`);
    return false;
  }
}

/** What the app is doing, for the next freeze report. */
export function setFreezeWatchState(state: FreezeState): void {
  try { worker?.postMessage({ type: 'state', state }); } catch { /* gone */ }
}

/** Runs a deliberate block (a dialog that waits for the user) without it reading as a freeze. */
export function holdFreezeWatch<T>(fn: () => T): T {
  if (beats) Atomics.store(beats, 1, 1n);
  try {
    return fn();
  } finally {
    if (beats) {
      Atomics.store(beats, 0, monoNow());
      Atomics.store(beats, 1, 0n);
    }
  }
}

/** At quit: a slow teardown is not a freeze. */
export function stopFreezeWatch(): void {
  try { if (beatTimer) clearInterval(beatTimer); } catch { /* */ }
  beatTimer = null;
  slowCalls.watching = false;
  if (beats) Atomics.store(beats, 1, 1n);
  try { void worker?.terminate(); } catch { /* */ }
  worker = null;
}

/** Tests only. */
export function __resetFreezeWatchForTests(): void {
  stopFreezeWatch();
  beats = null;
  beatMs = FREEZE_BEAT_MS;
  reports = 0;
  previous = undefined;
  recent.length = 0;
  slowCalls.list.length = 0;
}
