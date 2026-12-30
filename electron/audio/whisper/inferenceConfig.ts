import type { WorkerInitMessage } from './types';
import { getBoundedOnnxSessionOptions } from '../../utils/onnxThreadConfig';

/**
 * Resolves the optimal ONNX Runtime execution providers and per-module
 * quantization (dtype) strategy for the current platform at runtime.
 *
 * Per-module dtype is the documented Whisper-safe configuration: keep the
 * encoder at fp32 (Whisper's encoder is extremely sensitive to quantization
 * — known to degrade WER several percentage points when run at int8) while
 * quantizing the decoder to q8 (decoder is token-level, much more robust to
 * quantization and dominates inference time, so the speedup is large).
 *
 * Apple Silicon (CoreML) used to take a uniform fp32 path because the ORT
 * CoreML EP had limited operator coverage for pre-quantized ONNX ops. As of
 * the 2026-07 audit the default is now the same per-module q8/fp32 map as
 * every other platform — modern CoreML handles the fp32 encoder fine and
 * the q8 decoder is the dominant speed win. A user can opt BACK to fp32
 * via the `whisperAppleSiliconDtype` setting (see resolveAppleSiliconDtype
 * below) if WER regresses on their hardware.
 */
export interface InferenceConfig {
    executionProviders: string[];
    // String → single dtype for all ONNX files (e.g. 'fp32', 'q8', 'q4').
    // Record  → per-file dtype keyed by ONNX basename without suffix:
    //           'encoder_model', 'decoder_model_merged',
    //           'decoder_model', 'decoder_with_past_model'.
    dtype: string | Record<string, string>;
}

/**
 * Whisper-safe per-module dtype map. Applies to Whisper, Distil-Whisper, and
 * Moonshine — all three use the same encoder/decoder ONNX file naming.
 *
 *   encoder_model            → fp32  (preserves acoustic encoder accuracy)
 *   decoder_model            → q8    (token decoder; quantizing here is the
 *   decoder_model_merged     → q8     standard speedup with negligible WER cost)
 *   decoder_with_past_model  → q8
 *
 * The Record acts as a SUPERSET — keys that don't match any of the loaded
 * model's actual ONNX files are silently ignored by the loader, so a single
 * map can serve all three model families (Whisper uses merged decoder,
 * Moonshine uses separate decoder + with_past, etc.).
 */
const WHISPER_SAFE_DTYPE: Record<string, string> = {
    encoder_model: 'fp32',
    decoder_model: 'q8',
    decoder_model_merged: 'q8',
    decoder_with_past_model: 'q8',
    // Single-session CTC models (Parakeet) load one module named `model`. The
    // lookup falls back to fp32 for any key it does not find, and for Parakeet
    // that means the 2.4 GB fp32 weights instead of the 583 MB q8 — a 4x
    // download for a model whose q8 WER is within noise. Whisper-family models
    // have no `model` session, so this key is inert for them.
    model: 'q8',
};

/**
 * Scale the catalog `sizeMb` (which is measured for the default mixed-q8
 * download: fp32 encoder + q8 decoders) toward the bytes the CURRENT platform
 * will actually download, so the progress-bar denominator (`expectedBytes`) is
 * directionally right per-platform instead of platform-blind.
 *
 * WHY THIS MATTERS: the bar denominator is `max(expectedBytes, observedTotal)`.
 * That self-corrects an UNDER-estimate (observed grows past it) but CANNOT
 * correct an OVER-estimate (the bar would finish at e.g. 65% then vanish). So
 * the only safe failure direction is to under-estimate. This factor is kept
 * deliberately conservative — at or below the true ratio — so the result stays
 * a lower bound on every platform and the un-correctable over-estimate case
 * can never occur. Being a bit low just means the bar advances slightly faster
 * early and the observed total takes over partway through, which is smooth.
 *
 *   - Apple Silicon resolves uniform fp32 (see resolveInferenceConfig): the q8
 *     decoders are instead downloaded at fp32, so the real download is larger
 *     than the catalog q8 figure. A factor >1 keeps expectedBytes a lower bound
 *     while starting far closer to reality. 1.6 is intentionally below the
 *     true fp32/q8 ratio (~2–3× on the decoder-heavy portion) so we never
 *     over-shoot.
 *   - Everything else already matches the catalog's mixed-q8 measurement → 1.0.
 */
