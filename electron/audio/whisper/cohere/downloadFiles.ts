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
// Where from: the pinned commit. Should that commit ever be gone from the repo
// (its history rewritten), the repo's `main` branch is used instead, but only
// if every file still to fetch has the pinned content hash there, so the
// bytes are the ones this engine was measured with. Otherwise the download
// stops with a sentence that says so (COHERE_SOURCE_UNAVAILABLE, which
// loadFailure.ts turns into "update Natively"), not with a retry that cannot
// work. A repo that is deleted or made private has no fallback here.
//
// Plain fetch + node:fs, the same on macOS and Windows.

import path from 'path';
import { downloadParakeetFiles } from '../parakeet/downloadFiles';
import { downloadModelFilesResumable, type ResumableDownloadOptions } from '../resumableDownload';
import { WhisperProgressAggregator } from '../whisperProgressAggregator';
import {
  cohereModelBytes,
  cohereModelFileSet,
  firstIncompleteCohereFile,
  incompleteCohereFiles,
  type CohereModelFile,
  type CohereModelFileSet,
} from './modelFiles';

/** Start of the error for files that cannot be fetched from where this version looks (see loadFailure.ts). */
export const COHERE_SOURCE_UNAVAILABLE = 'model files are no longer published';

const FALLBACK_REVISION = 'main';
const HEAD_TIMEOUT_MS = 30_000;

function resolveUrl(repo: string, revision: string, file: string): string {
  return `https://huggingface.co/${repo}/resolve/${encodeURIComponent(revision)}/${file.split('/').map(encodeURIComponent).join('/')}`;
}

/** The content hash in a Hugging Face `resolve` answer, without quotes or the weak-validator mark. */
function reportedEtag(res: Response): string | null {
  const raw = res.headers.get('x-linked-etag') ?? res.headers.get('etag');
  return raw ? raw.replace(/^W\//, '').replace(/"/g, '') : null;
}

/**
 * True when an answer is Hugging Face's own, by the headers it puts on every
 * `resolve` answer (seen 2026-12-16: `x-repo-commit` on a found or missing
 * file, `x-error-code: EntryNotFound` on a missing file or commit,
 * `x-error-message` on the 401 of a missing repo). A company web filter, a
 * captive portal or a proxy answering 403 or 404 in its place has none of
 * them, and must not be read as "the publisher removed the files".
 */
function isHubAnswer(res: Response): boolean {
  return ['x-repo-commit', 'x-error-code', 'x-error-message', 'x-linked-etag'].some((name) => res.headers.has(name));
}

/**
 * The revision to download `missing` from: the pinned commit, or `main` when
 * the commit is gone and `main` holds the same bytes.
 *
 * One HEAD at the pinned commit decides. Redirects are not followed: the
 * answer wanted is Hugging Face's own (status and hash), not the CDN's.
 *   - Hugging Face's 404: the commit is gone. Each missing file is then asked
 *     for on `main` and must report its pinned hash.
 *   - Hugging Face's 401 / 403: the repo itself is gone, private or gated.
 *   - anything else: the pinned commit, and the downloaders report or retry
 *     whatever is wrong. That covers a network failure, a busy server, and a
 *     401 / 403 / 404 that something between this computer and Hugging Face
 *     sent (see isHubAnswer), which stays a connection problem.
 */
export async function resolveCohereDownloadRevision(
  set: CohereModelFileSet,
  missing: readonly CohereModelFile[],
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (missing.length === 0) return set.revision;
  const head = (revision: string, file: CohereModelFile) => fetchImpl(resolveUrl(set.repo, revision, file.path), {
    method: 'HEAD',
    redirect: 'manual',
    signal: AbortSignal.timeout(HEAD_TIMEOUT_MS),
  });

  let pinned: Response;
  try {
    pinned = await head(set.revision, missing[0]);
  } catch {
    return set.revision;
  }
  if (!isHubAnswer(pinned)) return set.revision;
  if (pinned.status === 401 || pinned.status === 403) {
    throw new Error(`${COHERE_SOURCE_UNAVAILABLE}: ${set.repo} answered HTTP ${pinned.status}`);
  }
  if (pinned.status !== 404) return set.revision;

  for (const file of missing) {
    // A network failure here is a download failure like any other: it throws
    // as fetch's own error and the user can try again.
    const res = await head(FALLBACK_REVISION, file);
    if (res.status === 429 || res.status >= 500 || !isHubAnswer(res)) throw new Error(`HTTP ${res.status} for ${file.path}`);
    if (reportedEtag(res) !== file.etag) {
      throw new Error(
        `${COHERE_SOURCE_UNAVAILABLE}: ${set.repo} no longer has commit ${set.revision.slice(0, 7)}, ` +
        `and ${file.path} on its main branch is a different file (HTTP ${res.status})`,
      );
    }
  }
  return FALLBACK_REVISION;
}

export interface CohereDownloadDeps {
  downloadSmallFiles?: typeof downloadParakeetFiles;
  downloadLargeFiles?: (opts: ResumableDownloadOptions) => Promise<void>;
  /** Size of a file on disk, -1 when missing (see firstIncompleteCohereFile). */
  sizeOf?: (filePath: string) => number;
  /** For the one check of where to download from (resolveCohereDownloadRevision). */
  fetchImpl?: typeof fetch;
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
  const missing = incompleteCohereFiles(modelDir, modelId, deps.sizeOf);
  if (missing.length === 0) {
    onProgress(100);
    return modelDir;
  }
  const revision = await resolveCohereDownloadRevision(set, missing, deps.fetchImpl);

  const small = set.files.filter((f) => !isOnnxFile(f.path));
  const large = set.files.filter((f) => isOnnxFile(f.path));

  // Small files first: a repo that cannot be reached fails here, in a second,
  // before any large transfer starts.
  await (deps.downloadSmallFiles ?? downloadParakeetFiles)(
    modelDir,
    {
      repo: set.repo,
      revision,
      files: small.map((f) => ({ path: f.path, approxBytes: f.bytes, bytes: f.bytes })),
    },
    () => { /* under 2 MB of a 0.8-2.2 GB download: not worth a progress step */ },
  );

  const aggregator = new WhisperProgressAggregator(cohereModelBytes(modelId));
  let lastPct = -1;
  await (deps.downloadLargeFiles ?? downloadModelFilesResumable)({
    cacheDir,
    repo: set.repo,
    revision,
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
