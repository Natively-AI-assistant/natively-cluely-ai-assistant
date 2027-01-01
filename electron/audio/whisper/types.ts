import type { TinyAsrModelId } from './tinyasr/packs';

export type WhisperModelId =
  | 'Xenova/whisper-tiny'
  | 'Xenova/whisper-tiny.en'
  | 'Xenova/whisper-base'
  | 'Xenova/whisper-base.en'
  | 'Xenova/whisper-small'
  | 'Xenova/whisper-small.en'
  | 'Xenova/whisper-medium'
  | 'Xenova/whisper-medium.en'
  // Whisper Large v3 Turbo — 6× faster than Large v3, ~equivalent WER,
  // multilingual. ONNX-converted by the onnx-community.
  | 'onnx-community/whisper-large-v3-turbo-ONNX'
  // Distil-Whisper — same architecture, distilled to 1/2 layers, ~6× faster
  // CPU/GPU inference at near-equivalent WER. English-only.
  | 'distil-whisper/distil-small.en'
  | 'distil-whisper/distil-medium.en'
  | 'distil-whisper/distil-large-v2'
  | 'distil-whisper/distil-large-v3'
  // Moonshine — purpose-built streaming ASR. Encoder caching + decoder state
  // reuse → ~100× lower latency than Whisper Large v3 at comparable WER.
  // English-only. MIT licensed.
  | 'onnx-community/moonshine-tiny-ONNX'
  | 'onnx-community/moonshine-base-ONNX'
  // Parakeet — NVIDIA FastConformer TDT v3, Multilingual (25 European languages), CC-BY-4.0.
  // Direct ONNX Runtime engine driving encoder and decoder_joint graphs.
  | 'istupakov/parakeet-tdt-0.6b-v3-onnx'
  // Parakeet TDT v2 — the English-only predecessor of v3, same ONNX layout,
  // lower English WER. CC-BY-4.0.
  | 'istupakov/parakeet-tdt-0.6b-v2-onnx'
  // Nemotron 3.5 ASR Streaming — NVIDIA's cache-aware FastConformer-RNNT,
  // multilingual, genuinely chunked/streaming (not simulated like every other
  // entry above). Int4 ONNX export via onnx-community. Bypasses
  // @huggingface/transformers' pipeline() entirely — see
  // electron/audio/whisper/nemotron/ for the raw onnxruntime-node engine that
  // drives its three graphs (encoder/decoder/joint) directly.
  | 'onnx-community/nemotron-3.5-asr-streaming-0.6b-onnx-int4'
  // Cohere Transcribe 2 (2B) and Transcribe 2 Nano (450M) — Conformer
  // encoder-decoder, 14 languages, Apache-2.0. 4-bit ONNX exports via
  // onnx-community, for a transformers.js model type (`cohere_asr_v2`) the
  // pinned 3.8.1 does not have: see electron/audio/whisper/cohere/ for the raw
  // onnxruntime-node engine that drives the encoder and merged decoder.
  | 'onnx-community/cohere-transcribe-2.0-nano-ONNX'
  | 'onnx-community/cohere-transcribe-2.0-ONNX'
  // TinyASR: Telegram's int4 Zipformer transducers, one ~30 MB pack per group of
  // languages, run in the app's native module instead of ONNX Runtime. See tinyasr/packs.ts.
  | TinyAsrModelId;

export type WhisperModelStatus = 'available' | 'missing' | 'downloading' | 'error';

