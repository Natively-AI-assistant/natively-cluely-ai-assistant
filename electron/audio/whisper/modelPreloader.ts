/**
 * ModelPreloader — keeps one warm Whisper worker alive in the background
 * so the first recording session starts instantly instead of waiting 2–5s
 * for the model to load off disk into ONNX Runtime.
 *
 * Usage pattern:
 *   1. Call preload(modelId) when the app launches or when local-whisper is selected.
 *   2. When LocalWhisperSTT.start() fires, call takeWarmWorker(modelId).
 *      If a warm worker exists it is handed off (no startup delay).
 *      If not, LocalWhisperSTT falls back to spawning its own worker normally.
 *
 * Only one warm worker is kept alive at a time. The second audio channel
 * (interviewer vs user) will spawn a fresh worker, which is acceptable because
 * the ONNX model weights file is already in the OS disk-cache after the first
 * worker loaded it, making the cold-start much faster than the first load.
 */

import { Worker } from 'worker_threads';
import { SPEECH_WORKER, spawnModelWorker } from '../../utils/modelWorkerHost';
import fs from 'fs';
import { app } from 'electron';
import path from 'path';
import { buildWorkerInitMessage } from './inferenceConfig';
import { resolveWhisperWorkerPath } from './workerPathResolver';
import { acquireSharedNemotronWorker } from './nemotron/sharedWorkerRegistry';
import { acquireSharedCohereWorker, cohereChannelsShareWorker, retainSharedCohereWorker } from './cohere/sharedWorker';
import { describeLocalModel, keepExitTracked, retireOnnxWorker, trackOnnxWorker } from '../../utils/onnxWorkerShutdown';
import { speechModelAbout } from './speechModelAbout';

// Stable channelId for the preloader's warm hold. Distinct from LocalWhisperSTT's
// per-channel ids ('mic' / 'system'), so it occupies its own registry slot and
// its engine instance is never mistaken for an audio channel's.
const NEMOTRON_WARM_CHANNEL_ID = 'preload-warm';
import { acquireOnnxSlot, checkMemoryForModelSize, describeModelMemoryShortfall, isHighPriorityOnnxBudgetExhausted } from '../../utils/onnxThreadConfig';
import { getModelSizeMb, isCorruptModelError, purgeCorruptModel } from './modelManager';
import type { WhisperModelId } from './types';
import {
    consumePoisonedOnnxLoad,
    isSentinelWithinTtl,
    clearLoadSentinel as clearOnnxLoadSentinel,
    writeLoadSentinel as writeOnnxLoadSentinel,
} from '../../utils/onnxLoadSentinel';

// Recent preload failure cooldown: tracks modelIds that just failed to init
// so we don't hammer them on every app launch / settings toggle / hotkey.
// Persisted to a small JSON file in the userData dir so a failure isn't
// re-attempted across restarts. TTL is short (5 min) — the recovery path is
// the new local-whisper-reset-to-default IPC.
const RECENT_FAILURE_TTL_MS = 5 * 60 * 1000;

// Cross-launch disk sentinel: re-exports of the generalized module keyed on
// the 'whisper' family. The original `WhisperLoadSentinel` type is preserved
// as a structural superset of the generalized record, so call sites and the
// existing `WhisperLoadSentinel.test.mjs` keep compiling without changes.
// `family` is widened to the full `OnnxFamily` union so the generalized
// module's return type assigns cleanly into this alias.
import type { OnnxFamily } from '../../utils/onnxLoadSentinel';
export type WhisperLoadSentinel = {
    family: OnnxFamily;
    modelId: string;
    startedAt: number;
    attempt: number;
};

function recentFailuresPath(): string {
    return path.join(app.getPath('userData'), 'whisper-recent-failures.json');
}

function loadRecentFailures(): Map<string, number> {
    try {
        const raw = fs.readFileSync(recentFailuresPath(), 'utf-8');
        const parsed = JSON.parse(raw) as Record<string, number>;
        const m = new Map<string, number>();
        for (const [k, v] of Object.entries(parsed)) {
            if (typeof k === 'string' && typeof v === 'number' && v > Date.now()) m.set(k, v);
        }
        return m;
    } catch {
        return new Map();
    }
}

