/** Direct Qwen ASR Realtime WebSocket provider for Beijing DashScope keys. */
import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { RECOGNITION_LANGUAGES } from '../config/languages';
import { RealtimeSilenceTail } from './realtimeSilenceTail';
import { SttReopenMark, type SttErrorReopen } from './sttReopen';
import { ServerDoor } from './serverDoor';

const URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime';
const OUTPUT_RATE = 16_000;
/** Audio kept while no session is open, as much as the other providers keep: 2 s did not cover one reconnect (1 s of waiting, then the handshakes). */
const MAX_BUFFER_MS = 10_000;
const RECONNECT_COOLDOWN_MS = 30_000;
const SUPPORTED_LANGUAGES = new Set([
    'zh', 'yue', 'en', 'ja', 'de', 'ko', 'ru', 'fr', 'pt', 'ar', 'it', 'es',
    'hi', 'id', 'th', 'tr', 'uk', 'vi', 'cs', 'da', 'fil', 'fi', 'is', 'ms',
    'no', 'pl', 'sv',
]);

/**
 * DashScope error codes that are a verdict on the key or the account:
 * InvalidApiKey, Arrearage (account in arrears / out of credit), AccessDenied
 * (and AccessDenied.Unpurchased, Model.AccessDenied). Retrying cannot help.
 */
const QWEN_TERMINAL_ERROR = /invalidapikey|invalid_api_key|arrearage|accessdenied|unpurchased|insufficient_quota/i;

/**
 * A realtime `error` event as an Error. The DashScope code used to be dropped
 * (only the message was passed on), so an empty account looped through retries
 * and 30 s cooldowns for the whole meeting under "reconnecting".
 */
export function qwenEventError(error: { code?: string; type?: string; message?: string } | undefined): Error {
    const code = String(error?.code || error?.type || '').trim();
    const text = String(error?.message || '').trim() || 'Qwen ASR rejected the request';
    const terminal = QWEN_TERMINAL_ERROR.test(code);
    // An event on an open connection: if Qwen closes it after this, the close says so.
    const reopen: SttErrorReopen = 'none';
    return Object.assign(new Error(code ? `Qwen ASR ${code}: ${text}` : text), {
        ...(code ? { code } : {}),
        terminal,
        reopen,
    });
}

interface QwenEvent {
    type: string;
    text?: string;
    stash?: string;
    transcript?: string;
    error?: { code?: string; type?: string; message?: string };
}

export class QwenRealtimeSTT extends EventEmitter {
    private socket: WebSocket | null = null;
    private active = false;
    private ready = false;
    /** The open session was told its settings (they go out once). */
    private configured = false;
    /** Counts meetings: a session of an earlier one has nothing to say in this one (see stop()). */
    private session = 0;
    private inputRate = 16_000;
    private channels = 1;
    private language: string | undefined;
    private queued: Buffer[] = [];
    private queuedBytes = 0;
    private reconnectAttempts = 0;
    private readyAt = 0;
    private reconnectTimer: NodeJS.Timeout | null = null;
    private sequence = 0;
    private terminalFailure = false;
    /** Why the next session opens, for the diagnostics (sttReopen.ts). */
    private readonly reopen = new SttReopenMark();
    private readonly door = new ServerDoor(() => URL, () => this.dialNow());

    private readonly silenceTail = new RealtimeSilenceTail({
        tailMs: 800,
        format: () => ({ sampleRate: this.inputRate, channels: this.channels }),
        sink: (pcm) => this.sendAudio(pcm),
    });

    constructor(private readonly apiKey: string) { super(); }

    setSampleRate(rate: number): void {
        if (Number.isFinite(rate) && rate > 0) this.inputRate = rate;
    }

    setAudioChannelCount(count: number): void {
        if (Number.isInteger(count) && count > 0) this.channels = count;
    }

    setRecognitionLanguage(key: string): void {
        const iso = RECOGNITION_LANGUAGES[key]?.iso639?.split('-')[0];
        const language = key === 'auto' || !iso || !SUPPORTED_LANGUAGES.has(iso)
            ? undefined : iso;
        if (language === this.language) return;
        this.language = language;
        // An open session kept the old language for the rest of the meeting
        // (2026-12-24). A new one takes the audio from here on; the old one
        // still says what it heard.
        const old = this.socket;
        if (!this.active || !old || !this.configured) return;
        this.socket = null;
        this.reopen.because('planned');
        this.connect();
        this.finish(old);
    }

    setCredentials(_path: string): void { /* API key is held in memory. */ }

