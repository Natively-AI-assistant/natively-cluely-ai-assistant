// electron/audio/whisper/tinyasr/tinyAsrEngine.ts
//
// Runs one TinyASR language pack (packs.ts) through the app's own native module
// (native-module/src/tiny_asr.rs): one thread, no GPU, the same code on macOS
// and Windows. It costs about half the CPU of the library's WebAssembly build
// (2026-12-30, Apple M5 Pro).
//
// One engine serves both audio channels. The loaded pack is read-only; the only
// thing kept per channel is the language Auto Detect heard there.
//
// Live text has two ways. Packs whose network can stream (packs.ts, `streams`)
// read each piece of the open segment once: at the speed of an 11th-generation
// i5 that is 3% of a core while someone speaks, not 12, and the text is on
// screen about a second sooner with as many words right (2026-12-30, 19
// languages). For the others the open segment is transcribed again for each
// interim line, as with Whisper and Parakeet. Re-reading only its last seconds
// was measured and dropped: it saved about a tenth of the CPU and changed 3 to 5
// more words in a hundred. Finals read the whole segment with every pack.

import fs from 'fs';
import path from 'path';
import { getNativeBinaryName } from '../../nativeBinaryName';
import { tinyAsrInstalledPath, tinyAsrPack, TINYASR_LID_FILE, TINYASR_VAD_FILE, type TinyAsrPack } from './packs';

export interface TinyAsrWord { text: string; join?: boolean }

/** The class of native-module/src/tiny_asr.rs. Every call blocks this thread. */
interface NativeTinyAsrModel {
  loadLanguageId(path: string): void;
  detectLanguage(audio: Float32Array, candidates: string[]): { language: string; probability: number } | null;
  transcribe(audio: Float32Array, language: string, beam: number): TinyAsrWord[];
  /** Null when the pack cannot stream, or has not read exactly `from` samples of this segment. */
  transcribeLive(channel: string, audio: Float32Array, from: number, language: string): TinyAsrWord[] | null;
  endLive(channel: string): void;
}
export type NativeTinyAsrModelClass = new (modelPath: string, vadPath: string) => NativeTinyAsrModel;

/** What Auto Detect knows about one channel. */
interface ChannelLanguage {
  /** The language of the last final. */
  heard: string | null;
  /** A sure guess from an interim pass of the open segment, before any final. */
  sure: string | null;
}

const SAMPLE_RATE = 16_000;
/** Beam width: 4 is the library's default; 1 is greedy, for interim lines. */
const BEAM_FINAL = 4;
const BEAM_PARTIAL = 1;
/** An interim guess this sure is not checked again before the final. */
const SURE = 0.8;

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

/**
 * The native module's file, found from the worker's own folder: the worker is a
 * separate process or thread without Electron's `app`, which
 * nativeModuleLoader.ts needs. Development and the packaged app have the same
 * layout (dist-electron beside native-module); in the packaged app both are
 * under app.asar.unpacked, where a .node file has to be.
 */
export function resolveTinyAsrBinaryPath(from: string = __dirname, exists: (p: string) => boolean = fs.existsSync): string {
  const base = from.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
  // whisper/ (the worker's bundle) or whisper/tinyasr/ (this module by itself).
  const candidates = [4, 5].map((up) => path.resolve(base, ...Array<string>(up).fill('..'), 'native-module', getNativeBinaryName()));
  return candidates.find((p) => exists(p)) ?? candidates[0];
}

function loadNativeClass(): NativeTinyAsrModelClass {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const cls = require(resolveTinyAsrBinaryPath()).TinyAsrModel;
  // A development checkout whose native module is older than its source.
  if (typeof cls !== 'function') throw new Error('the native module has no TinyASR; run npm run build:native');
  return cls;
}

export class TinyAsrEngine {
  private readonly channels = new Map<string, ChannelLanguage>();
  private languageIdLoaded = false;