function dtypeSizeFactor(dtype: string | Record<string, string>): number {
    // Uniform fp32 across all modules = the Apple Silicon / large-download path.
    if (dtype === 'fp32') return 1.6;
    // Mixed per-module map (WHISPER_SAFE_DTYPE) or any q8/q4 string: the catalog
    // figure already reflects this, so no scaling.
    return 1.0;
}

/**
 * Construct the worker `init` message for a given model. Single source of
 * truth — three callers (LocalWhisperSTT.spawnWorker, modelPreloader.preload,
 * local-whisper-start-download IPC) all use this so the message shape stays
 * consistent. The cacheDir lookup is lazy (avoids importing electron from
 * this leaf module).
 */
export function buildWorkerInitMessage(
    modelId: string,
    opts: { forDownload?: boolean } = {},
): WorkerInitMessage {
    // Late require — modelManager imports electron, which isn't available
    // when this module is first loaded in some contexts (test harnesses).
    const { getModelsDir, getModelSizeBytes, getModelExternalDataFormat, resolveModelSourceRepo, isModelCached, isModelDownloadComplete, getModelDownloadRepo, getResumableDownloadFiles } = require('./modelManager');
    const { executionProviders, dtype } = resolveInferenceConfig();
    const cacheDir = getModelsDir();
    // Which repo's files to load: the current export, or the one an earlier
    // version downloaded when only that is on disk (see WhisperModelInfo.repoId).
    // A download (the download service's worker) always targets the current
    // export, even next to an older copy: that is how a model is updated.
    // On a failure, the id itself, which is what every model loaded before.
    let sourceRepoId: string = modelId;
    try {
        sourceRepoId = opts.forDownload
            ? getModelDownloadRepo(modelId)
            : resolveModelSourceRepo(modelId, dtype, cacheDir);
    } catch {
        sourceRepoId = modelId;
    }
    // Not installed: the worker fetches the big files itself, resumably, before
    // pipeline() (see resumableDownload.ts). Best-effort: on any failure here
    // transformers.js downloads them as it always did.
    let resumableFiles: string[] = [];
    try {
        const missing = opts.forDownload ? !isModelDownloadComplete(modelId, dtype) : !isModelCached(modelId, dtype);
        if (missing) resumableFiles = getResumableDownloadFiles(modelId, dtype);
    } catch {
        resumableFiles = [];
    }
    // Catalog download size — progress-bar denominator from byte zero. The
    // lookup is best-effort: if it's missing (unknown id) or the call fails
    // for any reason, we send 0 and the worker falls back to summing the
    // per-file byte totals it observes during the download. The size is a
    // UX nicety for the progress bar, never required for the download itself,
    // so a failure here must NEVER prevent the worker from starting.
    let expectedBytes = 0;
    try {
        const n = Number(getModelSizeBytes(modelId)) * dtypeSizeFactor(dtype);
        if (Number.isFinite(n) && n > 0) expectedBytes = Math.round(n);
    } catch {
        expectedBytes = 0;
    }
    // External-data flag for checkpoints whose weights live in sibling
    // `*.onnx_data` files but whose own config.json doesn't declare it (e.g.
    // Whisper Large v3 Turbo). undefined for every other model — the worker
    // then lets transformers read each model's config.json as before. Like the
    // size lookup above, never let this block worker startup.
    let useExternalDataFormat: boolean | Record<string, boolean> | undefined;
    try {
        useExternalDataFormat = getModelExternalDataFormat(modelId);
    } catch {
        useExternalDataFormat = undefined;
    }
    // Routes the worker to raw-ONNX engines (Nemotron, Parakeet TDT, Cohere Transcribe) instead of
    // the transformers.js pipeline() path. Best-effort like the lookups above —
    // a failure here must never prevent the worker from starting; it just
    // means the worker falls back to the default pipeline() path.
    let sessionLayout: 'encoder-decoder' | 'single' | 'nemotron-rnnt' | 'parakeet-tdt' | 'cohere-transcribe' | 'tinyasr' | undefined;
    try {
        const { MODEL_CATALOG } = require('./modelManager');
        sessionLayout = MODEL_CATALOG.find((m: any) => m.id === modelId)?.sessionLayout;
    } catch {
        sessionLayout = undefined;
    }
    // Parakeet TDT: the folder chosen above decides the engine. Its CoreML
    // repo (only ever chosen on a Mac that can use the Neural Engine) runs on
    // the helper; the ONNX files under the id run on the CPU, as before.
    // Best-effort like the lookups above: a failure means the ONNX engine.
    let parakeetBackend: { parakeetBackend: 'coreml-ane'; aneHelperPath: string } | undefined;
    if (sessionLayout === 'parakeet-tdt') {
        try {
            const { parakeetCoreMlModelForRepo, resolveParakeetBackend } = require('./parakeet/aneBackend');
            const resolved = resolveParakeetBackend();
            if (parakeetCoreMlModelForRepo(sourceRepoId)?.modelId === modelId
                && resolved.backend === 'coreml-ane' && resolved.helperPath) {
                parakeetBackend = { parakeetBackend: 'coreml-ane', aneHelperPath: resolved.helperPath };
            }
        } catch {
            parakeetBackend = undefined;
        }
    }
    return {
        type: 'init',
        modelId,
        ...(sourceRepoId !== modelId ? { sourceRepoId } : {}),
        ...(parakeetBackend ?? {}),
        ...(resumableFiles.length > 0 ? { resumableFiles } : {}),
        ...(isWhisperEncoderModel(modelId, sessionLayout)
            ? { intraOpThreads: getBoundedOnnxSessionOptions('whisper-encode').intraOpNumThreads }
            : {}),
        cacheDir,
        // Nemotron and Parakeet TDT opt OUT of the platform accelerator — see
        // resolveNemotronExecutionProviders() / resolveParakeetExecutionProviders()
        // for the measurements.
        executionProviders: sessionLayout === 'nemotron-rnnt'
            ? resolveNemotronExecutionProviders(executionProviders)
            : sessionLayout === 'parakeet-tdt'
                ? resolveParakeetExecutionProviders(executionProviders)
                : sessionLayout === 'cohere-transcribe'
                    ? resolveCohereExecutionProviders(executionProviders)
                    // TinyASR has no ONNX session; it runs on the CPU in the native module.
                    : sessionLayout === 'tinyasr'
                        ? ['cpu']
                        : executionProviders,
        dtype,
        expectedBytes,
        useExternalDataFormat,
        sessionLayout,
    };
}

