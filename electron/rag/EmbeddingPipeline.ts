// electron/rag/EmbeddingPipeline.ts
// Post-meeting embedding generation with queue-based retry logic
// Uses pluggable IEmbeddingProvider (Gemini, OpenAI, or Ollama)
// On provider exhaustion, automatically falls back to LocalEmbeddingProvider (on-device).

import Database from 'better-sqlite3';
import { describeProbeError } from './providers/probeError';
import { VectorStore } from './VectorStore';

import { EmbeddingProviderResolver, AppAPIConfig } from './EmbeddingProviderResolver';
import { embeddingConfigChanged } from './embeddingConfigIdentity';
import { describeEmbeddingProvider, type EmbeddingProviderDescription } from './embeddingStatus';
import { IEmbeddingProvider } from './providers/IEmbeddingProvider';
import { LocalEmbeddingProvider } from './providers/LocalEmbeddingProvider';
import { sendToFit } from './providers/inputTooLong';
import { isWrittenWithoutSpaces, spokenWords } from '../utils/spokenWords';

const MAX_RETRIES = 3;
const RETRY_DELAY_BASE_MS = 2000;
/**
 * Pieces of a meeting sent to a hosted provider in one request. One request for
 * each took 37 s for an hour's meeting, and a meeting of three hours used up the
 * 120 requests a minute that a Natively key has for everything, live answers
 * included (2026-12-25).
 */
const MEETING_BATCH = 32;
/** How often in a row the queue waits as long as a provider asks before that counts as a failure. */
const MAX_ASKED_WAITS = 20;
/** A longer wait than this is a used-up allowance, not a rate limit. */
const LONGEST_ASKED_WAIT_MS = 120_000;
// BUG-5: Maximum time to wait for a single embed() call.
// A frozen API (network partition / provider hang) would otherwise lock isProcessing=true
// forever, silently stalling the entire pipeline until app restart.
// 30s is generous for large chunks on slow connections (typical: 200-800ms).
const EMBED_TIMEOUT_MS = 30_000;
// A QUERY embedding sits on the live answer path (2026-09-07): a hosted
// embedder that stalled for 12.5s held the whole turn, and the caller's
// lexical fallback never fired because the call eventually succeeded. Ingest
// keeps the 30s budget; a query gets 3s and then lexical retrieval answers.
const QUERY_EMBED_TIMEOUT_MS = 3_000;
/** How long an identical query's vector is reused (see queryEmbedMemo). */
const QUERY_EMBED_MEMO_TTL_MS = 5_000;
const QUERY_EMBED_MEMO_MAX = 64;
/**
 * Warmed query vectors (2026-09-27). Auto Answer embeds the interviewer's
 * would-be question the moment the voice detector hears them stop, while the
 * final transcript is still ~0.7 s away; the answer's own query embed then
 * reuses that vector when its text is the same utterance. Live, the hosted
 * query embed was ~450-650 ms of every answer's assembly. See warmQueryEmbedding.
 */
const WARM_QUERY_TTL_MS = 20_000;
const WARM_QUERY_MAX = 4;
/** A warm call's own retry budget: it is speculative, so it never retries long. */
const WARM_QUERY_BUDGET_MS = 1_500;

function queryWords(text: string): string[] {
    const lower = text.toLowerCase();
    // A Japanese or Chinese question is one run without spaces, and was always "too short to judge".
    if (isWrittenWithoutSpaces(lower)) return spokenWords(lower);
    return lower.replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);
}

/**
 * Whether `query` is the utterance `warm` was taken from: the interim lags the
 * final by about a word (and its last word may be clipped), and the question
 * loses its filler words ("um", "uh") before retrieval. Near-identical text
 * embeds to a near-identical vector; anything more than a few words apart
 * must be embedded on its own.
 */
export function isNearQueryText(warm: string, query: string): boolean {
    const w = queryWords(warm);
    const q = queryWords(query);
    if (w.length < 4 || q.length < 4) return false;
    if (Math.abs(q.length - w.length) > 3) return false;
    const contained = (needle: string[], hay: string[], text: string) => {
        const have = new Set(hay);
        const lower = text.toLowerCase();
        // Without spaces, a clipped last word also changes where the words before it are cut.
        return needle.filter((t) => have.has(t) || (isWrittenWithoutSpaces(t) && lower.includes(t))).length / needle.length;
    };
    // The warm text's last word is where an interim is clipped ("…with Z").
    const head = w.length > 1 ? w.slice(0, -1) : w;
    return contained(head, q, query) >= 0.9 && contained(q, w, warm) >= 0.8;
}

// ── T13 / RC12: query-path hysteresis (2026-08-28) ──────────────────────────
//
// THE DAMAGE. A single Gemini 429 or timeout on the QUERY path used to fall
// straight through to MiniLM and PROMOTE it. Promotion changes the active
// embedding space to `local:…:384`, which makes every persisted Gemini vector
// in the corpus unusable at a stroke: ~90 chunks must be re-embedded
// ephemerally inside one timeout, and on partial failure the remainder degrade
// to FTS-only. One transient blip therefore costs the whole session its
// semantic arm — and `text-embedding-004` returning 404 mid-investigation is a
// live demonstration of how ordinary that blip is.
//
// The startup probe already solved this shape (EmbeddingProviderResolver:
// CLOUD_PROBE_ATTEMPTS/BACKOFF, whose docblock describes this exact thrash).
// This applies the same discipline to the query path, which never had it.
//
// The ordering is the point: retry the PRIMARY in place first, and only after
// sustained failure consider a fallback that costs the session its space.
const QUERY_RETRY_ATTEMPTS = 2;
const QUERY_RETRY_BACKOFF_MS = [1_000, 3_000];
/** Jitter so N concurrent turns do not retry in lockstep against a rate limit. */
const QUERY_RETRY_JITTER_MS = 250;

// ── Budgeted (live-turn) retry (2026-09-30) ─────────────────────────────────
//
// The budget guard used to be `elapsed + backoff + QUERY_EMBED_TIMEOUT_MS >
// budget`. The V3 plan's budget is 1200 ms and the fixed attempt timeout 3000 ms,
// so the guard could never pass: a live query embed was NEVER retried, and one
// transient 429/5xx/reset sent the turn to lexical-only retrieval. Now:
//   • a retry whose normal backoff plus full timeout fits is taken exactly as
//     before (a generous budget keeps the whole ladder; unbudgeted is unchanged);
//   • otherwise the FIRST failure may still get one SHORT retry: a short backoff
//     (a live turn cannot wait 1 s) — a provider's own Retry-After is honoured,
//     never shortened — and a timeout of `budget − elapsed − backoff`, attempted
//     only if that leaves at least BUDGETED_RETRY_MIN_ATTEMPT_MS (a hosted query
//     embed measured ~450–650 ms live), so the embed never outruns the plan.
// This rescues FAST failures only: a first attempt that timed out at 3 s has
// already spent more than a 1.2 s budget and is not retried.
const BUDGETED_RETRY_MAX = 1;
const BUDGETED_RETRY_BACKOFF_MAX_MS = 150;
const BUDGETED_RETRY_JITTER_MS = 100;
const BUDGETED_RETRY_MIN_ATTEMPT_MS = 500;

export type QueryRetryPlan = { retry: true; waitMs: number; timeoutMs: number } | { retry: false; reason: string };

/**
 * Whether (and how) to retry a failed query embed. Pure, so the arithmetic is
 * testable without a provider. `attempt` is the 0-based index of the attempt
 * that just failed; `jitter` is a value in [0, 1).
 */
export function planQueryEmbedRetry(input: {
    attempt: number;
    elapsedMs: number;
    budgetMs?: number;
    retryAfterMs?: number | null;
    backoffBaseMs: number;
    jitter: number;
}): QueryRetryPlan {
    if (input.attempt >= QUERY_RETRY_ATTEMPTS) return { retry: false, reason: 'attempts exhausted' };
    const budget = input.budgetMs;
    if (typeof budget !== 'number' || !Number.isFinite(budget)) {
        const waitMs = (input.retryAfterMs ?? input.backoffBaseMs) + Math.floor(input.jitter * QUERY_RETRY_JITTER_MS);
        return { retry: true, waitMs, timeoutMs: QUERY_EMBED_TIMEOUT_MS };
    }
    const normalWait = (input.retryAfterMs ?? input.backoffBaseMs) + Math.floor(input.jitter * QUERY_RETRY_JITTER_MS);
    if (input.elapsedMs + normalWait + QUERY_EMBED_TIMEOUT_MS <= budget) {
        return { retry: true, waitMs: normalWait, timeoutMs: QUERY_EMBED_TIMEOUT_MS };
    }
    if (input.attempt >= BUDGETED_RETRY_MAX) return { retry: false, reason: `a short in-budget retry is taken at most ${BUDGETED_RETRY_MAX} time` };
    const waitMs = typeof input.retryAfterMs === 'number'
        ? input.retryAfterMs
        : Math.min(input.backoffBaseMs, BUDGETED_RETRY_BACKOFF_MAX_MS) + Math.floor(input.jitter * BUDGETED_RETRY_JITTER_MS);
    const timeoutMs = Math.min(QUERY_EMBED_TIMEOUT_MS, budget - input.elapsedMs - waitMs);
    if (timeoutMs < BUDGETED_RETRY_MIN_ATTEMPT_MS) {
        return { retry: false, reason: `${Math.max(0, Math.round(timeoutMs))}ms would remain of the ${budget}ms budget after ${input.elapsedMs}ms + ${waitMs}ms backoff (< ${BUDGETED_RETRY_MIN_ATTEMPT_MS}ms)` };
    }
    return { retry: true, waitMs, timeoutMs };
}
/**
 * Consecutive HARD failures (primary exhausted its retries) before a mid-session
 * promotion is allowed.
 *
 * Deliberately higher than the startup probe's 3: a promotion here is strictly
 * more expensive than one at startup, because a running session already holds
 * vectors in the primary space that the promotion strands.
 */
const PROMOTE_AFTER_CONSECUTIVE_FAILURES = 5;
/** How long a hard failure counts toward the streak. */
const FAILURE_WINDOW_MS = 5 * 60_000;
/** How often to re-probe the primary after a promotion, so it can be demoted. */
const PRIMARY_REPROBE_INTERVAL_MS = 60_000;
/**
 * First re-probe after a STARTUP demotion (2026-09-11). Deliberately inside
 * RAGManager.AUTO_REINDEX_DEFER_MS (15 s): a launch-time blip that has already
 * cleared restores the pinned space before the deferred re-index would start
 * re-embedding the corpus into the bundled model's space.
 */
export const BOOT_REPROBE_FIRST_DELAY_MS = 5_000;
/**
 * In auto mode, the re-probes a provider gets that could not be reached when the
 * app opened. After them (about ten minutes) the app settles on what it runs on
 * and indexes past meetings with it. It did so at once: opened three seconds
 * before the network was there, it indexed every meeting and file anew on this
 * computer, and sent them all to the provider again at the next start (2026-12-25).
 */
const AUTO_BOOT_REPROBES = 10;

/** `Retry-After` in seconds or as an HTTP date, when the provider sent one. */
function retryAfterMs(err: unknown): number | null {
    const asked = askedWaitMs(err);
    return asked === null ? null : Math.min(asked, 30_000);
}

/** How long the server asks to wait, uncapped. */
function askedWaitMs(err: unknown): number | null {
    const raw = (err as { retryAfter?: unknown; headers?: Record<string, unknown> })?.retryAfter
        ?? (err as { headers?: Record<string, unknown> })?.headers?.['retry-after'];
    if (raw == null) return null;
    const asNumber = Number(raw);
    if (Number.isFinite(asNumber) && asNumber >= 0) return asNumber * 1000;
    const asDate = Date.parse(String(raw));
    return Number.isFinite(asDate) ? Math.max(0, asDate - Date.now()) : null;
}

/** "Too many requests, come back in 40 seconds": the provider works, and nothing is wrong with the text. */
function askedToWaitMs(err: unknown): number | null {
    const asked = (err as { status?: number })?.status === 429 ? askedWaitMs(err) : null;
    return asked === null || asked > LONGEST_ASKED_WAIT_MS ? null : Math.max(asked, 1_000);
}

