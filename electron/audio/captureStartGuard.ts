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
//      tap moves system audio to ScreenCaptureKit for the rest of this app
//      version, on the strict route ('sck-strict': never retried on the tap,
//      native lib.rs). It needs evidence the tap was the step: system audio was
//      the only channel mid-start, or the native log had reached the tap, or
//      (both channels pending, step unknown) Screen Recording is granted so the
//      move costs nothing. If the strict route itself dies, the fallback turns
//      off for this version instead of looping. A new version starts over.
//      Since 2026-12-22 the native start also turns any Objective-C exception
//      into an error (macos.rs objc_guard), so this is the net for the rest.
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
  /** The device id the capture was asked for: 'sck', 'sck-strict', a device id, or 'default'. */
  route: string;
  /**
   * The native step reached, read from the native capture log while starting
   * (system audio only): 'tap' = the Core Audio tap, 'sck' = ScreenCaptureKit.
   * Absent until a log line said so; a crash right after a step can beat it.
   */
  stage?: SystemStartStage;
}

export type SystemStartStage = 'tap' | 'sck';

/** The route the crash fallback opens system audio on (native macos.rs SCK_STRICT_DEVICE_ID). */
export const SCK_STRICT_ROUTE = 'sck-strict';

/**
 * The last native step named in these capture-log lines, or null. A later line
 * wins: a ScreenCaptureKit failure on a non-strict route is retried on the tap.
 */
export function systemStartStage(lines: readonly string[]): SystemStartStage | null {
  let stage: SystemStartStage | null = null;
  for (const line of lines) {
    if (typeof line !== 'string') continue;
    if (line.includes('[SpeakerInput] Initializing CoreAudio Tap backend') || line.includes('[CoreAudioTap]')) stage = 'tap';
    else if (
      line.includes('[SpeakerInput] Initializing ScreenCaptureKit') ||
      line.includes('[SpeakerInput] SCK backend explicitly requested') ||
      line.includes('Falling back to ScreenCaptureKit')
    ) stage = 'sck';
  }
  return stage;
}

export type AudioStartState = Partial<Record<CaptureChannel, PendingCaptureStart>>;

/** How long a start must be survived before its breadcrumb is cleared without audio. */
export const START_WINDOW_MS = 15_000;
/**
 * The longest a breadcrumb stays while the native init is still running past
 * START_WINDOW_MS (tap 5-7 s, ScreenCaptureKit content wait up to 10 s, stream
 * start 3 s, then the retry on the default device: well past 15 s).
 */
export const START_HARD_CAP_MS = 90_000;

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

/**
 * Persisted fallback for this app version. forceSck true: system audio opens on
 * the strict ScreenCaptureKit route. forceSck false: the fallback was tried and
 * crashed too, so this version is left on the default route (no loop).
 */
export interface CaptureFallbackState {
  forceSck: boolean;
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
  /**
   * macOS Screen Recording is granted (ScreenCaptureKit works without a prompt).
   * Only consulted when both channels were mid-start and the step is unknown.
   */
  screenRecordingGranted?: boolean;
}

export type FallbackDecisionReason =
  | 'kept'                    // the fallback for this version stays
  | 'new_version_retries'     // a fallback from another version was dropped
  | 'system_start_crashed'    // a new fallback: system audio was starting on the tap route
  | 'fallback_crashed'        // the strict ScreenCaptureKit route crashed too: fallback off for this version
  | 'already_on_sck'          // it crashed while already on ScreenCaptureKit: nothing to move to
  | 'unattributed'            // both channels pending, step unknown, no Screen Recording: report only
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
      const existing = input.existing && input.existing.version === input.currentVersion ? input.existing : null;
      if (culprit === 'system' || culprit === 'both') {
        const system = input.previousAudioStart?.system;
        const route = system?.route;
        if (route === SCK_STRICT_ROUTE) {
          // The fallback itself died: stop forcing it on this version.
          return {
            state: { forceSck: false, version: input.currentVersion, since: now().toISOString(), culprit },
            reason: 'fallback_crashed',
            culprit,
          };
        }
        if (existing && !existing.forceSck) return { state: existing, reason: 'kept', culprit };
        // The user's own ScreenCaptureKit choice, or the native side had already
        // moved to it: the tap was not what died, so forcing SCK changes nothing.
        if (route === 'sck' || system?.stage === 'sck') {
          return { state: existing, reason: existing ? 'kept' : 'already_on_sck', culprit };
        }
        const evidence = culprit === 'system' || system?.stage === 'tap' || input.screenRecordingGranted === true;
        if (!evidence) return { state: existing, reason: existing ? 'kept' : 'unattributed', culprit };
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
    if (typeof v.forceSck !== 'boolean' || typeof v.version !== 'string' || !v.version) return null;
    const culprit: AudioStartCulprit = v.culprit === 'both' || v.culprit === 'mic' ? v.culprit : 'system';
    return { forceSck: v.forceSck, version: v.version, since: typeof v.since === 'string' ? v.since : '', culprit };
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
  if (platform === 'darwin' && forceSck) return SCK_STRICT_ROUTE;
  return requested ?? null;
}

