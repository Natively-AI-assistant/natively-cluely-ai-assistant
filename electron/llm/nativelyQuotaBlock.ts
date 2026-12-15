// The Natively plan-allowance block, out of LLMHelper (2026-12-16).
//
// When the Natively API refuses a request for the plan's allowance (a 429 that
// names *_quota_exceeded / a plan limit), LLMHelper stops calling it for a
// while, so background loops do not send thousands of requests that will be
// refused (4,137 in 33 h from one key, 2026-10-16).
//
// Until 2026-12-16 that block was blind: up to 6 hours of local refusals,
// cleared only when a DIFFERENT key was set. An upgrade keeps the same key
// (Settings › Plans › Change plan moves the plan on the key the app holds), so
// a customer whose Pro ran out mid-meeting bought Ultra four minutes later and
// still saw "no credit" for the rest of the meeting: not one AI request left
// the app, while transcription already ran on Ultra (support case 2026-12-15).
//
// Now the allowance coming back is noticed three ways, whatever brought it
// back (an upgrade in the app or on the website, a pack on the same key, a
// monthly reset, a reset by support):
//   1. probe: while blocked, one request is let through every probeEveryMs.
//      Refused again, the block is re-armed; answered, the block is cleared.
//   2. success: any answered Natively request clears the block.
//      A probe that never left (no trial token, cancelled before fetch) hands
//      its slot out again at once (releaseProbe). One that may have reached
//      the server but got no HTTP answer (cancelled, a timeout, a lost hedge
//      race) keeps the normal interval (settleProbe): the server counted it.
//      One still out after probeLostMs is taken as hung, and another goes.
//   3. usage: a usage read for the key in use that shows AI allowance left
//      clears the block (ipcHandlers get-natively-usage; the Plans tab re-reads
//      usage when the app gets focus back after a checkout).
//
// Pure and clock-injectable so tests can drive it: LLMHelper itself does not
// load outside Electron.

export interface NativelyLimitInfo {
  /** The refusal's code from the 429 body, e.g. `ai_quota_exceeded`. */
  code: string;
  /** The request went out on the free trial, not on a paid key. */
  onTrial: boolean;
}

export interface NativelyQuotaBlockOptions {
  minMs?: number;
  maxMs?: number;
  probeEveryMs?: number;
  probeLostMs?: number;
  now?: () => number;
}

/** What a request about to go out may do. */
export type NativelyQuotaAdmission = 'open' | 'probe' | 'blocked';

export const NATIVELY_QUOTA_BLOCK_MIN_MS = 60_000;
export const NATIVELY_QUOTA_BLOCK_MAX_MS = 6 * 60 * 60_000;
// One refused request a minute at most while the allowance is really used up,
// and an upgrade made anywhere is picked up within a minute.
export const NATIVELY_QUOTA_PROBE_EVERY_MS = 60_000;
// A probe with no HTTP answer by then is taken as lost and handed out again.
// Headers arrive in well under this on a live request (they are what settles it).
export const NATIVELY_QUOTA_PROBE_LOST_MS = 15_000;

export class NativelyQuotaBlock {
  private until = 0;
  private nextProbeAt = 0;
  private info: NativelyLimitInfo | null = null;
  // When the probe now out was handed out; 0 when none is out.
  private probeOutAt = 0;
  private readonly minMs: number;
  private readonly maxMs: number;
  private readonly probeEveryMs: number;
  private readonly probeLostMs: number;
  private readonly now: () => number;

  constructor(opts: NativelyQuotaBlockOptions = {}) {
    this.minMs = opts.minMs ?? NATIVELY_QUOTA_BLOCK_MIN_MS;
    this.maxMs = opts.maxMs ?? NATIVELY_QUOTA_BLOCK_MAX_MS;
    this.probeEveryMs = opts.probeEveryMs ?? NATIVELY_QUOTA_PROBE_EVERY_MS;
    this.probeLostMs = opts.probeLostMs ?? NATIVELY_QUOTA_PROBE_LOST_MS;
    this.now = opts.now ?? Date.now;
  }

  /** Records a plan-limit refusal. Returns how long the block holds, in ms. */
  note(limit: NativelyLimitInfo, retryAfterSec: number): number {
    const sec = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec : 0;
    const ms = Math.min(this.maxMs, Math.max(this.minMs, sec * 1000));
    const t = this.now();
    this.until = t + ms;
    this.nextProbeAt = t + Math.min(ms, this.probeEveryMs);
    this.probeOutAt = 0;
    this.info = { code: limit.code, onTrial: limit.onTrial === true };
    return ms;
  }

  /** The block holds now. */
  isBlocked(): boolean {
    return this.until > this.now();
  }

  /** The last refusal, while the block holds; null otherwise. */
  activeLimit(): NativelyLimitInfo | null {
    return this.isBlocked() && this.info ? { ...this.info } : null;
  }

  /** The last refusal even after the block lapsed (for error wording). */
  lastLimit(): NativelyLimitInfo | null {
    return this.info ? { ...this.info } : null;
  }

  /** When the block ends (0 when it does not hold). */
  blockedUntil(): number {
    return this.isBlocked() ? this.until : 0;
  }

  /**
   * For a request about to go out. 'probe' lets this one through to ask the
   * server again; the next probe waits probeEveryMs, so requests made at the
   * same moment do not all go out together.
   */
  admit(): NativelyQuotaAdmission {
    const t = this.now();
    if (this.until <= t) return 'open';
    const probeLost = this.probeOutAt > 0 && t - this.probeOutAt >= this.probeLostMs;
    if (t >= this.nextProbeAt || probeLost) {
      this.nextProbeAt = t + this.probeEveryMs;
      this.probeOutAt = t;
      return 'probe';
    }
    return 'blocked';
  }

  /**
   * The server answered a request with something other than a plan-limit
   * refusal or success (a 500, a 401): the probe out reached it, so it is not
   * lost, and the next one waits the normal interval.
   */
  settleProbe(): void {
    this.probeOutAt = 0;
  }

  /** A probe ended with no HTTP answer: hand its slot out again at once. */
  releaseProbe(): void {
    if (this.probeOutAt > 0) {
      this.probeOutAt = 0;
      this.nextProbeAt = 0;
    }
  }

  /** The allowance is back. Returns true when a block was holding. */
  clear(): boolean {
    const was = this.isBlocked();
    this.until = 0;
    this.nextProbeAt = 0;
    this.probeOutAt = 0;
    this.info = null;
    return was;
  }
}

/**
 * A /v1/usage answer shows AI allowance left. Only a clear yes counts: no
 * `quota.ai` meter (an older server, a malformed answer) is not evidence.
 * An unmetered AI meter (limit or remaining null) is allowance left, the same
 * rule the server's isResourceExhausted applies.
 */
export function usageShowsAiAllowance(usage: unknown): boolean {
  const ai = (usage as { quota?: { ai?: { limit?: unknown; remaining?: unknown; used?: unknown } } } | null | undefined)?.quota?.ai;
  if (!ai || typeof ai !== 'object') return false;
  const limit = ai.limit;
  if (limit === null) return true;
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return false;
  if (ai.remaining === null) return true;
  const remaining = typeof ai.remaining === 'number' && Number.isFinite(ai.remaining)
    ? ai.remaining
    : (typeof ai.used === 'number' && Number.isFinite(ai.used) ? limit - ai.used : NaN);
  return Number.isFinite(remaining) && remaining > 0;
}
