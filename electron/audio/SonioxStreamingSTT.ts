/**
 * SonioxStreamingSTT - WebSocket-based streaming Speech-to-Text using Soniox
 *
 * Implements the same EventEmitter interface as GoogleSTT / DeepgramStreamingSTT:
 *   Events: 'transcript' ({ text, isFinal, confidence }), 'error' (Error)
 *   Methods: start(), stop(), write(chunk), setSampleRate(), setAudioChannelCount()
 *
 * Connects to wss://stt-rt.soniox.com/transcribe-websocket
 * Sends raw PCM (linear16, 16-bit LE) over WebSocket.
 * Receives token-based transcription results with is_final flags.
 *
 * Key features:
 *   - 60+ language auto-detection
 *   - Language hints for multilingual accuracy
 *   - Endpoint detection for auto-finalization on speech pauses
 *   - Up to 8000-token structured context for domain-specific terms
 */

import { EventEmitter } from 'events';
import { getSttContextTerms } from './sttContextTerms';
import WebSocket from 'ws';
import { RECOGNITION_LANGUAGES, sttProviderRejectsLanguage } from '../config/languages';
import { SONIOX_RT_MODEL } from './sttModelCatalog';
import { streamingStttWsOptions } from './dnsHelpers';
import { shouldReviveExhaustedReconnect, DEFAULT_REVIVE_COOLDOWN_MS } from './sttReconnectPolicy.mjs';
import { RealtimeSilenceTail } from './realtimeSilenceTail';
import { nextVoiceEpoch, runsByVoice } from './sttDiarization';
import { SttReopenMark } from './sttReopen';
import { ServerDoor } from './serverDoor';

const SONIOX_WEBSOCKET_URL = 'wss://stt-rt.soniox.com/transcribe-websocket';

/**
 * The key goes in the WebSocket upgrade's Authorization header, never in the
 * config frame: Soniox deprecated api_key there and refuses connections that
 * send it only there from 2027-01-15 (a config key that differs from the
 * header key is a 400). Measured 2026-11-12: same handshake time, and a bad
 * key still upgrades and then fails in-band with 401 unauthenticated, so the
 * error handling below is unchanged.
 */
export function sonioxAuthHeaders(apiKey: string): Record<string, string> {
    return { Authorization: `Bearer ${apiKey}` };
}
const RECONNECT_BASE_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 30000;
// Cap reconnect attempts so a flapping network can't drive a tight WS
// open-loop against Soniox (storm risk + per-key rate-limit risk). After the
// cap, emit 'error' so the orchestrator can surface a UI prompt; a
// user-triggered restart via stop()/start() resets the counter to 0.
// NOTE: since the resumed-audio revival below, the cap bounds each BURST,
// not the session: an exhausted-but-active session that keeps receiving
// audio re-arms the ladder once per DEFAULT_REVIVE_COOLDOWN_MS, so a
// permanently dead endpoint sees ~11 handshakes per ~3.5 min for the life
// of the meeting. That is deliberate and matches NativelyProSTT, which
// retries indefinitely at its 30s ceiling on the same 'streaming STT is
// meeting-critical' rationale.
const RECONNECT_MAX_ATTEMPTS = 10;
// A session that lived this long worked, so its end starts the ladder afresh
// (as ElevenLabs, Deepgram and NVIDIA NIM do).
const SONIOX_HEALTHY_SESSION_MS = 5000;
const KEEPALIVE_INTERVAL_MS = 5000;

// Endpoint tuning — Soniox's own starting point for voice-AI turn-taking
// (soniox.com/docs/stt/rt/endpoint-detection, "Recommended Configuration"):
// level 2 + sensitivity 0.3 + a 1500 ms cap. The defaults (0, 0.0, 2000 ms)
// are tuned for dictation, not for answering a question the moment it ends.
// Both tuning knobs need stt-rt-v5 or later; the model is SONIOX_RT_MODEL (stt-rt-v6).
export const SONIOX_ENDPOINT_TUNING = {
    endpoint_latency_adjustment_level: 2,
    endpoint_sensitivity: 0.3,
    max_endpoint_delay_ms: 1500,
} as const;
// Real-time silence after the local VAD's speech end, so the endpointer's
// 1500 ms cap is 1500 ms of WALL time, not ~5× that at the keepalive cadence:
// hangover (>= 500) + 1200 = 1700 ms. See realtimeSilenceTail.ts.
export const SONIOX_SILENCE_TAIL_MS = 1200;