export interface WhisperModelInfo {
  id: WhisperModelId;
  name: string;
  sizeMb: number;
  speed: 'very-fast' | 'fast' | 'medium' | 'slow';
  accuracy: 'decent' | 'good' | 'high' | 'very-high';
  multilingual: boolean;
  status: WhisperModelStatus;
  downloadProgress?: number;
  errorMessage?: string;
  requiresAppleSilicon?: boolean;
  // Distil-Whisper variants — surface in the UI so users can prefer them
  // when they want streaming-comparable latency.
  distilled?: boolean;
  // Moonshine: streaming-native architecture, ~100× lower perceived latency
  // than Whisper. Highest priority recommendation for English live use.
  streaming?: boolean;
  // ONNX external-data format. Large checkpoints (e.g. Whisper Large v3 Turbo)
  // store the graph in `encoder_model.onnx` (a small stub) but the weights in a
  // sibling `encoder_model.onnx_data` file. @huggingface/transformers only
  // fetches that companion when `use_external_data_format` is truthy, and this
  // model's config.json does NOT declare it — so without this flag the weight
  // file is never downloaded and ONNX Runtime aborts on load. Shape matches the
  // upstream `transformers.js_config` convention: `true` for all chunked files,
  // or a map keyed by ONNX basename (e.g. `{ 'encoder_model.onnx': true }`).
  externalDataFormat?: boolean | Record<string, boolean>;
  /**
   * ONNX session layout.
   *
   * Whisper, Distil-Whisper and Moonshine are all encoder-decoder: an
   * `encoder_model.onnx` plus either a merged decoder or a
   * (decoder + decoder_with_past) pair. That is the default and stays implicit.
   *
   * `'single'` is a one-session CTC model.
   * `'nemotron-rnnt'` is NVIDIA FastConformer-RNNT.
   * `'parakeet-tdt'` is NVIDIA FastConformer-TDT multilingual.
   * `'cohere-transcribe'` is Cohere Transcribe 2: also an encoder and a merged
   * decoder, but run by its own engine (cohere/), not transformers.js.
   * `'tinyasr'` is a TinyASR language pack: no ONNX session, its own library
   * in the app's native module (tinyasr/).
   */
  sessionLayout?: 'encoder-decoder' | 'single' | 'nemotron-rnnt' | 'parakeet-tdt' | 'cohere-transcribe' | 'tinyasr';
  /**
   * Set when this catalog entry is not yet functional and must not be
   * surfaced in any user-facing model picker. Everything else about the
   * entry (download provider, worker routing, streaming plumbing) stays
   * intact — this only controls visibility in getAvailableModels()'s
   * output. Set for Nemotron 3.5 ASR Streaming pending a real-model go/no-go
   * fix: it currently transcribes real speech as an empty string (see
   * .superpowers/sdd/2026-08-10-nemotron-local-stt/task-11-report.md
   * and task-11-debug1-report.md for the full diagnostic). Remove this flag
   * only once that same integration test
   * (electron/audio/whisper/nemotron/__tests__/integration.test.mjs)
   * produces a real, materially correct, non-empty transcription against a
   * real downloaded model.
   */
  hidden?: boolean;
  /**
   * Hugging Face repo the files come from, when it is not `id`.
   *
   * `id` is what Settings stores, so it never changes once shipped. The repo
   * behind it can: the Xenova Whisper exports return every encoder layer's
   * attention map as a graph output (Medium: 24 maps, ~3.5 GB per call), and
   * the onnx-community exports of the same weights return only the hidden
   * state. Unset = download from `id`.
   */
  repoId?: string;
  /**
   * Whether files already downloaded under `id` (before `repoId` existed) are
   * still loaded. True for the Xenova Whisper exports, which are heavier but
   * correct. False for the old Large v3 Turbo repo, whose decoder needs an
   * input transformers.js never sends, so every call failed.
   */
  legacyFilesUsable?: boolean;
  /**
   * Shown in the picker only on machines that already have it installed. For
   * a model with no lighter export, kept working for the people using it but
   * no longer offered to new installs.
   */
  installedOnly?: boolean;
  /**
   * Set by getAvailableModels: installed from an older, heavier copy, with the
   * current copy available to download. Settings shows an Update button.
   */
  upgradeAvailable?: boolean;
}

export interface WorkerInitMessage {
  type: 'init';
  modelId: string;
  // The repo the worker loads, when it differs from modelId (see
  // WhisperModelInfo.repoId). Progress and errors still report modelId.
  sourceRepoId?: string;
  // ONNX intra-op threads for the pipeline() path. Unset = the shared default.
  intraOpThreads?: number;
  // Large files (paths inside the repo) the worker downloads itself, with
  // resume, before pipeline() runs. Set only when the model is not installed.
  // See resumableDownload.ts.
  resumableFiles?: string[];
  cacheDir: string;
  executionProviders?: string[];
  // Per-module dtype map (see inferenceConfig.ts). String applies to all
  // ONNX files; Record keys are ONNX basenames without `.onnx`.
  dtype?: string | Record<string, string>;
  // Catalog download size in bytes — the progress-bar denominator from byte
  // zero (see whisperProgressAggregator.ts). Optional / 0 when unknown, in
  // which case the worker falls back to observed per-file byte totals.
  expectedBytes?: number;
  // Forwarded to transformers' pipeline() as `use_external_data_format` so the
  // sibling `*.onnx_data` weight files of external-data checkpoints get fetched.
  // See WhisperModelInfo.externalDataFormat for the full rationale.
  useExternalDataFormat?: boolean | Record<string, boolean>;
  // Routes the worker between the transformers.js pipeline() path (undefined /
  // 'encoder-decoder' / 'single') and the engines of their own
  // ('nemotron-rnnt', 'parakeet-tdt', 'cohere-transcribe', 'tinyasr'). See WhisperModelInfo.sessionLayout for the source of truth.
  sessionLayout?: 'encoder-decoder' | 'single' | 'nemotron-rnnt' | 'parakeet-tdt' | 'cohere-transcribe' | 'tinyasr';
  // parakeet-tdt only: which engine runs it, decided on the main process by
  // parakeet/aneBackend.ts resolveParakeetBackend(). 'coreml-ane' (Apple
  // Silicon with the helper built) also carries the helper's path, which the
  // worker cannot resolve itself (no electron `app` in a worker thread).
  // Unset = 'onnx', the engine every platform used before.
  parakeetBackend?: 'coreml-ane' | 'onnx';
  aneHelperPath?: string;
  // Dual-channel Nemotron only (sessionLayout === 'nemotron-rnnt'; ignored by
  // every other model): identifies which channel (mic/system, or whatever
  // LocalWhisperSTT.channelLabel resolves to) this init is for. Two channels
  // can now share ONE worker + one set of loaded ONNX sessions — see
  // ./nemotron/sharedWorkerRegistry.ts. The worker keeps a per-channelId
  // NemotronEngine instance (see whisperWorker.ts's nemotronChannels map),
  // each with fully isolated decode state, so this field is required (not
  // optional) whenever sessionLayout is 'nemotron-rnnt' — the worker rejects
  // an init with sessionLayout: 'nemotron-rnnt' and no channelId.
  channelId?: string;
}
export interface WorkerTranscribeMessage {
  type: 'transcribe';
  taskId: string;
  audio: Float32Array;
  language: string;
  // streaming=true → partial pass on in-progress audio, worker emits 'partial'
  //                  with deterministic params (no condition_on_previous_text).
  // streaming=false (default) → final pass, emits 'result'.
  streaming?: boolean;
  // nemotron-rnnt session layout only (silently ignored by every other
  // model): true on the FIRST chunk dispatched for a segment. Tells the
  // worker to call NemotronEngine.reset() before pushAudio() so encoder/
  // decoder cache state never leaks across a VAD segment boundary — or
  // across a warm-preloaded worker's PREVIOUS recording session, since a
  // fresh LocalWhisperSTT instance's sent-sample cursor always starts at 0,
  // so its first chunk always sets this true.
  nemotronReset?: boolean;
  /** `audio` is the open segment from this sample on; the model answered that it has read the ones before (`heard`). */
  from?: number;
  // Dual-channel Nemotron only — see WorkerInitMessage.channelId. Selects
  // which channel's NemotronEngine instance (and serialization chain) this
  // transcribe message belongs to. Absent/ignored for every other model.
  channelId?: string;
}
/**
 * Out-of-band prompt update. Sent only when the host's context string
 * actually changes (not on every transcribe), so the prompt text — which
 * can be up to ~8KB of chars — doesn't get copied through worker IPC on
 * every 1.5s streaming tick. Worker tokenizes once and reuses the IDs for
 * all subsequent transcribes until the next setPrompt arrives. Ignored by
 * Moonshine (no equivalent decoder mechanism).
 */
