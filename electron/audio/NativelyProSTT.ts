import { EventEmitter } from 'events';
import { getSttContextTerms, nativelyContextTerms } from './sttContextTerms';
import WebSocket from 'ws';
import { RECOGNITION_LANGUAGES, EnglishVariant } from '../config/languages';
import { TRIAL_SENTINEL_KEY } from '../config/constants';
import { emitNativelyPlanLimit } from '../llm/nativelyPlanLimitEvents';
import { nativelyIdentityHeaders } from '../services/nativelyIdentity';
import { streamingStttWsOptions } from './dnsHelpers';
import { RealtimeSilenceTail } from './realtimeSilenceTail';
import { nextVoiceEpoch, voiceIdFromLabel } from './sttDiarization';
import { SttReopenMark, type SttReopen } from './sttReopen';
import { GAP_DEFAULTS, pcmRms, SpeechLevel } from './sttGapRecovery';
import { ServerDoor } from './serverDoor';

/**
 * Real-time silence guaranteed after the local VAD says speech ended.
 *
 * The relay's Soniox endpointer finalizes after 900 ms of AUDIO silence, but
 * after the native hangover the client sends one 20 ms keepalive per 100 ms
 * (audio clock at 1/5 speed), and the relay's VAD gate stops forwarding after
 * 2.5 s of wall time without voice — before Soniox has seen its 900 ms. The
 * utterance then stayed unfinal until the speaker talked again: measured live
 * (2026-09-24), interviewer sentences finalized up to a minute late, and the
 * user's reply landed in the middle of them. Same value as the direct Soniox
 * provider (SONIOX_SILENCE_TAIL_MS), same mechanism (PR 599).
 */
export const NATIVELY_SILENCE_TAIL_MS = 1200;

/**
 * Meeting end: how long finish() waits for the server's `finished` (its own
 * limit is 2.5 s, plus a 120 ms settle and the network). A provider holds its
 * final until it hears silence, so closing the socket right after someone
 * spoke lost that sentence whole (measured 2026-11-10 on the real services:
 * stop 150 ms after the last word, Soniox and Deepgram returned nothing).
 * Asked to flush, they return it in 0.4-0.55 s.
 */
export const NATIVELY_FINISH_WAIT_MS = 3_000;
import {
    resolveRelaySession as defaultResolveRelaySession,
    buildFallbackChain,
    getCachedSession,
    setCachedSession,
    clearCachedSession,
    getRelayLatencyProbes,
    type RelaySessionConfig,
    type ResolveRelaySessionOpts,
} from './relaySession';

/**
 * Optional flag/telemetry/resolver injection so the class stays testable.
 * Defaults wire to the real SettingsManager / telemetryService / resolver.
 */
export interface NativelyProSTTFlags {
    /** Master switch + deterministic per-key rollout gate (see SettingsManager). */
    isRelayEnabled(apiKey: string | undefined): boolean;
    /** Forced region hint passed as region_hint to session-create, or null. */
    getForceRegion(): 'us' | 'asia' | null;
    /** When false, the Railway URL is NOT appended to the fallback chain. */
    isRailwayFallbackEnabled(): boolean;
    getMaxSampleRate(): number;
    getMaxChannels(): number;
    getAllowDualStream(): boolean;
}

export interface NativelyProSTTTelemetry {
    event(name: string, properties?: Record<string, unknown>): void;
}

export interface NativelyProSTTDeps {
    controlPlaneBaseUrl?: string;
    appVersion?: string;
    platform?: string;
    resolveSession?: (opts: ResolveRelaySessionOpts) => Promise<RelaySessionConfig | null>;
    flags?: NativelyProSTTFlags;
    telemetry?: NativelyProSTTTelemetry;
}

/** Discriminates which auth-frame shape a given WS URL needs. */
type TargetKind = 'relay' | 'alternate' | 'railway';

interface ResolvedTarget {
    /** Ordered WS URLs to try, relay→alternate→railway. */
    chain: string[];
    /** Index into `chain` of the URL we're currently dialing. */
    index: number;
    /** The relay session config (null when flag off / resolve failed). */
    config: RelaySessionConfig | null;
    /** Same-URL connect failures since the last advance (for the ×2 rule). */
    sameUrlFailures: number;
    /** True once we've walked all the way to Railway (no flap-back). */
    onRailway: boolean;
}

/**
 * A relay error frame as an Error. `code` is the relay's error code, which the
 * overlay maps to its copy (src/lib/sttErrorMapper.ts); the relay's human text
 * ("Renew at ...") follows it. `terminal` tells main the provider has stopped
 * reconnecting: trial_expired, subscription_inactive, account_suspended and
 * auth_required used to reach main as bare codes it did not recognise, so the
 * overlay sat on "reconnecting" for the rest of the meeting.
 */
export function nativelyProServerError(msg: any, terminal: boolean): Error {
    const code = String(msg?.error ?? 'error');
    const detail = typeof msg?.message === 'string' && msg.message.trim() ? `: ${msg.message.trim()}` : '';
    return Object.assign(new Error(`${code}${detail}`), { code, terminal });
}

/**
 * The reasons our own servers put in the close frame when they end a session
 * themselves (natively-api server.js, services/stt-relay): a restart, the relay's
 * limit on a session's length, ten minutes in which no audio arrived.
 */
const NATIVELY_CLOSE_REASONS: ReadonlyMap<string, SttReopen> = new Map([
    ['server_restart', 'planned'],
    ['max_session_duration', 'planned'],
    ['no_audio_input_abandoned', 'idle'],
]);

/**
 * NativelyProSTT
 *
 * Connects to the Natively API WebSocket transcription endpoint.
 *
 * TWO auth-frame shapes (Phase 7/8 additive):
 *   LEGACY (Railway, unchanged): { key | trial_token, sample_rate, language,
 *                                  language_alternates, audio_channels, channel }
 *   RELAY (regional relay):      { session_token, sample_rate, audio_channels,
 *                                  language, language_alternates, channel,
 *                                  app_version, platform }
 * buildAuthFrame(url) picks the right shape: relay frame when the URL is a relay
 * target AND we hold a session token; legacy frame for the Railway URL (always)
 * and whenever the relay flag is off.
 *
 * When `regionalSttRelayEnabled` is OFF, behavior is byte-for-byte identical to
 * before this phase: no session-create call, BACKEND_URL is used, legacy frame.
 *
 * All subsequent messages are binary LINEAR16 PCM audio.
 */
export class NativelyProSTT extends EventEmitter {
    private apiKey: string;
    private channel: string;  // 'system' | 'mic' — disambiguates concurrent streams per key
    private ws: WebSocket | null = null;
    // Voice labels (sttDiarization.ts): `speaker_labels: true` in the legacy
    // auth frame; natively-api then asks Soniox for them and sends `speaker`
    // and `speaker_epoch` (its upstream connection count) on each final.
    private diarize = false;
    private isActive           = false;
    private isConnected        = false;
    private isConnecting       = false;
    private intentionalClose   = false;  // set true before deliberate closeUpstream() to suppress auto-reconnect
    private sampleRate    = 16000;
    private audioChannels = 1;
    private readonly silenceTail = new RealtimeSilenceTail({
        tailMs: NATIVELY_SILENCE_TAIL_MS,
        format: () => ({ sampleRate: this.sampleRate, channels: this.audioChannels }),
        sink: (pcm) => this.sendLive(pcm),
    });
    // Audio waiting for a connection. As much of it as the server itself keeps for
    // a replay, 30 s (2.9 MB at 48 kHz): what is dropped here is lost for good, since
    // this provider cannot be asked again afterwards (sttGapRecovery.ts), and 10 s
    // were too few for a network that is away for 15 (2026-12-25). Above it pauses go,
    // then the oldest. We emit an event so the UI can surface the loss; we log a single
    // rate-limited warning per session so operators can correlate with reconnect storms.
    private buffer: Buffer[] = [];
    private bufferedBytes = 0;
    private static readonly BUFFER_MAX_MS = 30_000;
    /** Audio buffered since the pauses were last taken out. */
    private bytesSincePauses = Infinity;
    private bufferOverflowReported = false;
    private bufferDroppedChunks = 0;

    // Language state — updated via setRecognitionLanguage()
    private languageBcp47          = 'en-US';
    private languageAlternates: string[] = [];
    // The key the caller last configured (e.g. 'auto', 'english-us').
    // Preserved so stop() can reset languageBcp47 back to the configured value,
    // ensuring the next start() sends 'auto' again rather than a stale detected language.
    private configuredLanguageKey  = 'en-US';