const isRateLimited = (err: unknown): boolean => {
    const status = (err as { status?: number; statusCode?: number })?.status
        ?? (err as { statusCode?: number })?.statusCode;
    if (status === 429) return true;
    return /\b429\b|rate.?limit|too many requests|quota/i.test(
        err instanceof Error ? err.message : String(err ?? ''));
};

/** The plan's allowance is used up: the same request is refused until it is renewed, so asking again only costs time. */
const allowanceUsedUp = (err: unknown): boolean =>
    (err as { quotaExhausted?: boolean } | null)?.quotaExhausted === true;

interface QueueRow { id: number; meeting_id: string; chunk_id: number | null; retry_count: number }

/**
 * EmbeddingPipeline - Handles post-meeting embedding generation
 * 
 * Design:
 * - NOT real-time: embeddings generated after meeting ends
 * - Queue-based: persists in SQLite for retry on failure
 * - Background processing: doesn't block UI
 * - Provider-agnostic: works with Gemini, OpenAI, or Ollama embeddings
 */
export class EmbeddingPipeline {
    private provider: IEmbeddingProvider | null = null;
    /** Always available on-device fallback (MiniLM). Null only if the bundled model is corrupted. */
    private fallbackProvider: IEmbeddingProvider | null = null;
    /** Set of meeting IDs that have been downgraded to local fallback after primary provider exhaustion. */
    private fallbackMeetings = new Set<string>();
    /** Those given back to the provider once in this session (see scheduleReturn). */
    private returnedMeetings = new Set<string>();
    private returnTimer: ReturnType<typeof setTimeout> | null = null;
    /** A new configuration is being resolved: the queue waits for the provider it brings. */
    private choosingProvider = false;
    private db: Database.Database;
    /** Set at shutdown: the drain loop exits at the next safe point and no new
     *  work is accepted, so no embedding write can race the DB close. */
    private stopped = false;
    private vectorStore: VectorStore;
    private isProcessing = false;
    private initPromise: Promise<void> | null = null;
    /**
     * Bumped by every initialize(). An initialization that finishes after a
     * newer one started is STALE and must not touch the pipeline's state.
     *
     * Without this, overlapping initializations assigned `this.provider` in
     * completion order, not request order: a slow boot-time `auto` resolve
     * (cloud probes retrying a 429) finished after the user's `manual/local`
     * selection and silently replaced it with a cloud provider
     * (docs/local-embedding-benchmark.md §9d).
     */
    private initGeneration = 0;
    /** Tracks the config used in the most recent successful initialize() call to enable idempotency. */
    private _lastConfig: AppAPIConfig | null = null;
    /**
     * The provider name the user PINNED in Settings (manual mode), or '' in auto
     * mode. Kept so the pipeline can answer whether what is actually running is
     * the user's choice or a stand-in for it — see isRunningOnUnpinnedFallback().
     */
    private pinnedProviderName = '';
    /**
     * Called when the app no longer runs on a stand-in (the provider is back, or
     * in auto mode was given up), so the re-index sweep that was deferred can be
     * re-armed. Set by RAGManager, which owns the sweep.
     */
    private onPinnedSpaceRestored: (() => void) | null = null;

    constructor(db: Database.Database, vectorStore: VectorStore) {
        this.db = db;
        this.vectorStore = vectorStore;
    }

    /**
     * Initialize with provider config (picks best available provider).
     * Idempotent when the effective config is unchanged, but reinitializes on
     * removals as well as additions. A removed Settings key must demote the stale
     * provider immediately instead of keeping the old client alive until restart.
     */
    /**
     * Make the next initialize() re-resolve even when its config is unchanged:
     * for a change the config cannot show, such as a local server (Ollama) that
     * has just come up.
     */
    markConfigStale(): void {
        this._lastConfig = null;
    }

    async initialize(config: AppAPIConfig): Promise<void> {
        // Skip only if the effective config is truly unchanged.
        if (this._lastConfig && !this._isConfigChanged(this._lastConfig, config)) {
            console.log('[EmbeddingPipeline] Config unchanged — skipping re-initialization');
            return this.initPromise ?? Promise.resolve();
        }
        this._lastConfig = { ...config };
        // Log only the SHAPE (which keys are present), never the secret values — the
        // config carries API keys and this line would otherwise leak them to logs/crash reports.
        console.log('[EmbeddingPipeline] Initializing with config:', {
            openaiKey: !!config.openaiKey,
            geminiKey: !!config.geminiKey,
            nativelyApiKey: !!config.nativelyApiKey,
            ollamaUrl: config.ollamaUrl || null,
            geminiEmbeddingModel: config.geminiEmbeddingModel || null,
            geminiEmbeddingDims: config.geminiEmbeddingDims || null,
            // The fields that actually DECIDE the provider. Without them the log
            // showed six credential booleans and nothing about the choice, so a
            // config that had silently lost the user's selection looked identical
            // to one that carried it.
            embeddingMode: config.embeddingMode || 'auto',
            embeddingProvider: config.embeddingProvider || null,
        });
        const generation = ++this.initGeneration;
        // Nobody waits for the provider of the choice before this one any more: it
        // came back a minute after the user had picked "On this computer", and the
        // next meeting's text was sent to it (2026-12-25).
        this.stopPrimaryReprobe();
        this.queryFailureHistory = [];
        this.fallbackMeetings.clear();
        this.returnedMeetings.clear();
        this.choosingProvider = true;
        this.initPromise = this._doInitialize(config, generation).finally(() => {
            if (generation === this.initGeneration) this.choosingProvider = false;
        });
        return this.initPromise;
    }

    /**
     * Returns true when any provider-selection input changed in either direction.
     * Removals are as important as additions: clearing a Settings-managed key must
     * re-resolve away from that provider rather than keeping the stale instance.
     */
    private _isConfigChanged(prev: AppAPIConfig, next: AppAPIConfig): boolean {
        // Delegated to ONE comparator shared with the config builder. This used
        // to be a hand-maintained field list here, and a field missing from it
        // means changing that setting re-initializes nothing and reports no
        // error — the "I changed it and nothing happened" bug.
        return embeddingConfigChanged(prev, next);
    }

    /**
     * Tear down any local provider this pipeline currently holds.
     *
     * `provider` and `fallbackProvider` are deliberately the SAME object in
     * local-only mode (see _doInitialize), so dedupe by identity — disposing
     * twice is harmless but rejecting the same pending set twice is noise.
     */
    private async disposeLocalProviders(): Promise<void> {
        const seen = new Set<unknown>();
        for (const candidate of [this.provider, this.fallbackProvider]) {
            if (!(candidate instanceof LocalEmbeddingProvider)) continue;
            if (seen.has(candidate)) continue;
            seen.add(candidate);
            try {
                await candidate.dispose('replaced by a new embedding configuration');
            } catch {
                /* a failed teardown must not block re-initialization */
            }
        }
    }

    /**
     * Provider resolution, behind an instance method so tests can control its
     * timing. The resolver is inlined into this bundle, so it cannot be
     * replaced from outside.
     */
    private resolveEmbeddingProvider(config: AppAPIConfig) {
        return EmbeddingProviderResolver.resolveWithDemotion(config);
    }

    /** Dispose a provider a stale initialization resolved but never installed. */
    private async discardStaleProvider(provider: IEmbeddingProvider | null | undefined): Promise<void> {
        if (!(provider instanceof LocalEmbeddingProvider)) return;
        if (provider === this.provider || provider === this.fallbackProvider) return;
        try {
            await provider.dispose('superseded by a newer embedding configuration');
        } catch {
            /* best effort: the instance is unreachable either way */
        }
    }

    private async _doInitialize(config: AppAPIConfig, generation: number): Promise<void> {
        const isStale = () => generation !== this.initGeneration;
        // Record the pin BEFORE resolution, so the "is this what the user asked
        // for?" question is answerable no matter which way resolution goes —
        // including the case where the pinned provider produced no candidate at
        // all and the resolver never reported a demotion.
        this.pinnedProviderName = config.embeddingMode === 'manual'
            ? (config.embeddingProvider || '').trim()
            : '';
        // Construct the local fallback up front, but do NOT call isAvailable() here.
        // LocalEmbeddingProvider construction is cheap (paths + static dimensions/space);
        // isAvailable() loads the MiniLM ONNX model via transformers.js and can stall
        // the Electron main process during first paint. The provider loads lazily on
        // first real fallback/query use through embed()/embedQuery().
        // Release whatever the previous initialization left behind BEFORE
        // replacing it. _doInitialize runs again on every embedding config
        // change, and the outgoing instances may each be holding a worker with
        // the MiniLM ONNX model resident; overwriting the field alone left them
        // running, unreachable, for the rest of the session.
        await this.disposeLocalProviders();
        // A newer initialize() started while this one waited. It owns the
        // fallback slot now; creating one here would leak a worker.
        if (isStale()) return;

        this.fallbackProvider = new LocalEmbeddingProvider();
        console.log(`[EmbeddingPipeline] Local fallback provider registered for lazy load (${this.fallbackProvider.dimensions}d)`);

        // Resolve primary provider before touching the local model. If the primary is
        // local, the resolver's instance becomes both primary and fallback so the model
        // is loaded at most once in local-only mode.
        try {
            const resolution = await this.resolveEmbeddingProvider(config);
            if (isStale()) {
                console.log(`[EmbeddingPipeline] Discarding a superseded initialization's result (${resolution.provider.name}); a newer configuration was requested while it resolved.`);
                await this.discardStaleProvider(resolution.provider);
                return;
            }
            this.provider = resolution.provider;
            console.log(`[EmbeddingPipeline] Ready with provider: ${this.provider.name} (${this.provider.dimensions}d)`);
            if (resolution.demotedPinned) {
                // A startup demotion is NOT permanent for the session: the
                // pinned provider is asked again shortly, then every minute,
                // and its space is restored the moment it answers — the same
                // recovery a mid-session promotion already had.
                const pinned = resolution.demotedPinned;
                console.warn(
                    `[EmbeddingPipeline] ${pinned.name} failed its startup probe (transient); running on ${this.provider.name} `
                    + `and re-probing it (first in ${BOOT_REPROBE_FIRST_DELAY_MS / 1000}s) so the ${pinned.space} space comes back without a restart.`
                );
                this.schedulePrimaryReprobe(pinned);
                this.reprobesLeft = this.pinnedProviderName ? null : AUTO_BOOT_REPROBES;
                this.firstReprobeTimer = setTimeout(() => { void this.reprobePrimaryOnce(pinned); }, BOOT_REPROBE_FIRST_DELAY_MS);
                (this.firstReprobeTimer as unknown as { unref?: () => void }).unref?.();
            }

            // If the primary IS local, point fallbackProvider at the same instance to avoid
            // loading the model twice.
            if (this.provider instanceof LocalEmbeddingProvider) {
                this.fallbackProvider = this.provider;
            }

            // Check for previous embedding-SPACE mismatches.
            // Trigger off the count of incompatible meetings (not just lastSpace !=
            // activeSpace) so a crash mid-reindex — where last_embedding_space may
            // already equal the active space but rows still hold the old space —
            // is still detected and resumed.
            const activeSpace = this.provider.space;
            const stateRow = this.db.prepare("SELECT value FROM app_state WHERE key = 'last_embedding_space'").get() as any;
            const lastSpace = stateRow?.value;

            const incompatibleCount = this.vectorStore.getIncompatibleSpaceCount(activeSpace);
            if (incompatibleCount > 0) {
                // RAGManager.scheduleAutoReindex() handles the user-facing notification
                // and the actual re-embedding. Here we only log — emitting a warning IPC
                // too would double-notify.
                // Report the ROW count as the trigger, and say so when the state
                // row already matches. Printing "last: X, active: X" for an
                // equal pair reads as a false positive — it is actually the
                // resume path for a re-index that was interrupted after the
                // marker was written but before every meeting was re-embedded.
                const resumed = lastSpace === activeSpace;
                console.log(
                    `[EmbeddingPipeline] ${incompatibleCount} meeting(s) still hold vectors from another embedding space; active is ${activeSpace}`
                    + (resumed
                        ? ' (marker already updated — resuming an interrupted re-index).'
                        : ` (previous space: ${lastSpace ?? 'unknown'}).`)
                    + ' Auto-reindex will handle them.'
                );
            }

            // Save active space
            this.db.prepare("INSERT OR REPLACE INTO app_state (key, value) VALUES ('last_embedding_space', ?)").run(activeSpace);

        } catch (err) {
            if (isStale()) {
                console.log('[EmbeddingPipeline] A superseded initialization failed; ignoring it, a newer configuration owns the pipeline.');
                return;
            }
            console.error('[EmbeddingPipeline] Failed to initialize primary provider:', err);
            if (!this.fallbackProvider) {
                console.warn('[EmbeddingPipeline] No embedding provider available — pipeline idle.');
                this.provider = null;
            } else {
                console.warn('[EmbeddingPipeline] Falling back to local-only mode for all meetings.');
                // Promote fallback as the primary so isReady() returns true and queueing works.
                // The local model still loads lazily on the first embed call.
                this.provider = this.fallbackProvider;
                // Persist the fallback provider's space so the next launch does not fire a
                // false-positive incompatible-space warning (e.g. openai space vs local space).
                try {
                    this.db.prepare("INSERT OR REPLACE INTO app_state (key, value) VALUES ('last_embedding_space', ?)").run(this.provider.space);
                } catch (_) { /* non-fatal — DB may not have app_state yet in edge cases */ }
            }
        }

        // New tries for what has run out of them in a meeting without any vector:
        // the provider was down, and there was too little memory for the on-device
        // model. Such a meeting was never found again (2026-12-25). Or the app was
        // closed while the meeting was on its way to that model (-1).
        try {
            this.db.prepare(`
                UPDATE embedding_queue SET retry_count = 0
                WHERE status = 'pending' AND (retry_count >= ? OR retry_count = -1) AND meeting_id IN (SELECT id FROM meetings WHERE embedding_space IS NULL)
            `).run(MAX_RETRIES);
        } catch (err: any) {
            console.warn('[EmbeddingPipeline] Could not renew the tries of unindexed meetings:', err?.message || err);
        }

        // Flush any queue items submitted during the startup race window (i.e. before the
        // provider was ready). processQueue() is idempotent and a no-op if the queue is empty.
        setTimeout(() => {
            this.processQueue().catch(err => {
                console.warn('[EmbeddingPipeline] Post-init queue flush failed (non-fatal):', err.message);
            });
        }, 0);
    }

