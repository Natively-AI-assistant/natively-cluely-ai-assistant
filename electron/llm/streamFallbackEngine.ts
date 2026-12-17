// electron/llm/streamFallbackEngine.ts
//
// Pure, dependency-free core of a streaming provider-fallback chain. Provider-
// neutral: a "provider" is just `{ id, name, priority, open(signal, attempt) }`,
// so any caller can build its own concrete provider list (each `open()` wraps
// a real streaming SDK call) and its own config/health map, then delegate the
// orchestration to runStreamingFallback() here. `visionStreamFallback.ts` is
// one binding of this engine — it re-exports these names under the vision-
// flavoured names LLMHelper already calls, with vision-tuned config defaults.
// `textStreamFallback.ts` is a second binding, for the text streaming path.
// Keeping the state machine free of SDK/Electron deps makes the fragile parts
// — the first-token "commit point", retry classification, circuit breaking,
// and speed reordering — unit testable with deterministic fake providers.
//
// The "commit point" pattern (LiteLLM / OpenRouter / Vercel AI SDK):
//   • Before the first content chunk is yielded, a provider error/timeout is
//     SILENT — the caller has seen nothing, so we fall back to the next
//     provider/attempt with no visible artifact.
//   • Once the first chunk is yielded we are COMMITTED to that provider; a
//     later failure cannot switch providers (that would duplicate output), so
//     we end the stream gracefully with whatever was already delivered.

/** Shared default so the config default and the use-site fallback cannot drift. */
export const MODEL_GONE_COOLDOWN_MS = 86_400_000;

export type StreamErrorClass =
  | 'auth'        // 401/403/quota/invalid-or-expired key — will not self-heal
  | 'rate'        // 429 rate limit
  | 'timeout'     // our TTFT / inter-chunk guard fired, or upstream timeout
  | 'network'     // ECONNRESET / ENOTFOUND / fetch failed
  | 'no_vision'   // model rejects images
  | 'payload'     // 413 / image too large
  | 'server'      // 5xx / overloaded
  // The MODEL ID itself is gone — decommissioned/renamed upstream. Distinct
  // from every class above because it is PERMANENT and config-shaped: no
  // amount of retrying or cooling brings it back, only a new model id.
  // Observed 2026-08-12: Groq retired
  // `meta-llama/llama-4-scout-17b-16e-instruct` and the 404 classified as
  // `unknown` → transient → three full retries on every single vision call,
  // with no signal to the version manager that the pin was dead.
  | 'model_gone'
  | 'unknown';

export interface StreamProvider {
  id: string;
  name: string;
  isLocal: boolean;
  priority: number;
  /** 1-based attempt; cloud families walk model tiers tier1→tier2→tier3. */
  open: (signal: AbortSignal, attempt: number) => AsyncGenerator<string, void, unknown>;
  /**
   * Optional per-provider time-to-first-token budget (ms). Overrides the
   * config-level `ttftTimeoutMs` for THIS provider only. Vision is slower than
   * text — heavier models (Pro) and multi-screenshot requests need a longer
   * budget so we don't abort a healthy-but-slow first token. When omitted the
   * provider uses cfg.ttftTimeoutMs.
   */
  ttftTimeoutMs?: number;
  /**
   * Optional intra-family HEDGE partner. When set AND cfg.hedgeEnabled, the
   * engine opens this provider normally, then — if no first token has arrived
   * within a short EWMA-derived delay — launches the partner IN PARALLEL. The
   * first usable first-token wins; the loser is aborted immediately. Used to cut
   * tail latency when the primary flash model is intermittently slow, without
   * paying for a duplicate call on the fast common case. Partner is skipped if
   * its circuit breaker is OPEN. (See openHedged.)
   */
  hedgeWith?: {
    id: string;
    name: string;
    open: (signal: AbortSignal, attempt: number) => AsyncGenerator<string, void, unknown>;
  };
  /** Optional per-rung attempt budget. Overrides cfg.maxAttempts for THIS rung
   *  only — the selected provider is worth trying harder than a fallback. */
  maxAttempts?: number;
}

export interface HealthEntry {
  /** Wall-clock ms until which the circuit is OPEN (provider skipped). */
  openUntil: number;
  consecutiveFails: number;
  /** EWMA of time-to-first-token in ms (alpha 0.2), or null if unmeasured. */
  ttftEma: number | null;
}