/**
 * What the socket's 'close' does next.
 *  - 'backoff': reconnect on the backoff ladder (unexpected close, or a 429/5xx
 *    that may repeat on every handshake, so never retried per chunk);
 *  - 'lazy': stay active with no socket; the next audio chunk reconnects;
 *  - 'inactive': the session is over.
 *
 * Soniox sends an error frame and then closes CLEANLY (1000). Reading every
 * 1000 as deliberate switched the channel off for the rest of the meeting:
 * write() drops every chunk once isActive is false, and nothing else restarts
 * it. Live 2026-10-16 (France, natively_debug 15): a 408 after 20 s of a silent
 * call left the interviewer side deaf. Auth, config and billing errors still
 * end the session, so a bad key cannot reconnect on every chunk; their error
 * frame is terminal (sonioxServerError), so main shows "failed".
 *
 * A clean close with NO error frame (a finished session never reaches here:
 * closeFinishedSession detaches it first) used to be 'inactive' too: the
 * channel went silent with nothing emitted. It now backs off, bounded by
 * RECONNECT_MAX_ATTEMPTS, whose exhaustion is reported (2026-11-01).
 */
export function sonioxCloseAction(
    shouldReconnect: boolean,
    code: number,
    lastServerErrorCode: number | null,
): 'backoff' | 'lazy' | 'inactive' {
    if (!shouldReconnect) return 'inactive';
    if (code !== 1000) return 'backoff';
    if (lastServerErrorCode === 408) return 'lazy';   // idle timeout: no audio, nothing to transcribe
    if (lastServerErrorCode === null) return 'backoff';
    if (lastServerErrorCode === 429 || (lastServerErrorCode >= 500 && lastServerErrorCode < 600)) return 'backoff';
    return 'inactive';
}

/**
 * A Soniox error frame as an Error. Its error_code is an HTTP status (400 bad
 * config, 401 key, 402 balance, 403, 408 idle, 429, 5xx). The ones that end
 * the session (sonioxCloseAction 'inactive') are terminal: they used to reach
 * main as one ordinary error, which left the overlay on "reconnecting".
 */
export function sonioxServerError(errorCode: unknown, errorMessage: unknown): Error {
    const status = Number(errorCode) || 0;
    const text = typeof errorMessage === 'string' && errorMessage.trim() ? errorMessage.trim() : 'error';
    const terminal = status !== 0 && sonioxCloseAction(true, 1000, status) === 'inactive';
    return Object.assign(new Error(`${status || errorCode} Soniox: ${text}`), {
        code: `soniox_${status || 'error'}`,
        ...(status ? { httpStatus: status } : {}),
        terminal,
        // No audio for a while: the next audio opens a new session (sonioxCloseAction 'lazy').
        ...(status === 408 ? { reopen: 'idle' as const } : {}),
    });
}

export class SonioxStreamingSTT extends EventEmitter {
    private apiKey: string;
    private ws: WebSocket | null = null;
    private isActive = false;
    private shouldReconnect = false;
    private configSent = false;
    /** Why the next session opens, for the diagnostics (sttReopen.ts). */
    private readonly reopen = new SttReopenMark();
    private readonly door = new ServerDoor(() => SONIOX_WEBSOCKET_URL, () => this.dialNow());

    private sampleRate = 16000;
    private numChannels = 1;

    // Opt-in voice labels (sttDiarization.ts). A connect param, so a change
    // while live restarts the stream.
    private diarize = false;

