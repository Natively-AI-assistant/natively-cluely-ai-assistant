// electron/audio/whisper/tinyasr/tinyAsrEngine.ts
//
// Runs one TinyASR language pack (packs.ts) through the library's C API,
// compiled to WebAssembly (tinyasr.wasm, made by scripts/build-tinyasr-wasm.js).
//
// Why WebAssembly and not the native module: it is one file for macOS and
// Windows, arm64 and x64, with nothing to compile, sign or unpack per system.
// It costs about half the native speed and is still far ahead of speech: an 11 s
// clip in ~0.27 s against ~0.14 s native, one thread, Apple M5 Pro (2026-12-30).
//
// Not streaming here: like Whisper and Parakeet, the open segment is transcribed
// again for each interim line, with the library's full-context pass.

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { tinyAsrPack, TINYASR_LID_FILE, TINYASR_VAD_FILE, type TinyAsrPack } from './packs';

/** The C API of include/tinyasr.h and include/tinylid.h that is used here. Pointers are byte offsets. */
interface TinyAsrExports {
  memory: { buffer: ArrayBuffer };
  tinyasr_alloc(bytes: number): number;
  tinyasr_dealloc(ptr: number, bytes: number): void;
  tinyasr_load(asr: number, asrLen: number, vad: number, vadLen: number, err: number, errLen: number): number;
  tinyasr_file_new(models: number, lang: number, beam: number, err: number, errLen: number): number;
  tinyasr_file_push(file: number, pcm: number, samples: number): void;
  tinyasr_file_finish(file: number): void;
  tinyasr_file_next(file: number): number;
  tinyasr_file_free(file: number): void;
  tinylid_load(model: number, len: number): number;
  tinylid_set_vad(model: number, vad: number, len: number): number;
  tinylid_detect(model: number, pcm: number, samples: number, candidates: number, lang: number, langLen: number, p: number): number;
}

interface Loaded {
  x: TinyAsrExports;
  models: number;
  /** 0 for a pack with one language, which has nothing to detect. */
  lid: number;
}

export interface TinyAsrWord { text: string; join?: boolean }

const SAMPLE_RATE = 16_000;
const ERR_BYTES = 512;
const LANG_BYTES = 32;
/** Beam width: 0 is the library's default (4); 1 is greedy, for interim lines. */
const BEAM_FINAL = 0;
const BEAM_PARTIAL = 1;

/**
 * Whether a final's detected language replaces the one heard before it: the
 * rule Whisper's Auto Detect uses (whisperWorker.ts), since a short clip is
 * easily misheard and one wrong switch turns a sentence into another language.
 */
export function acceptsTinyAsrLanguage(probability: number, samples: number, heardBefore: boolean): boolean {
  if (!heardBefore) return true;
  return probability >= (samples >= SAMPLE_RATE * 1.5 ? 0.5 : 0.8);
}

/**
 * The pass's words as one line. `join` marks a word written without a space
 * before it (Chinese, Japanese, Thai).
 *
 * The library ends audio that stops mid-sentence with "...". Every interim line
 * and every segment cut at a pause stops there, so it is a mark about the audio
 * and not something that was said: it is left out.
 */
export function joinTinyAsrWords(words: readonly TinyAsrWord[]): string {
  let text = '';
  for (const w of words) text += (text && !w.join ? ' ' : '') + w.text;
  return text.replace(/\s*(?:\.{3,}|…)\s*$/, '').trim();
}

/** tinyasr.wasm: beside this file, or in tinyasr/ beside the worker it is bundled into. */
export function resolveTinyAsrWasmPath(exists: (p: string) => boolean = fs.existsSync): string {
  const candidates = [path.join(__dirname, 'tinyasr', 'tinyasr.wasm'), path.join(__dirname, 'tinyasr.wasm')];
  return candidates.find((p) => exists(p)) ?? candidates[0];
}

export class TinyAsrEngine {
  private loaded: Loaded | null = null;
  /** Auto Detect: the language of the last final. */
  private heardLanguage: string | null = null;

  private constructor(
    private readonly pack: TinyAsrPack,
    private readonly modelDir: string,
    private readonly wasmPath: string,
  ) {}

  /** Loads the pack from its folder. Throws when a file is missing or damaged. */
  static create(modelDir: string, modelId: string, wasmPath: string = resolveTinyAsrWasmPath()): TinyAsrEngine {
    const pack = tinyAsrPack(modelId);
    if (!pack) throw new Error(`Unknown TinyASR model: ${modelId}`);
    const engine = new TinyAsrEngine(pack, modelDir, wasmPath);
    engine.loaded = engine.load();
    return engine;
  }

  get autoLanguage(): string | null {
    return this.heardLanguage;
  }

  /**
   * One pass over a whole segment (16 kHz mono). `language` is a code of the
   * pack (resolveTinyAsrLanguage), or null to detect it.
   */
  transcribe(audio: Float32Array, language: string | null, opts: { partial?: boolean } = {}): { text: string; language: string } {
    const loaded = (this.loaded ??= this.load());
    try {
      const lang = language ?? this.detect(loaded, audio, opts.partial === true);
      return { text: this.recognize(loaded, audio, lang, opts.partial ? BEAM_PARTIAL : BEAM_FINAL), language: lang };
    } catch (e) {
      // A trap leaves the instance's memory in an unknown state. Drop it; the
      // next segment starts on a fresh one.
      if (e instanceof WebAssembly.RuntimeError) this.loaded = null;
      throw e;
    }
  }

