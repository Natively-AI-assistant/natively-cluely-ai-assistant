// electron/audio/whisper/cohere/modelFiles.ts
//
// The files of each Cohere Transcribe 2 export the engine loads, pinned to one
// commit of its Hugging Face repo with exact sizes (Hugging Face tree API,
// 2026-12-16).
//
// Both are onnx-community's exports of Cohere's Apache-2.0 weights
// (CohereLabs/cohere-transcribe-2.0 and -nano). The files for word timestamps
// (alignment_tokenizer/) are not fetched; the app does not use them.
//
// Which precision of each graph, measured with this engine on the 28 clips
// Cohere publishes reference transcripts for (tests/samples.json in the two
// CohereLabs repos; 14 languages, 488 s), onnxruntime-node 1.22.0, Apple M4,
// 2026-12-16. "Differs" is the share of words (characters for ja/ko/zh) that
// differ from Cohere's own reference output:
//
//   Nano  full precision, both graphs    1.9 GB   differs 0.00%  (28/28 exact)
//   Nano  4-bit encoder + full decoder   790 MB   differs 0.91%   <- used
//   Nano  4-bit, both graphs             520 MB   differs 2.73%
//   Nano  full encoder + 4-bit decoder   1.5 GB   differs 8.20%
//   2B    4-bit, both graphs             2.2 GB   differs 0.55%   <- used
//
// The first row is the check that the engine itself is exact. Nano uses the
// combination that stayed closest to the reference without the 1.5 GB
// full-precision encoder; it ran at the same speed as the all-4-bit files and
// costs 270 MB more. This is 28 clips, about a thousand words: the rows differ
// by a handful of words and one Chinese proper name, so they rank the choices
// and do not measure accuracy. The fourth row was not looked into further.
// The 2B model's full-precision encoder is 8 GB, so only its 4-bit files were
// run. The q4f16 files were not tried on either model.
//
// The commit is pinned so the sizes below stay true: a file on disk of any
// other size is an unfinished or damaged download, and the model does not
// count as installed. To move to a newer export, change the revision, the
// sizes and the hashes together, and run the real-model test again.
//
// Pure module: fs and path only. modelManager.ts imports it for the install
// check; the worker imports it through downloadFiles.ts.

import fs from 'fs';
import path from 'path';

export const COHERE_TRANSCRIBE_2_NANO_ID = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';
export const COHERE_TRANSCRIBE_2_ID = 'onnx-community/cohere-transcribe-2.0-ONNX';

export interface CohereModelFile {
  /** Path inside the repo, and under the model's folder. */
  path: string;
  bytes: number;
  /**
   * The content hash Hugging Face reports for the file (`x-linked-etag`): the
   * SHA-256 of an ONNX file, the git blob SHA-1 of a JSON file. All 13 were
   * checked on 2026-12-16 against the copies the measurements above were made
   * with (shasum -a 256, git hash-object). It is
   * what lets a download fall back to the repo's `main` branch if the pinned
   * commit is ever gone (see resolveCohereDownloadRevision in downloadFiles.ts):
   * same hash, same bytes.
   */
  etag: string;
}

export interface CohereModelFileSet {
  repo: string;
  revision: string;
  /** The encoder graph, one of `files`. Its weights are the `_data` files beside it. */
  encoder: string;
  /** The merged decoder graph, one of `files`. */
  decoder: string;
  files: readonly CohereModelFile[];
}

const ENCODER_Q4 = 'onnx/encoder_model_q4.onnx';
const DECODER_Q4 = 'onnx/decoder_model_merged_q4.onnx';
const DECODER_FULL = 'onnx/decoder_model_merged.onnx';
export const COHERE_CONFIG_FILE = 'config.json';
export const COHERE_TOKENIZER_FILE = 'tokenizer.json';

