import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { safeDetachAndClose } from './wsSafeTeardown';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { RECOGNITION_LANGUAGES } from '../config/languages';
import { streamingStttWsOptions } from './dnsHelpers';
import { RealtimeSilenceTail } from './realtimeSilenceTail';
import { ELEVENLABS_RT_MODEL } from './sttModelCatalog';
import { SttReopenMark, type SttErrorReopen } from './sttReopen';
import { ServerDoor } from './serverDoor';

const ELEVENLABS_WS_URL = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime';
// Cap reconnect attempts so a flapping network can't drive an indefinite WS
// open-loop against ElevenLabs (storm risk + per-key rate-limit risk). After
// the cap, emit 'error' so the orchestrator can surface a UI prompt; a
// user-triggered restart via stop()/start() resets the counter to 0.
const RECONNECT_MAX_ATTEMPTS = 10;

// COMMIT STRATEGY (2026-09-23). The realtime API's default is `manual`: a
// transcript only becomes `committed_transcript` when the client commits,
// and "even if you do not commit manually, the model automatically commits
// after approximately 36 seconds of accumulated audio" (elevenlabs.io/docs,
// "Transcripts and commit strategies"). This client never committed, so every
// final — the thing SessionTracker stores and Auto Answer judges — arrived
// once per ~36 s of audio. natively-api's own ElevenLabs relay has always sent
// commit_strategy=vad; the BYOK client did not.
//
// 0.8 s of silence ends a segment: long enough not to cut a question at a
// breath, short enough to finalize promptly (range 0.3–3.0, their example 1.5).
export const ELEVENLABS_VAD_SILENCE_SECS = 0.8;
// Real-time silence after the local VAD's speech end, so that 0.8 s is wall
// time rather than ~5× it at the native keepalive cadence:
// hangover (>= 500) + 600 = 1100 ms. See realtimeSilenceTail.ts.
export const ELEVENLABS_SILENCE_TAIL_MS = 600;
// 100 ms per message at 16 kHz — the low end of the 0.1–1 s chunk range the
// docs recommend ("smaller chunks result in lower latency"). It was 250 ms,
// which held every partial back by up to a quarter second, and during the
// keepalive cadence took ~1.25 s to fill.
export const ELEVENLABS_SEND_THRESHOLD_SAMPLES = 1600;

/**
 * A server message that carries an error (auth_error, quota_exceeded,
 * insufficient_funds, ...) as an Error, with the message type as `code`.
 * The raw message used to be emitted as-is: a string or a plain object with
 * no `.message`, so main's STT error handler threw on `err.message
 * .toLowerCase()`, the throw was swallowed as "Failed to parse message", and
 * an out-of-credit key just went quiet with no "quota" status (user log
 * 2026-11-01, Windows 2.9.2).
 */
export function elevenLabsServerError(msg: any): Error {
    const raw = msg?.error ?? msg?.message ?? msg?.detail;
    const text = typeof raw === 'string' && raw.trim()
        ? raw.trim()
        : (raw && typeof raw === 'object' && typeof raw.message === 'string' ? raw.message : '');
    const code = typeof (msg?.message_type ?? msg?.type) === 'string' ? (msg.message_type ?? msg.type) : 'error';
    const message = text ? `ElevenLabs ${code}: ${text}` : `ElevenLabs ${code}`;
    // Its own limit on a session's length: a new session is the plan, not a fault.
    const reopen: SttErrorReopen | undefined = code === 'session_time_limit_exceeded' ? 'planned' : undefined;
    return Object.assign(new Error(message), { code, terminal: ELEVENLABS_TERMINAL_ERRORS.has(code), ...(reopen ? { reopen } : {}) });
}

/**
 * Server errors no reconnect can fix: the user has to act (key, credit,
 * terms) or the request itself is wrong. Every other documented type
 * (rate_limited, resource_exhausted, session_time_limit_exceeded,
 * transcriber_error, commit_throttled, ...) is followed by a close and a new
 * session works. Per the docs the error message always arrives BEFORE the
 * close (elevenlabs.io realtime STT event reference, "Error handling").
 */
export const ELEVENLABS_TERMINAL_ERRORS: ReadonlySet<string> = new Set([
    'auth_error', 'quota_exceeded', 'unaccepted_terms', 'invalid_request',
]);

