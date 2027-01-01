// electron/audio/whisper/tinyasr/packs.ts
//
// TinyASR (Telegram's on-device speech recognition, github.com/dkaraush/tinyasr):
// one catalog entry per language pack. Each pack is a ~30 MB int4 Zipformer for
// one to seven related languages. The library takes exactly one language per
// recognition, so a pack with several app languages also carries tinylid, the
// project's 4 MB language identifier, for Auto Detect.
//
// Files: huggingface.co/TelegramMessenger/TinyASR, pinned to one commit with
// exact sizes and hashes (tree API, 2026-12-30). That commit is Apache-2.0, weights
// included; the project was GPL-3.0 until 2026-12-29, so do not pin an older one.
//
// Only packs with a language the app offers (config/languages.ts) are listed,
// and only those languages: tr-az also knows Azerbaijani, which the app cannot
// select. App languages without a pack: Nepali and Maltese.
//
// `accuracy` follows the project's own FLEURS word error rates (character error
// rates for Chinese, Japanese, Korean and Thai) in its README at that commit:
// 'good' when every listed language is at 10% or less, 'decent' otherwise. They
// are the publisher's numbers. A check of our own on 9 or 10 FLEURS clips per
// language (2026-12-30) is too small to replace them, but Swedish stood out:
// 25% of words wrong against the published 14.5%.
//
// Pure module: no electron imports, safe in the worker thread and under plain node.

import fs from 'fs';
import path from 'path';
import { RECOGNITION_LANGUAGES } from '../../../config/languages';

export const TINYASR_REPO = 'TelegramMessenger/TinyASR';
export const TINYASR_REVISION = '0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239';

export type TinyAsrModelId = `${typeof TINYASR_REPO}/${string}`;

export interface TinyAsrFile {
  /** Path inside the repo. */
  path: string;
  /** Gzipped, as downloaded. */
  bytes: number;
  /** As installed (install.ts). */
  unpackedBytes: number;
  /** Of the gzipped file, as Hugging Face publishes it for the pinned commit. */
  sha256: string;
}

export interface TinyAsrPack {
  id: TinyAsrModelId;
  name: string;
  /** ISO 639-1 codes, as config/languages.ts and the pack both write them. */
  languages: readonly string[];
  accuracy: 'decent' | 'good';
  model: TinyAsrFile;
  /**
   * The pack's network can read speech as it comes, each piece once. The other
   * packs have a network that cannot (76% of the words wrong, 2026-12-30), so
   * their live text reads the open segment again each time. The native module
   * decides by the file; this says the same before one is loaded.
   */
  streams: boolean;
}