// ── Process-wide hooks (globalThis) ──────────────────────────────────────

export interface CaptureStartSink {
  starting(channel: CaptureChannel, route: string): void;
  /** The native step reached (system audio); optional for older sinks. */
  stage?(channel: CaptureChannel, stage: SystemStartStage): void;
  settled(channel: CaptureChannel, how: 'flowing' | 'survived' | 'stopped' | 'error'): void;
}

interface Holder {
  sink: CaptureStartSink | null;
  forceSck: boolean;
  /** Per channel: the newest start's number. A settle from an older start is ignored. */
  seq: Record<CaptureChannel, number>;
}

const KEY = '__nativelyCaptureStartGuardV1__';

function holder(): Holder {
  const g = globalThis as unknown as Record<string, Holder | undefined>;
  let h = g[KEY];
  if (!h) {
    h = { sink: null, forceSck: false, seq: { system: 0, mic: 0 } };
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

/** Records the breadcrumb; returns this start's number for its later settle. */
export function noteCaptureStarting(channel: CaptureChannel, route: string | null | undefined): number {
  const h = holder();
  if (!h.seq) h.seq = { system: 0, mic: 0 };
  const seq = ++h.seq[channel];
  try { h.sink?.starting(channel, route || 'default'); } catch { /* breadcrumbs never break capture */ }
  return seq;
}

function isNewest(channel: CaptureChannel, seq: number | undefined): boolean {
  return seq === undefined || holder().seq?.[channel] === seq;
}

export function noteCaptureStage(channel: CaptureChannel, stage: SystemStartStage, seq?: number): void {
  if (!isNewest(channel, seq)) return;
  try { holder().sink?.stage?.(channel, stage); } catch { /* breadcrumbs never break capture */ }
}

/**
 * The start numbered `seq` was seen through. Skipped when a newer start of the
 * channel began since (a stop's deferred settle after a quick restart): the
 * breadcrumb now belongs to that start.
 */
export function noteCaptureSettled(channel: CaptureChannel, how: 'flowing' | 'survived' | 'stopped' | 'error', seq?: number): void {
  if (!isNewest(channel, seq)) return;
  try { holder().sink?.settled(channel, how); } catch { /* breadcrumbs never break capture */ }
}

/**
 * One capture's start, from the native start call until it is seen through.
 * While it runs, `flush` (the native capture log drain, returning the lines it
 * printed) is called every pollMs, so the native init steps reach the debug log
 * as they happen and the step reached is written to the breadcrumb: a run that
 * dies mid-start still leaves the last step it reached.
 *
 * The breadcrumb clears at windowMs, unless `stillStarting` says the native
 * init is still running; then it stays (checked every pollMs) up to hardCapMs.
 */
export interface CaptureStartWatchOptions {
  flush?: (() => readonly string[] | void) | null;
  stillStarting?: (() => boolean) | null;
  windowMs?: number;
  hardCapMs?: number;
  pollMs?: number;
}

/** Native capture log lines that end a run's set-up (lib.rs SystemAudioCapture). */
const DETACHED_SETUP_ENDED = /stopped during set-up|: ended,|: stopped after \d+ ms of capture/;

export class CaptureStartWatch {
  private active = false;
  private seq = 0;
  private poll: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;
  private stage: SystemStartStage | null = null;
  private readonly flush: (() => readonly string[] | void) | null;
  private readonly stillStarting: (() => boolean) | null;
  private readonly windowMs: number;
  private readonly hardCapMs: number;
  private readonly pollMs: number;

  constructor(
    private readonly channel: CaptureChannel,
    opts: CaptureStartWatchOptions = {},
    private readonly clock: () => number = () => Date.now(),
  ) {
    this.flush = opts.flush ?? null;
    this.stillStarting = opts.stillStarting ?? null;
    this.windowMs = opts.windowMs ?? START_WINDOW_MS;
    this.hardCapMs = Math.max(opts.hardCapMs ?? START_HARD_CAP_MS, this.windowMs);
    this.pollMs = opts.pollMs ?? 250;
  }

  begin(route: string | null | undefined): void {
    this.clearTimers();
    this.active = true;
    this.stage = null;
    this.startedAt = this.clock();
    this.seq = noteCaptureStarting(this.channel, route);
    this.poll = setInterval(() => this.tick(), this.pollMs);
    (this.poll as any).unref?.();
  }

  /** One poll: drain the native log, record the step, and close the window when due. */
  tick(): void {
    if (!this.active) return;
    this.drain();
    const elapsed = this.clock() - this.startedAt;
    if (elapsed < this.windowMs) return;
    let starting = false;
    if (this.stillStarting && elapsed < this.hardCapMs) {
      try { starting = this.stillStarting(); } catch { starting = false; }
    }
    if (!starting) this.settle('survived');
  }

  /**
   * Seen through. With a token (from token()), only if it is still the same
   * start: a stop's deferred settle must not end a start begun after it.
   */
  settle(how: 'flowing' | 'survived' | 'stopped' | 'error', token?: number | null): void {
    if (!this.active) return;
    if (token !== undefined && token !== this.seq) return;
    this.active = false;
    this.clearTimers();
    noteCaptureSettled(this.channel, how, this.seq);
  }

  /** This start's token while it runs, else null. */
  token(): number | null {
    return this.active ? this.seq : null;
  }

  /**
   * A stop is under way: stop polling and the window, but keep the breadcrumb
   * until the native stop has returned (it joins the init thread, which can
   * still crash inside the start).
   */
  holdForStop(): void {
    this.clearTimers();
  }

  /**
   * The native stop let go of a start still setting up (2026-12-22: the native
   * stop no longer waits for set-up, which froze the app for seconds, or for
   * good on a hung Windows driver). The set-up goes on in the background and
   * can still crash inside the tap or SCK start, so the breadcrumb stays until
   * the native log says the run ended (in `flushedAtStop`, the lines the stop
   * itself drained, or in a later poll), up to the hard cap since begin(); the
   * start window without a native log to read. A start begun meanwhile, here
   * or on another capture, owns the breadcrumb: this stops polling at once, so
   * it never drains that start's log lines.
   */
  settleAfterDetachedSetup(token: number | null, flushedAtStop: readonly string[] = []): void {
    if (!this.active || token === null || token !== this.seq) return;
    this.clearTimers();
    if (flushedAtStop.some((l) => DETACHED_SETUP_ENDED.test(l))) {
      this.settle('stopped', token);
      return;
    }
    const until = this.startedAt + (this.flush ? this.hardCapMs : this.windowMs);
    const timer = setInterval(() => {
      if (!this.active || this.seq !== token) {
        clearInterval(timer);
        if (this.poll === timer) this.poll = null;
        return;
      }
      if (!isNewest(this.channel, token)) {
        // Another start owns the breadcrumb: end this one without touching it.
        this.settle('stopped', token);
        return;
      }
      let ended = false;
      if (this.flush) {
        try {
          const lines = this.flush();
          ended = !!lines && lines.some((l) => DETACHED_SETUP_ENDED.test(l));
        } catch { /* diagnostics only */ }
      }
      if (ended || this.clock() >= until) this.settle('stopped', token);
    }, this.pollMs);
    (timer as any).unref?.();
    this.poll = timer;
  }

  isActive(): boolean {
    return this.active;
  }

  private drain(): void {
    if (!this.flush) return;
    let lines: readonly string[] | void;
    try { lines = this.flush(); } catch { return; /* diagnostics only */ }
    if (!lines || !lines.length) return;
    const stage = systemStartStage(lines);
    if (stage && stage !== this.stage) {
      this.stage = stage;
      noteCaptureStage(this.channel, stage, this.seq);
    }
  }

  private clearTimers(): void {
    if (this.poll) { clearInterval(this.poll); this.poll = null; }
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
  screenRecordingGranted?: boolean;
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
      screenRecordingGranted: input.screenRecordingGranted,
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
  setSystemAudioForceSck(decision.state?.forceSck === true);
  if (decision.culprit || decision.state || decision.reason === 'new_version_retries') {
    input.log?.(
      `[CaptureStartGuard] previous run audio_start=${decision.culprit ?? 'none'} decision=${decision.reason}` +
      (decision.state?.forceSck ? ` systemAudio=ScreenCaptureKit (app ${decision.state.version}, since ${decision.state.since})` : '') +
      (decision.state && !decision.state.forceSck ? ` fallback off for app ${decision.state.version}` : ''),
    );
  }
  return decision;
}
