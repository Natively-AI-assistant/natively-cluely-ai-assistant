import type { LocalModelAbout } from '../../utils/onnxWorkerShutdown';

/** The parts of a speech worker's init message the reports say something about. */
interface InitParts {
  dtype?: string | Record<string, string>;
  intraOpThreads?: number;
  sessionLayout?: string;
  parakeetBackend?: string;
}

/** "fp32", or per part: "encoder_model=fp32 decoder_model_merged=q8". */
export function precisionWord(dtype: unknown): string | undefined {
  if (typeof dtype === 'string') return dtype;
  if (!dtype || typeof dtype !== 'object') return undefined;
  return Object.entries(dtype as Record<string, unknown>).map(([part, p]) => `${part}=${String(p)}`).join(' ') || undefined;
}

/**
 * What the reports say of a local speech model: catalogue values and the
 * parameters its worker gets, never a path. Never throws.
 */
export function speechModelAbout(modelId: string, init?: () => unknown): LocalModelAbout {
  try {
    // Late: modelManager imports electron, which some callers load without.
    const { MODEL_CATALOG } = require('./modelManager') as typeof import('./modelManager');
    const info = MODEL_CATALOG.find((m) => m.id === modelId);
    if (!info) return { id: 'custom', runtime: 'onnx' };
    let m: InitParts = {};
    try { m = (init?.() ?? {}) as InitParts; } catch { /* the id and size still go */ }
    // These layouts carry their precision in their own files; our dtype does not apply.
    const ownFiles = !!m.sessionLayout && m.sessionLayout !== 'encoder-decoder' && m.sessionLayout !== 'single';
    return {
      id: info.id,
      runtime: m.parakeetBackend === 'coreml-ane' ? 'coreml' : info.sessionLayout === 'tinyasr' ? 'native' : 'onnx',
      sizeMb: info.sizeMb,
      ...(ownFiles || !m.dtype ? {} : { precision: precisionWord(m.dtype) }),
      ...(typeof m.intraOpThreads === 'number' ? { threads: m.intraOpThreads } : {}),
    };
  } catch {
    return { id: 'custom' };
  }
}
