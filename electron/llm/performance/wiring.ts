// electron/llm/performance/wiring.ts
//
// The three lines a call site adds to participate in the profile.
//
// WHY A HELPER AND NOT INLINE CODE. `raceStreamWithDeadline` has ~18 call sites
// across IntelligenceEngine, ipcHandlers and the phone-mirror path. Every fact
// this area has learned the hard way is about those sites drifting apart —
// liveDeadlines.ts documents a first-useful cap and a total ceiling that
// "disagreed about the same turn", a vision budget silently truncated at one
// surface but not another, and eleven repair sites that each carried their own
// literal. A call site that has to assemble an identity, look up a profile,
// derive a stall guard and build an observer will drift the same way. So it
// assembles none of that: it calls one function and spreads the result.
//
// EVERY PATH HERE IS FAIL-OPEN. Flags off, store unavailable, identity
// unresolvable — each returns the shipped constant and an undefined observer,
// which is byte-for-byte today's behaviour.

import type { StreamObservation, StreamObserver } from '../liveDeadlines';
import { LIVE_INTER_TOKEN_STALL_MS } from '../liveDeadlines';
import { streamIdleTimeoutMs, adaptiveTtftCeilingMs, connectTimeoutMs, type DeadlineDecision } from './deadlines';
import { getProviderPerformanceStore } from './ProviderPerformanceStore';
import { getRuntimeSignals } from './runtimeSignals';
import {
  recordStreamObservation, telemetryFor, recordSecondaryStream,
  type TurnIdentity, type SecondaryStreamKind,
} from './recorder';
import { readCapabilityFacts } from './capabilityView';
import {
  classifyWorkload, urgencyForStreamRoute,
  type RouteKind, type Urgency, type WorkloadClass,
} from './types';
import { workloadTooSlowFor } from './deadlines';

/** Minimal surface this module needs from LLMHelper — keeps it mockable. */
export interface PerformanceIdentitySource {
  performanceIdentity(hasImages?: boolean): {
    providerId: string; modelId: string; route: RouteKind; isOllama?: boolean; userRunAi?: string;
  };
  /**
   * Who ANSWERED, known only once the turn has run — LLMHelper.textTurn()'s
   * view has it. Null when no one model did (a failed Fast Response pick
   * rescued by the fallback). Absent: the identity read at the start stands.
   */
  answeredIdentity?(hasImages?: boolean): {
    identity: { providerId: string; modelId: string; route: RouteKind; isOllama?: boolean; userRunAi?: string };
    hasImages: boolean;
  } | null;
}

function flagOn(
  key: 'providerPerformanceProfile' | 'adaptiveStreamIdle' | 'adaptiveTtft'
    | 'adaptiveConnectTimeout' | 'adaptiveImageQuality',
): boolean {
  try {
    // Dynamic require, matching how liveDeadlines is imported inside LLMHelper:
    // a static import here would close a module cycle
    // (intelligenceFlags → SettingsManager → … → llm).
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { isIntelligenceFlagEnabled } = require('../../intelligence/intelligenceFlags');
    return isIntelligenceFlagEnabled(key) === true;
  } catch {
    // A flag we cannot read is a flag that is OFF. The adaptive consumers ship
    // dark, so failing closed here lands on the shipped constant.
    return false;
  }
}

/**
 * Identities called at least once this process.
 *
 * Session-scoped and deliberately not persisted: "cold" means the weights are
 * not in RAM and the TLS session is not open, which is a fact about THIS
 * process, not about this machine's history. A cold-start flag restored from
 * disk would mark a warm provider cold on every launch.
 */
const seenThisSession = new Set<string>();

/**
 * Identities whose capability FACTS have been copied into the profile.
 *
 * Once per identity per session. The facts come from the existing registries
 * (`getModelCapabilities`, `groqModels`), so re-reading them per turn would be
 * pure waste — and, more importantly, capability is a fact about the model that
 * cannot change mid-session, unlike the latency beside it.
 */
const capabilitiesSeeded = new Set<string>();

/**
 * Forget which identities were seeded, so the next turn copies the registry
 * facts again. Needed after "Forget all measurements": the store drops every
 * profile, and without this the rebuilt profiles keep `unknownCapability()` —
 * no vision or context-window facts — until the app restarts.
 */
export function resetCapabilitySeeding(providerId?: string): void {
  if (!providerId) {
    capabilitiesSeeded.clear();
    return;
  }
  for (const key of [...capabilitiesSeeded]) {
    if (key.startsWith(`${providerId}|`)) capabilitiesSeeded.delete(key);
  }
}

