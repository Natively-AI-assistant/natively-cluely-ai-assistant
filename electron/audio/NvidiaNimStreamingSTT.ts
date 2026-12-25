import { EventEmitter } from 'events';
import { RECOGNITION_LANGUAGES } from '../config/languages';
import { createNvcfStreamingRecognize, NVCF_GRPC_TARGET } from './rivaProto';
import { RealtimeSilenceTail } from './realtimeSilenceTail';
import { SttReopenMark } from './sttReopen';
import { ServerDoor } from './serverDoor';
import {
  DEFAULT_NVIDIA_NIM_STT_MODEL,
  NVIDIA_NIM_STT_MODEL_CONFIG,
  isNvidiaNimSttModel,
} from './nvidiaNimSttModels';

export {
  DEFAULT_NVIDIA_NIM_STT_MODEL,
  NVIDIA_NIM_STT_MODELS,
  NVIDIA_NIM_STT_MODEL_CONFIG,
  isNvidiaNimSttModel,
} from './nvidiaNimSttModels';
export type { NvidiaNimSttModel } from './nvidiaNimSttModels';

// Same ladder as DeepgramStreamingSTT / SonioxStreamingSTT so a flapping
// network cannot drive an indefinite reconnect storm.
const RECONNECT_BASE_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 30000;
const RECONNECT_MAX_ATTEMPTS = 10;
/**
 * A stream that lived this long before ending cleanly was working (Riva's
 * idle end), so its end resets the backoff. The counter used to reset only on
 * transcript data, so ten idle ends across a quiet stretch gave up for good.
 */
export const NVIDIA_NIM_HEALTHY_STREAM_MS = 5000;

/**
 * gRPC statuses that are a verdict on the key or the function, not the
 * network: 16 UNAUTHENTICATED, 7 PERMISSION_DENIED. Retrying cannot help.
 */
const NVIDIA_NIM_TERMINAL_GRPC_CODES = new Set([7, 16]);

/** A stream error as an Error main can act on (terminal for the codes above). */
export function nvidiaNimStreamError(error: unknown): Error {
  const err = error instanceof Error ? error : new Error(String((error as any)?.message ?? error ?? 'NVIDIA NIM stream error'));
  const code = (err as any).code;
  if (typeof code === 'number' && NVIDIA_NIM_TERMINAL_GRPC_CODES.has(code)) (err as any).terminal = true;
  return err;
}
// Audio buffered while no stream is up. 16 kHz mono 16-bit is ~32 KB/s, so this
// is ~5s of speech. A gRPC stream that dies mid-meeting used to leave `active`
// true with no stream and no reconnect, so every subsequent write() appended
// here forever (~115 MB/hour) and none of it was ever sent.
const MAX_BUFFERED_BYTES = 160 * 1024;
// Real-time silence after the local VAD's speech end. No endpointing_config is
// sent, so Riva endpoints on its own default silence window — counted in audio
// time, which the native keepalive (20 ms per 100 ms) stretches ~5×.
// hangover (>= 500) + 700 = 1200 ms of real silence. See realtimeSilenceTail.ts.
export const NVIDIA_NIM_SILENCE_TAIL_MS = 700;

/** NVIDIA-hosted Riva/NIM low-latency streaming ASR. */
export class NvidiaNimStreamingSTT extends EventEmitter {
  private apiKey: string;
  private model: string;
  /** User-pinned recognition language; null means "let the model decide". */
  private language: string | null = null;
  private sampleRate = 16000;
  private channels = 1;
  private active = false;
  private stream: any = null;
  private buffer: Buffer[] = [];
  private bufferedBytes = 0;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  // Bumped on every connect(). Handlers capture their own generation so a dead
  // stream's late 'error'/'end' cannot null out its replacement.
  private generation = 0;
  /** Counts meetings: a stream of an earlier one has nothing to say in this one (see stop()). */
  private session = 0;
  /** Why the next stream opens, for the diagnostics (sttReopen.ts). */
  private readonly reopen = new SttReopenMark();
  private readonly door = new ServerDoor(() => `https://${NVCF_GRPC_TARGET}`, () => this.dialNow());