/**
 * Whisper and Distil-Whisper, the models whose encoder pads every call to 30 s
 * and so gets the multi-thread default (see OnnxWorkload 'whisper-encode').
 * Moonshine, Parakeet and Nemotron are excluded.
 */
export function isWhisperEncoderModel(
    modelId: string,
    sessionLayout?: 'encoder-decoder' | 'single' | 'nemotron-rnnt' | 'parakeet-tdt' | 'cohere-transcribe' | 'tinyasr',
): boolean {
    if (sessionLayout && sessionLayout !== 'encoder-decoder') return false;
    return /(^|\/)(distil-)?whisper[-/]/i.test(modelId);
}

/**
 * Nemotron (sessionLayout 'nemotron-rnnt') runs CPU-only, ignoring the
 * platform accelerator every other model uses.
 *
 * The ['coreml','cpu'] default was tuned for Whisper/Distil — single
 * encoder-decoder transformer graphs. Nemotron is a three-session RNN-T, and
 * CoreML is a straight loss on it in BOTH directions. Measured on an M-series
 * (10 cores / 4 performance), int4 export, 2.46s fixture, median of 3 after a
 * warmup run, identical transcript in every configuration:
 *
 *   coreml+cpu   load 6436ms   infer 1158ms   RTF 0.470
 *   cpu          load  363ms   infer  936ms   RTF 0.380
 *
 * CoreML costs ~6.1s of graph compilation at load and still runs inference
 * ~24% slower. The reason is visible in the app's own startup log: CoreML
 * partitions the encoder into 369 fragments (971 of 1891 nodes supported) and
 * the 13-node decoder/joint graphs into 3 fragments each. Every fragment
 * boundary is a CPU<->CoreML copy, and the RNN-T decode loop crosses them
 * per symbol rather than once per chunk. This is the documented ORT failure
 * mode for heavily-partitioned graphs, and it is why the upstream reference
 * implementation of this exact export ships CPU-only ("no GPU required").
 *
 * `platformProviders` is accepted (not just ignored) so a platform that never
 * offered an accelerator still gets its own list rather than a hardcoded one.
 */