  private constructor(
    private readonly pack: TinyAsrPack,
    private readonly modelDir: string,
    private readonly model: NativeTinyAsrModel,
  ) {}

  /** Loads the pack from its folder. Throws when a file is missing or damaged. */
  static create(modelDir: string, modelId: string, Native: NativeTinyAsrModelClass = loadNativeClass()): TinyAsrEngine {
    const pack = tinyAsrPack(modelId);
    if (!pack) throw new Error(`Unknown TinyASR model: ${modelId}`);
    const model = new Native(tinyAsrInstalledPath(modelDir, pack.model), tinyAsrInstalledPath(modelDir, TINYASR_VAD_FILE));
    return new TinyAsrEngine(pack, modelDir, model);
  }

  /** Live text reads each sample once, so it has to be given the samples as they are. */
  get streams(): boolean {
    return this.pack.streams;
  }

  /** Auto Detect: the language of the channel's last final. */
  autoLanguage(channel: string): string | null {
    return this.channels.get(channel)?.heard ?? null;
  }

  /** The channel has stopped; the loaded pack stays for the other one. */
  forgetChannel(channel: string): void {
    this.channels.delete(channel);
    this.model.endLive(channel);
  }

  /**
   * One pass over a whole segment (16 kHz mono). `language` is a code of the
   * pack (resolveTinyAsrLanguage), or null to detect it.
   *
   * An interim pass of a pack that streams may be given only the samples from
   * `from` on. `heard` is where the next one may start; 0 asks for the whole
   * segment, which is so until Auto Detect is sure and when the pass was lost.
   */
  transcribe(audio: Float32Array, language: string | null, opts: { partial?: boolean; channel: string; from?: number }): { text: string; language: string; heard: number } {
    const from = opts.from ?? 0;
    if (from > 0 && language === null && !this.knowsLanguage(opts.channel)) return { text: '', language: this.pack.languages[0], heard: 0 };
    const lang = language ?? this.detect(audio, opts.partial === true, opts.channel);
    if (!opts.partial) this.model.endLive(opts.channel);
    else if (this.pack.streams) {
      const words = this.model.transcribeLive(opts.channel, audio, from, lang);
      if (words) return { text: joinTinyAsrWords(words), language: lang, heard: language !== null || this.knowsLanguage(opts.channel) ? from + audio.length : 0 };
      if (from > 0) return { text: '', language: lang, heard: 0 };
    }
    const words = this.model.transcribe(audio, lang, opts.partial ? BEAM_PARTIAL : BEAM_FINAL);
    return { text: joinTinyAsrWords(words), language: lang, heard: 0 };
  }

  /** Whether an interim pass has a language to use without listening for it. */
  private knowsLanguage(channel: string): boolean {
    const known = this.channels.get(channel);
    return this.pack.languages.length === 1 || !!(known?.heard ?? known?.sure);
  }

  private detect(audio: Float32Array, partial: boolean, channel: string): string {
    const [first] = this.pack.languages;
    if (this.pack.languages.length === 1) return first;
    let known = this.channels.get(channel);
    if (!known) this.channels.set(channel, (known = { heard: null, sure: null }));
    // An interim line keeps the language of the last final, as Whisper's does.
    if (partial && (known.heard ?? known.sure)) return (known.heard ?? known.sure)!;

    // Loaded on first use: with a language chosen in Settings it never is.
    if (!this.languageIdLoaded) {
      this.model.loadLanguageId(tinyAsrInstalledPath(this.modelDir, TINYASR_LID_FILE));
      this.languageIdLoaded = true;
    }
    const found = this.model.detectLanguage(audio, [...this.pack.languages]);
    if (!found || !this.pack.languages.includes(found.language)) return known.heard ?? first;
    if (partial) {
      if (found.probability >= SURE) known.sure = found.language;
      return found.language;
    }
    known.sure = null;
    if (acceptsTinyAsrLanguage(found.probability, audio.length, known.heard !== null)) known.heard = found.language;
    return known.heard ?? first;
  }
}
