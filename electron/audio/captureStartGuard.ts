// Audio capture start breadcrumbs and the crash fallback (2026-12-21).
//
// Why: a customer on macOS 14.4.1 (M3 Pro) lost the whole app at every meeting
// start, 17 times. His debug log ended 1 ms after the microphone and the system
// audio native captures started; the next launch reported the run "vanished"
// with no crash counters. The native lifecycle lines that name the backend and
// the failing step are only copied to the log at the first audio chunk or an
// error, so they died with the process, and nothing said which channel did it.
//
// This module, shared by macOS and Windows:
//   1. Records a breadcrumb for each channel ('system', 'mic') just before its
//      native start, and clears it once audio flows, the capture stops or ends
//      with an error, or the start has been survived for START_WINDOW_MS. The
//      breadcrumb lives on the lifecycle marker (written synchronously), so a
//      run that dies while starting leaves it behind for the next launch.
//   2. Decides, at the next launch, what to do about it:
//      macOS: a run that died while system audio was starting on the Core Audio
//      tap route moves system audio to ScreenCaptureKit for the rest of this
//      app version (the route Settings > Audio > System Audio Capture already
//      offers). A new app version tries the default route again.
//      Windows: breadcrumb and report only. WASAPI loopback is the only native
//      route there; the Chromium loopback fallback is not routed to on a
//      crash yet. Stated here so it is not mistaken for a silent gap.
//
// State is anchored on globalThis, not module-local: scripts/build-electron.js
// bundles every .ts as its own entry point, so a module-local hook set by
// main.js would be invisible to a separately loaded copy (see verboseLog.ts).

import fs from 'node:fs';
import path from 'node:path';

export type CaptureChannel = 'system' | 'mic';

export const CAPTURE_CHANNELS: readonly CaptureChannel[] = ['system', 'mic'];

/** A channel whose native start began and had not been seen through. */
export interface PendingCaptureStart {
  /** ISO time the native start was called. */
  at: string;
  /** The device id the capture was asked for: 'sck', a device id, or 'default'. */
  route: string;
}

export type AudioStartState = Partial<Record<CaptureChannel, PendingCaptureStart>>;

/** How long a start must be survived before its breadcrumb is cleared without audio. */
export const START_WINDOW_MS = 15_000;

/** Which channels were mid-start when the run died, as the crash report names it. */
export type AudioStartCulprit = 'system' | 'mic' | 'both';

export function audioStartCulprit(state: AudioStartState | null | undefined): AudioStartCulprit | null {
  if (!state || typeof state !== 'object') return null;
  const system = isPending(state.system);
  const mic = isPending(state.mic);
  if (system && mic) return 'both';
  if (system) return 'system';
  if (mic) return 'mic';
  return null;
}

function isPending(p: unknown): p is PendingCaptureStart {
  return !!p && typeof p === 'object' && typeof (p as PendingCaptureStart).at === 'string';
}

/** Persisted fallback: system audio goes to ScreenCaptureKit on this app version. */
export interface CaptureFallbackState {
  forceSck: true;
  /** The app version it applies to. Another version tries the default route again. */
  version: string;
  /** ISO time it was decided. */
  since: string;
  /** What the crashed run was starting. */
  culprit: AudioStartCulprit;
}

export interface FallbackDecisionInput {
  platform: NodeJS.Platform;
  /** The previous run ended without a clean exit or a known quit (didPreviousSessionCrash). */
  previousRunCrashed: boolean;
  /** The previous run's breadcrumbs (its lifecycle marker's audioStart). */
  previousAudioStart: AudioStartState | null | undefined;
  currentVersion: string;
  /** The fallback already on disk, if any. */
  existing: CaptureFallbackState | null;
}

export type FallbackDecisionReason =
  | 'kept'                    // the fallback for this version stays
  | 'new_version_retries'     // a fallback from another version was dropped
  | 'system_start_crashed'    // a new fallback: system audio was starting on the tap route
  | 'already_on_sck'          // it crashed while already on ScreenCaptureKit: nothing to move to
  | 'mic_only'                // only the microphone was starting: no microphone fallback
  | 'no_fallback_on_windows'  // Windows: report only
  | 'none';

