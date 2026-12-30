/**
 * Node.js Worker Thread for ASR inference via @huggingface/transformers v3+.
 *
 * Supports two model families:
 *   - Whisper (and Distil-Whisper): batch-architected, 30s windows, slow but
 *     widely supported and multilingual.
 *   - Moonshine: streaming-architected with encoder caching + decoder state
 *     reuse, ~100× lower latency than Whisper Large v3 at comparable WER.
 *     English-only. Models load in 26–60MB quantized.
 *
 * @huggingface/transformers is ESM-only. The electron tsconfig compiles to
 * CommonJS, which means TypeScript rewrites `import()` to `require()`.
 * We bypass this by loading the package through `new Function(...)` so
 * the compiler never sees the import expression and Node.js handles it
 * natively as a true dynamic ESM import at runtime.
 */
import { parentPort as threadPort } from 'worker_threads';
import { announceToHost, endOnUncaughtError, endWorkerAfterFailure, hostPortFor } from '../../utils/workerHostPort';
import { createWhisperTaskQueue } from './whisperTaskQueue';
import { WhisperProgressAggregator } from './whisperProgressAggregator';
import { downloadModelFilesResumable } from './resumableDownload';
import { getBoundedOnnxSessionOptions } from '../../utils/onnxThreadConfig';
// Shared language-capability module (also consumed by ipcHandlers for the
// Settings UI). Replaces two hand-maintained tables that had both drifted:
//  - LANG_MAP was keyed by BCP-47 tags ('en-US') while the host actually
//    sends the app's internal settings key ('english-us' — LocalWhisperSTT
//    forwards CredentialsManager.getSttLanguage() verbatim), so EVERY lookup
//    missed and multilingual Whisper silently ran in auto-detect regardless
//    of the user's language setting. resolveWhisperLanguage() accepts the
//    internal key, plus BCP-47/iso639 tags for compatibility, and covers all
//    30 RECOGNITION_LANGUAGES (the old map covered 13).
//  - ENGLISH_ONLY_MODELS was a hand-typed id list that omitted Parakeet CTC
//    (English-only per NVIDIA's model card). isEnglishOnlyLocalModel() is
//    derived from MODEL_CATALOG's own `multilingual` flag instead.
import { detectedWhisperLanguage, isEnglishOnlyLocalModel, resolveWhisperLanguage, whisperLanguageCode } from './modelLanguageSupport';
import { moonshineMaxNewTokens } from './moonshineTokenBudget';
import { normalizeGain } from './audioResampler';
import { localSttTuningFor } from './localSttTuning';
import { looksLikeLoop, NO_SPEECH_THRESHOLD, noSpeechProbability, noSpeechTokenId, whisperMaxNewTokens } from './whisperSilenceGuard';
import { loadedOnnxFiles, onnxDirFor } from './modelManager';
import { trustSystemCertificates } from '../../utils/systemCertificates';

// Model downloads run on this thread, and the CA list is per thread.
trustSystemCertificates();

// A worker thread or its own utility process (utils/modelWorkerHost.ts): the
// same messages either way. In a utility process the host waits for the hello
// on the last line of this file before it sends anything.
const parentPort = hostPortFor(threadPort, process as { parentPort?: any });
// An uncaught error in a utility process ends it by a kill, not Node's exit,
// whose onnxruntime teardown aborts and leaves a crash dump for a JS error.
endOnUncaughtError(parentPort);

// What was said stays out of this worker's log lines unless asked for
// (NATIVELY_STT_LOG_TEXT=1, for tuning the filters): in a utility process these
// lines are written to natively_debug.log, which users send to support.
const LOG_SPEECH_TEXT = process.env.NATIVELY_STT_LOG_TEXT === '1';
function speechForLog(text: string, max: number): string {
  return LOG_SPEECH_TEXT ? JSON.stringify(text.slice(0, max)) : `(${text.length} chars)`;
}

let pipe: any = null;
let loadedModelId = '';

// ── Dual-channel Nemotron (2026-08-13) ──────────────────────────────────
//
// One worker can now serve TWO channels (mic + system-audio) sharing ONE
// loaded model (one set of 3 ONNX sessions) — see
// electron/audio/whisper/nemotron/sharedWorkerRegistry.ts (main-process
// side) for how two LocalWhisperSTT instances end up pointed at the same
// worker. Worker-side, each channel gets its OWN NemotronEngine instance
// (own pendingBuffer/cacheState/decoderState/lookbackBuffer — exactly the
// per-channel isolation NemotronEngine already provided pre-dual-channel,
// unchanged), keyed by the channelId the host sends on every nemotron-rnnt
// init/transcribe/setLanguage message. Set only when sessionLayout ===
// 'nemotron-rnnt' — mutually exclusive with `pipe` above (one model loaded
// per worker).
let nemotronSharedResources: import('./nemotron/nemotronEngine').NemotronSharedResources | null = null;
const nemotronChannels = new Map<string, import('./nemotron/nemotronEngine').NemotronEngine>();

// Serializes every message that touches ONE channel's NemotronEngine mutable
// state (pendingBuffer/cacheState/decoderState/lookbackBuffer). The worker's
// `parentPort.on('message', async ...)` handler does NOT serialize
// concurrent invocations — a second message can fire while the first is
// still awaiting inside NemotronEngine.pushAudio(). Two overlapping calls for
// the SAME channel can process the same buffered audio twice, corrupting
// that channel's cache state for the rest of the segment. Keyed per
// channelId (not one module-level chain) so channel A's messages can never
// interleave with each other, but channel A's messages no longer wait behind
// channel B's — they're independent conversations sharing only the
// underlying compute, exactly like the two NemotronEngine instances
// themselves. This is the same serialization pattern the original
// single-worker fix (c69c8379) established, now keyed per channel.
const nemotronChains = new Map<string, Promise<void>>();
function getNemotronChain(channelId: string): Promise<void> {
  return nemotronChains.get(channelId) ?? Promise.resolve();
}
function setNemotronChain(channelId: string, p: Promise<void>): void {
  nemotronChains.set(channelId, p);
}

// Per-channel SEGMENT-level token accumulator (2026-08-14 code review,
// CONFIRMED finding). The host's transcript contract — inherited from how
// every other model in this catalog behaves — is that a `partial` carries
// the full segment text SO FAR and the final `result` carries the WHOLE
// segment's text: SessionTracker only commits finals (non-final segments are
// dropped at SessionTracker.addTranscript), so the `result` text IS the
// meeting transcript. Nemotron's delta-dispatch design breaks that contract
// without this accumulator: each streaming message carries only ~560ms of
// NEW audio, so a per-message decode yields only that delta's words — and
// the final message carries only the segment's last sub-560ms tail. Without
// accumulation, a 6-second sentence commits as its last word (or '') and
// the committed transcript, RAG feed, and suggestion triggers lose nearly
// everything, even though the live interim display looked plausible.
//
// Accumulating TOKEN IDS (not text) and decoding the whole sequence in one
// decodeTokens() call also fixes the chunk-boundary word-splitting artifact
// ('jump s', 'la zy'): SentencePiece pieces that straddle a chunk boundary
// only merge into one word when decoded together (see
// ChunkTranscript.tokenIds in nemotronEngine.ts).
//
// Lifecycle: cleared on nemotronReset (segment start), after every final
// `result` (segment closed), and on closeChannel.
const nemotronSegmentTokens = new Map<string, number[]>();

// Serializes the INIT sequence itself, separately from the per-channel
// transcribe/setLanguage chains above. Without this, two `init` messages
// arriving close together (the realistic case — main.ts starts both
// LocalWhisperSTT channels back-to-back at meeting start) could BOTH observe
// `nemotronSharedResources === null` and both run the full download +
// session-creation path concurrently — defeating the entire point of this
// change (one shared set of sessions) and wasting a real download+load. This
// chain guarantees the first init to arrive fully finishes (populating
// nemotronSharedResources) before a second init's body ever runs, so the
// second one reliably takes the fast, no-I/O "reuse shared sessions" path.
let nemotronInitChain: Promise<void> = Promise.resolve();

