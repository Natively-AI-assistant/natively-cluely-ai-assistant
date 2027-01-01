/**
 * Graphics acceleration off after a window crash loop (Windows, 2026-12-22).
 *
 * In 21 days of run telemetry, 50 Windows installs had a window crash loop (the
 * same window crashing three times in a minute, after which the app gives up
 * and exits) and 12 of them had it again on a later launch; one had it 18
 * times. GPU process crashes are part of it: 18 of those 50 installs had them
 * in a loop run, against about 4% of all Windows installs, and 17 installs saw
 * the GPU process crash three or more times in one run, most ending with the
 * app gone. Chromium turns the GPU off for the rest of such a run, but forgets
 * it at the next launch, so the next launch goes through the same crashes.
 *
 * This keeps that decision: after a window crash loop, or the GPU process
 * crashing three times within an hour (Chromium's own rule, gpu_process_host.cc
 * kGpuMaxCrashCount / kForgiveGpuCrashMinutes), the next launches start with
 * hardware acceleration off. A new Electron (so a new Chromium, with its own
 * GPU blocklist and fixes) tries the GPU again; a loop on it records it again.
 *
 * macOS is not included: one install had a crash loop there in the same 21
 * days, a font crash (the Fontations switch at the top of main.ts), which
 * software rendering does not touch while it slows every overlay frame. Other
 * platforms have no fallback either. Platform is a parameter throughout, so
 * both branches are exercised in tests.
 */
import fs from 'node:fs';
import path from 'node:path';

export const GPU_FALLBACK_FILE = 'gpu-fallback.json';

/** GPU process crashes in GPU_CRASH_LOOP_WINDOW_MS that make a loop. */
export const GPU_CRASH_LOOP_COUNT = 3;
export const GPU_CRASH_LOOP_WINDOW_MS = 60 * 60_000;

export type GpuFallbackReason = 'renderer_crash_loop' | 'gpu_crash_loop';

export interface GpuFallbackState {
  disableGpu: true;
  /** The Electron version the loop happened on: another one tries the GPU again. */
  electron: string;
  /** The app version then, for the log only. */
  app: string;
  since: string;
  reason: GpuFallbackReason;
}

/** Process-gone reasons that are a crash (not a kill, a clean exit or a quit). */
const CRASH_REASONS: ReadonlySet<string> = new Set(['crashed', 'abnormal-exit', 'oom', 'launch-failed', 'integrity-failure']);

export function isProcessCrashReason(reason: unknown): boolean {
  return typeof reason === 'string' && CRASH_REASONS.has(reason);
}

export function gpuFallbackPath(userDataDir: string): string {
  return path.join(userDataDir, GPU_FALLBACK_FILE);
}

/** Whether a crash loop turns graphics acceleration off on this platform. */
export function gpuFallbackSupported(platform: NodeJS.Platform): boolean {
  switch (platform) {
    case 'win32':
      return true;
    case 'darwin':
      // See the header: no GPU-driven loops seen on macOS.
      return false;
    default:
      return false;
  }
}

export function parseGpuFallback(raw: string | null | undefined): GpuFallbackState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || v.disableGpu !== true) return null;
    if (typeof v.electron !== 'string' || !v.electron) return null;
    const reason: GpuFallbackReason = v.reason === 'gpu_crash_loop' ? 'gpu_crash_loop' : 'renderer_crash_loop';
    return {
      disableGpu: true,
      electron: v.electron,
      app: typeof v.app === 'string' ? v.app : '',
      since: typeof v.since === 'string' ? v.since : '',
      reason,
    };
  } catch {
    return null;
  }
}

export type GpuStartupReason = 'none' | 'applied' | 'new_electron_retries' | 'not_on_this_platform';

export interface GpuStartupDecision {
  /** Turn hardware acceleration off for this run. */
  apply: boolean;
  /** Remove the file (it no longer applies). */
  remove: boolean;
  reason: GpuStartupReason;
}

export function decideGpuFallbackAtStartup(
  platform: NodeJS.Platform,
  state: GpuFallbackState | null,
  electronVersion: string,
): GpuStartupDecision {
  if (!state) return { apply: false, remove: false, reason: 'none' };
  if (!gpuFallbackSupported(platform)) return { apply: false, remove: true, reason: 'not_on_this_platform' };
  if (state.electron !== electronVersion) return { apply: false, remove: true, reason: 'new_electron_retries' };
  return { apply: true, remove: false, reason: 'applied' };
}