export interface WorkerSetPromptMessage {
  type: 'setPrompt';
  prompt: string;
}
/**
 * Out-of-band language update — nemotron-rnnt session layout only (silently
 * ignored by every other model, same convention as `nemotronReset` on
 * WorkerTranscribeMessage). Sent only when the host's resolved `lang_id`
 * actually changes (see LocalWhisperSTT's `maybePushNemotronLangToWorker`),
 * mirroring WorkerSetPromptMessage's "only on change" convention. `langId`
 * is a small (0-127) NVIDIA PROMPT_DICTIONARY index — see
 * ./nemotron/languageTable.ts — already resolved and fail-closed-checked by
 * the host; the worker trusts it as-is and forwards it straight to
 * NemotronEngine.setLanguage().
 */
export interface WorkerSetLanguageMessage {
  type: 'setLanguage';
  langId: number;
  // Dual-channel Nemotron only — see WorkerInitMessage.channelId.
  channelId?: string;
}
/**
 * Dual-channel Nemotron only. Sent when one channel's LocalWhisperSTT
 * instance is done with the shared worker (stop() / worker teardown) — the
 * worker drops that channelId's NemotronEngine instance + serialization
 * chain from its per-channel maps without affecting the other channel or
 * the shared ONNX sessions. Whether the underlying worker process itself
 * terminates is decided main-side by sharedWorkerRegistry.ts's refcount,
 * not by this message — the worker just cleans up its own bookkeeping for
 * one channel when told to.
 */
export interface WorkerCloseChannelMessage {
  type: 'closeChannel';
  channelId: string;
}
export type WorkerInMessage =
  | WorkerInitMessage
  | WorkerTranscribeMessage
  | WorkerSetPromptMessage
  | WorkerSetLanguageMessage
  | WorkerCloseChannelMessage;

export interface WorkerReadyResponse { type: 'ready'; channelId?: string; }
export interface WorkerResultResponse { type: 'result'; taskId: string; text: string; channelId?: string; }
/** `skipped`: the worker dropped this partial for a newer one or a final (whisperTaskQueue.ts). */
export interface WorkerPartialResponse { type: 'partial'; taskId: string; text: string; channelId?: string; skipped?: boolean; /** What the pass itself took, for a model that spaces its interim passes by it. */ passMs?: number; /** How much of the open segment the model has read, in samples: the next pass may start there (TinyASR packs that stream). */ heard?: number; }
export interface WorkerErrorResponse { type: 'error'; taskId?: string; message: string; channelId?: string; }
export interface WorkerProgressResponse { type: 'progress'; modelId: string; progress: number; channelId?: string; }
/** The oldest final waited `waitedMs` before it ran: the model is slower than speech here. */
export interface WorkerBehindResponse { type: 'behind'; waitedMs: number; }
export type WorkerOutMessage =
  | WorkerReadyResponse
  | WorkerResultResponse
  | WorkerPartialResponse
  | WorkerErrorResponse
  | WorkerProgressResponse
  | WorkerBehindResponse;