export function resolveNemotronExecutionProviders(platformProviders: string[]): string[] {
    const cpuOnly = platformProviders.filter(p => p === 'cpu');
    return cpuOnly.length > 0 ? cpuOnly : ['cpu'];
}

/**
 * Parakeet TDT (sessionLayout 'parakeet-tdt') runs CPU-only for the same
 * reason as Nemotron: a three-session transducer whose decode loop crosses
 * every CoreML fragment boundary per symbol. Measured on an M4 (int8 export,
 * two fresh processes per config, warm = median of 5, identical transcripts):
 *
 *   coreml+cpu   load 3.6s    warm 280ms (5.7s clip)   657ms (13.2s clip)
 *   cpu          load 0.76s   warm 144ms               379ms
 *
 * CoreML partitions the int8 encoder into 344 fragments (1404 of 3249 nodes).
 * DirectML was never measured for this export, so Windows takes the measured
 * CPU path too rather than an untested accelerator.
 */
export function resolveParakeetExecutionProviders(platformProviders: string[]): string[] {
    return resolveNemotronExecutionProviders(platformProviders);
}

/**
 * Cohere Transcribe 2 (sessionLayout 'cohere-transcribe') runs CPU-only on
 * every platform. Its decoder runs once per token, the pattern that made
 * CoreML a loss for the two transducers above, and neither CoreML nor
 * DirectML was measured for these exports. The engine loads its
 * sessions on the CPU itself; this keeps the init message saying the same.
 */
export function resolveCohereExecutionProviders(platformProviders: string[]): string[] {
    return resolveNemotronExecutionProviders(platformProviders);
}

/**
 * Apple Silicon dtype override — lets a user opt back to uniform fp32 if
 * the new per-module q8 default regresses WER on their hardware. Read from
 * SettingsManager (`whisperAppleSiliconDtype`); missing/unknown → the new
 * per-module default. Returns null on SettingsManager unavailable (test
 * contexts) so the resolver falls through to its own default.
 */
function resolveAppleSiliconDtype(): string | Record<string, string> | null {
    try {
        // Lazy require: SettingsManager touches electron's app, which isn't
        // available in unit-test contexts. Any throw here means "no override".
        const { SettingsManager } = require('../../services/SettingsManager');
        const raw = SettingsManager.getInstance().get('whisperAppleSiliconDtype');
        if (raw === 'fp32' || raw === 'q8' || raw === 'q4' || raw === 'int8') {
            return 'fp32';
        }
        if (raw === 'mixed') {
            return WHISPER_SAFE_DTYPE;
        }
        return null; // unknown / not set → caller uses its default
    } catch {
        return null;
    }
}

export function resolveInferenceConfig(): InferenceConfig {
    const { platform, arch } = process;

    if (platform === 'darwin' && arch === 'arm64') {
        // Apple Silicon — CoreML uses Metal GPU + ANE. Default changed in
        // 2026-07 from uniform fp32 → mixed per-module (fp32 encoder + q8
        // decoders), matching every other platform. The q8 decoder is the
        // dominant speed win and modern CoreML handles the mixed-precision
        // graph cleanly. A user can override back to fp32 via the
        // `whisperAppleSiliconDtype` setting if their WER regresses.
        const override = resolveAppleSiliconDtype();
        return {
            executionProviders: ['coreml', 'cpu'],
            dtype: override ?? WHISPER_SAFE_DTYPE,
        };
    }

    if (platform === 'win32') {
        // Windows — DirectML over NVIDIA / AMD / Intel GPUs. Per-module dtype
        // gives best accuracy/speed tradeoff for the larger Whisper/Distil
        // checkpoints; DirectML handles mixed precision via session options.
        return { executionProviders: ['dml', 'cpu'], dtype: WHISPER_SAFE_DTYPE };
    }

    // Intel Mac, Linux, unknown — CPU. Per-module gives a real speedup on
    // decoder-heavy inference without sacrificing encoder accuracy.
    return { executionProviders: ['cpu'], dtype: WHISPER_SAFE_DTYPE };
}