export interface PerformanceHookOptions {
  llmHelper: PerformanceIdentitySource | null | undefined;
  hasImages: boolean;
  /** Best available estimate of the request's input size. 0 when unknown. */
  inputTokens: number;
  /** Output tokens, when the route reports them. Usually 0 at open time. */
  outputTokens?: number;
  /** True when the turn was ended by the user/supersession rather than a deadline. */
  isUserCancelled?: () => boolean;
  /** Called with the finished diagnostics record, for logging. */
  onDiagnostics?: (record: PerformanceTurnRecord) => void;
}

export interface PerformanceTurnRecord {
  providerId: string;
  modelId: string;
  route: RouteKind;
  workload: WorkloadClass;
  networkProfileId: string;
  interfaceClass: string;
  ttftMs: number | null;
  totalMs: number;
  chunkCount: number;
  maxGapMs: number | null;
  terminationReason: StreamObservation['reason'];
  sampleClass: string | null;
  streamIdleMs: number;
  streamIdleSource: DeadlineDecision['source'];
  firstUsefulBudgetMs: number;
  /** Wait past streamIdleMs that a live transport bought (#680). 0 when none. */
  heldPastStallMs: number;
}

export interface PerformanceHooks {
  /** Pass straight into raceStreamWithDeadline. */
  observe?: StreamObserver;
  /**
   * The stall guard to use. Equals LIVE_INTER_TOKEN_STALL_MS unless the
   * adaptiveStreamIdle flag is on AND there is enough evidence to move it.
   */
  interTokenStallMs: number;
  /** The stall decision, for diagnostics. */
  streamIdle: DeadlineDecision;
}

/**
 * Build the hooks for one turn.
 *
 * Called once, just before `raceStreamWithDeadline`, with the same `hasImages`
 * the call site already used to pick its deadline — passing a different value
 * here than there would file a vision turn's evidence under the text route.
 */