    /**
     * Check if pipeline is ready to serve an embed() call WITHOUT a slow
     * cold-load first.
     *
     * 2026-07-05 fix: previously this only checked `provider !== null`, which
     * is true the instant _doInitialize() assigns LocalEmbeddingProvider as a
     * fallback — before its ONNX worker has actually loaded the model (that
     * only happens lazily on the first real embed() call, and can take up to
     * 60s cold). Callers using isReady() as a synchronous "is it safe to use
     * this right now" gate (ModeHybridRetriever.isEmbeddingAvailable(), used
     * inside a live per-query retrieval budget) would see `true`, take the
     * hybrid-retrieval branch, then stall for up to 60s on the first query
     * during that narrow startup window.
     * `provider.isLoaded?.()` is optional — cloud HTTP providers (Gemini/
     * OpenAI/Ollama) have no meaningful "warm-up" state (every embed() call
     * is already just a network round-trip), so they simply don't implement
     * it and this defaults to true for them, preserving existing behavior for
     * every provider except the local fallback.
     */
    isReady(): boolean {
        return this.provider !== null && (this.provider.isLoaded?.() ?? true);
    }

    /** Lets the on-device model ask whether a meeting runs: it then stays loaded for longer. */
    setMeetingProbe(meetingRuns: () => boolean): void {
        LocalEmbeddingProvider.meetingRuns = meetingRuns;
    }

    /** A meeting starts: an on-device model that rests comes back now, before the first question. */
    meetingStarts(): void {
        if (this.provider instanceof LocalEmbeddingProvider) this.provider.wake();
    }

    /**
     * Force a lazily-registered provider to actually LOAD, for callers that can
     * afford to block. Returns true when the pipeline is ready afterwards.
     *
     * ── WHY THIS EXISTS (2026-09-21, reproduced live) ───────────────────────
     *
     * The bundled local model is registered lazily: the resolver assigns the
     * provider but the ONNX session is only built on the first real embed(),
     * and `LocalEmbeddingProvider.isLoaded()` reports false until then — by
     * design, so a live QUERY routes to lexical instead of stalling on a 60s
     * model load.
     *
     * `isReady()` and `waitForReady()` disagreed about that state:
     *
     *     isReady()      -> provider !== null && provider.isLoaded()  -> FALSE
     *     waitForReady() -> `if (this.provider) return;`              -> resolves at once
     *
     * So the INDEXING path awaited waitForReady(), got an instant resolve, then
     * failed its own isReady() check and wrote every reference file off as
     * `lexical_only`. Nothing in that path ever performs the embed that would
     * load the model, so the retry path hit the same gate — a deadlock, not a
     * race. Measured on a real app: reindex returned in 13-30ms having embedded
     * 0 of 9 chunks, and the worker never logged a model load.
     *
     * Indexing is a background job where a sub-second load is acceptable;
     * a live query is not. This method is therefore for INDEXING CALLERS ONLY —
     * `isReady()` remains the right check on the query hot path, and nothing
     * here changes it.
     *
     * A provider that does not implement `isLoaded()` (every cloud provider)
     * is already considered loaded and returns immediately WITHOUT a probe, so
     * this never introduces a network call for hosted providers.
     */
    async ensureProviderLoaded(timeoutMs: number = 60_000): Promise<boolean> {
        const provider = this.provider;
        if (!provider) return false;
        if (provider.isLoaded?.() ?? true) return true;

        // Only a provider that explicitly reports "assigned but not loaded"
        // reaches here — today that is the bundled local model alone.
        // isAvailable() is what performs the real load; it resolves false
        // rather than throwing when the asset is missing or the ONNX gate
        // refuses, so an outage still degrades to lexical instead of hanging.
        try {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const loaded = await Promise.race([
                provider.isAvailable(),
                new Promise<boolean>((resolve) => {
                    timer = setTimeout(() => resolve(false), timeoutMs);
                }),
            ]);
            if (timer) clearTimeout(timer);
            // Re-check through isReady() rather than trusting isAvailable():
            // the provider is the authority on whether its model is loaded.
            return loaded === true && this.isReady();
        } catch (e: any) {
            console.warn(`[EmbeddingPipeline] ensureProviderLoaded failed: ${e?.message || e}`);
            return false;
        }
    }

