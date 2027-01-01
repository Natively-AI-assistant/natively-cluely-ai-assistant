/**
 * LocalWhisperSTT — local Whisper / Distil-Whisper / Moonshine STT provider.
 *
 * Dual-channel architecture: Natively captures Mic and System Audio as two
 * completely separate native streams. createSTTProvider() instantiates this
 * class TWICE — once per channel. No diarization model is needed; speaker
 * attribution is free from the hardware.
 *
 * STREAMING DESIGN (closes the latency gap with cloud STT):
 *
 *   Cloud STT providers (Deepgram/Soniox/ElevenLabs) emit *interim*
 *   transcripts every 100–300ms while the user is still speaking. Whisper
 *   wasn't designed for streaming — we approximate it with a per-model
 *   profile (see resolveStreamingProfile):
 *
 *   Whisper / Distil-Whisper path (slow, batch-architected models):
 *     - Tick every 1500ms while a segment is open (after 800ms of audio)
 *     - Apply LocalAgreement-2: only commit text where two overlapping
 *       inferences agree (longest common prefix). Stabilizes flicker.
 *     - First interim emit ~1.5–2.5s after speech starts.
 *
 *   Cohere Transcribe 2 path (encoder-decoder, not streaming): the Whisper
 *     path with its own tick, 750ms for Nano and 1500ms for the 2B model.
 *
 *   Moonshine path (streaming-native, deterministic, ~100ms inference):
 *     - Tick every 750ms after just 400ms of audio
 *     - Skip LA-2 — the model's output is already stable; emit each
 *       cleaned partial directly.
 *     - First interim emit ~400–600ms after speech starts.
 *
 *   Nemotron 3.5 ASR Streaming path (genuinely chunked, cache-aware RNNT):
 *     - Tick every 560ms after 560ms of audio — NOT a tunable polling rate
 *       like the profiles above; 560ms (8960 samples @ 16kHz) is the fixed
 *       chunk size the ONNX export itself was built around.
 *     - Skip LA-2 — same rationale as Moonshine: the worker's per-chunk
 *       greedy RNNT decode is already stable.
 *     - First interim emit ~560ms after speech starts.
 *
 *   When VAD closes the segment (or hits MAX_SEGMENT_MS for a soft commit):
 *     - Run a final pass on the full segment
 *     - Emit { isFinal: true, confidence: 0.9 }
 *     - Reset session state for the next segment
 */

import { EventEmitter } from 'events';
import { Worker } from 'worker_threads';
import { SPEECH_WORKER, spawnModelWorker } from '../utils/modelWorkerHost';
import { resampleToF32 } from './whisper/audioResampler';
import { VadProcessor } from './whisper/vadProcessor';
import { filterHallucination } from './whisper/hallucinationFilter';
import { agreedPrefix } from './whisper/agreementPrefix';
import {
    asShownBefore, quietestPlace, splitWhereSettled, withoutLoop,
    SETTLE_AFTER_SAMPLES, SETTLE_KEEP_SAMPLES, SETTLE_MIN_SAMPLES, SETTLE_RETRY_SAMPLES,
} from './whisper/settledSpeech';
import { isGlossaryEcho } from './sttContextTerms';
import { getModelSizeMb, purgeCorruptModel } from './whisper/modelManager';
import { clearLoadSentinel, modelPreloader, writeLoadSentinel } from './whisper/modelPreloader';
import { buildWorkerInitMessage } from './whisper/inferenceConfig';
import { resolveWhisperWorkerPath } from './whisper/workerPathResolver';
import type { WhisperModelId, WorkerOutMessage } from './whisper/types';
import { acquireOnnxSlotWithin, checkMemoryForModelSize, describeModelMemoryShortfall, type ModelMemoryCheck } from '../utils/onnxThreadConfig';
import { describeLocalModel, retireOnnxWorker, trackOnnxWorker } from '../utils/onnxWorkerShutdown';
import { speechModelAbout } from './whisper/speechModelAbout';
import { classifyLocalModelLoadFailure, describeLocalModelLoadFailure, type LocalModelLoadFailureKind } from './whisper/loadFailure';
import { listMissingVcRuntimeDlls, resolveOnnxBindingDir } from './whisper/windowsVcRuntime';

/**
 * Cold-start deadline for the local model worker's `ready`. Live-reproduced
 * 2026-09-11: the second per-channel parakeet worker on a memory-constrained
 * Mac logged "Loading …" and then nothing, for minutes — every VAD segment
 * queued in pendingAudio, the channel transcribed nothing, and the only
 * symptom was "No speech detected". Env-overridable so tests can shorten it.
 */
const WORKER_READY_TIMEOUT_MS = (() => {
    const n = Number(process.env.NATIVELY_LOCAL_STT_READY_TIMEOUT_MS);
    return Number.isFinite(n) && n > 0 ? n : 120_000;
})();
/** Log once at this point so a slow (but progressing) load is visible in the log. */
const WORKER_SLOW_LOAD_WARN_MS = 30_000;

/**
 * Marker main.ts uses to classify a local-STT start failure as TERMINAL
 * (state 'failed', message shown) instead of a retryable network blip that
 * leaves the channel on "STT reconnecting" forever — nothing restarts a
 * LocalWhisperSTT instance mid-meeting.
 */
export const LOCAL_STT_UNAVAILABLE_CODE = 'local_stt_unavailable';
/** Why it could not start, as the stt_error event may say it: ours, never the engine's words. */
type LocalSttFailure = 'low_memory' | 'no_free_slot' | 'download' | 'load_timeout' | 'worker_stopped' | `load_${LocalModelLoadFailureKind}`;
function markLocalSttUnavailable(err: unknown, reason: LocalSttFailure): Error {
    const e = err instanceof Error ? err : new Error(String(err));
    (e as any).code = LOCAL_STT_UNAVAILABLE_CODE;
    (e as any).reason = reason;
    return e;
}

/**
 * The worker's queue of finals is behind the audio ('behind' message). Not an
 * outage: text still arrives, only late. main.ts counts it toward failover but
 * does not open a gap-recovery outage for it, which would replay the same audio
 * through a second local model on the CPU that is already too slow.
 */
export const LOCAL_STT_BEHIND_CODE = 'local_stt_behind';

/**
 * The ONNX memory floor refused this start. TERMINAL, like the other start
 * failures above: the instance tears itself down and nothing restarts it, so a
 * bare Error (which main.ts files as retryable) left the overlay on
 * "STT reconnecting" for the whole meeting with nothing reconnecting
 * (live-reproduced 2026-09-21 on both channels).
 *
 * Wording is deliberately OS-neutral and network-free: this runs identically on
 * macOS and Windows, and a local engine has no connection to check. It must keep
 * the phrase "insufficient available memory" (pinned by
 * LocalWhisperSpawnFailTeardown2026_07_10) and must NOT contain "unavailable",
 * which sttErrorMapper titles "Service Unavailable ... Trying to reconnect".
 *
 * It reports the measured figure the gate refused on, not only the floor:
 * "under 2GB free" alone could not tell a machine 50 MB short from one with
 * nothing left (issue #707, a 16 GB Windows PC). It formats the check it is
 * handed, never a fresh measurement, so the figure is the one that refused.
 *
 * The probe and the main-process heap go to the log only: they help triage
 * but mean nothing to the user, who quoted "app heap 0.0GB" back as a clue.
 */
function localSttMemoryRefusal(check: ModelMemoryCheck): Error {
    const heapGB = (process.memoryUsage().heapUsed / 1024 ** 3).toFixed(1);
    console.warn(`[LocalWhisperSTT] Memory refusal: ${describeModelMemoryShortfall(check)} (measured by ${check.source ?? 'nothing'}; main heap ${heapGB}GB)`);
    return markLocalSttUnavailable(new Error(
        `Local STT could not start: insufficient available memory (${describeModelMemoryShortfall(check)}). ` +
        `Close other apps to free memory, choose a smaller local model, or use a cloud STT provider.`,
    ), 'low_memory');
}
import { NEMOTRON_AUTO_LANG_ID, resolveNemotronLangId } from './whisper/nemotron/languageTable';
import { acquireSharedNemotronWorker } from './whisper/nemotron/sharedWorkerRegistry';
import { acquireSharedCohereWorker, cohereChannelsShareWorker, isSharedCohereWorkerRunning } from './whisper/cohere/sharedWorker';
import { tinyAsrPack, TINYASR_MEMORY_MARGIN_GB } from './whisper/tinyasr/packs';
import { acquireSharedTinyAsrWorker, isSharedTinyAsrWorkerRunning } from './whisper/tinyasr/sharedWorker';
// The engine's fixed audio window. Imported rather than duplicated as a local
// literal so the streaming gate can never drift out of sync with the value
// NemotronEngine.pushAudio() actually buffers against. melFrontend has no
// eager imports (transformers is loaded lazily inside it), so pulling this
// constant in costs nothing at main-process startup.
import { CHUNK_SAMPLES as NEMOTRON_CHUNK_SAMPLES } from './whisper/nemotron/melFrontend';
import { RECOGNITION_LANGUAGES } from '../config/languages';

export class LocalWhisperSTT extends EventEmitter {
    private readonly modelId: string;
    private inputSampleRate = 48000;
    private language = 'auto';
    // Optional context-biasing prompt sent out-of-band to the worker via
    // `setPrompt` messages. The worker tokenizes once and reuses the IDs
    // for every transcribe (see whisperWorker.ts updatePromptCache). 224
    // Whisper-decoder tokens cap is enforced worker-side. No-op for Moonshine.
    private contextPrompt = '';
    private contextPromptSentToWorker = '';
    // Char-length cap to prevent enormous strings from being copied through
    // worker IPC. ~8KB is well above 224 Whisper tokens (~3-4 chars/token).
    private static readonly PROMPT_MAX_CHARS = 8000;

    // ── Latency telemetry ──────────────────────────────────────────────
    // Perceived latency tracking. Two metrics:
    //   firstPartial = ms from VAD opening a segment → first agreed/committed
    //                  prefix emit (LocalAgreement-2 needs two streaming ticks
    //                  to converge, so this is NOT "first inference time").
    //   final        = ms from VAD opening a segment → final transcript emit.
    // Boundary detection uses VadProcessor.currentSegmentId() (monotonic
    // counter) instead of boolean edges on isInSpeech() — boolean edges miss
    // open+close-in-one-push and close+open-in-one-push patterns.
    private trackedSegmentId = 0;
    private segmentOpenedAt = 0;
    private firstPartialEmittedForSegment = 0;
    private firstPartialLatencies: number[] = [];
    private finalLatencies: number[] = [];
    private static readonly LATENCY_WINDOW = 100;
    private static readonly LATENCY_LOG_EVERY = 20;
    // Sanity clamp: any latency outside this range is treated as a tracking
    // bug (e.g. clock issue, missed segment id) and discarded so it can't
    // pollute p95/p99.
    private static readonly LATENCY_MAX_MS = 60_000;
    private latencyLogCounter = 0;
    // Optional channel label ('mic' / 'system') — disambiguates log lines
    // when both LocalWhisperSTT instances run the same model.
    private channelLabel = '';
    private worker: Worker | null = null;
    // Cold-start readiness deadline — see WORKER_READY_TIMEOUT_MS.
    private workerReadyTimer: NodeJS.Timeout | null = null;
    // Bumped by every spawn and every stop(): a slot wait that settles after
    // stop() (or after a restart) must neither spawn an orphan worker nor
    // tear down the NEXT session with its stale rejection.
    private spawnGeneration = 0;
    // spawnWorker() calls that have not settled yet. While one is pending the
    // worker may not exist at all (waiting for a download, an ONNX slot, or —
    // Nemotron — the whole shared-worker load), and speech that closes in that
    // window has to be QUEUED, not dropped. A counter, not a flag: a stop()
    // followed by a start() overlaps the old spawn with the new one.
    private spawnsInFlight = 0;
    private workerSlowLoadTimer: NodeJS.Timeout | null = null;
    private workerSpawnedAt = 0;
    private vad: VadProcessor | null = null;
    private isActive = false;
    // Cross-loader ONNX gate slot. Acquired in spawnWorker() before posting
    // init; released in worker error/exit handlers so other ONNX consumers
    // (LocalReranker / LocalEmbeddingProvider) can take
    // the slot promptly. Whisper uses priority 'high' so its streaming loop
    // acquires before queued normal-priority consumers.
    private slotRelease: (() => void) | null = null;
    private taskCounter = 0;
    private workerReady = false;
    private isDrainingFinals = false;
    private drainingFinalsInFlight = 0;
    /** Final (non-streaming) transcribe tasks posted and not yet answered, whatever the answer. */
    private finalTasksOutstanding = 0;
    // Pending audio waiting for the worker to become ready. Always finals —
    // streaming partials are never queued (they're best-effort and only fire
    // while a segment is open AND the worker is ready).
    private pendingAudio: Array<{ audio: Float32Array; nemotronReset: boolean }> = [];
    /** Workers whose termination WE requested — their non-zero exit is not a crash. */
    private expectedWorkerExits = new WeakSet<Worker>();

    // nemotron-rnnt only: how many samples of the CURRENT open VAD segment have
    // already been sent to the (stateful) worker engine. Reset to 0 at every
    // segment boundary (see dispatchFinal). Always 0 for every other model,
    // which ignores this field entirely and keeps sending the full cumulative
    // buffer every tick, as before.
    private nemotronSentSamples = 0;
    // A TinyASR pack that streams answers each interim pass with how much of the
    // segment it has read, and the next pass sends only what follows. 0, or
    // another segment: the whole of it. Sending all of it three times a second
    // left some 40 MB of copies waiting to be collected in the worker.
    private heardOfSegment = { id: -1, samples: 0 };
    /** The segment the interim pass under way is about. */
    private streamingSegmentId = -1;
    private readonly isNemotronModel: boolean;
    private readonly isParakeetModel: boolean;
    private readonly isCohereModel: boolean;
    private readonly isTinyAsrModel: boolean;
    /**
     * This instance's worker comes from the shared-worker registry and may be
     * serving the other audio channel too: always for Nemotron, and for Cohere
     * Transcribe when its channels share a worker (cohere/sharedWorker.ts).
     *
     * It decides four things and nothing else: how the worker is acquired,
     * that worker messages are filtered by channel, that only this instance's
     * own listeners are ever removed, and that stopping releases the channel
     * instead of stopping the worker. The `nemotron*` fields below that carry
     * the channel id, the release and the handler references serve both.
     * Everything else that asks `isNemotronModel` is about how Nemotron
     * streams audio, and does not apply to Cohere.
     */
    private readonly sharesWorker: boolean;