export function performanceHooks(opts: PerformanceHookOptions): PerformanceHooks {
  const shipped: PerformanceHooks = {
    observe: undefined,
    interTokenStallMs: LIVE_INTER_TOKEN_STALL_MS,
    streamIdle: {
      valueMs: LIVE_INTER_TOKEN_STALL_MS,
      source: 'shipped_prior',
      rawMs: null,
      sampleCount: 0,
      confidence: 'none',
    },
  };

  if (!opts.llmHelper || typeof opts.llmHelper.performanceIdentity !== 'function') return shipped;
  if (!flagOn('providerPerformanceProfile')) return shipped;

  let identity: { providerId: string; modelId: string; route: RouteKind; isOllama?: boolean; userRunAi?: string };
  try {
    identity = opts.llmHelper.performanceIdentity(opts.hasImages);
  } catch {
    return shipped;
  }

  const signals = getRuntimeSignals();
  const store = getProviderPerformanceStore();
  const network = signals.network();
  const profile = store.lookup(identity.providerId, identity.modelId, network.id);
  const workload = classifyWorkload(opts.inputTokens, opts.hasImages);

  // lookup() falls back to another model of the same provider. How smoothly that one streams says nothing about how long
  // this one pauses, so only the model's own answers may shorten its guard (2026-12-24).
  const streamIdle = streamIdleTimeoutMs(identity.route, profile?.modelId === identity.modelId ? profile : null);
  // The flag gates the ACT, not the MEASUREMENT. With adaptiveStreamIdle off we
  // still compute the decision (so diagnostics can show what it would have
  // been) and still hand the driver the shipped constant.
  const effectiveStallMs = flagOn('adaptiveStreamIdle') ? streamIdle.valueMs : LIVE_INTER_TOKEN_STALL_MS;

  const sessionKey = `${identity.providerId}|${identity.modelId}`;
  const coldStart = !seenThisSession.has(sessionKey);
  seenThisSession.add(sessionKey);
  const startedAt = Date.now();
  // The generation is taken when the stream OPENS, not when it ends: a user who
  // hits "reset" mid-meeting means "forget what you knew", and a turn already in
  // flight would otherwise resurrect one row after the wipe.
  const generation = store.currentGeneration();

  // Seed capability facts from the registries that already own them. READ-ONLY
  // and never inferred from anything measured — a slow provider is a
  // performance fact, an image-refusing model is a capability fact, and this
  // feature exists partly because conflating them shows a user
  // "your model does not support vision" when their network was simply bad.
  if (!capabilitiesSeeded.has(sessionKey)) {
    capabilitiesSeeded.add(sessionKey);
    try {
      store.setCapabilities(
        identity.providerId,
        identity.modelId,
        network.id,
        readCapabilityFacts(identity.modelId, identity.isOllama === true),
      );
    } catch { /* capability seeding must never break a turn */ }
  }

  // "Did the user cancel?" as of the moment the turn ENDED. Read after the
  // race's onCleanup it was always yes: manual chat's cleanup aborts its own
  // controller on every ending and Auto Answer's on every deadline, so every
  // manual answer — and every timeout everywhere — was filed as a user cancel,
  // and the profile learned nothing from either. The race snapshots this just
  // before cleanup (StreamObserver.beforeCleanup); a caller driving observe
  // directly still gets a live read.
  let cancelledAtEnd: boolean | undefined;
  const readCancelled = () => { try { return opts.isUserCancelled?.() === true; } catch { return false; } };
  const observe: StreamObserver = (observation: StreamObservation) => {
    // Filed under the model that ANSWERED. With Fast Response Mode that is only
    // known after the turn ran: a pick that failed hands the turn to a fallback
    // (a clean sample for neither — the pick's failure is filed on its own), and
    // a screenshot a privacy setting dropped makes a text turn.
    let answered: { identity: typeof identity; hasImages: boolean } | null = { identity, hasImages: opts.hasImages };
    const source = opts.llmHelper;
    if (typeof source?.answeredIdentity === 'function') {
      try { answered = source.answeredIdentity(opts.hasImages); } catch { /* the start identity stands */ }
    }
    let sample: ReturnType<typeof recordStreamObservation> = null;
    if (answered) {
      const answeredKey = `${answered.identity.providerId}|${answered.identity.modelId}`;
      const answeredCold = answeredKey === sessionKey ? coldStart : !seenThisSession.has(answeredKey);
      seenThisSession.add(answeredKey);
      const turn: TurnIdentity = {
        providerId: answered.identity.providerId,
        modelId: answered.identity.modelId,
        route: answered.identity.route,
        inputTokens: opts.inputTokens,
        outputTokens: opts.outputTokens ?? 0,
        hasImages: answered.hasImages,
        startedAt,
        coldStart: answeredCold,
        userCancelled: cancelledAtEnd ?? readCancelled(),
      };
      sample = recordStreamObservation(observation, turn, {
        store,
        signals,
        networkProfileId: network.id,
        generation,
      });
    }

    if (sample) emitTelemetry(sample, network.interfaceClass, answered?.identity.userRunAi);

    // The shortened guard cut this answer off. A cut pause is never recorded as a gap (see recorder.ts), so the evidence
    // that shortened the guard could not correct itself: every later answer with such a pause lost its end as well.
    // Back to the full wait until the model has streamed smoothly again (2026-12-24).
    if (observation.reason === 'stall_timeout' && effectiveStallMs < LIVE_INTER_TOKEN_STALL_MS
        && !signals.contaminatedSince(startedAt)) {
      store.forgetGaps(identity.providerId, identity.modelId);
    }

    try {
      const shown = answered?.identity ?? identity;
      opts.onDiagnostics?.({
        providerId: shown.providerId,
        modelId: shown.modelId,
        route: shown.route,
        workload: answered ? classifyWorkload(opts.inputTokens, answered.hasImages) : workload,
        networkProfileId: network.id,
        interfaceClass: network.interfaceClass,
        ttftMs: observation.ttftMs,
        totalMs: observation.totalMs,
        chunkCount: observation.chunkCount,
        maxGapMs: sample?.maxGapMs ?? null,
        terminationReason: observation.reason,
        sampleClass: sample?.sampleClass ?? null,
        streamIdleMs: effectiveStallMs,
        streamIdleSource: streamIdle.source,
        firstUsefulBudgetMs: observation.firstUsefulBudgetMs,
        heldPastStallMs: observation.heldPastStallMs ?? 0,
      });
    } catch { /* diagnostics must never break a turn */ }
  };

  observe.beforeCleanup = () => { cancelledAtEnd = readCancelled(); };
  return { observe, interTokenStallMs: effectiveStallMs, streamIdle };
}

/**
 * Emit through the telemetry service that already exists.
 *
 * `interfaceClass` and NOT the network id — a per-network identifier leaving the
 * device would be a location beacon, which is the one thing Phase 24 names
 * outright. The class ('wifi' | 'ethernet' | …) is enough to tell a hotspot from
 * fibre in aggregate and identifies nobody.
 */
