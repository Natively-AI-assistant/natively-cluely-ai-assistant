// electron/audio/whisper/tinyasr/install.ts
//
// Downloads a TinyASR pack and unpacks it on disk.
//
// The files are published gzipped. They are unpacked once, here, so that a load
// can read the model piece by piece from disk: unpacking it at every load would
// hold 35 to 50 MB more in memory beside the loaded model. On disk the unpacked
// files are 4 to 16 MB larger per pack, and the gzipped ones are removed.

import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { pipeline } from 'stream/promises';
import { downloadParakeetFiles } from '../parakeet/downloadFiles';
import { isTinyAsrFileInstalled, tinyAsrFiles, tinyAsrInstalledPath, tinyAsrPack, TINYASR_REPO, TINYASR_REVISION, type TinyAsrFile } from './packs';

type Download = typeof downloadParakeetFiles;

/**
 * Fetches and unpacks only what is missing; a complete install returns at once.
 * `files` is the pack's own list unless a test brings another.
 */
export async function installTinyAsrFiles(
  modelDir: string,
  modelId: string,
  onProgress: (pct: number) => void,
  download: Download = downloadParakeetFiles,
  files?: readonly TinyAsrFile[],
): Promise<void> {
  const pack = tinyAsrPack(modelId);
  if (!pack) throw new Error(`Unknown TinyASR model: ${modelId}`);
  const missing = (files ?? tinyAsrFiles(pack)).filter((f) => !isTinyAsrFileInstalled(modelDir, f));
  if (missing.length === 0) return;
  await download(
    modelDir,
    {
      repo: TINYASR_REPO,
      revision: TINYASR_REVISION,
      files: missing.map((f) => ({ path: f.path, approxBytes: f.bytes, bytes: f.bytes })),
    },
    onProgress,
  );
  for (const f of missing) await unpack(modelDir, f);
}

async function unpack(modelDir: string, file: TinyAsrFile): Promise<void> {
  const packed = path.join(modelDir, ...file.path.split('/'));
  const target = tinyAsrInstalledPath(modelDir, file);
  // Renamed into place when complete: a stop halfway leaves no short model.
  const part = `${target}.part`;
  try {
    const hash = createHash('sha256');
    await pipeline(
      fs.createReadStream(packed),
      async function* (chunks: AsyncIterable<Buffer>) { for await (const c of chunks) { hash.update(c); yield c; } },
      zlib.createGunzip(),
      fs.createWriteStream(part),
    );
    const size = fs.statSync(part).size;
    if (size !== file.unpackedBytes) throw new Error(`${size} bytes instead of ${file.unpackedBytes}`);
    // The size alone also fits a file that is not the published one.
    if (hash.digest('hex') !== file.sha256) throw new Error('not the published file');
  } catch (e: any) {
    fs.rmSync(part, { force: true });
    // A full disk or a locked file says nothing about the download.
    if (e?.code && !String(e.code).startsWith('Z_')) throw e;
    fs.rmSync(packed, { force: true });
    // "invalid model" is what loadFailure.ts reads as damaged files.
    throw new Error(`invalid model ${file.path}: ${e?.message ?? e}`);
  }
  fs.renameSync(part, target);
  fs.rmSync(packed, { force: true });
}