// Tokenized prompt cache — populated by `setPrompt` messages, reused by
// every subsequent transcribe. Cleared on model swap.
//
// The transcribe message handler must remain serial w.r.t. setPrompt so we
// don't read a half-updated cache; the host-side caller (LocalWhisperSTT)
// posts setPrompt via the same MessagePort which Node guarantees orders
// strictly with transcribe messages. As long as no two transcribe messages
// are in flight concurrently (the streamingTaskInFlight guard ensures this),
// the cache is consistent.
let cachedPromptText = '';
let cachedPromptIds: number[] | null = null;

// Moonshine doesn't have Whisper's prompt_ids mechanism. Detect by model id
// so we silently skip the prompt parameter for Moonshine variants.
const isMoonshineModel = (id: string) => /\/moonshine-/i.test(id);

const PROMPT_TOKEN_CAP = 224; // Whisper's prompt window per generation_whisper.js

async function updatePromptCache(promptText: string): Promise<void> {
  const trimmed = (promptText ?? '').trim();
  if (!trimmed) {
    cachedPromptText = '';
    cachedPromptIds = null;
    return;
  }
  if (trimmed === cachedPromptText && cachedPromptIds !== null) return;
  if (!pipe?.tokenizer) return; // model not yet loaded
  if (isMoonshineModel(loadedModelId)) {
    // Skip tokenization entirely for Moonshine — no prompt mechanism.
    cachedPromptText = trimmed;
    cachedPromptIds = null;
    return;
  }
  try {
    // add_special_tokens=false: Whisper inserts <|startofprev|> itself.
    const encoded = await pipe.tokenizer(trimmed, { add_special_tokens: false });
    const raw = encoded?.input_ids?.tolist?.()?.[0] ?? [];
    // Truncate from the END (keep first 224). Session-static biasing prompts
    // typically front-load the most important vocabulary (attendee names,
    // company/project names, glossary terms), so dropping the tail of less
    // important tokens preserves the user's priority order.
    cachedPromptIds = raw.slice(0, PROMPT_TOKEN_CAP).map((n: bigint | number) => {
      const v = Number(n);
      // Whisper vocab is ~50k tokens — well under 2^53 — but if a future
      // model ships sentinel ids with high bits set, fail loud rather than
      // silently bias on a precision-lost token id.
      if (!Number.isSafeInteger(v)) {
        throw new Error(`Token id ${n} exceeds Number.MAX_SAFE_INTEGER — cannot use as prompt_id`);
      }
      return v;
    });
    cachedPromptText = trimmed;
    // Non-null: assigned unconditionally just above; tsc drops the narrowing of a
    // module-level `let` across the intervening .map() callback.
    if (cachedPromptIds!.length === 0) {
      console.debug('[WhisperWorker] Prompt tokenized to 0 ids — biasing disabled');
    }
  } catch (e: any) {
    console.warn('[WhisperWorker] Prompt tokenization failed:', e.message);
    cachedPromptText = '';
    cachedPromptIds = null;
  }
}

if (!parentPort) throw new Error('whisperWorker must be run as a Worker thread or a utility process');

// Loads @huggingface/transformers via a real dynamic import() at runtime.
// Using new Function prevents TypeScript from rewriting import() → require()
// in the CommonJS output, which would fail because the package is ESM-only.
async function loadTransformers(): Promise<{ pipeline: any; env: any }> {
  return (new Function('return import("@huggingface/transformers")')()) as any;
}

/**
 * Loads (first channel) or joins (every later channel) the shared Nemotron
 * model for one channelId. Never throws — always resolves, posting either a
 * `ready` or an `error` message itself, so nemotronInitChain (its only
 * caller) never sees a rejection from normal failure paths.
 */
async function initNemotronChannel(msg: any, channelId: string): Promise<void> {
  try {
    const { NemotronEngine } = require('./nemotron/nemotronEngine');
    let engine;
    if (nemotronSharedResources) {
      // A later channel joining an already-loaded worker: no I/O, no ONNX
      // session creation — just a fresh per-channel decode-state instance
      // pointed at the sessions the FIRST channel already loaded.
      engine = await NemotronEngine.create(msg.cacheDir, msg.executionProviders ?? ['cpu'], nemotronSharedResources);
    } else {
      const { downloadNemotronFiles } = require('./nemotron/downloadFiles');
      const path = require('path');
      const modelDir = path.join(msg.cacheDir, ...String(msg.modelId).split('/'));
      await downloadNemotronFiles(modelDir, (pct: number) => {
        parentPort!.postMessage({ type: 'progress', modelId: msg.modelId, progress: pct, channelId });
      });
      engine = await NemotronEngine.create(modelDir, msg.executionProviders ?? ['cpu']);
      nemotronSharedResources = engine.getSharedResources();
    }
    nemotronChannels.set(channelId, engine);
    parentPort!.postMessage({ type: 'ready', channelId });
  } catch (e: any) {
    // Must carry the same 'Failed to load model' prefix the transformers.js
    // init path below already uses — LocalWhisperSTT's `msg.type === 'error'`
    // handler only calls emit('error')/runs the corrupt-model purge when the
    // message string-matches that prefix. Without it, a Nemotron init
    // failure (including a truncated download caught by
    // downloadNemotronFiles' integrity check) silently never surfaces: no
    // emit('error'), no purge, workerReady stays false forever with zero
    // user-facing diagnostic.
    parentPort!.postMessage({ type: 'error', channelId, message: `Failed to load model: ${e?.message ?? String(e)}` });
  }
}

// ── Dual-channel Parakeet TDT (2026-09-25) ─────────────────────────────
// Either engine: ONNX Runtime on the CPU (ParakeetTdtEngine) or, on Apple
// Silicon, the Neural Engine helper (AneParakeetEngine). Both are stateless
// per call, so the worker treats them alike.
interface ParakeetChannelEngine {
  transcribe(pcm: Float32Array): Promise<{ text: string }>;
}
let parakeetSharedResources: import('./parakeet/parakeetTdtEngine').ParakeetTdtSharedResources | null = null;
// One helper process per worker, shared by its channels like the ONNX sessions.
let parakeetAneEngine: import('./parakeet/aneBackend').AneParakeetEngine | null = null;
const parakeetChannels = new Map<string, ParakeetChannelEngine>();
const parakeetChains = new Map<string, Promise<void>>();
function getParakeetChain(channelId: string): Promise<void> {
  return parakeetChains.get(channelId) ?? Promise.resolve();
}
function setParakeetChain(channelId: string, p: Promise<void>): void {
  parakeetChains.set(channelId, p);
}
let parakeetInitChain: Promise<void> = Promise.resolve();