function saveRecentFailures(m: Map<string, number>): void {
    try {
        const obj: Record<string, number> = {};
        for (const [k, v] of m.entries()) obj[k] = v;
        // Atomic write (tmp + rename) so a process kill mid-write doesn't
        // leave the JSON half-written. Matches the pattern in
        // SettingsManager.saveSettings(). Without this, loadRecentFailures
        // catches the JSON.parse error and returns an empty map — which
        // silently forgets the cooldown and allows immediate retries.
        const finalPath = recentFailuresPath();
        const tmpPath = `${finalPath}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(obj), 'utf-8');
        fs.renameSync(tmpPath, finalPath);
    } catch {
        // best-effort; failure to persist is non-fatal
    }
}

// Whisper-family thin shims over the generalized module so existing call
// sites in `electron/main.ts` and `electron/audio/LocalWhisperSTT.ts` keep
// working byte-identically. New families wire the generalized primitives
// directly (no shim).
export function writeLoadSentinel(modelId: string): void {
    writeOnnxLoadSentinel('whisper', modelId);
}

export function clearLoadSentinel(modelId?: string): void {
    clearOnnxLoadSentinel('whisper', modelId);
}

/**
 * Whether `modelId` is warmed by holding a channel of the shared-worker
 * registry (Nemotron always; Cohere Transcribe while its channels share a
 * worker) instead of through a warm worker of the preloader's own.
 */
function usesRegistryWarmup(modelId: string): boolean {
    const id = modelId.toLowerCase();
    return id.includes('nemotron') || isSharedCohereModel(modelId);
}

/** A Cohere Transcribe model whose channels share one worker right now (Settings or the environment variable). */
function isSharedCohereModel(modelId: string): boolean {
    return modelId.toLowerCase().includes('cohere-transcribe') && cohereChannelsShareWorker();
}

/**
 * How long the shared Cohere Transcribe copy stays loaded after a meeting
 * ends. Until this existed it stayed for the rest of the app session: about
 * 0.8 GB with Nano and 1.3 GB with the 2B model held by an app nobody was
 * using (macOS, 2026-12-16), where one copy per channel falls back to about
 * 0.3 GB when its meeting ends. A meeting started again inside the minute
 * still joins the loaded copy in about 20 ms; after it, the next meeting
 * loads the model once, as it does with one copy per channel.
 *
 * Cohere only. Nemotron's copy is held between meetings on purpose (see
 * preload()), and that is not changed here.
 */
export const SHARED_COHERE_IDLE_RELEASE_MS = 60_000;

/**
 * How long a loaded copy nobody uses stays: the one warmed at launch, or for a
 * detected call that was never joined. It used to stay until the first meeting,
 * for days in an app that opens at login: 262 MB with Moonshine Base, 539 MB
 * with Cohere Nano (macOS, 2026-12-29). The model has a process of its own
 * (utils/modelWorkerHost.ts), so all of it comes back. meetingLooksNear() loads
 * it again. Not for Nemotron, whose load takes seconds (see preload()).
 */
export const WARM_IDLE_RELEASE_MS = 15 * 60_000;

class ModelPreloader {
    private warmWorker: Worker | null = null;
    private warmModelId: string | null = null;
    // Nemotron only. Not a Worker: the registry owns that. This is just the
    // refcount hold that keeps its shared worker (and the three loaded ONNX
    // sessions) alive between meetings, so mic/system JOIN instead of cold
    // starting. Released when the selected model changes away from Nemotron.
    // Also the hold on a shared Cohere Transcribe worker, which unlike
    // Nemotron's is given back a minute after a meeting (meetingEnded()).
    private nemotronWarmRelease: (() => void) | null = null;
    private nemotronWarmModelId: string | null = null;
    private nemotronWarmLoading = false;
    /**
     * The model the registry warm-up is wanted for now, or null for none. A
     * load in flight cannot be cancelled, so a request for another model while
     * one loads is recorded here and acted on when that load returns.
     */
    private registryWarmWantedId: string | null = null;
    /**
     * The selected model while it is a Cohere Transcribe model with shared
     * channels, else null. Its copy is given back a while after a meeting
     * (meetingEnded()). Kept apart from registryWarmWantedId, which is null
     * whenever no hold is wanted: this one says which model the NEXT
     * meeting's copy belongs to after the hold has been given back.
     */
    private sharedCohereModelId: string | null = null;
    private sharedCohereIdleTimer: ReturnType<typeof setTimeout> | null = null;
    /** Runs while an unused copy is loaded (WARM_IDLE_RELEASE_MS). */
    private unusedTimer: ReturnType<typeof setTimeout> | null = null;
    /** That copy was let go, and nothing was loaded, chosen or started since. */
    private letGoUnused = false;
    /** Between meetingStarted() and meetingEnded(). */
    private meetingActive = false;
    private loadingWorker: Worker | null = null;
    private pendingModelId: string | null = null;
    private loading = false;
    // modelId -> epoch ms expiry. A preload for a modelId whose entry is still
    // in the future is a no-op (avoids the same crash firing repeatedly during
    // a session that touches the same bad model). Persisted via the
    // recentFailuresPath() helper above.
    private recentFailures: Map<string, number> = loadRecentFailures();
    /** A still-loading preload worker a starving live channel asked us to give up; disposed when it reports ready. */
    private unwantedLoadingWorker: Worker | null = null;

    /**
     * Warm up a worker for the given model ID.
     * Safe to call multiple times — no-ops if already warm or loading for the same model.
     * Cancels an in-progress load if a different model is requested.
     */
    /**
     * Warms Nemotron by taking a long-lived registry channel. The registry
     * remains the sole owner of the worker — this only contributes a refcount
     * so the loaded sessions survive between meetings.
     *
     * Deliberately fire-and-forget: preload() is synchronous by contract (its
     * only caller is the app-launch path, which must not block on a ~7s model
     * load). A failure here is non-fatal — LocalWhisperSTT still cold-starts
     * through the registry exactly as before, just slowly.
     */
    private preloadNemotronViaRegistry(
        modelId: string,
        // Cohere Transcribe with shared channels is warmed the same way (see
        // preload()). The `nemotronWarm*` fields hold whichever of the two
        // is warm; there is one selected model, so never both.
        family: { label: string; acquire: typeof acquireSharedNemotronWorker } = { label: 'Nemotron', acquire: acquireSharedNemotronWorker },
    ): void {
        this.registryWarmWantedId = modelId;
        if (this.nemotronWarmModelId === modelId && this.nemotronWarmRelease) return;
        // A load in flight is left to finish (it cannot be cancelled); when it
        // returns it looks at registryWarmWantedId and loads this one.
        if (this.nemotronWarmLoading) return;
        // A different Nemotron build was warm — let it go before warming this one.
        this.releaseNemotronWarmHold();
        this.registryWarmWantedId = modelId;
        // Same persisted cooldown the normal preload path honours — a model
        // that just crashed the process must not be re-warmed on every launch.
        const failureExpiry = this.recentFailures.get(modelId);
        if (failureExpiry && failureExpiry > Date.now()) {
            console.warn(`[ModelPreloader] Skipping ${family.label} warm for ${modelId} — recent failure cooldown until ${new Date(failureExpiry).toISOString()}`);
            return;
        }
        const workerPath = resolveWhisperWorkerPath();
        if (!workerPath || !fs.existsSync(workerPath)) {
            console.error(`[ModelPreloader] Worker path missing or invalid: ${workerPath}`);
            this.recordFailure(modelId);
            return;
        }
        const memory = checkMemoryForModelSize(getModelSizeMb(modelId));
        if (!memory.ok) {
            console.warn(`[ModelPreloader] Skipping ${family.label} warm — ${describeModelMemoryShortfall(memory)} (measured by ${memory.source})`);
            return;
        }
        const initMsg = buildWorkerInitMessage(modelId);
        this.nemotronWarmLoading = true;
        console.log(`[ModelPreloader] Warming ${family.label} via sharedWorkerRegistry for ${modelId}...`);
        const startedAt = Date.now();
        // Same crash sentinel every other preloaded model gets: a NATIVE abort
        // during session load kills the process before any catch runs, and the
        // sentinel is what makes the next launch treat the model as poisoned.
        writeLoadSentinel(modelId);
        family.acquire(modelId, NEMOTRON_WARM_CHANNEL_ID, initMsg.executionProviders ?? ['cpu'], initMsg.cacheDir, workerPath)
            .then(({ release }) => {
                clearLoadSentinel(modelId);
                this.nemotronWarmLoading = false;
                // Model changed while we were loading — don't strand a hold on
                // a worker nobody wants.
                if (this.pendingModelId && this.pendingModelId !== modelId) { release(); return; }
                // Another model, or none, was asked for while this one loaded
                // (a second pick in Settings before the first was up). Without
                // this the first stayed loaded for the rest of the app session
                // and the one that was chosen was never warmed.
                if (this.registryWarmWantedId !== modelId) {
                    release();
                    const wanted = this.registryWarmWantedId;
                    if (wanted) this.preload(wanted);
                    return;
                }
                this.nemotronWarmRelease = release;
                this.nemotronWarmModelId = modelId;
                this.watchUnusedCopy();
                console.log(`[ModelPreloader] ${family.label} warm for ${modelId} (${Date.now() - startedAt}ms) — channels will join, not cold start`);
            })
            .catch((err: unknown) => {
                clearLoadSentinel(modelId);
                this.nemotronWarmLoading = false;
                this.recordFailure(modelId);
                console.warn(`[ModelPreloader] ${family.label} warm failed for ${modelId}:`, (err as Error)?.message ?? err);
            });
    }

    /** Drops the Nemotron warm hold, if any. Safe to call unconditionally. */
    private releaseNemotronWarmHold(): void {
        this.registryWarmWantedId = null;
        this.cancelSharedCohereIdleRelease();
        if (!this.nemotronWarmRelease) return;
        console.log(`[ModelPreloader] Releasing shared-worker warm hold for ${this.nemotronWarmModelId}`);
        try { this.nemotronWarmRelease(); } catch { /* registry already torn down */ }
        this.nemotronWarmRelease = null;
        this.nemotronWarmModelId = null;
        this.watchUnusedCopy();
    }

    /**
     * Stops this class's own warm or loading worker, if any. A model warmed
     * through the registry has no use for one: its channels ask the registry,
     * so a worker left here is one more loaded copy nobody will pick up.
     */
    private dropOwnWorkers(): void {
        if (this.loadingWorker) {
            this.retireWorker(this.loadingWorker);
            this.loadingWorker = null;
            this.unwantedLoadingWorker = null;
            this.pendingModelId = null;
            this.loading = false;
        }
        if (this.warmWorker) {
            console.log(`[ModelPreloader] Dropping the warm worker for ${this.warmModelId}`);
            this.retireWorker(this.warmWorker);
            this.warmWorker = null;
            this.warmModelId = null;
        }
        this.watchUnusedCopy();
    }

    /** A copy no meeting has taken: the warm worker, or the hold on a shared Cohere copy. */
    private holdsUnusedCopy(): boolean {
        return this.warmWorker !== null
            || (this.nemotronWarmRelease !== null && this.nemotronWarmModelId === this.sharedCohereModelId);
    }

    /** Starts the wait of an unused copy over; ends it when there is none. */
    private watchUnusedCopy(): void {
        if (this.unusedTimer) clearTimeout(this.unusedTimer);
        this.unusedTimer = null;
        if (!this.holdsUnusedCopy()) return;
        const timer = setTimeout(() => {
            if (this.unusedTimer !== timer) return;
            this.unusedTimer = null;
            if (this.meetingActive) { this.watchUnusedCopy(); return; }
            if (!this.holdsUnusedCopy()) return;
            console.log(`[ModelPreloader] Not used for ${WARM_IDLE_RELEASE_MS / 60_000} min: unloading ${this.warmModelId ?? this.nemotronWarmModelId}`);
            if (this.warmWorker) {
                const w = this.warmWorker;
                this.warmWorker = null;
                this.warmModelId = null;
                this.disposeIdleWorker(w);
            } else {
                this.releaseNemotronWarmHold();
            }
            this.letGoUnused = true;
        }, WARM_IDLE_RELEASE_MS);
        (timer as { unref?: () => void }).unref?.();
        this.unusedTimer = timer;
    }

    /**
     * A meeting may start soon: a call was detected, or the user came back to
     * the app. Loads the selected model if nothing is loaded, so that the
     * meeting does not wait for it, and keeps a loaded one longer.
     *
     * Coming back to the app loads only what the wait above let go. After a
     * meeting nothing is loaded for it, as before: the user is reading notes.
     * `selected` is asked only when a load is due; null means speech does not
     * run on this computer. No OS call.
     */
    meetingLooksNear(why: 'call' | 'focus', selected: () => string | null): void {
        if (this.meetingActive) return;
        if (this.holdsUnusedCopy()) { this.watchUnusedCopy(); return; }
        if (why === 'focus' && !this.letGoUnused) return;
        const modelId = selected();
        if (modelId) this.preload(modelId);
    }

    /**
     * The selection changed: another model in Settings, or the same Cohere
     * model with its channels now sharing a worker or no longer sharing one.
     * Makes what is warm match it.
     *
     * Nothing did this before, so the model warmed at launch stayed loaded
     * after the user picked another: 785 MB of Cohere Nano beside the 2B they
     * had switched to (macOS, 2026-12-16), until the app was restarted. The
     * one case that was handled, giving the idle worker's slot back when a
     * meeting is starved of one (yieldUnclaimedWorkerIfStarving), never ran
     * for a model held through the registry.
     *
     * Everything warm or loading for anything else is dropped, in both
     * schemes. `modelId` is then warmed as at launch, unless `warm` is false:
     * during a meeting the channels load their own copies, and a warm one
     * beside them would be a third. null drops everything.
     *
     * Platform-neutral: worker threads and the registry, no OS call.
     */
    retarget(modelId: string | null, opts: { warm: boolean }): void {
        this.letGoUnused = false;
        this.noteSelectedModel(modelId);
        const viaRegistry = modelId !== null && usesRegistryWarmup(modelId);
        if (!viaRegistry || (this.nemotronWarmModelId !== modelId && this.registryWarmWantedId !== modelId)) {
            this.releaseNemotronWarmHold();
        }
        const ownIsForThisModel = modelId !== null && !viaRegistry && (this.warmModelId === modelId || this.pendingModelId === modelId);
        if (!ownIsForThisModel) this.dropOwnWorkers();
        if (modelId !== null && opts.warm) this.preload(modelId);
    }

    /**
     * Records whether the selected model is a Cohere Transcribe model with
     * shared channels. A change of model, or of the sharing choice, ends any
     * wait that was running for the previous one.
     */
    private noteSelectedModel(modelId: string | null): void {
        const shared = modelId !== null && isSharedCohereModel(modelId) ? modelId : null;
        if (shared === this.sharedCohereModelId) return;
        this.cancelSharedCohereIdleRelease();
        this.sharedCohereModelId = shared;
    }

    private cancelSharedCohereIdleRelease(): void {
        if (!this.sharedCohereIdleTimer) return;
        clearTimeout(this.sharedCohereIdleTimer);
        this.sharedCohereIdleTimer = null;
    }

    /**
     * A meeting is starting. A shared Cohere copy that was waiting out its
     * time after the previous meeting stays loaded, and this meeting's
     * channels join it.
     *
     * Called from the main process where the meeting flag is set. No OS call.
     */
    meetingStarted(): void {
        this.meetingActive = true;
        this.letGoUnused = false;
        this.cancelSharedCohereIdleRelease();
    }

    /**
     * A meeting has ended (Stop was pressed; its channels may still be
     * finishing their last sentence). The shared Cohere Transcribe copy is
     * kept for `delayMs` more, so a meeting started again straight away does
     * not load the model again, and is then given back.
     *
     * The copy the preloader warmed at launch is the one given back after the
     * first meeting. After that the preloader holds nothing, and a later
     * meeting's copy would go the moment its channels stopped, so a hold is
     * taken here while that copy still exists. It is a count on the worker
     * that is there (retainSharedCohereWorker): no channel, no load, no wait,
     * so it needs no free memory and cannot start a worker of its own.
     *
     * Giving the hold back cannot cut a transcript short. The worker ends
     * only when its last channel has left, and the meeting's channels leave
     * when they have finished (main.ts waits for their last sentence first).
     *
     * Nemotron's hold and a Cohere model with one copy per channel are not
     * touched. Platform-neutral: a timer and the worker registry.
     */
    meetingEnded(delayMs: number = SHARED_COHERE_IDLE_RELEASE_MS): void {
        this.meetingActive = false;
        this.cancelSharedCohereIdleRelease();
        const modelId = this.sharedCohereModelId;
        // The sharing choice can change without a model change reaching
        // noteSelectedModel() first, so it is asked again here.
        if (!modelId || !isSharedCohereModel(modelId)) return;
        const held = this.nemotronWarmModelId === modelId && this.nemotronWarmRelease !== null;
        const taking = this.nemotronWarmLoading && this.registryWarmWantedId === modelId;
        if (!held && !taking) {
            const release = retainSharedCohereWorker(modelId);
            // Nothing to keep: the meeting's worker is already gone (its
            // channels failed or have left), and loading the model again only
            // to drop it a minute later would be a load for nothing.
            if (!release) return;
            this.nemotronWarmRelease = release;
            this.nemotronWarmModelId = modelId;
            this.registryWarmWantedId = modelId;
        }
        const timer = setTimeout(() => {
            if (this.sharedCohereIdleTimer !== timer) return;
            this.sharedCohereIdleTimer = null;
            this.releaseSharedCohereAfterIdle(modelId, delayMs);
        }, Math.max(0, delayMs));
        // Never the reason the app stays open at quit.
        (timer as { unref?: () => void }).unref?.();
        this.sharedCohereIdleTimer = timer;
    }

    private releaseSharedCohereAfterIdle(modelId: string, waitedMs: number): void {
        if (this.meetingActive || this.sharedCohereModelId !== modelId) return;
        const held = this.nemotronWarmModelId === modelId && this.nemotronWarmRelease !== null;
        // A hold still being taken is given back when it arrives: with no
        // model wanted, preloadNemotronViaRegistry() releases it on return.
        const taking = this.nemotronWarmLoading && this.registryWarmWantedId === modelId;
        if (!held && !taking) return;
        console.log(`[ModelPreloader] No meeting for ${Math.round(waitedMs / 1000)} s: giving back the shared Cohere Transcribe copy of ${modelId}`);
        this.releaseNemotronWarmHold();
    }

    preload(modelId: string): void {
        this.letGoUnused = false;
        this.noteSelectedModel(modelId);
        // Dual-channel Nemotron routes worker acquisition entirely through
        // sharedWorkerRegistry.ts, so it must NOT go through this class's
        // "one warm worker, hand it to whichever channel asks first" scheme —
        // that would create a second, competing concept of who owns the
        // worker. This used to return outright, leaving LocalWhisperSTT to pay
        // the cold start on first use.
        //
        // That cold start is not cheap and not hidden: loading the three ONNX
        // sessions takes ~7s, and it happened at MEETING START. VAD banks a
        // backlog for those 7s, so the first dispatch is seconds of audio
        // (observed 4080ms mic / 5670ms system) — and streamingTaskInFlight
        // gates re-dispatch until it returns, so the streaming loop stalls
        // behind that one oversized request. A short meeting ended before any
        // result came back and produced an empty transcript.
        //
        // Fixed by warming through the REGISTRY rather than through
        // warmWorker: acquire a long-lived channel here and hold its release.
        // The registry stays the single owner (no competing lifecycle), the
        // sessions load at app start, and mic/system then JOIN a ready worker
        // — their NemotronEngine.create() reuses nemotronSharedResources and
        // returns without loading anything.
        if (modelId.toLowerCase().includes('nemotron')) {
            this.dropOwnWorkers();
            this.preloadNemotronViaRegistry(modelId);
            return;
        }
        // Cohere Transcribe whose channels share a worker (cohere/
        // sharedWorker.ts): the same, and for the same reason. A warm worker
        // of this class's own would never be picked up (LocalWhisperSTT asks
        // the registry), so it would be one more loaded copy of the model
        // beside the shared one. With sharing off this is skipped and the
        // model is warmed below like Whisper.
        if (modelId.toLowerCase().includes('cohere-transcribe') && cohereChannelsShareWorker()) {
            this.dropOwnWorkers();
            this.preloadNemotronViaRegistry(modelId, { label: 'Cohere Transcribe', acquire: acquireSharedCohereWorker });
            return;
        }
        // TinyASR is not warmed. A pack loads in under 0.1 s, and speech heard
        // while its worker starts is kept, so between meetings it uses no
        // memory at all (tinyasr/sharedWorker.ts).
        if (modelId.toLowerCase().includes('tinyasr')) {
            this.dropOwnWorkers();
            this.releaseNemotronWarmHold();
            return;
        }
        // Switching AWAY from Nemotron — drop the warm hold so the registry can
        // tear its worker down and free the ONNX slot for the incoming model.
        this.releaseNemotronWarmHold();
        if (this.warmModelId === modelId && this.warmWorker) return;
        if (this.pendingModelId === modelId && this.loading) return;

        // Skip if this modelId recently failed — the user has the
        // local-whisper-reset-to-default IPC for the clean recovery path,
        // and re-attempting on every settings toggle would re-trigger the
        // crash. TTL is short; after 5 min we try once more in case the
        // underlying issue resolved itself.
        const failureExpiry = this.recentFailures.get(modelId);
        if (failureExpiry && failureExpiry > Date.now()) {
            console.warn(`[ModelPreloader] Skipping preload for ${modelId} — recent failure cooldown active until ${new Date(failureExpiry).toISOString()}`);
            return;
        }

        // Cross-loader ONNX gate — REFUSE silently if memory is tight. Do NOT
        // surface as a worker error here, or the 5-min persisted failure
        // cooldown above would block future preloads. The user can retry by
        // toggling Settings → Audio when memory frees up. Acquire the slot
        // at HIGH priority (Whisper is latency-critical).
        const memory = checkMemoryForModelSize(getModelSizeMb(modelId));
        if (!memory.ok) {
            console.warn(
                `[ModelPreloader] skipping preload for ${modelId} — ${describeModelMemoryShortfall(memory)}, measured by ${memory.source} (silent skip, not a worker error)`,
            );
            return;
        }

        // Cancel any in-progress load for a different model. The user picked
        // model A in Settings and then model B while A was still loading: A's
        // worker is inside a native session create, and terminate() there
        // aborted the whole app (and the sentinel it left made the next launch
        // reset the model to the fallback). It is asked to exit instead.
        if (this.loadingWorker) {
            this.retireWorker(this.loadingWorker);
            this.loadingWorker = null;
            this.unwantedLoadingWorker = null;
        }
        // Tear down warm worker for a different model
        if (this.warmWorker) {
            this.retireWorker(this.warmWorker);
            this.warmWorker = null;
            this.warmModelId = null;
        }

        this.loading = true;
        this.pendingModelId = modelId;

        console.log(`[ModelPreloader] Warming worker for ${modelId}...`);

        const workerPath = resolveWhisperWorkerPath();
        // Defensive: a missing/moved workerPath would otherwise throw a
        // cryptic "Worker not constructed" on the next line and leave this
        // instance in a half-loaded state. Bail out cleanly instead.
        if (!workerPath || !fs.existsSync(workerPath)) {
            console.error(`[ModelPreloader] Worker path missing or invalid: ${workerPath}`);
            this.recordFailure(modelId);
            this.loading = false;
            this.pendingModelId = null;
            return;
        }
        // Acquire the shared ONNX slot BEFORE spawning the worker. The release
        // function is wired into the worker's error/exit handlers below — the
        // slot stays held for the lifetime of the worker's session. Always
        // weight 1: Nemotron never reaches this line (the early-return guard
        // at the top of preload() routes it through sharedWorkerRegistry.ts
        // instead), and every other model is one worker = one gate unit —
        // the previous `includes('nemotron') ? 3 : 1` here was dead code.
        // A weight-1 acquisition never rejects (only weight > cap does, per
        // acquireOnnxSlot's contract), so the empty .catch() is genuinely
        // unreachable, kept purely as a chain guard.
        writeLoadSentinel(modelId);
        // Own utility process where that works (utils/modelWorkerHost.ts).
        const w = trackOnnxWorker(spawnModelWorker(workerPath, SPEECH_WORKER), 'stt_preload');
        describeLocalModel(w, speechModelAbout(modelId, () => buildWorkerInitMessage(modelId)));
        this.loadingWorker = w;
        this.attachSlotToWorker(w, acquireOnnxSlot('high', 1));
        w.on('exit', (code) => {
            if (code === 0) {
                clearLoadSentinel(modelId);
            } else {
                this.recordFailure(modelId);
            }
            if (this.loadingWorker === w) {
                this.loadingWorker = null;
                this.pendingModelId = null;
                this.loading = false;
            }
            // Ended while it waited, warm, for a meeting (the system takes such a process
            // when memory is short): handed over anyway, that channel had no text for the
            // whole meeting and no error. The meeting loads the model itself now.
            if (this.warmWorker === w) {
                this.warmWorker = null;
                this.warmModelId = null;
            }
            (w as any).__slotRelease?.();
        });
        w.on('error', () => { (w as any).__slotRelease?.(); });

        w.on('message', (msg: any) => {
            if (msg.type === 'ready') {
                clearLoadSentinel(modelId);
                if (this.unwantedLoadingWorker === w) {
                    // A live channel was starving while this loaded. It is idle
                    // now (ready is posted after the load, with no warm-up
                    // inference), so this is the first safe moment to let go.
                    console.warn(`[ModelPreloader] Preload of ${modelId} finished — releasing it to the waiting STT channel`);
                    this.unwantedLoadingWorker = null;
                    this.loadingWorker = null;
                    this.pendingModelId = null;
                    this.loading = false;
                    this.disposeIdleWorker(w);
                    return;
                }
                console.log(`[ModelPreloader] Worker warm for ${modelId}`);
                this.warmWorker = w;
                this.loadingWorker = null;
                this.warmModelId = modelId;
                this.pendingModelId = null;
                this.loading = false;
                this.watchUnusedCopy();
            } else if (msg.type === 'error') {
                console.warn(`[ModelPreloader] Worker init failed: ${msg.message}`);
                this.recordFailure(modelId);
                clearLoadSentinel(modelId);
                this.repairDamagedModelOnExit(w, modelId, String(msg.message ?? ''));
                this.retireWorker(w);
                this.loadingWorker = null;
                this.pendingModelId = null;
                this.loading = false;
            }
        });

        w.on('error', (err) => {
            console.warn('[ModelPreloader] Worker error:', err.message);
            this.recordFailure(modelId);
            this.loadingWorker = null;
            this.pendingModelId = null;
            this.loading = false;
        });

        w.postMessage(buildWorkerInitMessage(modelId));
    }

    /**
     * Stop a worker this preloader no longer wants. Cooperative — see
     * utils/onnxWorkerShutdown.ts for why terminate() is never used.
     *
     * Its 'message' listener goes first: a `ready` already in the queue would
     * otherwise be accepted as the warm worker for a model nobody asked for
     * any more. 'exit' and 'error' stay, because they are what release the
     * worker's ONNX slot when it has actually gone.
     */
    private retireWorker(w: Worker): void {
        w.removeAllListeners('message');
        retireOnnxWorker(w);
    }

    /**
     * The launch preload is the first thing to load a model after an install or
     * an update, so it is the first to find out that the files are damaged —
     * typically a download cut short before the in-progress marker existed
     * (modelManager.markModelDownloadStarted). It used to record a cooldown and
     * leave them: the model stayed "installed", and the user met the failure at
     * the start of their next meeting, which then had no transcription.
     *
     * Now the damaged files are removed and fetched again in the background,
     * here, at launch. Only for positive evidence of bad bytes — the same
     * classifier the meeting path uses, so memory, network or a missing
     * runtime never deletes a good download.
     *
     * Done on the worker's own exit, not at once: on Windows a file the worker
     * still has open cannot be removed.
     */
    private repairDamagedModelOnExit(w: Worker, modelId: string, message: string): void {
        if (!isCorruptModelError(message)) return;
        w.once('exit', () => {
            try {
                if (!purgeCorruptModel(modelId as WhisperModelId, message)) return;
                // The failure was the files, and they are gone: do not make
                // the repaired model sit out the five-minute cooldown.
                this.clearRecentFailure(modelId);
                const { LocalModelDownloadService, resolveLocalModelProviderName } =
                    require('../../services/LocalModelDownloadService') as typeof import('../../services/LocalModelDownloadService');
                const service = LocalModelDownloadService.getInstance();
                const providerName = resolveLocalModelProviderName(modelId);
                if (!service.hasProvider(providerName)) return;
                console.warn(`[ModelPreloader] ${modelId} was damaged on disk — removed, downloading it again`);
                void service.startWhenReady(providerName, modelId).then((r) => {
                    if (!r.success && !r.alreadyDownloading) {
                        console.warn(`[ModelPreloader] Re-download of ${modelId} could not start:`, r.error);
                    }
                });
            } catch (e) {
                console.warn(`[ModelPreloader] Could not repair damaged model ${modelId}:`, (e as Error)?.message ?? e);
            }
        });
    }

    private recordFailure(modelId: string): void {
        const expiry = Date.now() + RECENT_FAILURE_TTL_MS;
        this.recentFailures.set(modelId, expiry);
        saveRecentFailures(this.recentFailures);
    }

    recordLoadFailure(modelId: string): void {
        this.recordFailure(modelId);
    }

    consumePoisonedLoadSentinel(): WhisperLoadSentinel | null {
        const sentinel = consumePoisonedOnnxLoad('whisper');
        if (sentinel && isSentinelWithinTtl(sentinel)) {
            console.warn(`[ModelPreloader] Previous process exited while loading ${sentinel.modelId}; recording recent-failure cooldown`);
            this.recordFailure(sentinel.modelId);
            return sentinel;
        }
        return null;
    }

    /**
     * Clear the recent-failure entry for a modelId. Called by the
     * local-whisper-reset-to-default IPC after we successfully swap the
     * active model back to the safe fallback — the bad id is no longer
     * active, so the cooldown shouldn't block a future intentional re-select.
     */
    clearRecentFailure(modelId: string): void {
        if (this.recentFailures.delete(modelId)) {
            saveRecentFailures(this.recentFailures);
        }
    }

    /**
     * Hand off the warm worker to a caller and clear the cache.
     * Returns null if no warm worker is available for that model ID.
     *
     * IMPORTANT: removes ALL of the preloader's listeners (`message`,
     * `error`, `exit`) before handoff — not just `message`. Node's
     * EventEmitter fires every registered listener for an event, not just
     * the most recently added one, so leaving the preloader's `error`/`exit`
     * handlers attached means BOTH the preloader's AND the consumer's
     * handler fire on a live-worker error. The preloader's `error`/`exit`
     * handlers call `recordFailure(modelId)` (modelPreloader.ts ~199-232) —
     * so a transient error on the worker AFTER handoff (while
     * LocalWhisperSTT is actively driving it during a live recording)
     * would silently poison the 5-minute recent-failure cooldown for a
     * model that is demonstrably fine (it's mid-session, not failing to
     * load). The NEXT meeting's pre-warm would then silently skip for up
     * to 5 minutes (preload()'s cooldown check at ~133-137), manifesting as
     * "transcription is slow to start" with no visible error. The consumer
     * (LocalWhisperSTT.attachWorkerListeners) installs its own complete
     * message/error/exit handlers immediately after taking the worker, so
     * removing all three preloader listeners here is safe — the worker is
     * never left without error/exit handling. The ONNX slot release
     * (`__slotRelease`, stashed on the worker object) is unaffected by this
     * — it's read by the CONSUMER's own exit/error handlers, not the
     * preloader's removed ones. Mirrors the listener-cleanup pattern in
     * LocalWhisperSTT.beginWorkerTermination.
     */
    /**
     * Ties a (still pending) gate acquisition to a worker. `__slotRelease` is
     * stashed on the worker so takeWarmWorker() can hand the slot off with it.
     *
     * The acquisition resolves asynchronously, so the worker can be given up
     * (yielded, cancelled for another model, crashed) BEFORE its slot arrives.
     * `__slotRelease()` then had nothing to release, and the late slot was
     * attached to a dead worker and held for the rest of the app session — one
     * of the two STT slots gone, so every later meeting lost a channel. Once a
     * worker has been released, a slot that arrives late goes straight back.
     */
    private attachSlotToWorker(w: Worker, acquiring: Promise<() => void>): void {
        let slotRelease: (() => void) | null = null;
        let given = false;
        acquiring.then((release) => {
            if (given) { release(); return; }
            slotRelease = release;
        }).catch(() => { /* unreachable for weight 1 — chain guard only */ });
        (w as any).__slotRelease = () => {
            given = true;
            if (slotRelease) { slotRelease(); slotRelease = null; }
        };
    }

    /**
     * A live STT channel is about to wait for a slot. If the STT budget is
     * exhausted AND this preloader is holding a worker no channel has claimed,
     * give that worker's slot back to the live channel.
     *
     * Why (both live-reproduced 2026-09-21 on real workers, both channels):
     *  - MODEL SWITCH (deterministic): launch warms model A; the user picks
     *    model B in Settings. Nothing re-targets the preloader, so the idle warm
     *    A worker holds one of the two STT slots for the rest of the app
     *    session: in EVERY meeting the mic takes the other slot and the
     *    system-audio channel fails after 20s ("no ONNX session slot became
     *    free") — no interviewer transcript until the app is restarted.
     *  - PRELOAD RACE: a meeting that starts while the launch preload is still
     *    LOADING gets `null` from takeWarmWorker() on both channels (only a
     *    finished load is handed off); the preload then goes warm and strands
     *    its slot the same way.
     *
     * NEVER terminates a worker that is mid-load. The first version of this
     * fix did, and worker.terminate() during the native ONNX session create
     * aborted the WHOLE app (Napi::Error -> SIGABRT, macOS crash report names
     * onnxruntime_binding.node) — the same crash class as the Nemotron
     * teardown. Fake-worker unit tests cannot see that; only a real-worker run
     * did. So:
     *  - idle WARM worker  -> disposed now ('yielded'): it has never been sent
     *    a transcribe, so no native call can be in flight.
     *  - LOADING worker    -> marked unwanted ('deferred') and disposed from
     *    its own 'ready' handler, when it is idle. It KEEPS its slot until
     *    then, so the gate's cap on concurrent native sessions still holds;
     *    the waiting channel is woken by that release and starts a few seconds
     *    late instead of never.
     *
     * Only when the budget is EXHAUSTED: in per-channel mode the system channel
     * can start first, and the mic channel still wants this warm worker.
     *
     * The load sentinel is deliberately NOT touched here: it is one
     * last-writer-wins file per model family, shared with the live channels,
     * and the caller is a cold start that writes its own entry next — clearing
     * here could delete a LIVE channel's crash marker mid-load.
     */
    yieldUnclaimedWorkerIfStarving(): 'yielded' | 'deferred' | 'none' {
        if (!isHighPriorityOnnxBudgetExhausted()) return 'none';
        if (this.warmWorker) {
            const w = this.warmWorker;
            console.warn(`[ModelPreloader] A live STT channel is waiting for a slot — yielding the idle warm worker for ${this.warmModelId}`);
            this.warmWorker = null;
            this.warmModelId = null;
            this.watchUnusedCopy();
            this.disposeIdleWorker(w);
            return 'yielded';
        }
        if (this.loadingWorker) {
            if (this.unwantedLoadingWorker !== this.loadingWorker) {
                console.warn(`[ModelPreloader] A live STT channel is waiting for a slot — the preload of ${this.pendingModelId} will be released as soon as it finishes loading (never terminated mid-load)`);
                this.unwantedLoadingWorker = this.loadingWorker;
            }
            return 'deferred';
        }
        return 'none';
    }

    /**
     * Release an IDLE worker's slot and terminate it. Listeners come off first
     * (same as takeWarmWorker): terminate() exits non-zero, and a teardown we
     * asked for is not a model LOAD FAILURE — it must not arm the persisted
     * 5-minute preload cooldown. Callers guarantee the worker is idle.
     */
    private disposeIdleWorker(w: Worker): void {
        w.removeAllListeners('message');
        w.removeAllListeners('error');
        w.removeAllListeners('exit');
        keepExitTracked(w);
        (w as any).__slotRelease?.();
        // 'error' must keep a listener until the thread has really exited —
        // an unhandled Worker 'error' is an uncaught exception in main.
        w.on('error', () => { /* retired */ });
        retireOnnxWorker(w);
    }

    takeWarmWorker(modelId: string): Worker | null {
        if (this.warmModelId === modelId && this.warmWorker) {
            const w = this.warmWorker;
            w.removeAllListeners('message');
            w.removeAllListeners('error');
            w.removeAllListeners('exit');
            keepExitTracked(w);
            this.warmWorker = null;
            this.warmModelId = null;
            this.watchUnusedCopy();
            console.log(`[ModelPreloader] Handing off warm worker for ${modelId}`);
            return w;
        }
        return null;
    }

    isWarm(modelId: string): boolean {
        return this.warmModelId === modelId && this.warmWorker !== null;
    }

    terminate(): void {
        if (this.loadingWorker) this.retireWorker(this.loadingWorker);
        this.loadingWorker = null;
        this.unwantedLoadingWorker = null;
        if (this.warmWorker) this.retireWorker(this.warmWorker);
        this.warmWorker = null;
        this.warmModelId = null;
        this.pendingModelId = null;
        this.loading = false;
        this.letGoUnused = false;
        this.watchUnusedCopy();
    }
}

export const modelPreloader = new ModelPreloader();