function emitTelemetry(sample: Parameters<typeof telemetryFor>[0], interfaceClass: string, userRun?: string): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { telemetryService } = require('../../services/telemetry/TelemetryService');
    const event = telemetryFor(sample, userRun);
    if (!event) return;
    const { name, properties } = event;
    telemetryService.record(name, { ...properties, interface_class: interfaceClass });
  } catch { /* telemetry is best-effort by contract */ }
}

/**
 * An observer for a stream that is NOT the answer the user is waiting on.
 *
 * Repairs, verbatim regenerations and verification passes. They reach NO
 * profile — see `recordSecondaryStream`'s comment for the three reasons (a
 * truncated replay lands in the wrong workload bucket; a warm-connection TTFT
 * drags the median down; a deliberately-short budget makes a timeout meaningless
 * as a health signal).
 *
 * They are still worth watching. This codebase has already shipped a defect
 * where "a repair window that expires before a slow gateway's first token is a
 * repair that can never land" — and the symptom was silence: the user simply
 * never saw their answer improve. A tally makes that visible without letting it
 * near a deadline.
 *
 * Returns `undefined` when the profile is off, so a call site can spread it
 * unconditionally.
 */
export function secondaryStreamObserver(
  kind: SecondaryStreamKind,
): ((observation: StreamObservation) => void) | undefined {
  if (!flagOn('providerPerformanceProfile')) return undefined;
  return (observation) => {
    try {
      const tally = recordSecondaryStream(kind, observation);
      if (observation.reason === 'first_useful_timeout' || observation.reason === 'stall_timeout') {
        console.log('[Perf] secondary stream did not land', {
          kind,
          reason: observation.reason,
          budgetMs: observation.firstUsefulBudgetMs,
          ttftMs: observation.ttftMs,
          // The ratio a reader actually needs: a repair whose budget sits below
          // the first token this provider has been seen to produce can never
          // succeed, and that is a sizing bug, not a provider fault.
          maxObservedTtftMs: tally.maxObservedTtftMs,
          landed: `${tally.completed}/${tally.attempts}`,
        });
      }
    } catch { /* observation must never break a repair */ }
  };
}

/**
 * The first-token ceiling for this turn, with evidence applied where allowed.
 *
 * Takes the value the SHIPPED route table already produced and returns it
 * unchanged unless `adaptiveTtft` is on and the route is one the table marks
 * adaptive. Written this way round on purpose: the call site keeps calling
 * `totalHardTimeoutMs`/`firstUsefulDeadlineMs` exactly as it does now, and this
 * is a post-filter — so deleting the call restores today's behaviour with no
 * other edit, which is the rollback story Phase 29 asks for.
 */
export function applyAdaptiveTtft(
  shippedMs: number,
  opts: { llmHelper: PerformanceIdentitySource | null | undefined; hasImages: boolean; inputTokens: number },
): number {
  try {
    if (!opts.llmHelper || typeof opts.llmHelper.performanceIdentity !== 'function') return shippedMs;
    if (!flagOn('providerPerformanceProfile') || !flagOn('adaptiveTtft')) return shippedMs;
    const identity = opts.llmHelper.performanceIdentity(opts.hasImages);
    const network = getRuntimeSignals().network();
    const profile = getProviderPerformanceStore().lookup(identity.providerId, identity.modelId, network.id);
    return adaptiveTtftCeilingMs(
      { route: identity.route, workload: classifyWorkload(opts.inputTokens, opts.hasImages), shippedMs },
      profile,
    ).valueMs;
  } catch {
    return shippedMs;
  }
}


/**
 * "This workload is likely to be too slow for what the user is doing."
 *
 * Phase 18's ask, and the shape it asks for: the profile RAISES a signal and
 * the mechanisms Natively already has respond. It does not itself reduce
 * context, compress an image or summarise anything — inventing a new context
 * manager beside the existing one is exactly what Phase 18 rules out.
 *
 * What it returns is a recommendation an existing call site can act on, plus
 * the numbers that justify it so a log line can explain the decision.
 *
 * DELIBERATELY ADVISORY. Nothing here shortens a deadline. The distinction
 * Phase 12 draws is that a 30-second answer on a live meeting turn will very
 * likely SUCCEED and still be useless — so the correct response is to send less,
 * not to give up sooner. Giving up sooner would just convert a slow answer into
 * no answer.
 */