async function initParakeetChannel(msg: any, channelId: string): Promise<void> {
  try {
    const path = require('path');
    const modelDir = path.join(msg.cacheDir, ...String(msg.modelId).split('/'));
    const onProgress = (pct: number) => {
      parentPort!.postMessage({ type: 'progress', modelId: msg.modelId, progress: pct, channelId: msg.channelId });
    };
    let engine: ParakeetChannelEngine;
    if (msg.parakeetBackend === 'coreml-ane' && msg.aneHelperPath) {
      if (!parakeetAneEngine) {
        const { AneParakeetEngine, parakeetCoreMlModelForRepo } = require('./parakeet/aneBackend');
        // sourceRepoId is the CoreML repo (see buildWorkerInitMessage); its
        // files live in that repo's own folder, beside the ONNX one.
        const found = parakeetCoreMlModelForRepo(String(msg.sourceRepoId ?? ''));
        if (!found || found.modelId !== msg.modelId) throw new Error(`${msg.modelId} has no Neural Engine build at ${msg.sourceRepoId}`);
        const { downloadParakeetFiles } = require('./parakeet/downloadFiles');
        const coremlDir = path.join(msg.cacheDir, ...String(msg.sourceRepoId).split('/'));
        const model = found.model;
        await downloadParakeetFiles(coremlDir, model.download, onProgress);
        parakeetAneEngine = await AneParakeetEngine.create(msg.aneHelperPath, coremlDir, model.version, {
          // The helper is this worker's engine. If it dies mid-session, end the
          // worker too, so the host's existing crash handling (error event,
          // recovery, reload on the next start) runs instead of every later
          // request failing quietly.
          onUnexpectedExit: (error: Error) => {
            parentPort!.postMessage({ type: 'error', message: `Parakeet Neural Engine helper stopped: ${error.message}` });
            // process.exit(1) in a thread; killed in a utility process, whose own
            // exit aborts in onnxruntime's teardown (utils/workerHostPort.ts).
            endWorkerAfterFailure(parentPort, 1);
          },
        });
      }
      engine = parakeetAneEngine!;
    } else if (parakeetSharedResources) {
      const { ParakeetTdtEngine } = require('./parakeet/parakeetTdtEngine');
      engine = await ParakeetTdtEngine.create(msg.cacheDir, msg.executionProviders ?? ['cpu'], parakeetSharedResources);
    } else {
      const { ParakeetTdtEngine } = require('./parakeet/parakeetTdtEngine');
      const { downloadParakeetTdtFiles } = require('./parakeet/downloadFiles');
      await downloadParakeetTdtFiles(modelDir, onProgress, msg.modelId);
      const onnxEngine = await ParakeetTdtEngine.create(modelDir, msg.executionProviders ?? ['cpu']);
      parakeetSharedResources = onnxEngine.getSharedResources();
      engine = onnxEngine;
    }
    parakeetChannels.set(channelId, engine);
    loadedModelId = msg.modelId;
    parentPort!.postMessage({ type: 'ready', channelId: msg.channelId });
  } catch (e: any) {
    parentPort!.postMessage({ type: 'error', channelId: msg.channelId, message: `Failed to load model: ${e?.message ?? String(e)}` });
  }
}

// ── Cohere Transcribe 2 and Transcribe 2 Nano (2026-12-16) ─────────────
// One loaded model per worker, one engine per channel on it.
//
// By default LocalWhisperSTT gives each channel its own worker, and that
// worker has the one channel 'default'. When the channels share a worker
// (cohere/sharedWorker.ts) both send their own channelId to this one: the
// first init loads the two sessions, the second gets an engine on the same
// sessions and loads nothing. An engine keeps one thing between calls, the
// language it last heard in auto mode (CohereTranscribeEngine.transcribe),
// which is why each channel has its own: the microphone and the call can be
// in different languages.
type CohereEngine = import('./cohere/cohereTranscribeEngine').CohereTranscribeEngine;
const cohereChannels = new Map<string, CohereEngine>();
let cohereSharedResources: import('./cohere/cohereTranscribeEngine').CohereSharedResources | null = null;
let cohereModelDir: string | null = null;
let cohereInitChain: Promise<void> = Promise.resolve();
const COHERE_DEFAULT_CHANNEL = 'default';

/** The engine a message is for. A message that names a channel never gets another channel's engine. */
function cohereEngineFor(msg: any): CohereEngine | undefined {
  return cohereChannels.get(msg?.channelId || COHERE_DEFAULT_CHANNEL);
}

async function initCohere(msg: any): Promise<void> {
  try {
    const modelId = String(msg.modelId);
    if (cohereSharedResources && loadedModelId !== modelId) {
      // The registry keeps one worker per model id, so this is a caller bug.
      throw new Error(`this worker already holds ${loadedModelId} and cannot also load ${modelId}`);
    }
    const { CohereTranscribeEngine } = require('./cohere/cohereTranscribeEngine');
    const channel = msg.channelId || COHERE_DEFAULT_CHANNEL;
    if (!cohereSharedResources) {
      const { downloadCohereFiles } = require('./cohere/downloadFiles');
      // Fetches only what is missing; a complete install returns at once.
      cohereModelDir = await downloadCohereFiles(String(msg.cacheDir), modelId, (pct: number) => {
        parentPort!.postMessage({ type: 'progress', modelId: msg.modelId, progress: pct, channelId: msg.channelId });
      });
      console.log(`[WhisperWorker] Loading ${modelId} | providers=cpu | threads=${getBoundedOnnxSessionOptions('cohere-transcribe').intraOpNumThreads}`);
      const engine: CohereEngine = await CohereTranscribeEngine.create(cohereModelDir, modelId);
      cohereSharedResources = engine.getSharedResources();
      cohereChannels.set(channel, engine);
    } else if (!cohereChannels.has(channel)) {
      cohereChannels.set(channel, await CohereTranscribeEngine.create(cohereModelDir, modelId, cohereSharedResources));
      console.log(`[WhisperWorker] ${modelId}: channel "${channel}" joined the loaded model (${cohereChannels.size} channels)`);
    }
    loadedModelId = msg.modelId;
    parentPort!.postMessage({ type: 'ready', channelId: msg.channelId });
  } catch (e: any) {
    // The same prefix as every other init failure: LocalWhisperSTT only
    // surfaces (and classifies) errors that carry it.
    parentPort!.postMessage({ type: 'error', channelId: msg.channelId, message: `Failed to load model: ${e?.message ?? String(e)}` });
  }
}

async function runCohereTranscribe(msg: any): Promise<void> {
  try {
    const engine = cohereEngineFor(msg);
    if (!engine) {
      // The channel closed while this task waited its turn. Its host has
      // stopped listening; answering keeps the rule that every task is answered.
      throw new Error(`no Cohere Transcribe channel "${msg.channelId || COHERE_DEFAULT_CHANNEL}" in this worker`);
    }
    const { resolveCohereLanguage } = require('./cohere/languages');
    // A language the model was not trained on resolves to undefined. Settings
    // does not offer one and the host has already reported it and gone to
    // auto (LocalWhisperSTT.resolveAndApplyCohereLanguage); auto here too.
    const language = resolveCohereLanguage(msg.language) ?? null;
    const before = engine.autoLanguage;
    const res = await engine.transcribe(msg.audio, language);
    const after = engine.autoLanguage;
    if (after && after !== before) {
      const where = msg.channelId ? `, ${msg.channelId}` : '';
      console.log(`[WhisperWorker] Auto Detect: ${after} (was ${before ?? 'none'}, ${loadedModelId}${where})`);
    }
    parentPort!.postMessage({
      type: msg.streaming ? 'partial' : 'result',
      taskId: msg.taskId,
      channelId: msg.channelId,
      text: res.text,
    });
  } catch (e: any) {
    parentPort!.postMessage({ type: 'error', taskId: msg.taskId, channelId: msg.channelId, message: e?.message ?? String(e) });
  }
}

// ── TinyASR (tinyasr/tinyAsrEngine.ts) ─────────────────────────────────
// One pack per worker, shared by its channels (tinyasr/sharedWorker.ts).
let tinyAsrEngine: import('./tinyasr/tinyAsrEngine').TinyAsrEngine | null = null;
let tinyAsrInitChain: Promise<void> = Promise.resolve();
const TINYASR_DEFAULT_CHANNEL = 'default';

async function initTinyAsr(msg: any): Promise<void> {
  try {
    const modelId = String(msg.modelId);
    if (tinyAsrEngine && loadedModelId !== modelId) {
      // The registry keeps one worker per model id, so this is a caller bug.
      throw new Error(`this worker already holds ${loadedModelId} and cannot also load ${modelId}`);
    }
    if (!tinyAsrEngine) {
      const { TinyAsrEngine } = require('./tinyasr/tinyAsrEngine');
      const { tinyAsrModelDir } = require('./tinyasr/packs');
      const { installTinyAsrFiles } = require('./tinyasr/install');
      const modelDir = tinyAsrModelDir(String(msg.cacheDir), modelId);
      await installTinyAsrFiles(modelDir, modelId, (pct: number) => {
        parentPort!.postMessage({ type: 'progress', modelId, progress: pct, channelId: msg.channelId });
      });
      console.log(`[WhisperWorker] Loading ${modelId} | native cpu | threads=1`);
      tinyAsrEngine = TinyAsrEngine.create(modelDir, modelId);
      loadedModelId = modelId;
    }
    parentPort!.postMessage({ type: 'ready', channelId: msg.channelId });
  } catch (e: any) {
    parentPort!.postMessage({ type: 'error', channelId: msg.channelId, message: `Failed to load model: ${e?.message ?? String(e)}` });
  }
}