    private reconnectAttempts = 0;
    /** When the current socket opened, 0 before that. */
    private openedAt = 0;
    private reconnectTimer: NodeJS.Timeout | null = null;
    private keepAliveTimer: NodeJS.Timeout | null = null;
    // Timestamp (ms) when automatic reconnect was exhausted and latched off, or
    // null when reconnect is healthy. Drives the self-heal-on-resumed-audio path
    // in write() so a session that gave up during a silent/hidden stretch can
    // recover when the user returns. See sttReconnectPolicy.mjs.
    private reconnectExhaustedAt: number | null = null;
    // 250ms debounced restart driven by setSampleRate / setRecognitionLanguage.
    // Previously these methods called `stop(); start();` synchronously, which
    // produced two WebSocket handshakes in flight whenever the methods fired
    // back-to-back (common pattern: device route change emits both new sample
    // rate AND new language in the same tick). The second WS handshake races
    // the first; one of them loses with code 1006 and triggers a reconnect
    // storm. Same shape as the NativelyProSTT 250ms reconnect pattern.
    private pendingRestartTimer: NodeJS.Timeout | null = null;

    private buffer: Buffer[] = [];
    private isConnecting = false;
    /** When an audio frame last went out on the socket (0 = none yet on this socket). */
    private lastAudioSentAt = 0;
    /** The last error frame's code on this socket, read by the close handler. */
    private lastServerErrorCode: number | null = null;
    private readonly silenceTail = new RealtimeSilenceTail({
        tailMs: SONIOX_SILENCE_TAIL_MS,
        format: () => ({ sampleRate: this.sampleRate, channels: this.numChannels }),
        sink: (pcm) => this.sendAudio(pcm),
    });

    constructor(apiKey: string) {
        super();
        this.apiKey = apiKey;
    }

    /** Local VAD: the speaker stopped. Keep the endpointer's clock real-time. */
    public notifySpeechEnded(): void {
        if (!this.isActive) return;
        this.silenceTail.start();
    }

    // =========================================================================
    // Configuration (match GoogleSTT / DeepgramStreamingSTT interface)
    // =========================================================================

    public setSampleRate(rate: number): void {
        if (this.sampleRate === rate) return;
        this.sampleRate = rate;
        console.log(`[SonioxStreaming] Sample rate set to ${rate}`);

        if (this.isActive) {
            console.log('[SonioxStreaming] Sample rate changed while active. Scheduling debounced restart...');
            this.scheduleRestart();
        }
    }

    public setAudioChannelCount(count: number): void {
        this.numChannels = count;
        console.log(`[SonioxStreaming] Channel count set to ${count}`);
    }

    /** Label voices on this stream (sttDiarization.ts). Restarts it if live. */
    public setDiarization(enabled: boolean): void {
        if (this.diarize === enabled) return;
        this.diarize = enabled;
        console.log(`[SonioxStreaming] Diarization ${enabled ? 'enabled' : 'disabled'}`);
        if (this.isActive) this.scheduleRestart();
    }

    private languageCode?: string;

    /** Set recognition language hint using ISO-639-1 code */
    public setRecognitionLanguage(key: string): void {
        const previous = this.languageCode;

        // 'auto' MUST be tested before the table lookup. RECOGNITION_LANGUAGES
        // has a real 'auto' entry whose iso639 is the literal string 'auto', so
        // the lookup below matched it and pinned `language_hints: ['auto']` —
        // a language code Soniox does not know. The `else if (key === 'auto')`
        // this replaces was unreachable dead code (found by
        // SonioxPinnedLanguageStrict2026_08_24.test.mjs). Harmless-looking
        // before, actively wrong now that a hint is sent as strict.
        if (key === 'auto') {
            this.languageCode = undefined;
            console.log('[SonioxStreaming] Language hint set to auto');
        } else {
            const config = RECOGNITION_LANGUAGES[key];
            if (!config) {
                console.warn(`[SonioxStreaming] Unknown language key: ${key} — keeping ${previous ?? 'auto'}`);
                return;
            }
            if (sttProviderRejectsLanguage('soniox', key)) {
                // Soniox answers this hint with a 400 that ends the session
                // (Nepali, 2026-11-15). Settings hides it under Soniox; this
                // covers a language stored earlier, so the meeting still
                // transcribes on auto-detect.
                this.languageCode = undefined;
                console.warn(`[SonioxStreaming] Soniox has no ${config.iso639} — using auto-detect`);
            } else {
                this.languageCode = config.iso639;
                console.log(`[SonioxStreaming] Language hint set to ${this.languageCode} (strict)`);
            }
        }

        if (this.languageCode !== previous && this.isActive) {
            console.log('[SonioxStreaming] Language changed while active. Scheduling debounced restart...');
            this.scheduleRestart();
        }
    }

