// electron/audio/whisper/cohere/downloadFiles.ts
//
// Downloads one Cohere Transcribe 2 export (see modelFiles.ts) into
// `<cacheDir>/<repo>/`, the folder the install check reads.
//
// The ONNX files (up to 1 GB each, 2.2 GB for the 2B model) go through the
// resumable downloader: a dropped connection keeps what arrived and the next
// attempt asks for the rest. The two small JSON files go through the
// whole-file downloader Parakeet uses, which checks them against the pinned
// size. Both write to a temporary name and rename, so a file under its real
// name is complete.
//
// Plain fetch + node:fs, the same on macOS and Windows.

import path from 'path';
import { downloadParakeetFiles } from '../parakeet/downloadFiles';
import { downloadModelFilesResumable, type ResumableDownloadOptions } from '../resumableDownload';
import { WhisperProgressAggregator } from '../whisperProgressAggregator';
import { cohereModelBytes, cohereModelFileSet, firstIncompleteCohereFile } from './modelFiles';

export interface CohereDownloadDeps {
  downloadSmallFiles?: typeof downloadParakeetFiles;
  downloadLargeFiles?: (opts: ResumableDownloadOptions) => Promise<void>;
  /** Size of a file on disk, -1 when missing (see firstIncompleteCohereFile). */
  sizeOf?: (filePath: string) => number;
}

const isOnnxFile = (file: string): boolean => /\.onnx(_data(_\d+)?)?$/.test(file);

/** The model's folder under the models cache. */
export function cohereModelDir(cacheDir: string, modelId: string): string {
  return path.join(cacheDir, ...cohereModelFileSet(modelId).repo.split('/'));
}

/**
 * Fetches every file of `modelId` that is missing or incomplete. `onProgress`
 * gets whole percentages of the total download size, ending on 100. Throws
 * when a file cannot be finished or does not match its pinned size.
 */
export async function downloadCohereFiles(
  cacheDir: string,
  modelId: string,
  onProgress: (pct: number) => void,
  deps: CohereDownloadDeps = {},
): Promise<string> {
  const set = cohereModelFileSet(modelId);
  const modelDir = cohereModelDir(cacheDir, modelId);
  if (firstIncompleteCohereFile(modelDir, modelId, deps.sizeOf) === null) {
    onProgress(100);
    return modelDir;
  }

  const small = set.files.filter((f) => !isOnnxFile(f.path));
  const large = set.files.filter((f) => isOnnxFile(f.path));

  // Small files first: a repo that cannot be reached fails here, in a second,
  // before any large transfer starts.
  await (deps.downloadSmallFiles ?? downloadParakeetFiles)(
    modelDir,
    {
      repo: set.repo,
      revision: set.revision,
      files: small.map((f) => ({ path: f.path, approxBytes: f.bytes, bytes: f.bytes })),
    },
    () => { /* under 2 MB of a 0.8-2.2 GB download: not worth a progress step */ },
  );

  const aggregator = new WhisperProgressAggregator(cohereModelBytes(modelId));
  let lastPct = -1;
  await (deps.downloadLargeFiles ?? downloadModelFilesResumable)({
    cacheDir,
    repo: set.repo,
    revision: set.revision,
    files: large.map((f) => f.path),
    onProgress: (event) => {
      const { pct } = aggregator.update(event);
      if (pct === null || pct === lastPct) return;
      lastPct = pct;
      onProgress(Math.min(99, pct));
    },
  });

  const incomplete = firstIncompleteCohereFile(modelDir, modelId, deps.sizeOf);
  if (incomplete) {
    throw new Error(`Downloaded file ${incomplete.path} is missing or was truncated: expected ${incomplete.bytes} bytes`);
  }
  onProgress(100);
  return modelDir;
}