async function runTinyAsrTranscribe(msg: any): Promise<void> {
  try {
    const engine = tinyAsrEngine!;
    const { resolveTinyAsrLanguage } = require('./tinyasr/packs');
    const channel = msg.channelId || TINYASR_DEFAULT_CHANNEL;
    // A language outside the pack resolves to undefined. The host has already
    // reported it and gone to auto (LocalWhisperSTT.resolveAndApplyTinyAsrLanguage).
    const language = resolveTinyAsrLanguage(loadedModelId, msg.language) ?? null;
    const before = engine.autoLanguage(channel);
    const startedAt = performance.now();
    // Evening out the volume looks at the whole segment, and would change the
    // sound a streaming pass has already read as the speech gets louder. TinyASR
    // does not need it: at a 30th of full volume it gets as many words right.
    const asItIs = !!msg.streaming && engine.streams;
    const res = engine.transcribe(asItIs ? msg.audio : normalizeGain(msg.audio), language, { partial: !!msg.streaming, channel, from: msg.from });
    // The pass alone, without its wait in the queue: the host spaces its interim
    // passes by it (LocalWhisperSTT.interimPauseMs).
    const passMs = performance.now() - startedAt;
    const after = engine.autoLanguage(channel);
    if (after && after !== before) console.log(`[WhisperWorker] Auto Detect: ${after} (was ${before ?? 'none'}, ${loadedModelId})`);
    parentPort!.postMessage({ type: msg.streaming ? 'partial' : 'result', taskId: msg.taskId, channelId: msg.channelId, text: res.text, passMs, heard: res.heard });
  } catch (e: any) {
    parentPort!.postMessage({ type: 'error', taskId: msg.taskId, channelId: msg.channelId, message: e?.message ?? String(e) });
  }
  // The pass held this thread, so what the host sent meanwhile is still unread.
  // Read it before the queue picks the next task: otherwise it only ever knows
  // of one, and runs every outdated interim pass ahead of the finals.
  await new Promise<void>((resolve) => setImmediate(resolve));
}