    /**
     * The config frame Soniox expects as the first message of a session.
     *
     * Extracted from the ws 'open' handler (2026-08-24) so the language
     * decision is reachable without a live socket — see
     * electron/audio/__tests__/SonioxPinnedLanguageStrict2026_08_24.test.mjs.
     *
     * Language handling, and why it changed:
     *
     *   • `enable_language_identification` used to be set UNCONDITIONALLY. That
     *     is Soniox's auto-detect mode, so a pinned session ran with full
     *     multilingual detection switched on — the setting looked inert. The
     *     natively-api relay already scoped this to auto-only; this path did not.
     *
     *   • `language_hints_strict` is sent alongside the hint because that is
     *     Soniox's documented way to restrict recognition
     *     (https://soniox.com/docs/stt/concepts/language-restrictions).
     *
     *     MEASURED 2026-08-24, and it is NOT a guarantee: streaming Spanish and
     *     German fixtures against stt-rt-v5 while pinning `['en']` returned the
     *     full Spanish/German transcript, byte-identical with and without the
     *     strict flag. The flag is accepted (no error, no session kill) and has
     *     no observable effect on the real-time model. It is kept because it
     *     costs nothing and is the forward-compatible spelling — NOT because
     *     the pin is enforced (re-measured on stt-rt-v6 2026-11-12: still inert). On stt-rt-v5/v6 a pinned language biases accuracy;
     *     it does not restrict recognition. The relay's other providers
     *     (Chirp2 languageCodes, ElevenLabs language_code, Deepgram pinned
     *     mode) DO restrict.
     *
     *     A single hint still covers accents — there is no en-US/en-GB split
     *     to lose.
     */
    private buildConfigFrame(): Record<string, unknown> {
        // No api_key: the key is in the upgrade header (sonioxAuthHeaders).
        const config: Record<string, unknown> = {
            model: SONIOX_RT_MODEL,
            audio_format: 'pcm_s16le',
            sample_rate: this.sampleRate,
            num_channels: this.numChannels,
            enable_endpoint_detection: true,
            ...SONIOX_ENDPOINT_TUNING,
        };

        // Each token then carries a `speaker` label.
        if (this.diarize) config.enable_speaker_diarization = true;

        // The user's name, so STT stops spelling it a new way each time (sttContextTerms.ts).
        const terms = getSttContextTerms();
        if (terms.length) config.context = { terms };

        if (this.languageCode) {
            config.language_hints = [this.languageCode];
            config.language_hints_strict = true;
        } else {
            // Auto-detect: identify per-token languages so mid-conversation
            // switches are followed rather than forced into one model.
            config.enable_language_identification = true;
        }

        return config;
    }

    /**
     * Debounced restart: collapses rapid setSampleRate / setRecognitionLanguage
     * calls into a single stop()+start() sequence ~250ms later. Without this,
     * the previous sync stop()+start() pattern allowed two WebSocket
     * handshakes to be in flight simultaneously (device route changes can
     * emit both new sample rate AND new language in the same JS tick), and
     * one would lose with code 1006 → reconnect storm.
     *
     * Buffer preservation: chunks that arrive between the synchronous stop()
     * (which sets isActive=false and clears the buffer) and the start() are
     * silently dropped by write()'s `if (!this.isActive) return`. We capture
     * the live buffer BEFORE stop() and re-prepend it on start so trailing
     * audio survives the restart.
     */
    private scheduleRestart(): void {
        if (this.pendingRestartTimer) {
            clearTimeout(this.pendingRestartTimer);
        }
        this.pendingRestartTimer = setTimeout(() => {
            this.pendingRestartTimer = null;
            if (!this.isActive) return;  // a real stop() ran in the window — abort the restart
            const savedBuffer = [...this.buffer];
            this.reopen.restart(() => { this.stop(); this.start(); });
            if (savedBuffer.length > 0) {
                this.buffer = [...savedBuffer, ...this.buffer];
            }
        }, 250);
    }

    /** No-op — no Google credentials needed */
    public setCredentials(_path: string): void { }