export interface FallbackDecision {
  state: CaptureFallbackState | null;
  reason: FallbackDecisionReason;
  culprit: AudioStartCulprit | null;
}

/**
 * What the next launch does about a run that died while audio was starting.
 * Pure: the caller reads and writes the state.
 */
export function decideCaptureFallback(input: FallbackDecisionInput, now: () => Date = () => new Date()): FallbackDecision {
  const culprit = input.previousRunCrashed ? audioStartCulprit(input.previousAudioStart) : null;
  switch (input.platform) {
    case 'darwin': {
      const existing = input.existing && input.existing.forceSck === true && input.existing.version === input.currentVersion
        ? input.existing
        : null;
      if (culprit === 'system' || culprit === 'both') {
        const route = input.previousAudioStart?.system?.route;
        if (route === 'sck') return { state: existing, reason: existing ? 'kept' : 'already_on_sck', culprit };
        return {
          state: { forceSck: true, version: input.currentVersion, since: now().toISOString(), culprit },
          reason: 'system_start_crashed',
          culprit,
        };
      }
      if (existing) return { state: existing, reason: 'kept', culprit };
      if (input.existing) return { state: null, reason: 'new_version_retries', culprit };
      return { state: null, reason: culprit === 'mic' ? 'mic_only' : 'none', culprit };
    }
    case 'win32':
      return { state: null, reason: culprit ? 'no_fallback_on_windows' : 'none', culprit };
    default:
      throw new Error(`Unsupported platform: ${input.platform}`);
  }
}

/** Parse a fallback file's contents; anything malformed is no fallback. */
export function parseCaptureFallback(raw: string | null | undefined): CaptureFallbackState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object') return null;
    if (v.forceSck !== true || typeof v.version !== 'string' || !v.version) return null;
    const culprit: AudioStartCulprit = v.culprit === 'both' || v.culprit === 'mic' ? v.culprit : 'system';
    return { forceSck: true, version: v.version, since: typeof v.since === 'string' ? v.since : '', culprit };
  } catch {
    return null;
  }
}

/**
 * The device id system audio is opened with. Only macOS has a second route;
 * elsewhere the requested id is returned untouched.
 */
export function effectiveSystemAudioDevice(
  platform: NodeJS.Platform,
  requested: string | null | undefined,
  forceSck: boolean,
): string | null {
  if (platform === 'darwin' && forceSck) return 'sck';
  return requested ?? null;
}

// ── Process-wide hooks (globalThis) ──────────────────────────────────────

export interface CaptureStartSink {
  starting(channel: CaptureChannel, route: string): void;
  settled(channel: CaptureChannel, how: 'flowing' | 'survived' | 'stopped' | 'error'): void;
}

interface Holder {
  sink: CaptureStartSink | null;
  forceSck: boolean;
}

const KEY = '__nativelyCaptureStartGuardV1__';

function holder(): Holder {
  const g = globalThis as unknown as Record<string, Holder | undefined>;
  let h = g[KEY];
  if (!h) {
    h = { sink: null, forceSck: false };
    g[KEY] = h;
  }
  return h;
}

/** main.ts: where breadcrumbs go (the lifecycle marker). */
export function setCaptureStartSink(sink: CaptureStartSink | null): void {
  holder().sink = sink;
}

/** main.ts at startup: the fallback decided for this run. */
export function setSystemAudioForceSck(on: boolean): void {
  holder().forceSck = on;
}

export function systemAudioForceSck(): boolean {
  return holder().forceSck;
}

export function noteCaptureStarting(channel: CaptureChannel, route: string | null | undefined): void {
  try { holder().sink?.starting(channel, route || 'default'); } catch { /* breadcrumbs never break capture */ }
}

