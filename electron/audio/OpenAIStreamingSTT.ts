/**
 * OpenAIStreamingSTT - WebSocket-first, REST-fallback Speech-to-Text for OpenAI
 *
 * Priority chain (automatic, with audio buffering during transitions):
 *   1. WebSocket Realtime API → gpt-live-transcribe      (streams while speaking; client commit at local VAD end)
 *   2. WebSocket Realtime API → gpt-4o-transcribe        (server VAD, noise reduction)
 *   3. WebSocket Realtime API → gpt-4o-mini-transcribe   (server VAD, noise reduction)
 *   4. REST API              → whisper-1                 (client VAD flush)
 *
 * Implements the same EventEmitter interface as all other STT providers:
 *   Events:  'transcript' ({ text, isFinal, confidence }), 'error' (Error)
 *   Methods: start(), stop(), write(chunk), setSampleRate(), setAudioChannelCount(),
 *            setRecognitionLanguage(), setCredentials(), notifySpeechEnded()
 */

import { EventEmitter } from 'events';
import type { ClientRequest } from 'http';
import WebSocket from 'ws';
import { MAIN_GIVES_UP_AFTER_ERRORS, restAccountVerdict, restRetryDelayMs, restUploadMayPassLater } from './sttErrorClassifier.mjs';
import { retryAfterMs } from './RestSTT';
import { safeDetachAndClose } from './wsSafeTeardown';
import axios from 'axios';
import FormData from 'form-data';
import { RECOGNITION_LANGUAGES } from '../config/languages';
import { streamingStttWsOptions } from './dnsHelpers';
import { OpenAITranscriptTurnCoalescer } from './openaiTranscriptTurnCoalescer';
import { OpenAILiveTranscriptItems } from './openaiLiveTranscriptItems';
import { RealtimeSilenceTail } from './realtimeSilenceTail';
import { resolveSttModel } from './sttModelCatalog';
import { isDefaultOpenAiSttBase } from './openaiSttBaseUrl';
import { currentWhisperGlossaryPrompt, isGlossaryEcho } from './sttContextTerms';
import { SttReopenMark, type SttErrorReopen } from './sttReopen';
import { ServerDoor } from './serverDoor';

// ─── Constants ────────────────────────────────────────────────────────────────

const REALTIME_WS_URL = 'wss://api.openai.com/v1/realtime?intent=transcription';
const REST_ENDPOINT   = 'https://api.openai.com/v1/audio/transcriptions';

/** Derive REST transcription endpoint from a user-supplied base URL.
 *  Strips a trailing slash so we don't end up with `//v1/...`. Accepts both
 *  `https://my-host.tld` and `https://my-host.tld/v1` (the latter occurs in the wild). */
function deriveRestEndpoint(baseUrl: string): string {
    const trimmed = baseUrl.replace(/\/+$/, '');
    return /\/v\d+$/.test(trimmed)
        ? `${trimmed}/audio/transcriptions`
        : `${trimmed}/v1/audio/transcriptions`;
}

/**
 * WebSocket model priority order.
 *
 * gpt-live-transcribe leads (2026-09-23): it "returns transcript deltas as
 * speech arrives", where gpt-4o-transcribe emits deltas only "after a committed
 * audio turn" (developers.openai.com, Realtime transcription — which names the
 * live model as the recommended starting point). With gpt-4o-transcribe the
 * first word of a transcript could not exist until the server VAD had heard a
 * full second of silence. The live model takes no server VAD, so turns are
 * committed by the client at the native VAD's speech end (notifySpeechEnded).
 */
