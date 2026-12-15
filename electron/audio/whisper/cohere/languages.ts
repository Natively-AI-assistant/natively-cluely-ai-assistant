// electron/audio/whisper/cohere/languages.ts
//
// The languages Cohere Transcribe 2 and Transcribe 2 Nano were trained on,
// from the model cards (huggingface.co/CohereLabs/cohere-transcribe-2.0 and
// -nano, read 2026-12-16) and the `prompt_slots.language.values` list in each
// export's processor_config.json: 14 languages, the same for both sizes.
//
// The decoder prompt carries one `<|xx|>` language token, or `<|unklang|>` to
// let the model detect the language itself. There is no regional variant
// (en-US and en-GB are both `<|en|>`), and the tokenizer has `<|xx|>` tokens
// for ~180 other languages the models were never trained on, so a language is
// accepted here by this list, never by "the token exists".
//
// Pure module: no electron imports, safe in the worker thread and testable
// under plain node.

import { RECOGNITION_LANGUAGES } from '../../../config/languages';

export const COHERE_TRANSCRIBE_LANGUAGES = [
  'ar', 'de', 'el', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'vi', 'zh',
] as const;

export type CohereTranscribeLanguage = (typeof COHERE_TRANSCRIBE_LANGUAGES)[number];

export const COHERE_TRANSCRIBE_SUPPORTED_ISO639: ReadonlySet<string> = new Set(COHERE_TRANSCRIBE_LANGUAGES);

/**
 * What the host sends as the recognition language (the app's settings key such
 * as 'english-us' or 'french', a BCP-47 tag, or a bare ISO 639-1 code) as the
 * model's language code.
 *
 *   'auto' or empty      -> null       (the model detects the language)
 *   a trained language   -> its code
 *   anything else        -> undefined  (not supported; the caller decides)
 */
export function resolveCohereLanguage(languageKeyOrTag: string | null | undefined): CohereTranscribeLanguage | null | undefined {
  const raw = (languageKeyOrTag ?? '').trim();
  if (!raw || raw === 'auto') return null;
  const iso = (RECOGNITION_LANGUAGES[raw]?.iso639 ?? raw.split('-')[0]).toLowerCase();
  return COHERE_TRANSCRIBE_SUPPORTED_ISO639.has(iso) ? (iso as CohereTranscribeLanguage) : undefined;
}

/** Japanese and Chinese are written without spaces: chunks of one clip join with nothing between them. */
export function cohereLanguageUsesNoSpaces(language: string | null, text: string): boolean {
  if (language) return language === 'ja' || language === 'zh';
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return false;
  const cjk = letters.filter((c) => /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}]/u.test(c));
  return 2 * cjk.length > letters.length;
}