/**
 * A session that lasted this long was healthy, so the server closing it
 * (idle, time limit, throttling) resets the reconnect backoff. Shorter ones
 * count as failed attempts, so a server that accepts and closes at once
 * backs off and gives up instead of reconnecting on every audio chunk.
 */
export const ELEVENLABS_HEALTHY_SESSION_MS = 5000;

/** How long an open connection may take to say "session_started" before it is given up and tried again. */
export const ELEVENLABS_SESSION_START_MS = 10_000;

/**
 * What a socket close means. 'stop': stopped on purpose, by a terminal error,
 * or out of reconnects. 'reconnect': a dropped or short-lived socket, retried
 * with backoff. 'lazy': the server ended a healthy session with a normal close
 * (idle, session time limit, throttling): stay active and reconnect on the
 * next audio. 'lazy' used to be 'stop', which dropped every later chunk and
 * left the channel silent for the rest of the meeting.
 */
export function elevenLabsCloseAction(shouldReconnect: boolean, code: number, livedMs: number): 'stop' | 'reconnect' | 'lazy' {
    if (!shouldReconnect) return 'stop';
    if (code !== 1000 || livedMs < ELEVENLABS_HEALTHY_SESSION_MS) return 'reconnect';
    return 'lazy';
}

/** What a server error message means: see ELEVENLABS_TERMINAL_ERRORS. */
export function elevenLabsServerErrorAction(msgType: string): 'idle' | 'terminal' | 'retry' {
    if (msgType === 'insufficient_audio_activity') return 'idle';
    return ELEVENLABS_TERMINAL_ERRORS.has(msgType) ? 'terminal' : 'retry';
}

export class ElevenLabsStreamingSTT extends EventEmitter {
    private apiKey: string;
    private ws: WebSocket | null = null;
    private isActive = false;
    private shouldReconnect = false;
    private reconnectAttempts = 0;
    private reconnectTimer: NodeJS.Timeout | null = null;
    /** When the current session started (0: none). reconnectAttempts resets by it, in the close handler. See ELEVENLABS_HEALTHY_SESSION_MS. */
    private sessionOpenedAt = 0;
    /** Runs from the open connection to its "session_started". */
    private sessionStartTimer: NodeJS.Timeout | null = null;
    /** Why the next session opens, for the diagnostics (sttReopen.ts). */
    private readonly reopen = new SttReopenMark();
    private readonly door = new ServerDoor(() => ELEVENLABS_WS_URL, () => this.dialNow());
    private inputSampleRate = 48000; // what the mic/system audio captures at
    private targetSampleRate = 16000; // what ElevenLabs Scribe realtime requires
    
    private buffer: Buffer[] = [];
    private isConnecting = false;
    private isSessionReady = false;
    private languageCode = 'en'; // Default to English
    
    private debugWriteStream: fs.WriteStream | null = null;
    
    // Chunk buffering properties (100ms @ 16k — see ELEVENLABS_SEND_THRESHOLD_SAMPLES)
    private pcmAccumulator: Int16Array[] = [];
    private pcmAccumulatorLen = 0;
    private readonly SEND_THRESHOLD_SAMPLES = ELEVENLABS_SEND_THRESHOLD_SAMPLES;
    private readonly silenceTail = new RealtimeSilenceTail({
        tailMs: ELEVENLABS_SILENCE_TAIL_MS,
        format: () => ({ sampleRate: this.inputSampleRate, channels: 1 }),
        sink: (pcm) => this.sendAudio(pcm),
    });
    // With include_timestamps the server can report one commit as both
    // committed_transcript and committed_transcript_with_timestamps; emit it once.
    // The two land back to back, so a short window — a speaker who genuinely
    // repeats a phrase ("Yes." ... "Yes.") a moment later is not swallowed.
    private lastCommittedText = '';
    private lastCommittedAt = 0;
    
    private debugMessageCount = 0;