  /**
   * The gRPC stream factory, injectable so the response handling — notably the
   * endpoint emission below — can be exercised without a network, an API key
   * or audio. Production always uses the real Riva factory; only tests pass
   * their own (the same pattern as the injected Clock elsewhere).
   */
  private readonly streamFactory: typeof createNvcfStreamingRecognize;
  private readonly silenceTail = new RealtimeSilenceTail({
    tailMs: NVIDIA_NIM_SILENCE_TAIL_MS,
    format: () => ({ sampleRate: this.sampleRate, channels: this.channels }),
    sink: (pcm) => this.sendAudio(pcm),
  });

  constructor(
    apiKey: string,
    model = DEFAULT_NVIDIA_NIM_STT_MODEL,
    streamFactory: typeof createNvcfStreamingRecognize = createNvcfStreamingRecognize,
  ) {
    super();
    this.apiKey = apiKey;
    this.model = isNvidiaNimSttModel(model) ? model : DEFAULT_NVIDIA_NIM_STT_MODEL;
    this.streamFactory = streamFactory;
  }

  setSampleRate(rate: number) {
    if (rate === this.sampleRate) return;
    this.sampleRate = rate;
    this.rotate();
  }
  setAudioChannelCount(count: number) { this.channels = count; }
  setCredentials(_path: string) {}
  setRecognitionLanguage(key: string) {
    const before = this.resolveLanguageCode();
    this.language = this.languageFor(key);
    if (this.resolveLanguageCode() !== before) this.rotate();
  }
  private languageFor(key: string): string | null {
    // 'auto' falls back to the model's own default, which for the multilingual
    // profiles is Riva's 'multi' auto-detect code — NOT an empty string, which
    // Riva rejects (language_code is documented Required).
    if (key === 'auto') return null;
    return RECOGNITION_LANGUAGES[key]?.bcp47 || RECOGNITION_LANGUAGES[key]?.iso639 || this.language;
  }

  /** The language_code actually sent; never empty. */
  private resolveLanguageCode(): string {
    const cfg = NVIDIA_NIM_STT_MODEL_CONFIG[this.model];
    if (!cfg) return this.language || 'en-US';
    // A single-locale deployment (the per-language Parakeet CTC builds) only
    // recognises its own language. Forwarding the user's recognition-language
    // pin there is not honouring a preference, it is sending zh-TW audio config
    // to a Spanish model — so the model's own locale wins.
    if (cfg.singleLocale) return cfg.languageCode;
    return this.language || cfg.languageCode || 'en-US';
  }
  start() {
    if (this.active) return;
    this.active = true;
    this.reconnectAttempts = 0;
    this.reopen.clear();
    this.connect();
  }
  stop() {
    this.active = false;
    this.silenceTail.cancel();
    this.clearReconnectTimer();
    this.door.leave();
    this.dropBuffer();
    try { this.stream?.end(); } catch {}
    this.stream = null;
    // end() still brings the last final. main reconnects a channel with stop()
    // and start() in one go, and there it belongs to the meeting; after a stop
    // that lasts it would land in the next one.
    queueMicrotask(() => { if (!this.active) this.session++; });
  }

  /**
   * Flush the pending utterance without ending the session.
   *
   * The renderer calls this on every "Answer Now" to mean "transcribe what I
   * just said". Riva has NO flush control — StreamingRecognize is one long
   * call, and half-closing it is the only way to make the server release a
   * final it is still holding.
   *
   * Riva DOES endpoint on its own for completed utterances; live logs show
   * finals arriving mid-meeting with no press. What it will not do is release
   * the utterance still in flight at the moment the user asks for an answer,
   * and that trailing fragment is usually the question itself. Measured on one
   * press: a 14-char final had already landed from normal endpointing, and the
   * 39-char remainder — the actual question — only arrived once this closed the
   * call. Replacing end() with a no-op therefore did not merely delay finals,
   * it lost the one that mattered.
   *
   * So: ROTATE rather than close. End the current call (the server flushes its
   * final, which still reaches the listener — the 'data' handler emits
   * transcripts regardless of generation) and open a replacement immediately so
   * audio after the press keeps flowing.
   *
   * connect() runs BEFORE dying.end() on purpose: it bumps `generation`, so the
   * dying stream's 'end'/'error' handlers see a stale generation and return
   * early. That is what keeps this rotation from looking like a dropped stream —
   * no backoff, no error, and no "STT reconnecting" in the overlay, which is
   * exactly what the previous end()-without-replacement caused.
   *
   * stop() still ends the stream outright; that one really is end of session.
   */
  finalize() { this.rotate(); }