    private reconnectAttempts = 0;
    private readonly RECONNECT_BASE_MS = 1500;
    // Cap exponential backoff so a long disconnect doesn't push the delay into
    // multi-minute territory. Without this, attempt #10 would sleep
    // 1500 × 2^9 ≈ 13 minutes before the next try — by which time the user has
    // long since given up. 30s is the standard ceiling for streaming services.
    private readonly MAX_BACKOFF_MS    = 30_000;
    // Soft warning threshold — when reconnect attempts cross this, surface a
    // "still trying to reconnect" UI signal so the user knows the issue is
    // network/server side, not their app.
    private readonly RECONNECT_WARN_AFTER = 5;
    private readonly DNS_RETRY_MS     = 10_000;  // fixed delay for ENOTFOUND — don't burn backoff on DNS blips
    private isDnsFailure = false;  // true when last error was a DNS resolution failure
    private reconnectTimer: NodeJS.Timeout | null = null;
    // Cleared only after 5 s of stable connection so backoff actually increases on rapid 1006 loops
    private stabilityTimer: NodeJS.Timeout | null = null;
    // The three 250ms reconnect setTimeouts in setSampleRate, setRecognitionLanguage,
    // and the language_detected handler used to be untracked. If stop() then start()
    // ran within that 250ms window, the orphan timer fired against the NEW session
    // and triggered a duplicate connect — one ws would lose the race, emit close, and
    // kick off a reconnect cascade that briefly dropped transcripts. Track them so
    // start()/stop() can cancel any in-flight inline timer.
    private pendingConnectTimer: NodeJS.Timeout | null = null;

    private readonly BACKEND_URL = 'wss://api.natively.software/v1/transcribe';

    // ── Regional STT relay state (Phase 7/8 — all additive, flag-gated off) ──
    // Deps default to the real implementations; tests inject fakes.
    private readonly deps: NativelyProSTTDeps;
    private readonly controlPlaneBaseUrl: string;
    private readonly appVersion: string;
    private readonly platform: string;
    // The resolved connection target: ordered URL chain + active session config.
    // null until the first connect of a session resolves it (or stays null when
    // the flag is off — in which case connect() falls back to BACKEND_URL).
    private target: ResolvedTarget | null = null;
    // Guards against re-resolving while a resolve is already in flight or while
    // the session has already been resolved this start() cycle.
    private targetResolved = false;
    private resolveInFlight = false;
    // First-connect latency measurement (telemetry only).
    private connectStartedAtMs = 0;
    private firstTranscriptEmitted = false;
    private loggedFlagOffOnce = false;

    // Which upstream provider the relay chose for THIS connection (from the
    // `status: 'connected'` frame). Soniox follows language switches per token in
    // auto mode, so a `language_detected` frame is informational there and must not
    // tear the stream down: before 2026-10-16 every auto-mode Soniox session paid a
    // reconnect ~3 s in, and a wrong early guess then stayed pinned for the session.
    private connectedProvider: string | null = null;
    // The server said it understands {type:'finish'} (its `connected` frame has
    // `finish: true`). An older server reads every text frame as AUDIO, so
    // without the flag finish() sends nothing.
    private serverFinishes = false;
    // finish() sent and `finished` not back yet: until this time (epoch ms).
    private finishUntil = 0;
    // Dead-link detection. The relay pings every 25 s and the ws library answers the
    // pongs itself, but nothing here noticed when the pings STOPPED: a laptop that
    // changed networks kept "listening" into a half-open socket until TCP gave up
    // minutes later (15% of relay sessions ended without a close frame, 36% in
    // India). Any server frame or ping refreshes the stamp; LIVENESS_STALE_MS
    // without one means the link is dead and we reconnect ourselves.
    private lastServerActivityAt = 0;
    private livenessTimer: NodeJS.Timeout | null = null;
    /** Why the next connection opens, for the diagnostics (sttReopen.ts). */
    private readonly reopen = new SttReopenMark();
    private readonly door = new ServerDoor(() => this.connectUrl(), () => this.dialNow());
    private static readonly LIVENESS_STALE_MS = 75_000;
    private static readonly LIVENESS_CHECK_MS = 15_000;
    // Server verdicts about the CREDENTIAL, not the network. Reconnecting cannot
    // change them. The relay logged 1,141 account_suspended and 146
    // subscription_inactive rejections in 33 h, all from clients retrying every
    // 15-30 s on both channels for days.
    private static readonly FATAL_SERVER_ERRORS: ReadonlySet<string> = new Set([
        'auth_timeout',
        'invalid_key_format',
        'trial_expired',
        'transcription_quota_exceeded',
        'account_suspended',
        'subscription_inactive',
        'auth_required',
    ]);

    constructor(
        apiKey: string,
        channel: 'system' | 'mic' = 'system',
        deps: NativelyProSTTDeps = {},
    ) {
        super();
        this.apiKey  = apiKey;
        this.channel = channel;
        this.deps    = deps;
        // Derive the control-plane base from the same host as the legacy WS URL
        // (https equivalent of wss://api.natively.software). Overridable via deps.
        this.controlPlaneBaseUrl = deps.controlPlaneBaseUrl ?? this.deriveControlPlaneBase();
        this.appVersion = deps.appVersion ?? '';
        this.platform   = deps.platform ?? '';
    }

    /** https://api.natively.software derived from the wss BACKEND_URL host. */
    private deriveControlPlaneBase(): string {
        try {
            const u = new URL(this.BACKEND_URL);          // wss://api.natively.software/v1/transcribe
            return `https://${u.host}`;                    // https://api.natively.software
        } catch {
            return 'https://api.natively.software';
        }
    }

    // ── Relay deps resolution (lazy; SettingsManager/telemetry are main-only) ─

    private getFlags(): NativelyProSTTFlags | null {
        if (this.deps.flags) return this.deps.flags;
        try {
            // Lazy require: SettingsManager throws if app not ready, and unit
            // tests that don't inject flags shouldn't pull in electron. A throw
            // here simply means "no flags available" → relay disabled.
            const { SettingsManager } = require('../services/SettingsManager');
            const sm = SettingsManager.getInstance();
            return {
                isRelayEnabled: (apiKey: string | undefined) => sm.isRegionalSttRelayEnabledForKey(apiKey),
                getForceRegion: () => sm.getForceSttRelayRegion(),
                isRailwayFallbackEnabled: () => sm.getSttRailwayFallbackEnabled(),
                getMaxSampleRate: () => sm.getSttMaxSampleRate(),
                getMaxChannels: () => sm.getSttMaxChannels(),
                getAllowDualStream: () => sm.getSttAllowDualStream(),
            };
        } catch {
            return null;
        }
    }

    private getTelemetry(): NativelyProSTTTelemetry {
        if (this.deps.telemetry) return this.deps.telemetry;
        try {
            const { telemetryService } = require('../services/telemetry/TelemetryService');
            return {
                event: (name: string, properties?: Record<string, unknown>) =>
                    telemetryService.record(name, properties),
            };
        } catch {
            return { event: () => { /* telemetry unavailable — no-op */ } };
        }
    }

    private emitTelemetry(name: string, properties?: Record<string, unknown>): void {
        try { this.getTelemetry().event(name, properties); } catch { /* never throw on the audio path */ }
    }

    private get resolveSessionImpl(): (opts: ResolveRelaySessionOpts) => Promise<RelaySessionConfig | null> {
        return this.deps.resolveSession ?? defaultResolveRelaySession;
    }

    // ── Configuration setters ─────────────────────────────────