    constructor(apiKey: string) {
        super();
        this.apiKey = apiKey;
        
        // Open a debug file only in development to avoid disk fill-up in production
        if (process.env.NODE_ENV === 'development') {
            try {
                const debugPath = path.join(os.homedir(), 'elevenlabs_debug.raw');
                this.debugWriteStream = fs.createWriteStream(debugPath);
                console.log(`[ElevenLabsStreaming] Audio debug stream opened at: ${debugPath}`);
            } catch (e) {
                console.error('[ElevenLabsStreaming] Failed to open debug stream:', e);
            }
        }
    }

    public setSampleRate(rate: number): void {
        this.inputSampleRate = rate;
        console.log(`[ElevenLabsStreaming] Input sample rate set to ${rate}Hz`);
        // We always downsample to 16000Hz for ElevenLabs
    }

    /** No-op - channel count is expected to be mono by ElevenLabs Scribe */
    public setAudioChannelCount(_count: number): void {}

    /** Recognition language - maps Natively key to ISO-639-1 for ElevenLabs, or 'auto' to omit code */
    public setRecognitionLanguage(key: string): void {
        const newCode = key === 'auto' ? '' : (RECOGNITION_LANGUAGES[key]?.iso639 ?? this.languageCode);
        if (this.languageCode !== newCode) {
            console.log(`[ElevenLabsStreaming] Language changed: ${this.languageCode || '(auto)'} -> ${newCode || '(auto)'}`);
            this.languageCode = newCode;
            if (this.isActive) {
                console.log('[ElevenLabsStreaming] Restarting session to apply new language...');
                this.reopen.restart(() => { this.stop(); this.start(); });
            }
        }
    }

    /** No-op - credentials passed via API key */
    public setCredentials(_path: string): void {}

    public start(): void {
        if (this.isActive) return;
        if (this.isConnecting) return; // Already mid-connect (prevents double-connect race)
        this.isActive = true;          // Set immediately so write() buffers audio during WS handshake
        this.shouldReconnect = true;
        this.reconnectAttempts = 0;
        this.reopen.clear();
        this.connect();
    }

    public stop(): void {
        this.shouldReconnect = false;
        this.silenceTail.cancel();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.clearSessionStartTimer();
        this.door.leave();
        if (this.ws) {
            // safeDetachAndClose (F-201): setRecognitionLanguage does
            // stop()+start(), so this runs mid-handshake — a CONNECTING
            // socket's abort error must not escape listener-less.
            safeDetachAndClose(this.ws);
            this.ws = null;
        }
        this.isActive = false;
        this.isConnecting = false;
        this.isSessionReady = false;
        this.buffer = [];
        this.pcmAccumulator = [];
        this.pcmAccumulatorLen = 0;
        if (this.debugWriteStream) {
            this.debugWriteStream.end();
            this.debugWriteStream = null;
        }
        console.log('[ElevenLabsStreaming] Stopped');
    }

    /**
     * "Answer now": flush what is pending so the server has every sample now.
     *
     * Deliberately NO `commit: true`. Measured live (2026-09-23): a commit with
     * under 0.3 s of uncommitted audio is answered with `commit_throttled` —
     * "You need at least 0.3s of uncommitted audio before committing" — AND the
     * server CLOSES the socket (1000, reason commit_throttled). The VAD commit
     * is invisible until its transcript arrives, so the client cannot know
     * whether 0.3 s is still uncommitted when the button is pressed (the usual
     * case is right after the VAD already committed). The VAD commit
     * (commit_strategy=vad, 0.8 s, kept real-time by the silence tail) lands
     * ~1.2-1.4 s after speech end on its own — measured — so a manual commit
     * would buy a few hundred ms at the price of a dead session.
     */
    public finalize(): void {
        if (!this.isActive || !this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isSessionReady) return;
        if (this.pcmAccumulatorLen === 0) return;

        const combined = new Int16Array(this.pcmAccumulatorLen);
        let offset = 0;
        for (const arr of this.pcmAccumulator) {
            combined.set(arr, offset);
            offset += arr.length;
        }
        this.pcmAccumulator = [];
        this.pcmAccumulatorLen = 0;
        try {
            this.ws.send(JSON.stringify(this.audioMessage(
                Buffer.from(combined.buffer, combined.byteOffset, combined.byteLength).toString('base64'),
                false,
            )));
            console.log('[ElevenLabsStreaming] Finalize — flushed pending accumulator');
        } catch (err) {
            console.error('[ElevenLabsStreaming] Finalize flush failed:', err);
        }
    }