    // Dual-channel Nemotron only. The channel identity this instance
    // registered with the shared worker (see
    // ./whisper/nemotron/sharedWorkerRegistry.ts) — reuses `channelLabel`
    // ('mic'/'system', set via setChannel() by main.ts right after
    // construction for every STT provider including Nemotron). Falls back to
    // a generated id if channelLabel is ever empty (defensive — real app
    // flow always sets it before start(), confirmed via main.ts's
    // createSTTProvider()). Used both to route worker messages to the
    // correct engine/chain and to filter incoming worker messages that
    // belong to the OTHER channel sharing this same worker (see
    // attachWorkerListeners below).
    private nemotronChannelId: string | null = null;
    // The registry's release() for this channel — decrements its refcount on
    // the shared worker; the worker itself only actually terminates once
    // every channel has released. Null for every non-Nemotron model (those
    // never call acquireSharedNemotronWorker at all).
    private nemotronWorkerRelease: (() => void) | null = null;

    // Dual-channel Nemotron only. The EXACT handler function references this
    // instance attached to the (possibly SHARED) worker via attachWorkerListeners(),
    // so beginWorkerTermination() can remove ONLY this instance's own listeners
    // via worker.off(event, handler) — never removeAllListeners(), which would
    // also strip the other channel's listeners and sharedWorkerRegistry.ts's
    // own listener off the same shared Worker object. Null for every
    // non-Nemotron model (those workers are never shared, so removeAllListeners
    // remains correct and simpler for them).
    private nemotronMessageHandler: ((msg: WorkerOutMessage) => void) | null = null;
    private nemotronErrorHandler: ((err: Error) => void) | null = null;
    private nemotronExitHandler: ((code: number) => void) | null = null;

    // nemotron-rnnt only: resolved NVIDIA PROMPT_DICTIONARY lang_id (see
    // ./whisper/nemotron/languageTable.ts), derived from `this.language` via
    // resolveAndApplyNemotronLanguage(). Defaults to 0 — the same value
    // NemotronEngine's own DEFAULT_LANG_ID falls back to (English,
    // task-11-fix1-report.md) — so an instance that's never had its language
    // explicitly (re)resolved still matches the engine's built-in default,
    // not an arbitrary sentinel. Ignored entirely by every other model.
    private nemotronLangId = 0;
    // Last langId actually pushed to the CURRENT worker, so
    // maybePushNemotronLangToWorker only posts on real change (same
    // "only on change" convention as contextPromptSentToWorker /
    // maybePushPromptToWorker). Reset to null in beginWorkerTermination —
    // a future worker starts without this state applied and must be re-sent.
    private nemotronLangIdSentToWorker: number | null = null;

    // Gap-flush: ensures a segment closes even if Rust SilenceSuppressor
    // stops sending audio before VAD's hangover completes.
    private gapFlushTimer: ReturnType<typeof setTimeout> | null = null;
    private static readonly GAP_FLUSH_MS = 400;
    /** F-205: bounds the "keep the worker alive to drain finals" path in
     *  stop(). Every other release path is worker-reply-driven, so a worker
     *  that never replies (hung ONNX inference) would otherwise leak both the
     *  worker AND the shared ONNX semaphore slot for the rest of the session. */
    private drainWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
    /** Upper bound on the post-stop final drain. Generous relative to a normal
     *  whisper pass; this exists only to catch a wedged worker. */
    private static readonly DRAIN_WATCHDOG_MS = 15_000;

    /**
     * Meeting end: how long the meeting waits for this channel's last sentence
     * (hasPendingWork) before it stops the channel and saves the transcript.
     * The same limit the drain above gives a final pass.
     *
     * A local model answers only when its pass has run, which for the last
     * sentence is seconds after Stop, not the 250 ms a streaming provider
     * needs. Without the wait the meeting was saved first and stop() then
     * ended the worker with that pass in flight: the last sentence was in
     * no transcript (Cohere 2B lost the last 12 s spoken, macOS 2026-12-16;
     * with Nano only the interviewer's last interim hid the same loss).
     *
     * Twice as long on a shared Cohere worker: this channel's last pass runs
     * after the other channel's, so it can take two passes to arrive (2B on a
     * busy machine: 7.8 s a pass).
     */
    get meetingEndWaitMs(): number {
        return LocalWhisperSTT.DRAIN_WATCHDOG_MS * (this.waitsBehindOtherChannel ? 2 : 1);
    }

    // Streaming inference loop state.
    // Self-chaining setTimeout (not setInterval) so the delay can adapt at
    // each tick — the worker can be slower than STREAMING_INTERVAL_MS for
    // larger models (whisper-medium ~3-5s, whisper-large ~5-10s); piling up
    // ticks against an in-flight inference just churns the JS event loop.
    private streamingTimer: ReturnType<typeof setTimeout> | null = null;
    // Tuned per model family at construction time (see resolveStreamingProfile).
    private readonly streamingIntervalBaseMs: number;
    private readonly streamingMinAudioMs: number;
    private readonly skipAgreement: boolean;
    private static readonly STREAMING_INTERVAL_MAX_MS = 12000;
    private static readonly MAX_SEGMENT_MS = 14000;       // soft-commit before VAD's 15s hard-flush
    /** How long a cold start may wait for a shared ONNX session before failing loudly. */
    private static readonly ONNX_SLOT_WAIT_MS = 20_000;
    // Backoff: count consecutive ticks where we couldn't dispatch (worker
    // busy or no open segment with enough audio). After 3 in a row, double
    // the next delay; reset to base on a successful dispatch.
    private streamingStallCount = 0;
    private streamingNextDelayMs = 0; // set in constructor from streamingIntervalBaseMs
    // Watchdog: if the worker takes longer than this on an in-flight streaming
    // task we assume it's stuck (hypothesis: GPU lock, deadlock, dead pointer)
    // and force-clear the in-flight state so the loop can recover. Without
    // this, a stuck worker permanently pins streamingTaskInFlight=true and
    // every subsequent tick is a no-op stall (transcription appears to stop
    // after 3-4 questions once the worker gets wedged).
    private streamingWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
    private static readonly STREAMING_WATCHDOG_MS = 30000;

    // Cohere Transcribe on a worker shared with the other audio channel
    // (cohere/sharedWorker.ts). The two time limits above (the streaming
    // watchdog and the drain after stop()) were sized for a worker of this
    // channel's own, where a late answer can only mean a slow or wedged run
    // of ITS task. On a shared worker a task also waits for the other
    // channel's passes, and on a busy computer that wait alone passed 15 s
    // (17.6 s measured, 2026-12-16), which would have dropped the last
    // sentence of a meeting from a worker that was working.
    //
    // So for such a channel the limits measure the WORKER's silence, not this
    // task's wait: when a limit comes up and the worker has posted anything,
    // to either channel, within the limit, the limit runs on from that
    // message. A wedged worker is silent to everyone, so it is still caught
    // after the same 15 s / 30 s of silence. The wait is capped at
    // SHARED_WAIT_CEILING_FACTOR times the limit, so a reply that never
    // comes cannot hold the channel (and through it the worker and its ONNX
    // slot) for good. The factor is a choice, not a measurement.
    //
    // Nemotron shares a worker too and is left as it was: its passes are a
    // fraction of a second and its limits have never been reported short.
    private readonly waitsBehindOtherChannel: boolean;
    /** When the shared worker last posted a message, to any channel. */
    private sharedWorkerHeardAt = 0;
    private static readonly SHARED_WAIT_CEILING_FACTOR = 4;

    // LocalAgreement-2 state. We hold the last partial transcript, and when
    // the next partial arrives we emit the longest common prefix as the
    // "stable" interim. The lastEmittedText is what we've already shown.
    private lastPartialText = '';
    private lastEmittedText = '';
    // Long speech (whisper/settledSpeech.ts): the words of the open segment that are
    // settled, and how many of its samples they stand for. Live passes get the sound
    // after them; the final still gets the whole segment.
    private readonly settlesLongSpeech: boolean;
    private readonly cutsLoops: boolean;
    private settledText = '';
    private settledSamples = 0;
    /** The pass on its way asks for the words before this sample, to settle them; 0: an ordinary one. */
    private settling = 0;
    /** No new try before the open segment is this long. */
    private settleFrom = 0;
    /** The end of the sound the last live text came from. */
    private liveSamples = 0;
    private livePassSamples = 0;
    /** The segment all of these belong to. */
    private settledSegmentId = 0;
    private streamingTaskInFlight = false;
    private streamingTaskId: string | null = null;
    /** Log-throttle state for a deterministic worker error repeating per audio window. */
    private lastWorkerErrorMessage: string | null = null;
    private repeatedWorkerErrorCount = 0;

    constructor(modelId: string) {
        super();
        this.modelId = modelId;
        this.isNemotronModel = LocalWhisperSTT.isNemotronModelId(modelId);
        this.isParakeetModel = LocalWhisperSTT.isParakeetModelId(modelId);
        this.isCohereModel = LocalWhisperSTT.isCohereModelId(modelId);
        this.isTinyAsrModel = LocalWhisperSTT.isTinyAsrModelId(modelId);
        this.sharesWorker = this.isNemotronModel || this.isTinyAsrModel || (this.isCohereModel && cohereChannelsShareWorker(modelId));
        this.waitsBehindOtherChannel = this.sharesWorker && !this.isNemotronModel;

        // Tune the streaming loop for this specific model's characteristics.
        // Moonshine: ~100ms inference, deterministic single-pass output, no
        // 30s padding. We can poll faster, dispatch on shorter audio, and
        // skip LocalAgreement-2's two-pass stability check (which adds an
        // entire tick of latency).
        // Whisper / Distil-Whisper: ~500ms-5s inference, conservative
        // params, LA-2 needed for stability.
        const profile = LocalWhisperSTT.resolveStreamingProfile(modelId);
        this.streamingIntervalBaseMs = profile.intervalMs;
        this.streamingMinAudioMs = profile.minAudioMs;
        this.skipAgreement = profile.skipAgreement;
        // Cohere: a pass costs as much as the sound is long, and the live text stays as good (seven
        // talks, Nano, 2026-12-29: 0.8 % of the words shown were wrong before, 0.9 % now, a quarter
        // less processor time). Not Moonshine: a small gain, and 6.2 % wrong instead of 5.1 %. Not
        // Whisper: its encoder costs the same for one second as for thirty. Nemotron gets each
        // sound once. Parakeet was not measured.
        this.settlesLongSpeech = LocalWhisperSTT.isCohereModelId(modelId);
        this.cutsLoops = this.settlesLongSpeech || modelId.toLowerCase().includes('moonshine');
        this.streamingNextDelayMs = this.streamingIntervalBaseMs;
        console.log(`[LocalWhisperSTT] streaming profile for ${modelId}: interval=${profile.intervalMs}ms minAudio=${profile.minAudioMs}ms skipAgreement=${profile.skipAgreement}`);
    }

    private static isNemotronModelId(modelId: string): boolean {
        return modelId.toLowerCase().includes('nemotron');
    }

    private static isParakeetModelId(modelId: string): boolean {
        return modelId.toLowerCase().includes('parakeet');
    }

    private static isCohereModelId(modelId: string): boolean {
        return modelId.toLowerCase().includes('cohere-transcribe');
    }

    private static isTinyAsrModelId(modelId: string): boolean {
        return modelId.toLowerCase().includes('tinyasr');
    }