parentPort.on('message', async (msg: any) => {
  if (msg.type === 'shutdown') {
    // Cooperative stop — see electron/utils/onnxWorkerShutdown.ts. The host
    // never calls worker.terminate() on this worker: doing that while an ONNX
    // run() or session load is on this thread aborts the whole app. A message
    // is only delivered when this thread is idle, so no native call is in
    // flight here, and process.exit() in a worker thread stops this thread
    // only. Work still queued behind this message is abandoned on purpose —
    // the host has already stopped listening for it.
    // The Neural Engine helper would also exit on its own when this thread's
    // pipes close; disposing it first makes that immediate.
    parakeetAneEngine?.dispose();
    process.exit(0);
  }
  if (msg.type === 'init') {
    if (msg.sessionLayout === 'nemotron-rnnt') {
      const channelId: string | undefined = msg.channelId;
      if (!channelId) {
        // Defensive: every real caller (sharedWorkerRegistry.ts) always sets
        // this. Fail loud rather than silently keying state off `undefined`,
        // which would let a second real channel collide with a malformed one.
        // `channelId: msg.channelId` is included for shape-consistency with
        // every other error this worker posts in the nemotron-rnnt init path
        // (see initNemotronChannel's catch) — it's `undefined` here by
        // definition of this branch, so it does NOT by itself make
        // sharedWorkerRegistry.ts's own listener (which only reacts when
        // `msg.channelId` is truthy) treat this as a rejection; that
        // listener still won't see this message. This case remains
        // unreachable in real production traffic (see above), so it's
        // acceptable for it to surface only via the caller-side promise
        // machinery rather than a registry-side reject.
        parentPort!.postMessage({ type: 'error', channelId: msg.channelId, message: 'Failed to load model: init.channelId is required for sessionLayout "nemotron-rnnt"' });
        return;
      }
      // Chained (not awaited here — the outer message handler doesn't await
      // its own return value either way, matching the existing
      // transcribe/setLanguage chaining convention below) so a second init
      // arriving while the first is still mid-download/mid-session-creation
      // reliably waits for `nemotronSharedResources` to actually be populated
      // before deciding which path to take. See nemotronInitChain's own doc
      // comment above for why this race is real, not hypothetical.
      nemotronInitChain = nemotronInitChain.then(() => initNemotronChannel(msg, channelId)).catch((chainErr) => {
        // Unreachable in practice — initNemotronChannel has its own
        // try/catch and never rethrows — but guards the chain itself so one
        // truly unexpected throw can't permanently wedge every future
        // channel's init behind a rejected promise.
        console.error('[WhisperWorker] nemotron init chain error (should be unreachable):', chainErr);
      });
      return; // do not fall through to the transformers.js pipeline() path below
    }
    if (msg.sessionLayout === 'parakeet-tdt') {
      const channelId: string = msg.channelId || 'default';
      parakeetInitChain = parakeetInitChain.then(() => initParakeetChannel(msg, channelId)).catch((chainErr) => {
        console.error('[WhisperWorker] parakeet init chain error (should be unreachable):', chainErr);
      });
      return;
    }
    if (msg.sessionLayout === 'cohere-transcribe') {
      cohereInitChain = cohereInitChain.then(() => initCohere(msg)).catch((chainErr) => {
        console.error('[WhisperWorker] cohere init chain error (should be unreachable):', chainErr);
      });
      return;
    }
    if (msg.sessionLayout === 'tinyasr') {
      // One at a time: a second channel joins the model the first one loads.
      tinyAsrInitChain = tinyAsrInitChain.then(() => initTinyAsr(msg));
      return;
    }
    // Validate required fields BEFORE entering the try/catch so the error
    // surfaces as a structured `error` postMessage rather than an unhandled
    // worker throw (which would leave the host's workerReady stuck false).
    if (msg.dtype === undefined || msg.dtype === null) {
      parentPort!.postMessage({
        type: 'error',
        message: 'init.dtype is required (use resolveInferenceConfig().dtype)',
      });
      return;
    }
    try {
      const { pipeline, env } = await loadTransformers();

      env.cacheDir = msg.cacheDir;
      env.allowRemoteModels = true;

      // This path runs on the CPU, on every platform, and says so.
      //
      // It used to set `env.backends.onnx.executionProviders` to the host's
      // list (['coreml','cpu'] on Apple Silicon, ['dml','cpu'] on Windows) and
      // log "providers=coreml,cpu". transformers.js 3.x never reads that
      // field: it derives the providers from the pipeline's `device` option,
      // which defaults to 'cpu' under Node, and only fills
      // session_options.executionProviders when it is absent. No `device` was
      // ever passed, so every Whisper, Distil-Whisper and Moonshine session
      // has always been CPU — while the log and the Settings copy claimed the
      // GPU.
      //
      // The dead assignment is removed rather than "fixed" by wiring the
      // accelerator in, because the one measurement there is says not to:
      // Moonshine Base, M4 MacBook Air, 2026-10-14, 2.46 s clip, median of 3 —
      //   cpu          load  533ms   infer 174ms
      //   coreml+cpu   load 1126ms   infer 289ms
      // (the same direction as the Nemotron and Parakeet numbers in
      // inferenceConfig.ts). DirectML has never been measured for these models
      // at all. Turning either on is a change to make with numbers, per model.
      const providers: string[] = ['cpu'];
      // Per-module dtype: required. @huggingface/transformers v3 no longer
      // honors the v2 `quantized: true` flag — must use `dtype` explicitly.
      const dtype: string | Record<string, string> = msg.dtype;
      // Sort entries for deterministic log output across runs.
      const dtypeDesc = typeof dtype === 'string'
        ? dtype
        : 'mixed:' + Object.entries(dtype).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join(',');
      // Whisper and Distil-Whisper get more than one intra-op thread (the host
      // decides, see OnnxWorkload 'whisper-encode'); every other model keeps
      // the shared default.
      const intraOpThreads = Number(msg.intraOpThreads);
      const sessionOptions = Number.isInteger(intraOpThreads) && intraOpThreads > 0
        ? { ...getBoundedOnnxSessionOptions(), intraOpNumThreads: intraOpThreads }
        : getBoundedOnnxSessionOptions();
      // The files may come from a different repo than the id Settings stores
      // (see WhisperModelInfo.repoId). Progress and errors still say modelId.
      const sourceRepoId: string = typeof msg.sourceRepoId === 'string' && msg.sourceRepoId ? msg.sourceRepoId : msg.modelId;

      console.log(`[WhisperWorker] Loading ${msg.modelId}${sourceRepoId !== msg.modelId ? ` from ${sourceRepoId}` : ''} | providers=${providers.join(',')} | dtype=${dtypeDesc} | threads=${sessionOptions.intraOpNumThreads}`);

      // DIAGNOSTICS (2026-06-13): the model files load fine in isolation (raw ORT +
      // transformers, both in system node), yet the live worker can fail with
      // "Protobuf parsing failed". Log the exact runtime view so the failing GUI run
      // prints precisely WHY — cacheDir, resolved file paths + sizes, ORT backend, and
      // the ORT version transformers actually bound. Cheap, init-only (not per-token).
      try {
        const _fs = require('fs');
        const _path = require('path');
        const _modelDir = onnxDirFor(String(msg.cacheDir), String(sourceRepoId));
        const _stat = (p: string) => { try { return _fs.statSync(p).size; } catch { return -1; } };
        // Bytes per file transformers.js will load, -1 when missing.
        const _files = Object.fromEntries(
          loadedOnnxFiles(dtype, msg.useExternalDataFormat, msg.sessionLayout).map(f => [f, _stat(_path.join(_modelDir, f))]),
        );
        let _ortVer = 'unknown';
        try { _ortVer = require('onnxruntime-node/package.json').version; } catch { /* bundled? */ }
        console.log('[WhisperWorker][diag]', JSON.stringify({
          cacheDir: String(msg.cacheDir),
          modelDir: _modelDir,
          modelDirExists: _fs.existsSync(_modelDir),
          files: _files,
          providers, dtype: dtypeDesc,
          sessionOptions,
          ortNodeVersion: _ortVer,
          ortBackend: (env.backends?.onnx ? Object.keys(env.backends.onnx) : []),
          execEnv: { execPath: process.execPath, nodeVer: process.version, modules: process.versions.modules, electron: process.versions.electron || 'n/a' },
        }));
      } catch (diagErr: any) {
        console.log('[WhisperWorker][diag] diagnostics failed (non-fatal):', diagErr?.message);
      }

      // HF Transformers fires progress_callback per *file* (encoder, decoder,
      // tokenizer, config…). The raw `data.progress` is per-file 0..100, which
      // makes a model-level bar bounce around (3 → 2 → 100 → 5 → …) as files
      // start, complete, and new ones enter the stream. The byte-weighted
      // aggregation that turns those per-file events into a smooth model-level
      // percentage lives in whisperProgressAggregator.ts (pure + unit-tested);
      // see that file for the full rationale on why count-averaging produced
      // the old "jumps to ~80% then stalls" bug.
      //
      // expectedBytes = catalog download size, the denominator from byte zero.
      // 0 when unknown / lookup failed → the aggregator falls back to observed
      // file totals. The constructor sanitizes any non-finite/negative value.
      const aggregator = new WhisperProgressAggregator(Number(msg.expectedBytes));
      // External-data format: forwarded only when the catalog declares it (for
      // checkpoints whose config.json omits it, e.g. Whisper Large v3 Turbo).
      // When undefined, transformers falls back to the model's own config —
      // preserving prior behaviour for every self-declaring model. Without this
      // the sibling `*.onnx_data` weight file is never fetched and ORT aborts:
      // "filesystem error: in file_size: ... encoder_model.onnx_data".
      const useExternalDataFormat: boolean | Record<string, boolean> | undefined =
        msg.useExternalDataFormat;
      // Not installed yet: fetch the large files with resume first, so a
      // dropped connection costs the bytes since the drop, not the whole file.
      // pipeline() then finds them in its cache and fetches only the small ones.
      const resumableFiles: string[] = Array.isArray(msg.resumableFiles) ? msg.resumableFiles : [];
      if (resumableFiles.length > 0) {
        let lastPct = -1;
        let lastPostAt = 0;
        await downloadModelFilesResumable({
          cacheDir: msg.cacheDir,
          repo: sourceRepoId,
          files: resumableFiles,
          onProgress: (event) => {
            const { pct } = aggregator.update(event);
            if (pct === null) return;
            // One message per step, not per network chunk; but also one every
            // few seconds while bytes keep arriving, so a meeting waiting on a
            // big model on a slow line (Turbo: ~28 MB per step) sees it moving.
            const now = Date.now();
            if (pct === lastPct && now - lastPostAt < 3000) return;
            lastPct = pct;
            lastPostAt = now;
            parentPort!.postMessage({ type: 'progress', modelId: msg.modelId, progress: pct });
          },
        });
      }
      pipe = await pipeline('automatic-speech-recognition', sourceRepoId, {
        dtype,
        session_options: sessionOptions,
        ...(useExternalDataFormat !== undefined
          ? { use_external_data_format: useExternalDataFormat }
          : {}),
        progress_callback: (data: any) => {
          const { pct } = aggregator.update(data);
          if (pct === null) return;
          parentPort!.postMessage({
            type: 'progress',
            modelId: msg.modelId,
            progress: pct,
          });
        },
      });
      loadedModelId = msg.modelId;
      // New model = stale prompt cache (different tokenizer vocab)
      cachedPromptText = '';
      cachedPromptIds = null;
      autoLanguage = null;

      parentPort!.postMessage({ type: 'ready' });
    } catch (e: any) {
      // Full failure dump (2026-06-13 diag): the error message alone ("Protobuf
      // parsing failed") doesn't say WHICH file or WHY. Log the full error, stack,
      // and any ORT-specific cause so the failing GUI run is self-diagnosing.
      try {
        console.error('[WhisperWorker][diag] MODEL LOAD FAILED:', {
          modelId: msg.modelId,
          message: e?.message,
          name: e?.name,
          code: e?.code,
          cause: e?.cause ? String(e.cause).slice(0, 300) : undefined,
          stackHead: String(e?.stack || '').split('\n').slice(0, 5).join(' | '),
        });
      } catch { /* noop */ }
      parentPort!.postMessage({
        type: 'error',
        message: `Failed to load model: ${e.message}`,
      });
    }
  } else if (msg.type === 'closeChannel') {
    // Dual-channel Nemotron only. Drop this channel's engine + serialization
    // chain from the worker's bookkeeping. Deliberately NOT chained onto
    // nemotronChains — a transcribe already in flight for this channel keeps
    // its own captured `engine` reference (see below) and finishes normally;
    // this just stops the worker from tracking the channel going forward.
    // Whether the underlying worker process itself terminates is a
    // main-side (sharedWorkerRegistry.ts) refcount decision, not this
    // worker's — the shared ONNX sessions and any OTHER live channel are
    // completely unaffected.
    if (msg.channelId) {
      nemotronChannels.delete(msg.channelId);
      nemotronChains.delete(msg.channelId);
      nemotronSegmentTokens.delete(msg.channelId);
      parakeetChannels.delete(msg.channelId);
      parakeetChains.delete(msg.channelId);
      // Cohere Transcribe sharing a worker: the same. The sessions stay for
      // the other channel; a pass of this channel already running finishes.
      cohereChannels.delete(msg.channelId);
      tinyAsrEngine?.forgetChannel(msg.channelId);
    }
    return;
  } else if (msg.type === 'setPrompt') {
    await updatePromptCache(msg.prompt);
  } else if (msg.type === 'setLanguage') {
    // nemotron-rnnt only — silently ignored (no-op) for the transformers.js
    // pipeline() path (and for an unrecognized/absent channelId), same
    // convention as `nemotronReset` on 'transcribe'. langId is already
    // resolved + fail-closed-checked host-side (see
    // LocalWhisperSTT.resolveAndApplyNemotronLanguage / languageTable.ts) —
    // the worker just forwards it.
    //
    // Chained onto THIS channel's own chain (cheap and correct to order it
    // through the same queue) so a language change can never apply mid-way
    // through an in-flight chunk's processing for that channel — it always
    // lands strictly between two of that channel's own transcribe messages,
    // never inside one, and never waits behind the OTHER channel's chunks.
    const channelId: string | undefined = msg.channelId;
    const engine = channelId ? nemotronChannels.get(channelId) : undefined;
    if (engine) {
      setNemotronChain(channelId!, getNemotronChain(channelId!).then(() => {
        engine.setLanguage(msg.langId);
      }).catch((chainErr) => {
        // A rejection escaping the .then() above (should not happen — this
        // closure can't throw) must not permanently wedge every future
        // message behind a rejected promise — log and let the chain continue.
        console.error('[WhisperWorker] nemotron chain error (should be unreachable):', chainErr);
      }));
      return;
    }
    const parakeetChannelKey = channelId || 'default';
    const parakeet = parakeetChannels.get(parakeetChannelKey) ?? (parakeetChannels.size === 1 ? parakeetChannels.values().next().value : undefined);
    if (parakeet && msg.language && msg.language !== 'auto') {
      const { RECOGNITION_LANGUAGES } = require('../../config/languages');
      const langEntry = RECOGNITION_LANGUAGES[msg.language];
      const iso = langEntry?.iso639 || String(msg.language).split('-')[0].toLowerCase();
      const { PARAKEET_TDT_SUPPORTED_ISO639 } = require('./modelLanguageSupport');
      if (iso && !PARAKEET_TDT_SUPPORTED_ISO639.has(iso)) {
        console.warn(`[WhisperWorker] Parakeet TDT language warning: "${msg.language}" (${iso}) is not in 25 supported European languages`);
      }
    }
    return;
  } else if (msg.type === 'transcribe') {
    const channelId: string | undefined = msg.channelId;
    const engine = channelId ? nemotronChannels.get(channelId) : undefined;
    if (engine) {
      setNemotronChain(channelId!, getNemotronChain(channelId!).then(async () => {
        try {
          if (msg.nemotronReset) {
            engine.reset();
            // Segment boundary: the accumulated tokens belong to the PREVIOUS
            // segment (whose final already decoded-and-cleared them, or which
            // was abandoned via a host-side cursor rewind) — never let them
            // leak into this segment's transcript.
            nemotronSegmentTokens.delete(channelId!);
          }
          const results = await engine.pushAudio(msg.audio);
          if (!msg.streaming) {
            // Final pass: decode whatever's left in the < CHUNK_SAMPLES tail
            // buffer (zero-padded) instead of silently dropping the last partial
            // chunk of the segment. Streaming (partial) passes intentionally
            // leave it buffered for the next pushAudio() call to complete.
            const tail = await engine.flush();
            if (tail) results.push(tail);
          }
          // Accumulate this message's token ids onto the SEGMENT accumulator
          // and decode the whole segment in one pass — see
          // nemotronSegmentTokens' doc comment for why per-message text (the
          // old `results.map(r => r.text).join(' ')`) silently lost almost
          // the entire committed transcript, and why ids (not text) must be
          // what accumulates.
          const acc = nemotronSegmentTokens.get(channelId!) ?? [];
          for (const r of results) acc.push(...r.tokenIds);
          const text = engine.decodeTokens(acc).trim();
          if (msg.streaming) {
            // Partial: full segment text SO FAR — matching every other
            // model's partial semantics (the host displays it as the live
            // interim line and dedupes unchanged repeats).
            nemotronSegmentTokens.set(channelId!, acc);
            parentPort!.postMessage({ type: 'partial', taskId: msg.taskId, channelId, text });
          } else {
            // Final: the WHOLE segment's text. Segment is closed — clear the
            // accumulator so the next segment starts clean even if its first
            // message somehow arrives without nemotronReset.
            nemotronSegmentTokens.delete(channelId!);
            parentPort!.postMessage({ type: 'result', taskId: msg.taskId, channelId, text });
          }
        } catch (e: any) {
          parentPort!.postMessage({ type: 'error', taskId: msg.taskId, channelId, message: e?.message ?? String(e) });
        }
      }).catch((chainErr) => {
        // A rejection escaping the .then() above (should not happen given
        // the try/catch inside it, but guards the chain itself) must not
        // permanently wedge every future message behind a rejected
        // promise — log and let the chain continue.
        console.error('[WhisperWorker] nemotron chain error (should be unreachable):', chainErr);
      }));
      return;
    }
    const parakeetChannelKey = channelId || 'default';
    const parakeetEngine = parakeetChannels.get(parakeetChannelKey) ?? (parakeetChannels.size === 1 ? parakeetChannels.values().next().value : undefined);
    if (parakeetEngine) {
      setParakeetChain(parakeetChannelKey, getParakeetChain(parakeetChannelKey).then(async () => {
        try {
          if (msg.language && msg.language !== 'auto') {
            const { RECOGNITION_LANGUAGES } = require('../../config/languages');
            const langEntry = RECOGNITION_LANGUAGES[msg.language];
            const iso = langEntry?.iso639 || String(msg.language).split('-')[0].toLowerCase();
            const { PARAKEET_TDT_SUPPORTED_ISO639 } = require('./modelLanguageSupport');
            if (iso && !PARAKEET_TDT_SUPPORTED_ISO639.has(iso)) {
              console.warn(`[WhisperWorker] Parakeet TDT does not support language "${msg.language}" (${iso}) — defaulting to European multilingual recognition`);
            }
          }
          const res = await parakeetEngine.transcribe(msg.audio);
          parentPort!.postMessage({
            type: msg.streaming ? 'partial' : 'result',
            taskId: msg.taskId,
            channelId: msg.channelId,
            text: res.text,
          });
        } catch (e: any) {
          parentPort!.postMessage({
            type: 'error',
            taskId: msg.taskId,
            channelId: msg.channelId,
            message: e?.message ?? String(e),
          });
        }
      }).catch((chainErr) => {
        console.error('[WhisperWorker] parakeet chain error (should be unreachable):', chainErr);
      }));
      return;
    }
    if (cohereSharedResources) {
      cohereQueue.push(msg);
      return;
    }
    if (tinyAsrEngine) {
      tinyAsrQueue.push(msg);
      return;
    }
    if (!pipe) {
      parentPort!.postMessage({ type: 'error', message: 'Model not loaded' });
      return;
    }
    whisperQueue.push(msg);
  }
});

