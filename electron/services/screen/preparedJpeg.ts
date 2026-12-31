// The JPEG a screenshot is uploaded as, made once and ahead of time (2026-11-06).
//
// Every send used to re-read the PNG a capture wrote, decode it, resize it and
// encode it as JPEG before the upload could start. The bytes for a given file
// and size are always the same, so they are made here once: right after ⌘/Ctrl+H
// (prewarm, in the background while the user types) and reused by the send.
// Natively API and the built-in vision adapters each ask for their own size, so
// both are kept.
//
// Shared by macOS and Windows: sharp runs off the main thread on both.

import fs from 'node:fs';
import path from 'node:path';
import sharp from '../../utils/lazySharp';
import { visionImageEdge } from '../../utils/phoneImage';

export interface JpegSpec {
  /** Longest edge in px; smaller images are never enlarged. */
  edge: number;
  quality: number;
}

/** What streamWithNatively / generateWithNatively upload (Natively API). */
export const NATIVELY_API_JPEG: JpegSpec = { edge: 1920, quality: 85 };
/** What processImage uploads for a screen capture when not shrinking (built-in adapters). */
export const SCREEN_CAPTURE_JPEG: JpegSpec = { edge: visionImageEdge({ phoneImage: false, shrink: false }), quality: 80 };

export type JpegEncoder = (filePath: string, spec: JpegSpec) => Promise<Buffer>;

const MAX_ENTRIES = 24;
const entries = new Map<string, Promise<Buffer>>();

// From the file's BYTES, not its path (2026-11-06): libvips can keep a file it
// opened by path in its operation cache, and on Windows an open file cannot be
// deleted, so the screenshot queue's unlinks would fail (quietly) and old
// screenshots stay on disk. The prewarm opens every capture, twice.
const encodeWithSharp: JpegEncoder = async (filePath, { edge, quality }) =>
  sharp(await fs.promises.readFile(filePath))
    .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality })
    .toBuffer();

// ── Second encoder: Electron's own nativeImage (2026-12-02) ──────────────────
// When sharp could not encode a capture, every caller fell back to sending the
// raw file, and skipped it when it was over 500 KB, which a retina PNG always
// is. The question then went out WITHOUT its screenshot and was answered blind.
// nativeImage decodes PNG and JPEG and encodes JPEG on macOS and Windows alike,
// and does not depend on sharp or on any native module of ours, so a capture
// sharp chokes on still gets its JPEG.

/** The slice of Electron's nativeImage this needs (injectable for tests). */
export interface NativeImageLike {
  createFromBuffer(buf: Buffer): {
    isEmpty(): boolean;
    getSize(): { width: number; height: number };
    resize(opts: { width: number; height: number; quality?: 'good' | 'better' | 'best' }): ReturnType<NativeImageLike['createFromBuffer']>;
    toJPEG(quality: number): Buffer;
  };
}

/** Electron's nativeImage, or null outside Electron (plain Node / ELECTRON_RUN_AS_NODE tests). */
function electronNativeImage(): NativeImageLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ni = require('electron')?.nativeImage;
    return ni && typeof ni.createFromBuffer === 'function' ? ni : null;
  } catch {
    return null;
  }
}

/** Same contract as the sharp encoder: longest edge ≤ spec.edge, never enlarged, JPEG at spec.quality. */
export async function encodeWithNativeImage(
  filePath: string,
  { edge, quality }: JpegSpec,
  nativeImageImpl: NativeImageLike | null = electronNativeImage(),
): Promise<Buffer> {
  if (!nativeImageImpl) throw new Error('nativeImage is not available outside Electron');
  const img = nativeImageImpl.createFromBuffer(await fs.promises.readFile(filePath));
  if (img.isEmpty()) throw new Error('nativeImage could not decode the image');
  const { width, height } = img.getSize();
  const scale = Math.min(1, edge / Math.max(width, height));
  const sized = scale < 1
    ? img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' })
    : img;
  return sized.toJPEG(quality);
}

/**
 * `primary`, and `fallback` when it fails. Rejects with the PRIMARY's error when
 * both fail, so a caller's own last resort and its logging behave as before.
 */
export function jpegEncoderWithFallback(primary: JpegEncoder, fallback: JpegEncoder): JpegEncoder {
  return async (filePath, spec) => {
    try {
      return await primary(filePath, spec);
    } catch (primaryErr: any) {
      try {
        const buf = await fallback(filePath, spec);
        console.warn(`[preparedJpeg] sharp could not encode a screenshot (${primaryErr?.message ?? primaryErr}); made its JPEG with nativeImage instead`);
        return buf;
      } catch {
        throw primaryErr;
      }
    }
  };
}

const defaultEncoder: JpegEncoder = jpegEncoderWithFallback(encodeWithSharp, (p, spec) => encodeWithNativeImage(p, spec));

/**
 * A PNG or JPEG by its first bytes. Both encoders read these, so when the
 * encode failed on one, the file itself is broken (a truncated or corrupt
 * capture) and sending it raw only gets an unreadable image back from the API:
 * live 2026-12-03, a 2 KB corrupt PNG drew ai_unavailable on every vision
 * retry and the press timed out with no answer. Callers report it as not
 * attached instead. Other types keep the raw fallback.
 */
export function isPngOrJpeg(buf: Buffer): boolean {
  const png = buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a;
  const jpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  return png || jpeg;
}

/** Size + mtime ride in the key, so a file rewritten under the same name is never served stale. */
function keyFor(filePath: string, spec: JpegSpec): string | null {
  try {
    const st = fs.statSync(filePath);
    return `${path.resolve(filePath)}|${st.size}|${st.mtimeMs}|${spec.edge}|${spec.quality}`;
  } catch {
    return null;
  }
}

/**
 * The JPEG for `filePath` at `spec`: the prewarmed one when there is one,
 * otherwise encoded now (and kept). Rejects exactly as an uncached encode
 * would, so callers keep their own fallbacks; a failure is never cached.
 */
export function preparedJpeg(filePath: string, spec: JpegSpec, encode: JpegEncoder = defaultEncoder): Promise<Buffer> {
  const key = keyFor(filePath, spec);
  if (!key) return encode(filePath, spec);
  const hit = entries.get(key);
  if (hit) {
    entries.delete(key);
    entries.set(key, hit);
    return hit;
  }
  const job = encode(filePath, spec);
  entries.set(key, job);
  job.catch(() => {
    if (entries.get(key) === job) entries.delete(key);
  });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
  return job;
}

/** Start the upload JPEGs for a fresh capture. Fire-and-forget; errors surface at send time. */
export function prewarmPreparedJpeg(
  filePath: string,
  specs: JpegSpec[] = [NATIVELY_API_JPEG, SCREEN_CAPTURE_JPEG],
  encode: JpegEncoder = defaultEncoder,
): void {
  for (const spec of specs) preparedJpeg(filePath, spec, encode).catch(() => {});
}

/** Tests only. */
export function __resetPreparedJpegForTests(): void {
  entries.clear();
}