    /**
     * Per-model streaming-loop profile. Faster, more aggressive parameters
     * for streaming-class models (Moonshine) — they finish each pass in
     * <200ms and produce stable output, so we can poll often and emit
     * partials directly without LocalAgreement-2's two-pass confirmation.
     */
    private static resolveStreamingProfile(modelId: string): { intervalMs: number; minAudioMs: number; skipAgreement: boolean } {
        // Loose match — covers `onnx-community/moonshine-*`, `usefulsensors/
        // moonshine-*`, and any future fork that keeps "moonshine" in the
        // path. Falls back to Whisper-safe defaults on no match.
        // TODO: validate the 750/400 numbers against measured first-partial
        // p50 once a Moonshine model is downloaded; expect <600ms.
        if (modelId.toLowerCase().includes('moonshine')) {
            return { intervalMs: 750, minAudioMs: 400, skipAgreement: true };
        }
        // Nemotron 3.5 ASR Streaming (sessionLayout: 'nemotron-rnnt' in
        // MODEL_CATALOG) — the ONLY model in this catalog with genuinely
        // chunked streaming inference: the ONNX export itself processes
        // audio in fixed 8960-sample (560ms @ 16kHz) chunks with cross-call
        // cache state (NemotronEngine.pushAudio, worker-side). Unlike
        // Moonshine's 750ms figure (a tunable polling rate chosen for
        // measured first-partial latency), 560ms here is NOT tunable — it's
        // dictated by the export's chunk size, so intervalMs/minAudioMs are
        // both pinned to it rather than picked independently. Skips
        // LocalAgreement-2 for the same reason as Moonshine: the worker's
        // per-chunk greedy RNNT decode is already stable, so there's no
        // ambiguous partial to stabilize across two passes.
        //
        // NOTE: `minAudioMs` is ADVISORY for this model — streamingTick() gates
        // Nemotron on the pending DELTA reaching one whole CHUNK_SAMPLES window
        // instead, because the generic duration gate measures the whole segment
        // while the payload is only the new tail. It is kept equal to the chunk
        // duration so the two agree, but changing it here will NOT change
        // dispatch cadence; change the gate in streamingTick(). `intervalMs`
        // remains live — it is how often the gate is re-evaluated.
        if (LocalWhisperSTT.isNemotronModelId(modelId)) {
            // intervalMs is HALF the chunk duration, not equal to it. The tick
            // only decides whether a whole chunk is pending; polling at exactly
            // the chunk duration means a chunk that completes just after a tick
            // waits a further full 560ms before dispatch — up to 1120ms of
            // audio sitting idle before inference starts. Polling at 280ms
            // halves that worst case. Ticks that find less than a chunk are
            // free (one peek and a subtraction) and no longer count as stalls,
            // so a faster poll costs nothing.
            return { intervalMs: 280, minAudioMs: 560, skipAgreement: true };
        }
        if (LocalWhisperSTT.isParakeetModelId(modelId)) {
            return { intervalMs: 500, minAudioMs: 400, skipAgreement: true };
        }
        // Cohere Transcribe 2 (cohere/cohereTranscribeEngine.ts) is not
        // streaming: like Whisper, every interim pass transcribes the whole
        // open segment again, so the interval is set by what a pass costs.
        // Measured on an Apple M4, 4 threads (2026-12-16): Nano 0.2 s for 3 s
        // of audio and 0.5-1 s for 10 s; the 2B model about five times that
        // (1 s for 3 s, 2.6-3.9 s for 10 s). A pass still running when the next
        // tick comes is not doubled up (streamingTaskInFlight), and the worker
        // runs finals first.
        //
        // LocalAgreement-2 stays on, as for Whisper. On audio cut mid-sentence
        // the decoder finishes the sentence itself: Nano, on the first 2 s of
        // "Congress began funding the Obscenity Initiative in fiscal 2005",
        // returned "Congress began funding the upstairs." Only the words two
        // passes in a row agree on are shown.
        if (LocalWhisperSTT.isCohereModelId(modelId)) {
            return modelId.toLowerCase().includes('nano')
                ? { intervalMs: 750, minAudioMs: 500, skipAgreement: false }
                : { intervalMs: 1500, minAudioMs: 800, skipAgreement: false };
        }
        // TinyASR (tinyasr/tinyAsrEngine.ts). A pack that streams takes speech in
        // steps of 320 ms and never takes a word back, so each pass is shown as
        // it is. With the others the first passes of a sentence take 20 to
        // 100 ms, so its first words come as soon as Parakeet's; later passes
        // read more audio and are spaced by what they took (interimPauseMs).
        // LocalAgreement-2 stays on for them: a word cut by the end of the audio
        // is guessed ("Kubernetes club" for "Kubernetes cluster") and corrected
        // by the next pass.
        if (LocalWhisperSTT.isTinyAsrModelId(modelId)) {
            return tinyAsrPack(modelId)?.streams
                ? { intervalMs: 320, minAudioMs: 400, skipAgreement: true }
                : { intervalMs: 500, minAudioMs: 400, skipAgreement: false };
        }
        return { intervalMs: 1500, minAudioMs: 800, skipAgreement: false };
    }

    /**
     * How long to wait after an interim pass that took `passMs`, for a worker
     * that reports it (TinyASR). A pack that does not stream reads the whole
     * open segment again each time, so without this the cost grows with the
     * sentence. A pack that streams never gets past `baseMs`.
     *
     * Eight times the pass keeps live text to about a ninth of one core while
     * someone speaks. Until the segment has text on screen (`textShown`) it is
     * four times, or a slow computer shows its first words late. Simulated over
     * real speech (2026-12-30), for an Apple M5 Pro and for one three times
     * slower, about an 11th-generation Intel i5:
     *
     *                      core    first words after
     *   M5 Pro             11%     2.2 s
     *   three times slower 15%     2.5 s
     *   ... always x8      13%     2.9 s
     *   ... fixed 500 ms   36%     2.4 s
     *
     * The limit of 3 s keeps the text moving on a computer slower still, where
     * it then costs more.
     */
    static interimPauseMs(passMs: number, baseMs: number, textShown: boolean): number {
        return Math.min(3000, Math.max(baseMs, passMs * (textShown ? 8 : 4)));
    }

    setSampleRate(rate: number): void { this.inputSampleRate = rate; }
    setAudioChannelCount(_count: number): void {}
    setRecognitionLanguage(key: string): void {
        this.language = key || 'auto';
        if (this.isNemotronModel) this.resolveAndApplyNemotronLanguage();
        if (this.isParakeetModel) this.resolveAndApplyParakeetLanguage();
        if (this.isCohereModel) this.resolveAndApplyCohereLanguage();
        if (this.isTinyAsrModel) this.resolveAndApplyTinyAsrLanguage();
    }
    setCredentials(_credPath: string): void {}

    /**
     * Optional human-readable channel label (e.g. 'mic', 'system') for log
     * disambiguation when both LocalWhisperSTT instances use the same model.
     */
    setChannel(label: string): void { this.channelLabel = (label ?? '').trim(); }

    /**
     * Set a context-biasing prompt (proper nouns, jargon, attendee names).
     * Pushed to the worker out-of-band only when the value actually changes.
     * Empty string disables biasing. Worker truncates to 224 Whisper tokens
     * (front of string preserved) and skips entirely for Moonshine. Safe to
     * call mid-stream — the worker applies the new prompt to subsequent
     * transcribes only; the in-flight one continues with the previous cache.
     */
    setContext(prompt: string): void {
        let trimmed = (prompt ?? '').trim();
        if (trimmed.length > LocalWhisperSTT.PROMPT_MAX_CHARS) {
            trimmed = trimmed.slice(0, LocalWhisperSTT.PROMPT_MAX_CHARS);
        }
        this.contextPrompt = trimmed;
        this.maybePushPromptToWorker();
    }

    private maybePushPromptToWorker(): void {
        if (!this.worker || !this.workerReady) return; // pushed in flushPending after ready
        if (this.contextPrompt === this.contextPromptSentToWorker) return;
        this.worker.postMessage({ type: 'setPrompt', prompt: this.contextPrompt });
        this.contextPromptSentToWorker = this.contextPrompt;
    }

    /**
     * nemotron-rnnt only: resolves `this.language` (the app's internal
     * settings key, e.g. 'english-us' / 'french' / 'auto' — see
     * electron/config/languages.ts's RECOGNITION_LANGUAGES, keyed by that
     * same `code` field, not raw BCP-47) to its BCP-47 locale, then to a
     * NVIDIA PROMPT_DICTIONARY lang_id via resolveNemotronLangId(). Called
     * from setRecognitionLanguage() whenever the language changes (including
     * at construction time — createSTTProvider() in main.ts calls
     * setRecognitionLanguage() immediately after `new LocalWhisperSTT(...)`,
     * before start() or any listener is attached).
     *
     * 'auto' → the model's own Auto prompt (NEMOTRON_AUTO_LANG_ID, 101), never
     * fail-closed: 'auto' is the default setting and a real "Auto Detect" entry,
     * and createSTTProvider() passes the raw persisted value here at
     * construction. Until 2026-11-18 it was sent as English (lang_id 0), which
     * turned every other language into empty text or gibberish.
     *
     * Fail-closed (per the design doc's error-handling section) for
     * everything else unmapped: any of the 21 non-"transcription-ready"
     * locales, or a RECOGNITION_LANGUAGES key with no BCP-47 mapping at all
     * — does NOT silently fall back to English. `nemotronLangId` is left at
     * whatever it last successfully resolved to (defaulting to 0/English,
     * matching NemotronEngine's own DEFAULT_LANG_ID, until the first
     * successful resolution), and an 'error' is surfaced via the same event
     * this class already uses for other unrecoverable-config problems (e.g.
     * spawnWorker's ONNX-slot failure path, the streaming-watchdog path
     * above).
     */
    private resolveAndApplyNemotronLanguage(): void {
        const attemptedKey = this.language;
        // Auto Detect has its own prompt id; sending English here turned every
        // other language into empty text or gibberish (see NEMOTRON_AUTO_LANG_ID).
        if (attemptedKey === 'auto') {
            this.nemotronLangId = NEMOTRON_AUTO_LANG_ID;
            this.maybePushNemotronLangToWorker();
            return;
        }
        const effectiveKey = attemptedKey;
        const bcp47 = RECOGNITION_LANGUAGES[effectiveKey]?.bcp47;
        const langId = bcp47 ? resolveNemotronLangId(bcp47) : null;
        if (langId === null) {
            // Deferred via setImmediate, not emitted synchronously: this
            // method can run during construction, synchronously inside
            // setRecognitionLanguage(), BEFORE createSTTProvider() (main.ts)
            // has wired an 'error' listener on the returned instance — a
            // synchronous emit here with no listener yet attached would
            // throw per Node's EventEmitter contract (unhandled 'error'
            // event) and crash STT provider creation outright. Deferring one
            // tick lets the caller's synchronous listener-wiring finish
            // first, matching how every other 'error' emit in this class is
            // already reached only via an async callback (worker message,
            // timer, promise rejection) scheduled well after construction.
            const keptLangId = this.nemotronLangId;
            setImmediate(() => {
                this.emit('error', new Error(
                    `Nemotron STT: recognition language "${attemptedKey}"` +
                    (bcp47 ? ` (resolved locale "${bcp47}")` : ' (no BCP-47 mapping found)') +
                    ' is not in the transcription-ready set — keeping the previous Nemotron ' +
                    `language (lang_id=${keptLangId}) rather than silently falling back to English.`,
                ));
            });
            return;
        }
        this.nemotronLangId = langId;
        this.maybePushNemotronLangToWorker();
    }

    private maybePushNemotronLangToWorker(): void {
        if (!this.worker || !this.workerReady) return; // pushed in flushPending after ready
        if (this.nemotronLangId === this.nemotronLangIdSentToWorker) return;
        this.worker.postMessage({ type: 'setLanguage', langId: this.nemotronLangId, channelId: this.nemotronChannelId });
        this.nemotronLangIdSentToWorker = this.nemotronLangId;
    }

    /**
     * Cohere Transcribe 2 only: a recognition language outside the 14 the
     * model was trained on (cohere/languages.ts) is reported and replaced by
     * 'auto', the model's own detection. Settings offers only the 14, so this
     * is a setting saved for another model. The language itself travels with
     * every transcribe message; there is nothing to push to the worker.
     */
    private resolveAndApplyCohereLanguage(): void {
        const attemptedKey = this.language;
        const { resolveCohereLanguage } = require('./whisper/cohere/languages');
        if (resolveCohereLanguage(attemptedKey) !== undefined) return;
        setImmediate(() => {
            this.emit('error', new Error(
                `Cohere Transcribe STT: recognition language "${attemptedKey}"` +
                ' is not one of the 14 languages this model supports. Using automatic language detection instead.',
            ));
        });
        this.language = 'auto';
    }

    /**
     * TinyASR only: the same rule as Cohere above, for the languages of the
     * installed pack (tinyasr/packs.ts).
     */
    private resolveAndApplyTinyAsrLanguage(): void {
        const attemptedKey = this.language;
        const { resolveTinyAsrLanguage } = require('./whisper/tinyasr/packs');
        if (resolveTinyAsrLanguage(this.modelId, attemptedKey) !== undefined) return;
        setImmediate(() => {
            this.emit('error', new Error(
                `TinyASR STT: recognition language "${attemptedKey}"` +
                ' is not in this language pack. Using automatic language detection instead.',
            ));
        });
        this.language = 'auto';
    }

    private resolveAndApplyParakeetLanguage(): void {
        const attemptedKey = this.language;
        if (!attemptedKey || attemptedKey === 'auto') return;
        // Parakeet v2 is English-only: like every other English-only model,
        // Settings locks its language to the English variants and the worker
        // ignores the key, so there is no 25-language check to apply.
        const { isEnglishOnlyLocalModel } = require('./whisper/modelLanguageSupport');
        if (isEnglishOnlyLocalModel(this.modelId)) return;
        const { RECOGNITION_LANGUAGES } = require('../config/languages');
        const entry = RECOGNITION_LANGUAGES[attemptedKey];
        const iso = entry?.iso639 || attemptedKey.split('-')[0].toLowerCase();
        const { PARAKEET_TDT_SUPPORTED_ISO639 } = require('./whisper/modelLanguageSupport');
        if (!PARAKEET_TDT_SUPPORTED_ISO639.has(iso)) {
            setImmediate(() => {
                this.emit('error', new Error(
                    `Parakeet STT: recognition language "${attemptedKey}"` +
                    (iso ? ` (${iso})` : '') +
                    ' is not in the 25 supported European languages — keeping "auto" multilingual detection rather than an unsupported language.',
                ));
            });
            this.language = 'auto';
            return;
        }
        if (this.worker && this.workerReady) {
            this.worker.postMessage({ type: 'setLanguage', language: this.language, channelId: this.channelLabel || 'default' });
        }
    }