  private load(): Loaded {
    const x = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(fs.readFileSync(this.wasmPath))), {
      env: { now: () => performance.now() / 1000 },
    }).exports as unknown as TinyAsrExports;

    const vad = this.readModelFile(TINYASR_VAD_FILE.path);
    const models = withBytes(x, this.readModelFile(this.pack.model.path), (asrPtr, asrLen) =>
      withBytes(x, vad, (vadPtr, vadLen) =>
        withError(x, (err) => x.tinyasr_load(asrPtr, asrLen, vadPtr, vadLen, err, ERR_BYTES), 'invalid model')));

    let lid = 0;
    if (this.pack.languages.length > 1) {
      lid = withBytes(x, this.readModelFile(TINYASR_LID_FILE.path), (ptr, len) => x.tinylid_load(ptr, len));
      if (!lid || withBytes(x, vad, (ptr, len) => x.tinylid_set_vad(lid, ptr, len)) !== 0) {
        throw new Error(`invalid model ${TINYASR_LID_FILE.path}`);
      }
    }
    return { x, models, lid };
  }

  private readModelFile(file: string): Uint8Array {
    const packed = fs.readFileSync(path.join(this.modelDir, ...file.split('/')));
    try {
      return zlib.gunzipSync(packed);
    } catch (e: any) {
      // "invalid model" is what loadFailure.ts reads as damaged files.
      throw new Error(`invalid model ${file}: ${e?.message ?? e}`);
    }
  }

  private detect({ x, lid }: Loaded, audio: Float32Array, partial: boolean): string {
    const first = this.pack.languages[0];
    if (!lid) return first;
    // An interim line keeps the language of the last final, as Whisper's does.
    if (partial && this.heardLanguage) return this.heardLanguage;
    const found = withBytes(x, cString(this.pack.languages.join(',')), (candidates) =>
      withBytes(x, asBytes(audio), (pcm) =>
        withBytes(x, new Uint8Array(LANG_BYTES), (lang) =>
          withBytes(x, new Uint8Array(4), (p) => {
            // 0: no speech in the clip, or no candidate it knows.
            if (x.tinylid_detect(lid, pcm, audio.length, candidates, lang, LANG_BYTES, p) !== 1) return null;
            return { language: readString(x, lang), probability: new DataView(x.memory.buffer).getFloat32(p, true) };
          }))));
    if (!found || !this.pack.languages.includes(found.language)) return this.heardLanguage ?? first;
    if (partial) return found.language;
    if (acceptsTinyAsrLanguage(found.probability, audio.length, this.heardLanguage !== null)) this.heardLanguage = found.language;
    return this.heardLanguage ?? first;
  }

  private recognize({ x, models }: Loaded, audio: Float32Array, language: string, beam: number): string {
    const file = withBytes(x, cString(language), (lang) =>
      withError(x, (err) => x.tinyasr_file_new(models, lang, beam, err, ERR_BYTES), 'TinyASR could not start'));
    try {
      withBytes(x, asBytes(audio), (pcm) => x.tinyasr_file_push(file, pcm, audio.length));
      x.tinyasr_file_finish(file);
      const words: TinyAsrWord[] = [];
      for (let piece = x.tinyasr_file_next(file); piece; piece = x.tinyasr_file_next(file)) {
        words.push(...(JSON.parse(readString(x, piece)) as TinyAsrWord[]));
      }
      return joinTinyAsrWords(words);
    } finally {
      x.tinyasr_file_free(file);
    }
  }
}

function asBytes(audio: Float32Array): Uint8Array {
  return new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength);
}

function cString(s: string): Uint8Array {
  return new TextEncoder().encode(`${s}\0`);
}

function readString(x: TinyAsrExports, ptr: number): string {
  const memory = new Uint8Array(x.memory.buffer);
  return new TextDecoder().decode(memory.subarray(ptr, memory.indexOf(0, ptr)));
}

/** Copies `bytes` into the module's memory for the length of one call. */
function withBytes<T>(x: TinyAsrExports, bytes: Uint8Array, use: (ptr: number, len: number) => T): T {
  const ptr = x.tinyasr_alloc(bytes.length);
  if (!ptr) throw new Error('out of memory');
  // Read `memory.buffer` after the allocation: growing the memory replaces it.
  new Uint8Array(x.memory.buffer).set(bytes, ptr);
  const result = use(ptr, bytes.length);
  // Not in a finally: after a trap the module must not be called again.
  x.tinyasr_dealloc(ptr, bytes.length);
  return result;
}

/** Runs a constructor that returns NULL and a reason on failure. */
function withError(x: TinyAsrExports, make: (err: number) => number, what: string): number {
  return withBytes(x, new Uint8Array(ERR_BYTES), (err) => {
    const made = make(err);
    if (!made) throw new Error(`${what}: ${readString(x, err)}`);
    return made;
  });
}