export interface SlowWorkloadAdvice {
  tooSlow: true;
  predictedMs: number;
  budgetMs: number;
  urgency: Urgency;
  workload: WorkloadClass;
  /**
   * What an existing mechanism could do about it, most-preferred first.
   *
   * `reduce_context` maps to truncateTranscriptToFit / the retrieval budget,
   * both of which already exist. `compress_image` maps to the screenshot
   * pipeline's existing resize. `defer` means "this is not a live-answerable
   * request" — the honest recommendation when the input is simply too big for
   * the provider to answer inside the moment.
   */
  suggestions: Array<'reduce_context' | 'compress_image' | 'defer'>;
}

/**
 * Ask the profile whether this turn is going to be too slow to be useful.
 *
 * Returns null when we cannot tell (no profile, no measured generation rate) or
 * when there is nothing to worry about — so a caller can treat any non-null
 * result as actionable rather than having to inspect a boolean.
 */
export function slowWorkloadAdvice(opts: {
  llmHelper: PerformanceIdentitySource | null | undefined;
  hasImages: boolean;
  inputTokens: number;
  /** Natively's own `streamRoute` value — 'wta_live' | 'manual_chat_stream' | … */
  streamRoute?: string | null;
  /** How long an answer of this shape usually is. Callers pass their own norm. */
  expectedOutputTokens?: number;
}): SlowWorkloadAdvice | null {
  try {
    if (!opts.llmHelper || typeof opts.llmHelper.performanceIdentity !== 'function') return null;
    if (!flagOn('providerPerformanceProfile')) return null;
    const identity = opts.llmHelper.performanceIdentity(opts.hasImages);
    const network = getRuntimeSignals().network();
    const profile = getProviderPerformanceStore().lookup(identity.providerId, identity.modelId, network.id);
    const workload = classifyWorkload(opts.inputTokens, opts.hasImages);
    const urgency = urgencyForStreamRoute(opts.streamRoute);
    const verdict = workloadTooSlowFor({
      profile,
      workload,
      urgency,
      // 400 tokens is a spoken live answer's rough size — the measured p100 in
      // liveDeadlines' own capture was 2530 chars across 19 real answers, and
      // 400 tokens is about that. Callers with a better norm pass it.
      expectedOutputTokens: opts.expectedOutputTokens ?? 400,
    });
    if (!verdict) return null;

    const suggestions: SlowWorkloadAdvice['suggestions'] = [];
    if (opts.hasImages) suggestions.push('compress_image');
    if (workload === 'large' || workload === 'medium') suggestions.push('reduce_context');
    if (suggestions.length === 0) suggestions.push('defer');
    return {
      tooSlow: true,
      predictedMs: verdict.predictedMs,
      budgetMs: verdict.budgetMs,
      urgency,
      workload,
      suggestions,
    };
  } catch {
    return null;
  }
}


/**
 * The image-optimisation profile a vision turn should use, given how slow this
 * provider is measured to be.
 *
 * PHASE 18, USING A MECHANISM THAT ALREADY EXISTS. `ImageOptimizer` already
 * ships four presets — fast/balanced/technical/best, differing in long edge and
 * JPEG quality — and every vision call site already passes one. So the profile
 * does not compress anything itself; it answers "which of the presets you
 * already have should this turn use", which is exactly the shape Phase 18 asks
 * for ("Do not invent an entirely new context management system").
 *
 * The trade is honest and worth stating. `fast` is 1024px @ q78 against
 * `balanced`'s 1280px @ q85 — a real quality reduction, and on a screenshot of
 * dense code it can cost legibility, which is why `technical` exists at 1536px.
 * So this only ever fires when the profile predicts the turn will BLOW ITS
 * URGENCY BUDGET, and never on the `technical` preset: a coding screenshot that
 * arrives fast and unreadable has not been improved.
 *
 * Returns the caller's own choice unchanged in every other case, so a call site
 * can wrap its existing argument with no branch.
 */