    /**
     * No-op for keywords — Soniox uses structured context instead.
     * Context is set via the initial config message.
     */
    public setKeywords(_keywords: string[]): void { }

    // =========================================================================
    // Lifecycle
    // =========================================================================

    public start(): void {
        if (this.isActive) return;
        // Cancel any leftover debounced restart from a prior session — it
        // would otherwise fire ~250ms into the new session and trigger a
        // gratuitous stop+start cycle. stop() also clears this via
        // clearTimers(), but the user can call start() without a prior
        // stop() in edge cases (recovery flow), so be defensive here too.
        if (this.pendingRestartTimer) {
            clearTimeout(this.pendingRestartTimer);
            this.pendingRestartTimer = null;
        }
        this.isActive = true;        // Set immediately so write() buffers audio during WS handshake
        this.shouldReconnect = true;
        this.reconnectAttempts = 0;
        this.reconnectExhaustedAt = null;
        this.reopen.clear();
        this.connect();
    }

    public stop(): void {
        this.shouldReconnect = false;
        this.silenceTail.cancel();
        this.reconnectExhaustedAt = null; // state hygiene: no stale exhaustion marker across stop
        this.clearTimers();
        this.door.leave();

        if (this.ws) {
            try {
                // Send empty string to signal end-of-audio
                if (this.ws.readyState === WebSocket.OPEN) {
                    this.ws.send('');
                }
            } catch {
                // Ignore send errors during shutdown
            }
            this.ws.close();
            this.ws = null;
        }

        this.isActive = false;
        this.isConnecting = false;
        this.configSent = false;
        this.buffer = [];
        console.log('[SonioxStreaming] Stopped');
    }

    // =========================================================================
    // Audio Data
    // =========================================================================

    public write(chunk: Buffer): void {
        if (!this.isActive) return;
        this.silenceTail.observe(chunk);
        this.sendAudio(chunk);
    }

    private sendAudio(chunk: Buffer): void {
        if (!this.isActive) return;

        if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.configSent) {
            this.buffer.push(chunk);
            if (this.buffer.length > 500) this.buffer.shift(); // Cap buffer size

            if (!this.isConnecting && this.shouldReconnect && !this.reconnectTimer) {
                console.log('[SonioxStreaming] WS not ready. Lazy connecting on new audio...');
                this.connect();
            } else if (shouldReviveExhaustedReconnect({
                isActive: this.isActive,
                shouldReconnect: this.shouldReconnect,
                isConnecting: this.isConnecting,
                hasSocket: this.ws !== null,
                exhaustedAt: this.reconnectExhaustedAt,
                now: Date.now(),
                cooldownMs: DEFAULT_REVIVE_COOLDOWN_MS,
            })) {
                // Reconnect was exhausted during a silent/hidden stretch, but
                // audio is flowing again — grant one fresh reconnect budget
                // instead of staying dead for the rest of the meeting.
                console.warn('[SonioxStreaming] Reviving exhausted reconnect on resumed audio.');
                this.reconnectAttempts = 0;
                this.shouldReconnect = true;
                this.reconnectExhaustedAt = null;
                this.connect();
            }
            return;
        }