// Cohere Transcribe: one pass at a time, finals first, the same queue as
// Whisper and for the same reason. Every interim pass transcribes the whole
// open segment again, and the 2B model takes seconds a pass on a laptop CPU
// (2.6-3.9 s for a 10 s clip on an Apple M4), so passes started as they
// arrived would pile up behind each other.
//
// When two channels share this worker the queue is still one: two passes on
// one pair of sessions take as long together as one after the other
// (measured: Nano 1229 vs 1227 ms, 2B 4084 vs 4175 ms), so running them in
// turn gets the first one out in half the time. Each channel keeps its own
// waiting partial (channelOf).
const cohereQueue = createWhisperTaskQueue<any>({
  run: runCohereTranscribe,
  channelOf: (msg) => msg.channelId || COHERE_DEFAULT_CHANNEL,
  skip: (msg) => parentPort!.postMessage({ type: 'partial', taskId: msg.taskId, channelId: msg.channelId, text: '', skipped: true }),
  // To the channel whose sentence waited. Without the channel id both
  // channels of a shared worker would each report one late sentence.
  behind: (waitedMs, msg) => parentPort!.postMessage({ type: 'behind', waitedMs, channelId: msg.channelId }),
});

// TinyASR: the same queue for both channels of its worker, as for Cohere above.
const tinyAsrQueue = createWhisperTaskQueue<any>({
  run: runTinyAsrTranscribe,
  channelOf: (msg) => msg.channelId || TINYASR_DEFAULT_CHANNEL,
  skip: (msg) => parentPort!.postMessage({ type: 'partial', taskId: msg.taskId, channelId: msg.channelId, text: '', skipped: true }),
  behind: (waitedMs, msg) => parentPort!.postMessage({ type: 'behind', waitedMs, channelId: msg.channelId }),
});