export interface ApplyGpuFallbackInput {
  file: string;
  platform: NodeJS.Platform;
  electronVersion: string;
  /** app.disableHardwareAcceleration, before app ready. */
  disable: () => void;
  log?: (line: string) => void;
}

export interface GpuStartupResult extends GpuStartupDecision {
  state: GpuFallbackState | null;
}

/**
 * Startup, before app ready: read the file, decide, and turn hardware
 * acceleration off when it applies. Never throws: a file that cannot be read
 * or removed leaves the GPU on, which is how the app ran before this existed.
 */
export function applyGpuFallbackAtStartup(input: ApplyGpuFallbackInput): GpuStartupResult {
  let raw: string | null = null;
  try { raw = fs.readFileSync(input.file, 'utf8'); } catch { /* none */ }
  const state = parseGpuFallback(raw);
  const decision = decideGpuFallbackAtStartup(input.platform, state, input.electronVersion);
  if (decision.remove || (raw !== null && !state)) {
    try { fs.rmSync(input.file, { force: true }); } catch { /* best-effort */ }
  }
  let applied = false;
  if (decision.apply) {
    try { input.disable(); applied = true; } catch (err) {
      input.log?.(`[GpuFallback] could not turn graphics acceleration off: ${(err as Error)?.message ?? err}`);
    }
  }
  if (state) {
    input.log?.(
      applied
        ? `[GpuFallback] graphics acceleration OFF for this run (${state.reason} on Electron ${state.electron}, app ${state.app || '?'}, since ${state.since || '?'})`
        : `[GpuFallback] graphics acceleration on: ${decision.reason} (was off after ${state.reason} on Electron ${state.electron})`,
    );
  }
  return { ...decision, apply: applied, state };
}

/**
 * GPU process crashes in a rolling window; three inside it is a loop.
 * The clock is injectable for tests.
 */
export class GpuCrashLoopDetector {
  private times: number[] = [];

  constructor(
    private readonly clock: () => number = () => Date.now(),
    private readonly count = GPU_CRASH_LOOP_COUNT,
    private readonly windowMs = GPU_CRASH_LOOP_WINDOW_MS,
  ) {}

  /** One GPU process crash. True when it completes a loop. */
  note(): boolean {
    const now = this.clock();
    this.times = this.times.filter((t) => now - t < this.windowMs);
    this.times.push(now);
    return this.times.length >= this.count;
  }
}

export type GpuRecordOutcome = 'recorded' | 'already_off' | 'not_on_this_platform' | 'failed';

export interface RecordGpuFallbackInput {
  file: string;
  platform: NodeJS.Platform;
  electronVersion: string;
  appVersion: string;
  reason: GpuFallbackReason;
  /** This run already has hardware acceleration off: a loop now is not the GPU's doing. */
  runningWithGpuOff: boolean;
}

/**
 * A crash loop happened: keep hardware acceleration off from the next launch.
 * Written whole (temp file, then rename), so a crash mid-write leaves the old
 * file or none, never half of one. Never throws.
 */
export function recordGpuFallback(input: RecordGpuFallbackInput, now: () => Date = () => new Date()): GpuRecordOutcome {
  if (!gpuFallbackSupported(input.platform)) return 'not_on_this_platform';
  if (input.runningWithGpuOff) return 'already_off';
  try {
    let existing: GpuFallbackState | null = null;
    try { existing = parseGpuFallback(fs.readFileSync(input.file, 'utf8')); } catch { /* none */ }
    if (existing && existing.electron === input.electronVersion) return 'already_off';
    const state: GpuFallbackState = {
      disableGpu: true,
      electron: input.electronVersion,
      app: input.appVersion,
      since: now().toISOString(),
      reason: input.reason,
    };
    fs.mkdirSync(path.dirname(input.file), { recursive: true });
    const tmp = `${input.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, input.file);
    return 'recorded';
  } catch {
    return 'failed';
  }
}

/** The give-up dialog's message, which says so when the next launch runs without the GPU. */
export function crashLoopDialogMessage(outcome: GpuRecordOutcome | null): string {
  if (outcome === 'recorded') {
    return 'A window keeps crashing while rendering. Natively will start with graphics acceleration ' +
      'turned off next time, which often fixes this. Please open Natively again.';
  }
  return 'A window keeps crashing while rendering. Please restart Natively. ' +
    'If this continues, update to the latest version.';
}