        this.ws.send(chunk);
        this.lastAudioSentAt = Date.now();
    }

    public finalize(): void {
        if (!this.isActive || !this.ws || !this.configSent) return;

        if (this.ws.readyState === WebSocket.OPEN) {
            try {
                this.ws.send(JSON.stringify({ type: 'finalize' }));
                console.log('[SonioxStreaming] Sent manual finalize message');
            } catch (err) {
                console.error('[SonioxStreaming] Failed to send finalize:', err);
            }
        }
    }

    // =========================================================================
    // WebSocket Connection
    // =========================================================================

    private connect(): void {
        if (this.isConnecting) return;
        this.isConnecting = true;
        this.door.watch();
        
        console.log(`[SonioxStreaming] Connecting (rate=${this.sampleRate}, ch=${this.numChannels})...`);

        this.configSent = false;
        this.openedAt = 0;
        // Soniox numbers voices afresh on every connection: this one's lines
        // carry its own window number, even ones that arrive after it closes.
        const voiceEpoch = nextVoiceEpoch();
        // streamingStttWsOptions: forces IPv4-only DNS lookup (sidesteps Node's
        // macOS dual-stack ENOTFOUND on IPv4-only CNAME chains) and caps the
        // TLS+upgrade handshake at 15s. See dnsHelpers.ts.
        this.ws = new WebSocket(SONIOX_WEBSOCKET_URL, streamingStttWsOptions({ headers: sonioxAuthHeaders(this.apiKey) }) as any);

        // F-203: identity guard. stop() does not detach listeners and
        // scheduleRestart()/setSampleRate()/setRecognitionLanguage() do a
        // synchronous stop()+start(), so the OLD socket's async 'close' would
        // otherwise run against the NEW session: null out the live `this.ws`
        // (write() can no longer reach it), clear the new keepalive, and — on
        // a normal 1000 close — set isActive=false, which silently drops every
        // subsequent chunk with no 'error' emitted and no banner (total silent
        // death until a manual Stop/Start). Mirrors NativelyProSTT's
        // documented `guard(ws === this.ws)` pattern.
        const ws = this.ws;

        this.ws.on('open', () => {
            if (ws !== this.ws) return; // F-203 stale-socket guard
            // Guard: stop() may have been called while the WS handshake was in flight.
            // shouldReconnect is set to false by stop() before ws is nulled, so it's a
            // reliable signal that we should abort here without crashing.
            this.door.leave();
            if (!this.shouldReconnect || !this.isActive) {
                this.ws?.close();
                this.ws = null;
                this.isConnecting = false;
                return;
            }

            // Not a fresh ladder yet: Soniox opens the socket first and refuses
            // the session after (429, 5xx). See resetLadderIfItWorked().
            this.openedAt = Date.now();
            this.reconnectExhaustedAt = null; // healthy again — clear the exhaustion marker
            this.lastAudioSentAt = 0;
            this.lastServerErrorCode = null;
            console.log('[SonioxStreaming] Connected, sending config...');

            // Send initial configuration as first message
            const config: any = this.buildConfigFrame();

            try {
                // Use ?. (not !) — stop() could theoretically null this.ws between the
                // guard above and this send, though the event loop makes it unlikely.
                this.ws?.send(JSON.stringify(config));
                this.configSent = true;
                this.isConnecting = false;
                console.log('[SonioxStreaming] Config sent');
                // Session ready for audio: main maps it to awaiting-audio, which
                // clears "Transcription Reconnecting" after a reconnect (2026-11-09).
                try { this.emit('connected', this.reopen.opened()); } catch { /* listeners never break the socket */ }

                // Flush buffer after config is sent
                while (this.buffer.length > 0) {
                    const chunk = this.buffer.shift();
                    if (chunk && this.ws?.readyState === WebSocket.OPEN) {
                        this.ws.send(chunk);
                    }
                }
            } catch (err) {
                console.error('[SonioxStreaming] Failed to send config:', err);
                this.isConnecting = false;
            }

            // Start keep-alive pings
            this.startKeepAlive();
        });

        this.ws.on('message', (data: WebSocket.Data) => {
            try {
                const msg = JSON.parse(data.toString());

                // Error from server
                if (msg.error_code) {
                    if (ws === this.ws) this.lastServerErrorCode = Number(msg.error_code) || null;
                    if (ws === this.ws && this.lastServerErrorCode === 408) this.reopen.ending('idle');
                    console.error(`[SonioxStreaming] Server error: ${msg.error_code} - ${msg.error_message}`);
                    this.emit('error', sonioxServerError(msg.error_code, msg.error_message));
                    return;
                }

                // Parse tokens from response
                const tokens = msg.tokens;
                if (!tokens || !Array.isArray(tokens) || tokens.length === 0) return;

                let currentFinalText = '';
                let nonFinalText = '';
                let endpointSeen = false;
                const finalTokens: Array<{ text: string; speaker?: unknown }> = [];

                for (const token of tokens) {
                    if (!token.text) continue;

                    if (token.text === '<fin>') {
                        console.log('[SonioxStreaming] Received <fin> manual finalization marker');
                        continue;
                    }

                    if (token.text === '<end>') {
                        console.log('[SonioxStreaming] Received <end> endpoint detection marker');
                        // Auto Answer V3 endpoint normalization (additive). NOT
                        // emitted here: live-verified (2026-08-24) that <end>
                        // arrives as the LAST token of the SAME message as the
                        // utterance's final tokens, and an endpoint emitted
                        // before those finals is wiped by the consumer's
                        // new-evidence reset. Deferred below the transcript emits.
                        endpointSeen = true;
                        continue;
                    }

                    if (token.is_final) {
                        currentFinalText += token.text;
                        finalTokens.push(token);
                    } else {
                        nonFinalText += token.text;
                    }
                }

                // 1. Emit final tokens immediately. With voice labels on, one
                //    final per run of one voice, so two people in one message
                //    stay two lines; without them, exactly the old single final.
                if (currentFinalText) {
                    const runs = this.diarize ? runsByVoice(finalTokens, (t) => t.text, (t) => t.speaker) : [];
                    if (runs.length > 0) {
                        for (const run of runs) {
                            this.emit('transcript', {
                                text: run.text,
                                isFinal: true,
                                confidence: 1.0,
                                ...(run.speakerId ? { speakerId: run.speakerId, voiceEpoch } : {}),
                            });
                        }
                    } else {
                        this.emit('transcript', {
                            text: currentFinalText,
                            isFinal: true,
                            confidence: 1.0,
                        });
                    }
                }

                // 2. Emit non-final tokens as interim (live preview)
                if (nonFinalText) {
                    this.emit('transcript', {
                        text: nonFinalText,
                        isFinal: false,
                        confidence: 1.0,
                    });
                }

                // 3. Endpoint AFTER the finals it closes (see the note above).
                if (endpointSeen) {
                    try { this.emit('endpoint', { type: 'utterance_end' }); } catch { /* never break parsing */ }
                }

                // Session finished
                if (msg.finished) {
                    console.log('[SonioxStreaming] Session finished');
                    // We don't stop entirely, just clear WS so it can lazily reconnect on next audio
                    if (ws !== this.ws) return; // F-203: don't clear a newer session's socket
                    this.closeFinishedSession();
                }
            } catch (err) {
                console.error('[SonioxStreaming] Parse error:', err);
            }
        });

        this.ws.on('error', (err: Error) => {
            if (ws !== this.ws) return; // F-203 stale-socket guard
            console.error('[SonioxStreaming] WebSocket error:', err.message);
            this.emit('error', err);
        });

        this.ws.on('close', (code: number, reason: Buffer) => {
            if (ws !== this.ws) return; // F-203 stale-socket guard
            // Null out the ws reference immediately to prevent stale reuse
            this.ws = null;
            this.isConnecting = false;
            this.configSent = false;
            this.clearKeepAlive();
            console.log(`[SonioxStreaming] Closed (code=${code}, reason=${reason.toString()})`);
            this.reopen.lost(code);
            this.resetLadderIfItWorked();

            const action = sonioxCloseAction(this.shouldReconnect, code, this.lastServerErrorCode);
            if (action === 'backoff') {
                this.scheduleReconnect();
            } else if (action === 'lazy') {
                console.warn('[SonioxStreaming] Server closed after an idle timeout (408); reconnecting on next audio.');
            } else {
                // If not reconnecting, mark session as truly inactive
                this.isActive = false;
            }
        });
    }

    // =========================================================================
    // Reconnection
    // =========================================================================

    /**
     * The session ended. Resetting the ladder at 'open' retried a session that
     * was refused each time once a second for the rest of the meeting, and never
     * came to the give-up below (2026-12-24).
     */
    private resetLadderIfItWorked(): void {
        if (this.openedAt && Date.now() - this.openedAt >= SONIOX_HEALTHY_SESSION_MS) this.reconnectAttempts = 0;
    }

    /** The network is back (serverDoor.ts): dial now, not at the end of the wait. */
    private dialNow(): void {
        if (!this.shouldReconnect || this.ws?.readyState === WebSocket.OPEN) return;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        // A dial made while packets vanished would hang on until its own limit.
        // Its handlers ignore a socket that is not this.ws any more.
        const hanging = this.ws;
        this.ws = null;
        hanging?.terminate();
        this.isConnecting = false;
        this.reconnectAttempts = 0;
        this.connect();
    }

    private scheduleReconnect(): void {
        if (!this.shouldReconnect) return;
        this.door.watch();

        // Not while the network is away: that is no reason to give up on Soniox.
        if (this.reconnectAttempts >= RECONNECT_MAX_ATTEMPTS && !this.door.shut) {
            console.error(`[SonioxStreaming] Max reconnect attempts (${RECONNECT_MAX_ATTEMPTS}) reached — giving up`);
            // Latch off the reconnect path so write()'s lazy-connect cannot
            // resurrect the storm on the next audio chunk. Record WHEN we gave
            // up: if genuine audio is still flowing after a cooldown (the user
            // hid the app during a network blip and has now come back), write()
            // grants one fresh reconnect budget instead of staying dead for the
            // rest of the meeting. start() also resets this for a manual restart.
            this.shouldReconnect = false;
            this.reconnectExhaustedAt = Date.now();
            // terminal: main shows "failed" now; a revive on resumed audio
            // that transcribes again flips it back to connected.
            this.emit('error', Object.assign(new Error('SonioxStreamingSTT: max reconnect attempts exceeded'), { terminal: true }));
            return;
        }

        const delay = Math.min(
            RECONNECT_BASE_DELAY_MS * Math.pow(2, this.reconnectAttempts),
            RECONNECT_MAX_DELAY_MS
        );
        this.reconnectAttempts++;

        console.log(`[SonioxStreaming] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts}/${RECONNECT_MAX_ATTEMPTS})...`);

        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (this.shouldReconnect) {
                this.connect();
            }
        }, delay);
    }

    // =========================================================================
    // Keep-alive
    // =========================================================================

    private startKeepAlive(): void {
        this.clearKeepAlive();
        this.keepAliveTimer = setInterval(() => {
            if (this.ws?.readyState === WebSocket.OPEN) {
                try {
                    this.ws.ping();
                    // A WebSocket ping does not count as activity to Soniox: with
                    // no audio frames (a call that is silent at the start, so the
                    // capture emits nothing) the session times out with 408 after
                    // ~20 s. Its own control message keeps it open.
                    // soniox.com/docs/stt/rt/connection-keepalive
                    if (this.configSent && Date.now() - this.lastAudioSentAt >= KEEPALIVE_INTERVAL_MS) {
                        this.ws.send(JSON.stringify({ type: 'keepalive' }));
                    }
                } catch {
                    // Ignore errors
                }
            }
        }, KEEPALIVE_INTERVAL_MS);
    }

    /**
     * Tear down the socket for a session the server reported as FINISHED. We do
     * not stop entirely — the next audio chunk lazily reconnects.
     *
     * CR-07: this used to be written inline as close() + `this.ws = null`, and
     * nulling this.ws makes the socket's own 'close' event fail the F-203
     * identity guard (`ws !== this.ws`), so the close handler returns BEFORE its
     * clearKeepAlive(). That leaked one 5s interval per finished session for the
     * life of the process. Clearing it here is the fix; keeping the sequence in
     * ONE named place is what stops the two teardown paths drifting apart again.
     *
     * isConnecting is deliberately not touched: the 'open' handler has already
     * cleared it by the time a session can finish, so the keep-alive is the only
     * cleanup that early return actually skips.
     */
    private closeFinishedSession(): void {
        if (!this.ws) return;
        this.reopen.because('planned');   // Soniox said it was finished
        this.resetLadderIfItWorked();
        this.ws.close();
        this.clearKeepAlive();
        this.ws = null;
        this.configSent = false;
    }

    private clearKeepAlive(): void {
        if (this.keepAliveTimer) {
            clearInterval(this.keepAliveTimer);
            this.keepAliveTimer = null;
        }
    }

    private clearTimers(): void {
        this.clearKeepAlive();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        // pendingRestartTimer must also be cleared here so a Stop / fatal
        // error / clearTimers-triggering path cannot leave a queued restart
        // that fires into the next session and triggers a wasteful
        // stop()+start() cycle.
        if (this.pendingRestartTimer) {
            clearTimeout(this.pendingRestartTimer);
            this.pendingRestartTimer = null;
        }
    }
}