    public setSampleRate(rate: number): void {
        if (rate === this.sampleRate) return;
        const previousRate = this.sampleRate;
        this.sampleRate = rate;
        console.log(`[NativelyProSTT:${this.channel}] Sample rate ${previousRate}Hz → ${rate}Hz`);

        // Mid-stream rate change requires reconnection — but ONLY if the
        // server has already confirmed the handshake (`isConnected === true`).
        // Once the auth frame is committed at the old rate, the server feeds
        // its upstream STT bytes-as-old-rate; switching the actual rate of the
        // bytes without reconnecting produces sped-up/slowed-down garbage
        // transcripts.
        //
        // The pre-handshake states do NOT need a reconnect:
        //   - this.ws === null:           still in stagger or never started.
        //                                 connect()'s open handler will read
        //                                 the (now-updated) this.sampleRate.
        //   - ws.readyState === CONNECTING: WS open, but auth frame not sent
        //                                   yet (we send it in 'open'). Same
        //                                   thing — the open handler reads the
        //                                   updated rate.
        // Reconnecting in either of these states tears down a connection that
        // was about to use the right value anyway, costs us a fresh TLS
        // handshake round-trip, and surfaces an unsightly "WebSocket was
        // closed before the connection was established" error in the logs.
        // The system-channel STT was hitting this on every meeting start
        // because Rust publishes its real device rate (48kHz on macOS
        // CoreAudio Tap) ~5-7s after start(), which is exactly when the first
        // chunk arrives — long before the server has confirmed the
        // handshake.
        // F-204: gate on the states the comment above actually describes, not
        // on `isConnected`. isConnected only flips when the SERVER's
        // {status:'connected'} frame arrives — a full round-trip AFTER the
        // auth frame (which commits sample_rate) was sent in ws.on('open').
        // Gating on it left the window readyState===OPEN && !isConnected
        // silently un-reconnected: the old rate was already committed
        // server-side, so the server transcoded stale-rate while the bytes
        // arrived at the new rate — exactly the garbled-transcript failure
        // this block exists to prevent. Live-reproduced in
        // scripts/audit/F-204-repro.mjs.
        const socket = this.ws;
        const preHandshake = !socket || socket.readyState === WebSocket.CONNECTING;
        if (this.isActive && !preHandshake) {
            console.log(`[NativelyProSTT:${this.channel}] Rate changed mid-stream — reconnecting WS so server uses the new declared rate.`);
            this.reconnectAttempts = 0;     // fresh session — reset backoff
            this.intentionalClose  = true;  // don't re-trigger via close handler
            this.closeUpstream();
            // Same 250ms gap pattern as setRecognitionLanguage to avoid the
            // server's concurrent_session_blocked race.
            if (this.pendingConnectTimer) clearTimeout(this.pendingConnectTimer);
            this.reopen.replaced();
            this.pendingConnectTimer = setTimeout(() => {
                this.pendingConnectTimer = null;
                if (this.isActive) this.connect();
            }, 250);
        }
    }

    /**
     * Label voices on this stream (sttDiarization.ts). The flag rides in the
     * auth frame, so a change once that frame is out reconnects, the same way
     * and for the same reason as setSampleRate; before it, the frame picks it up.
     */
    public setDiarization(enabled: boolean): void {
        if (this.diarize === enabled) return;
        this.diarize = enabled;
        console.log(`[NativelyProSTT:${this.channel}] Diarization ${enabled ? 'enabled' : 'disabled'}`);
        const socket = this.ws;
        const preHandshake = !socket || socket.readyState === WebSocket.CONNECTING;
        if (this.isActive && !preHandshake) {
            this.reconnectAttempts = 0;
            this.intentionalClose  = true;
            this.closeUpstream();
            if (this.pendingConnectTimer) clearTimeout(this.pendingConnectTimer);
            this.reopen.replaced();
            this.pendingConnectTimer = setTimeout(() => {
                this.pendingConnectTimer = null;
                if (this.isActive) this.connect();
            }, 250);
        }
    }

    public setAudioChannelCount(count: number): void {
        this.audioChannels = count;
    }

    /**
     * Converts the internal language key (e.g. "english-us", "russian")
     * into BCP-47 codes and stores them for the next handshake.
     * If the stream is already active, reconnect so the new language takes effect.
     */
    public setRecognitionLanguage(key: string): void {
        this.configuredLanguageKey = key;  // remember for stop() reset

        // 'auto' is a sentinel — send it as-is so the backend does parallel batch detection.
        if (key === 'auto') {
            const config = RECOGNITION_LANGUAGES.auto;
            this.languageBcp47      = 'auto';
            this.languageAlternates = config.alternates ?? [];
            console.log('[NativelyProSTT] Language set to auto-detect mode');
        } else {
            const config = RECOGNITION_LANGUAGES[key];
            if (!config) {
                console.warn(`[NativelyProSTT] Unknown language key: ${key}`);
                return;
            }
            this.languageBcp47      = config.bcp47;
            this.languageAlternates = 'alternates' in config
                ? (config as EnglishVariant).alternates
                : [];
            console.log(`[NativelyProSTT] Language set: ${key} → ${this.languageBcp47}`,
                this.languageAlternates.length ? `(alts: ${this.languageAlternates.join(', ')})` : '');
        }

        // Reconnect with new language if already running.
        // Set intentionalClose=true so the ws.on('close') handler does NOT
        // also schedule a reconnect — we call connect() ourselves below.
        // Same gating as setSampleRate: the auth frame carries the language and
        // goes out in 'open', so before that the frame picks the new one up, and
        // after that only a new socket does. `isConnected` came a round trip too
        // late: a change in between was ignored for the whole meeting (2026-12-24).
        const socket = this.ws;
        const preHandshake = !socket || socket.readyState === WebSocket.CONNECTING;
        if (this.isActive && !preHandshake) {
            console.log('[NativelyProSTT] Language changed while active — reconnecting');
            this.reconnectAttempts = 0;  // reset counter so the new session starts fresh
            this.intentionalClose  = true;
            this.closeUpstream();
            // Small delay so the server processes the old socket's close event before
            // the new connection arrives — prevents concurrent_session_blocked race.
            if (this.pendingConnectTimer) clearTimeout(this.pendingConnectTimer);
            this.reopen.replaced();
            this.pendingConnectTimer = setTimeout(() => {
                this.pendingConnectTimer = null;
                if (this.isActive) this.connect();
            }, 250);
        }
    }

    /** Local VAD: the speaker stopped. Keep the relay's endpointer clock real-time
     *  until it can finalize (see NATIVELY_SILENCE_TAIL_MS). */
    public notifySpeechEnded(): void {
        if (!this.isActive) return;
        this.silenceTail.start();
    }

    /** No-op — Natively API server finalizes via VAD; no client-side flush available.
     *  (Mid-meeting callers use this: Answer flushes the mic. The end-of-stream
     *  flush is finish(), which a stream must not get while it keeps going.) */
    public finalize(): void {}

    /**
     * The audio has ended (meeting end, dictation end): ask the server to get
     * the provider's last finals out now, before stop() closes the socket.
     * Returns true when a request went out; hasPendingWork() is then true until
     * the server answers `finished` or NATIVELY_FINISH_WAIT_MS passes.
     */
    public finish(): boolean {
        this.silenceTail.cancel();   // the flush finalises; synthetic silence after it would only add audio
        const ws = this.ws;
        if (!this.isActive || !this.isConnected || !this.serverFinishes || !ws || ws.readyState !== WebSocket.OPEN) return false;
        if (this.hasPendingWork()) return true;
        try { ws.send(JSON.stringify({ type: 'finish' })); } catch { return false; }
        this.finishUntil = Date.now() + NATIVELY_FINISH_WAIT_MS;
        return true;
    }

    /** A finish() is waiting on the server (its last finals may still arrive). */
    public hasPendingWork(): boolean {
        return this.finishUntil > Date.now() && this.ws?.readyState === WebSocket.OPEN;
    }

    public setCredentials(_path: string): void {}

    // ── Lifecycle ─────────────────────────────────────────────

    public start(): void {
        if (this.isActive) return;
        this.isActive         = true;
        this.reconnectAttempts = 0;
        // Fresh session: forget any previously-resolved relay target so the
        // first connect of THIS session re-evaluates the flag and (if on)
        // re-resolves / reuses a cached session. A target left over from a
        // prior meeting would dial a possibly-expired token or dead relay.
        this.target = null;
        this.targetResolved = false;
        this.resolveInFlight = false;
        this.firstTranscriptEmitted = false;
        this.connectStartedAtMs = 0;
        // Defense in depth: the fatal-error branch at L353 (auth_timeout /
        // invalid_key_format / trial_expired / transcription_quota_exceeded)
        // flips isActive=false WITHOUT going through stop(), so it never clears
        // these counters. Reset on start so a session that follows a fatal
        // error doesn't inherit stale overflow state.
        this.bufferDroppedChunks = 0;
        this.bufferOverflowReported = false;
        // Cancel any orphan inline reconnect timer left over from a prior
        // setSampleRate/setRecognitionLanguage/language_detected that closed
        // the upstream and scheduled a 250 ms reconnect. Without this, the
        // orphan would fire inside the new session and double-connect.
        if (this.pendingConnectTimer) {
            clearTimeout(this.pendingConnectTimer);
            this.pendingConnectTimer = null;
        }
        this.reopen.clear();
        this.connect();
    }