    /** Local VAD: the speaker stopped. Keep the server VAD's clock real-time. */
    public notifySpeechEnded(): void {
        if (!this.isActive) return;
        this.silenceTail.start();
    }

    /**
     * input_audio_chunk as the API reference declares it: `commit` and
     * `sample_rate` are REQUIRED fields there. They used to be omitted, which
     * the server tolerated; sending them costs nothing and stops depending on
     * that leniency.
     */
    private audioMessage(audioBase64: string, commit: boolean): Record<string, unknown> {
        return {
            message_type: 'input_audio_chunk',
            audio_base_64: audioBase64,
            commit,
            sample_rate: this.targetSampleRate,
        };
    }

    private emitCommitted(text: string): void {
        const now = Date.now();
        if (text === this.lastCommittedText && now - this.lastCommittedAt < 1500) return;
        this.lastCommittedText = text;
        this.lastCommittedAt = now;
        this.emit('transcript', { text, isFinal: true, confidence: 1.0 });
    }

    /**
     * Write raw PCM audio data.
     * ElevenLabs WebSocket expects "input_audio_chunk" in base64 16-bit PCM.
     * Note: Input from Natively DSP is 32-bit Float PCM (F32).
     */
    public write(chunk: Buffer): void {
        if (!this.isActive) return;
        this.silenceTail.observe(chunk);
        this.sendAudio(chunk);
    }

    private sendAudio(chunk: Buffer): void {
        if (!this.isActive) return;

        if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isSessionReady) {
            this.buffer.push(chunk);
            if (this.buffer.length > 500) {
                this.buffer.shift(); // Cap buffer size
                console.warn('[ElevenLabsStreaming] Buffer full — oldest audio chunk dropped.');
            }

            // Only when there is no socket at all: one that is connecting, starting
            // its session or closing has its own next step.
            if (!this.ws && !this.isConnecting && this.shouldReconnect && !this.reconnectTimer) {
                console.log('[ElevenLabsStreaming] WS not ready. Lazy connecting on new audio...');
                this.connect();
            }
            return;
        }

        // Snapshot ws reference before async operations to guard against concurrent close
        const ws = this.ws;

