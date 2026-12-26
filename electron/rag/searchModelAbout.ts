import type { LocalModelAbout } from '../utils/onnxWorkerShutdown';
import { findEmbeddingCatalogModel } from './embeddingModelCatalog';
import { BUILT_IN_RERANKER, RERANKER_MODEL_CATALOG } from './rerankerModelCatalog';

const mb = (bytes: number | undefined): number | undefined => (bytes ? Math.round(bytes / 1048576) : undefined);

/** What the reports say of a local search model: catalogue values only, never a path. Never throws. */
export function embedModelAbout(catalogId: string): LocalModelAbout {
  try {
    const m = findEmbeddingCatalogModel(catalogId);
    return m ? { id: m.id, runtime: m.runtime, sizeMb: mb(m.bytes) } : { id: 'custom' };
  } catch { return { id: 'custom' }; }
}

/** `modelId` as LocalReranker holds it: a catalogue model's repo, or the built-in one's. */
export function rerankModelAbout(modelId: string, precision?: string): LocalModelAbout {
  try {
    if (modelId === BUILT_IN_RERANKER.modelId) return { id: BUILT_IN_RERANKER.id, runtime: 'onnx', precision };
    const m = RERANKER_MODEL_CATALOG.find((x) => x.id === modelId || x.repo === modelId || (x as { modelId?: string }).modelId === modelId);
    return m ? { id: m.id, runtime: 'onnx', precision, sizeMb: mb(m.bytes) } : { id: 'custom', runtime: 'onnx', precision };
  } catch { return { id: 'custom' }; }
}

/** A llama.cpp reranker, by the catalogue file its path ends in. */
export function ggufRerankModelAbout(modelPath: string): LocalModelAbout {
  try {
    const file = String(modelPath).split(/[\\/]/).pop();
    const m = RERANKER_MODEL_CATALOG.find((x) => x.runtime === 'gguf' && x.files.some((f) => f.repoPath.split('/').pop() === file));
    return { id: m ? m.id : 'custom', runtime: 'gguf', ...(m ? { sizeMb: mb(m.bytes) } : {}) };
  } catch { return { id: 'custom', runtime: 'gguf' }; }
}