/** Speech detection, needed by every pack. */
export const TINYASR_VAD_FILE: TinyAsrFile = { path: 'models/silero_vad.onnx.gz', bytes: 1_936_861, unpackedBytes: 2_204_103, sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13' };
/**
 * Memory that must be free beside twice the pack's size before it is loaded, in
 * place of the 0.5 GB every other local model is asked for. The whole helper
 * process stays under 150 MB (peak, both channels talking, 2026-12-30), and this
 * asks for about 0.33 GB. At 0.5 the check wanted 0.6 GB, which an 8 GB computer
 * with a call and a browser open can be short of.
 */
export const TINYASR_MEMORY_MARGIN_GB = 0.25;

/** Language identification, for packs with more than one app language. */
export const TINYASR_LID_FILE: TinyAsrFile = { path: 'models/tinylid.bin.gz', bytes: 3_877_996, unpackedBytes: 4_443_098, sha256: '40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876' };

/** The packs with the lighter network. */
const STREAMING = new Set(['en-ru-uk', 'en-es-it-pt', 'fr-de', 'hi-mr-ur', 'zh', 'ar', 'id-ms', 'tr-az', 'pl-cs-sk']);

function pack(file: string, bytes: number, unpackedBytes: number, sha256: string, accuracy: TinyAsrPack['accuracy'], name: string, languages: string[]): TinyAsrPack {
  return {
    id: `${TINYASR_REPO}/${file}`,
    name: `TinyASR ${name}`,
    languages,
    accuracy,
    model: { path: `models/${file}.tzf.gz`, bytes, unpackedBytes, sha256 },
    streams: STREAMING.has(file),
  };
}

export const TINYASR_PACKS: readonly TinyAsrPack[] = [
  pack('en-ru-uk', 33_400_935, 38_257_705, '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53', 'good', 'English, Russian, Ukrainian', ['en', 'ru', 'uk']),
  pack('en-es-it-pt', 32_201_841, 36_923_569, '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20', 'good', 'English, Spanish, Italian, Portuguese', ['en', 'es', 'it', 'pt']),
  pack('fr-de', 32_274_593, 37_013_290, 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226', 'good', 'French, German', ['fr', 'de']),
  pack('hi-mr-ur', 31_845_582, 42_916_681, 'e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed', 'decent', 'Hindi, Marathi, Urdu', ['hi', 'mr', 'ur']),
  pack('zh', 37_248_428, 49_852_403, '533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59', 'good', 'Chinese', ['zh']),
  pack('ja', 38_764_152, 43_302_166, 'a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7', 'good', 'Japanese', ['ja']),
  pack('ko', 37_771_646, 42_241_406, '90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0', 'good', 'Korean', ['ko']),
  pack('ar', 31_288_180, 47_732_701, 'ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3', 'good', 'Arabic', ['ar']),
  pack('id-ms', 31_307_736, 37_020_915, '5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac', 'good', 'Indonesian, Malay', ['id', 'ms']),
  pack('tr-az', 31_313_496, 37_020_527, '8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78', 'good', 'Turkish', ['tr']),
  pack('vi', 36_794_068, 41_179_177, '57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe', 'good', 'Vietnamese', ['vi']),
  pack('th-lo', 36_804_870, 41_183_271, '0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8', 'good', 'Thai', ['th']),
  pack('pl-cs-sk', 31_813_763, 39_697_123, '66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd', 'good', 'Polish, Czech, Slovak', ['pl', 'cs', 'sk']),
  pack('nl-sv-no-da-is-af', 38_278_216, 42_774_575, 'f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234', 'decent', 'Dutch, Swedish, Norwegian, Danish', ['nl', 'sv', 'no', 'da']),
  pack('ro-sq', 36_809_390, 41_175_750, '3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91', 'decent', 'Romanian', ['ro']),
  pack('el', 35_845_004, 40_113_843, 'd3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361', 'decent', 'Greek', ['el']),
  pack('hu-fi-et', 37_774_766, 42_240_304, '1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353', 'decent', 'Hungarian, Finnish, Estonian', ['hu', 'fi', 'et']),
  pack('bg-sr-hr-bs-sl-mk', 36_792_910, 41_178_617, '5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189', 'decent', 'Bulgarian, Croatian, Slovenian', ['bg', 'hr', 'sl']),
  pack('lt-lv', 36_807_639, 41_175_992, '908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991', 'decent', 'Lithuanian, Latvian', ['lt', 'lv']),
  pack('he', 37_799_563, 42_249_722, 'dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365', 'decent', 'Hebrew', ['he']),
  pack('bn', 35_834_382, 40_115_488, 'acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791', 'decent', 'Bengali', ['bn']),
  pack('ta-te-kn-ml', 38_749_394, 43_324_246, '650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853', 'decent', 'Tamil, Telugu, Kannada, Malayalam', ['ta', 'te', 'kn', 'ml']),
  pack('gu-bn-pa-si-or-as', 38_290_793, 42_788_832, '5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d', 'decent', 'Gujarati, Punjabi', ['gu', 'pa']),
];

export function tinyAsrPack(modelId: string): TinyAsrPack | undefined {
  return TINYASR_PACKS.find((p) => p.id === modelId);
}

/** Everything one pack downloads into its own folder. */
export function tinyAsrFiles(p: TinyAsrPack): TinyAsrFile[] {
  return [TINYASR_VAD_FILE, ...(p.languages.length > 1 ? [TINYASR_LID_FILE] : []), p.model];
}

export function tinyAsrSizeMb(p: TinyAsrPack): number {
  return Math.round(tinyAsrFiles(p).reduce((sum, f) => sum + f.bytes, 0) / (1024 * 1024));
}

/** The pack's folder under the models cache: its id, like every other model. */
export function tinyAsrModelDir(cacheDir: string, modelId: string): string {
  return path.join(cacheDir, ...modelId.split('/'));
}

/** Where a file is once installed: unpacked, so without the .gz. */
export function tinyAsrInstalledPath(modelDir: string, file: TinyAsrFile): string {
  return path.join(modelDir, ...file.path.replace(/\.gz$/, '').split('/'));
}

export function isTinyAsrFileInstalled(modelDir: string, file: TinyAsrFile): boolean {
  try { return fs.statSync(tinyAsrInstalledPath(modelDir, file)).size === file.unpackedBytes; } catch { return false; }
}

/** Every file is present at its exact size. */
export function isTinyAsrModelCached(modelDir: string, modelId: string): boolean {
  const p = tinyAsrPack(modelId);
  return !!p && tinyAsrFiles(p).every((f) => isTinyAsrFileInstalled(modelDir, f));
}

/**
 * What the host sends as the recognition language (the app's settings key, a
 * BCP-47 tag or a bare ISO 639-1 code) as the pack's language code.
 *
 *   'auto' or empty         -> null       (detect it among the pack's languages)
 *   a language of the pack  -> its code
 *   anything else           -> undefined  (not in this pack; the caller decides)
 */
export function resolveTinyAsrLanguage(modelId: string, languageKeyOrTag: string | null | undefined): string | null | undefined {
  const raw = (languageKeyOrTag ?? '').trim();
  if (!raw || raw === 'auto') return null;
  const iso = (RECOGNITION_LANGUAGES[raw]?.iso639 ?? raw.split('-')[0]).toLowerCase();
  return tinyAsrPack(modelId)?.languages.includes(iso) ? iso : undefined;
}