    start(): void {
        if (this.active) return;
        this.active = true;
        this.terminalFailure = false;
        this.reconnectAttempts = 0;
        this.readyAt = 0;
        this.reopen.clear();
        this.connect();
    }

    stop(): void {
        if (!this.active) return;
        this.active = false;
        this.ready = false;
        this.silenceTail.cancel();
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.door.leave();
        this.queued = [];
        this.queuedBytes = 0;
        const ws = this.socket;
        this.socket = null;
        // The last final still comes. main reconnects a channel with stop() and
        // start() in one go, and there it belongs to the meeting; after a stop
        // that lasts it would land in the next one.
        queueMicrotask(() => { if (!this.active) this.session++; });
        if (ws) this.finish(ws);
    }

    /** Ends a session that is not `this.socket` any more. */
    private finish(ws: WebSocket): void {
        if (ws.readyState !== WebSocket.OPEN) {
            ws.terminate();
            return;
        }
        // A direct close discards Qwen's in-progress final transcript.
        const timeout = setTimeout(() => ws.terminate(), 2_000);
        timeout.unref?.();
        ws.on('message', (raw) => {
            try {
                if ((JSON.parse(raw.toString()) as QwenEvent).type === 'session.finished') {
                    clearTimeout(timeout);
                    ws.close();
                }
            } catch { /* The normal message listener reports protocol errors. */ }
        });
        try {
            ws.send(JSON.stringify({ event_id: this.eventId(), type: 'session.finish' }));
        } catch {
            clearTimeout(timeout);
            ws.terminate();
        }
    }

    write(chunk: Buffer): void {
        if (!this.active || chunk.length < 2) return;
        this.silenceTail.observe(chunk);
        this.sendAudio(chunk);
    }

    notifySpeechEnded(): void {
        if (this.active) this.silenceTail.start();
    }

    finalize(): void { this.notifySpeechEnded(); }

    private eventId(): string {
        return `natively_qwen_${Date.now()}_${++this.sequence}`;
    }

    private connect(): void {
        if (!this.active || this.socket || this.terminalFailure) return;
        const ws = new WebSocket(URL, {
            headers: { Authorization: `Bearer ${this.apiKey}` },
            handshakeTimeout: 10_000,
        });
        this.socket = ws;
        this.ready = false;
        this.configured = false;
        const session = this.session;
        this.door.watch();
        ws.on('open', () => { if (this.socket === ws) this.door.leave(); });

        // terminate() below raises a second, generic error for the same refusal;
        // reported, it would turn main's 'failed' back into 'reconnecting'.
        let refused = false;
        ws.on('unexpected-response', (_request, response) => {
            refused = true;
            const status = response.statusCode ?? 0;
            // 402: payment required, as final as a refused key.
            const keyRefused = status === 401 || status === 402 || status === 403;
            if (keyRefused) this.terminalFailure = true;
            if (this.active && this.socket === ws) {
                // main.ts shows `${status} ${statusText}`; "authentication" makes a
                // 403 terminal too, in main and in sttFailover's isTerminalSttError.
                const message = status === 402
                    ? 'Qwen ASR account is out of credit (insufficient_funds)'
                    : keyRefused
                        ? `Qwen ASR authentication failed (HTTP ${status})`
                        : `Qwen ASR returned HTTP ${status}`;
                this.emit('error', Object.assign(new Error(message), {
                    response: { status, statusText: response.statusMessage ?? '' },
                }));
            }
            ws.terminate();
        });

        ws.on('message', (raw) => {
            let event: QwenEvent;
            try { event = JSON.parse(raw.toString()) as QwenEvent; }
            catch { return; }

            if (event.type === 'session.created') {
                const settings: Record<string, unknown> = {
                    input_audio_format: 'pcm',
                    sample_rate: OUTPUT_RATE,
                    turn_detection: {
                        type: 'server_vad', threshold: 0.0, silence_duration_ms: 400,
                    },
                };
                if (this.language) settings.input_audio_transcription = { language: this.language };
                ws.send(JSON.stringify({ event_id: this.eventId(), type: 'session.update', session: settings }));
                if (this.socket === ws) this.configured = true;
            } else if (event.type === 'session.updated') {
                if (this.socket !== ws || !this.active) return;
                this.ready = true;
                this.readyAt = Date.now();
                const pending = this.queued;
                this.queued = [];
                this.queuedBytes = 0;
                for (const chunk of pending) this.appendAudio(ws, chunk);
                // Session ready for audio: main maps it to awaiting-audio, which
                // clears "Transcription Reconnecting" after a reconnect (2026-11-09).
                try { this.emit('connected', this.reopen.opened()); } catch { /* listeners never break the socket */ }
            } else if (event.type === 'conversation.item.input_audio_transcription.text') {
                if (this.socket !== ws || !this.active) return;
                const text = `${event.text ?? ''}${event.stash ?? ''}`.trim();
                if (text) this.emit('transcript', { text, isFinal: false, confidence: 1 });
            } else if (event.type === 'conversation.item.input_audio_transcription.completed') {
                const text = event.transcript?.trim();
                if (text && session === this.session) this.emit('transcript', { text, isFinal: true, confidence: 1 });
            } else if (event.type === 'input_audio_buffer.speech_stopped') {
                if (this.active && this.socket === ws) this.emit('endpoint', { type: 'speech_final', confidence: 1 });
            } else if (event.type === 'error') {
                if (this.active && this.socket === ws) {
                    const err = qwenEventError(event.error);
                    if ((err as any).terminal) {
                        // No reconnect, no cooldown revive: the close handler
                        // returns on terminalFailure, so main's "failed" stays.
                        this.terminalFailure = true;
                        try { ws.close(); } catch { /* already closing */ }
                    }
                    this.emit('error', err);
                }
            }
        });

        ws.on('error', (error) => {
            if (this.active && this.socket === ws && !refused) this.emit('error', error);
        });

        ws.on('close', (code) => {
            if (this.socket !== ws) return;
            this.reopen.lost(code);
            this.socket = null;
            this.ready = false;
            if (!this.active || this.terminalFailure) return;
            if (this.readyAt && Date.now() - this.readyAt > 30_000) {
                this.reconnectAttempts = 0;
            }
            this.readyAt = 0;
            this.door.watch();
            if (++this.reconnectAttempts > 5) {
                this.reconnectTimer = setTimeout(() => {
                    this.reconnectTimer = null;
                    this.reconnectAttempts = 0;
                    this.connect();
                }, RECONNECT_COOLDOWN_MS);
                this.emit('error', new Error('Qwen ASR connection failed after retries'));
                return;
            }
            const delay = Math.min(1_000 * 2 ** (this.reconnectAttempts - 1), 10_000);
            this.reconnectTimer = setTimeout(() => {
                this.reconnectTimer = null;
                this.connect();
            }, delay);
        });
    }