export interface FallbackConfig {
  /** Prefix used in log/warn lines, e.g. `[Vision] ...`. */
  logPrefix: string;
  maxAttempts: number;
  ttftTimeoutMs: number;
  interChunkTimeoutMs: number;
  authCooldownMs: number;
  transientCooldownMs: number;
  /** Cooldown for structural incompatibilities (no_vision / payload too large). */
  incompatibleCooldownMs: number;
  /**
   * Cooldown for a model id that upstream has retired. Defaults to the
   * exported `MODEL_GONE_COOLDOWN_MS` below when omitted — each binding's
   * own default config (e.g. `DEFAULT_VISION_FALLBACK_CONFIG` in
   * `visionStreamFallback.ts`) sets it explicitly from that same constant so
   * the two cannot drift.
   * OPTIONAL because `textStreamFallback` reuses this config shape and has its
   * own defaults object; making it required broke that build. The use site
   * falls back to the same 24h constant, so an omitting caller still gets the
   * permanent-failure semantics rather than `undefined`.
   */
  modelGoneCooldownMs?: number;
  backoffInitialMs: number;
  backoffMaxMs: number;
  /** Upper bound on closing a provider's upstream iterator so teardown can't hang the chain. */
  cleanupTimeoutMs: number;
  // ── Hedging (tail-latency) — only applies to providers with `hedgeWith` set ──
  /** Master switch. When false, hedgeWith is ignored (byte-identical to no-hedge). */
  hedgeEnabled: boolean;
  /** Hedge delay when the primary has no measured TTFT EWMA yet. */
  hedgeDelayDefaultMs: number;
  /** Fraction of the primary's ttftEma to wait before launching the partner (~p50 trigger). */
  hedgeDelayEmaFactor: number;
  /** Lower/upper clamp on the hedge delay so it stays well below ttftTimeoutMs. */
  hedgeDelayMinMs: number;
  hedgeDelayMaxMs: number;
  /**
   * Optional: abort the ENTIRE provider chain (not just the current provider's
   * attempts) when a pre-commit error matches. Use when the remaining providers
   * would fail for the SAME reason — e.g. a serial cascade of models that all
   * share one API key: an expired-key / no-credits error on the first model
   * means every sibling on that key fails too, so retrying them is wasted
   * latency. When this returns true the engine stops immediately and throws (the
   * caller's catch can then fall through to a DIFFERENT provider). Receives the
   * raw error and its classified StreamErrorClass. Post-commit failures never
   * reach this (output already started). Default: never stop early.
   */
  stopChainOnError?: (err: any, errorClass: StreamErrorClass) => boolean;
  /** When true, a failure AFTER first token is rethrown instead of ending the
   *  stream quietly. Vision leaves this false (a truncated answer is better
   *  than none); Direct Assist sets it true so a cut-off answer surfaces as an
   *  error with partial: true, which is its behaviour today. */
  rethrowAfterCommit?: boolean;
}

export interface FallbackHooks {
  now?: () => number;
  random?: () => number;
  /** Backoff sleeper — injectable so tests run instantly. Resolves early on abort. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  log?: (msg: string) => void;
  warn?: (msg: string) => void;
  /**
   * Called once when a provider's MODEL ID is found to be retired upstream
   * (`model_gone`). The caller is expected to kick model rediscovery so a
   * replacement id can be promoted — that, not the cooldown, is the recovery
   * path. Kept as a hook so this module stays pure: it must not import
   * ModelVersionManager.
   */
  onModelGone?: (providerId: string, providerName: string, err: any) => void;
  /** A provider refused the image as unsupported. Notification only. */
  onNoVision?: (providerId: string, providerName: string, err: any) => void;
  /** Called immediately before a rung is opened, with its 1-based attempt.
   *  Lets a caller narrate the walk (Direct Assist turns the first open of a
   *  NEW rung into a provider_switch event) without the engine knowing what an
   *  event is. */
  onRungOpen?: (providerId: string, attempt: number) => void;
  /** A call failed before its first word, with its own error. For two parallel
   *  calls each one is told, then the error the attempt ended with. Not a call
   *  that was cancelled. Notification only. */
  onRungFailed?: (providerId: string, err: any) => void;
}