    start(): void {
        if (this.isActive) return;
        // Restarted while the previous stop() still holds the worker for its
        // last sentence. Give that hold back first. The sentence still in
        // flight belongs to the meeting that ended; it is dropped, which is
        // what the drain limit would have done with it.
        //
        // A SHARED worker (Nemotron, or Cohere Transcribe with shared
        // channels): spawnWorker joined it a second time under the same
        // channel id and the old drain limit stayed armed: when it came up it
        // compared workers, found the same shared one, and closed the channel
        // the NEW meeting was using, 15 s in and without an error. The first
        // hold was never released either, so the worker outlived every meeting.
        //
        // A worker of this channel's own: the new one and its slot were put
        // over it, so the drain limit found another worker and left. The old
        // model stayed loaded and kept one of the two speech slots until the
        // app was restarted, and in every later meeting the system-audio
        // channel failed after 20 s (two Windows PCs on 3.3.3, 2026-12-25).
        //
        // Its last sentence came out in the new meeting, as did speech that
        // still waited for the model to load (2026-12-24).
        if (this.worker) this.beginWorkerTermination(this.worker);
        this.pendingAudio = [];
        this.isDrainingFinals = false;
        this.drainingFinalsInFlight = 0;
        this.isActive = true;
        this.vad = new VadProcessor();
        this.spawnsInFlight++;
        this.spawnWorker().finally(() => {
            this.spawnsInFlight = Math.max(0, this.spawnsInFlight - 1);
        }).catch((err) => {
            // Gate refusal or worker spawn failure (e.g. insufficient memory for
            // the ONNX session). There is NO retry path, so we must NOT leave a
            // live streaming loop + VAD churning with worker=null — that silently
            // drops every audio segment (dispatchFinal early-returns on !worker)
            // and leaks a self-chaining 12s streaming timer for the whole session.
            // Tear the instance back down to a clean inactive no-op (write() then
            // no-ops on !isActive/!vad) and surface the error so the supervisor
            // can fall back to cloud STT.
            console.error('[LocalWhisperSTT] spawnWorker failed:', err);
            this.stopStreamingLoop();
            if (this.gapFlushTimer) {
                clearTimeout(this.gapFlushTimer);
                this.gapFlushTimer = null;
            }
            this.vad = null;
            this.isActive = false;
            this.workerReady = false;
            // Speech queued while the spawn was pending has nowhere to go.
            this.pendingAudio = [];
            this.emit('error', err instanceof Error ? err : new Error(String(err)));
        });
        this.startStreamingLoop();
    }

    stop(): void {
        if (!this.isActive) return;
        this.isActive = false;
        this.spawnGeneration++;
        this.clearWorkerReadyDeadline();

        this.stopStreamingLoop();
        if (this.gapFlushTimer) {
            clearTimeout(this.gapFlushTimer);
            this.gapFlushTimer = null;
        }

        if (this.vad) {
            const segs = this.vad.flush();
            this.vad = null;
            this.isDrainingFinals = true;
            segs.forEach(s => this.dispatchFinal(s.samples));
        }

        this.resetAgreementState();

        // Print one final latency summary for the just-ended session, then
        // reset windows so the next start() starts with a clean slate.
        if (this.firstPartialLatencies.length > 0 || this.finalLatencies.length > 0) {
            this.logLatencySummary();
        }
        this.firstPartialLatencies = [];
        this.finalLatencies = [];
        this.segmentOpenedAt = 0;
        this.firstPartialEmittedForSegment = 0;
        this.trackedSegmentId = 0;
        this.latencyLogCounter = 0;

        const w = this.worker;
        if (w) {
            const shouldKeepWorkerForFinals = this.isDrainingFinals && (this.pendingAudio.length > 0 || this.drainingFinalsInFlight > 0);
            if (shouldKeepWorkerForFinals) {
                // F-205: bound the drain. The release paths from here on are
                // all worker-reply-driven ('result'/'error'/flushPending), and
                // dispatchFinal() clears the streaming watchdog — so a worker
                // wedged inside ONNX inference would keep this.slotRelease
                // held forever. acquireOnnxSlot is an unbounded semaphore with
                // no timeout, so the NEXT meeting's spawnWorker would await it
                // for the rest of the app session with no 'error' emitted and
                // no banner, taking the local embedder/reranker/intent
                // classifier down with it.
                if (this.drainWatchdogTimer) clearTimeout(this.drainWatchdogTimer);
                const drainingSince = Date.now();
                const onLimit = () => {
                    this.drainWatchdogTimer = null;
                    if (this.worker !== w) return; // drain completed normally
                    const graceMs = this.sharedWorkerGraceMs(LocalWhisperSTT.DRAIN_WATCHDOG_MS, drainingSince);
                    if (graceMs > 0) {
                        // A shared Cohere worker that is still answering the
                        // other channel: the last sentence is waiting its
                        // turn. Leaving now would throw it away.
                        armDrainWatchdog(graceMs);
                        return;
                    }
                    console.warn(
                        `[LocalWhisperSTT] Final drain did not complete within ${LocalWhisperSTT.DRAIN_WATCHDOG_MS}ms — ` +
                        `terminating the worker and releasing the shared ONNX slot.`,
                    );
                    this.beginWorkerTermination(w);
                };
                const armDrainWatchdog = (ms: number) => {
                    const dt = setTimeout(onLimit, ms);
                    (dt as any).unref?.();
                    this.drainWatchdogTimer = dt;
                };
                armDrainWatchdog(LocalWhisperSTT.DRAIN_WATCHDOG_MS);
                return;
            }
            this.beginWorkerTermination(w);
        } else {
            // Stopped before a worker ever existed (still waiting on a
            // download, a slot or the shared load). Nothing will transcribe
            // what was queued, and left in place it would be replayed into
            // the NEXT meeting's first segment.
            this.pendingAudio = [];
            this.isDrainingFinals = false;
        }
    }

    write(chunk: Buffer): void {
        if (!this.isActive || !this.vad) return;
        const f32 = resampleToF32(chunk, this.inputSampleRate);
        const segs = this.vad.push(f32);
        segs.forEach(s => this.dispatchFinal(s.samples));

        // Soft-commit: if a segment has grown past MAX_SEGMENT_MS, force a
        // final pass and go on in a new segment, cut at a quiet place. The softCommit
        // bumps the segment id, so the boundary check below picks it up.
        let continuesSpeech = false;
        if (this.vad.openSegmentMs() >= LocalWhisperSTT.MAX_SEGMENT_MS) {
            const committed = this.vad.softCommit(this.isNemotronModel ? this.nemotronSentSamples : 0);
            if (committed) {
                this.dispatchFinal(committed.samples);
                // The segment that opens now is the same speech carrying on,
                // not speech starting after a pause.
                continuesSpeech = true;
            }
        }

        // Telemetry: re-stamp segmentOpenedAt whenever the open VAD segment
        // is a different one than we last tracked. ID-based detection
        // correctly handles open+close-in-one-push (two new segments seen
        // within a single write) and close+open-in-one-push (id rises but
        // isInSpeech stays true).
        if (this.vad.isInSpeech()) {
            const id = this.vad.currentSegmentId();
            if (id !== this.trackedSegmentId) {
                this.trackedSegmentId = id;
                this.segmentOpenedAt = performance.now();
                this.firstPartialEmittedForSegment = 0;
                if (!continuesSpeech) this.wakeStreamingLoop();
            }
        }

        // Reset gap-flush timer.
        if (this.gapFlushTimer) clearTimeout(this.gapFlushTimer);
        this.gapFlushTimer = setTimeout(() => {
            this.gapFlushTimer = null;
            if (this.isActive && this.vad) {
                const pending = this.vad.flush();
                pending.forEach(s => this.dispatchFinal(s.samples));
            }
        }, LocalWhisperSTT.GAP_FLUSH_MS);
    }

    /**
     * Flush the open VAD segment as a final. Returns true when a final is now
     * IN FLIGHT (flushed here, or still queued behind a loading worker) — the
     * Answer/Stop tail wait uses it to keep the recording gate open for the
     * seconds a local model needs, instead of the short grace it gives a
     * channel with nothing pending.
     */
    /**
     * A final is queued for a loading worker or being transcribed: a result
     * (possibly empty, which emits nothing) is still to come. Read by
     * dictation's last-words wait only.
     */
    hasPendingWork(): boolean {
        return this.isActive && (this.pendingAudio.length > 0 || this.finalTasksOutstanding > 0);
    }

    finalize(): boolean {
        if (!this.isActive || !this.vad) return false;
        const segs = this.vad.flush();
        segs.forEach(s => this.dispatchFinal(s.samples));
        return segs.length > 0 || this.pendingAudio.length > 0;
    }

    /* ──────────────── Streaming inference loop ──────────────── */

    private startStreamingLoop(): void {
        if (this.streamingTimer) return;
        this.streamingNextDelayMs = this.streamingIntervalBaseMs;
        this.streamingStallCount = 0;
        this.scheduleNextStreamingTick();
    }

    private scheduleNextStreamingTick(): void {
        if (!this.isActive) return;
        this.streamingTimer = setTimeout(() => {
            this.streamingTimer = null;
            this.guardedStreamingTick();
            this.scheduleNextStreamingTick();
        }, this.streamingNextDelayMs);
    }

    private guardedStreamingTick(): void {
        // Wrap tick in try/catch — a throw here (worker disposed mid-post,
        // VAD nulled, etc.) would otherwise leave the chain unscheduled
        // and silently kill all partials for the rest of the session.
        try {
            this.streamingTick();
        } catch (e) {
            console.warn('[LocalWhisperSTT] streamingTick threw, continuing loop:', e);
            // Treat as a stall so the backoff timer kicks in if the
            // throw is persistent (e.g. recurring postMessage error).
            this.recordStreamingStall();
        }
    }

    /**
     * Speech has started after a pause: put the interim loop back on its base
     * interval, and re-arm the tick that is already waiting.
     *
     * Silence counts as a stall, so a pause of a few seconds backs the loop
     * off to STREAMING_INTERVAL_MAX_MS. Nothing undid that when speech came
     * back: the back-off was reset only by a dispatch, and the next dispatch
     * could not happen before the 12 s timer that was already armed. Interim
     * text then started up to 12 s into the sentence, or not at all for a
     * sentence that ended sooner. Found live on macOS on 2026-12-16 with
     * Cohere Nano: 12 interim updates in a meeting whose playback began in
     * the wrong phase of that timer, 33 to 37 in the same meeting otherwise.
     *
     * A loop that is not backed off is left alone, so this costs nothing
     * while people talk. The back-off itself is unchanged: it still spares
     * ticks through silence and while a slow model is busy.
     *
     * Also called when the worker becomes ready (flushPending): a model that
     * took seconds to load leaves the loop backed off the same way.
     */
    private wakeStreamingLoop(): void {
        this.streamingStallCount = 0;
        if (this.streamingNextDelayMs <= this.streamingIntervalBaseMs) return;
        this.streamingNextDelayMs = this.streamingIntervalBaseMs;
        if (!this.streamingTimer) return;
        clearTimeout(this.streamingTimer);
        this.streamingTimer = null;
        this.scheduleNextStreamingTick();
    }

    /** The next interim pass starts no sooner than `ms` from now, unless speech starts again after a pause first. */
    private pauseStreamingLoop(ms: number): void {
        if (!this.streamingTimer) return;
        clearTimeout(this.streamingTimer);
        this.streamingNextDelayMs = ms;
        this.scheduleNextStreamingTick();
    }

    private stopStreamingLoop(): void {
        if (this.streamingTimer) {
            clearTimeout(this.streamingTimer);
            this.streamingTimer = null;
        }
        this.clearStreamingWatchdog();
        this.streamingTaskInFlight = false;
        this.streamingTaskId = null;
        this.streamingStallCount = 0;
        this.streamingNextDelayMs = this.streamingIntervalBaseMs;
    }

    /**
     * For a channel on a shared Cohere worker: how much longer a time limit
     * that has just come up should run, or 0 to act on it now. See
     * `waitsBehindOtherChannel`. Always 0 for every other model.
     */
    private sharedWorkerGraceMs(limitMs: number, waitingSince: number): number {
        if (!this.waitsBehindOtherChannel) return 0;
        const now = Date.now();
        if (now - this.sharedWorkerHeardAt >= limitMs) return 0; // silent to everyone: stuck
        const ceilingAt = waitingSince + limitMs * LocalWhisperSTT.SHARED_WAIT_CEILING_FACTOR;
        return Math.max(0, Math.min(this.sharedWorkerHeardAt + limitMs, ceilingAt) - now);
    }

    private armStreamingWatchdog(): void {
        this.clearStreamingWatchdog();
        const waitingSince = Date.now();
        const onLimit = () => {
            this.streamingWatchdogTimer = null;
            if (!this.streamingTaskInFlight) return;
            const graceMs = this.sharedWorkerGraceMs(LocalWhisperSTT.STREAMING_WATCHDOG_MS, waitingSince);
            if (graceMs > 0) {
                // The shared worker is answering the other channel: this task
                // is waiting its turn, not stuck.
                this.streamingWatchdogTimer = setTimeout(onLimit, graceMs);
                return;
            }
            console.warn(`[LocalWhisperSTT] Streaming watchdog fired after ${LocalWhisperSTT.STREAMING_WATCHDOG_MS}ms — worker is stuck, force-clearing in-flight task`);
            const stuckTaskId = this.streamingTaskId;
            this.streamingTaskInFlight = false;
            this.streamingTaskId = null;
            this.streamingStallCount = 0;
            this.streamingNextDelayMs = this.streamingIntervalBaseMs;
            // nemotron-rnnt only: the wedged dispatch's samples never reached
            // (or never returned from) the engine, so nemotronSentSamples now
            // overcounts what the engine actually has. Unlike the cumulative
            // path (self-healing by construction — it always resends
            // everything), the delta path needs an explicit rewind: reset the
            // cursor so the NEXT tick resends the full open segment with
            // nemotronReset:true, forcing a clean NemotronEngine.reset() +
            // full re-decode instead of silently gapping the lost audio.
            if (this.isNemotronModel) this.nemotronSentSamples = 0;
            this.emit('error', new Error(
                `Local Whisper streaming task ${stuckTaskId ?? '?'} did not return within ${LocalWhisperSTT.STREAMING_WATCHDOG_MS}ms — worker likely stuck, unblocking next tick.`
            ));
        };
        this.streamingWatchdogTimer = setTimeout(onLimit, LocalWhisperSTT.STREAMING_WATCHDOG_MS);
    }

    private clearStreamingWatchdog(): void {
        if (this.streamingWatchdogTimer) {
            clearTimeout(this.streamingWatchdogTimer);
            this.streamingWatchdogTimer = null;
        }
    }