    /** The network is back (serverDoor.ts): dial now, not at the end of the wait. */
    private dialNow(): void {
        if (!this.active || this.terminalFailure || this.socket?.readyState === WebSocket.OPEN) return;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        // A dial made while packets vanished would hang on until its own limit.
        // Its handlers ignore a socket that is not this.socket any more.
        const hanging = this.socket;
        this.socket = null;
        hanging?.terminate();
        this.reconnectAttempts = 0;
        this.connect();
    }

    private sendAudio(chunk: Buffer): void {
        if (!this.active) return;
        const ws = this.socket;
        if (!this.ready || !ws || ws.readyState !== WebSocket.OPEN) {
            this.queued.push(Buffer.from(chunk));
            this.queuedBytes += chunk.length;
            const maxBytes = this.inputRate * this.channels * 2 * MAX_BUFFER_MS / 1_000;
            while (this.queuedBytes > maxBytes && this.queued.length) {
                this.queuedBytes -= this.queued.shift()!.length;
            }
            return;
        }
        this.appendAudio(ws, chunk);
    }

    private appendAudio(ws: WebSocket, chunk: Buffer): void {
        if (ws.readyState !== WebSocket.OPEN) return;
        const frames = Math.floor(chunk.length / (2 * this.channels));
        const outFrames = Math.floor(frames * OUTPUT_RATE / this.inputRate);
        if (outFrames < 1) return;
        const pcm = Buffer.allocUnsafe(outFrames * 2);
        for (let i = 0; i < outFrames; i++) {
            const position = i * this.inputRate / OUTPUT_RATE;
            const first = Math.min(Math.floor(position), frames - 1);
            const second = Math.min(first + 1, frames - 1);
            const fraction = position - first;
            let a = 0; let b = 0;
            for (let c = 0; c < this.channels; c++) {
                a += chunk.readInt16LE((first * this.channels + c) * 2);
                b += chunk.readInt16LE((second * this.channels + c) * 2);
            }
            pcm.writeInt16LE(Math.round((a + (b - a) * fraction) / this.channels), i * 2);
        }
        ws.send(JSON.stringify({
            event_id: this.eventId(), type: 'input_audio_buffer.append', audio: pcm.toString('base64'),
        }));
    }
}