export function noteCaptureSettled(channel: CaptureChannel, how: 'flowing' | 'survived' | 'stopped' | 'error'): void {
  try { holder().sink?.settled(channel, how); } catch { /* breadcrumbs never break capture */ }
}

/**
 * One capture's start, from the native start call until it is seen through.
 * While it runs, `flush` (the native capture log drain) is called every
 * pollMs, so the native init steps reach the debug log as they happen: a run
 * that dies mid-start still leaves the last step it reached.
 */
export class CaptureStartWatch {
  private active = false;
  private poll: ReturnType<typeof setInterval> | null = null;
  private window: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly channel: CaptureChannel,
    private readonly flush: (() => void) | null = null,
    private readonly windowMs: number = START_WINDOW_MS,
    private readonly pollMs: number = 250,
  ) {}

  begin(route: string | null | undefined): void {
    this.clearTimers();
    this.active = true;
    noteCaptureStarting(this.channel, route);
    if (this.flush) {
      const flush = this.flush;
      this.poll = setInterval(() => { try { flush(); } catch { /* diagnostics only */ } }, this.pollMs);
      (this.poll as any).unref?.();
    }
    this.window = setTimeout(() => this.settle('survived'), this.windowMs);
    (this.window as any).unref?.();
  }

  settle(how: 'flowing' | 'survived' | 'stopped' | 'error'): void {
    if (!this.active) return;
    this.active = false;
    this.clearTimers();
    noteCaptureSettled(this.channel, how);
  }

  isActive(): boolean {
    return this.active;
  }

  private clearTimers(): void {
    if (this.poll) { clearInterval(this.poll); this.poll = null; }
    if (this.window) { clearTimeout(this.window); this.window = null; }
  }
}

// ── The fallback file (userData/capture-fallback.json) ─────────────────────

export const CAPTURE_FALLBACK_FILE = 'capture-fallback.json';

export function captureFallbackPath(userDataDir: string): string {
  return path.join(userDataDir, CAPTURE_FALLBACK_FILE);
}

export interface ApplyFallbackInput {
  file: string;
  platform: NodeJS.Platform;
  previousRunCrashed: boolean;
  previousAudioStart: AudioStartState | null | undefined;
  currentVersion: string;
  log?: (line: string) => void;
}

/**
 * Startup: read the fallback file, decide, write or remove it, and set the
 * process-wide flag SystemAudioCapture reads. Never throws: a file that cannot
 * be read or written leaves the decision in memory for this run.
 */
export function applyCaptureFallback(input: ApplyFallbackInput, now: () => Date = () => new Date()): FallbackDecision {
  let raw: string | null = null;
  try { raw = fs.readFileSync(input.file, 'utf8'); } catch { /* none yet */ }
  const existing = parseCaptureFallback(raw);
  let decision: FallbackDecision;
  try {
    decision = decideCaptureFallback({
      platform: input.platform,
      previousRunCrashed: input.previousRunCrashed,
      previousAudioStart: input.previousAudioStart,
      currentVersion: input.currentVersion,
      existing,
    }, now);
  } catch {
    // An unsupported platform: no fallback, nothing written.
    setSystemAudioForceSck(false);
    return { state: null, reason: 'none', culprit: null };
  }
  try {
    if (decision.state && decision.state !== existing) {
      fs.mkdirSync(path.dirname(input.file), { recursive: true });
      fs.writeFileSync(input.file, JSON.stringify(decision.state, null, 2));
    } else if (!decision.state && raw !== null) {
      fs.rmSync(input.file, { force: true });
    }
  } catch { /* best-effort */ }
  setSystemAudioForceSck(!!decision.state);
  if (decision.culprit || decision.state || decision.reason === 'new_version_retries') {
    input.log?.(
      `[CaptureStartGuard] previous run audio_start=${decision.culprit ?? 'none'} decision=${decision.reason}` +
      (decision.state ? ` systemAudio=ScreenCaptureKit (app ${decision.state.version}, since ${decision.state.since})` : ''),
    );
  }
  return decision;
}