// Image-specific refusals: "this model cannot see images", from a real provider
// or in Natively's own wording. Nothing generic ("does not support", "404")
// belongs here: `does not support streaming` and a retired-model 404 are not
// about images. Defined in this file because the engine takes no imports; the
// one-time vision test (visionProbeOutcome.ts) reads the same list from here.
const IMAGE_REFUSAL_PATTERNS: readonly RegExp[] = [
  /no endpoints found that support image input/,                 // OpenRouter (as sent); never the bare phrase "supports image input"
  /does(?: not|n't) support (?:image|vision)/,                   // "does not support image input", "doesn't support vision"
  /image_url is only supported/,                                 // OpenAI
  /images?(?: input| inputs)? (?:is|are)(?: not|n't) supported/, // "images are not supported", "image input is not supported"
  /images? not supported/,
  /\bno vision\b/,
  /vision is not (?:supported|available|enabled)/,                // not "model x-vision is not found"
];

export function isImageRefusalMessage(message: string): boolean {
  const m = String(message || '').toLowerCase();
  return m.length > 0 && IMAGE_REFUSAL_PATTERNS.some((re) => re.test(m));
}

/**
 * Classify a provider error into a coarse bucket that drives retry-vs-skip.
 * `timedOut` is true when our own TTFT/stall controller aborted the attempt.
 */
export function classifyStreamError(err: any, timedOut: boolean): StreamErrorClass {
  if (timedOut) return 'timeout';
  const msg = String(err?.message || err || '').toLowerCase();
  const status = Number((err && (err.status ?? err.statusCode ?? err.code)) || 0);
  if (
    status === 401 || status === 403 ||
    msg.includes('401') || msg.includes('403') || msg.includes('unauthorized') || msg.includes('forbidden') ||
    msg.includes('api key') || msg.includes('api_key') || msg.includes('invalid_api') ||
    msg.includes('expired') || msg.includes('quota') || msg.includes('insufficient_quota')
  ) return 'auth';
  // Billing / credit exhaustion. OpenAI now says "429 You have no credits
  // remaining" (no "quota"), which read as a rate limit: a key with no credits
  // was retried three times with backoff before the chain moved on, ~13 s on
  // the first screenshot or photo of a session and again after every cooldown
  // (2026-09-27). It will not self-heal. This engine stays import-free, so this
  // is a copy of the billing branch of providerErrorClassifier's
  // isPermanentKeyError; NoCreditsIsNotARateLimit2026_09_27 keeps them agreeing.
  if (
    status === 402 || /\b402\b/.test(msg) ||
    /billing|insufficient[_ ]?(?:credit|quota|funds)|no credits?|out of credits?|payment required|account.*(?:suspend|disabled|deactivat)|failed_precondition.*billing/.test(msg)
  ) return 'auth';
  // An image-specific refusal means "this model can't see", whatever status
  // carries it (2026-10-01). OpenRouter sends it as a 404, which the block
  // below read as a retired model: demoted for 24 h and discovery triggered.
  if (isImageRefusalMessage(msg)) return 'no_vision';
  // AFTER auth, deliberately: a 403 that also happens to mention a model name
  // is a credentials problem, and demoting the provider for 24h would be the
  // wrong remedy. The observed Groq body carries none of the auth tokens
  // ("The model `…` does not exist or you do not have access to it"), so it
  // falls through to here.
  //
  // NOT matched on a bare '404' substring: a 5xx body that quotes a request id
  // containing 404 would then be treated as permanently gone and demote a
  // healthy provider for a day — worse than the bug this fixes. Only a real
  // status code, or an unambiguous phrase, qualifies.
  // 410 Gone is HTTP's unambiguous "this resource is permanently retired" and
  // is exactly what NVIDIA NIM returns for an EOL'd model id (2026-08-28). It
  // was falling through to 'transient', so a retired NVIDIA model was retried
  // three times per call and re-probed every 30s forever instead of triggering
  // rediscovery. No provider uses 410 for a recoverable condition.
  if (
    status === 404 || status === 410 ||
    msg.includes('does not exist') || msg.includes('no such model') ||
    msg.includes('end of life') || msg.includes('no longer available') ||
    msg.includes('model_not_found') || msg.includes('model not found') ||
    msg.includes('decommissioned') || msg.includes('has been removed') ||
    msg.includes('deprecated')
  ) return 'model_gone';
  if (
    status === 429 || msg.includes('429') || msg.includes('rate limit') ||
    msg.includes('rate_limit') || msg.includes('too many requests')
  ) return 'rate';
  if (
    msg.includes('timeout') || msg.includes('timed out') || msg.includes('etimedout') ||
    msg.includes('aborted') || msg.includes('ttft') || msg.includes('stall')
  ) return 'timeout';
  if (
    msg.includes('econnrefused') || msg.includes('enotfound') || msg.includes('econnreset') ||
    msg.includes('epipe') || msg.includes('network') || msg.includes('fetch failed') || msg.includes('socket')
  ) return 'network';
  if (
    status === 413 || msg.includes('413') || msg.includes('payload') ||
    msg.includes('too large') || msg.includes('image too') || msg.includes('exceeds')
  ) return 'payload';
  if (
    msg.includes('does not support') || msg.includes('no vision') || msg.includes('image not supported') ||
    msg.includes('multimodal') || msg.includes('vision is not')
  ) return 'no_vision';
  if (
    status >= 500 || msg.includes('500') || msg.includes('502') || msg.includes('503') ||
    msg.includes('504') || msg.includes('529') || msg.includes('overloaded') || msg.includes('server error')
  ) return 'server';
  return 'unknown';
}

/**
 * Order providers fastest-healthy-first. OPEN-breaker providers are pushed to
 * the back (never dropped — if every provider is cooling we still try them all
 * rather than fail closed). Among the live set we sort by measured TTFT EWMA;
 * unmeasured providers keep their priority order via a priority*1e6 sentinel.
 */
export function orderByHealth<T extends { id: string; priority: number }>(
  list: T[],
  health: Map<string, HealthEntry>,
  now: number,
): T[] {
  const live = list.filter(p => (health.get(p.id)?.openUntil ?? 0) <= now);
  const cooling = list.filter(p => (health.get(p.id)?.openUntil ?? 0) > now);
  // "Fastest-first", but never demote an UNMEASURED provider behind a
  // measured-but-slow one — an untried higher-priority provider deserves its
  // turn. Sort: measured-then-unmeasured is decided per-pair below.
  //   • both measured   → faster TTFT EWMA first
  //   • both unmeasured → original priority order
  //   • one of each     → keep priority order (don't let a slow measurement
  //                       jump an untried higher-priority provider, and don't
  //                       bury a proven-fast provider behind an untried lower one)
  const ema = (p: T) => health.get(p.id)?.ttftEma ?? null;
  const sortLive = [...live].sort((a, b) => {
    const ea = ema(a), eb = ema(b);
    if (ea != null && eb != null) return ea - eb || a.priority - b.priority;
    return a.priority - b.priority;
  });
  const sortCooling = [...cooling].sort((a, b) => a.priority - b.priority);
  // Never fail closed: if every provider is cooling, still try them all.
  return sortLive.length > 0 ? [...sortLive, ...sortCooling] : sortCooling;
}

export function markHealthy(health: Map<string, HealthEntry>, id: string): void {
  const h = health.get(id) || { openUntil: 0, consecutiveFails: 0, ttftEma: null };
  h.openUntil = 0;
  h.consecutiveFails = 0;
  health.set(id, h);
}

export function markUnhealthy(
  health: Map<string, HealthEntry>, id: string, cooldownMs: number, now: number,
): void {
  const h = health.get(id) || { openUntil: 0, consecutiveFails: 0, ttftEma: null };
  h.consecutiveFails += 1;
  h.openUntil = now + cooldownMs;
  health.set(id, h);
}

export function recordTtft(health: Map<string, HealthEntry>, id: string, ms: number): void {
  const h = health.get(id) || { openUntil: 0, consecutiveFails: 0, ttftEma: null };
  // EWMA, alpha = 0.2 (LLM-SRE default): ema = 0.2*new + 0.8*old.
  h.ttftEma = h.ttftEma == null ? ms : 0.2 * ms + 0.8 * h.ttftEma;
  health.set(id, h);
}

// Time-bounded close of a provider's upstream iterator. .return() runs the
// generator's finally blocks (reader.cancel / stream.abort), which for a dead
// socket can stall — so we never await it unbounded. Module-level so the hedge
// helper reuses the exact same teardown as the engine loop.
export async function closeIteratorBounded(it: AsyncIterator<string> | null, cleanupTimeoutMs: number): Promise<void> {
  if (!it || typeof it.return !== 'function') return;
  try {
    await Promise.race([
      Promise.resolve(it.return(undefined as any)).catch(() => { }),
      new Promise<void>((resolve) => setTimeout(resolve, cleanupTimeoutMs)),
    ]);
  } catch { /* ignore */ }
}

/**
 * Read up to the first chunk that carries real text. A whitespace-only (or
 * empty) chunk is not an answer yet, but it is not the absence of one either:
 * moondream streams "\n" before its first word, and judging the stream on that
 * chunk alone discarded good answers as 'empty-stream'. Leading whitespace is
 * held and prepended to the first real chunk so the answer arrives
 * byte-for-byte. Returns the raw result when the stream ends, or yields a
 * non-string, before any real text — callers still treat that as empty. Always
 * awaited inside the caller's first-token budget, so a provider trickling
 * whitespace cannot stretch it.
 */
export async function nextNonBlankChunk(it: AsyncIterator<string>): Promise<IteratorResult<string>> {
  let held = '';
  for (;;) {
    const r = await it.next();
    if (r.done || typeof r.value !== 'string') return r;
    if (r.value.trim().length > 0) return { done: false, value: held + r.value };
    held += r.value;
  }
}

/**
 * Hedged open: start `primary`, and if it hasn't produced a first token within
 * an EWMA-derived delay, launch `primary.hedgeWith` IN PARALLEL. The first
 * branch to yield a usable first token wins; the loser is aborted + closed.
 * Returns the winner's live stream (first token re-injected). Throws if BOTH
 * branches fail pre-token (the engine then advances to the next provider).
 *
 * TTFT is recorded against the WINNING id so health/ordering stay accurate.
 * The partner is skipped (primary runs solo) when its circuit breaker is OPEN.
 */
export async function* openHedged(
  primary: StreamProvider,
  cfg: FallbackConfig,
  health: Map<string, HealthEntry>,
  hooks: FallbackHooks,
  outerSignal: AbortSignal,
  attempt: number,
): AsyncGenerator<string, void, unknown> {
  const now = hooks.now ?? Date.now;
  const log = hooks.log ?? (() => { });
  const partner = primary.hedgeWith;

  // Hedge delay from the primary's measured TTFT EWMA (~p50 trigger), clamped.
  const ema = health.get(primary.id)?.ttftEma ?? null;
  const rawDelay = ema != null ? Math.round(ema * cfg.hedgeDelayEmaFactor) : cfg.hedgeDelayDefaultMs;
  const hedgeDelayMs = Math.min(cfg.hedgeDelayMaxMs, Math.max(cfg.hedgeDelayMinMs, rawDelay));

  // Skip the partner if its breaker is OPEN — don't pour requests into a cooling provider.
  const partnerBreakerClosed = partner ? (health.get(partner.id)?.openUntil ?? 0) <= now() : false;
  const useHedge = !!partner && partnerBreakerClosed;

  interface Branch {
    id: string; name: string; ctrl: AbortController; it: AsyncIterator<string>;
    started: number;
    /** Resolves to the branch+first-token on a USABLE first token; rejects on
     *  error or empty/done first chunk. Never rejects the outer race directly. */
    firstUsable: Promise<{ branch: Branch; first: IteratorResult<string> }>;
  }
  const branches: Branch[] = [];
  const startBranch = (p: { id: string; name: string; open: (s: AbortSignal, a: number) => AsyncGenerator<string, void, unknown> }): Branch => {
    const ctrl = new AbortController();
    const onAbort = () => { try { ctrl.abort(); } catch { } };
    // An already-aborted signal never fires 'abort' again, so a listener added
    // now would never run and this branch's request would stay open to the end
    // of the run (forensics 2026-11-13, F-LAT-03 req#69). Abort it up front.
    if (outerSignal.aborted) onAbort();
    else outerSignal.addEventListener('abort', onAbort, { once: true });
    const it = p.open(ctrl.signal, attempt)[Symbol.asyncIterator]();
    const branch: Branch = { id: p.id, name: p.name, ctrl, it, started: now(), firstUsable: undefined as any };
    branch.firstUsable = nextNonBlankChunk(it).then((res) => {
      if (res.done || typeof res.value !== 'string' || res.value.trim().length === 0) {
        throw new Error('empty-stream');
      }
      return { branch, first: res };
    });
    // Swallow when this branch loses/fails. A failure is told: the other branch's
    // may be the only one thrown.
    branch.firstUsable.catch((e) => {
      if (!ctrl.signal.aborted) { try { hooks.onRungFailed?.(primary.id, e); } catch { /* notification only */ } }
    });
    return branch;
  };

  // First-usable-token race over a set of branch promises: resolves with the
  // first success; rejects only when ALL provided promises have rejected.
  const firstSuccess = (ps: Promise<{ branch: Branch; first: IteratorResult<string> }>[]) =>
    new Promise<{ branch: Branch; first: IteratorResult<string> }>((resolve, reject) => {
      let remaining = ps.length; let settled = false;
      // Keep the first branch's real rejection. Rejecting with a synthetic
      // 'all-branches-failed' discarded the provider's own error — status code,
      // vendor message and all — before the engine's classifier or the caller
      // ever saw it, so a hedged 401 surfaced as an unknown, retryable failure.
      let branchError: any = null;
      for (const p of ps) p.then(
        (v) => { if (!settled) { settled = true; resolve(v); } },
        (e) => {
          if (branchError === null) branchError = e;
          remaining--;
          if (remaining === 0 && !settled) {
            settled = true;
            reject(branchError ?? new Error('all-branches-failed'));
          }
        },
      );
    });

  branches.push(startBranch(primary));
  let winner: Branch; let first: IteratorResult<string>;

  if (!useHedge) {
    // No hedge: just await the primary's first usable token (engine's own
    // ttftTimeoutMs still wraps this call as the hard ceiling).
    ({ branch: winner, first } = await branches[0].firstUsable);
  } else {
    // Wait for the primary to win OR the hedge delay to elapse.
    let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
    const hedgeElapsed = new Promise<'hedge'>((resolve) => { hedgeTimer = setTimeout(() => resolve('hedge'), hedgeDelayMs); });
    const primaryOutcome = branches[0].firstUsable.then((v) => ({ kind: 'win' as const, v }), (e) => ({ kind: 'fail' as const, e }));

    const race = await Promise.race([primaryOutcome, hedgeElapsed]);
    if (hedgeTimer) clearTimeout(hedgeTimer);

    if (race !== 'hedge' && race.kind === 'win') {
      // Primary produced a usable token before the hedge delay — no duplicate call.
      ({ branch: winner, first } = race.v);
    } else {
      // Either the delay elapsed (primary still pending) or the primary failed
      // fast — launch the partner and race whatever is still live. Not for a
      // turn that was cancelled meanwhile: the primary most likely "failed fast"
      // BECAUSE of the cancel, and a partner opened now is a request for an
      // answer nobody will read (F-LAT-03 req#69, sent 165 ms after the abort).
      if (outerSignal.aborted) {
        try { branches[0].ctrl.abort(); } catch { }
        void closeIteratorBounded(branches[0].it, cfg.cleanupTimeoutMs);
        throw Object.assign(new Error('hedge cancelled: turn aborted'), { name: 'AbortError' });
      }
      log(`[${cfg.logPrefix}] hedge fired after ${hedgeDelayMs}ms → racing ${partner!.name}`);
      branches.push(startBranch(partner!));
      // If the primary already failed fast, only the partner is in the race;
      // otherwise race both still-pending first tokens.
      const pool = (race !== 'hedge' && race.kind === 'fail')
        ? [branches[1].firstUsable]
        : [branches[0].firstUsable, branches[1].firstUsable];
      ({ branch: winner, first } = await firstSuccess(pool));
    }
  }

  // Abort + close every loser immediately (free socket/quota).
  for (const b of branches) {
    if (b !== winner) { try { b.ctrl.abort(new Error('hedge-lost')); } catch { } void closeIteratorBounded(b.it, cfg.cleanupTimeoutMs); }
  }
  recordTtft(health, winner.id, now() - winner.started);
  if (branches.length > 1) log(`[${cfg.logPrefix}] hedge winner: ${winner.name} (ttft=${now() - winner.started}ms)`);

  // Re-inject the winning first token, then delegate to its live stream.
  yield first.value as string;
  try {
    yield* { [Symbol.asyncIterator]: () => winner.it } as AsyncIterable<string>;
  } finally {
    await closeIteratorBounded(winner.it, cfg.cleanupTimeoutMs);
  }
}

/**
 * The exact failure shapes LLMHelper's streaming generators yield instead of
 * throwing. Anchored at the start of the chunk and kept narrow on purpose: a
 * real answer that happens to contain the word "Error" must still commit.
 */
export function isProviderErrorProse(chunk: string): boolean {
  const t = chunk.trimStart();
  return /^Error: Custom Provider returned HTTP \d{3}\b/.test(t)
    || /^Error streaming from custom provider\./.test(t)
    || /^Error: Failed to stream from Ollama\b/.test(t);
}

/**
 * Run the streaming vision fallback over an already-ordered provider list.
 * Yields content tokens from the first provider that produces a first chunk.
 * Throws only when every provider fails pre-commit (the caller turns that into
 * a graceful user-facing message).
 */
export async function* runStreamingFallback(
  orderedProviders: StreamProvider[],
  cfg: FallbackConfig,
  health: Map<string, HealthEntry>,
  hooks: FallbackHooks = {},
  abortSignal?: AbortSignal,
): AsyncGenerator<string, void, unknown> {
  const now = hooks.now ?? Date.now;
  const random = hooks.random ?? Math.random;
  const log = hooks.log ?? (() => { });
  const warn = hooks.warn ?? (() => { });
  const onModelGone = hooks.onModelGone ?? (() => { });
  const onNoVision = hooks.onNoVision ?? (() => { });
  const onRungOpen = hooks.onRungOpen ?? (() => { });
  const onRungFailed = hooks.onRungFailed ?? (() => { });
  const sleep = hooks.sleep ?? ((ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); resolve(); };
    signal?.addEventListener('abort', onAbort, { once: true });
  }));

  if (orderedProviders.length === 0) {
    throw new Error('No vision-capable provider configured.');
  }

  const failures: string[] = [];
  let firstError: any = null;

  // Time-bounded close of a provider's upstream iterator (module helper).
  const closeIterator = (it: AsyncIterator<string> | null): Promise<void> =>
    closeIteratorBounded(it, cfg.cleanupTimeoutMs);

  for (const provider of orderedProviders) {
    let providerFatal = false;

    const rungMaxAttempts = provider.maxAttempts ?? cfg.maxAttempts;
    for (let attempt = 1; attempt <= rungMaxAttempts && !providerFatal; attempt++) {
      if (abortSignal?.aborted) return;

      const ctrl = new AbortController();
      const onOuterAbort = () => { try { ctrl.abort(); } catch { } };
      abortSignal?.addEventListener('abort', onOuterAbort, { once: true });

      const attemptStart = now();
      let it: AsyncIterator<string> | null = null;
      let committed = false;

      try {
        // Hedge group: when enabled and this provider declares a partner, the
        // first usable token is raced across primary+partner (delayed launch).
        // Otherwise plain single-provider open. Either way the engine's own TTFT
        // timeout below wraps it as the hard ceiling.
        // The breaker consulted here is the HEDGE PARTNER's, not the primary's.
        // Keying it on provider.id made the hedge self-defeating: with
        // maxAttempts:1 the primary is cooled for transientCooldownMs the first
        // time it stalls, so every subsequent turn inside that window found its
        // own breaker open and ran solo — the parallel retry was available only
        // on the FIRST slow turn, on precisely the chronically-slow gateway it
        // was built for. Measured: turn 1 issued 2 requests, turn 2 issued 1.
        // The partner has its own id (`${id}#hedge`) exactly so it can be
        // judged separately; openHedged re-checks it as partnerBreakerClosed.
        const hedgePartnerId = provider.hedgeWith?.id;
        const hedgeUsable = cfg.hedgeEnabled && provider.hedgeWith != null
          && (health.get(hedgePartnerId as string)?.openUntil ?? 0) <= now();
        onRungOpen(provider.id, attempt);
        const src = hedgeUsable
          ? openHedged(provider, cfg, health, hooks, ctrl.signal, attempt)
          : provider.open(ctrl.signal, attempt);
        it = src[Symbol.asyncIterator]();

        // ── Race chunk #1 against the TTFT timeout (the only safe fallback point) ──
        const firstNext = nextNonBlankChunk(it);
        firstNext.catch(() => { }); // swallow late rejection if the timeout wins
        let ttftTimer: ReturnType<typeof setTimeout> | null = null;
        // Per-provider TTFT budget when set (e.g. Pro is slower), else config default.
        const providerTtftMs = provider.ttftTimeoutMs ?? cfg.ttftTimeoutMs;
        const ttft = new Promise<never>((_, rej) => {
          ttftTimer = setTimeout(() => { try { ctrl.abort(); } catch { } rej(new Error('ttft-timeout')); }, providerTtftMs);
        });
        let first: IteratorResult<string>;
        try {
          first = await Promise.race([firstNext, ttft]);
        } finally {
          if (ttftTimer) clearTimeout(ttftTimer);
        }

        // The OUTER deadline may have fired while we were awaiting chunk #1.
        // When it does, the consumer (raceStreamWithDeadline) has already given
        // up, painted its fallback line and stopped reading — so whatever
        // arrives now is not an answer, it is debris from the abort. Measured
        // in a real session (natively_debug (3).log, 7/33 turns): the outer
        // ceiling aborted at 13.00s, streamWithCustom's catch yielded a
        // non-empty string, and this block then ran anyway — booking a turn
        // that delivered ZERO tokens to the user as
        //   [Vision] committed to Custom (OpenRouter) (attempt 1/3, ttft=13043ms)
        // with recordTtft(13043) + markHealthy('custom').
        // Consequences: the provider-health EWMA learns a fabricated 13s TTFT
        // from a failure, log-derived TTFT statistics are polluted, and the
        // failures are invisible to any answer-delivery metric — which is how
        // this survived unnoticed. Check the signal, not just the chunk.
        if (abortSignal?.aborted) return;

        if (first.done || typeof first.value !== 'string' || first.value.trim().length === 0) {
          throw new Error('empty-stream');
        }
        // Error prose is not a token (2026-09-06). LLMHelper's streaming
        // generators YIELD their failures for non-abort errors (a custom provider
        // HTTP 500, an Ollama stream failure) rather than throwing, so a provider
        // that failed outright produced a non-empty first chunk, was committed,
        // had a TTFT recorded and was marked healthy, and no later rung was tried.
        // Treat those shapes as the pre-commit failure they are; the message is
        // kept so classifyVisionFailure can see the status code.
        if (isProviderErrorProse(first.value)) {
          throw new Error(first.value.trim());
        }

        // ── COMMIT ──────────────────────────────────────────────────────────
        committed = true;
        recordTtft(health, provider.id, now() - attemptStart);
        markHealthy(health, provider.id);
        log(`[${cfg.logPrefix}] committed to ${provider.name} (attempt ${attempt}/${rungMaxAttempts}, ttft=${now() - attemptStart}ms)`);
        yield first.value;

        // Drain — post-commit failures cannot switch providers (would duplicate
        // output). Every exit below funnels through the `finally` which aborts
        // the controller and closes the iterator, so no socket is left dangling.
        while (true) {
          if (abortSignal?.aborted) return;
          let next: IteratorResult<string>;
          let stallTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            const nextChunk = it.next();
            nextChunk.catch(() => { });
            const stall = new Promise<never>((_, rej) => {
              stallTimer = setTimeout(() => { try { ctrl.abort(); } catch { } rej(new Error('interchunk-stall')); }, cfg.interChunkTimeoutMs);
            });
            next = await Promise.race([nextChunk, stall]);
          } catch (drainErr: any) {
            warn(`[${cfg.logPrefix}] ${provider.name} interrupted mid-stream after commit: ${drainErr?.message || drainErr}`);
            // A caller that asked for post-commit errors gets them here too — this is
            // where a provider that yielded a token and then died actually lands, and
            // an interchunk stall with it. Default (false) keeps vision's behaviour:
            // a partial answer is better than none, and never duplicate via another
            // provider.
            if (cfg.rethrowAfterCommit) throw drainErr;
            return; // partial answer already delivered; do not duplicate via another provider
          } finally {
            if (stallTimer) clearTimeout(stallTimer);
          }
          if (next.done) return;
          if (typeof next.value === 'string' && next.value.length > 0) yield next.value;
        }
      } catch (err: any) {
        // A throw after commit (e.g. consumer .throw()) must NOT trigger fallback.
        if (committed) { if (cfg.rethrowAfterCommit) throw err; return; }
        // An outer cancel mid-attempt isn't the provider's fault — don't penalize it.
        if (abortSignal?.aborted) return;

        // Pre-commit failure → safe to retry / fall back silently.
        const timedOut = ctrl.signal.aborted;
        const cls = classifyStreamError(err, timedOut);
        const detail = `${provider.name} attempt ${attempt}/${rungMaxAttempts}: ${cls}`;
        warn(`[${cfg.logPrefix}] ${detail} (${err?.message || err})`);
        failures.push(detail);
        // Keep the FIRST provider error itself, not just its classification.
        // The aggregate thrown below is prose: it drops `err.status` and the
        // vendor's message body, so a caller that classifies downstream (a 401
        // -> "check your API key", a custom provider's HTTP 500 -> "returned
        // HTTP 500") saw only "auth" or "server" inside a sentence its regexes
        // do not match, and reported a revoked key as a retryable unknown
        // error. When the whole chain was ONE rung there is no aggregate worth
        // forming, so that error is rethrown verbatim.
        if (firstError === null) firstError = err;
        try { onRungFailed(provider.id, err); } catch { /* notification only */ }

        // Whole-chain abort: when the remaining providers would fail for the SAME
        // reason (e.g. every sibling shares one expired/no-credit API key), stop
        // immediately instead of walking them. The `finally` below still runs for
        // THIS attempt; the throw exits both loops so the caller can fall through
        // to a different provider. Mark this provider unhealthy first so it isn't
        // tried first next time either.
        if (cfg.stopChainOnError && cfg.stopChainOnError(err, cls)) {
          markUnhealthy(health, provider.id, cfg.authCooldownMs, now());
          warn(`[${cfg.logPrefix}] ${provider.name}: ${cls} is fatal for the whole chain (shared-credential) — aborting remaining providers`);
          throw new Error(`Provider chain aborted (${cls}): ${err?.message || err}`);
        }

        if (cls === 'model_gone') {
          // Permanent and deterministic: every remaining attempt would 404
          // identically. Demote for a long window and tell the caller so it can
          // trigger rediscovery — retrying is pure wasted latency.
          const goneCooldownMs = cfg.modelGoneCooldownMs ?? MODEL_GONE_COOLDOWN_MS;
          markUnhealthy(health, provider.id, goneCooldownMs, now());
          providerFatal = true;
          warn(`[${cfg.logPrefix}] ${provider.name}: model id retired upstream — demoted for ${Math.round(goneCooldownMs / 3600_000)}h pending rediscovery`);
          try { onModelGone(provider.id, provider.name, err); } catch { /* notification only */ }
        } else if (cls === 'auth') {
          // Won't self-heal without a config change — open the breaker long.
          markUnhealthy(health, provider.id, cfg.authCooldownMs, now());
          providerFatal = true;
        } else if (cls === 'no_vision' || cls === 'payload') {
          if (cls === 'no_vision') { try { onNoVision(provider.id, provider.name, err); } catch { /* notification only */ } }
          // Structurally incompatible with this image — retrying won't help, and
          // demote it so it isn't tried first on the next request either.
          markUnhealthy(health, provider.id, cfg.incompatibleCooldownMs, now());
          providerFatal = true;
        } else {
          // Transient (timeout/rate/network/server/unknown) → backoff + retry.
          if (attempt >= rungMaxAttempts) {
            markUnhealthy(health, provider.id, cfg.transientCooldownMs, now());
          } else {
            const ceiling = Math.min(cfg.backoffInitialMs * Math.pow(2, attempt), cfg.backoffMaxMs);
            await sleep(Math.floor(random() * ceiling), abortSignal);
          }
        }
      } finally {
        // ALWAYS release per-attempt resources on every exit path (success,
        // commit-return, pre-commit error, timeout, outer abort, or the
        // orchestrator generator itself being .return()-ed by its consumer):
        //   1. abort the per-attempt controller so the upstream SDK request is
        //      cancelled even on the non-timeout error path, and
        //   2. close the upstream iterator (time-bounded) so its finally blocks
        //      run and no socket/connection leaks.
        abortSignal?.removeEventListener('abort', onOuterAbort);
        try { ctrl.abort(); } catch { /* ignore */ }
        await closeIterator(it);
      }
    }
  }

  // A single-rung chain has nothing to aggregate: give the caller back the
  // provider's own error, with its status and message intact.
  if (orderedProviders.length === 1 && firstError !== null) throw firstError;
  const aggregate: any = new Error(`All vision providers failed: ${failures.join(' | ') || 'no attempts made'}`);
  // Carry the first error through even on a multi-rung chain, so a caller that
  // wants the real shape can reach it without parsing the sentence.
  if (firstError !== null) { aggregate.cause = firstError; aggregate.firstProviderError = firstError; }
  throw aggregate;
}