        try {
            // The input buffer from the native module is ALREADY 16-bit PCM (Int16LE).
            // Do NOT read it as Float32.
            const inputS16 = new Int16Array(chunk.buffer, chunk.byteOffset, chunk.byteLength / 2);
            
            let outputS16: Int16Array;

            if (this.inputSampleRate === this.targetSampleRate) {
                // No downsampling needed
                outputS16 = inputS16;
            } else {
                // Downsample from inputSampleRate (e.g. 48000) to 16000Hz
                const downsampleFactor = this.inputSampleRate / this.targetSampleRate;
                const outputLength = Math.floor(inputS16.length / downsampleFactor);
                outputS16 = new Int16Array(outputLength);

                for (let i = 0; i < outputLength; i++) {
                    // Simple decimation (take every Nth sample)
                    outputS16[i] = inputS16[Math.floor(i * downsampleFactor)];
                }
            }

            // Write to debug file
            if (this.debugWriteStream) {
                // Use full slice args to avoid copying the whole backing ArrayBuffer
                this.debugWriteStream.write(Buffer.from(outputS16.buffer, outputS16.byteOffset, outputS16.byteLength));
            }

            // Accumulate
            this.pcmAccumulator.push(outputS16);
            this.pcmAccumulatorLen += outputS16.length;

            if (this.pcmAccumulatorLen >= this.SEND_THRESHOLD_SAMPLES) {
                // Combine
                const combined = new Int16Array(this.pcmAccumulatorLen);
                let offset = 0;
                for (const arr of this.pcmAccumulator) {
                    combined.set(arr, offset);
                    offset += arr.length;
                }

                // Reset
                this.pcmAccumulator = [];
                this.pcmAccumulatorLen = 0;

                const base64 = Buffer.from(combined.buffer, combined.byteOffset, combined.byteLength).toString('base64');
                // input_audio_chunk shape: see audioMessage()
                // Use the snapshot captured earlier to avoid null-dereference from concurrent close
                if (ws && ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify(this.audioMessage(base64, false)));
                }
            }
        } catch (err) {
            console.warn('[ElevenLabsStreaming] write failed:', err);
        }
    }

    private connect(): void {
        if (this.isConnecting) return;
        this.isConnecting = true;
        this.isSessionReady = false;
        this.door.watch();
        
        console.log(`[ElevenLabsStreaming] Connecting`, { hasApiKey: Boolean(this.apiKey) });

        // raw WebSocket URL with parameters
        let url = `${ELEVENLABS_WS_URL}?model_id=${ELEVENLABS_RT_MODEL}&include_timestamps=true&sample_rate=${this.targetSampleRate}`
            + `&commit_strategy=vad&vad_silence_threshold_secs=${ELEVENLABS_VAD_SILENCE_SECS}`;
        
        // Always enable language detection metadata; only pin to a specific code when one is set
        if (this.languageCode) {
            url += `&language_code=${this.languageCode}`;
        }
        url += `&include_language_detection=true`;
        
        console.log(`[ElevenLabsStreaming] Connecting with URL: ${url.replace(this.apiKey, '***')}`);

        // streamingStttWsOptions: IPv4-only DNS + 15s handshake cap (dnsHelpers.ts).
        const ws = new WebSocket(url, streamingStttWsOptions({
            headers: {
                'xi-api-key': this.apiKey,
            },
        }) as any);
        this.ws = ws;

        // Every handler below ignores a socket that is no longer the current one.
        ws.on('open', () => {
            if (ws !== this.ws) return;
            // Guard: stop() calls removeAllListeners() before closing, so this handler
            // normally won't fire after stop(). But if there's a narrow race, bail out.
            if (!this.isActive || !this.shouldReconnect) {
                ws.close();
                this.ws = null;
                this.isConnecting = false;
                return;
            }
            // Still connecting until the server says "session_started". This used
            // to end here: the next audio chunk (20 ms later) opened a second
            // connection, the first one's "session_started" then handed the
            // waiting audio to the second, which was not open yet and put it back
            // into the same list, without end. The whole app stood still for good
            // when that message took more than a chunk to arrive (2026-12-25).
            this.sessionStartTimer = setTimeout(() => ws.terminate(), ELEVENLABS_SESSION_START_MS);
            this.door.leave();
            console.log('[ElevenLabsStreaming] Connected');

            // Note: ElevenLabs requires waiting for 'session_started' before sending audio.
            // Buffer flush happens in the 'session_started' message handler below.
        });

        ws.on('message', (data: WebSocket.RawData) => {
            if (ws !== this.ws) return;
            try {
                const rawStr = data.toString();
                const msg = JSON.parse(rawStr);

                // Note: The websocket API might use "type" or "message_type"
                const msgType = msg.type || msg.message_type;
                if (this.debugMessageCount < 10) {
                    // Never the message itself: it holds what was said, and people send this log to support.
                    console.log(`[ElevenLabsStreaming] Message ${this.debugMessageCount}: ${msgType}, ${rawStr.length} characters`);
                    this.debugMessageCount++;
                }

                switch (msgType) {
                    case 'session_started':
                        console.log('[ElevenLabsStreaming] Session started:', msg.config);
                        this.clearSessionStartTimer();
                        this.isConnecting = false;
                        this.isSessionReady = true;
                        this.sessionOpenedAt = Date.now();

                        // Flush buffered audio now that session is strictly ready
                        for (const chunk of this.buffer.splice(0)) this.sendAudio(chunk);
                        // Session ready for audio: main maps it to awaiting-audio, which
                        // clears "Transcription Reconnecting" after a reconnect (2026-11-09).
                        try { this.emit('connected', this.reopen.opened()); } catch { /* listeners never break the socket */ }
                        break;

                    case 'partial_transcript':
                        if (msg.text) {
                            this.emit('transcript', { 
                                text: msg.text, 
                                isFinal: false, 
                                confidence: 1.0 
                            });
                        }
                        break;

                    case 'committed_transcript':
                    case 'committed_transcript_with_timestamps':
                        if (msg.text) this.emitCommitted(msg.text);
                        break;

                    default:
                        if (msg.error) {
                            this.handleServerError(msg, msgType);
                        } else {
                            console.log('[ElevenLabsStreaming] Received message:', msgType, Object.keys(msg));
                        }
                }
            } catch (err) {
                console.error('[ElevenLabsStreaming] Failed to parse message:', err);
            }
        });

        ws.on('close', (code, reason) => {
            if (ws !== this.ws) return;
            this.clearSessionStartTimer();
            // Null out the ws reference immediately to prevent stale reuse
            this.ws = null;
            this.isConnecting = false;
            this.isSessionReady = false;
            console.log(`[ElevenLabsStreaming] Closed: code=${code} reason=${reason}`);
            const livedMs = this.sessionOpenedAt ? Date.now() - this.sessionOpenedAt : 0;
            this.sessionOpenedAt = 0;
            if (livedMs >= ELEVENLABS_HEALTHY_SESSION_MS) this.reconnectAttempts = 0;
            this.reopen.lost(code);
            const action = elevenLabsCloseAction(this.shouldReconnect, code, livedMs);
            if (action === 'stop') this.isActive = false;
            else if (action === 'reconnect') this.scheduleReconnect();
            // 'lazy': stay active; write() reconnects on the next audio.
        });

        ws.on('error', (err) => {
            if (ws !== this.ws) return;
            console.error('[ElevenLabsStreaming] WS error:', err);
            this.emit('error', err);
        });
    }

    private clearSessionStartTimer(): void {
        if (this.sessionStartTimer) clearTimeout(this.sessionStartTimer);
        this.sessionStartTimer = null;
    }

    /** A server message carrying `error`. Terminal types stop reconnecting. */
    private handleServerError(msg: any, msgType: string): void {
        const action = elevenLabsServerErrorAction(msgType);
        if (action === 'idle') {
            // Nothing to hear yet (quiet call, no system audio). Not a fault the
            // user should see as "reconnecting": the close that follows keeps
            // the provider active and the next audio opens a new session.
            console.log('[ElevenLabsStreaming] Server closed an idle session; reconnecting on the next audio.');
            this.reopen.ending('idle');
            return;
        }
        console.error('[ElevenLabsStreaming] Server error:', msgType, msg.error);
        if (msgType === 'session_time_limit_exceeded') this.reopen.ending('planned');
        if (action === 'terminal') {
            // Retrying cannot help and would spend credits / spam the server.
            // Clear any queued reconnect (write()'s lazy-connect or a prior
            // close-handler enqueue) so nothing reconnects after the latch.
            this.shouldReconnect = false;
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }
            this.ws?.close();
        }
        this.emit('error', elevenLabsServerError(msg));
    }

    /** The network is back (serverDoor.ts): dial now, not at the end of the wait. */
    private dialNow(): void {
        if (!this.shouldReconnect || this.ws?.readyState === WebSocket.OPEN) return;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        // A dial made while packets vanished would hang on until its own limit.
        if (this.ws) safeDetachAndClose(this.ws);
        this.ws = null;
        this.isConnecting = false;
        this.reconnectAttempts = 0;
        this.connect();
    }

    private scheduleReconnect(): void {
        if (!this.shouldReconnect) return;
        this.door.watch();

        // Not while the network is away: that is no reason to give up on ElevenLabs.
        if (this.reconnectAttempts >= RECONNECT_MAX_ATTEMPTS && !this.door.shut) {
            console.error(`[ElevenLabsStreaming] Max reconnect attempts (${RECONNECT_MAX_ATTEMPTS}) reached — giving up`);
            // Latch off the reconnect path so write()'s lazy-connect (line 154)
            // cannot resurrect the storm on the next audio chunk. start() resets
            // shouldReconnect=true so a user-triggered restart still works.
            // Mirrors the auth_error pattern at line ~317.
            this.shouldReconnect = false;
            this.emit('error', new Error('ElevenLabsStreamingSTT: max reconnect attempts exceeded'));
            return;
        }

        const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 30000);
        this.reconnectAttempts++;

        console.log(`[ElevenLabsStreaming] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts}/${RECONNECT_MAX_ATTEMPTS})...`);
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (this.shouldReconnect) {
                this.connect();
            }
        }, delay);
    }
}