    private streamingTick(): void {
        if (!this.isActive || !this.vad || !this.workerReady || !this.worker) {
            this.recordStreamingStall();
            return;
        }
        // Cheap early-return: skip the peekOpenSegment allocation when the
        // VAD isn't currently in a speech segment.
        if (!this.vad.isInSpeech()) { this.recordStreamingStall(); return; }
        // Don't stack streaming requests — wait for the previous one to finish.
        if (this.streamingTaskInFlight) { this.recordStreamingStall(); return; }
        // A final still on the worker goes first. On a model slower than speech
        // a partial started now runs before the next final can, and finals
        // queued behind partials that never showed: Distil Medium EN, 0
        // partials shown, finals 12-25 s after the speech (2026-11-18).
        // Nemotron is exempt: its partials carry the streamed audio itself.
        if (this.finalTasksOutstanding > 0 && !this.isNemotronModel) return;

        const segmentId = this.isTinyAsrModel ? this.vad.currentSegmentId() : -1;
        const from = this.isTinyAsrModel && this.heardOfSegment.id === segmentId ? this.heardOfSegment.samples : 0;
        const open = this.vad.peekOpenSegment(from);
        if (!open) {
            this.recordStreamingStall();
            return;
        }
        // Nemotron gates on the DELTA, not the segment duration.
        //
        // The generic gate below compares open.durationMs (the WHOLE open
        // segment) against streamingMinAudioMs, which is right for every other
        // model because they re-send the whole segment every tick. Nemotron
        // sends only what's new since the cursor, so the two quantities are
        // different — and once the segment passes 560ms the generic gate is
        // permanently satisfied, firing ticks with whatever sub-chunk sliver
        // has accrued.
        //
        // The engine consumes audio in fixed NEMOTRON_CHUNK_SAMPLES windows and
        // buffers anything short of one, so a sliver dispatch does literally no
        // work: it returns zero chunks and zero token ids, yet still occupies
        // streamingTaskInFlight for a full worker round-trip that blocks the
        // next dispatch. Measured against the real model on a 2.46s fixture:
        //
        //   560ms deltas (aligned)   tick 2 -> "Quick brown"          (1120ms)
        //   540ms deltas (sliver)    tick 3 -> "Quick brown"          (1620ms)
        //   300ms deltas (sliver)    tick 4 -> "Quick brown"          (1200ms)
        //                            ...and 4 of 9 ticks did no work at all.
        //
        // Gating on the delta makes every dispatch process at least one whole
        // chunk, which is what produces incremental partial text.
        if (this.isNemotronModel) {
            if (open.samples.length - this.nemotronSentSamples < NEMOTRON_CHUNK_SAMPLES) {
                // NOT a stall — deliberately does not call recordStreamingStall().
                //
                // A stall means "nothing useful is happening" (worker busy, no
                // speech) and earns exponential backoff up to
                // STREAMING_INTERVAL_MAX_MS. Mid-utterance, "the delta hasn't
                // reached a chunk boundary yet" is the NORMAL state for most
                // ticks — the tick rate is deliberately faster than the chunk
                // duration so a completed chunk is picked up promptly. Counting
                // those as stalls would back the loop off to 1120ms, 2240ms,
                // 4480ms... while the user is still talking, which is the exact
                // opposite of what the audio is telling us. Genuine silence is
                // already caught by the isInSpeech() check above, which does
                // still record a stall.
                return;
            }
        } else if (open.durationMs < this.streamingMinAudioMs) {
            this.recordStreamingStall();
            return;
        }

        // Successful dispatch — reset backoff to base interval.
        this.streamingStallCount = 0;
        this.streamingNextDelayMs = this.streamingIntervalBaseMs;

        this.streamingTaskInFlight = true;
        const taskId = `s${++this.taskCounter}`;
        this.streamingTaskId = taskId;
        this.streamingSegmentId = segmentId;
        // Pinned to the ArrayBuffer-backed generic (not the wider default
        // Float32Array<ArrayBufferLike>) so `.buffer` stays assignable to
        // Worker.postMessage's `Transferable` transfer-list type — `.slice()`
        // always creates a fresh ArrayBuffer, never a SharedArrayBuffer.
        let copy: Float32Array<ArrayBuffer>;
        let nemotronReset = false;
        if (this.isNemotronModel) {
            // Send only what's new since the last tick, truncated to a WHOLE
            // number of engine chunks. The remainder stays behind the cursor
            // rather than being shipped as a sliver the engine would just
            // buffer — it goes out with the next aligned tick, or (if the
            // segment closes first) with dispatchFinal, whose own
            // `audio.slice(nemotronSentSamples)` picks up exactly the samples
            // this loop never sent, and flush() zero-pads that tail.
            nemotronReset = this.nemotronSentSamples === 0;
            const pending = open.samples.length - this.nemotronSentSamples;
            const aligned = Math.floor(pending / NEMOTRON_CHUNK_SAMPLES) * NEMOTRON_CHUNK_SAMPLES;
            copy = open.samples.slice(this.nemotronSentSamples, this.nemotronSentSamples + aligned);
            this.nemotronSentSamples += aligned;
        } else {
            if (this.settlesLongSpeech && this.vad.currentSegmentId() !== this.settledSegmentId) {
                // A sentence that ended without a final (no worker just then) reset nothing.
                this.settledSegmentId = this.vad.currentSegmentId();
                this.forgetLiveText();
            }
            this.settling = this.placeToSettle(open.samples);
            this.livePassSamples = open.samples.length;
            copy = open.samples.slice(this.settledSamples, this.settling || undefined);
        }
        // Logged BEFORE arming, deliberately: LocalWhisperStuckWorker.test.mjs
        // asserts armStreamingWatchdog() and worker.postMessage sit within 200
        // characters of each other, as a proxy for "both on the same dispatch
        // path". Putting this between them breaks that proximity check without
        // changing behaviour, so it goes above instead.
        if (this.isNemotronModel) {
            console.log(
                `[LocalWhisperSTT/${this.channelLabel}] → transcribe ${taskId}: ${copy.length} samples ` +
                `(${Math.round((copy.length / 16000) * 1000)}ms delta, segment=${Math.round(open.durationMs)}ms, reset=${nemotronReset})`,
            );
        }
        this.armStreamingWatchdog();
        this.worker.postMessage(
            { type: 'transcribe', taskId, audio: copy, language: this.language, streaming: true, nemotronReset, from, channelId: this.nemotronChannelId },
            [copy.buffer]
        );
    }

    /**
     * Where the open segment can be settled now, or 0. A sentence of 13 s without a pause was
     * transcribed from its start seventeen times: 1.8 processor cores for as long as somebody
     * talked (Cohere Nano, Apple M4, 2026-12-29).
     */
    private placeToSettle(samples: Float32Array): number {
        if (!this.settlesLongSpeech || !this.lastPartialText.includes(' ')) return 0;
        if (samples.length - this.settledSamples <= SETTLE_AFTER_SAMPLES || samples.length < this.settleFrom) return 0;
        return quietestPlace(samples, this.settledSamples + SETTLE_MIN_SAMPLES, this.liveSamples - SETTLE_KEEP_SAMPLES);
    }

    /** The words of the first part have come. Whatever they are, the live text goes on at once. */
    private settle(heard: string): void {
        const cut = this.settling;
        this.settling = 0;
        const parts = splitWhereSettled(this.lastPartialText, heard);
        if (parts) {
            this.settledText = this.withSettled(parts.done);
            this.settledSamples = cut;
            this.lastPartialText = parts.rest;
        } else {
            this.settleFrom = this.livePassSamples + SETTLE_RETRY_SAMPLES;
        }
        this.guardedStreamingTick();
    }

    /** A live text of the open part, behind the words that are settled. */
    private withSettled(text: string): string {
        return this.settledText ? `${this.settledText} ${text.trim()}`.trim() : text;
    }

    private recordStreamingStall(): void {
        this.streamingStallCount++;
        // After 3 consecutive stalls, exponentially back off so we stop
        // spinning while the worker is processing a slow model. Reset happens
        // on a real dispatch, and when speech starts after a pause
        // (wakeStreamingLoop).
        if (this.streamingStallCount >= 3) {
            this.streamingNextDelayMs = Math.min(
                LocalWhisperSTT.STREAMING_INTERVAL_MAX_MS,
                this.streamingNextDelayMs * 2
            );
        }
    }

    /**
     * LocalAgreement-2: commit the longest common prefix between the previous
     * partial and this one. The first partial of a segment seeds the
     * baseline (no emit — agreement requires two passes). Subsequent passes
     * emit only the *new* committed text as an interim transcript.
     */
    // Whisper returns its own prompt for audio with no speech in it; with a
    // dictionary that prompt is "Glossary: ...". The cloud Whisper paths drop
    // that echo (RestSTT, OpenAIStreamingSTT); this one showed it as speech.
    private cleanResult(text: string): string {
        const cleaned = filterHallucination(text ?? '');
        return isGlossaryEcho(cleaned, this.contextPromptSentToWorker) ? '' : cleaned;
    }

    private handleStreamingPartial(text: string): void {
        this.clearStreamingWatchdog();
        this.streamingTaskInFlight = false;
        // Worker just became free → recover from any backoff state so the
        // next dispatch fires at the base interval instead of waiting out
        // the doubled delay scheduled while the worker was busy.
        this.streamingStallCount = 0;
        this.streamingNextDelayMs = this.streamingIntervalBaseMs;

        let cleaned = this.cleanResult(text);
        if (this.settling > 0) { this.settle(cleaned); return; }
        if (this.isNemotronModel) {
            // Mirrors the `← result` log so the partial path is no longer the
            // one silent leg. Distinguishes engine-returned-nothing from
            // filtered from deduped from actually emitted — the four outcomes
            // that all looked identical as `first-partial: n=0`.
            const raw = text ?? '';
            const verdict = raw.length === 0
                ? 'ENGINE RETURNED EMPTY'
                : !cleaned
                    ? 'DROPPED BY filterHallucination'
                    : cleaned === this.lastEmittedText
                        ? 'DEDUPED (identical to previous partial)'
                        : 'EMITTED';
            console.log(
                `[LocalWhisperSTT/${this.channelLabel}] ~ partial: raw=${raw.length}ch ` +
                `${raw.length > 0 ? JSON.stringify(raw.slice(0, 80)) : ''} → ${verdict}`,
            );
        }
        if (!cleaned) return;
        if (this.cutsLoops) cleaned = withoutLoop(cleaned);
        if (this.settledText) cleaned = asShownBefore(cleaned.trim(), this.lastPartialText);
        this.liveSamples = this.livePassSamples;

        // Streaming-class models (Moonshine) produce stable, deterministic
        // output — emit each partial directly. Skipping LA-2's two-pass
        // confirmation cuts an entire tick of latency (~750ms) off the
        // first-text time. The trade-off is occasional flicker on the last
        // word as the model refines, but partial transcripts already carry
        // confidence=0.7 to signal "may change" to consumers.
        if (this.skipAgreement) {
            // Skip duplicate emits when the model produces identical text
            // for consecutive ticks (stable utterance, no new audio).
            if (cleaned !== this.lastEmittedText) {
                this.lastEmittedText = cleaned;
                this.recordFirstPartialLatencyOnce();
                this.emit('transcript', {
                    text: cleaned.trim(),
                    isFinal: false,
                    confidence: 0.7,
                });
            }
            return;
        }

        // LocalAgreement-2 path (Whisper / Distil-Whisper): need two
        // overlapping passes to converge on a stable committed prefix.
        if (this.lastPartialText === '') {
            this.lastPartialText = cleaned;
            return;
        }

        const agreed = this.withSettled(this.longestCommonPrefix(this.lastPartialText, cleaned));
        this.lastPartialText = cleaned;

        if (agreed.length > this.lastEmittedText.length) {
            this.lastEmittedText = agreed;
            this.recordFirstPartialLatencyOnce();
            this.emit('transcript', {
                text: this.lastEmittedText.trim(),
                isFinal: false,
                confidence: 0.7,
            });
        }
    }

    private recordFirstPartialLatencyOnce(): void {
        if (this.segmentOpenedAt > 0 && this.firstPartialEmittedForSegment !== this.trackedSegmentId) {
            const dt = performance.now() - this.segmentOpenedAt;
            if (dt > 0 && dt < LocalWhisperSTT.LATENCY_MAX_MS) {
                this.recordLatency(this.firstPartialLatencies, dt);
            }
            this.firstPartialEmittedForSegment = this.trackedSegmentId;
        }
    }

    /* ──────────────── Latency telemetry helpers ──────────────── */

    private recordLatency(arr: number[], ms: number): void {
        arr.push(ms);
        if (arr.length > LocalWhisperSTT.LATENCY_WINDOW) arr.shift();
        this.latencyLogCounter++;
        if (this.latencyLogCounter >= LocalWhisperSTT.LATENCY_LOG_EVERY) {
            this.latencyLogCounter = 0;
            this.logLatencySummary();
        }
    }

    private percentile(sorted: number[], p: number): number {
        if (sorted.length === 0) return 0;
        const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
        return Math.round(sorted[idx]);
    }

    private logLatencySummary(): void {
        const fp = [...this.firstPartialLatencies].sort((a, b) => a - b);
        const fn = [...this.finalLatencies].sort((a, b) => a - b);
        const fmt = (s: number[]) => s.length === 0
            ? 'n=0'
            : `n=${s.length} p50=${this.percentile(s, 50)}ms p95=${this.percentile(s, 95)}ms p99=${this.percentile(s, 99)}ms`;
        const channelTag = this.channelLabel ? `:${this.channelLabel}` : '';
        console.log(`[LocalWhisperSTT/${this.modelId.split('/').pop()}${channelTag}] latency · first-partial: ${fmt(fp)} · final: ${fmt(fn)}`);
    }