  /**
   * As described above. Also when the language or the sample rate changes: a
   * call gets its config once, so an open one kept the old language for the
   * rest of the meeting (2026-12-24). Without an open call there is nothing to
   * do: the next connect() reads the new values.
   */
  private rotate() {
    if (!this.active) return;
    const dying = this.stream;
    if (!dying) return;
    this.stream = null;      // no further writes reach the call being closed
    this.reopen.because('planned');
    this.connect();          // new stream first, so `dying`'s handlers go stale
    try { dying.end(); } catch { /* already gone; the replacement is live */ }
  }

  /** Local VAD: the speaker stopped. Keep Riva's endpointer clock real-time. */
  notifySpeechEnded() {
    if (!this.active) return;
    this.silenceTail.start();
  }

  write(chunk: Buffer) {
    if (!this.active) return;
    this.silenceTail.observe(chunk);
    this.sendAudio(chunk);
  }

  private sendAudio(chunk: Buffer) {
    if (!this.active) return;
    if (!this.stream) {
      // No stream right now (pre-connect, or a reconnect in flight). Keep the
      // most RECENT audio and drop the oldest: replaying a long stale backlog
      // at a realtime endpoint is worse than losing it.
      this.buffer.push(chunk);
      this.bufferedBytes += chunk.length;
      while (this.bufferedBytes > MAX_BUFFERED_BYTES && this.buffer.length > 1) {
        this.bufferedBytes -= this.buffer.shift()!.length;
      }
      return;
    }
    try {
      this.stream.write({ audioContent: chunk });
    } catch (e) {
      // The stream died between the null check above and this write — the peer
      // half-closed, or a teardown raced us. That is a transport hiccup the
      // reconnect ladder already handles, so drop the dead stream and let it
      // rebuild rather than raising an STT error the user cannot act on.
      console.warn('[NvidiaNimSTT] write failed, dropping stream for reconnect:', (e as Error)?.message);
      this.stream = null;
      this.reopen.because('closed');
      if (this.active) this.scheduleReconnect();
    }
  }

  private dropBuffer() { this.buffer = []; this.bufferedBytes = 0; }

  private clearReconnectTimer() {
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
  }

  /** The network is back (serverDoor.ts): open a stream now, not at the end of the wait. */
  private dialNow() {
    // One that is still connecting holds the audio written into it and goes on by itself.
    if (!this.active || this.stream) return;
    this.clearReconnectTimer();
    this.reconnectAttempts = 0;
    this.connect();
  }