    public stop(): void {
        this.isActive         = false;
        this.finishUntil      = 0;
        this.silenceTail.cancel();
        this._chunksSent      = 0;
        this.intentionalClose = false;  // Reset so a subsequent start() can reconnect normally

        // Restore the configured language so the next start() uses the right handshake value.
        // Without this, a language_detected reconnect would leave languageBcp47 = 'fr-FR'
        // and the next meeting would start with French pinned instead of 'auto'.
        if (this.configuredLanguageKey === 'auto') {
            const config = RECOGNITION_LANGUAGES.auto;
            this.languageBcp47      = 'auto';
            this.languageAlternates = config.alternates ?? [];
        }

        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        if (this.stabilityTimer) {
            clearTimeout(this.stabilityTimer);
            this.stabilityTimer = null;
        }
        // Cancel orphan inline reconnect timer so it doesn't fire and call
        // connect() while the stream is meant to be torn down. The 'isActive'
        // check inside the timer would also catch it, but cancelling is cheaper
        // than letting a setTimeout sit in libuv's queue for 250 ms.
        if (this.pendingConnectTimer) {
            clearTimeout(this.pendingConnectTimer);
            this.pendingConnectTimer = null;
        }
        this.closeUpstream();
        this.buffer = [];
        this.bufferedBytes = 0;
        this.bytesSincePauses = Infinity;
        // Reset overflow counters so the next session's logs reflect its own
        // outage state, not stale numbers from the prior session — otherwise a
        // brand-new reconnect prints e.g. "47 chunks dropped during outage"
        // referring to an outage from a meeting that already ended.
        this.bufferDroppedChunks = 0;
        this.bufferOverflowReported = false;
        // Forget the resolved relay target for the next session. We intentionally
        // do NOT clear the per-channel session cache here — a quick stop()/start()
        // within the token TTL legitimately reuses the cached session (the cache
        // has its own 15s-skew expiry). A relay-level HARD failure clears it
        // separately (see maybeAdvanceTarget()).
        this.target = null;
        this.targetResolved = false;
        this.resolveInFlight = false;
        this.firstTranscriptEmitted = false;
    }

    private _chunksSent = 0;

    /** False: what is written now waits for the next connection (sttGapRecovery.ts, forMicConnection). */
    public isLineOpen(): boolean {
        return this.isConnected && this.ws?.readyState === WebSocket.OPEN;
    }

    public write(chunk: Buffer): void {
        if (!this.isActive) return;
        this.silenceTail.observe(chunk);

        if (!this.ws || !this.isLineOpen()) {
            this.buffer.push(chunk);
            this.bufferedBytes += chunk.length;
            this.bytesSincePauses += chunk.length;
            // Cap buffer to prevent unbounded memory growth. Beyond BUFFER_MAX_MS
            // the oldest audio goes, but the loss must NOT be silent.
            const maxBytes = this.sampleRate * this.audioChannels * 2 * NativelyProSTT.BUFFER_MAX_MS / 1000;
            if (this.bufferedBytes > maxBytes) this.dropPauses();
            while (this.bufferedBytes > maxBytes && this.buffer.length > 1) {
                this.bufferedBytes -= this.buffer.shift()!.length;
                this.bufferDroppedChunks++;
                if (!this.bufferOverflowReported) {
                    this.bufferOverflowReported = true;
                    console.warn(`[NativelyProSTT:${this.channel}] Buffer overflow — dropping oldest chunks. Reconnect taking too long; transcript will have a gap.`);
                    this.emit('buffer-overflow', { channel: this.channel });
                }
            }
            // Log first few buffered chunks so we can tell if audio is arriving before connect
            // (a full buffer stays at one length: that was a line for every chunk of a long outage).
            if (this.buffer.length <= 3 || (this.buffer.length % 100 === 0 && !this.bufferOverflowReported)) {
                const wsState = this.ws ? ['CONNECTING','OPEN','CLOSING','CLOSED'][this.ws.readyState] || this.ws.readyState : 'null';
                console.log(`[NativelyProSTT:${this.channel}] Buffering chunk (buffer=${this.buffer.length}, isConnected=${this.isConnected}, ws=${wsState})`);
            }
            return;
        }

        this._chunksSent++;
        if (this._chunksSent <= 5 || this._chunksSent % 200 === 0) {
            console.log(`[NativelyProSTT:${this.channel}] Sent chunk #${this._chunksSent} (${chunk.length}B) to server`);
        }
        this.ws.send(chunk);
    }

    /**
     * The buffer is full: silence goes before words. On each channel about half of a
     * conversation is silence, and after 45 s without a network 15 s of what was said
     * were gone while as much of nothing was sent (2026-12-25).
     */
    private dropPauses(): void {
        const bytesPerMs = this.sampleRate * this.audioChannels * 2 / 1000;
        // Nothing new to find before another second of audio is in.
        if (this.bytesSincePauses < 1_000 * bytesPerMs) return;
        this.bytesSincePauses = 0;
        // A quiet voice is not a pause.
        const level = new SpeechLevel();
        const rms = this.buffer.map((chunk) => { const r = pcmRms(chunk); level.hear(r, chunk.length / bytesPerMs); return r; });
        let quiet = 0;
        this.buffer = this.buffer.filter((chunk, i) => {
            quiet = rms[i] < level.rms ? quiet + chunk.length : 0;
            return quiet <= GAP_DEFAULTS.keptPauseMs * bytesPerMs;
        });
        this.bufferedBytes = this.buffer.reduce((sum, chunk) => sum + chunk.length, 0);
    }