    /**
     * Wait for the pipeline to finish initializing.
     * Safe to call multiple times — resolves immediately if already ready.
     * Throws if initialization failed entirely.
     */
    async waitForReady(timeoutMs: number = 15000): Promise<void> {
        if (this.provider) return; // already ready
        if (this.initPromise) {
            // Race against a timeout so we don't hang forever. Cleared after, so
            // a fast init does not leave the timer running for timeoutMs.
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                await Promise.race([
                    this.initPromise,
                    new Promise<void>((_, reject) => {
                        timer = setTimeout(() => reject(new Error(`Embedding pipeline initialization timed out after ${timeoutMs}ms`)), timeoutMs);
                    }),
                ]);
            } finally {
                if (timer) clearTimeout(timer);
            }
            return;
        }
        throw new Error('Embedding pipeline has not been initialized');
    }

    /**
     * Get the currently active provider name (used for dimension safety checks)
     */
    /**
     * The active provider's upstream per-request batch ceiling, if it has one.
     *
     * Exposed so an indexing caller can size its sub-batches to ONE upstream
     * round trip. Without it a caller picks a batch size blind, the provider
     * silently splits it into N sequential requests, and the caller's single
     * deadline has to cover all N — which is how one 429 discarded a 100-chunk
     * batch instead of the 32 that actually failed.
     */
    getActiveProviderMaxBatch(): number | undefined {
        return this.provider?.maxBatchSize;
    }

    getActiveProviderName(): string | undefined {
        return this.provider?.name;
    }

    /**
     * Full description of the RESOLVED provider for the settings panel.
     *
     * Deliberately reports what is actually running rather than what settings
     * asked for: the two differ whenever a chosen provider was unavailable and
     * the chain fell through, which is precisely the case the user needs to see.
     */
    getActiveProviderDescription(): EmbeddingProviderDescription {
        return describeEmbeddingProvider(this.provider);
    }

    /**
     * Get the active provider's composite embedding-space key
     * (`${name}:${model}:${dims}`), used to gate re-indexing on space identity
     * rather than provider name alone.
     */
    getActiveSpaceKey(): string | undefined {
        return this.provider?.space;
    }

    /** Get the active provider's embedding dimensions (avoids reaching into private state). */
    getActiveDimensions(): number | undefined {
        return this.provider?.dimensions;
    }

    /**
     * True when the user PINNED a provider in Settings and something else is
     * actually running — i.e. the active embedding space is a stand-in, not the
     * space the user asked for.
     *
     * Exists so the re-index sweep can tell "the user changed provider, migrate
     * the corpus" apart from "the pinned provider is missing or down, and this
     * is a temporary stand-in". Both look identical to
     * getIncompatibleSpaceCount(), which compares rows against whatever is
     * active and knows nothing about intent — so a Natively pin whose key had
     * been cleared cleared every 2048-d voyage-4 vector and re-embedded the
     * whole corpus at 384-d MiniLM, then did it again in reverse once the key
     * came back. Measured 2026-09-13 against Evin's live corpus.
     *
     * Two ways to land here, and this covers both:
     *  - TRANSIENT: the pinned provider failed its startup probe (resolver hands
     *    back demotedPinned and the pipeline re-probes it at 5s, then hourly).
     *  - NO CANDIDATE: the pinned provider was never even built — its key is
     *    absent — so the manual filter returned an empty list and the resolver
     *    fell through to the bundled model reporting nothing about the pin.
     */
    isRunningOnUnpinnedFallback(): boolean {
        if (!this.pinnedProviderName) return false;   // auto mode: the chain IS the intent
        const active = this.provider?.name;
        if (!active) return false;                     // nothing resolved yet; nothing to sweep either
        return active !== this.pinnedProviderName;
    }

    /**
     * True while the active provider is a stand-in the app expects to hand back:
     * a pinned provider that is missing or down (isRunningOnUnpinnedFallback),
     * or, in auto mode, one that could not be reached at the start or failed
     * later and is being re-probed (schedulePrimaryReprobe). The second case
     * returns on its own within a minute of the primary answering, and restores
     * the primary's space. And while a new configuration is being resolved: what
     * runs until then may be such a stand-in.
     *
     * isRunningOnUnpinnedFallback() alone reads false in auto mode, so the
     * reference-file indexer took a 429 burst's promotion for a provider change:
     * it deleted each file's hosted vectors, re-embedded it at the stand-in's
     * width, then did it all again in reverse after the demotion. A customer
     * with 30 PDFs watched that cycle for hours (2026-10-29).
     */
    isRunningOnStandIn(): boolean {
        if (this.isRunningOnUnpinnedFallback()) return true;
        return this.provider !== null && Boolean(this.primaryReprobeTimer || this.choosingProvider);
    }

    /**
     * Register the callback that re-arms the deferred re-index sweep once the
     * pinned provider is active again. RAGManager owns the sweep, so the
     * pipeline only signals; it does not schedule.
     */
    setPinnedSpaceRestoredHandler(handler: (() => void) | null): void {
        this.onPinnedSpaceRestored = handler;
    }

    /**
     * Queue a meeting for embedding processing
     * Called when meeting ends
     */
    async queueMeeting(meetingId: string): Promise<void> {
        if (this.stopped) {
            console.log('[EmbeddingPipeline] Stopped — refusing new work during shutdown.');
            return;
        }
        // Get chunks without embeddings
        const chunks = this.vectorStore.getChunksWithoutEmbeddings(meetingId);

        if (chunks.length === 0) {
            console.log(`[EmbeddingPipeline] No chunks to embed for meeting ${meetingId}`);
            return;
        }

        // Queue each chunk.
        // INSERT OR IGNORE prevents duplicate rows if queueMeeting() is called twice
        // for the same meeting (e.g., reprocessMeeting() path).
        const insert = this.db.prepare(`
            INSERT OR IGNORE INTO embedding_queue (meeting_id, chunk_id, status)
            VALUES (?, ?, 'pending')
        `);

        let summaryQueued = false;
        const queueAll = this.db.transaction(() => {
            for (const chunk of chunks) {
                insert.run(meetingId, chunk.id);
            }
            // Also queue the summary (chunk_id = NULL means summary) — when
            // there is one. This used to be unconditional, but indexing starts
            // the moment a meeting ends, before its notes exist: the row found
            // no summary, logged "skipping" and was marked completed, so it was
            // never tried again. The summary is queued by queueSummary() once
            // the notes are saved.
            summaryQueued = this.enqueueSummaryRowIfNeeded(meetingId);
        });

        queueAll();
        
        // NOTE: Provider metadata is written on the first successful embedding
        // for this meeting (inside embedChunk), not here — to avoid marking a
        // meeting as embedded if the queue crashes before any work is done.

        console.log(`[EmbeddingPipeline] Queued ${chunks.length} chunks${summaryQueued ? ' + 1 summary' : ''} for meeting ${meetingId}`);

        // Start processing in background
        this.processQueue().catch(err => {
            console.error('[EmbeddingPipeline] Queue processing error:', err);
        });
    }

    /**
     * Insert the summary queue row for a meeting, if it has a saved summary
     * that still needs embedding and no such row is already waiting. Returns
     * whether a row was inserted. Synchronous; safe inside a transaction.
     *
     * The explicit existence check is needed because UNIQUE(meeting_id,
     * chunk_id) does not dedupe summary rows (chunk_id IS NULL, and NULL !=
     * NULL in SQLite), so INSERT OR IGNORE would stack one per call.
     */
    private enqueueSummaryRowIfNeeded(meetingId: string): boolean {
        const needsEmbedding = this.db.prepare(
            'SELECT 1 FROM chunk_summaries WHERE meeting_id = ? AND embedding IS NULL'
        ).get(meetingId);
        if (!needsEmbedding) return false;
        const waiting = this.db.prepare(
            `SELECT 1 FROM embedding_queue WHERE meeting_id = ? AND chunk_id IS NULL AND status IN ('pending', 'processing')`
        ).get(meetingId);
        if (waiting) return false;
        this.db.prepare(
            `INSERT INTO embedding_queue (meeting_id, chunk_id, status) VALUES (?, NULL, 'pending')`
        ).run(meetingId);
        return true;
    }

    /**
     * Queue a meeting's saved summary for embedding. Called after the notes
     * are saved (and after a regenerate, and by the launch backfill) — the
     * point at which a summary actually exists. The row is inserted even when
     * no provider is ready yet; processQueue() picks it up once one is.
     */
    async queueSummary(meetingId: string): Promise<boolean> {
        if (this.stopped) {
            console.log('[EmbeddingPipeline] Stopped — refusing new work during shutdown.');
            return false;
        }
        const queued = this.enqueueSummaryRowIfNeeded(meetingId);
        if (queued) {
            console.log(`[EmbeddingPipeline] Queued summary for meeting ${meetingId}`);
            this.processQueue().catch(err => {
                console.error('[EmbeddingPipeline] Queue processing error (summary):', err);
            });
        }
        return queued;
    }

    /**
     * Atomically clear a meeting's embeddings AND queue it for re-embedding, in a
     * single transaction. Used by the re-index path so a crash can never leave a
     * meeting with cleared vectors but no queue entry (which would make it an
     * orphan: chunks present, embeddings NULL, space NULL, not enqueued, and
     * NOT picked up by the re-index sweep since that requires embedding IS NOT NULL).
     *
     * After this returns, the meeting either has its old vectors AND queue rows
     * (crash before commit → rolled back, sweep re-detects it) or cleared vectors
     * AND queue rows (crash after commit → queue drains on next launch). No orphan.
     */
    async requeueMeetingForReindex(meetingId: string): Promise<void> {
        if (this.stopped) return;
        // Into the space now in use, also when it once went to the on-device model:
        // it went there again each time, and was never found (2026-12-25).
        this.fallbackMeetings.delete(meetingId);
        const chunks = this.clearAndQueueMeeting(meetingId);
        console.log(`[EmbeddingPipeline] Requeued meeting ${meetingId} for re-index (${chunks} chunks + summary, atomic)`);

        this.processQueue().catch(err => {
            console.error('[EmbeddingPipeline] Queue processing error (reindex):', err);
        });
    }

    /** The one transaction of requeueMeetingForReindex. Returns how many chunks were queued. */
    private clearAndQueueMeeting(meetingId: string): number {
        const chunkIds = this.db
            .prepare('SELECT id FROM chunks WHERE meeting_id = ?')
            .all(meetingId) as { id: number }[];

        const insert = this.db.prepare(`
            INSERT OR IGNORE INTO embedding_queue (meeting_id, chunk_id, status)
            VALUES (?, ?, 'pending')
        `);

        // One transaction: clear vectors + provider/space metadata, then queue
        // ALL chunks (not just NULL-embedding ones) + the summary.
        const tx = this.db.transaction(() => {
            this.vectorStore.clearEmbeddingsForMeeting(meetingId);
            // Purge any prior queue rows for this meeting first. The UNIQUE(meeting_id,
            // chunk_id) constraint does NOT dedupe the summary row (chunk_id IS NULL, and
            // SQLite treats NULL != NULL), so a re-queue would otherwise accumulate
            // duplicate summary rows. Deleting first makes this idempotent for chunks AND
            // the summary, and is safe inside the same transaction as the re-insert.
            this.db.prepare('DELETE FROM embedding_queue WHERE meeting_id = ?').run(meetingId);
            for (const c of chunkIds) insert.run(meetingId, c.id);
            // The summary too, when the meeting has one (its embedding was just
            // cleared above, so "needs embedding" is true for every saved summary).
            this.enqueueSummaryRowIfNeeded(meetingId);
        });
        tx();
        return chunkIds.length;
    }

    /**
     * Process pending embeddings from queue.
     * If an item exhausts MAX_RETRIES with the primary provider, the entire
     * meeting is transparently downgraded to LocalEmbeddingProvider (on-device)
     * and its queue is reset so it re-embeds from scratch at the correct dimensions.
     */
    /**
     * Stop accepting and processing work (lifecycle fix, 2026-08-01). The
     * pipeline's while-loop awaits network calls and backoff delays; between
     * any of those awaits the before-quit handler used to close the shared
     * better-sqlite3 handle, and the resumed loop's next db.prepare() raced a
     * closed — or emergency-closed, uncheckpointed — database. Items in flight
     * stay 'processing' and are recovered on next launch by processQueue's
     * existing stuck-item reset.
     */
    stop(): void {
        this.stopped = true;
        this.stopPrimaryReprobe();
        if (this.returnTimer) clearTimeout(this.returnTimer);
        this.returnTimer = null;
    }

    async processQueue(): Promise<void> {
        if (this.stopped) return;
        if (this.isProcessing) {
            console.log('[EmbeddingPipeline] Already processing queue');
            return;
        }

        if (!this.provider || this.choosingProvider) {
            console.log('[EmbeddingPipeline] No provider yet, skipping queue processing');
            return;
        }

        // Recover items stuck in 'processing' from a previous app crash.
        // These were marked 'processing' before the embed call but never completed.
        // Reset them to 'pending' so this run can pick them up.
        const stuckCount = this.db.prepare(
            `UPDATE embedding_queue SET status = 'pending' WHERE status = 'processing'`
        ).run().changes;
        if (stuckCount > 0) {
            console.warn(`[EmbeddingPipeline] Recovered ${stuckCount} stuck 'processing' items from prior crash.`);
        }

        this.isProcessing = true;

        try {
            // Foreground gate (manual regression 2026-06-12): the drain loop's
            // synchronous better-sqlite3 statements block the main-process event
            // loop. Yield to any in-flight manual/WTA answer between items so a
            // post-meeting embedding backlog can't make live questions lag.
            const { ForegroundGate } = require('../services/ForegroundGate') as typeof import('../services/ForegroundGate');
            let batchFailures = 0;
            let askedWaits = 0;
            // Texts the provider refused by themselves: they wait until the others have been asked for.
            const refused = new Set<number>();
            let refusedInARow = 0;
            while (true) {
                await ForegroundGate.waitUntilIdle();
                if (this.stopped) break;
                // initialize() starts the queue again with the provider it brings.
                if (this.choosingProvider) break;
                // Fetch next pending item. Items marked for local fallback (retry_count = -1)
                // are also eligible, so we use a broad filter.
                //
                // While a stand-in is running, a meeting that is already in the
                // chosen provider's space waits for that provider: the stand-in
                // must neither add its own vectors to it nor clear the ones it has
                // (the rule scheduleAutoReindex follows for the whole corpus).
                // reprobePrimaryOnce starts the queue again when it is back.
                const standInSpace = this.isRunningOnStandIn() ? (this.provider?.space ?? null) : null;
                const next = (again: boolean) => this.db.prepare(`
                    SELECT * FROM embedding_queue
                    WHERE status = 'pending'
                      AND (retry_count < @maxRetries OR retry_count = -1)
                      AND (@standInSpace IS NULL OR retry_count = -1 OR NOT EXISTS (
                          SELECT 1 FROM meetings m
                          WHERE m.id = embedding_queue.meeting_id
                            AND m.embedding_space IS NOT NULL AND m.embedding_space != @standInSpace
                      ))
                      AND id ${again ? '' : 'NOT '}IN (SELECT value FROM json_each(@refused))
                    ORDER BY created_at ASC
                    LIMIT 1
                `).get({ maxRetries: MAX_RETRIES, standInSpace, refused: JSON.stringify([...refused]) }) as any;
                // Tried again before the texts of the next meeting, a refused one of an older meeting made three in a row
                // with them, and that meeting went to the on-device model (2026-12-27).
                const pending = next(false) ?? (refused.size > 0 ? next(true) : undefined);

                if (!pending) {
                    console.log('[EmbeddingPipeline] Queue empty');
                    this.scheduleReturn();
                    break;
                }

                // Determine which provider to use
                const useFallback =
                    pending.retry_count === -1 ||
                    this.fallbackMeetings.has(pending.meeting_id);
                const activeProvider = useFallback ? this.fallbackProvider : this.provider;

                if (!activeProvider) {
                    // Cannot proceed — no provider at all (fallback also unavailable).
                    // Reset item back to 'pending' so it can be retried when keys are configured.
                    // Do NOT mark as 'failed' — that is a terminal state that can't be recovered.
                    this.db.prepare(
                        `UPDATE embedding_queue SET status = 'pending', error_message = 'No provider available' WHERE id = ?`
                    ).run(pending.id);
                    // Break the loop — there is nothing we can do until a provider becomes available.
                    console.warn('[EmbeddingPipeline] No provider available (not even local fallback). Stopping queue processing.');
                    break;
                }

                // One meeting, one space. The provider can change between two
                // items (another one chosen in Settings, or the chosen one back
                // after a stand-in began the meeting), and the meeting carries a
                // single stamp: vectors of a second space under it are never
                // found, and never re-indexed because the stamp looks right. Start
                // the meeting over in the space that is now in use.
                const stamped = (this.db.prepare('SELECT embedding_space AS space FROM meetings WHERE id = ?').get(pending.meeting_id) as { space?: string | null } | undefined)?.space;
                if (stamped && activeProvider.space && stamped !== activeProvider.space) {
                    const chunks = this.clearAndQueueMeeting(pending.meeting_id);
                    console.warn(`[EmbeddingPipeline] Meeting ${pending.meeting_id} was being indexed in ${stamped} and the provider is now ${activeProvider.space}; starting it over (${chunks} chunks).`);
                    continue;
                }

                // Mark as processing
                const pieces: QueueRow[] = [pending, ...(batchFailures < 2 ? this.piecesWith(pending, activeProvider) : [])];
                const take = this.db.prepare(`UPDATE embedding_queue SET status = 'processing' WHERE id = ?`);
                const giveBack = this.db.prepare(`UPDATE embedding_queue SET status = 'pending' WHERE id = ? AND status = 'processing'`);
                for (const { id } of pieces) take.run(id);

                try {
                    if (pieces.length > 1) {
                        await this.embedChunksTogether(pieces, activeProvider);
                        batchFailures = 0;
                        askedWaits = 0;
                        refusedInARow = 0;
                        continue;
                    }
                    if (pending.chunk_id) {
                        await this.embedChunk(pending.chunk_id, activeProvider);
                    } else {
                        await this.embedMeetingSummary(pending.meeting_id, activeProvider);
                    }
                    askedWaits = 0;
                    refusedInARow = 0;

                    // The embed call awaited above may have outlived a shutdown;
                    // never write to a database that may already be closed. The
                    // item stays 'processing' and is recovered next launch.
                    if (this.stopped) break;

                    // Mark as completed
                    this.db.prepare(`
                        UPDATE embedding_queue
                        SET status = 'completed', processed_at = ?
                        WHERE id = ?
                    `).run(new Date().toISOString(), pending.id);

                } catch (error: any) {
                    if (this.stopped) break;
                    for (const { id } of pieces) giveBack.run(id);
                    // Of several only the first counts as failed, and is tried again by
                    // itself: one text the provider refuses cannot hold up the others.
                    if (pieces.length > 1) batchFailures += 1;
                    const asked = useFallback ? null : askedToWaitMs(error);
                    if (asked !== null && askedWaits < MAX_ASKED_WAITS) {
                        askedWaits += 1;
                        console.warn(`[EmbeddingPipeline] ${activeProvider.name} asks to wait (${error.message}); going on in ${Math.round(asked / 1000)}s.`);
                        await this.delay(asked);
                        continue;
                    }
                    const newRetryCount = (pending.retry_count === -1 ? 0 : pending.retry_count) + 1;
                    console.error(
                        `[EmbeddingPipeline] Error processing queue item ${pending.id} ` +
                        `(retry ${newRetryCount}/${MAX_RETRIES}, provider: ${activeProvider.name}):`,
                        error.message
                    );

                    // One text the provider refuses, where it took others of the same meeting: that is not an
                    // outage either. The whole meeting went to the on-device model, was not found, and was
                    // paid for again at every start (2026-12-26). Three in a row and nothing taken: it is not the text.
                    const refusesText = !useFallback && pieces.length === 1 && [400, 413, 422].includes(error?.status);
                    if (refusesText && !refused.has(pending.id)) { refused.add(pending.id); refusedInARow += 1; }
                    if (error?.unusableEmbedding || (refusesText && stamped)) {
                        // The provider answered, with a vector that cannot be
                        // searched (all zeros, or a NaN). It is retried like any
                        // other failure, in case it was a one-off — but it never
                        // moves the whole meeting to the fallback provider: one
                        // chunk the provider cannot embed is not an outage. Out
                        // of retries it is left as every exhausted item is:
                        // pending with retry_count at the limit, which the queue
                        // no longer selects and getQueueStatus counts as failed.
                        this.db.prepare(`
                            UPDATE embedding_queue
                            SET status = 'pending', retry_count = ?, error_message = ?
                            WHERE id = ?
                        `).run(Math.min(newRetryCount, MAX_RETRIES), error.message, pending.id);
                        if (newRetryCount < MAX_RETRIES && !useFallback) {
                            await this.delay(RETRY_DELAY_BASE_MS * Math.pow(2, Math.max(0, pending.retry_count)));
                        }
                    } else if (!useFallback && (newRetryCount >= MAX_RETRIES || error?.permanentAuthFailure || (refusesText && refusedInARow >= 3)) && this.fallbackProvider) {
                        // Primary provider exhausted, or failed with an auth/account error
                        // that cannot self-heal on retry. Downgrade the meeting to local fallback.
                        await this.activateMeetingFallback(pending.meeting_id);
                    } else {
                        // Still have retries remaining — back-off and retry.
                        this.db.prepare(`
                            UPDATE embedding_queue 
                            SET status = 'pending', retry_count = retry_count + 1, error_message = ?
                            WHERE id = ?
                        `).run(error.message, pending.id);

                        // Exponential backoff (skip for fallback items already reset)
                        if (!useFallback) {
                            const delay = RETRY_DELAY_BASE_MS * Math.pow(2, pending.retry_count);
                            await this.delay(delay);
                        }
                    }
                }
            }
        } finally {
            this.isProcessing = false;
        }
    }

    /**
     * Downgrade a meeting to on-device (local) embedding after primary provider exhaustion.
     * 1. Clears all PENDING/PROCESSING embeddings so dimension mismatch cannot occur.
     *    Already-completed items are left alone to avoid redundant re-embedding.
     * 2. Resets non-completed queue items for the meeting back to pending with sentinel retry_count=-1
     *    so processQueue knows to use fallbackProvider unconditionally.
     * 3. Notifies the renderer so the user sees an informative toast.
     */
    private async activateMeetingFallback(meetingId: string): Promise<void> {
        if (!this.fallbackProvider) {
            // Should never happen — guard exists in the caller, but be defensive.
            console.error(`[EmbeddingPipeline] Cannot activate fallback for ${meetingId}: no local fallback provider available.`);
            return;
        }
        // Capture in a local const so TypeScript can narrow the type (class fields can't be narrowed).
        const fallback = this.fallbackProvider;

        console.warn(
            `[EmbeddingPipeline] Primary provider exhausted for meeting ${meetingId}. ` +
            `Activating local fallback (${fallback.name}).`
        );

        // 1. Clear existing (potentially partial) embeddings to prevent dimension clash.
        //    This is safe because we re-embed all chunks from scratch via the fallback.
        this.vectorStore.clearEmbeddingsForMeeting(meetingId);

        // 2. Reset ALL non-failed queue items for this meeting back to pending with
        //    sentinel retry_count=-1. We include previously 'completed' items here
        //    because clearEmbeddingsForMeeting() just wiped their stored BLOBs, so
        //    their 'completed' status is now stale — they MUST be re-embedded.
        //    status='failed' items (retry_count >= MAX_RETRIES) stay failed to avoid
        //    an infinite retry loop.
        this.db.prepare(`
            UPDATE embedding_queue
            SET status = 'pending', retry_count = -1,
                error_message = 'Falling back to local embedding'
            WHERE meeting_id = ?
              AND status != 'failed'
        `).run(meetingId);

        // 3. Track at runtime (avoids a DB read per item in processQueue)
        this.fallbackMeetings.add(meetingId);

        // 4. Notify the renderer
        try {
            const { BrowserWindow } = require('electron');
            BrowserWindow.getAllWindows().forEach((win: any) => {
                if (!win.isDestroyed()) {
                    win.webContents.send('embedding:fallback-activated', {
                        meetingId,
                        fallbackProvider: fallback.name,
                        reason: 'Primary embedding provider failed after max retries'
                    });
                }
            });
        } catch (_) { /* non-fatal */ }
    }

    /**
     * Get embedding for a document chunk (for storage).
     * Routes through embedWithTimeout() so a frozen API cannot stall the live indexer.
     */
    async getEmbedding(text: string): Promise<number[]> {
        const result = await this.getEmbeddingWithFallback(text);
        return result.embedding;
    }

    /**
     * Get a single document embedding with metadata from the provider that actually
     * produced the vector. Callers that persist vectors MUST prefer this over the
     * bare getEmbedding() when they also persist an embedding_space label: a
     * primary→fallback promotion can happen inside this call.
     */
    async getEmbeddingWithFallback(text: string): Promise<{ embedding: number[]; space: string; provider?: string; dimensions?: number }> {
        const active = this.provider;
        if (!active) {
            throw new Error('Embedding provider not initialized');
        }
        try {
            const embedding = await this.embedWithTimeout(active, text, 'live-chunk');
            const space = active.space;
            if (!space) throw new Error('Embedding provider has no active space');
            return { embedding, space, provider: active.name, dimensions: active.dimensions };
        } catch (primaryError) {
            const fallback = this.fallbackProvider;
            if (!fallback || fallback === active) throw primaryError;
            // Same bar as the batch and query paths (T13): only a SUSTAINED
            // outage may change the session's embedding space. This path
            // promoted on ONE failure — a single 429 while a résumé ingested
            // switched the whole app to the on-device model, every reference
            // file read "not indexed" against the new space and re-indexed
            // into it, then flipped back when the reprobe found the primary
            // healthy (a customer watched 30 PDFs cycle indexed → not indexed →
            // indexing for hours, 2026-10-29). Below the streak the caller gets
            // the error: every caller already treats a failed embed as
            // "lexical for now, retried later".
            const hardFailures = this.noteQueryHardFailure('single_embed_hard_failure');
            if (hardFailures < PROMOTE_AFTER_CONSECUTIVE_FAILURES) {
                console.warn(
                    `[EmbeddingPipeline] Single embedding failed via ${active.name}; left unembedded rather than `
                    + `switching spaces (${hardFailures}/${PROMOTE_AFTER_CONSECUTIVE_FAILURES} consecutive failures):`,
                    primaryError instanceof Error ? primaryError.message : primaryError
                );
                throw primaryError;
            }
            console.warn(
                `[EmbeddingPipeline] PROMOTING ${fallback.name} from the single-embed path: ${hardFailures} `
                + `consecutive hard failures on ${active.name}:`,
                primaryError instanceof Error ? primaryError.message : primaryError
            );
            const embedding = await this.embedWithTimeout(fallback, text, 'fallback-live-chunk');
            this.promoteFallbackProvider(fallback);
            this.schedulePrimaryReprobe(active);
            return { embedding, space: fallback.space, provider: fallback.name, dimensions: fallback.dimensions };
        }
    }

    /**
     * Batch-embed multiple document chunks in a single call. Providers that
     * support a native batch endpoint (OpenAI, Gemini) will return all
     * embeddings in one network round-trip; providers without a native batch
     * implement `embedBatch` as Promise.all(map(embed)) so we still benefit
     * from concurrency.
     *
     * Wraps the whole batch in a single EMBED_TIMEOUT_MS so a partial
     * provider stall cannot dangle the caller indefinitely — same contract
     * as getEmbedding().
     */
    async getEmbeddings(texts: string[]): Promise<number[][]> {
        if (!this.provider) {
            throw new Error('Embedding provider not initialized');
        }
        if (texts.length === 0) return [];
        return this.embedBatchWithTimeout(this.provider, texts);
    }

    /** One batch through ONE given provider, under EMBED_TIMEOUT_MS. */
    private embedBatchWithTimeout(provider: IEmbeddingProvider, texts: string[]): Promise<number[][]> {
        return new Promise<number[][]>((resolve, reject) => {
            const timer = setTimeout(() => {
                reject(new Error(
                    `[EmbeddingPipeline] embedBatch() timed out after ${EMBED_TIMEOUT_MS}ms for ${texts.length} chunks via ${provider.name}`
                ));
            }, EMBED_TIMEOUT_MS);
            sendToFit(texts, (t) => provider.embedBatch(t)).then(
                (results) => { clearTimeout(timer); resolve(results); },
                (err)     => { clearTimeout(timer); reject(err); }
            );
        });
    }

    async getEmbeddingsWithFallback(texts: string[]): Promise<{ embeddings: number[][]; space: string; provider?: string; dimensions?: number }> {
        // Capture the active provider BEFORE the await. A concurrent
        // promoteFallbackProvider() (triggered by another caller failing over)
        // can reassign this.provider while getEmbeddings() is in flight; re-reading
        // this.provider / getActiveSpaceKey() afterward would stamp embeddings that
        // were produced by the OLD provider with the NEW provider's space label,
        // corrupting cosine comparability of persisted vectors. Derive ALL returned
        // metadata from the same reference that produced the embeddings — mirroring
        // what the fallback path below already does with its local `fallback` ref.
        const active = this.provider;
        try {
            if (!active) throw new Error('Embedding provider not initialized');
            const embeddings = await this.getEmbeddings(texts);
            const space = active.space;
            if (!space) throw new Error('Embedding provider has no active space');
            return { embeddings, space, provider: active.name, dimensions: active.dimensions };
        } catch (firstError) {
            // ── T13 / D4.6: INGESTION retries the primary too ────────────────
            //
            // This path is how a reference file gets PERMANENTLY indexed in the
            // MiniLM space. A rate-limit burst during ingestion fell straight to
            // the fallback and promoted it, so the file's vectors were written
            // with `space = local:…:384` and persisted that way — the query path
            // then has to match a space the rest of the corpus is not in. The
            // query path's own hysteresis cannot help: by the time a query runs,
            // the wrong vectors are already on disk.
            //
            // Same ladder as the query path, and it shares the SAME streak
            // counter deliberately: a burst that is hammering ingestion is the
            // same outage the query path is seeing, and two independent counters
            // would each need five failures to agree on one fact.
            let primaryError: unknown = firstError;
            for (let attempt = 0; attempt < QUERY_RETRY_ATTEMPTS && !allowanceUsedUp(primaryError); attempt++) {
                const base = retryAfterMs(primaryError) ?? this.queryRetryBackoffMs[attempt] ?? 3_000;
                const wait = base + Math.floor(Math.random() * QUERY_RETRY_JITTER_MS);
                console.warn(
                    `[EmbeddingPipeline] Batch embedding failed via ${active?.name ?? 'unknown'} `
                    + `(attempt ${attempt + 1}/${QUERY_RETRY_ATTEMPTS + 1}); retrying in ${wait}ms:`,
                    primaryError instanceof Error ? primaryError.message : primaryError,
                    isRateLimited(primaryError) ? '(rate-limited)' : ''
                );
                await new Promise((r) => setTimeout(r, wait));
                try {
                    if (!active) throw primaryError;
                    // Through `active`, never this.provider: two files index at
                    // once, and the other one may have promoted the fallback
                    // during the wait above. getEmbeddings() would then embed
                    // with the on-device model (384-d) while this labels the
                    // vectors with the primary's space (2048-d) — stored as
                    // "indexed", scoring 0 against every query.
                    const embeddings = await this.embedBatchWithTimeout(active, texts);
                    const space = active.space;
                    if (!space) throw new Error('Embedding provider has no active space');
                    this.noteQuerySuccess();
                    return { embeddings, space, provider: active.name, dimensions: active.dimensions };
                } catch (retryErr) {
                    primaryError = retryErr;
                }
            }

            const fallback = this.fallbackProvider;
            // If no fallback is configured, or the primary IS already the fallback
            // (local-only mode where `this.provider === this.fallbackProvider`),
            // re-running the same call would silently double-embed and re-trigger
            // the same timeout. Surface the original failure instead.
            if (!fallback || fallback === this.provider) throw primaryError;

            const hardFailures = this.noteQueryHardFailure('ingest_embed_hard_failure');
            if (hardFailures < PROMOTE_AFTER_CONSECUTIVE_FAILURES) {
                // FAIL THE BATCH rather than write vectors into a space the rest
                // of the corpus is not in. The caller
                // (ModeHybridRetriever.indexFileInner) already treats a batch
                // failure as "persist the chunk TEXT, mark the file for a later
                // retry" — lexical-only until the primary is back is strictly
                // better than permanently-wrong-space, because the second is
                // invisible and never retried.
                console.warn(
                    `[EmbeddingPipeline] Ingestion batch left unembedded rather than written to the `
                    + `fallback space (${hardFailures}/${PROMOTE_AFTER_CONSECUTIVE_FAILURES} consecutive `
                    + `failures; active space unchanged):`,
                    primaryError instanceof Error ? primaryError.message : primaryError
                );
                throw primaryError;
            }

            console.warn(
                `[EmbeddingPipeline] PROMOTING ${fallback.name} from the INGESTION path: ${hardFailures} `
                + `consecutive hard failures on ${active?.name ?? 'unknown'}. Failure history: `
                + this.queryFailureHistory.map((h) => `${new Date(h.at).toISOString()} ${h.reason}`).join('; ')
            );
            const embeddings = await new Promise<number[][]>((resolve, reject) => {
                const timer = setTimeout(() => {
                    reject(new Error(
                        `[EmbeddingPipeline] fallback embedBatch() timed out after ${EMBED_TIMEOUT_MS}ms for ${texts.length} chunks via ${fallback.name}`
                    ));
                }, EMBED_TIMEOUT_MS);
                fallback.embedBatch(texts).then(
                    (results) => { clearTimeout(timer); resolve(results); },
                    (err)     => { clearTimeout(timer); reject(err); }
                );
            });
            this.promoteFallbackProvider(fallback);
            if (active) this.schedulePrimaryReprobe(active);
            return { embeddings, space: fallback.space, provider: fallback.name, dimensions: fallback.dimensions };
        }
    }

    private promoteFallbackProvider(fallback: IEmbeddingProvider): void {
        // Promote fallback for subsequent mode query embeddings. Persisted mode
        // vectors are only comparable within one active space; keeping the
        // exhausted cloud provider active would make freshly-local vectors look
        // perpetually pending and unusable. The promotion guard is a no-op when
        // already promoted (idempotent under concurrent indexFile callers).
        if (this.provider === fallback) return;
        const wasUnpinned = this.isRunningOnUnpinnedFallback();
        this.provider = fallback;
        // The pinned space is back. Any re-index that was deferred while a
        // stand-in was active is now the RIGHT thing to run — and it is what
        // reconciles anything indexed at the stand-in's width during the gap.
        if (wasUnpinned && !this.isRunningOnUnpinnedFallback()) this.noteStandInEnded();
        try {
            this.db.prepare("INSERT OR REPLACE INTO app_state (key, value) VALUES ('last_embedding_space', ?)").run(fallback.space);
        } catch (dbErr: any) {
            console.warn('[EmbeddingPipeline] Failed to persist fallback space:', dbErr?.message || dbErr);
            // MEDIUM #4: a swallowed persist failure means next launch can't
            // read back the promoted space, leaving freshly-local vectors
            // perpetually "pending" with no UI signal. Surface it so the
            // renderer can warn the user that a re-index may be required.
            try {
                const { BrowserWindow } = require('electron');
                BrowserWindow.getAllWindows().forEach((win: any) => {
                    if (!win.isDestroyed()) {
                        win.webContents.send('embedding:space-persist-failed', {
                            fallbackProvider: fallback.name,
                            space: fallback.space,
                            reason: dbErr?.message || String(dbErr),
                        });
                    }
                });
            } catch { /* non-fatal — best-effort renderer notice */ }
        }
    }

    /**
     * Get embedding for a search query (may use different prefix for asymmetric models).
     * Routes through embedWithTimeout() so a frozen API cannot stall the query path.
     */
    /**
     * QUERY-EMBEDDING MEMO (2026-09-20). One turn can ask for the SAME query
     * vector more than once: the mode port and the profile port are separate by
     * design and each embeds the question, and the legacy port's targeted retry
     * embeds it again. Keyed by (active space, text), a few seconds, and it holds
     * the PROMISE so two concurrent callers share one request. A rejection is
     * never kept — the failure-streak accounting below must see every real
     * failure, and a retry must be able to succeed.
     */
    // Created on first use, not as a field initialiser: a pipeline built with
    // Object.create(prototype) — every hysteresis test does — has no fields, and
    // an optimisation must not be able to throw on the query path.
    private queryEmbedMemo?: Map<string, { at: number; promise: Promise<number[]> }>;
    /** Resolved warm vectors, newest last. Only RESOLVED ones are ever reused (see warmQueryEmbedding). */
    /** Warm query embeds, newest last: settled or still in flight (see warmQueryEmbedding). */
    private warmQueries?: Array<{ space: string; text: string; at: number; promise: Promise<number[]> }>;
    private lastWarmAt = 0;

    /**
     * Embed a query that is about to be asked, in the background. Fire and
     * forget: never throws, never blocks, and a failure only means the real
     * query embeds on its own as before. Skipped for an on-device embedder,
     * which answers in ~10 ms and has nothing to hide.
     */
    warmQueryEmbedding(text: string): void {
        try {
            const provider = this.provider;
            if (!provider || provider.name === 'local' || provider.name === 'ollama') return;
            const t = String(text ?? '').trim();
            if (queryWords(t).length < 4) return;
            const now = Date.now();
            // One per utterance is the intent; this bounds a noisy caller.
            if (now - this.lastWarmAt < 500) return;
            this.lastWarmAt = now;
            const space = provider.space ?? provider.name;
            const promise = this.getEmbeddingForQueryUncached(t, { retryBudgetMs: WARM_QUERY_BUDGET_MS });
            promise.catch(() => { /* speculative: the real query embeds on its own */ });
            const list = (this.warmQueries ??= []);
            list.push({ space, text: t, at: now, promise });
            while (list.length > WARM_QUERY_MAX) list.shift();
            console.log(`[EmbeddingPipeline] warming a query embed (${queryWords(t).length}w)`);
        } catch { /* never on the caller's path */ }
    }

    /**
     * The warm embed for this query, if one is the same utterance, as a promise
     * the caller can await INSTEAD of its own request.
     *
     * Joined even while in flight (2026-09-27): live, the warm started at the
     * voice stop and the answer's query arrived ~1 s later with it still out,
     * so reusing only settled vectors hit 3 of 11 turns. Joining is bounded so
     * it can never cost the caller: if the warm has not answered within the
     * caller's own budget, or fails, or its space is no longer active, the
     * caller runs its own request exactly as before.
     */
    private warmEmbeddingFor(space: string, text: string, budgetMs: number, own: () => Promise<number[]>): Promise<number[]> | null {
        const list = this.warmQueries;
        if (!list?.length) return null;
        const now = Date.now();
        for (let i = list.length - 1; i >= 0; i--) {
            const w = list[i];
            if (now - w.at > WARM_QUERY_TTL_MS) { list.splice(i, 1); continue; }
            if (w.space !== space || !isNearQueryText(w.text, text)) continue;
            console.log(`[EmbeddingPipeline] query embed joined a warm one (${queryWords(text).length}w, warmed ${now - w.at}ms ago)`);
            return new Promise<number[]>((resolve, reject) => {
                let settled = false;
                const fallback = () => {
                    if (settled) return;
                    settled = true;
                    own().then(resolve, reject);
                };
                const timer = setTimeout(fallback, Math.max(0, budgetMs));
                w.promise.then((v) => {
                    if (settled) return;
                    // The active space may have changed while it was out: a vector
                    // from another space must never meet this corpus.
                    if ((this.provider?.space ?? this.provider?.name) !== space) { clearTimeout(timer); fallback(); return; }
                    settled = true;
                    clearTimeout(timer);
                    resolve(v.slice());
                }, () => { clearTimeout(timer); fallback(); });
            });
        }
        return null;
    }

    async getEmbeddingForQuery(
        text: string,
        opts?: { retryBudgetMs?: number },
    ): Promise<number[]> {
        const space = this.provider?.space ?? this.provider?.name ?? 'none';
        // The retry BUDGET is part of the key (review finding, reproduced): a
        // promise carries its starter's budget. A live caller with a 1.2 s budget
        // that joined an unbudgeted caller's request waited 4.6 s for it, and an
        // unbudgeted caller that joined a budgeted one inherited a rejection its
        // own retries would have survived. Callers share a request only when they
        // asked for the same thing.
        const key = `${space}\u0000${opts?.retryBudgetMs ?? 'unbudgeted'}\u0000${text}`;
        const now = Date.now();
        const memo = (this.queryEmbedMemo ??= new Map());
        // Swept on every call and hard-capped: expired 2048-d vectors used to stay
        // until 33 entries existed, and 5,000 distinct queries inside the TTL
        // left 5,000 entries.
        for (const [k, v] of memo) if (now - v.at >= QUERY_EMBED_MEMO_TTL_MS) memo.delete(k);
        while (memo.size >= QUERY_EMBED_MEMO_MAX) memo.delete(memo.keys().next().value as string);
        const hit = memo.get(key);
        // A copy per caller: the array used to be shared, so one caller
        // normalising in place would have corrupted the other's vector.
        if (hit) return hit.promise.then((v: number[]) => v.slice());
        const own = () => this.getEmbeddingForQueryUncached(text, opts);
        const promise = this.warmEmbeddingFor(space, text, opts?.retryBudgetMs ?? QUERY_EMBED_TIMEOUT_MS, own) ?? own();
        memo.set(key, { at: now, promise });
        promise.catch(() => { if (memo.get(key)?.promise === promise) memo.delete(key); });
        return promise.then((v: number[]) => v.slice());
    }

    private async getEmbeddingForQueryUncached(
        text: string,
        opts?: {
            /**
             * The caller's own budget for this query embedding, in ms. Attempt 1
             * always runs (it has its own QUERY_EMBED_TIMEOUT_MS); a RETRY is
             * started only when its backoff plus its timeout still fit inside
             * the budget. Absent = the historical 3-attempt ladder.
             *
             * Measured 2026-09-10 on a live turn while the hosted embed route
             * was slow: 3 s + 1.1 s + 3 s + 3.2 s + 3 s = 13.3 s inside a
             * retrieval the V3 orchestrator plans at 1200 ms, before the model
             * was even asked. A live turn cannot spend four times its retrieval
             * plan waiting for a retry that the lexical arm makes unnecessary.
             */
            retryBudgetMs?: number;
        },
    ): Promise<number[]> {
        const provider = this.provider;
        if (!provider) {
            throw new Error('Embedding provider not initialized');
        }
        const queryStartedAt = Date.now();
        // Capture `provider` before the await boundary — if a concurrent
        // getEmbeddingsWithFallback() promotes the fallback while this call is
        // pending, the captured reference still points to the provider that was
        // active at the start of the query and matches its space.
        // embedQuery() uses a query-specific prefix for asymmetric models (e.g. Nomic).
        // Wrap with a manual timeout since embedQuery is not covered by embedWithTimeout directly.
        // The current attempt's timeout: the full QUERY_EMBED_TIMEOUT_MS, except a
        // budgeted retry, which gets only what the caller's budget has left.
        let attemptTimeoutMs = QUERY_EMBED_TIMEOUT_MS;
        const runQuery = (p: IEmbeddingProvider, label: string) => new Promise<number[]>((resolve, reject) => {
            const timeoutMs = attemptTimeoutMs;
            const timer = setTimeout(() => {
                reject(new Error(
                    `[EmbeddingPipeline] embedQuery() timed out after ${timeoutMs}ms for ${label} via ${p.name}`
                ));
            }, timeoutMs);
            sendToFit([text], ([t]) => p.embedQuery(t)).then(
                (result) => { clearTimeout(timer); resolve(result); },
                (err)    => { clearTimeout(timer); reject(err); }
            );
        });

        // ── T13: retry the PRIMARY in place before considering a fallback ────
        //
        // This used to be a single attempt, and any failure fell through to
        // MiniLM AND promoted it — so one 429 cost the session its embedding
        // space. Two bounded retries with jittered backoff absorb exactly the
        // failures that were never worth a promotion. `Retry-After` is honoured
        // when the provider sends one; jitter keeps concurrent turns from
        // retrying in lockstep against the same rate limit.
        let primaryError: unknown;
        for (let attempt = 0; attempt <= QUERY_RETRY_ATTEMPTS; attempt++) {
            try {
                const embedding = await runQuery(provider, attempt === 0 ? 'live-query' : `live-query-retry-${attempt}`);
                this.noteQuerySuccess();
                return embedding;
            } catch (err) {
                primaryError = err;
                if (attempt === QUERY_RETRY_ATTEMPTS || allowanceUsedUp(err)) break;
                const budget = opts?.retryBudgetMs;
                const plan = planQueryEmbedRetry({
                    attempt,
                    elapsedMs: Date.now() - queryStartedAt,
                    budgetMs: budget,
                    retryAfterMs: retryAfterMs(err),
                    backoffBaseMs: this.queryRetryBackoffMs[attempt] ?? 3_000,
                    jitter: Math.random(),
                });
                if (!plan.retry) {
                    console.warn(
                        `[EmbeddingPipeline] Primary query embedding failed via ${provider.name} `
                        + `(attempt ${attempt + 1}/${QUERY_RETRY_ATTEMPTS + 1}); no retry within the caller's `
                        + `${budget}ms budget — ${plan.reason}:`,
                        err instanceof Error ? err.message : err,
                    );
                    break;
                }
                const wait = plan.waitMs;
                attemptTimeoutMs = plan.timeoutMs;
                console.warn(
                    `[EmbeddingPipeline] Primary query embedding failed via ${provider.name} `
                    + `(attempt ${attempt + 1}/${QUERY_RETRY_ATTEMPTS + 1}); retrying in ${wait}ms:`,
                    err instanceof Error ? err.message : err,
                    isRateLimited(err) ? '(rate-limited)' : ''
                );
                await new Promise((r) => setTimeout(r, wait));
            }
        }

        // The primary is HARD-failed for this turn. Whether that justifies
        // changing the session's embedding space is a separate question, and
        // the answer is almost always no.
        const hardFailures = this.noteQueryHardFailure();
        const fallback = this.fallbackProvider;

        if (!fallback || fallback === provider || hardFailures < PROMOTE_AFTER_CONSECUTIVE_FAILURES) {
            // DEGRADE THIS TURN, DON'T FLIP THE SESSION. Throwing here leaves
            // `getActiveSpaceKey()` untouched, so every persisted vector stays
            // usable and the caller falls back to its lexical arm for this one
            // question. That is a latency and quality cost measured in ONE turn;
            // a promotion is a cost measured in the whole session.
            //
            // Querying MiniLM without promoting would be worse than either: the
            // query vector would live in a space none of the persisted document
            // vectors share, and cross-space cosine is guarded to 0 — so it
            // would return confident nonsense instead of an honest miss.
            console.warn(
                `[EmbeddingPipeline] Query embedding degraded to lexical-only for this turn `
                + `(${hardFailures}/${PROMOTE_AFTER_CONSECUTIVE_FAILURES} consecutive failures; `
                + `active space unchanged):`,
                primaryError instanceof Error ? primaryError.message : primaryError
            );
            throw primaryError;
        }

        console.warn(
            `[EmbeddingPipeline] PROMOTING ${fallback.name}: ${hardFailures} consecutive hard `
            + `failures on ${provider.name} within ${Math.round(FAILURE_WINDOW_MS / 60000)}min. `
            + `Every persisted vector in the ${provider.space} space becomes unusable until the `
            + `primary recovers. Failure history: `
            + this.queryFailureHistory.map((f) => `${new Date(f.at).toISOString()} ${f.reason}`).join('; ')
        );
        const embedding = await runQuery(fallback, 'fallback-live-query');
        this.promoteFallbackProvider(fallback);
        this.schedulePrimaryReprobe(provider);
        return embedding;
    }

    // ── T13 failure accounting ───────────────────────────────────────────────

    /** Hard failures inside the sliding window, newest last. */
    private queryFailureHistory: Array<{ at: number; reason: string }> = [];
    /**
     * Retry backoff, overridable ONLY so tests can run in milliseconds.
     *
     * A suite that genuinely waited 1s + 3s per failed call takes two minutes
     * for eight cases, and a two-minute suite is a suite that gets skipped —
     * which is how a guard against silent degradation silently degrades. The
     * production default is the constant; nothing in the app writes this.
     */
    private queryRetryBackoffMs: number[] = QUERY_RETRY_BACKOFF_MS;
    private primaryReprobeTimer: ReturnType<typeof setInterval> | null = null;
    private firstReprobeTimer: ReturnType<typeof setTimeout> | null = null;
    private reprobed: IEmbeddingProvider | null = null;
    /** Re-probes left before the app settles on the stand-in (AUTO_BOOT_REPROBES); null: as many as it takes. */
    private reprobesLeft: number | null = null;

    /** One success clears the streak — the bar is CONSECUTIVE failures. */
    private noteQuerySuccess(): void {
        if (this.queryFailureHistory.length) this.queryFailureHistory = [];
    }

    private noteQueryHardFailure(reason = 'query_embed_hard_failure'): number {
        const now = Date.now();
        this.queryFailureHistory = this.queryFailureHistory
            .filter((f) => now - f.at <= FAILURE_WINDOW_MS)
            .concat({ at: now, reason });
        return this.queryFailureHistory.length;
    }

    /**
     * After a promotion, keep asking the primary whether it is back, and demote
     * as soon as it answers.
     *
     * Without this a promotion is permanent for the session: nothing else ever
     * re-tries the primary, so a two-minute outage costs the user their cloud
     * embedding space until they restart the app. Demotion restores the space
     * the persisted vectors are ALREADY in, so it causes no re-index — it ends
     * one.
     */
    private schedulePrimaryReprobe(primary: IEmbeddingProvider): void {
        if (this.primaryReprobeTimer && this.reprobed === primary) return;
        this.stopPrimaryReprobe();
        this.reprobed = primary;
        this.primaryReprobeTimer = setInterval(() => { void this.reprobePrimaryOnce(primary); }, PRIMARY_REPROBE_INTERVAL_MS);
        // Never hold the event loop open for a background probe.
        (this.primaryReprobeTimer as unknown as { unref?: () => void }).unref?.();
    }

    /**
     * One probe of a demoted primary. Restores it — and the space the persisted
     * vectors are already in — the moment it answers. Shared by the interval
     * re-probe and the early startup re-probe; returns whether it was restored.
     */
    private async reprobePrimaryOnce(primary: IEmbeddingProvider): Promise<boolean> {
        if (this.provider === primary) {          // already demoted
            this.stopPrimaryReprobe();
            return true;
        }
        const generation = this.initGeneration;
        const isStale = () => this.stopped || generation !== this.initGeneration || (this.reprobed ?? primary) !== primary;
        try {
            await primary.embedQuery('probe');
        } catch (error: any) {
            if (isStale()) return false;
            // Still down; try again later — but SAY SO, and why. This was a bare
            // `catch { return false }`: measured 2026-09-19, a session sat on
            // the bundled model for four minutes, the re-probe announced at
            // boot ("first in 5s") failed every time, and the log held not one
            // line about it. One line per failed re-probe (at most one a minute).
            const status = error?.status ? `HTTP ${error.status} · ` : '';
            console.warn(`[EmbeddingPipeline] ${primary.name} re-probe failed (${status}${describeProbeError(error)}); still on the fallback, retrying in ${PRIMARY_REPROBE_INTERVAL_MS / 1000}s.`);
            if (this.reprobesLeft !== null && --this.reprobesLeft <= 0) {
                console.warn(`[EmbeddingPipeline] ${primary.name} has not been reachable since the start; settling on ${this.provider?.name} for this session.`);
                this.stopPrimaryReprobe();
                this.noteStandInEnded();
            }
            return false;
        }
        if (isStale()) return false;               // another provider was chosen meanwhile
        console.log(
            `[EmbeddingPipeline] ${primary.name} recovered — demoting the fallback and `
            + `restoring the ${primary.space} space (no re-index: the persisted vectors `
            + `are already in it).`
        );
        this.stopPrimaryReprobe();                 // first: whoever is told below asks isRunningOnStandIn()
        this.promoteFallbackProvider(primary);     // idempotent; persists the space
        this.queryFailureHistory = [];
        // For what the stand-in indexed. (The line above tells it when the provider is pinned.)
        if (!this.pinnedProviderName) this.noteStandInEnded();
        // What waited for it (see processQueue). Nothing else starts the queue
        // before the next meeting ends or the app is opened again.
        this.processQueue().catch((err: any) => {
            console.warn('[EmbeddingPipeline] The queue did not start after the provider returned:', err?.message || err);
        });
        return true;
    }

    private stopPrimaryReprobe(): void {
        if (this.firstReprobeTimer) clearTimeout(this.firstReprobeTimer);
        if (this.primaryReprobeTimer) clearInterval(this.primaryReprobeTimer);
        this.firstReprobeTimer = null;
        this.primaryReprobeTimer = null;
        this.reprobed = null;
        this.reprobesLeft = null;
    }

    private noteStandInEnded(): void {
        try { this.onPinnedSpaceRestored?.(); } catch (e: any) {
            console.warn('[EmbeddingPipeline] Deferred re-index re-arm threw (non-fatal):', e?.message || e);
        }
    }

    /**
     * A meeting that went to the on-device model because the provider failed a few
     * times in a row is given back to it once it answers. Questions are searched
     * with the provider's vectors: after nine seconds without a network at the end
     * of a meeting, it was not found until the app was opened again (2026-12-25).
     */
    private scheduleReturn(): void {
        if (this.returnTimer || this.stopped) return;
        if (![...this.fallbackMeetings].some((id) => !this.returnedMeetings.has(id))) return;
        this.returnTimer = setTimeout(() => {
            this.returnTimer = null;
            void this.returnFallbackMeetings();
        }, PRIMARY_REPROBE_INTERVAL_MS);
        (this.returnTimer as unknown as { unref?: () => void }).unref?.();
    }

    private async returnFallbackMeetings(): Promise<void> {
        const provider = this.provider;
        // On a stand-in: reprobePrimaryOnce starts the queue when the provider is back, and that comes here again.
        if (this.stopped || !provider || provider === this.fallbackProvider || this.isRunningOnStandIn()) return;
        try {
            await provider.embedQuery('probe');
        } catch (error: any) {
            // A key that has ended needs another one, and that starts everything over.
            if (!error?.permanentAuthFailure) this.scheduleReturn();
            return;
        }
        if (this.stopped || this.provider !== provider || this.isRunningOnStandIn()) return;
        for (const id of [...this.fallbackMeetings]) {
            if (this.returnedMeetings.has(id)) continue;
            this.returnedMeetings.add(id);          // once: what fails there again waits for the next start
            this.fallbackMeetings.delete(id);
            this.clearAndQueueMeeting(id);
        }
        await this.processQueue().catch((err: any) => {
            console.warn('[EmbeddingPipeline] The queue did not start for the meetings given back:', err?.message || err);
        });
    }

    /**
     * Embed a query using the ON-DEVICE local provider specifically (bundled
     * MiniLM, ~10ms, fully offline) rather than whatever the primary provider
     * is. Used for the latency-critical knowledge query path: when the resume
     * was also indexed locally (same 384d space), this skips a ~100-200ms cloud
     * embedding round-trip on every question.
     *
     * Returns null when no local provider is available (bundled model missing)
     * — the caller MUST fall back to the index-matching embedder so cosine
     * similarity is never computed across mismatched dimensions (which silently
     * returns 0 in HybridSearchEngine). Never throws; resolves null on any error.
     *
     * `localDimensions` exposes the local model's vector size so the caller can
     * dimension-check against the index BEFORE paying for the embed.
     */
    get localDimensions(): number | null {
        return this.fallbackProvider?.dimensions ?? null;
    }

    /**
     * The on-device fallback provider's composite space key. Lets the knowledge
     * query path verify the fast local embedder shares the indexed nodes' SPACE
     * (not just their dimension) before using it — guards against a same-dimension
     * but different-space collision (e.g. Gemini pinned to 384d via env lever).
     */
    get localSpaceKey(): string | null {
        return this.fallbackProvider?.space ?? null;
    }

    /**
     * Fraction (0-1) of the active provider's key pool that is currently healthy
     * (not cooling from a 429), or null when the provider doesn't expose pool
     * health (e.g. a single-key or non-Gemini provider — treat as healthy).
     * Lets a caller doing an indexing burst then an immediate query decide
     * whether to settle a moment first, rather than a blind delay every time.
     */
    get primaryPoolHealth(): number | null {
        const p = this.provider as any;
        if (p && typeof p.healthyKeyCount === 'function' && typeof p.keyPoolSize === 'function') {
            const total = p.keyPoolSize();
            return total > 0 ? p.healthyKeyCount() / total : null;
        }
        return null;
    }

    async getEmbeddingForQueryLocalOnly(text: string): Promise<number[] | null> {
        const local = this.fallbackProvider;
        if (!local) return null;
        try {
            return await this.embedWithTimeout(local, text, 'local-query');
        } catch (e: any) {
            console.warn('[EmbeddingPipeline] Local query embed failed:', e?.message || e);
            return null;
        }
    }

    /**
     * BUG-5 fix: Wraps a single embed() call with a hard timeout so a frozen API
     * (network partition, provider hang) cannot lock isProcessing=true indefinitely.
     * Throws if the provider does not respond within EMBED_TIMEOUT_MS (30s).
     */
    private async embedWithTimeout(provider: IEmbeddingProvider, text: string, chunkLabel: string): Promise<number[]> {
        return new Promise<number[]>((resolve, reject) => {
            const timer = setTimeout(() => {
                reject(new Error(
                    `[EmbeddingPipeline] embed() timed out after ${EMBED_TIMEOUT_MS}ms for ${chunkLabel} via ${provider.name}`
                ));
            }, EMBED_TIMEOUT_MS);

            sendToFit([text], ([t]) => provider.embed(t)).then(
                (result) => { clearTimeout(timer); resolve(result); },
                (err)    => { clearTimeout(timer); reject(err); }
            );
        });
    }

    /** The other pieces of its meeting that go into one request with `pending`. None for a model on this computer. */
    private piecesWith(pending: QueueRow, provider: IEmbeddingProvider): QueueRow[] {
        const most = Math.min(provider.maxBatchSize ?? MEETING_BATCH, MEETING_BATCH);
        if (!pending.chunk_id || pending.retry_count !== 0 || !EmbeddingProviderResolver.isHosted(provider.name)) return [];
        return this.db.prepare(`
            SELECT * FROM embedding_queue
            WHERE meeting_id = ? AND id != ? AND chunk_id IS NOT NULL AND status = 'pending' AND retry_count = 0
            ORDER BY created_at ASC, id ASC LIMIT ?
        `).all(pending.meeting_id, pending.id, most - 1) as QueueRow[];
    }

    /** embedChunk for several pieces of one meeting, in one request, and their queue rows. */
    private async embedChunksTogether(pieces: readonly QueueRow[], provider: IEmbeddingProvider): Promise<void> {
        const textOf = this.db.prepare('SELECT cleaned_text AS text FROM chunks WHERE id = ?');
        // Without those that are gone with their meeting.
        const sent = pieces.flatMap((piece) => {
            const row = textOf.get(piece.chunk_id) as { text: string } | undefined;
            return row ? [{ piece, text: row.text }] : [];
        });
        const vectors = sent.length ? await this.embedBatchWithTimeout(provider, sent.map((s) => s.text)) : [];
        // As in processQueue: nothing is written to a database that may be closed.
        if (this.stopped) return;
        if (vectors.length !== sent.length) throw new Error(`${provider.name} returned ${vectors.length} vectors for ${sent.length} chunks`);

        const vectorOf = new Map(sent.map(({ piece }, i) => [piece.id, vectors[i]]));
        const completed = this.db.prepare(`UPDATE embedding_queue SET status = 'completed', processed_at = ? WHERE id = ?`);
        const again = this.db.prepare(`UPDATE embedding_queue SET status = 'pending', retry_count = 1, error_message = ? WHERE id = ?`);
        for (const { id, chunk_id } of pieces) {
            const vector = vectorOf.get(id);
            try {
                if (vector) this.vectorStore.storeEmbedding(chunk_id as number, vector);
                completed.run(new Date().toISOString(), id);
            } catch (error: any) {
                if (!error?.unusableEmbedding) throw error;
                again.run(error.message, id);          // by itself next time, as in processQueue
            }
        }
        this.stampMeeting(pieces[0].meeting_id, provider);
        console.log(`[EmbeddingPipeline] Embedded ${sent.length} chunks of meeting ${pieces[0].meeting_id} via ${provider.name}`);
    }

    /** Notes which space the meeting's vectors are in, with the first of them. */
    private stampMeeting(meetingId: string, provider: IEmbeddingProvider): void {
        try {
            this.db.prepare(
                'UPDATE meetings SET embedding_provider = ?, embedding_dimensions = ?, embedding_space = ? WHERE id = ? AND embedding_provider IS NULL'
            ).run(provider.name, provider.dimensions, provider.space, meetingId);
        } catch (e) {
            // Non-fatal — metadata is for safety filtering, not critical path
        }
    }

    /**
     * Embed a single chunk using the given provider (defaults to this.provider).
     */
    private async embedChunk(chunkId: number, provider?: IEmbeddingProvider): Promise<void> {
        const p = provider ?? this.provider;
        if (!p) throw new Error('No embedding provider');

        // Get chunk text
        const row = this.db.prepare('SELECT cleaned_text, meeting_id FROM chunks WHERE id = ?').get(chunkId) as any;
        if (!row) {
            console.log(`[EmbeddingPipeline] Chunk ${chunkId} not found, skipping`);
            return;
        }

        const embedding = await this.embedWithTimeout(p, row.cleaned_text, `chunk ${chunkId}`);
        this.vectorStore.storeEmbedding(chunkId, embedding);

        this.stampMeeting(row.meeting_id, p);

        console.log(`[EmbeddingPipeline] Embedded chunk ${chunkId} via ${p.name}`);
    }

    /**
     * Embed meeting summary using the given provider (defaults to this.provider).
     */
    private async embedMeetingSummary(meetingId: string, provider?: IEmbeddingProvider): Promise<void> {
        const p = provider ?? this.provider;
        if (!p) throw new Error('No embedding provider');

        // Get summary text
        const row = this.db.prepare(
            'SELECT summary_text FROM chunk_summaries WHERE meeting_id = ?'
        ).get(meetingId) as any;

        if (!row) {
            console.log(`[EmbeddingPipeline] No summary for meeting ${meetingId}, skipping`);
            return;
        }

        const embedding = await this.embedWithTimeout(p, row.summary_text, `summary:${meetingId}`);

        // The summary can be replaced while this call is in flight (the notes
        // are saved, or regenerated, mid-embed). saveSummary cleared the stored
        // embedding for the new text, and queueSummary saw THIS row as already
        // 'processing' and added nothing — so storing now would pair the new
        // text with the old text's vector, for good. Drop the stale vector and
        // queue the summary again instead.
        const current = this.db.prepare(
            'SELECT summary_text FROM chunk_summaries WHERE meeting_id = ?'
        ).get(meetingId) as { summary_text: string } | undefined;
        if (!current) return;
        if (current.summary_text !== row.summary_text) {
            this.db.prepare(
                `INSERT INTO embedding_queue (meeting_id, chunk_id, status) VALUES (?, NULL, 'pending')`
            ).run(meetingId);
            console.log(`[EmbeddingPipeline] Summary for meeting ${meetingId} changed while it was being embedded — queued again`);
            return;
        }
        this.vectorStore.storeSummaryEmbedding(meetingId, embedding);

        // P2-8: record provider metadata on the meeting row so that provider-switch
        // compatibility checks (which gate search queries by embedding_provider) also
        // cover meetings whose only embedding is a summary (no chunks).
        this.stampMeeting(meetingId, p);

        console.log(`[EmbeddingPipeline] Embedded summary for meeting ${meetingId} via ${p.name}`);
    }

    /**
     * Get queue status
     */
    getQueueStatus(): { pending: number; processing: number; completed: number; failed: number } {
        const counts = this.db.prepare(`
            SELECT status, COUNT(*) as count FROM embedding_queue GROUP BY status
        `).all() as any[];

        const result = { pending: 0, processing: 0, completed: 0, failed: 0 };

        for (const row of counts) {
            if (row.status === 'pending') result.pending = row.count;
            else if (row.status === 'processing') result.processing = row.count;
            else if (row.status === 'completed') result.completed = row.count;
            else if (row.status === 'failed') result.failed = row.count;
        }

        // Also count 'pending' items that have exhausted primary retries but haven't yet
        // activated the local fallback (retry_count >= MAX_RETRIES, NOT a sentinel).
        // These are effectively stalled — surface them as "failed" in the UI so the
        // user knows they need attention, but note that activateMeetingFallback will
        // move them to retry_count=-1 when the pipeline processes them.
        // IMPORTANT: exclude the fallback-sentinel (retry_count = -1) from this count.
        const effectivelyStalled = this.db.prepare(`
            SELECT COUNT(*) as count FROM embedding_queue 
            WHERE status = 'pending' AND retry_count >= ? AND retry_count != -1
        `).get(MAX_RETRIES) as any;

        // Add stalled count on top of explicit status='failed' count (don't overwrite)
        result.failed += (effectivelyStalled.count || 0);
        // Deduct stalled items from pending so the totals are coherent
        result.pending = Math.max(0, result.pending - (effectivelyStalled.count || 0));

        return result;
    }

    /**
     * Clear completed queue items older than N days
     */
    cleanupQueue(daysOld: number = 7): void {
        const cutoff = new Date(Date.now() - daysOld * 24 * 60 * 60 * 1000).toISOString();
        this.db.prepare(`
            DELETE FROM embedding_queue 
            WHERE status = 'completed' AND processed_at < ?
        `).run(cutoff);
    }

    private delay(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}