// Whisper / Moonshine: one pass at a time, finals first (whisperTaskQueue.ts).
const whisperQueue = createWhisperTaskQueue<any>({
  run: runWhisperTranscribe,
  // Answered so the host stops waiting on it; it shows no text.
  skip: (msg) => parentPort!.postMessage({ type: 'partial', taskId: msg.taskId, text: '', skipped: true }),
  behind: (waitedMs) => parentPort!.postMessage({ type: 'behind', waitedMs }),
});

// "Auto Detect" on a multilingual Whisper. Left to transformers.js 3.8.1 a null
// language is transcribed as English (it has no detection), so French speech
// came back as English sentences (2026-10-21).
//
// Every final is checked, so a meeting that changes language follows it. The
// check runs the encoder once and the transcription reuses that output
// (encoder_outputs), so it costs one decoder step, not a second encoder pass.
// Partials use the language of the last final. An unsure guess keeps the
// language before it: under 50%, or under 80% on a clip shorter than 1.5 s.
let autoLanguage: string | null = null;
const AUTO_LANGUAGE_MIN_SAMPLES = 16000 * 1.5;

// Both steps use transformers.js internals (the version is pinned exactly in
// package.json and WhisperInternalsContract2026_10_21.test.mjs checks them).
// If one still fails three finals in a row it is switched off for the
// session: every final would otherwise pay for a failed attempt first.
const INTERNALS_FAILURE_LIMIT = 3;
const internalsFailures = { detect: 0, reuse: 0 };
function internalsUsable(step: 'detect' | 'reuse'): boolean {
  return internalsFailures[step] < INTERNALS_FAILURE_LIMIT;
}
function internalsResult(step: 'detect' | 'reuse', ok: boolean, e?: any): void {
  if (ok) {
    internalsFailures[step] = 0;
    return;
  }
  internalsFailures[step] += 1;
  if (internalsFailures[step] === INTERNALS_FAILURE_LIMIT) {
    console.warn(`[WhisperWorker] ${step === 'detect' ? 'Auto Detect' : 'Reusing the encoder output'} failed ${INTERNALS_FAILURE_LIMIT} times in a row, off until restart:`, e?.message ?? e);
  }
}

function acceptsAutoLanguage(guess: { probability: number } | null, samples: number): boolean {
  if (!guess) return false;
  if (!autoLanguage) return true;
  return guess.probability >= (samples >= AUTO_LANGUAGE_MIN_SAMPLES ? 0.5 : 0.8);
}

// The encoder output and the first-step logits after <|startoftranscript|>.
// Auto Detect reads the language tokens and the silence guard <|nospeech|> off
// the same step. Null when the model does not expose what this needs.
async function firstDecoderStep(audio: Float32Array): Promise<{ logits: ArrayLike<number>; encoderOutputs: any } | null> {
  const model = pipe?.model;
  const sot = model?.generation_config?.decoder_start_token_id;
  if (sot == null || !pipe.processor || typeof model._prepare_encoder_decoder_kwargs_for_generation !== 'function') {
    return null;
  }
  const { Tensor } = await loadTransformers() as any;
  const { input_features } = await pipe.processor(audio);
  const { encoder_outputs } = await model._prepare_encoder_decoder_kwargs_for_generation({
    inputs_tensor: input_features,
    model_inputs: { input_features },
    model_input_name: 'input_features',
    generation_config: {},
  });
  const out = await model({
    encoder_outputs,
    decoder_input_ids: new Tensor('int64', BigInt64Array.from([BigInt(sot)]), [1, 1]),
  });
  return { logits: out.logits.data, encoderOutputs: encoder_outputs };
}

function detectAutoLanguage(logits: ArrayLike<number>, samples: number): string | null {
  const langToId = pipe?.model?.generation_config?.lang_to_id;
  if (!langToId) return autoLanguage;
  const guess = detectedWhisperLanguage(logits, langToId);
  if (acceptsAutoLanguage(guess, samples) && guess!.language !== autoLanguage) {
    console.log(`[WhisperWorker] Auto Detect: ${guess!.language} (${Math.round(guess!.probability * 100)}%, was ${autoLanguage ?? 'none'}, ${loadedModelId})`);
    autoLanguage = guess!.language;
  }
  return autoLanguage;
}

// Mean log-probability per token of the decoded text, the second half of
// Whisper's own silence rule (no_speech_prob > 0.6 AND avg_logprob < -1).
// transformers.js never computes it, and Distil's no-speech probability alone
// let noise through as "You're" (2026-11-18). Teacher-forced: one decoder pass
// over the prompt + text tokens, on the encoder output the first step made.
async function meanLogprob(text: string, language: string | null, encoderOutputs: any): Promise<number | null> {
  const model = pipe?.model;
  const cfg = model?.generation_config;
  if (!encoderOutputs || cfg?.decoder_start_token_id == null || !pipe?.tokenizer) return null;
  const encoded = await pipe.tokenizer(text.trim(), { add_special_tokens: false });
  const ids: number[] = (encoded?.input_ids?.tolist?.()?.[0] ?? []).map(Number);
  if (ids.length === 0) return null;
  const prefix: number[] = [Number(cfg.decoder_start_token_id)];
  const code = whisperLanguageCode(language);
  const langId = code ? cfg.lang_to_id?.[`<|${code}|>`] : undefined;
  if (langId != null) {
    prefix.push(Number(langId));
    if (cfg.task_to_id?.transcribe != null) prefix.push(Number(cfg.task_to_id.transcribe));
  }
  if (cfg.no_timestamps_token_id != null) prefix.push(Number(cfg.no_timestamps_token_id));
  const seq = [...prefix, ...ids].slice(0, 440);
  const { Tensor } = await loadTransformers() as any;
  const out = await model({
    encoder_outputs: encoderOutputs,
    decoder_input_ids: new Tensor('int64', BigInt64Array.from(seq.map(BigInt)), [1, seq.length]),
  });
  const vocab = out.logits.dims[2];
  const data = out.logits.data as Float32Array;
  let sum = 0;
  let n = 0;
  for (let i = prefix.length - 1; i < seq.length - 1; i++) {
    const row = data.subarray(i * vocab, (i + 1) * vocab);
    let max = -Infinity;
    for (let k = 0; k < vocab; k++) if (row[k] > max) max = row[k];
    let z = 0;
    for (let k = 0; k < vocab; k++) z += Math.exp(row[k] - max);
    sum += row[seq[i + 1]] - max - Math.log(z);
    n++;
  }
  return n ? sum / n : null;
}

// WhisperPreTrainedModel.forward_params leaves out encoder_outputs, so
// generate() would drop it and run the encoder again. With it listed,
// generate() skips the encoder ("if (!('encoder_outputs' in model_inputs))").
function letGenerateReuseEncoderOutputs(model: any): boolean {
  if (!Array.isArray(model?.forward_params)) return false;
  if (!model.forward_params.includes('encoder_outputs')) model.forward_params = [...model.forward_params, 'encoder_outputs'];
  return true;
}

const isTimestampDecodeBug = (e: any) => /token_ids must be a non-empty array/.test(String(e?.message ?? e));