    /** Snapshot for UI / IPC. */
    public getLatencyStats(): { firstPartial: { count: number; p50: number; p95: number; p99: number }; final: { count: number; p50: number; p95: number; p99: number } } {
        const fp = [...this.firstPartialLatencies].sort((a, b) => a - b);
        const fn = [...this.finalLatencies].sort((a, b) => a - b);
        return {
            firstPartial: { count: fp.length, p50: this.percentile(fp, 50), p95: this.percentile(fp, 95), p99: this.percentile(fp, 99) },
            final:        { count: fn.length, p50: this.percentile(fn, 50), p95: this.percentile(fn, 95), p99: this.percentile(fn, 99) },
        };
    }

    private longestCommonPrefix(a: string, b: string): string {
        return agreedPrefix(a, b);
    }

    private forgetLiveText(): void {
        this.lastPartialText = '';
        this.lastEmittedText = '';
        this.settledText = '';
        this.settledSamples = this.settling = this.settleFrom = this.liveSamples = 0;
    }

    private resetAgreementState(): void {
        this.forgetLiveText();
        // Invalidate any in-flight streaming task so its late `partial`
        // response is dropped by the taskId guard below instead of mutating
        // the next segment's agreement baseline.
        this.clearStreamingWatchdog();
        this.streamingTaskId = null;
    }

    /* ──────────────── Final segment dispatch ──────────────── */

    private dispatchFinal(audio: Float32Array): void {
        // No worker and none on its way: the instance is torn down.
        // No worker YET (a spawn is pending) falls through to the queue below
        // — returning here used to throw away everything said while a model
        // was still loading, which for Nemotron is the entire shared load.
        if (!this.worker && this.spawnsInFlight === 0) return;

        // A final pass closes the streaming window — clear agreement state so
        // the next segment starts clean.
        this.resetAgreementState();
        this.clearStreamingWatchdog();
        this.streamingTaskInFlight = false;

        let outgoing = audio;
        let nemotronReset = false;
        if (this.isNemotronModel) {
            // `audio` is the segment's FULL samples (VAD hands over the whole
            // closed segment here, not just the tail). Only the part beyond
            // what streaming ticks already sent is new. This also covers a
            // segment that closed before any streaming tick fired (short
            // utterance): nemotronSentSamples is still 0, so the whole segment
            // goes out as the delta, exactly as if it were one big chunk.
            nemotronReset = this.nemotronSentSamples === 0;
            outgoing = audio.length > this.nemotronSentSamples
                ? audio.slice(this.nemotronSentSamples)
                : new Float32Array(0);
            // Segment boundary — the NEXT segment (or a soft-committed
            // continuation of this one) starts from a clean cursor regardless
            // of how much of THIS segment was streamed.
            this.nemotronSentSamples = 0;
        }

        if (!this.worker || !this.workerReady) {
            const MAX_PENDING = 500;
            const item = { audio: outgoing.slice(), nemotronReset };
            if (this.pendingAudio.length < MAX_PENDING) {
                this.pendingAudio.push(item);
            } else {
                console.warn('[LocalWhisperSTT] Pending queue full — dropping oldest segment');
                const dropped = this.pendingAudio.shift();
                if (dropped?.nemotronReset && this.pendingAudio.length > 0) {
                    // Don't lose the segment-boundary reset signal just because
                    // its original item got dropped for capacity — carry it
                    // forward onto the new head so the engine still resets
                    // before replaying the backlog.
                    this.pendingAudio[0].nemotronReset = true;
                }
                this.pendingAudio.push(item);
            }
            return;
        }

        if (this.isDrainingFinals) {
            this.drainingFinalsInFlight++;
        }
        this.sendTranscribe(outgoing, false, nemotronReset);
    }

    private sendTranscribe(audio: Float32Array, streaming: boolean, nemotronReset: boolean = false): void {
        if (!this.worker) return;
        const taskId = `${streaming ? 's' : 't'}${++this.taskCounter}`;
        if (!streaming) this.finalTasksOutstanding++;
        const copy = audio.slice();
        this.worker.postMessage(
            { type: 'transcribe', taskId, audio: copy, language: this.language, streaming, nemotronReset, channelId: this.nemotronChannelId },
            [copy.buffer]
        );
    }

    /* ──────────────── Worker lifecycle ──────────────── */

    /**
     * A promise for this model's download when it is not on disk yet, else null.
     *
     * LocalModelDownloadService is the ONE thing that downloads a model. This
     * instance used to start a second download of its own whenever a meeting
     * began before the first had finished — two workers writing the same files
     * (see ensureDownloaded for what that destroyed). It now joins the
     * download in flight, or starts it through the service, and waits.
     *
     * Speech that closes during the wait is queued (dispatchFinal) and
     * transcribed once the model is up. The wait is bounded by PROGRESS, not
     * by size: a slow download that keeps moving is fine, one that has stalled
     * for the whole ready deadline fails the channel visibly. The download
     * itself is left running either way — the next meeting will have it.
     *
     * Returns null (and changes nothing) when the model is already installed,
     * or when there is no registered download provider in this context, in
     * which case the worker fetches what it needs itself, as it always did.
     */
    private pendingModelDownload(generation: number): Promise<void> | null {
        let service: any;
        let providerName: string;
        try {
            const mod = require('../services/LocalModelDownloadService');
            service = mod.LocalModelDownloadService.getInstance();
            providerName = mod.resolveLocalModelProviderName(this.modelId);
        } catch {
            return null;
        }
        if (!service?.hasProvider?.(providerName)) return null;
        if (service.isModelReady(providerName, this.modelId)) return null;

        const label = this.channelLabel || 'stt';
        console.log(`[LocalWhisperSTT/${label}] ${this.modelId} is not downloaded yet — waiting for its download before starting`);
        // A wait that outlives its session must neither fail the NEXT session
        // nor surface an error on a stopped one.
        const abandoned = () => generation !== this.spawnGeneration || !this.isActive;
        return new Promise<void>((resolve, reject) => {
            let lastProgress = 0;
            let settled = false;
            let stallTimer: NodeJS.Timeout | null = null;
            const finish = (fn: () => void) => {
                if (settled) return;
                settled = true;
                if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
                fn();
            };
            const armStall = () => {
                if (stallTimer) clearTimeout(stallTimer);
                stallTimer = setTimeout(() => finish(() => {
                    if (abandoned()) { resolve(); return; }
                    reject(markLocalSttUnavailable(new Error(
                        `Local STT model ${this.modelId} is still downloading (${lastProgress}%) and has made no progress for ` +
                        `${Math.round(WORKER_READY_TIMEOUT_MS / 1000)}s — nothing on the ${label} channel was transcribed. ` +
                        `Check the internet connection, or choose a cloud STT provider for this meeting.`,
                    ), 'download'));
                }), WORKER_READY_TIMEOUT_MS);
                (stallTimer as any).unref?.();
            };
            armStall();
            service.ensureDownloaded(providerName, this.modelId, {
                // Any progress event means bytes arrived (the worker sends one
                // every few seconds while they do), even when the whole-number
                // percentage has not moved: a 3 GB model is ~30 MB per step.
                onProgress: (pct: number) => {
                    lastProgress = pct;
                    armStall();
                },
                shouldAbandon: abandoned,
            }).then(
                () => finish(resolve),
                (err: unknown) => finish(() => {
                    if (abandoned()) { resolve(); return; }
                    reject(markLocalSttUnavailable(err, 'download'));
                }),
            );
        });
    }

    /**
     * A model failed to load. Deletes the model ONLY when its own files are
     * the cause, and returns the error to surface.
     *
     * TERMINAL in every case: nothing restarts a LocalWhisperSTT, and each
     * message tells the user what to do. Emitted as a bare Error this was
     * filed by main under "retryable" and the overlay read "STT reconnecting"
     * for the rest of the meeting (reproduced 2026-09-21 with a profile whose
     * selected model was missing, then purged).
     */
    private modelLoadFailure(message: string): Error {
        const bindingDir = resolveOnnxBindingDir();
        const ctx = {
            platform: process.platform,
            missingWindowsRuntimeDlls: listMissingVcRuntimeDlls({ extraDirs: bindingDir ? [bindingDir] : [] }),
        };
        // The files are present but unreadable — a truncated download that the
        // cache check waved through on `size > 0`. Remove them so the model
        // stops counting as installed and the next Install really re-fetches.
        // Every OTHER cause (memory, network, a missing runtime, an
        // unsupported OS) leaves a good download exactly where it is.
        let purged = false;
        const kind = classifyLocalModelLoadFailure(message, ctx);
        if (kind === 'corrupt-files') {
            try {
                purged = purgeCorruptModel(this.modelId as WhisperModelId, message);
            } catch (e) {
                console.error('[LocalWhisperSTT] Corrupt-model purge failed:', e);
            }
        }
        return markLocalSttUnavailable(new Error(describeLocalModelLoadFailure(message, { ...ctx, purged })), `load_${kind}`);
    }