    /** Injected silence goes straight to an OPEN socket and is never buffered:
     *  a tail that cannot be delivered now is worthless later. */
    private sendLive(pcm: Buffer): void {
        if (!this.isActive || !this.isConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        this.ws.send(pcm);
    }

    // ── Internal ──────────────────────────────────────────────

    private connect(_skipStagger = false): void {
        if (this.isConnecting || !this.isActive) return;

        // Per-key stagger removed (was 3000 ms between any two connects on the
        // same apiKey). It was added under the assumption the server serialised
        // by API key — it does not. Server-side concurrency is project-quota
        // based (HTTP 429 on overflow), and the system + mic channels are
        // explicitly supported as concurrent streams disambiguated by the
        // `channel` field in the auth frame. Re-introducing any per-key serial
        // gate here will reintroduce the 3–8 s mic-activation regression.
        // The `_skipStagger` parameter is kept for ABI stability with existing
        // callers (250 ms reconnect debounces in setSampleRate /
        // setRecognitionLanguage / language_detected); it is now a no-op.

        // ── Relay pre-flight (Phase 7/8) ──────────────────────────────────
        // SEAM: when the regional-relay flag is on AND we have not yet resolved
        // a target for this session, kick off the async session-create and
        // re-enter connect() once it completes. When the flag is off this is a
        // pure no-op (maybeResolveRelayTarget returns false synchronously) and
        // the code below uses BACKEND_URL exactly as before. resolveInFlight
        // guards against double-resolves; targetResolved short-circuits on
        // every subsequent reconnect within the session.
        if (this.maybeResolveRelayTarget()) {
            // Resolution started (async). connect() will be called again from
            // the resolver continuation. Do NOT proceed to open a socket now.
            return;
        }

        this.isConnecting = true;
        this.isConnected  = false;
        this.door.watch();

        // Pick the URL for THIS attempt: the current fallback-chain target when
        // the relay flag resolved one, else the hardcoded Railway URL (flag-off
        // path — byte-for-byte unchanged).
        const connectUrl = this.connectUrl();
        this.connectStartedAtMs = Date.now();

        console.log(`[NativelyProSTT] Connecting (attempt ${this.reconnectAttempts + 1})...`);

        // streamingStttWsOptions sidesteps Node's macOS dual-stack DNS bug for
        // IPv4-only CNAME chains and caps the TLS+upgrade handshake at 15s.
        // See dnsHelpers.ts for the full why. The identity headers go to our own
        // address only: a regional relay knows the call by its session token.
        const ws = new WebSocket(connectUrl, streamingStttWsOptions({ headers: nativelyIdentityHeaders(connectUrl) }) as any);
        // Voice numbers restart on a new socket, as on the relay's own upstream
        // reconnects: this socket's lines carry its own window number.
        const socketEpoch = nextVoiceEpoch();
        // The server says 'connected' again on this socket each time it opens its
        // own provider again (ElevenLabs after quiet, or another provider).
        let announced = false;
        this.ws = ws;

        // CRITICAL: every handler below captures `ws` locally and gates on
        // `ws === this.ws`. Without this, a delayed event from a previously-
        // closed WebSocket (e.g. the 'connected' status frame that's already
        // in libuv's queue when we call closeUpstream() during a
        // language_detected reconnect) can mutate `this.isConnected` /
        // `this.isConnecting` / fire scheduleReconnect against the new ws's
        // state, leaving us in the impossible "isConnected=true, ws=null"
        // shape that breaks the auth handshake on the new connection. Manifest
        // symptom: ja-JP auto-detect produces ONE final transcript and then
        // silence — server-side state thinks our second auth was a duplicate
        // session because our first ws never sent its real close.
        const guard = (handler: () => void) => {
            if (ws !== this.ws) return;
            handler();
        };

        ws.on('open', () => guard(() => {
            this.door.leave();
            if (!this.isActive) { ws.close(); return; }

            // Build the auth + config handshake for THIS url. buildAuthFrame
            // returns the RELAY frame (session_token, no key) for a relay target
            // when we hold a token, or the LEGACY frame (key|trial_token, no
            // token) for the Railway URL / flag-off path — preserving the exact
            // legacy shape the server has always validated.
            const baseFrame = this.buildAuthFrame(connectUrl);
            ws.send(JSON.stringify(baseFrame));
        }));

        ws.on('ping', () => guard(() => { this.lastServerActivityAt = Date.now(); }));

        ws.on('message', (data: WebSocket.Data) => guard(() => {
            this.lastServerActivityAt = Date.now();
            try {
                const msg = JSON.parse(data.toString());
                if ((!msg.text && msg.utterance_end !== true) || msg.is_final) {
                    console.log(`[NativelyProSTT:${this.channel}] Server msg`, {
                        type: msg.type,
                        final: Boolean(msg.is_final),
                        hasText: Boolean(msg.text),
                        textLength: typeof msg.text === 'string' ? msg.text.length : 0,
                    });
                }

                if (msg.error) {
                    console.error('[NativelyProSTT] Server error:', msg.error, msg.message || '');
                    // A relay token rejection is not a verdict on the user's key
                    // (carve-out below), so it is never terminal.
                    const relayTokenRejected = msg.error === 'invalid_key_format' && this.isOnRelayTarget(connectUrl);
                    const fatal = NativelyProSTT.FATAL_SERVER_ERRORS.has(String(msg.error)) && !relayTokenRejected;
                    this.emit('error', nativelyProServerError(msg, fatal));
                    // The plan's voice minutes are used up: say so on the same bus
                    // as an AI refusal, so a held pack key can take over
                    // (nativelyPackFallback.ts). A trial's refusal is the trial's
                    // business and is not announced.
                    if (msg.error === 'transcription_quota_exceeded' && this.apiKey !== TRIAL_SENTINEL_KEY) {
                        emitNativelyPlanLimit({ code: 'transcription_quota_exceeded', onTrial: false });
                    }

                    // RELAY token-fatal carve-out (Phase 7/8): on a RELAY url an
                    // `invalid_key_format` means a bad/expired SESSION TOKEN, not
                    // a bad user key (the relay maps expired/forged session tokens
                    // onto `invalid_key_format` — docs/05 §2.4). That must NOT kill
                    // the whole session: clear the cached session and advance to
                    // the next rung (alternate relay → Railway), where legacy auth
                    // re-validates the real key. We let the socket close naturally
                    // and the close handler walk the ladder.
                    if (relayTokenRejected) {
                        console.warn(`[NativelyProSTT:${this.channel}] Relay token rejected (invalid_key_format on relay) — advancing to next fallback rung.`);
                        clearCachedSession(this.channel);
                        this.forceAdvanceTarget(connectUrl, 'token_fatal');
                        // NOT fatal: leave isActive true so the close handler's
                        // scheduleReconnect() reconnects against the advanced url.
                        return;
                    }

                    // Fatal errors — stop reconnecting entirely.
                    // trial_expired must be here: without it the client retries every 1.5-30s
                    // forever, hammering auth DB calls while the server rejects every attempt.
                    // (On the Railway url, invalid_key_format remains fatal exactly as today.)
                if (fatal) {
                    console.warn(`[NativelyProSTT:${this.channel}] ${msg.error} is a verdict on the credential — not reconnecting`);
                    this.isActive = false;
                }
                // concurrent_session_blocked is NOT fatal — it means the intentional
                // reconnect (language/sample-rate change) arrived at the server before
                // the old socket's close event was processed. The server closes the WS
                // after sending this error, so ws.on('close') will fire and
                // scheduleReconnect() will retry after 1.5s by which time the old
                // session is guaranteed to be cleaned up.
                //
                // upstream_closed / upstream_error: server has already closed the WS,
                // the ws.on('close') handler will schedule a reconnect automatically.
                // Nothing to do here beyond the emit above.
                return;
                }

                if (msg.type === 'finished') {
                    this.finishUntil = 0;
                    console.log(`[NativelyProSTT:${this.channel}] Finished (${typeof msg.reason === 'string' ? msg.reason : 'done'})`);
                    return;
                }

                if (msg.status === 'connected') {
                    this.isConnecting = false;
                    this.isConnected  = true;
                    this.connectedProvider = typeof msg.provider === 'string' ? msg.provider : null;
                    this.serverFinishes = msg.finish === true;
                    this.startLivenessWatch(ws);
                    console.log(`[NativelyProSTT] Connected via ${msg.provider}`);
                    // Relay telemetry: a successful auth on the current rung. We
                    // reset the per-url failure counter so a later blip starts the
                    // ×2 advance rule fresh from this (now-proven) url.
                    if (this.target) {
                        const kind = this.kindForUrl(connectUrl);
                        const firstConnectMs = this.connectStartedAtMs ? Math.max(0, Date.now() - this.connectStartedAtMs) : 0;
                        this.target.sameUrlFailures = 0;
                        this.emitTelemetry('relay_connected', { kind, region: this.target.config?.selectedRegion ?? 'railway', firstConnectMs });
                    }
                    this.emit('connected', { provider: msg.provider, channel: this.channel, ...(announced ? { reopen: 'none' } : this.reopen.opened()) });
                    announced = true;
                    // Delay resetting reconnectAttempts: only reset after 5 s of stability.
                    // An immediate reset means every rapid 1006 loop re-uses the minimum
                    // 1500 ms delay, causing an infinite tight reconnect storm.
                    if (this.stabilityTimer) clearTimeout(this.stabilityTimer);
                    this.stabilityTimer = setTimeout(() => {
                        this.stabilityTimer = null;
                        this.reconnectAttempts = 0;
                    }, 5000);
                    this.flushBuffer();
                    return;
                }

                // Server detected language from the first audio batch (auto mode).
                // Reconnect the stream with the detected BCP-47 code so transcripts
                // are routed through the correct language model from here on.
                if (msg.language_detected) {
                    const detected: string = msg.language_detected;
                    console.log(`[NativelyProSTT] Auto-detected language: ${detected}`);
                    this.emit('languageDetected', detected);
                    if (!this.shouldReconnectForDetectedLanguage()) {
                        console.log(`[NativelyProSTT:${this.channel}] auto mode follows the speaker — ${detected} shown, not pinned (${this.connectedProvider})`);
                        return;
                    }
                    this.languageBcp47      = detected;
                    this.languageAlternates = [];
                    this.reconnectAttempts  = 0;  // fresh session — reset backoff counter
                    if (this.isActive && this.ws) {
                        this.intentionalClose = true;
                        this.closeUpstream();
                        if (this.pendingConnectTimer) clearTimeout(this.pendingConnectTimer);
                        this.reopen.because('planned');
                        this.pendingConnectTimer = setTimeout(() => {
                            this.pendingConnectTimer = null;
                            if (this.isActive) this.connect();
                        }, 250);
                    }
                    return;
                }

                // natively-api 2026-10-29: in auto mode the relay reports each change of
                // the language it hears as `language_heard` and keeps every provider
                // multilingual, so a speaker who switches language is followed. Display
                // only: reconnecting would pin it, which is what `language_detected` did
                // to every auto session (the relay no longer sends that in auto mode).
                if (typeof msg.language_heard === 'string' && msg.language_heard) {
                    this.emit('languageDetected', msg.language_heard);
                    return;
                }

                // End of an utterance (natively-api, 2026-10-29): one frame after
                // each utterance's final text, from Deepgram's UtteranceEnd and
                // speech_final, Soniox's <end> and ElevenLabs' commits. The same
                // event the direct providers emit, so Auto Answer closes a
                // question at the speaker's real stop instead of waiting out the
                // quiet window, which merged back-to-back questions. A server
                // that predates the frame never sends it.
                if (msg.utterance_end === true) {
                    try { this.emit('endpoint', { type: 'utterance_end' }); } catch { /* listeners never break the socket */ }
                    return;
                }

                if (msg.text) {
                    // First-transcript latency bucket (telemetry only; never the
                    // text itself). Measured from this attempt's socket open.
                    if (!this.firstTranscriptEmitted && this.connectStartedAtMs) {
                        this.firstTranscriptEmitted = true;
                        const ms = Math.max(0, Date.now() - this.connectStartedAtMs);
                        this.emitTelemetry('first_transcript_latency_bucket', {
                            bucket: latencyBucket(ms),
                            kind: this.target ? this.kindForUrl(connectUrl) : 'railway',
                        });
                    }
                    // Voice label, when the relay sends one: natively-api asks
                    // Soniox for labels when this socket's auth frame said
                    // `speaker_labels: true` (setDiarization), and sends
                    // `speaker` ("1", "2") with `speaker_epoch`, its upstream
                    // connection count. Both counts go into voiceEpoch, so a
                    // reconnect on either side starts a new window
                    // (sttDiarization.withVoiceEpoch). The PRIMARY speaker
                    // separation stays physical (mic and system audio are two
                    // sessions); this is the case it cannot reach, several
                    // voices on one channel. Absent field, absent label:
                    // today's behaviour exactly.
                    const speakerId = voiceIdFromLabel(msg.speaker)
                        ?? (typeof msg.speaker_id === 'string' && msg.speaker_id ? msg.speaker_id : undefined);
                    const upstream = Number.isInteger(msg.speaker_epoch) && msg.speaker_epoch >= 0 && msg.speaker_epoch < 1000 ? msg.speaker_epoch : 0;
                    this.emit('transcript', {
                        text:       msg.text,
                        isFinal:    msg.is_final    ?? false,
                        confidence: msg.confidence  ?? 1.0,
                        ...(speakerId ? { speakerId, voiceEpoch: socketEpoch * 1000 + upstream } : {}),
                    });
                }
            } catch (err) {
                console.error('[NativelyProSTT] Parse error:', err);
            }
        }));

        ws.on('error', (err: Error & { code?: string }) => guard(() => {
            // ENOTFOUND = DNS resolution failure (transient — router hiccup, network change,
            // negative DNS cache). Do NOT burn the exponential backoff counter on these;
            // instead use a fixed DNS_RETRY_MS delay and keep retrying indefinitely while active.
            this.isDnsFailure = err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN';
            if (this.isDnsFailure) {
                console.warn(`[NativelyProSTT:${this.channel}] DNS failure (${err.code}) — will retry in ${this.DNS_RETRY_MS / 1000}s without burning backoff`);
            } else {
                console.error('[NativelyProSTT] WebSocket error:', err.message);
            }
            this.isConnecting = false;
            this.isConnected  = false;
            // A socket that cannot reach us starts the connection check (once per 30 minutes, shared with every other trigger).
            try { (require('../services/connectivityWiring') as typeof import('../services/connectivityWiring')).reportApiFailure('api_call', `${err.code ?? ''} ${err.message ?? ''}`); } catch { /* best effort */ }
            this.emit('error', err);
            if (this.isDnsFailure && this.isActive) {
                this.scheduleReconnect();
            }
        }));

        ws.on('close', (code: number, reason: Buffer) => guard(() => {
            this.isConnecting = false;
            this.isConnected  = false;
            this.connectedProvider = null;
            this.serverFinishes = false;
            this.finishUntil = 0;   // nothing more can arrive on this socket
            this.stopLivenessWatch();
            if (this.ws === ws) this.ws = null;
            console.log(`[NativelyProSTT] Connection closed (code ${code})`);

            // Skip auto-reconnect if this close was intentional (e.g. language change)
            if (this.intentionalClose) {
                this.intentionalClose = false;
                return;
            }

            if (this.isActive) {
                // Fallback-ladder advance (Phase 7/8): a non-intentional close is
                // a failure of THIS rung. maybeAdvanceTarget() bumps the per-url
                // failure count and, after the relay's same-url retry has failed
                // twice, advances target.index to the next chain entry (relay →
                // alternate → railway). When the flag is off / chain is a single
                // Railway url, this is a no-op and scheduleReconnect() behaves
                // exactly as today. We DO NOT touch scheduleReconnect itself —
                // it just dials connectUrl() (the advanced url) on its next tick.
                this.reopen.lost(code, NATIVELY_CLOSE_REASONS.get(String(reason ?? '')));
                this.maybeAdvanceTarget(connectUrl, code);
                this.scheduleReconnect();
            }
        }));
    }

    /** The network is back (serverDoor.ts): dial now, not at the end of the wait. */
    private dialNow(): void {
        if (!this.isActive || this.ws?.readyState === WebSocket.OPEN) return;
        // The wait, and a dial made while packets vanished: it would hang on until its own limit.
        this.closeUpstream();
        this.reconnectAttempts = 0;
        this.connect();
    }

    private scheduleReconnect(): void {
        if (!this.isActive || this.reconnectTimer) return;
        this.door.watch();
        this._chunksSent = 0;  // Reset per-session counter so chunk #N logs reflect the new session
        // Connection dropped before stability window — cancel the backoff reset
        if (this.stabilityTimer) { clearTimeout(this.stabilityTimer); this.stabilityTimer = null; }

        // DNS failures (ENOTFOUND / EAI_AGAIN) are transient network blips — the hostname
        // is valid and the server is healthy. Don't consume the exponential backoff counter;
        // just wait a fixed DNS_RETRY_MS and retry. This keeps retrying indefinitely while
        // isActive is true, which is safe since the user explicitly started the session.
        if (this.isDnsFailure) {
            this.isDnsFailure = false;  // clear so the next non-DNS error uses normal backoff
            console.warn(`[NativelyProSTT] DNS retry in ${this.DNS_RETRY_MS / 1000}s...`);
            this.reconnectTimer = setTimeout(() => {
                this.reconnectTimer = null;
                if (this.isActive) this.connect();
            }, this.DNS_RETRY_MS);
            return;
        }

        // Capped exponential backoff with jitter. Streaming STT is meeting-critical;
        // giving up after N attempts strands the user with no transcript. Better to
        // keep retrying indefinitely at MAX_BACKOFF_MS — by then the cause is
        // network or server, both of which heal eventually, and the user can read
        // the "reconnecting" banner if the wait is unacceptable.
        const exp = this.RECONNECT_BASE_MS * Math.pow(2, Math.min(this.reconnectAttempts, 6));
        const capped = Math.min(this.MAX_BACKOFF_MS, exp);
        // ±20% jitter so concurrent reconnects don't thunder-herd the server.
        const jitter = Math.floor((Math.random() - 0.5) * capped * 0.4);
        const delay = Math.max(this.RECONNECT_BASE_MS, capped + jitter);
        this.reconnectAttempts++;
        console.log(`[NativelyProSTT:${this.channel}] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})...`);

        // Surface a soft UI signal once we cross the warning threshold so the
        // user knows the connection problem is sustained, not a momentary blip.
        // Don't repeat — the renderer keeps the banner up until next 'connected'.
        if (this.reconnectAttempts === this.RECONNECT_WARN_AFTER) {
            this.emit('persistent-reconnect', { attempts: this.reconnectAttempts });
        }

        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (this.isActive) this.connect();
        }, delay);
    }

    private flushBuffer(): void {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        // Snapshot + clear, then iterate. Previous version called shift() in a loop
        // which is O(n²) — every shift on a large buffer re-indexes every remaining
        // element. With 500 chunks the snapshot+iterate version is O(n) and runs in
        // a single tight loop instead of 500 array reallocations.
        const pending = this.buffer;
        this.buffer = [];
        this.bufferedBytes = 0;
        this.bytesSincePauses = Infinity;
        if (this.bufferDroppedChunks > 0) {
            console.warn(`[NativelyProSTT:${this.channel}] Reconnected — flushing ${pending.length} buffered chunks; ${this.bufferDroppedChunks} were dropped during outage`);
        }
        this.bufferDroppedChunks = 0;
        this.bufferOverflowReported = false;
        for (const chunk of pending) {
            this.ws.send(chunk);
        }
    }

    // ── Regional STT relay helpers (Phase 7/8) ──────────────────────────────

    /**
     * If the relay flag is on and we haven't resolved a target this session,
     * resolve one (reusing a cached session for this channel if still valid)
     * and re-enter connect() when done. Returns true if a resolve was started
     * (caller must NOT proceed to open a socket); false if the flag is off /
     * already resolved (caller proceeds with the legacy/established path).
     *
     * SAFETY: the moment the flag is off this returns false synchronously and
     * the resolver is never even constructed — guaranteeing the flag-off path
     * is byte-for-byte the legacy direct-Railway behavior.
     */
    private maybeResolveRelayTarget(): boolean {
        if (this.targetResolved || this.resolveInFlight) return false;

        const flags = this.getFlags();
        // Trial sentinel uses CredentialsManager.getTrialToken() for the WS frame;
        // for the rollout gate we hash the channel+sentinel deterministically.
        const enabled = !!flags && flags.isRelayEnabled(this.apiKey === TRIAL_SENTINEL_KEY ? undefined : this.apiKey);
        if (!enabled) {
            // Mark resolved so we don't re-check every reconnect. Emit the
            // flag-off telemetry exactly once per session.
            this.targetResolved = true;
            if (!this.loggedFlagOffOnce) {
                this.loggedFlagOffOnce = true;
                this.emitTelemetry('stt_relay_disabled_flag_off', { channel: this.channel });
            }
            return false;
        }

        // Reuse a cached session for this channel if it's still inside its TTL
        // (avoids hammering /v1/stt/session on a transient 1006 blip).
        const cached = getCachedSession(this.channel);
        if (cached) {
            this.installTarget(cached);
            this.targetResolved = true;
            return false; // synchronously ready — proceed with the established chain
        }

        // No cache → async resolve. Block this connect; re-enter on completion.
        this.resolveInFlight = true;
        this.resolveRelayTarget(flags!)
            .catch((): void => { /* resolve failure → installTarget(null) already ran or null target → Railway */ })
            .finally(() => {
                this.resolveInFlight = false;
                this.targetResolved = true;
                // Re-enter connect() now that a target (or null → Railway) is set.
                if (this.isActive) this.connect();
            });
        return true;
    }

    /** Performs the actual session-create + installs the resulting target. */
    private async resolveRelayTarget(flags: NativelyProSTTFlags): Promise<void> {
        const isTrial = this.apiKey === TRIAL_SENTINEL_KEY;
        let trialToken: string | undefined;
        let apiKey: string | undefined;
        if (isTrial) {
            try {
                const { CredentialsManager } = require('../services/CredentialsManager');
                trialToken = CredentialsManager.getInstance().getTrialToken();
            } catch { /* no trial token available — resolver returns null → Railway */ }
        } else {
            apiKey = this.apiKey;
        }

        const config = await this.resolveSessionImpl({
            apiKey,
            trialToken,
            channel: this.channel,
            language: this.languageBcp47,
            languageAlternates: this.languageAlternates,
            // Echo client-side caps; the server re-clamps and is authoritative.
            sampleRate: Math.min(this.sampleRate, flags.getMaxSampleRate()),
            audioChannels: Math.min(this.audioChannels, flags.getMaxChannels()),
            appVersion: this.appVersion,
            platform: this.platform,
            controlPlaneBaseUrl: this.controlPlaneBaseUrl,
            regionHint: flags.getForceRegion(),
            // Best-effort relay round-trip hints (cached, never blocks — null on the
            // first call before the background probe lands). The server honors them
            // only when STT_RELAY_ALLOW_CLIENT_LATENCY_PROBES is on, else ignores.
            latencyProbes: getRelayLatencyProbes() ?? undefined,
        });

        if (config) {
            setCachedSession(this.channel, config);
            this.emitTelemetry('relay_session_resolved', {
                region: config.selectedRegion,
                hadFallback: config.fallbackRelayWsUrl != null,
            });
        }
        this.installTarget(config);
    }

    /**
     * Builds the ordered URL chain from a resolved config (or null → Railway-only)
     * and stores it as the active target. Respects sttRailwayFallbackEnabled:
     * when false, the Railway url is stripped from the chain (QA isolation). The
     * resulting first url is what connect() will dial.
     */
    private installTarget(config: RelaySessionConfig | null): void {
        let chain = buildFallbackChain(config);
        const flags = this.getFlags();
        if (flags && !flags.isRailwayFallbackEnabled()) {
            const filtered = chain.filter(u => u !== this.BACKEND_URL && (!config || u !== config.railwayFallbackWsUrl));
            // Never let the chain go empty — if stripping Railway leaves nothing
            // (shouldn't, when config has relay urls), keep the original.
            if (filtered.length > 0) chain = filtered;
        }
        this.target = {
            chain,
            index: 0,
            config,
            sameUrlFailures: 0,
            onRailway: false,
        };
        const firstKind = this.kindForUrl(chain[0]);
        this.emitTelemetry('relay_selected', {
            kind: firstKind,
            region: config?.selectedRegion ?? 'railway',
        });
    }

    /** The url connect() should dial right now. Falls back to BACKEND_URL. */
    private connectUrl(): string {
        if (this.target && this.target.chain.length > 0) {
            return this.target.chain[Math.min(this.target.index, this.target.chain.length - 1)];
        }
        return this.BACKEND_URL;
    }

    /** Classifies a url within the current chain as relay | alternate | railway. */
    private kindForUrl(url: string): TargetKind {
        if (!this.target || !this.target.config) {
            return 'railway';
        }
        const c = this.target.config;
        if (url === c.relayWsUrl) return 'relay';
        if (c.fallbackRelayWsUrl && url === c.fallbackRelayWsUrl) return 'alternate';
        // Railway hardcoded url or the server-provided railway fallback url.
        return 'railway';
    }

    /** True when `url` is a relay/alternate target AND we hold a session token. */
    private isOnRelayTarget(url: string): boolean {
        if (!this.target || !this.target.config || !this.target.config.sessionToken) return false;
        const kind = this.kindForUrl(url);
        return kind === 'relay' || kind === 'alternate';
    }

    /**
     * Returns the auth frame for `url`:
     *   - RELAY frame  (session_token, app_version, platform; NO key) when `url`
     *     is a relay/alternate target and we have a token.
     *   - LEGACY frame (key | trial_token; NO token) for the Railway url and for
     *     the entire flag-off path — exactly the shape the server has always
     *     validated.
     */
    private buildAuthFrame(url: string): Record<string, unknown> {
        if (this.isOnRelayTarget(url)) {
            const token = this.target!.config!.sessionToken;
            return {
                session_token:       token,
                sample_rate:         this.sampleRate,
                audio_channels:      this.audioChannels,
                language:            this.languageBcp47,
                language_alternates: this.languageAlternates,
                channel:             this.channel,
                app_version:         this.appVersion,
                platform:            this.platform,
            };
        }
        return this.buildLegacyAuthFrame();
    }

    /**
     * The user's name and dictionary for the transcriber (sttContextTerms.ts),
     * as context_terms, name first: natively-api keeps the first 10 and only
     * its own charset. Absent when there is none, so the frame is unchanged; a
     * server that predates the field ignores it. LEGACY frame only: the
     * regional relay owns its own frame contract (see buildAuthFrame), and
     * does not take it yet.
     */
    private contextTermsField(): { context_terms?: string[] } {
        const terms = nativelyContextTerms(getSttContextTerms());
        return terms.length ? { context_terms: terms } : {};
    }

    /**
     * The unchanged legacy auth frame. Extracted verbatim from the original
     * 'open' handler so the Railway / flag-off path is byte-for-byte identical:
     *   { sample_rate, language, language_alternates, audio_channels, channel,
     *     key | trial_token }
     */
    private buildLegacyAuthFrame(): Record<string, unknown> {
        const baseFrame: Record<string, unknown> = {
            sample_rate:         this.sampleRate,
            language:            this.languageBcp47,
            language_alternates: this.languageAlternates,
            audio_channels:      this.audioChannels,
            channel:             this.channel,
            // Opt out of the cumulative transcript on every final. This client has
            // never read it, and it made each final frame bigger than the last —
            // ~15 MB per channel per meeting-hour, measured 2026-09-21. Only a
            // boolean false opts out; a server that predates the flag ignores it.
            full_text:           false,
            ...this.contextTermsField(),
            // Voice labels (setDiarization): only when asked. A server that
            // predates the field ignores it, and the mic is then written as
            // the user, as before.
            ...(this.diarize ? { speaker_labels: true } : {}),
        };
        if (this.apiKey === TRIAL_SENTINEL_KEY) {
            try {
                const { CredentialsManager } = require('../services/CredentialsManager');
                const trialToken = CredentialsManager.getInstance().getTrialToken();
                if (trialToken) baseFrame.trial_token = trialToken;
            } catch { /* CredentialsManager unavailable — connection will be rejected by server */ }
        } else {
            baseFrame.key = this.apiKey;
        }
        return baseFrame;
    }

    /**
     * Fallback-ladder advance on a failed connection close. Increments the
     * per-url failure count; after the SAME relay url has failed twice, advances
     * target.index to the next chain entry. Once on Railway we stay there (no
     * flap-back). No-op when there is no multi-entry chain (flag off).
     *
     * `failedUrl` is the url that was being dialed; we only advance when it is
     * still the head of the chain we're walking (guards against stale closes).
     */
    private maybeAdvanceTarget(failedUrl: string, closeCode?: number): void {
        const t = this.target;
        if (!t || t.chain.length <= 1) return;        // nothing to advance to
        if (t.onRailway) return;                       // terminal rung — stay
        if (failedUrl !== t.chain[t.index]) return;    // stale close — ignore

        const fromKind = this.kindForUrl(failedUrl);
        this.emitTelemetry('relay_failed', { kind: fromKind, closeCode: closeCode ?? null, reason: 'close' });

        t.sameUrlFailures++;
        // Same-relay retry budget: 2 failures on the current url before advancing.
        if (t.sameUrlFailures < 2) return;

        this.advance(failedUrl, fromKind);
    }

    /**
     * Token-fatal advance: a relay rejected our session token. Skip the ×2 retry
     * budget and advance immediately (the token won't self-heal on retry).
     */
    private forceAdvanceTarget(failedUrl: string, reason: string): void {
        const t = this.target;
        if (!t || t.chain.length <= 1 || t.onRailway) {
            // No relay rung to advance to — let normal fatal handling apply.
            return;
        }
        if (failedUrl !== t.chain[t.index]) return;
        const fromKind = this.kindForUrl(failedUrl);
        this.emitTelemetry('relay_failed', { kind: fromKind, closeCode: null, reason });
        this.advance(failedUrl, fromKind);
    }

    /** Shared advance: bump index, reset per-url counter, emit fallback_used. */
    private advance(failedUrl: string, fromKind: TargetKind): void {
        const t = this.target!;
        if (t.index < t.chain.length - 1) {
            t.index++;
            t.sameUrlFailures = 0;
            const toKind = this.kindForUrl(t.chain[t.index]);
            if (toKind === 'railway') t.onRailway = true;
            this.reconnectAttempts = 0; // fresh rung — don't inherit prior backoff
            console.warn(`[NativelyProSTT:${this.channel}] Advancing fallback rung: ${fromKind} → ${toKind} (${t.chain[t.index]})`);
            this.emitTelemetry('relay_fallback_used', { fromKind, toKind });
        }
    }

    /**
     * Never: a `language_detected` frame is shown, not obeyed. Reconnecting with
     * the detected code pinned froze Auto on the first verdict for the rest of
     * the meeting, on every provider — Deepgram `multi`, Soniox per token,
     * ElevenLabs, Google — all follow a speaker who switches only while left
     * unpinned (Deepgram: "a specific language… will only attempt to transcribe
     * speech in that specified language", developers.deepgram.com/docs/language).
     * natively-api's server.js stopped sending it in auto mode (2026-10-29), but
     * the regional relay (services/stt-relay session.js onLanguageDetected) still
     * sends it once per session; a user log 2026-11-01 showed a Windows mic
     * session that stayed Russian after "hello" was heard as "Алло".
     *
     * A pinned language never gets here as a change: the relay echoes the pin.
     * Kept for that case (configured key not 'auto'), which reconnects as before.
     */
    private shouldReconnectForDetectedLanguage(): boolean {
        return this.configuredLanguageKey !== 'auto';
    }

    private startLivenessWatch(ws: WebSocket): void {
        this.stopLivenessWatch();
        this.lastServerActivityAt = Date.now();
        this.livenessTimer = setInterval(
            () => { this.checkLiveness(ws, Date.now()); },
            NativelyProSTT.LIVENESS_CHECK_MS,
        );
    }

    private stopLivenessWatch(): void {
        if (this.livenessTimer) {
            clearInterval(this.livenessTimer);
            this.livenessTimer = null;
        }
    }

    /**
     * Returns true when it tore the socket down. `ws.terminate()` fires the
     * 'close' handler, which schedules the normal backed-off reconnect.
     */
    private checkLiveness(ws: WebSocket, now: number): boolean {
        if (ws !== this.ws || !this.isActive) { this.stopLivenessWatch(); return false; }
        const silentMs = now - this.lastServerActivityAt;
        if (silentMs < NativelyProSTT.LIVENESS_STALE_MS) return false;
        console.warn(`[NativelyProSTT:${this.channel}] No server frame or ping for ${Math.round(silentMs / 1000)}s — link is dead, reconnecting`);
        this.stopLivenessWatch();
        try { ws.terminate(); } catch { /* close handler still runs */ }
        return true;
    }

    private closeUpstream(): void {
        this.isConnected  = false;
        this.isConnecting = false;
        this.connectedProvider = null;
        this.serverFinishes = false;
        this.finishUntil = 0;
        this.stopLivenessWatch();
        this.door.leave();

        // Clear every owned timer here, not just at stop()/start() boundaries.
        // Any path that tears down the upstream connection (intentional close,
        // setSampleRate, setRecognitionLanguage, language_detected, fatal-error
        // branch) used to leave reconnectTimer / stabilityTimer alive — they
        // would then fire against a torn-down session and either call
        // connect() (orphan reconnect) or clobber reconnectAttempts on the
        // next session (stability timer surviving across sessions). The 250ms
        // inline reconnect paths immediately re-assign pendingConnectTimer
        // AFTER calling closeUpstream(), so clearing it here is safe — they
        // intentionally overwrite it.
        if (this.reconnectTimer)     { clearTimeout(this.reconnectTimer);     this.reconnectTimer = null; }
        if (this.stabilityTimer)     { clearTimeout(this.stabilityTimer);     this.stabilityTimer = null; }
        if (this.pendingConnectTimer) { clearTimeout(this.pendingConnectTimer); this.pendingConnectTimer = null; }

        if (this.ws) {
            const dying = this.ws;
            const readyState = dying.readyState;
            this.ws = null;

            // Strip the state-mutating listeners BEFORE close(). The libuv
            // socket can still deliver 'open'/'message' events that were
            // already in flight from the kernel — without removing them they
            // would bubble up to handlers that mutate state on `this` and
            // corrupt the new connection. The handler-side
            // `guard(ws === this.ws)` makes this safe even if the removal
            // somehow misses anything, but doing both is the production-grade
            // pattern.
            //
            // CRITICAL (2026-08-07): this used to be a blanket
            // removeAllListeners(), which ALSO stripped 'error'. That is the
            // one listener we must keep. ws@8's close() on a CONNECTING socket
            // routes through abortHandshake(), which ends in:
            //
            //     process.nextTick(emitErrorAndClose, websocket, err)
            //
            // so 'error' is emitted unconditionally ONE TICK LATER with the
            // message "WebSocket was closed before the connection was
            // established". With no listener attached, Node's EventEmitter
            // promotes it to a process-level uncaughtException — and main.ts's
            // handler responds by closing the SQLite singleton irreversibly,
            // silently killing meeting persistence for the rest of the session.
            //
            // There is no way to suppress that emit: terminate() takes the same
            // abortHandshake path, and deferring the close() to a later tick
            // does not help either (both measured against ws@8.21.0). See
            // websockets/ws#1835 — abortHandshake is deliberately private and
            // the library's contract is that the caller keeps an 'error'
            // listener attached across the cancellation.
            for (const event of ['open', 'message', 'ping', 'pong', 'upgrade', 'unexpected-response']) {
                try { dying.removeAllListeners(event); } catch {}
            }
            try { dying.removeAllListeners('error'); } catch {}
            try { dying.removeAllListeners('close'); } catch {}
            // The close handler just removed is the ONLY consumer of
            // intentionalClose, so a flag set for this socket must not outlive
            // it. It did (2026-08-09 → 2026-09-27): every auto-language session
            // sets it for the language_detected reconnect, the flag stayed TRUE
            // on the healthy new socket, and the next real drop (1006) read as
            // intentional — no reconnect, transcription dead for the rest of
            // the meeting (NativelyProSTTReconnectAfterLanguageDetect2026_09_27).
            this.intentionalClose = false;

            // Narrow cancellation listeners for the DETACHED socket only. They
            // are permitted precisely because `dying` is no longer `this.ws`:
            // an error on the still-owned active socket keeps the normal
            // provider error path installed by connect(). They release each
            // other on 'close' so a discarded socket does not retain listeners
            // — these sockets are cycled on every meeting.
            const consumeDetachedError = (error: Error): void => {
                if (process.env.NATIVELY_STT_LIFECYCLE_DEBUG === '1') {
                    console.log(
                        `[NativelyProSTT:${this.channel}] detached socket error ` +
                        `state=${readyState} message=${error?.message}`,
                    );
                }
            };
            const releaseDetachedListeners = (): void => {
                try { dying.removeListener('error', consumeDetachedError); } catch {}
                try { dying.removeListener('close', releaseDetachedListeners); } catch {}
            };
            try { dying.on('error', consumeDetachedError); } catch {}
            try { dying.on('close', releaseDetachedListeners); } catch {}

            // Only CONNECTING/OPEN sockets need a close. A CLOSING socket is
            // already tearing down (its 'close' will fire and release the
            // listeners); a CLOSED one will never emit again, so release now
            // rather than leaving the pair attached forever.
            if (readyState === WebSocket.CONNECTING || readyState === WebSocket.OPEN) {
                try { dying.close(); } catch { releaseDetachedListeners(); }
            } else if (readyState === WebSocket.CLOSED) {
                releaseDetachedListeners();
            }
        }
    }
}

/** Buckets a latency (ms) into the telemetry buckets (<500/<1000/<2000/<4000/>=4000). */
function latencyBucket(ms: number): string {
    if (ms < 500) return '<500';
    if (ms < 1000) return '<1000';
    if (ms < 2000) return '<2000';
    if (ms < 4000) return '<4000';
    return '>=4000';
}