async function runWhisperTranscribe(msg: any): Promise<void> {
  if (!pipe) {
    parentPort!.postMessage({ type: 'error', taskId: msg.taskId, message: 'Model not loaded' });
    return;
  }
  try {
    let language: string | null = resolveWhisperLanguage(msg.language);
    const streaming: boolean = !!msg.streaming;
    msg.audio = normalizeGain(msg.audio);
    const startedAt = Date.now();

    // English-only checkpoints (Distil-Whisper + .en variants) have no
    // multilingual decoder — and transformers.js REJECTS the decoder-prompt
    // options for them outright. From the installed library source:
    //
    //   if (e.is_multilingual) { …lang_to_id / task_to_id… }
    //   else if (s || r) throw new Error(
    //     "Cannot specify `task` or `language` for an English-only model…")
    //
    // where s = generationConfig.language and r = generationConfig.task. So
    // BOTH must be omitted, not just one, and this block previously did the
    // exact opposite: it FORCED language='english' on precisely the models
    // that forbid it. Every transcription then threw, and because the
    // streaming loop re-dispatches per audio window the failure repeated
    // once per chunk — 15,733 identical errors across three days in the
    // 2026-08-12 production log (10,183 of them in a single day), with the
    // user's local STT silently producing nothing the whole time.
    //
    // Omitting them is not a downgrade: an English-only checkpoint can only
    // transcribe, and only in English, so there is nothing left to express.
    //
    // Derived from MODEL_CATALOG's `multilingual` flag (modelLanguageSupport)
    // rather than the previous hand-typed id set, which omitted Parakeet CTC
    // — English-only per NVIDIA's model card, and a CTC pipeline with no
    // decoder prompt to condition anyway.
    let encoderOutputs: any = null;
    let noSpeechProb: number | null = null;
    const isEnglishOnly = isEnglishOnlyLocalModel(loadedModelId);
    const isMoonshine = isMoonshineModel(loadedModelId);
    const autoDetect = !isEnglishOnly && !language && !isMoonshine;
    if (isEnglishOnly) {
      language = null;
    }
    // Every Whisper final runs the first decoder step: the silence guard needs
    // it, and Auto Detect reads the same logits. Partials skip it (cost).
    if (!streaming && !isMoonshine && internalsUsable('detect')) {
      try {
        const step = await firstDecoderStep(msg.audio);
        internalsResult('detect', true);
        if (step) {
          encoderOutputs = step.encoderOutputs;
          noSpeechProb = noSpeechProbability(step.logits, noSpeechTokenId(pipe.tokenizer));
          if (autoDetect) language = detectAutoLanguage(step.logits, msg.audio.length);
        } else if (autoDetect) {
          language = autoLanguage;
        }
      } catch (e: any) {
        console.warn('[WhisperWorker] First decoder step failed (Auto Detect / silence check skipped):', e?.message ?? e);
        internalsResult('detect', false, e);
        if (autoDetect) language = autoLanguage;
      }
    } else if (autoDetect) {
      language = autoLanguage;
    }

    // Streaming partial passes use deterministic settings so consecutive
    // overlapping windows are stable enough for LocalAgreement-2 to
    // converge on a committed prefix. Final passes also disable
    // condition_on_previous_text + add Whisper's standard fallback
    // thresholds to suppress repetition loops on long segments.
    const opts: any = streaming
      ? {
          sampling_rate: 16000,
          task: 'transcribe',
          temperature: 0,
          return_timestamps: false,
        }
      : {
          sampling_rate: 16000,
          task: 'transcribe',
          // Timestamp mode, the way Whisper and Distil-Whisper were trained to
          // decode. Without it Distil Small EN skipped the middle of a sentence
          // that repeats words ("ask not what your country can do for your
          // country", 2026-11-18). The text is the same either way.
          // no_speech / logprob / compression thresholds are not passed: this
          // transformers.js ignores them (see whisperSilenceGuard.ts).
          ...(isMoonshine ? {} : { return_timestamps: true }),
        };
    // `task` is set unconditionally in BOTH opts branches above, so an
    // English-only model must have it stripped here — fixing only the
    // `language` line would still throw on `task`.
    if (isEnglishOnly) {
      delete opts.task;
    } else if (language) {
      opts.language = language;
    }

    // Use the pre-tokenized prompt cache populated by setPrompt messages.
    // Skip for Moonshine (cached IDs are null in that case anyway).
    if (cachedPromptIds && cachedPromptIds.length > 0 && !isMoonshineModel(loadedModelId)) {
      opts.prompt_ids = cachedPromptIds;
    }

    // Moonshine: set the token budget ourselves. Left to the library it is
    // floor(whole seconds) * 6, which is ZERO for anything under a second —
    // see moonshineTokenBudget.ts. msg.audio is already 16 kHz mono (the
    // host resamples before posting).
    if (isMoonshineModel(loadedModelId)) {
      opts.max_new_tokens = moonshineMaxNewTokens(msg.audio?.length ?? 0, 16000);
    } else {
      // Bounded by the audio's length, not Whisper's whole window: see whisperSilenceGuard.ts.
      opts.max_new_tokens = whisperMaxNewTokens(msg.audio?.length ?? 0, 16000, opts.prompt_ids?.length ?? 0);
    }

    const run = async (o: any): Promise<any> => {
      if (!(encoderOutputs && internalsUsable('reuse') && letGenerateReuseEncoderOutputs(pipe.model))) return pipe(msg.audio, o);
      try {
        const r = await pipe(msg.audio, { ...o, encoder_outputs: encoderOutputs });
        internalsResult('reuse', true);
        return r;
      } catch (e: any) {
        if (isTimestampDecodeBug(e)) throw e; // not the reuse's fault
        console.warn('[WhisperWorker] Reusing the encoder output failed, running it again:', e?.message ?? e);
        internalsResult('reuse', false, e);
        return pipe(msg.audio, o);
      }
    };
    let result: any;
    try {
      result = await run(opts);
    } catch (e: any) {
      if (!opts.return_timestamps || !isTimestampDecodeBug(e)) throw e;
      // transformers.js 3.8.1 throws this when a timestamped chunk decodes to
      // no text tokens; the segment is fine without timestamps (2026-11-18).
      result = await run({ ...opts, return_timestamps: false });
    }
    // Timestamp mode can also decode a short fragment to nothing at all (Tiny
    // EN, the lone "Ask not." of a quiet JFK clip, 2026-11-18). Empty text on
    // audio the model does not call silence is a decode miss: try once without.
    if (opts.return_timestamps && !(result.text ?? '').trim() && (noSpeechProb ?? 0) <= NO_SPEECH_THRESHOLD) {
      result = await run({ ...opts, return_timestamps: false });
    }
    let text: string = result.text ?? '';
    let logprob: number | null = null;
    // Per-platform: macOS has no floor, so it neither scores nor drops on it.
    const logprobFloor = localSttTuningFor(process.platform).logprobFloor;
    if (logprobFloor !== null && !streaming && text.trim() && encoderOutputs) {
      try {
        logprob = await meanLogprob(text, language, encoderOutputs);
      } catch (e: any) {
        console.warn('[WhisperWorker] Log-probability check failed:', e?.message ?? e);
      }
    }
    if (text && noSpeechProb !== null && noSpeechProb > NO_SPEECH_THRESHOLD) {
      console.log(`[WhisperWorker] Dropped as no speech (p=${noSpeechProb.toFixed(2)}, logprob ${logprob === null ? 'n/a' : logprob.toFixed(2)}): ${speechForLog(text, 80)}`);
      text = '';
    } else if (text && logprobFloor !== null && logprob !== null && logprob < logprobFloor) {
      console.log(`[WhisperWorker] Dropped as low confidence (logprob ${logprob.toFixed(2)}, no_speech p=${noSpeechProb?.toFixed(2) ?? 'n/a'}): ${speechForLog(text, 80)}`);
      text = '';
    } else if (text && looksLikeLoop(text)) {
      console.log(`[WhisperWorker] Dropped as a repetition loop: ${speechForLog(text, 80)}`);
      text = '';
    } else if (!streaming && noSpeechProb !== null) {
      // One line per final: a model slower than speech shows here first.
      console.log(`[WhisperWorker] final ${(msg.audio.length / 16000).toFixed(1)}s audio in ${Date.now() - startedAt}ms, no_speech p=${noSpeechProb.toFixed(2)}, logprob ${logprob === null ? 'n/a' : logprob.toFixed(2)}: ${speechForLog(text, 60)}`);
    }
    parentPort!.postMessage({
      type: streaming ? 'partial' : 'result',
      taskId: msg.taskId,
      text,
    });
  } catch (e: any) {
    parentPort!.postMessage({
      type: 'error',
      taskId: msg.taskId,
      message: `Transcription failed: ${e.message}`,
    });
  }
}

// Last line: every listener above is attached, so a utility process host may
// send now (utils/workerHostPort.ts). A thread gets no hello.
announceToHost(parentPort);