export function imageProfileForTurn(
  requested: 'fast' | 'balanced' | 'technical' | 'best',
  opts: {
    llmHelper: PerformanceIdentitySource | null | undefined;
    inputTokens: number;
    streamRoute?: string | null;
    /**
     * The turn is a coding session, so its screenshot is code whatever preset
     * the call site requested. Every call site used to request 'balanced', so
     * the `technical` exemption below never applied to anything and a code
     * screenshot could drop to 1024px — the opposite of the switch's promise.
     */
    isCode?: boolean;
  },
): 'fast' | 'balanced' | 'technical' | 'best' {
  try {
    // A screenshot of code is sent BECAUSE the text has to be readable. Trading
    // its legibility for latency answers a different question than the user
    // asked, so this preset is never downgraded.
    // Its OWN flag, and the only one in this feature that defaults OFF among the
    // adaptive set. Every other adaptive consumer is bounded so that ON can only
    // be safer or equal — the stall guard can never wait longer than today, the
    // TTFT and connect filters may only widen. This one is different in kind: it
    // visibly DEGRADES output (1280px@q85 -> 1024px@q78), which is a trade, not
    // a strict improvement. A user seeing blurrier screenshots deserves a switch.
    if (!flagOn('adaptiveImageQuality')) return requested;
    if (requested === 'technical' || opts.isCode === true) return requested;
    if (requested === 'fast') return requested;
    const advice = slowWorkloadAdvice({
      llmHelper: opts.llmHelper,
      hasImages: true,
      inputTokens: opts.inputTokens,
      // Defaults to INTERACTIVE, not to slowWorkloadAdvice's own `background`
      // default. An image turn is user-facing by definition — nothing sends a
      // screenshot to a background job — so inheriting the unbounded background
      // budget would make this function silently never fire for any caller that
      // omitted the route, which is a footgun rather than a safe default. The
      // consequence of being wrong in this direction is a lower-quality image,
      // not a failed turn.
      streamRoute: opts.streamRoute ?? 'manual_chat_stream',
    });
    if (!advice || !advice.suggestions.includes('compress_image')) return requested;
    console.log('[Perf] downgrading image profile to fit the urgency budget', {
      from: requested, to: 'fast', predictedMs: advice.predictedMs, budgetMs: advice.budgetMs,
    });
    return 'fast';
  } catch {
    return requested;
  }
}


/**
 * Record one CONNECT observation (request start → response headers).
 *
 * Called from the one provider path that exposes the phase. Every other adapter
 * hands us a generator and nothing about the socket underneath it, so this is
 * deliberately narrow rather than a fiction spread across all of them — a
 * connect number derived from "time to first yielded token" would be TTFT
 * wearing a different label.
 */
export function recordConnectLatency(opts: {
  llmHelper: PerformanceIdentitySource | null | undefined;
  ms: number;
}): void {
  try {
    if (!opts.llmHelper || typeof opts.llmHelper.performanceIdentity !== 'function') return;
    if (!flagOn('providerPerformanceProfile')) return;
    if (!Number.isFinite(opts.ms) || opts.ms < 0) return;
    const identity = opts.llmHelper.performanceIdentity(false);
    const network = getRuntimeSignals().network();
    const store = getProviderPerformanceStore();
    store.recordConnect(
      identity.providerId, identity.modelId, network.id, identity.route, opts.ms,
      // The wipe generation is read at the moment of writing rather than when
      // the request opened. A connect sample is produced at response-headers
      // time, which is the same instant this runs — there is no window between
      // "opened" and "recorded" for a reset to land in, unlike a stream whose
      // observation arrives seconds after it started.
      store.currentGeneration(),
    );
  } catch { /* measurement must never break a request */ }
}

/**
 * The connect timeout for this turn — the caller's shipped value, widened when
 * this network has been measured to need it.
 *
 * Post-filter, same shape as {@link applyAdaptiveTtft}: deleting the call
 * restores today's behaviour with no other edit.
 */
export function applyAdaptiveConnectTimeout(
  shippedMs: number,
  opts: { llmHelper: PerformanceIdentitySource | null | undefined },
): number {
  try {
    if (!opts.llmHelper || typeof opts.llmHelper.performanceIdentity !== 'function') return shippedMs;
    // Its OWN flag. Gating this on `adaptiveTtft` coupled two unrelated
    // decisions: turning off "the first-token ceiling may move" silently also
    // turned off connect widening, with no way to disable one without the
    // other, and neither flag's documentation said so.
    if (!flagOn('providerPerformanceProfile') || !flagOn('adaptiveConnectTimeout')) return shippedMs;
    const identity = opts.llmHelper.performanceIdentity(false);
    const network = getRuntimeSignals().network();
    // connectEvidence, NOT lookup: connect is a property of THIS network, and
    // the ladder would serve a sibling network's handshake time. It also does
    // not gate on sampleCount (which counts latency samples), so the widening
    // works on a fresh identity instead of waiting for an unrelated turn.
    const profile = getProviderPerformanceStore()
      .connectEvidence(identity.providerId, identity.modelId, network.id);
    return connectTimeoutMs(profile, shippedMs).valueMs;
  } catch {
    return shippedMs;
  }
}