  /**
   * A gRPC stream that ends or errors mid-meeting is normal (idle timeouts,
   * network blips). Without this the class stayed `active` with a null stream
   * forever: transcription was silently dead for the rest of the session and
   * the audio buffer grew without bound.
   */
  private scheduleReconnect() {
    if (!this.active || this.reconnectTimer) return;
    this.door.watch();
    // Clear anything left over from an earlier gap. Audio written DURING this
    // gap still buffers (bounded to MAX_BUFFERED_BYTES) and is flushed on
    // reconnect, so a short blip costs latency rather than the user's words.
    this.dropBuffer();
    // Not while the network is away: that is no reason to give up on NVIDIA.
    if (this.reconnectAttempts >= RECONNECT_MAX_ATTEMPTS && !this.door.shut) {
      console.error('[NvidiaNimSTT] Max reconnect attempts reached — giving up');
      // terminal: this class never retries again, so main must show "failed"
      // rather than the "reconnecting" its one earlier error left up.
      this.emit('error', Object.assign(new Error('NvidiaNimStreamingSTT: max reconnect attempts exceeded'), { terminal: true }));
      return;
    }
    const delay = Math.min(RECONNECT_BASE_DELAY_MS * Math.pow(2, this.reconnectAttempts), RECONNECT_MAX_DELAY_MS);
    this.reconnectAttempts++;
    console.log(`[NvidiaNimSTT] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts}/${RECONNECT_MAX_ATTEMPTS})...`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.active) this.connect();
    }, delay);
  }

  private connect() {
    const gen = ++this.generation;
    const session = this.session;
    const startedAt = Date.now();
    try {
      const cfg = NVIDIA_NIM_STT_MODEL_CONFIG[this.model];
      this.stream = this.streamFactory(this.apiKey, cfg.functionId);
      let announced = false;
      this.stream.on('data', (response: any) => {
        if (session !== this.session) return;
        // A response proves the session works; clear the backoff so a later
        // blip starts from 1s again instead of inheriting this session's count.
        if (gen === this.generation) { this.reconnectAttempts = 0; this.door.leave(); }
        // A gRPC stream has no "open": its first response is the proof. Main
        // maps it to awaiting-audio, which clears "Transcription Reconnecting"
        // after a reconnect (2026-11-09). Once per stream.
        if (gen === this.generation && !announced) {
          announced = true;
          try { this.emit('connected', this.reopen.opened()); } catch { /* listeners never break the stream */ }
        }
        for (const result of response?.results || []) {
          const alt = result?.alternatives?.[0];
          if (alt?.transcript) this.emit('transcript', { text: alt.transcript, isFinal: !!result.isFinal, confidence: alt.confidence || 1 });
          // Riva marks the end of an utterance with is_final. Auto Answer
          // treats that as a provider ENDPOINT and confirms the speaker
          // stopped in ENDPOINT_CONFIRM_MS instead of waiting the full
          // stability window (2026-08-25: without this, every Nemotron
          // stoppage paid the whole ~900 ms). Additive: consumers that do
          // not listen for 'endpoint' are unaffected.
          if (result?.isFinal) this.emit('endpoint', { type: 'speech_final' });
        }
      });
      this.stream.on('error', (error: Error) => {
        if (gen !== this.generation) return;
        this.stream = null;
        this.reopen.because('closed');
        if (!this.active) return;
        const err = nvidiaNimStreamError(error);
        if ((err as any).terminal) {
          // Bad key or no access to this model: stop here instead of ten
          // reconnects of "reconnecting". start() re-arms it.
          console.error(`[NvidiaNimSTT] ${err.message} — not reconnecting`);
          this.active = false;
          this.clearReconnectTimer();
          this.dropBuffer();
          this.emit('error', err);
          return;
        }
        this.emit('error', err);
        this.scheduleReconnect();
      });
      this.stream.on('end', () => {
        if (gen !== this.generation) return;
        this.stream = null;
        if (Date.now() - startedAt >= NVIDIA_NIM_HEALTHY_STREAM_MS) this.reconnectAttempts = 0;
        // An idle end and a limit of NVIDIA's own look the same from here.
        this.reopen.because('unknown');
        if (this.active) this.scheduleReconnect();
      });
      // Field names are camelCase because the proto loads with keepCase:false.
      // An unrecognised key does not throw — it serializes to nothing.
      this.stream.write({ streamingConfig: { config: {
        encoding: 'LINEAR_PCM', sampleRateHertz: this.sampleRate, languageCode: this.resolveLanguageCode(),
        maxAlternatives: 1, enableAutomaticPunctuation: true, verbatimTranscripts: true,
      }, interimResults: true } });
      for (const chunk of this.buffer.splice(0)) this.stream.write({ audioContent: chunk });
      this.bufferedBytes = 0;
    } catch (error) {
      if (gen !== this.generation) return;
      this.stream = null;
      this.emit('error', nvidiaNimStreamError(error));
      this.scheduleReconnect();
    }
  }
}