export const COHERE_TRANSCRIBE_MODELS: Readonly<Record<string, CohereModelFileSet>> = {
  [COHERE_TRANSCRIBE_2_NANO_ID]: {
    repo: COHERE_TRANSCRIBE_2_NANO_ID,
    revision: '772ddbc4c50b683b944afd58dc48e1bbc9040797',
    encoder: ENCODER_Q4,
    decoder: DECODER_FULL,
    files: [
      { path: COHERE_CONFIG_FILE, bytes: 2_312, etag: 'c4e70bb4092cbad2c05e6ea941b561a016a6ecb3' },
      { path: COHERE_TOKENIZER_FILE, bytes: 1_816_684, etag: '16371a71ddd4380f565fff11ee3faed9a746fc43' },
      { path: DECODER_FULL, bytes: 221_153, etag: '552be5e31f910f9b3e1390a51d8ba2725270d1929bbd0309a8056bcf911f620d' },
      { path: `${DECODER_FULL}_data`, bytes: 402_706_432, etag: 'fd946804c6e097b9d5119455544b58a571d1257e6307b285312d681aedf1675f' },
      { path: ENCODER_Q4, bytes: 963_817, etag: '785079b9d128be0c60875457f9d532d54a3877f9872a508618951c5806341030' },
      { path: `${ENCODER_Q4}_data`, bytes: 423_022_036, etag: '455bd3e0856f847048a851f46bdbd1ae1b4e270ba2b1f0e9268bfc94a5e4cfaa' },
    ],
  },
  [COHERE_TRANSCRIBE_2_ID]: {
    repo: COHERE_TRANSCRIBE_2_ID,
    revision: '03597dd031704c6ca168d70cfe7026176dd952b5',
    encoder: ENCODER_Q4,
    decoder: DECODER_Q4,
    files: [
      { path: COHERE_CONFIG_FILE, bytes: 2_314, etag: '8f1b5c6e8008494ae7e635071870427661fc6831' },
      { path: COHERE_TOKENIZER_FILE, bytes: 1_816_684, etag: '16371a71ddd4380f565fff11ee3faed9a746fc43' },
      { path: DECODER_Q4, bytes: 455_346, etag: '3feaf38843453f8d214ebfa74fe71fae1f2e34bdbc1a42a4568f53ff6599fb7d' },
      { path: `${DECODER_Q4}_data`, bytes: 161_583_104, etag: '02df5f34e56c9df9731cb07df306f28893d20eeb0f6a605296be9084b0792e3c' },
      { path: ENCODER_Q4, bytes: 2_067_265, etag: '34dbbc4dff74a1cf1e419f65494bad993953e125fa385cf9f32cf12a008773bf' },
      { path: `${ENCODER_Q4}_data`, bytes: 1_073_694_164, etag: '6e94aa110c11a693595ddbd338454807fb67af1b7c7d4f3113008b278bd3422f' },
      { path: `${ENCODER_Q4}_data_1`, bytes: 1_047_756_800, etag: '8b083a54bbb5f4acdb043a2465b09b1c3a9fa11807f6bf5d629ba82eeb06f5e7' },
    ],
  },
};

export function cohereModelFileSet(modelId: string): CohereModelFileSet {
  const set = COHERE_TRANSCRIBE_MODELS[modelId];
  if (!set) throw new Error(`Unknown Cohere Transcribe model: ${modelId}`);
  return set;
}

/** Total download size in bytes. */
export function cohereModelBytes(modelId: string): number {
  return cohereModelFileSet(modelId).files.reduce((sum, f) => sum + f.bytes, 0);
}

/** Size of a file in bytes, -1 when it cannot be read. */
function fileSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return -1;
  }
}

/** Every file that is missing or not its exact size. */
export function incompleteCohereFiles(
  modelDir: string,
  modelId: string,
  sizeOf: (filePath: string) => number = fileSize,
): CohereModelFile[] {
  return cohereModelFileSet(modelId).files.filter((file) => sizeOf(path.join(modelDir, ...file.path.split('/'))) !== file.bytes);
}

/**
 * The first file that is missing or not its exact size, or null when the model
 * is complete. `sizeOf` is the test seam: the real files are up to 1 GB each.
 */
export function firstIncompleteCohereFile(
  modelDir: string,
  modelId: string,
  sizeOf: (filePath: string) => number = fileSize,
): CohereModelFile | null {
  for (const file of cohereModelFileSet(modelId).files) {
    if (sizeOf(path.join(modelDir, ...file.path.split('/'))) !== file.bytes) return file;
  }
  return null;
}

/** Every file is present at its exact size. */
export function isCohereModelCached(
  modelDir: string,
  modelId: string,
  sizeOf: (filePath: string) => number = fileSize,
): boolean {
  if (!COHERE_TRANSCRIBE_MODELS[modelId]) return false;
  return firstIncompleteCohereFile(modelDir, modelId, sizeOf) === null;
}