    private async spawnWorker(): Promise<void> {
        const generation = ++this.spawnGeneration;
        const modelSizeMb = getModelSizeMb(this.modelId);

        const download = this.pendingModelDownload(generation);
        if (download) {
            await download;
            // stop() (or a restart) ran while the model was downloading.
            if (generation !== this.spawnGeneration || !this.isActive) return;
        }

        if (this.sharesWorker) {
            // Dual-channel Nemotron: route through the shared-worker registry
            // instead of the warm-preload / cold-spawn / direct acquireOnnxSlot
            // path below. The registry decides cold-start vs join and owns
            // the ONE weight:3 ONNX slot acquisition for however many
            // channels end up sharing this model — LocalWhisperSTT no longer
            // calls acquireOnnxSlot directly for Nemotron. modelPreloader's
            // warm-worker path is also skipped entirely for Nemotron (see
            // modelPreloader.preload's own Nemotron guard) so there is never
            // a warm worker to take here in the first place.
            //
            // TinyASR, and Cohere Transcribe with shared channels, take the same
            // route (see `sharesWorker`), with one difference: a channel that joins a
            // worker which already exists loads nothing, so it is not asked for
            // free memory of its own. Not needing a second 2 GB is the point of
            // sharing. Nemotron keeps its check on every channel, as before.
            const joinsLoadedModel = (this.isCohereModel && isSharedCohereWorkerRunning(this.modelId))
                || (this.isTinyAsrModel && isSharedTinyAsrWorkerRunning(this.modelId));
            if (!joinsLoadedModel) {
                const memory = checkMemoryForModelSize(modelSizeMb, this.isTinyAsrModel ? TINYASR_MEMORY_MARGIN_GB : undefined);
                if (!memory.ok) throw localSttMemoryRefusal(memory);
            }
            const [family, acquireShared] = this.isTinyAsrModel ? ['TinyASR', acquireSharedTinyAsrWorker] as const
                : this.isCohereModel ? ['Cohere Transcribe', acquireSharedCohereWorker] as const
                : ['Nemotron', acquireSharedNemotronWorker] as const;
            const channelId = this.channelLabel || `${family.split(' ')[0].toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            this.nemotronChannelId = channelId;
            const initMsg = buildWorkerInitMessage(this.modelId);
            const workerPath = resolveWhisperWorkerPath();
            console.log(`[LocalWhisperSTT] Acquiring shared ${family} worker for channel "${channelId}"`);
            writeLoadSentinel(this.modelId);
            this.workerSpawnedAt = Date.now();
            const acquiring = acquireShared(
                this.modelId,
                channelId,
                initMsg.executionProviders ?? ['cpu'],
                initMsg.cacheDir,
                workerPath,
            );
            // The same ready deadline every other model has. This path had
            // none: a shared worker that never reported ready left the channel
            // silent for the whole meeting with no error at all. The model is
            // already on disk by now (see pendingModelDownload), so this
            // bounds the slot wait plus the load, not a download.
            const LOAD_TIMED_OUT = Symbol('nemotron-load-timed-out');
            let deadline: NodeJS.Timeout | null = null;
            const timedOut = new Promise<typeof LOAD_TIMED_OUT>((resolve) => {
                deadline = setTimeout(() => resolve(LOAD_TIMED_OUT), WORKER_READY_TIMEOUT_MS);
                (deadline as any).unref?.();
            });
            let worker: Worker;
            let release: () => void;
            try {
                const outcome = await Promise.race([acquiring, timedOut]);
                if (outcome === LOAD_TIMED_OUT) {
                    // The shared worker may still be inside a native session
                    // load, so it is NOT stopped here. This channel's hold is
                    // handed back whenever the load does finish.
                    acquiring.then(({ release: late }) => late(), () => { /* it failed on its own */ });
                    clearLoadSentinel(this.modelId);
                    modelPreloader.recordLoadFailure(this.modelId);
                    if (generation !== this.spawnGeneration || !this.isActive) return;
                    throw markLocalSttUnavailable(new Error(
                        `Local STT model ${this.modelId} did not finish loading within ${Math.round(WORKER_READY_TIMEOUT_MS / 1000)}s ` +
                        `on the ${channelId} channel — nothing from this channel was transcribed. ` +
                        `Choose a smaller local model or a cloud STT provider.`,
                    ), 'load_timeout');
                }
                ({ worker, release } = outcome);
            } catch (err: any) {
                if ((err as any)?.code === LOCAL_STT_UNAVAILABLE_CODE) throw err;
                // (2026-08-14 code review, two CONFIRMED findings.)
                //
                // 1. Clear the crash sentinel on ANY JS-level rejection. The
                //    sentinel exists to catch NATIVE aborts that kill the
                //    whole process before any catch can run — in that case
                //    nothing executes here and the sentinel correctly
                //    survives for next launch's poisoned-load recovery. But
                //    if this catch IS running, the app is alive and handling
                //    the failure gracefully (slot timeout, model mismatch,
                //    download/init error) — leaving the sentinel behind made
                //    the NEXT launch silently reset the user's model choice
                //    to tiny.en and show a false "recovered from a crash"
                //    notice, precisely when a user restarts after seeing a
                //    soft STT failure.
                clearLoadSentinel(this.modelId);
                // A stop() that raced the failure: nobody is listening.
                if (generation !== this.spawnGeneration || !this.isActive) return;
                // 2. The corrupt-model purge lived only in this instance's
                //    worker 'message' handler — which is attached AFTER this
                //    await. A Nemotron init failure travels through the
                //    registry's own listener as a pendingReady rejection and
                //    lands HERE instead, so the purge was unreachable: a
                //    corrupt-but-nonzero download stayed "installed" forever
                //    (isNemotronModelCached only checks size > 0) and every
                //    meeting start failed identically. modelLoadFailure()
                //    applies the same classification as the message-handler
                //    path: only damaged files are deleted.
                const message = err?.message ?? String(err);
                if (message.includes('Failed to load model')) {
                    throw this.modelLoadFailure(message);
                }
                // Slot timeout, a second Nemotron model, a worker that died
                // mid-join: nothing restarts this instance either.
                throw markLocalSttUnavailable(err, /no ONNX session slot/.test(message) ? 'no_free_slot' : 'worker_stopped');
            } finally {
                if (deadline) clearTimeout(deadline);
            }
            clearLoadSentinel(this.modelId);
            if (generation !== this.spawnGeneration || !this.isActive) {
                // stop() ran while the shared worker was loading. Without this
                // the stopped instance kept its hold on the worker for good —
                // the registry's refcount never reached zero again.
                release();
                return;
            }
            console.log(
                `[LocalWhisperSTT/${channelId}] shared worker ready in ${Date.now() - this.workerSpawnedAt}ms ` +
                `(${this.pendingAudio.length} queued segment(s) flushing)`,
            );
            this.workerSpawnedAt = 0;
            this.worker = worker;
            this.nemotronWorkerRelease = release;
            // acquireSharedNemotronWorker only resolves once THIS channel's
            // own real `ready` has arrived (whether via a fresh cold-start or
            // by joining an already-loaded worker) — safe to mark ready
            // immediately, same as the warm-worker path below.
            this.workerReady = true;
            this.attachWorkerListeners();
            this.flushPending();
            return;
        }

        const warm = modelPreloader.takeWarmWorker(this.modelId);
        if (warm) {
            console.log(`[LocalWhisperSTT] Using preloaded warm worker for ${this.modelId}`);
            this.worker = warm;
            this.workerReady = true;
            // Inherit the slot release the preloader acquired. Both preloader
            // and our local listeners will call this — it's a no-op the
            // second time.
            this.slotRelease = (warm as any).__slotRelease ?? null;
            this.attachWorkerListeners();
            this.flushPending();
            return;
        }

        // Cold path. Acquire the shared ONNX slot at HIGH priority — Whisper
        // is latency-critical (~750ms real-time streaming) and would deadlock
        // behind a queued embedding batch.
        const memory = checkMemoryForModelSize(modelSizeMb);
        if (!memory.ok) throw localSttMemoryRefusal(memory);

        // Bounded: an unbounded wait here was a silent dead channel — the local
        // embedding + reranker workers hold the whole default gate (cap 2) for
        // the app lifetime, so this never resolved and nothing was logged.
        // The rejection propagates to start()'s spawnWorker catch, which tears
        // the instance down and emits 'error' so main shows an STT failure.
        // A preload that is still loading (or warm for a model this channel
        // cannot take) must not hold the slot this LIVE channel needs.
        // One that is still loading gives its slot back when the load is over,
        // which can take as long as any load may: longer than the 20 s a slot
        // that nobody has promised is waited for.
        const slotWaitMs = modelPreloader.yieldUnclaimedWorkerIfStarving() === 'deferred'
            ? WORKER_READY_TIMEOUT_MS
            : LocalWhisperSTT.ONNX_SLOT_WAIT_MS;
        let slotRelease: () => void;
        try {
            slotRelease = await acquireOnnxSlotWithin(
                'high',
                1,
                slotWaitMs,
                `LocalWhisperSTT/${this.channelLabel}`,
            );
        } catch (err) {
            // A rejection that lands after stop() / a restart belongs to a
            // session that no longer exists — swallowing it is correct; the
            // live session has its own wait.
            if (generation !== this.spawnGeneration || !this.isActive) return;
            throw markLocalSttUnavailable(err, 'no_free_slot');
        }
        if (generation !== this.spawnGeneration || !this.isActive) {
            // stop() ran while we waited: hand the slot straight back instead
            // of spawning a worker nothing will ever stop.
            slotRelease();
            return;
        }
        this.slotRelease = slotRelease;

        console.log(`[LocalWhisperSTT] Cold-starting worker for ${this.modelId}`);
        const workerPath = resolveWhisperWorkerPath();
        writeLoadSentinel(this.modelId);
        // Its own utility process where that works, so a native fault ends the
        // model and not the app (utils/modelWorkerHost.ts); else a worker thread.
        this.worker = trackOnnxWorker(spawnModelWorker(workerPath, SPEECH_WORKER), 'stt_whisper');
        this.attachWorkerListeners();
        this.worker.postMessage(buildWorkerInitMessage(this.modelId));
        this.armWorkerReadyDeadline();
        describeLocalModel(this.worker, speechModelAbout(this.modelId, () => buildWorkerInitMessage(this.modelId)));
    }

    private armWorkerReadyDeadline(): void {
        this.workerSpawnedAt = Date.now();
        this.scheduleWorkerReadyTimers();
    }

    /** (Re)schedules the deadline without touching workerSpawnedAt — a worker
     *  'progress' message proves the load is alive, so the deadline restarts. */
    private scheduleWorkerReadyTimers(): void {
        this.clearWorkerReadyDeadline();
        const label = this.channelLabel || 'stt';
        this.workerSlowLoadTimer = setTimeout(() => {
            this.workerSlowLoadTimer = null;
            if (this.workerReady || !this.isActive) return;
            console.warn(
                `[LocalWhisperSTT/${label}] worker for ${this.modelId} still loading after ${WORKER_SLOW_LOAD_WARN_MS / 1000}s — ` +
                `${this.pendingAudio.length} segment(s) queued, nothing transcribed yet on this channel`,
            );
        }, WORKER_SLOW_LOAD_WARN_MS);
        (this.workerSlowLoadTimer as any).unref?.();
        this.workerReadyTimer = setTimeout(() => {
            this.workerReadyTimer = null;
            if (this.workerReady || !this.isActive) return;
            const waitedMs = Date.now() - this.workerSpawnedAt;
            const queued = this.pendingAudio.length;
            console.error(
                `[LocalWhisperSTT/${label}] worker for ${this.modelId} not ready after ${waitedMs}ms — giving up on this channel ` +
                `(${queued} queued segment(s) dropped)`,
            );
            // Same clean teardown as start()'s spawnWorker catch: no live VAD or
            // streaming loop may outlive a worker that will never answer.
            this.stopStreamingLoop();
            if (this.gapFlushTimer) {
                clearTimeout(this.gapFlushTimer);
                this.gapFlushTimer = null;
            }
            this.vad = null;
            this.isActive = false;
            this.pendingAudio = [];
            const w = this.worker;
            if (w) this.beginWorkerTermination(w);
            // A graceful give-up is not a native crash: leave the sentinel in
            // place and the next launch would "recover" by silently resetting
            // the user's model to the fallback.
            clearLoadSentinel(this.modelId);
            // It IS a load failure, though: keep the next launch from preloading
            // a model that just took longer than the whole deadline. This used to
            // happen by accident (terminate() exits non-zero and every non-zero
            // exit was recorded); requested exits are no longer recorded, so say
            // it here on purpose.
            modelPreloader.recordLoadFailure(this.modelId);
            this.emit('error', markLocalSttUnavailable(new Error(
                `Local STT model ${this.modelId} did not finish loading within ${Math.round(WORKER_READY_TIMEOUT_MS / 1000)}s ` +
                `on the ${label} channel — nothing from this channel was transcribed. ` +
                `Choose a smaller local model or a cloud STT provider.`,
            ), 'load_timeout'));
        }, WORKER_READY_TIMEOUT_MS);
        (this.workerReadyTimer as any).unref?.();
    }

    private clearWorkerReadyDeadline(): void {
        if (this.workerReadyTimer) { clearTimeout(this.workerReadyTimer); this.workerReadyTimer = null; }
        if (this.workerSlowLoadTimer) { clearTimeout(this.workerSlowLoadTimer); this.workerSlowLoadTimer = null; }
    }

    private attachWorkerListeners(): void {
        if (!this.worker) return;
        const attachedWorker = this.worker;

        const messageHandler = (msg: WorkerOutMessage) => {
            // Dual-channel Nemotron: this worker may be SHARED with another
            // LocalWhisperSTT instance (the other audio channel). Every
            // Nemotron-relevant message carries a channelId (see
            // whisperWorker.ts) — filter out anything that doesn't match
            // THIS instance's channel before any further processing, so the
            // two instances never react to each other's ready/progress/
            // partial/result/error. This is an ADDITIONAL, earlier layer on
            // top of the existing taskId-based filtering below (which stays,
            // unchanged, as its own correct check) — not a replacement for
            // it. Messages with no channelId at all (every non-Nemotron
            // model's messages) pass through untouched.
            // Before the filter: a message for the OTHER channel is still
            // proof that the shared worker is alive (see `waitsBehindOtherChannel`).
            if (this.waitsBehindOtherChannel) this.sharedWorkerHeardAt = Date.now();
            if (this.sharesWorker) {
                const msgChannelId = (msg as any).channelId;
                if (msgChannelId !== undefined && msgChannelId !== this.nemotronChannelId) {
                    return;
                }
            }
            if ((msg as any).type === 'progress') {
                // The load is alive (per-file download / parse progress) —
                // a slow but progressing init must not be killed by the deadline.
                if (!this.workerReady && this.workerReadyTimer) this.scheduleWorkerReadyTimers();
                return;
            }
            if (msg.type === 'ready') {
                clearLoadSentinel(this.modelId);
                this.clearWorkerReadyDeadline();
                if (this.workerSpawnedAt > 0) {
                    console.log(
                        `[LocalWhisperSTT/${this.channelLabel || 'stt'}] worker ready in ${Date.now() - this.workerSpawnedAt}ms ` +
                        `(${this.pendingAudio.length} queued segment(s) flushing)`,
                    );
                    this.workerSpawnedAt = 0;
                }
                this.workerReady = true;
                this.flushPending();
                return;
            }

            // After stop(), allow only the explicitly flushed final segments to
            // return during the 5s drain window; partials and unrelated worker
            // messages remain ignored on a torn-down instance.
            if (!this.isActive && !(this.isDrainingFinals && msg.type === 'result')) return;

            if (msg.type === 'behind') {
                // The worker's oldest final waited longer than 30s: this model
                // runs slower than people talk on this computer, and text
                // comes later and later (whisperTaskQueue.ts). Main shows it
                // once as "choose a lighter model", not as a reconnect.
                console.warn(`[LocalWhisperSTT/${this.channelLabel}] transcription is ${Math.round(msg.waitedMs / 1000)}s behind the audio (${this.modelId})`);
                this.emit('error', Object.assign(new Error(
                    `Transcription is ${Math.round(msg.waitedMs / 1000)} seconds behind: this model is too slow for this computer. ` +
                    'Choose a lighter one, such as Moonshine, in Settings › Audio.',
                ), { code: LOCAL_STT_BEHIND_CODE }));
                return;
            }

            if (msg.type === 'partial' && msg.skipped) {
                // The worker dropped this partial for a newer one or a final
                // (whisperTaskQueue.ts). Nothing to show; just stop waiting.
                if (msg.taskId === this.streamingTaskId) {
                    this.clearStreamingWatchdog();
                    this.streamingTaskInFlight = false;
                    this.streamingTaskId = null;
                }
                return;
            }

            if (msg.type === 'partial') {
                // Drop partials whose segment has already been finalized — the
                // agreement baseline is reset on every final dispatch and the
                // taskId is invalidated, so a late partial would otherwise
                // corrupt the next segment.
                if (msg.taskId !== this.streamingTaskId) {
                    this.streamingTaskInFlight = false;
                    return;
                }
                this.heardOfSegment = { id: this.streamingSegmentId, samples: msg.heard ?? 0 };
                this.handleStreamingPartial(msg.text);
                if (msg.passMs !== undefined) this.pauseStreamingLoop(LocalWhisperSTT.interimPauseMs(msg.passMs, this.streamingIntervalBaseMs, this.lastEmittedText !== ''));
            } else if (msg.type === 'result') {
                if (msg.taskId?.startsWith('t')) this.finalTasksOutstanding = Math.max(0, this.finalTasksOutstanding - 1);
                const text = this.cleanResult(msg.text);
                if (this.isNemotronModel) {
                    // Distinguishes the three silent outcomes this path had no
                    // way to tell apart: engine returned nothing, engine returned
                    // text that filterHallucination then dropped, or a real emit.
                    const raw = msg.text ?? '';
                    console.log(
                        `[LocalWhisperSTT/${this.channelLabel}] ← result: raw=${raw.length}ch ` +
                        `${raw.length === 0 ? '(ENGINE RETURNED EMPTY)' : JSON.stringify(raw.slice(0, 80))} ` +
                        `→ ${text ? 'EMITTED' : raw.length > 0 ? 'DROPPED BY filterHallucination' : 'nothing to emit'}`,
                    );
                }
                if (text) {
                    if (this.segmentOpenedAt > 0) {
                        const dt = performance.now() - this.segmentOpenedAt;
                        if (dt > 0 && dt < LocalWhisperSTT.LATENCY_MAX_MS) {
                            this.recordLatency(this.finalLatencies, dt);
                        }
                    }
                    this.emit('transcript', { text, isFinal: true, confidence: 0.9 });
                }
                // Reset segment timer regardless of emit (silent finals also close
                // the segment). Next write() that opens a fresh VAD segment will
                // re-stamp via the segment-id check.
                this.segmentOpenedAt = 0;
                if (this.isDrainingFinals) {
                    this.drainingFinalsInFlight = Math.max(0, this.drainingFinalsInFlight - 1);
                    if (this.drainingFinalsInFlight === 0 && this.worker) {
                        this.beginWorkerTermination(this.worker);
                    }
                }
            } else if (msg.type === 'error') {
                // Deduplicate an identical, repeating failure. The streaming loop
                // re-dispatches once per audio window, so a DETERMINISTIC worker
                // error (a bad decoder option, a corrupt model file) is re-raised
                // every ~1.5s: the 2026-08-12 log carried 10,183 byte-identical
                // ERROR lines in one day, which buries every other diagnostic in
                // the file. Log the first few verbatim, then only every 100th
                // with a running count. Behaviour is unchanged — this throttles
                // the LOG, never the transcription.
                if (msg.message === this.lastWorkerErrorMessage) {
                    this.repeatedWorkerErrorCount++;
                    if (this.repeatedWorkerErrorCount <= 3) {
                        console.error('[LocalWhisperSTT] Worker error:', msg.message);
                    } else if (this.repeatedWorkerErrorCount % 100 === 0) {
                        console.error(
                            `[LocalWhisperSTT] Worker error (repeated ${this.repeatedWorkerErrorCount}× — identical, likely deterministic):`,
                            msg.message,
                        );
                    }
                } else {
                    this.lastWorkerErrorMessage = msg.message;
                    this.repeatedWorkerErrorCount = 1;
                    console.error('[LocalWhisperSTT] Worker error:', msg.message);
                }
                if (msg.taskId?.startsWith('t')) this.finalTasksOutstanding = Math.max(0, this.finalTasksOutstanding - 1);
                if (this.isDrainingFinals && msg.taskId?.startsWith('t')) {
                    this.drainingFinalsInFlight = Math.max(0, this.drainingFinalsInFlight - 1);
                    if (this.drainingFinalsInFlight === 0 && this.worker) {
                        this.beginWorkerTermination(this.worker);
                    }
                }
                // If the failed task was the in-flight streaming one, unblock
                // the loop so the next tick can fire.
                if (msg.taskId && msg.taskId === this.streamingTaskId) {
                    this.streamingTaskInFlight = false;
                    this.streamingTaskId = null;
                    // Worker is free again; reset backoff so next tick is prompt.
                    this.streamingStallCount = 0;
                    this.streamingNextDelayMs = this.streamingIntervalBaseMs;
                    // nemotron-rnnt only: same rewind as the watchdog path
                    // above — this dispatch's samples never landed, so the
                    // cursor would otherwise overcount what the engine has.
                    if (this.isNemotronModel) this.nemotronSentSamples = 0;
                }
                if (msg.message.includes('Failed to load model')) {
                    // The load is over; the ready deadline must not fire a
                    // second, different error two minutes later.
                    this.clearWorkerReadyDeadline();
                    this.emit('error', this.modelLoadFailure(msg.message));
                } else if (msg.taskId?.startsWith('t')) {
                    // A final pass failed: that speech has no text. This used to
                    // reach only the log while the overlay kept saying it was
                    // listening. Emitted like any provider error, so repeats
                    // show as a failure (or hand over to a stand-in) and the
                    // next good transcript clears it.
                    this.emit('error', new Error(
                        `Local transcription could not turn this speech into text. ${String(msg.message).replace(/^Transcription failed:\s*/, '')}`,
                    ));
                }
            }
        };
        this.worker.on('message', messageHandler);

        const errorHandler = (err: Error) => {
            // A worker that died during load must not also fire the ready
            // deadline 120s later against a dead handle.
            this.clearWorkerReadyDeadline();
            // Reset all in-flight streaming state so a dead worker can never
            // permanently pin streamingTaskInFlight=true (which would freeze
            // the loop — symptom: transcription stops after 3-4 questions).
            this.clearStreamingWatchdog();
            this.streamingTaskInFlight = false;
            this.streamingTaskId = null;
            // nemotron-rnnt only: same delta-cursor rewind as the watchdog
            // force-clear and streaming-task-error paths. Audio dispatched to
            // a now-dead worker never reached the engine — a stale cursor
            // would make the segment's eventual final dispatch a mis-sliced
            // tail-only delta with nemotronReset:false. (2026-08-14 review.)
            if (this.isNemotronModel) this.nemotronSentSamples = 0;
            // Free the shared ONNX gate slot — Whisper's session is gone.
            if (this.slotRelease) { this.slotRelease(); this.slotRelease = null; }
            // Dual-channel Nemotron: the registry's OWN 'error' listener
            // (attached once, when the shared worker was cold-started) is
            // what actually resets registry state + releases the real ONNX
            // slot on a genuine crash — it fires independently of this
            // listener (Node supports multiple listeners per event). Null
            // this out purely so a later stop()/beginWorkerTermination on
            // this now-dead instance doesn't try to act on a stale release
            // reference; releaseChannel() is idempotent/stale-safe regardless.
            this.nemotronWorkerRelease = null;
            this.workerReady = false;
            // Symmetric with the exit handler below: a worker `error` is
            // followed by a non-zero `exit` in node:worker_threads, so the
            // exit handler also calls recordLoadFailure. Calling here too is
            // belt-and-braces for the theoretical error-without-exit case
            // (e.g. a hard native abort that races the parent). Idempotent
            // because recordLoadFailure only sets a map expiry, never clears.
            modelPreloader.recordLoadFailure(this.modelId);
            const isOnnxSymbolError = err.message.includes('Symbol not found')
                || err.message.includes('to_chars')
                || err.message.includes('libonnxruntime');
            if (isOnnxSymbolError) {
                this.emit('error', new Error(require('./whisper/onnxMacSupport').ONNX_MAC_UNSUPPORTED_MESSAGE));
            } else {
                this.emit('error', err);
            }
        };
        this.worker.on('error', errorHandler);

        // 'exit' fires whenever the worker terminates (voluntarily or not),
        // including the 'error' path above. If the worker is gone, the
        // streaming loop must be unblocked — otherwise streamingTaskInFlight
        // stays true and the next tick silently stalls forever.
        // A termination we asked for is not a crash. node:worker_threads exits with
        // code 1 for ANY terminate(), so every clean stop() used to be recorded as a
        // model LOAD FAILURE (persisted 5-minute preload cooldown; live-reproduced
        // 2026-09-21). It also fires up to 5s late, when `this.slotRelease` /
        // `workerReady` / the ready deadline may already belong to the session that
        // REPLACED this worker — so a requested exit touches no instance state at
        // all; beginWorkerTermination already did this worker's cleanup.
        const exitHandler = (code: number) => {
            if (this.expectedWorkerExits.has(attachedWorker)) return;
            this.clearWorkerReadyDeadline();
            if (code === 0) {
                clearLoadSentinel(this.modelId);
                return; // clean shutdown
            }
            modelPreloader.recordLoadFailure(this.modelId);
            this.clearStreamingWatchdog();
            if (this.slotRelease) { this.slotRelease(); this.slotRelease = null; }
            // See the matching comment in the 'error' handler above — the
            // registry's own 'exit' listener handles the real cleanup.
            this.nemotronWorkerRelease = null;
            const hadInFlight = this.streamingTaskInFlight;
            this.streamingTaskInFlight = false;
            this.streamingTaskId = null;
            this.workerReady = false;
            // Same delta-cursor rewind as the 'error' handler above — a
            // dead worker means dispatched-but-unprocessed audio, and a
            // stale cursor mis-slices the segment's final dispatch.
            if (this.isNemotronModel) this.nemotronSentSamples = 0;
            // A LIVE session just lost its worker, and nothing restarts one. This
            // used to surface only `if (hadInFlight)`: a worker that died while idle
            // (between utterances) emitted NOTHING, `worker` kept pointing at the
            // dead handle with workerReady=false, and every later segment queued in
            // pendingAudio for a 'ready' that could never come — 0 transcripts and 0
            // errors for the rest of the meeting (reproduced 2026-09-21: three full
            // utterances, 110s, silence). Tear down to the same clean inactive no-op
            // as the other terminal paths and say so, terminally: "reconnecting"
            // would be a lie here too.
            if (this.isActive) {
                const label = this.channelLabel || 'stt';
                this.stopStreamingLoop();
                if (this.gapFlushTimer) {
                    clearTimeout(this.gapFlushTimer);
                    this.gapFlushTimer = null;
                }
                this.vad = null;
                this.isActive = false;
                this.pendingAudio = [];
                this.worker = null;
                console.error(`[LocalWhisperSTT/${label}] worker exited unexpectedly (code=${code}, inFlight=${hadInFlight}) — channel stopped`);
                this.emit('error', markLocalSttUnavailable(new Error(
                    `The local STT engine stopped unexpectedly on the ${label} channel (worker exited unexpectedly, code=${code}) — ` +
                    `nothing further will be transcribed on it. End and restart the meeting; if it keeps happening, ` +
                    `choose a smaller local model or use a cloud STT provider.`,
                ), 'worker_stopped'));
            }
        };
        this.worker.on('exit', exitHandler);

        // Dual-channel Nemotron only: stash the exact function references so
        // beginWorkerTermination() can remove ONLY these three via
        // worker.off(), never removeAllListeners() — this worker may be
        // SHARED with another LocalWhisperSTT instance and
        // sharedWorkerRegistry.ts's own listener, all attached to the same
        // object. Non-Nemotron workers are never shared, so they don't need
        // this bookkeeping.
        if (this.sharesWorker) {
            this.nemotronMessageHandler = messageHandler;
            this.nemotronErrorHandler = errorHandler;
            this.nemotronExitHandler = exitHandler;
        }
    }

    private flushPending(): void {
        // The worker has just become usable. While it loaded, every interim
        // tick was a stall, so after a slow load (or a download) the loop is
        // backed off like after a long silence: put it back, as speech does.
        this.wakeStreamingLoop();
        // Push the cached prompt AND (nemotron-rnnt only) the resolved
        // lang_id to the worker FIRST so the queued transcribes see both on
        // their initial run (worker honors the latest cached prompt / lang_id
        // for whichever transcribe/pushAudio arrives next).
        this.maybePushPromptToWorker();
        this.maybePushNemotronLangToWorker();
        const queued = this.pendingAudio.splice(0);
        queued.forEach(({ audio, nemotronReset }) => this.sendTranscribe(audio, false, nemotronReset));
        if (this.isDrainingFinals && queued.length === 0 && this.drainingFinalsInFlight === 0 && this.worker) {
            this.beginWorkerTermination(this.worker);
        }
    }

    private beginWorkerTermination(w: Worker): void {
        this.clearWorkerReadyDeadline();
        this.worker = null;
        this.workerReady = false;
        this.isDrainingFinals = false;
        this.drainingFinalsInFlight = 0;
        this.finalTasksOutstanding = 0;
        // Free the shared ONNX gate slot on clean shutdown — the session's
        // BFCArena is being torn down with the worker, so the slot can go.
        if (this.slotRelease) { this.slotRelease(); this.slotRelease = null; }
        // Reset the sent-prompt tracker: a future spawnWorker call will get a
        // fresh worker with empty cache, so we must re-push on next ready.
        this.contextPromptSentToWorker = '';
        // F-205: the drain is over (normally or by watchdog) — cancel the bound.
        if (this.drainWatchdogTimer) { clearTimeout(this.drainWatchdogTimer); this.drainWatchdogTimer = null; }
        // Same reasoning for nemotron-rnnt's lang_id: a fresh worker's
        // NemotronEngine starts at its own DEFAULT_LANG_ID (0/English), not
        // whatever this instance last resolved — must re-push on next ready.
        this.nemotronLangIdSentToWorker = null;

        if (this.sharesWorker) {
            // The shared worker may OUTLIVE this instance — the other channel
            // can still be actively using it (see sharedWorkerRegistry.ts's
            // refcount), and sharedWorkerRegistry.ts's OWN listener is also
            // attached directly to this same Worker object. removeAllListeners
            // is indiscriminate — it would strip the SURVIVING channel's
            // handlers (silently killing its transcription) AND the
            // registry's own 'message' listener (hanging every future
            // acquireSharedNemotronWorker join on this worker, since nothing
            // is left to resolve its `ready` wait) AND leave zero 'error'
            // listeners on the Worker object for a future real crash, which
            // Node's EventEmitter contract turns into an unhandled throw.
            // So: remove ONLY the exact handler references THIS instance
            // itself attached in attachWorkerListeners(), via worker.off()
            // (== removeListener), never removeAllListeners(), for this
            // shared-worker case.
            if (this.nemotronMessageHandler) { w.off('message', this.nemotronMessageHandler); this.nemotronMessageHandler = null; }
            if (this.nemotronErrorHandler) { w.off('error', this.nemotronErrorHandler); this.nemotronErrorHandler = null; }
            if (this.nemotronExitHandler) { w.off('exit', this.nemotronExitHandler); this.nemotronExitHandler = null; }
            //
            // release() decides whether the underlying worker is asked to
            // stop (refcount reaches 0) or just loses this one channel.
            if (this.nemotronWorkerRelease) { this.nemotronWorkerRelease(); this.nemotronWorkerRelease = null; }
            this.nemotronChannelId = null;
            return;
        }

        // Non-Nemotron: this worker is never shared with another
        // LocalWhisperSTT instance or the registry, so indiscriminate
        // removal is correct and simplest here — unchanged from before this
        // fix.
        this.expectedWorkerExits.add(w);
        w.removeAllListeners('message');
        w.removeAllListeners('error');
        // The worker lives on until it reaches an idle point, and a Worker
        // 'error' with no listener is an uncaught exception in THIS process.
        w.on('error', () => { /* already retired — nothing to surface */ });
        // Cooperative stop, never w.terminate(): this used to wait five
        // seconds and then terminate, which only narrowed the window. A model
        // load or an inference that outlasted the timer was killed inside a
        // native ONNX call, and that aborts the whole app (see
        // onnxWorkerShutdown.ts — the crash a 2.9.2 user reported).
        retireOnnxWorker(w);
    }
}