const LIVE_WS_MODEL = 'gpt-live-transcribe';
const WS_MODELS = [LIVE_WS_MODEL, 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe'] as const;
type WsModel = typeof WS_MODELS[number];
/** "low: live captions" — the documented setting for text shown while people talk. */
export const OPENAI_LIVE_TRANSCRIBE_DELAY = 'low';
/** Real-time silence after speech end for the server-VAD models: hangover (>= 500) + 700 >= silence_duration_ms 1000. See realtimeSilenceTail.ts. */
export const OPENAI_SILENCE_TAIL_MS = 700;
/** The API rejects a commit of less than 100 ms of audio. */
const LIVE_COMMIT_MIN_SAMPLES = 2_400;
/** One monologue without a 0.5 s pause still gets a final every 30 s. */
const LIVE_MAX_UNCOMMITTED_SAMPLES = 24_000 * 30;
/** With no server VAD nothing drains a silence-only buffer; clear it every 30 s. */
const LIVE_SILENCE_CLEAR_SAMPLES = 24_000 * 30;

/** Max consecutive WebSocket failures before advancing to next model / REST */
const MAX_WS_FAILURES_PER_MODEL = 3;

/** Exponential backoff reconnect delays */
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS  = 30_000;
/** A timer may fire this much before its time by Date.now(). */
const TIMER_SLACK_MS = 100;

/** Keep-alive ping interval (ms) — prevents idle disconnects */
const KEEPALIVE_INTERVAL_MS = 20_000;

/** Rolling audio ring-buffer: sized for worst-case raw INPUT audio (48kHz stereo 16-bit × 30s).
 *  The ring buffer stores PRE-RESAMPLED chunks from write(), not the 24kHz WS output. */
const MAX_RING_BUFFER_BYTES = 48_000 * 2 * 2 * 30; // 5 760 000 bytes (48kHz stereo × 16-bit × 30s)
/** Once a stand-in may be listening, only this much is kept, as the other providers do. */
const STAND_IN_RING_BUFFER_SECONDS = 10;
/** In the ring buffer: a live-model turn that ended here while no session was ready. An empty chunk, so it adds no audio. */
const TURN_END = Buffer.alloc(0);

/** REST safety-net flush interval when in REST fallback mode */
const REST_SAFETY_NET_MS = 10_000;
/** Audio of failed uploads kept to go up again: the newest this many seconds, as RestSTT keeps. */
const REST_MAX_HELD_SECONDS = 60;

/** Minimum buffered bytes before attempting a REST upload */
const REST_MIN_UPLOAD_BYTES = 4_000;

/**
 * WebSocket audio batching: 24 kHz samples per append (100 ms). It was 250 ms,
 * which held every chunk back by up to a quarter second — and during the native
 * keepalive cadence (20 ms of audio per 100 ms) took ~1.25 s to fill, delaying
 * the very silence the server VAD waits for. Ten appends a second is well
 * inside what the Realtime API takes.
 */
export const SEND_THRESHOLD_SAMPLES = 2400;

/** Silence RMS threshold — skip REST uploads for silent buffers */
const SILENCE_RMS_THRESHOLD = 50;

/** PCM parameters */
const WS_SAMPLE_RATE      = 24_000; // OpenAI Realtime API requires 24 kHz for pcm16
const REST_SAMPLE_RATE    = 16_000; // whisper-1 REST accepts 16 kHz
const BITS_PER_SAMPLE     = 16;
const NUM_CHANNELS        = 1;

// ─── State ────────────────────────────────────────────────────────────────────

type Mode = 'ws' | 'rest';

// ─── Class ────────────────────────────────────────────────────────────────────

/**
 * The terminal error for a refused realtime handshake, or null when the
 * refusal may pass (5xx, a plain 429 rate limit): those keep the normal
 * retry and model fallback. 401 bad key, 403 region or project access, and a
 * 429 whose body says insufficient_quota (no credits) are final for every
 * model and for the REST fallback, which use the same key.
 */
export function openAiHandshakeVerdict(status: number, body: string): Error | null {
    let message = '';
    let type = '';
    try {
        const parsed = JSON.parse(body);
        message = String(parsed?.error?.message ?? '').trim();
        type = String(parsed?.error?.code || parsed?.error?.type || '').trim();
    } catch {
        message = body.trim().slice(0, 200);
    }
    const outOfCredits = /insufficient_quota|credit_balance_exhausted/i.test(`${type} ${body}`);
    if (status === 429 && outOfCredits) {
        return Object.assign(new Error(`insufficient_quota: ${message || 'OpenAI account has no credits left'}`), {
            code: 'insufficient_quota', httpStatus: 429, terminal: true,
        });
    }
    if (status !== 401 && status !== 403) return null;
    const what = status === 401 ? 'OpenAI rejected the API key (invalid API key)' : 'OpenAI refused access';
    return Object.assign(new Error(message ? `${what}: ${message}` : what), {
        code: type || `openai_${status}`, httpStatus: status, terminal: true,
    });
}

/** A connect that never got to OpenAI: no address, no route, or no TCP connection. */
function neverReachedOpenAi(err: NodeJS.ErrnoException | undefined): err is NodeJS.ErrnoException {
    return err?.syscall === 'connect' || err?.syscall === 'getaddrinfo' || err?.code === 'ENOTFOUND' || err?.code === 'EAI_AGAIN';
}

export class OpenAIStreamingSTT extends EventEmitter {
    // Public config
    private apiKey: string;
    private languageKey = 'en';

    // Audio config (set from pipeline)
    private inputSampleRate = 16_000;
    private numChannels     = NUM_CHANNELS;

    // Lifecycle
    private isActive     = false;
    private isConnecting = false;
    private shouldReconnect = false;

    // WebSocket state
    private ws: WebSocket | null = null;
    private wsModelIndex = 0;           // index into WS_MODELS
    private wsFailures   = 0;           // consecutive failures for current WS model
    private reconnectAttempts = 0;
    /** Retryable errors since the last final line: main's own count, which start() does not reset either. */
    private errorsSinceFinal = 0;
    private lastErrorAt = 0;
    private reconnectTimer: NodeJS.Timeout | null = null;
    private keepAliveTimer: NodeJS.Timeout | null = null;
    private connectionTimeoutTimer: NodeJS.Timeout | null = null;
    private sessionSetupTimer: NodeJS.Timeout | null = null;
    private isSessionReady = false;     // set on inbound session.created

    // Audio batching state
    private pcmAccumulator: Int16Array[] = [];
    private pcmAccumulatorLen = 0;

    // Mode
    private mode: Mode = 'ws';

    // Rolling pre-buffer: holds audio while connecting / transitioning
    // Used to avoid losing speech at the start of a WS session or during fallback
    private ringBuffer: Buffer[] = [];
    private ringBufferBytes = 0;
    private ringEvictedThisSession = false;
    private ringEvictedBytes = 0;

    // Rate-limit warning de-dup: per-session set of rate-limit names we've
    // already surfaced an upstream warning for. Server emits rate_limits.updated
    // on every turn; we only warn once per crossing per session.
    private rateLimitWarned: Set<string> = new Set();

    // REST fallback state
    private restChunks: Buffer[]   = [];
    private restTotalBytes         = 0;
    private restSafetyTimer: NodeJS.Timeout | null = null;
    private restIsUploading        = false;
    /** Audio of a failed upload is back in restChunks and goes up again when this fires. */
    private restRetryTimer: NodeJS.Timeout | null = null;
    /** That audio passed the silence check once; the silence after it must not make it fail now. */
    private restHasFailedAudio     = false;
    /** After a 429 with a retry-after: upload nothing until this time. */
    private restRateLimitedUntil   = 0;
    /** Counts meetings: an upload that outlives its own has no say in the next one. */
    private session                = 0;
    private restFlushPending       = false;

    // Custom OpenAI-compatible endpoint (e.g. self-hosted Speaches). When set, the
    // WebSocket Realtime path is skipped — third-party servers don't implement it.
    private restEndpoint: string = REST_ENDPOINT;
    private isCustomEndpoint = false;

    // Coalesce word-level GA completed events into one final turn per utterance.
    private turnCoalescer = new OpenAITranscriptTurnCoalescer();
    // gpt-live-transcribe: per-item deltas, final on the item's completed event.
    private liveItems = new OpenAILiveTranscriptItems();
    // Set once the server acknowledges our session.update; a config error
    // before that on the live model means the account/endpoint can't use it.
    private sessionConfigAcked = false;
    // Live model: audio appended since the last commit, and whether any of it
    // was more than the native keepalive's all-zero frames.
    private appendedSinceCommitSamples = 0;
    private speechSinceCommit = false;
    /** This meeting hit insufficient_quota: stopped for good until the next start(). */
    private outOfCredits = false;
    /** Process-wide: this account rejected the live model once; don't pay that per meeting. */
    private static liveModelRejected = false;
    /** Why the next session opens, for the diagnostics (sttReopen.ts). */
    private readonly reopen = new SttReopenMark();
    private readonly door = new ServerDoor(() => REALTIME_WS_URL, () => this._dialNow());
    private readonly silenceTail = new RealtimeSilenceTail({
        tailMs: OPENAI_SILENCE_TAIL_MS,
        format: () => ({ sampleRate: this.inputSampleRate, channels: this.numChannels }),
        sink: (pcm) => this._writeAudio(pcm),
    });

    // Suppress duplicate final emits (finalize flush + speech_stopped, etc.).
    private lastFinalEmitText = '';
    private lastFinalEmitAt = 0;
    private static readonly FINAL_DEDUPE_MS = 2500;

    // ─── Constructor ──────────────────────────────────────────────────────────

    /** Where the WS_MODELS ladder starts: the model picked in Settings
     *  (sttModelCatalog.ts), whose own fallbacks are the models after it. */
    private readonly preferredModelIndex: number;

    constructor(apiKey: string, baseUrl?: string, preferredModel?: string) {
        super();
        this.apiKey = apiKey;
        this.preferredModelIndex = Math.max(0, WS_MODELS.indexOf(resolveSttModel('openai', preferredModel) as WsModel));
        const effectiveBase = (baseUrl || '').trim();
        if (!isDefaultOpenAiSttBase(effectiveBase)) {
            this.restEndpoint = deriveRestEndpoint(effectiveBase);
            this.isCustomEndpoint = true;
            console.log(`[OpenAIStreaming] Initialized — custom endpoint (REST only): ${this.restEndpoint}`);
        } else {
            console.log('[OpenAIStreaming] Initialized — WebSocket priority (gpt-live-transcribe → gpt-4o-transcribe → gpt-4o-mini-transcribe → whisper-1 REST)');
        }
    }

    // ─── Public Configuration (STTProvider interface) ─────────────────────────

    public setApiKey(apiKey: string): void {
        const changed = this.apiKey !== apiKey;
        this.apiKey = apiKey;
        console.log('[OpenAIStreaming] API key updated');
        // The WebSocket's Authorization header is sent in the handshake and cannot
        // be updated on an established connection. If we're already streaming, the
        // live socket would continue to authenticate with the previous key until
        // its next reconnect — which is the wrong behavior for a security-relevant
        // setter (e.g. rotation of a leaked key). Mirror setRecognitionLanguage's
        // close+reopen so a rotated key takes effect immediately.
        if (changed && this.isActive && this.mode === 'ws') {
            console.log('[OpenAIStreaming] Reconnecting WS to apply new API key');
            this._closeWs(true);
            this.reopen.replaced();
            this._connectWs();
        }
    }

    public setSampleRate(rate: number): void {
        if (this.inputSampleRate === rate) return;
        this.inputSampleRate = rate;
        console.log(`[OpenAIStreaming] Input sample rate set to ${rate}Hz`);
    }

    public setAudioChannelCount(count: number): void {
        if (this.numChannels === count) return;
        this.numChannels = count;
        console.log(`[OpenAIStreaming] Channel count set to ${count}`);
    }

    public setRecognitionLanguage(key: string): void {
        const prev = this.languageKey;
        this.languageKey = key;
        if (key !== prev && this.isActive && this.mode === 'ws') {
            console.log(`[OpenAIStreaming] Language changed to ${key} — restarting WS session`);
            this._closeWs(true);
            this.reopen.replaced();
            this._connectWs();
        }
    }

    /** No-op — no credential files needed */
    public setCredentials(_path: string): void {}

    // ─── Lifecycle ────────────────────────────────────────────────────────────

    public start(): void {
        if (this.isActive) return;
        console.log('[OpenAIStreaming] Starting...');
        this.isActive       = true;
        this.shouldReconnect = true;
        this.outOfCredits   = false;
        // The picked model first. A live pick on an account that refused the
        // live model once already starts on the step it fell back to.
        this.wsModelIndex   = this.preferredModelIndex === 0 && OpenAIStreamingSTT.liveModelRejected
            ? WS_MODELS.indexOf('gpt-4o-transcribe')
            : this.preferredModelIndex;
        this.wsFailures     = 0;
        this.reconnectAttempts = 0;
        this.ringEvictedThisSession = false;
        this.ringEvictedBytes = 0;
        this.rateLimitWarned.clear();
        // Defensive: if a prior stop() raced an in-flight REST upload, these
        // flags might be stale. Clean slate guarantees the first REST flush
        // after restart isn't surprise-deferred by an orphaned axios promise.
        this.restIsUploading  = false;
        this.restFlushPending = false;
        this.restHasFailedAudio = false;
        this.reopen.clear();
        this.turnCoalescer.reset();
        this.liveItems.reset();

        // Custom endpoints (e.g. Speaches) don't implement OpenAI's Realtime WebSocket
        // protocol. Go straight to REST mode for them.
        if (this.isCustomEndpoint) {
            this.mode = 'rest';
            this._switchToRest();
            return;
        }

        this.mode = 'ws';
        this._connectWs();
    }

    public stop(): void {
        if (!this.isActive) return;
        console.log('[OpenAIStreaming] Stopping...');
        this.silenceTail.cancel();
        this._finishPendingText();
        this.isActive        = false;
        this.shouldReconnect = false;

        // Flush any remaining buffered audio to the WS before closing so we
        // don't silently drop up to ~250ms of speech at the end of a session.
        // Then commit the input buffer so the server transcribes the trailing
        // audio even if its VAD hasn't tripped on the silence yet.
        // Split append/commit into separate try blocks: a failed append must NOT
        // bypass the commit — the server still has buffered audio from prior
        // _sendWsAudioChunk calls that should be transcribed.
        if (this.mode === 'ws' && this.ws?.readyState === WebSocket.OPEN &&
            this.isSessionReady) {
            try {
                if (this.pcmAccumulatorLen > 0) {
                    const combined = new Int16Array(this.pcmAccumulatorLen);
                    let offset = 0;
                    for (const arr of this.pcmAccumulator) {
                        combined.set(arr, offset);
                        offset += arr.length;
                    }
                    this.ws.send(JSON.stringify({
                        type:  'input_audio_buffer.append',
                        audio: Buffer.from(combined.buffer).toString('base64'),
                    }));
                }
            } catch (err) {
                console.warn('[OpenAIStreaming][WS] Stop append failed (continuing to commit):', err);
            }
            try {
                this.ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
                console.log('[OpenAIStreaming][WS] Stop — committed input buffer');
            } catch (err) {
                console.warn('[OpenAIStreaming][WS] Stop commit failed:', err);
            }
        }

        this._clearTimers();
        this._closeWs(false);
        this._stopRestTimer();
        this._clearRestRetry();

        this.restChunks     = [];
        this.restTotalBytes = 0;
        // Reset REST flush state too — without this, a `restFlushPending=true`
        // left over from an in-flight upload at stop time would cause the
        // finally re-entry in _restFlushAndUpload() to schedule another
        // upload that the new isActive guard at entry now correctly rejects,
        // but it's cleaner to flip the latch here so future readers don't
        // wonder why the entry guard exists at all.
        this.restFlushPending = false;
        // Note: restIsUploading is NOT reset to false synchronously — there
        // may be an in-flight axios POST whose finally needs to observe the
        // true value to take its early-return branch. The axios timeout caps
        // the wait at 30s in the worst case.
        this.ringBuffer     = [];
        this.ringBufferBytes = 0;
        this.pcmAccumulator = [];
        this.pcmAccumulatorLen = 0;
        // As in RestSTT.stop(): start() right behind this one is the same meeting.
        queueMicrotask(() => { if (!this.isActive) this.session++; });
    }

    public write(chunk: Buffer): void {
        if (!this.isActive) return;
        this.silenceTail.observe(chunk);
        this._writeAudio(chunk);
    }

    private _writeAudio(chunk: Buffer): void {
        if (!this.isActive) return;

        if (this.mode === 'ws') {
            // Out of credits: no socket will open this meeting, so nothing
            // would ever flush a pre-buffer — don't fill one.
            if (this.outOfCredits) return;
            // Always push to ring-buffer while not yet connected (pre-buffer),
            // and while the socket is closing: what is written then is dropped.
            if (!this.isSessionReady || this.ws?.readyState !== WebSocket.OPEN) {
                this._ringBufferPush(chunk);
                // Lazy connect only when there is no socket at all. Between a
                // socket's 'open' and its session.created, isConnecting is
                // already false: without `!this.ws` a chunk landing in that
                // window opened a SECOND socket, and the first one's
                // session.created then flushed the ring buffer into the new,
                // still-connecting socket, where it was dropped.
                if (!this.ws && !this.isConnecting && this.shouldReconnect && !this.reconnectTimer) {
                    this._connectWs();
                }
                return;
            }
            this._sendWsAudioChunk(chunk);
        } else {
            // REST mode — accumulate for batch upload. Not once the key or
            // account was refused: every upload would fail the same way.
            if (this.outOfCredits) return;
            this.restChunks.push(chunk);
            this.restTotalBytes += chunk.length;
        }
    }

    /**
     * Called by Rust native VAD when speech ends.
     * On the live model: this IS the turn boundary — commit, and the item's
     *   completed event becomes the final.
     * On the server-VAD models: keep the audio clock real-time so the server's
     *   silence_duration_ms elapses in wall time (realtimeSilenceTail.ts).
     * On REST fallback path: triggers immediate flush.
     */
    public notifySpeechEnded(): void {
        if (!this.isActive) return;
        if (this.mode === 'rest') {
            console.log('[OpenAIStreaming][REST] Speech ended — flushing buffer');
            this._restFlushAndUpload();
            return;
        }
        if (this._isLiveModel()) {
            this._commitLiveTurn();
        } else {
            this.silenceTail.start();
        }
    }

    private _currentWsModel(): WsModel {
        return WS_MODELS[this.wsModelIndex] ?? WS_MODELS[0];
    }

    private _isLiveModel(): boolean {
        return this._currentWsModel() === LIVE_WS_MODEL;
    }

    /**
     * Live model turn boundary. Guarded: a commit of < 100 ms, or of nothing
     * but keepalive zeros, is rejected by the API as an 'error' — and every
     * emitted error advances main.ts's consecutive-error counter.
     */
    private _commitLiveTurn(): void {
        if (this.ws?.readyState !== WebSocket.OPEN || !this.isSessionReady) {
            // Reconnecting: the turn ends after the audio that is waiting. The end
            // used to be dropped, and the sentence had no final until the next one
            // ended (2026-12-24).
            this._ringBufferPush(TURN_END);
            return;
        }
        this._sendAccumulated();
        if (!this.speechSinceCommit || this.appendedSinceCommitSamples < LIVE_COMMIT_MIN_SAMPLES) return;
        try {
            this.ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
        } catch (err) {
            console.warn('[OpenAIStreaming][WS] Live commit failed:', err);
            return;
        }
        this.appendedSinceCommitSamples = 0;
        this.speechSinceCommit = false;
    }

    /**
     * In REST mode (a custom endpoint, or the whisper-1 fallback), an upload
     * is on its way, queued or to be tried again: a transcript may still come. Read by
     * dictation's last-words wait only.
     */
    public hasPendingWork(): boolean {
        return this.isActive && this.mode === 'rest' && (this.restIsUploading || this.restFlushPending || this.restRetryTimer !== null);
    }

    public finalize(): void {
        if (!this.isActive) return;
        if (this.mode === 'rest') {
            console.log('[OpenAIStreaming][REST] Finalize — flushing buffer');
            this._restFlushAndUpload();
            return;
        }
        if (this._isLiveModel()) {
            // The same turn end as at a speech end: kept while reconnecting, and
            // nothing when nothing waits at the server. OpenAI answers an empty
            // commit with an error: a dictation threw its live text away for it
            // and uploaded the recording again, and in a meeting main counts it
            // towards the five that give the channel up (2026-12-24).
            this._commitLiveTurn();
            return;
        }
        if (this.ws?.readyState !== WebSocket.OPEN || !this.isSessionReady) return;

        // Split append/commit into separate try blocks — a failed append must
        // not bypass the commit; server-buffered audio from earlier chunks
        // should still be transcribed.
        try {
            if (this.pcmAccumulatorLen > 0) {
                const combined = new Int16Array(this.pcmAccumulatorLen);
                let offset = 0;
                for (const arr of this.pcmAccumulator) {
                    combined.set(arr, offset);
                    offset += arr.length;
                }
                this.pcmAccumulator = [];
                this.pcmAccumulatorLen = 0;
                this.ws.send(JSON.stringify({
                    type:  'input_audio_buffer.append',
                    audio: Buffer.from(combined.buffer).toString('base64'),
                }));
            }
        } catch (err) {
            console.error('[OpenAIStreaming][WS] Finalize append failed (continuing to commit):', err);
        }
        this.silenceTail.cancel();
        try {
            this.ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
            console.log('[OpenAIStreaming][WS] Finalize — committed input buffer');
            this.appendedSinceCommitSamples = 0;
            this.speechSinceCommit = false;
        } catch (err) {
            console.error('[OpenAIStreaming][WS] Finalize commit failed:', err);
        }
        // Do not flush the coalescer here — commit triggers server VAD/transcription
        // and speech_stopped will emit one coalesced final. Flushing here duplicates
        // the same text as a second final turn downstream.
    }

    // ─── WebSocket Path ───────────────────────────────────────────────────────

    private _connectWs(): void {
        if (this.isConnecting || !this.shouldReconnect) return;
        this.isConnecting  = true;
        this.isSessionReady = false;
        this.sessionConfigAcked = false;
        this.appendedSinceCommitSamples = 0;
        this.speechSinceCommit = false;

        // Defensive: ensure no stale timers from a previous connect attempt
        // remain armed against the next socket. _closeWs() should have cleared
        // these, but if _connectWs is ever called without a prior close (e.g.
        // future refactor), we don't want an orphaned 10s timer to kill the
        // new socket out of nowhere.
        this._clearConnectAndSessionTimers();
        this.door.watch();

        const model: WsModel = this._currentWsModel();
        console.log(`[OpenAIStreaming] Connecting WebSocket (model=${model}, attempt=${this.reconnectAttempts + 1})...`);

        // streamingStttWsOptions: IPv4-only DNS + 15s handshake cap (dnsHelpers.ts).
        // Bound to a local so every handler below can check it still owns
        // this.ws before touching shared state (F-203, as in Soniox/Deepgram).
        let request: ClientRequest | undefined;
        let connectError: Error | undefined;
        const ws = new WebSocket(REALTIME_WS_URL, streamingStttWsOptions({
            headers: {
                Authorization: `Bearer ${this.apiKey}`,
            },
            finishRequest: (req: ClientRequest) => { request = req; req.end(); },
        }) as WebSocket.ClientOptions);
        this.ws = ws;

        // A refused handshake (bad key, region, no credit) used to reach only
        // the 'error' log below: three models x three attempts ran with no
        // status (~20 s), then a REST fallback that failed the same way.
        ws.on('unexpected-response', (_req: unknown, res: any) => {
            if (ws !== this.ws) return;
            const status = Number(res?.statusCode) || 0;
            let body = '';
            let handled = false;
            const finish = () => {
                if (handled) return;
                handled = true;
                this._handleRefusedHandshake(ws, status, body);
            };
            res.on('data', (chunk: Buffer) => { if (body.length < 4000) body += chunk.toString(); });
            res.on('end', finish);
            res.on('error', finish);
        });

        // 10-second connection timeout to prevent hanging on dropped networks
        this.connectionTimeoutTimer = setTimeout(() => {
            console.warn(`[OpenAIStreaming] WebSocket connection timed out after 10s (attempt=${this.reconnectAttempts + 1})`);
            if (this.ws) {
                // Read before the teardown: is TCP itself still unanswered?
                if (request?.socket?.connecting) {
                    connectError = Object.assign(new Error('connect ETIMEDOUT api.openai.com:443'), { code: 'ETIMEDOUT', syscall: 'connect' });
                }
                // safeDetachAndClose (F-201): the socket is CONNECTING here by
                // construction (this timer is cleared in 'open'), and a bare
                // strip-then-close turns ws's abort error into an
                // uncaughtException → irreversible emergencyCloseDatabase.
                safeDetachAndClose(this.ws);
                this.ws = null;
                this.isConnecting = false;
                this._handleWsClose(1006, Buffer.from('Connection Timeout'), connectError);
            }
        }, 10_000);

        ws.on('open', () => {
            if (ws !== this.ws) return;
            this.door.leave();
            if (this.connectionTimeoutTimer) {
                clearTimeout(this.connectionTimeoutTimer);
                this.connectionTimeoutTimer = null;
            }
            console.log(`[OpenAIStreaming] WebSocket open — sending session config (model=${model})`);
            this.isConnecting      = false;
            this.reconnectAttempts = 0;

            // Start 5-second timeout waiting for session.created from server
            this.sessionSetupTimer = setTimeout(() => {
                console.warn(`[OpenAIStreaming] Server accepted connection but failed to create session within 5s. Forcing disconnect...`);
                // Force a disconnect to trigger the fallback logic. Mirror the
                // connectionTimeoutTimer callback by explicitly clearing
                // isConnecting — _handleWsClose will also clear it, but the
                // symmetry guards against a refactor that breaks one path.
                if (this.ws) {
                    // safeDetachAndClose (F-201): socket is OPEN here, but a
                    // socket error during the close handshake would also
                    // escape a listener-less emitter.
                    safeDetachAndClose(this.ws);
                    this.ws = null;
                    this.isConnecting = false;
                    this._handleWsClose(1008, Buffer.from('Session Setup Timeout'));
                }
            }, 5_000);

            ws.send(JSON.stringify(this._buildSessionUpdate(model)));
        });

        ws.on('message', (raw: WebSocket.Data) => {
            if (ws !== this.ws) return;
            try {
                // WebSocket.Data is `Buffer | ArrayBuffer | Buffer[]`. On fragmented
                // frames `ws` delivers an array of Buffers — calling `.toString()`
                // on the array would yield "buf1,buf2" (Array.prototype.toString),
                // failing JSON.parse silently. Normalize first.
                const text = Array.isArray(raw)
                    ? Buffer.concat(raw).toString('utf8')
                    : Buffer.isBuffer(raw)
                        ? raw.toString('utf8')
                        : raw instanceof ArrayBuffer
                            ? Buffer.from(raw).toString('utf8')
                            : String(raw);
                const msg = JSON.parse(text);
                this._handleWsMessage(msg);
            } catch (err) {
                console.error('[OpenAIStreaming] WS parse error:', err);
            }
        });

        ws.on('error', (err: Error) => {
            console.error(`[OpenAIStreaming] WS error: ${err.message}`);
            // The 'close' event will follow, so we handle reconnect there.
            connectError = err;
        });

        ws.on('close', (code: number, reason: Buffer) => {
            if (ws !== this.ws) return;
            this.ws = null;
            this._handleWsClose(code, reason, connectError);
        });
    }

    private _handleRefusedHandshake(ws: WebSocket, status: number, body: string): void {
        if (ws === this.ws && this.isActive) {
            const verdict = openAiHandshakeVerdict(status, OpenAIStreamingSTT._scrubBearerTokens(body));
            if (verdict) {
                console.error(`[OpenAIStreaming] ${verdict.message} — not reconnecting`);
                // Every model and the REST fallback use the same key/account.
                this.shouldReconnect = false;
                if ((verdict as any).code === 'insufficient_quota') this.outOfCredits = true;
                this.emit('error', verdict);
            }
        }
        // With an 'unexpected-response' listener ws leaves the request open;
        // terminate() ends it and runs 'close' (which stops on !shouldReconnect
        // or carries on with the usual model fallback).
        try { ws.terminate(); } catch { /* already closed */ }
    }

    /** The session.update sent on open, per model (the live model's shape differs). */
    private _buildSessionUpdate(model: WsModel): Record<string, unknown> {
        // Configure the transcription session
        // 'auto' key → empty string so Whisper/gpt-4o-transcribe auto-detects the language
        const lang = (this.languageKey && this.languageKey !== 'auto')
            ? (RECOGNITION_LANGUAGES[this.languageKey]?.iso639 ?? '')
            : '';

        const live = model === LIVE_WS_MODEL;
        const transcription: { model: string; language?: string; languages?: string[]; delay?: string; prompt?: string } = { model };
        if (live) {
            // The live model takes `languages` (a list) and `delay`; the
            // documented example is exactly this shape.
            transcription.delay = OPENAI_LIVE_TRANSCRIBE_DELAY;
            if (lang) transcription.languages = [lang];
        } else if (lang) {
            transcription.language = lang;
        }
        // The user's dictionary (sttContextTerms.ts). gpt-4o-transcribe models
        // document `prompt`; the live model's session documents no such field,
        // and an unknown field there costs the whole session (see below).
        if (!live) {
            const prompt = currentWhisperGlossaryPrompt();
            if (prompt) transcription.prompt = prompt;
        }

        return {
            type: 'session.update',
            session: {
                type: 'transcription',
                audio: {
                    input: {
                        format: {
                            type: 'audio/pcm',
                            rate: WS_SAMPLE_RATE,
                        },
                        transcription,
                        // Live model: turn_detection MUST be null ("doesn't
                        // support server_vad or semantic_vad"), and
                        // noise_reduction is left out — the documented live
                        // session carries neither, and an unknown field there
                        // would cost the whole session, not just the feature.
                        ...(live ? { turn_detection: null } : {
                            noise_reduction: { type: 'near_field' },
                            turn_detection: {
                                type:                'server_vad',
                                threshold:           0.5,
                                prefix_padding_ms:   300,
                                // 1000ms reduces micro-turns that fragment one sentence into
                                // many word-sized completed events (overlay queue rows).
                                silence_duration_ms: 1000,
                            },
                        }),
                    },
                },
            },
        };
    }

    private _handleWsClose(code: number, reason: Buffer, cause?: Error): void {
        this.isConnecting   = false;
        this.isSessionReady = false;
        // Tear down per-connect timers + keepalive. We deliberately leave
        // `reconnectTimer` alone here — the close path may want to (re-)arm it
        // a few lines down via _scheduleWsReconnect when shouldReconnect=true.
        this._clearKeepAlive();
        this._clearConnectAndSessionTimers();
        console.log(`[OpenAIStreaming] WS closed (code=${code}, reason=${reason.toString() || 'none'})`);
        this._finishPendingText(true);

        if (!this.shouldReconnect) return;
        this.reopen.lost(code);

        if (neverReachedOpenAi(cause)) {
            // The next model and the REST fallback use the same host, so walking
            // on to them could not help: ~17 s without a network used to leave
            // the rest of the meeting on whisper-1 uploads (2026-12-24). The same
            // model tries again every second or two: nothing reaches a server that
            // would have to be spared, and waits of up to 30 s kept the live text
            // away long after the network was back (2026-12-25). Main hears of it
            // less and less often, as of any retry: it shows "reconnecting", and
            // the fifth error, after half a minute, hands over to a stand-in.
            const wait = Math.min(RECONNECT_BASE_MS * Math.pow(2, this.errorsSinceFinal), RECONNECT_MAX_MS);
            if (this.errorsSinceFinal === 0 || Date.now() - this.lastErrorAt >= wait - TIMER_SLACK_MS) this._reportError(cause);
            this.reconnectAttempts = Math.min(this.reconnectAttempts, 1);
            this._scheduleWsReconnect();
            return;
        }

        // Count this as a failure
        this.wsFailures++;

        if (this.wsFailures >= MAX_WS_FAILURES_PER_MODEL) {
            // Advance to next WebSocket model
            this.wsModelIndex++;
            this.wsFailures = 0;

            if (this.wsModelIndex >= WS_MODELS.length) {
                // All WS models exhausted — fall back to REST. Surface this to
                // upstream so main.ts's _consecutiveErrors counter advances on
                // sustained WS-layer outages (DNS/TLS/RST) that otherwise churn
                // silently — without this emit, the user would see no banner and
                // no transcripts, just dead air.
                const msg = 'All WebSocket transcription models failed — falling back to whisper-1 REST';
                console.warn(`[OpenAIStreaming] ${msg}`);
                this._reportError(new Error(msg));
                this._switchToRest();
            } else {
                const nextModel = WS_MODELS[this.wsModelIndex];
                console.warn(`[OpenAIStreaming] Switching to next WebSocket model: ${nextModel}`);
                this.reconnectAttempts = 0;
                this._scheduleWsReconnect();
            }
        } else {
            // Same model, retry with backoff (e.g. transient network error)
            this._scheduleWsReconnect();
        }
    }

    private _handleWsMessage(msg: Record<string, any>): void {
        // Late-arrival guard. The ws library can deliver a buffered server frame
        // (e.g. session.created) after we have called stop() but
        // before removeAllListeners() drained. Without this guard, the late
        // frame would set isSessionReady=true and call _startKeepAlive(), leaking
        // a 20s setInterval against a class the caller thinks is shut down.
        if (!this.isActive) return;
        switch (msg.type) {
            case 'session.created':
            case 'transcription_session.created':
                if (this.sessionSetupTimer) {
                    clearTimeout(this.sessionSetupTimer);
                    this.sessionSetupTimer = null;
                }
                console.log('[OpenAIStreaming] Session created — flushing ring buffer');
                this.isSessionReady = true;
                this.wsFailures     = 0; // Reset failures on successful session
                this._startKeepAlive();
                this._flushRingBuffer();
                // Session ready for audio: main maps it to awaiting-audio, which
                // clears "Transcription Reconnecting" after a reconnect (2026-11-09).
                try { this.emit('connected', this.reopen.opened()); } catch { /* listeners never break the socket */ }
                break;

            case 'conversation.item.input_audio_transcription.delta': {
                if (this._isLiveModel()) {
                    const preview = this.liveItems.onDelta(msg.item_id, msg.delta ?? '');
                    if (preview) this._emitTranscript(preview, false);
                    break;
                }
                const partial = this.turnCoalescer.onDelta(msg.delta ?? '', msg.item_id);
                if (partial) {
                    this._emitTranscript(partial, false);
                }
                break;
            }

            case 'conversation.item.input_audio_transcription.completed': {
                if (this._isLiveModel()) {
                    // No server VAD on the live model: the completed item IS the
                    // turn's final, and the turn's end is the endpoint.
                    const finalText = this.liveItems.onCompleted(msg.item_id, msg.transcript ?? '');
                    if (finalText) this._emitTranscript(finalText, true);
                    const stillPending = this.liveItems.preview();
                    if (stillPending) this._emitTranscript(stillPending, false);
                    try { this.emit('endpoint', { type: 'utterance_end' }); } catch { /* never break the socket */ }
                    break;
                }
                const preview = this.turnCoalescer.onCompleted(msg.transcript ?? '', msg.item_id);
                // speech_stopped came first (it is what commits the audio), so
                // this completed IS the stopped turn's final — see
                // OpenAITranscriptTurnCoalescer "ORDER".
                const awaited = this.turnCoalescer.takeAwaitedFinal();
                if (awaited) {
                    this._emitTranscript(awaited, true);
                } else if (preview) {
                    this._emitTranscript(preview, false);
                }
                break;
            }

            case 'conversation.item.input_audio_transcription.failed': {
                console.warn('[OpenAIStreaming] The service could not transcribe one turn');
                const heard = this._isLiveModel() ? null : this.turnCoalescer.onFailed(msg.item_id);
                if (heard) this._emitTranscript(heard, true);
                break;
            }

            // Quota observability. OpenAI emits rate_limits.updated each turn
            // with { name, limit, remaining, reset_seconds } per limit type
            // (requests, tokens, ...). Surface a one-shot upstream warning per
            // limit name when remaining/limit drops below 10% — gives the user
            // a soft heads-up before hard 'error' events from the server.
            case 'rate_limits.updated': {
                const limits = Array.isArray(msg.rate_limits) ? msg.rate_limits : [];
                for (const entry of limits) {
                    if (!entry || typeof entry !== 'object') continue;
                    const name = String(entry.name ?? 'unknown');
                    const limit = Number(entry.limit);
                    const remaining = Number(entry.remaining);
                    if (!Number.isFinite(limit) || !Number.isFinite(remaining) || limit <= 0) continue;
                    const ratio = remaining / limit;
                    if (ratio < 0.1 && !this.rateLimitWarned.has(name)) {
                        this.rateLimitWarned.add(name);
                        const resetSec = Number(entry.reset_seconds);
                        console.warn(
                            `[OpenAIStreaming] Rate limit low: ${name} ${remaining}/${limit} ` +
                            `(${(ratio * 100).toFixed(1)}%${Number.isFinite(resetSec) ? `, resets in ${resetSec}s` : ''})`
                        );
                        this.emit('warning', {
                            code: 'rate_limit_low',
                            message: `OpenAI ${name} quota near exhaustion`,
                            name,
                            limit,
                            remaining,
                            resetSeconds: Number.isFinite(resetSec) ? resetSec : undefined,
                        });
                    }
                }
                break;
            }

            // Server's ACK of our session.update. Useful for confirming the server
            // applied our requested config — log only, no behavior change required.
            case 'session.updated':
            case 'transcription_session.updated':
                this.sessionConfigAcked = true;
                console.log('[OpenAIStreaming] Session config applied by server');
                break;

            // VAD events emitted by the server (informational — we don't need to act on them)
            case 'input_audio_buffer.speech_started': {
                console.log('[OpenAIStreaming] Server VAD: speech started');
                const orphan = this.turnCoalescer.onSpeechStarted(msg.item_id);
                if (orphan) {
                    this._emitTranscript(orphan, true);
                }
                break;
            }
            case 'input_audio_buffer.speech_stopped': {
                console.log('[OpenAIStreaming] Server VAD: speech stopped');
                const finalText = this.turnCoalescer.onSpeechStopped(msg.item_id);
                if (finalText) {
                    console.log(`[OpenAIStreaming] Final transcript received`, { length: finalText.length });
                    this._emitTranscript(finalText, true);
                }
                // Auto Answer V3 endpoint normalization (additive): server VAD end.
                try { this.emit('endpoint', { type: 'utterance_end' }); } catch { /* never break the socket */ }
                break;
            }
            case 'input_audio_buffer.committed':
                // Audio chunk committed for transcription
                break;

            case 'error': {
                const rawErrMsg = msg.error?.message ?? JSON.stringify(msg);
                // Defensive scrub: if the server ever echoes back the Authorization
                // header (or any 'Bearer sk-…' string) inside an error body, do not
                // log or propagate the secret. Mirrors the STT key scrubbing posture
                // from the May 24 telemetry change.
                const errMsg = OpenAIStreamingSTT._scrubBearerTokens(rawErrMsg);
                if (this._isLiveModel() && !this.sessionConfigAcked &&
                    /model|transcription|delay|turn_detection|languages/i.test(`${msg.error?.param ?? ''} ${rawErrMsg}`)) {
                    // The session.update itself was refused on the live model
                    // (no access on this account, or a proxy that predates it).
                    // Not a user-facing STT failure: step down to the server-VAD
                    // model and remember, so later meetings start there.
                    console.warn(`[OpenAIStreaming] ${LIVE_WS_MODEL} rejected (${errMsg}) — using gpt-4o-transcribe`);
                    OpenAIStreamingSTT.liveModelRejected = true;
                    this.wsModelIndex = WS_MODELS.indexOf('gpt-4o-transcribe');
                    this.wsFailures = 0;
                    this.reconnectAttempts = 0;
                    this.liveItems.reset();
                    this._closeWs(false);
                    this.reopen.because('planned');
                    this._connectWs();
                    break;
                }
                if (msg.error?.type === 'insufficient_quota') {
                    // The account is out of credits (live, 2026-09-26: type
                    // insufficient_quota, code credit_balance_exhausted, sent
                    // right after session.created). Every new session gets the
                    // same error, and session.created resets the failure count,
                    // so reconnecting looped for the whole meeting while main.ts
                    // showed "reconnecting". Stop, and lead with the type:
                    // main.ts fails the channel on "quota" and sttErrorMapper
                    // names it. A new meeting tries again (start() re-arms).
                    console.error(`[OpenAIStreaming] Account out of credits: ${errMsg}`);
                    this.outOfCredits = true;
                    this.shouldReconnect = false;
                    this._closeWs(false);
                    const quotaErr = new Error(`insufficient_quota: ${errMsg}`);
                    (quotaErr as Error & { code?: string }).code = 'insufficient_quota';
                    this.emit('error', quotaErr);
                    break;
                }
                console.error(`[OpenAIStreaming] Server error: ${errMsg}`);
                // "Most errors are recoverable and the session will stay open" (OpenAI's
                // `error` event reference); if it closes after all, the close says so.
                // A session also ends at OpenAI's own 60 minutes.
                const expired = msg.error?.code === 'session_expired';
                if (expired) this.reopen.ending('planned');
                const reopen: SttErrorReopen = expired ? 'planned' : 'none';
                this._reportError(Object.assign(new Error(errMsg), { reopen }));
                break;
            }

            default:
                // Uncomment for verbose debugging:
                // console.log(`[OpenAIStreaming] Unhandled message type: ${msg.type}`);
                break;
        }
    }

    private _emitTranscript(text: string, isFinal: boolean, cut: boolean = false): void {
        const trimmed = text.trim();
        if (!trimmed) return;
        if (isFinal) {
            const now = Date.now();
            if (
                trimmed === this.lastFinalEmitText &&
                now - this.lastFinalEmitAt < OpenAIStreamingSTT.FINAL_DEDUPE_MS
            ) {
                return;
            }
            this.lastFinalEmitText = trimmed;
            this.lastFinalEmitAt = now;
            this.errorsSinceFinal = 0;
        }
        this.emit('transcript', {
            text:       trimmed,
            isFinal,
            confidence: 1.0,
            ...(cut ? { cut } : {}),
        });
    }

    /** An error that is retried; main counts these up to a stand-in. */
    private _reportError(err: Error): void {
        this.errorsSinceFinal++;
        this.lastErrorAt = Date.now();
        this.emit('error', err);
    }

    /**
     * The session is over and completes nothing more, so what it has heard is
     * final. Left pending, a sentence cut by a lost socket was glued to all
     * later interims and became a line only at stop() (2026-12-24).
     *
     * `cut`: the socket is gone. The line is told apart from one OpenAI
     * finished: taken for a sign that all is well, it hid that nothing had
     * been answered for some seconds before the close, and nobody asked
     * again for what was said in them (2026-12-25).
     */
    private _finishPendingText(cut: boolean = false): void {
        this._flushTurnCoalescer(cut);
        const livePending = this.liveItems.flush();
        if (livePending) this._emitTranscript(livePending, true, cut);
    }

    private _flushTurnCoalescer(cut: boolean = false): void {
        const finalText = this.turnCoalescer.flush();
        if (finalText) {
            console.log(`[OpenAIStreaming] Flushed coalesced transcript`, { length: finalText.length });
            this._emitTranscript(finalText, true, cut);
        }
    }

    private _sendWsAudioChunk(pcmChunk: Buffer): void {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

        // The native keepalive is bit-exact zeros; anything else is audio worth
        // committing (live model). Short-circuits once true.
        if (!this.speechSinceCommit && !OpenAIStreamingSTT._isAllZero(pcmChunk)) {
            this.speechSinceCommit = true;
        }

        // Downsample if necessary (e.g. 48kHz → 24kHz for Realtime API)
        const pcm16 = this._resamplePcm16(pcmChunk, WS_SAMPLE_RATE);

        const inputS16 = new Int16Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength / 2);
        
        this.pcmAccumulator.push(inputS16);
        this.pcmAccumulatorLen += inputS16.length;

        if (this.pcmAccumulatorLen >= SEND_THRESHOLD_SAMPLES) {
            this._sendAccumulated();
            if (this._isLiveModel()) this._liveBufferHousekeeping();
        }
    }

    /** Send whatever is accumulated as one input_audio_buffer.append. */
    private _sendAccumulated(): void {
        if (this.pcmAccumulatorLen === 0 || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        // Combine accumulated chunks
        const combined = new Int16Array(this.pcmAccumulatorLen);
        let offset = 0;
        for (const arr of this.pcmAccumulator) {
            combined.set(arr, offset);
            offset += arr.length;
        }

        // Reset accumulator
        this.pcmAccumulator = [];
        this.pcmAccumulatorLen = 0;

        const base64 = Buffer.from(combined.buffer).toString('base64');

        try {
            this.ws.send(JSON.stringify({
                type:  'input_audio_buffer.append',
                audio: base64,
            }));
            this.appendedSinceCommitSamples += combined.length;
        } catch (err) {
            console.warn('[OpenAIStreaming] WS send failed:', err);
        }
    }

    /**
     * Live model only — with no server VAD nothing ever drains the input
     * buffer on the server's side. A monologue with no local speech end still
     * gets a final every 30 s; 30 s of nothing but keepalive zeros is cleared.
     */
    private _liveBufferHousekeeping(): void {
        if (this.speechSinceCommit && this.appendedSinceCommitSamples >= LIVE_MAX_UNCOMMITTED_SAMPLES) {
            this._commitLiveTurn();
        } else if (!this.speechSinceCommit && this.appendedSinceCommitSamples >= LIVE_SILENCE_CLEAR_SAMPLES) {
            try { this.ws?.send(JSON.stringify({ type: 'input_audio_buffer.clear' })); } catch { /* next tick retries */ }
            this.appendedSinceCommitSamples = 0;
        }
    }

    private static _isAllZero(buf: Buffer): boolean {
        for (let i = 0; i < buf.length; i++) if (buf[i] !== 0) return false;
        return true;
    }

    private _closeWs(graceful: boolean): void {
        // Tear down ALL pending timers before touching the socket:
        //   - keepAliveTimer: prevent stale-socket sends
        //   - reconnectTimer: prevent a 30s-pending reconnect from firing into a
        //     replacement socket (the phantom-reconnect bug after language change)
        //   - connectionTimeoutTimer / sessionSetupTimer: prevent the next
        //     connect from being killed by a previous connect's timer.
        this._clearTimers();
        if (!this.ws) return;
        // GA transcription intent has no client→server session.close — that event
        // only exists for the translation subresource. Sending it on intent=transcription
        // produces a server `error` (unknown_type) which would bubble as a meeting-end
        // error on every language change. TCP-level close is sufficient.
        // For a graceful tear-down (language change) we flush any pending PCM and
        // commit the input buffer before closing so server-buffered audio isn't dropped.
        if (graceful && this.ws.readyState === WebSocket.OPEN && this.isSessionReady) {
            try {
                if (this.pcmAccumulatorLen > 0) {
                    const combined = new Int16Array(this.pcmAccumulatorLen);
                    let offset = 0;
                    for (const arr of this.pcmAccumulator) {
                        combined.set(arr, offset);
                        offset += arr.length;
                    }
                    this.ws.send(JSON.stringify({
                        type:  'input_audio_buffer.append',
                        audio: Buffer.from(combined.buffer).toString('base64'),
                    }));
                }
            } catch (err) {
                console.warn('[OpenAIStreaming][WS] Graceful append failed:', err);
            }
            try {
                this.ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
            } catch (err) {
                console.warn('[OpenAIStreaming][WS] Graceful commit failed:', err);
            }
        }
        // safeDetachAndClose (F-201): reachable mid-handshake from
        // setRecognitionLanguage / setApiKey / stop() — a CONNECTING socket
        // here would otherwise escalate the abort error to uncaughtException.
        safeDetachAndClose(this.ws);
        this.ws = null;
        this.isSessionReady = false;
        this.isConnecting = false; // Allow immediate reconnect (e.g. language change)
        this.pcmAccumulator = [];
        this.pcmAccumulatorLen = 0;
        // Timers were already cleared at the top of this method via _clearTimers().
        this._finishPendingText(true);
    }

    /** The network is back (serverDoor.ts): dial now, not when a dial made while packets vanished gives up. */
    private _dialNow(): void {
        if (!this.shouldReconnect || this.mode !== 'ws' || this.ws?.readyState === WebSocket.OPEN) return;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        if (this.ws) safeDetachAndClose(this.ws);
        this.ws = null;
        this.isConnecting = false;
        this.reconnectAttempts = 0;
        this._connectWs();
    }

    private _scheduleWsReconnect(): void {
        if (!this.shouldReconnect) return;
        this.door.watch();
        const delay = Math.min(
            RECONNECT_BASE_MS * Math.pow(2, this.reconnectAttempts),
            RECONNECT_MAX_MS,
        );
        this.reconnectAttempts++;
        console.log(`[OpenAIStreaming] WS reconnect in ${delay}ms (attempt ${this.reconnectAttempts})`);
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (this.shouldReconnect && this.mode === 'ws') {
                this._connectWs();
            }
        }, delay);
    }

    // ─── Keep-alive ───────────────────────────────────────────────────────────

    /** 8 bytes of PCM silence (4 samples × 2 bytes) — safest keepalive for the Realtime API */
    private static readonly KEEPALIVE_AUDIO_B64 = Buffer.alloc(8).toString('base64');

    /** Strip Bearer / sk-… tokens from any string we might log or propagate upstream.
     *  Case-insensitive: HTTP header names are case-insensitive and lowercased
     *  `bearer …` shows up in JSON-serialized error bodies from some proxies. */
    private static _scrubBearerTokens(s: string): string {
        return s
            .replace(/Bearer\s+[A-Za-z0-9_\-.]+/gi, 'Bearer [REDACTED]')
            .replace(/sk-[A-Za-z0-9_\-]{10,}/gi, 'sk-[REDACTED]');
    }

    private _startKeepAlive(): void {
        this._clearKeepAlive();
        this.keepAliveTimer = setInterval(() => {
            if (this.ws?.readyState === WebSocket.OPEN) {
                try {
                    // Send a minimal silent PCM frame to prevent idle disconnects.
                    // An empty string ('') can be rejected by some API versions; 8 zero-bytes is safe.
                    this.ws.send(JSON.stringify({
                        type:  'input_audio_buffer.append',
                        audio: OpenAIStreamingSTT.KEEPALIVE_AUDIO_B64,
                    }));
                } catch { /* ignore */ }
            }
        }, KEEPALIVE_INTERVAL_MS);
    }

    private _clearKeepAlive(): void {
        if (this.keepAliveTimer) {
            clearInterval(this.keepAliveTimer);
            this.keepAliveTimer = null;
        }
    }

    /** Per-connect timers (10s handshake + 5s session-setup). Cleared in three
     *  places (start of `_connectWs`, after a synthetic close in `_handleWsClose`,
     *  and via `_clearTimers`) — factor so adding a new one means editing once. */
    private _clearConnectAndSessionTimers(): void {
        if (this.connectionTimeoutTimer) {
            clearTimeout(this.connectionTimeoutTimer);
            this.connectionTimeoutTimer = null;
        }
        if (this.sessionSetupTimer) {
            clearTimeout(this.sessionSetupTimer);
            this.sessionSetupTimer = null;
        }
    }

    private _clearTimers(): void {
        this._clearKeepAlive();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.door.leave();
        this._clearConnectAndSessionTimers();
    }

    // ─── Ring Buffer (pre-buffer during connecting / transitions) ────────────

    private _ringBufferPush(chunk: Buffer): void {
        this.ringBuffer.push(chunk);
        this.ringBufferBytes += chunk.length;

        // Evict oldest chunks when over limit. A stand-in hears what is said from
        // the fifth error on: sent again on the way back, its words would come twice.
        const limit = this.errorsSinceFinal >= MAIN_GIVES_UP_AFTER_ERRORS
            ? this.inputSampleRate * this.numChannels * (BITS_PER_SAMPLE / 8) * STAND_IN_RING_BUFFER_SECONDS
            : MAX_RING_BUFFER_BYTES;
        let evictedBytesThisCall = 0;
        while (this.ringBufferBytes > limit && this.ringBuffer.length > 0) {
            const evicted = this.ringBuffer.shift()!;
            this.ringBufferBytes -= evicted.length;
            evictedBytesThisCall += evicted.length;
        }

        if (evictedBytesThisCall > 0) {
            this.ringEvictedBytes += evictedBytesThisCall;
            // Log + emit a non-fatal warning once per session so upstream telemetry
            // can surface that leading speech was dropped while waiting for the WS
            // handshake. After the first hit we accumulate silently to avoid log spam.
            if (!this.ringEvictedThisSession) {
                this.ringEvictedThisSession = true;
                console.warn(
                    `[OpenAIStreaming] Ring buffer evicted ${evictedBytesThisCall} bytes ` +
                    `(cap=${limit}). Session not yet ready — leading audio dropped.`
                );
                this.emit('warning', {
                    code: 'ring_buffer_eviction',
                    message: 'Leading audio dropped while waiting for STT session to become ready',
                    droppedBytes: evictedBytesThisCall,
                });
            }
        }
    }

    /** Flush the ring buffer once the session is ready */
    private _flushRingBuffer(): void {
        if (this.ringBuffer.length === 0) return;
        console.log(`[OpenAIStreaming] Flushing ${this.ringBuffer.length} buffered chunks (${this.ringBufferBytes} bytes)`);
        const chunks = this.ringBuffer.splice(0);
        this.ringBufferBytes = 0;
        for (const chunk of chunks) {
            if (chunk !== TURN_END) this._sendWsAudioChunk(chunk);
            else if (this._isLiveModel()) this._commitLiveTurn();
        }
    }

    // ─── REST Fallback Path ───────────────────────────────────────────────────

    /** REST mode is terminal for this STT instance — once we fall back to
     *  whisper-1 REST, we don't try to climb back to WS within the same session.
     *  A user must call `stop()` and `start()` again to retry the WS path. */
    private _switchToRest(): void {
        this.mode = 'rest';
        // _closeWs() now routes through _clearTimers() (R3-1), so we don't
        // need a separate _clearTimers() call here.
        this._closeWs(false);

        // Transfer ring-buffer contents to the REST accumulator so buffered audio isn't lost
        if (this.ringBuffer.length > 0) {
            console.log(`[OpenAIStreaming][REST] Transferring ${this.ringBufferBytes} ring-buffer bytes to REST accumulator`);
            const chunks = this.ringBuffer.splice(0);
            this.ringBufferBytes = 0;
            for (const chunk of chunks) {
                this.restChunks.push(chunk);
                this.restTotalBytes += chunk.length;
            }
        }

        // Start safety-net timer
        this._startRestTimer();
        console.log('[OpenAIStreaming][REST] Switched to whisper-1 REST fallback');
    }

    private _startRestTimer(): void {
        this._stopRestTimer();
        this.restSafetyTimer = setInterval(() => {
            this._restFlushAndUpload();
        }, REST_SAFETY_NET_MS);
    }

    private _stopRestTimer(): void {
        if (this.restSafetyTimer) {
            clearInterval(this.restSafetyTimer);
            this.restSafetyTimer = null;
        }
    }

    private async _restFlushAndUpload(): Promise<void> {
        // Mirror the RestSTT.flushAndUpload guard (Issue 7). Without this, the
        // finally-re-entrancy at line ~970 (`if (this.restFlushPending)
        // this._restFlushAndUpload()`) can fire AFTER stop() has cleared
        // restChunks and the next meeting may already have started — and
        // the trailing in-flight upload would emit 'transcript' into the new
        // session. Same class of bug as RestSTT's leak; gating here closes
        // it on the OpenAI provider too.
        if (!this.isActive) return;

        if (this.restChunks.length === 0 || this.restTotalBytes < REST_MIN_UPLOAD_BYTES) return;
        if (Date.now() < this.restRateLimitedUntil) return; // restRetryTimer sends it all
        if (this.restIsUploading) {
            this.restFlushPending = true;
            return;
        }

        // Reset safety-net timer to prevent double-flush
        this._startRestTimer();
        this._clearRestRetry(); // this upload carries that audio
        const again = this.restHasFailedAudio;
        this.restHasFailedAudio = false;

        const chunks = this.restChunks.splice(0);
        this.restTotalBytes = 0;

        const rawPcm = Buffer.concat(chunks);

        // Skip silent buffers
        if (this._isSilent(rawPcm) && !again) {
            if (Math.random() < 0.1) {
                console.log(`[OpenAIStreaming][REST] Skipping silent buffer (${rawPcm.length} bytes)`);
            }
            return;
        }

        // Downsample to 16kHz mono before creating WAV (input may be 48kHz)
        const pcm16k = this._resamplePcm16(rawPcm, REST_SAMPLE_RATE);
        const wavBuffer = this._addWavHeader(pcm16k, REST_SAMPLE_RATE);
        this.restIsUploading = true;
        const session = this.session;

        try {
            const transcript = await this._restUpload(wavBuffer);
            if (session !== this.session) return; // another meeting by now
            if (transcript && transcript.trim().length > 0) {
                console.log(`[OpenAIStreaming][REST] Transcript received`, { length: transcript.trim().length });
                this.errorsSinceFinal = 0;
                this.emit('transcript', {
                    text:       transcript.trim(),
                    isFinal:    true,
                    confidence: 1.0,
                });
            }
        } catch (err) {
            console.error('[OpenAIStreaming][REST] Upload error:', err);
            if (session !== this.session) return;
            if (restAccountVerdict(err)) {
                // No credits or a refused key: the same for every later upload.
                // outOfCredits stops write() from buffering for this meeting
                // (start() re-arms); terminal makes main show "failed" now.
                this.outOfCredits = true;
                this.emit('error', Object.assign(err instanceof Error ? err : new Error(String(err)), { terminal: true }));
                return;
            }
            // An upload: there is no connection to lose.
            const reopen: SttErrorReopen = 'none';
            this._reportError(Object.assign(err instanceof Error ? err : new Error(String(err)), { reopen }));
            if (this.isActive && session === this.session && restUploadMayPassLater(err)
                && this.errorsSinceFinal < MAIN_GIVES_UP_AFTER_ERRORS) {
                this._restHoldForRetry(chunks, err);
            }
        } finally {
            if (session === this.session) {
                this.restIsUploading = false;
                if (this.restFlushPending) {
                    this.restFlushPending = false;
                    this._restFlushAndUpload();
                }
            }
        }
    }

    /**
     * No answer, a rate limit or a server error: the clip used to be dropped,
     * up to 10 s of speech (2026-12-24). It goes up again, with what arrived
     * meanwhile, after a short wait or with the next speech end; not from the
     * fifth error on (RestSTT.holdForRetry says why).
     */
    private _restHoldForRetry(failed: Buffer[], err: unknown): void {
        this.restHasFailedAudio = true;
        this.restChunks = failed.concat(this.restChunks);
        this.restTotalBytes = this.restChunks.reduce((n, c) => n + c.length, 0);
        const maxBytes = this.inputSampleRate * this.numChannels * (BITS_PER_SAMPLE / 8) * REST_MAX_HELD_SECONDS;
        while (this.restTotalBytes > maxBytes && this.restChunks.length > 1) {
            this.restTotalBytes -= this.restChunks.shift()!.length;
        }

        const response = (err as { response?: { status?: number; headers?: Record<string, unknown> } })?.response;
        const retryAfter = response?.status === 429 ? retryAfterMs(response.headers?.['retry-after']) : null;
        const wait = retryAfter ?? restRetryDelayMs(this.errorsSinceFinal);
        this._clearRestRetry();
        if (retryAfter !== null) this.restRateLimitedUntil = Date.now() + retryAfter;
        console.warn(`[OpenAIStreaming][REST] Upload failed — keeping ${this.restTotalBytes} bytes, trying again in ${wait} ms`);
        this.restRetryTimer = setTimeout(() => {
            this._clearRestRetry();
            this._restFlushAndUpload();
        }, wait);
    }

    private _clearRestRetry(): void {
        if (this.restRetryTimer) clearTimeout(this.restRetryTimer);
        this.restRetryTimer = null;
        this.restRateLimitedUntil = 0;
    }

    private async _restUpload(wavBuffer: Buffer): Promise<string> {
        const form = new FormData();
        form.append('file', wavBuffer, {
            filename:    'audio.wav',
            contentType: 'audio/wav',
        });
        form.append('model', 'whisper-1');

        const lang = (this.languageKey && this.languageKey !== 'auto')
            ? (RECOGNITION_LANGUAGES[this.languageKey]?.iso639 ?? '')
            : '';
        if (lang) form.append('language', lang);
        // The user's dictionary as a Whisper prompt (sttContextTerms.ts).
        const prompt = currentWhisperGlossaryPrompt();
        if (prompt) form.append('prompt', prompt);

        const response = await axios.post(this.restEndpoint, form, {
            headers: {
                Authorization: `Bearer ${this.apiKey}`,
                ...form.getHeaders(),
            },
            timeout: 30_000,
        });

        const data = response.data;
        const text = typeof data === 'string' ? data : (data?.text ?? '');
        return isGlossaryEcho(text, prompt) ? '' : text;
    }

    // ─── Audio Utilities ──────────────────────────────────────────────────────

    /**
     * Convert raw PCM buffer from the capture pipeline into 16-bit PCM at the given target rate.
     * The pipeline outputs Int16LE PCM, potentially at a higher sample rate (e.g. 48kHz).
     */
    private _resamplePcm16(chunk: Buffer, targetRate: number): Buffer {
        // Safe read from unaligned memory
        const numSamples = chunk.length / 2;
        const inputS16 = new Int16Array(numSamples);
        for (let i = 0; i < numSamples; i++) {
            inputS16[i] = chunk.readInt16LE(i * 2);
        }

        if (this.inputSampleRate === targetRate && this.numChannels === 1) {
            return Buffer.from(inputS16.buffer);
        }

        // Mix down multi-channel to mono first, then downsample
        let monoS16: Int16Array;
        if (this.numChannels > 1) {
            const monoLength = Math.floor(inputS16.length / this.numChannels);
            monoS16 = new Int16Array(monoLength);
            for (let i = 0; i < monoLength; i++) {
                let sum = 0;
                for (let c = 0; c < this.numChannels; c++) {
                    sum += inputS16[i * this.numChannels + c];
                }
                monoS16[i] = Math.round(sum / this.numChannels);
            }
        } else {
            monoS16 = inputS16;
        }

        // Downsample
        if (this.inputSampleRate === targetRate) {
            return Buffer.from(monoS16.buffer);
        }

        // Linear interpolation, as audioResampler.ts does for local Whisper.
        // The native capture delivers 16 kHz, so for the 24 kHz socket this
        // UPSAMPLES: taking the nearest sample repeated every third one, which
        // left distortion only 10-13 dB below speech at 2-3 kHz (22-29 dB now).
        // Whole-number ratios (48 → 24 kHz, 48 → 16 kHz) land on frac 0 and
        // come out exactly as before. Output length is unchanged.
        const factor       = this.inputSampleRate / targetRate;
        const outputLength = Math.floor(monoS16.length / factor);
        const outputS16    = new Int16Array(outputLength);
        const lastIndex    = monoS16.length - 1;
        for (let i = 0; i < outputLength; i++) {
            const pos  = i * factor;
            const k    = Math.floor(pos);
            const a    = monoS16[k];
            const b    = monoS16[Math.min(k + 1, lastIndex)];
            outputS16[i] = Math.round(a + (b - a) * (pos - k));
        }
        return Buffer.from(outputS16.buffer);
    }

    private _isSilent(pcm: Buffer): boolean {
        let sum   = 0;
        let count = 0;
        const step = 20;
        for (let i = 0; i < pcm.length - 1; i += 2 * step) {
            const sample = pcm.readInt16LE(i);
            sum  += sample * sample;
            count++;
        }
        if (count === 0) return true;
        return Math.sqrt(sum / count) < SILENCE_RMS_THRESHOLD;
    }

    /** Build a WAV file header for mono 16-bit PCM at the given sample rate.
     *  The caller is responsible for passing the correct rate that matches `samples`. */
    private _addWavHeader(samples: Buffer, sampleRate: number): Buffer {
        const buf = Buffer.alloc(44 + samples.length);
        buf.write('RIFF', 0);
        buf.writeUInt32LE(36 + samples.length, 4);
        buf.write('WAVE', 8);
        buf.write('fmt ', 12);
        buf.writeUInt32LE(16, 16);
        buf.writeUInt16LE(1, 20);                                                                   // PCM
        buf.writeUInt16LE(NUM_CHANNELS, 22);
        buf.writeUInt32LE(sampleRate, 24);
        buf.writeUInt32LE(sampleRate * NUM_CHANNELS * (BITS_PER_SAMPLE / 8), 28);
        buf.writeUInt16LE(NUM_CHANNELS * (BITS_PER_SAMPLE / 8), 32);
        buf.writeUInt16LE(BITS_PER_SAMPLE, 34);
        buf.write('data', 36);
        buf.writeUInt32LE(samples.length, 40);
        samples.copy(buf, 44);
        return buf;
    }
}
