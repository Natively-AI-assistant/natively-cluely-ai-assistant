// electron/llm/promptTokens.ts
//
// How many tokens a model with a small window reads in a text.
//
// Elsewhere the app takes four characters for a token (estimateTokens). That
// holds for English, and the large cloud models have room to spare. A model on
// this computer gets a window of 8k or 16k, and one character of Japanese,
// Chinese or Korean is most of a token: with a Japanese file of 37,000
// characters in the mode, 29,000 tokens went into a window of 16,384. Ollama
// then leaves out the start of the prompt without an error, which is all of the
// rules and the best evidence (2026-12-25).
//
// The weights lie between what the tokenizers of Qwen 3 and gpt-oss count in
// 20,000 characters of each of 40 languages. Text without accents or other
// scripts is counted as before, to the token, but for tables of numbers: Qwen
// and Gemma make a token of every digit, and of the space or sign in front of a
// number. A price list of 26,800 characters is 14,000 to 23,000 tokens, not 6,700.

const PLAIN = 0.25;
const DIGIT = 1;
/** A stretch of the text, some lines or a part of a long one, is a table when more than one in this many of its characters is a digit. */
const TABLE_DIGITS = 12;
const STRETCH = { min: 60, max: 200 };
const ACCENTED = 1.5;
/** In Vietnamese most words carry an accent, and the tokenizers know them. */
const VIETNAMESE = 0.45;

/** First and last code unit of a script, whole rows of 16, and the tokens in one of its characters. */
const SCRIPTS: ReadonlyArray<readonly [from: number, to: number, tokens: number]> = [
  [0x00c0, 0x024f, ACCENTED],
  [0x0300, 0x036f, 1], // an accent written as a character of its own
  [0x0370, 0x03ff, 0.75], // Greek
  [0x0400, 0x052f, 0.4], // Cyrillic
  [0x0530, 0x058f, 0.8], // Armenian
  [0x0590, 0x05ff, 0.5], // Hebrew
  [0x0600, 0x08ff, 0.45], // Arabic
  [0x0900, 0x0dff, 0.75], // Hindi, Bengali, Tamil, Telugu and their neighbours
  [0x0e00, 0x109f, 0.6], // Thai, Lao, Tibetan, Burmese
  [0x10a0, 0x10ff, 0.8], // Georgian
  [0x1100, 0x11ff, 0.75], // Hangul in parts
  [0x1200, 0x139f, 0.8], // Ethiopic
  [0x1780, 0x17ff, 0.6], // Khmer
  [0x1e00, 0x1eff, VIETNAMESE],
  [0x1f00, 0x1fff, 0.75], // Greek with accents
  [0x3000, 0x303f, 0.85], // Chinese and Japanese signs
  [0x3040, 0x30ff, 0.65], // kana
  [0x3130, 0x318f, 0.75], // Hangul in parts
  [0x3400, 0x9fff, 0.85], // Chinese characters
  [0xac00, 0xd7af, 0.75], // Hangul
  [0xd800, 0xdfff, 1], // half of an emoji
  [0xf900, 0xfaff, 0.85],
  [0xfb50, 0xfeff, 0.45], // Arabic letter forms
  [0xff00, 0xffef, 0.85], // full-width signs, half-width kana
];

const TOKENS_BY_ROW = new Float32Array(0x1000).fill(PLAIN);
for (const [from, to, tokens] of SCRIPTS) TOKENS_BY_ROW.fill(tokens, from >> 4, (to >> 4) + 1);

const isDigit = (unit: number): boolean => unit >= 0x30 && unit <= 0x39;
const isLetter = (unit: number): boolean => unit >= 0xc0 || (unit >= 0x41 && unit <= 0x5a) || (unit >= 0x61 && unit <= 0x7a);

export function promptTokens(text: string): number {
  if (!text) return 0;
  let accented = 0;
  let vietnamese = 0;
  let more = 0;
  let start = 0;
  let digits = 0;
  let digitTokens = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (isDigit(unit)) {
      const before = i ? text.charCodeAt(i - 1) : 0x41;
      digits += 1;
      digitTokens += isDigit(before) || isLetter(before) ? 1 : 2;
    }
    const length = i + 1 - start;
    if (length === STRETCH.max || (unit === 0x0a && length >= STRETCH.min) || i + 1 === text.length) {
      if (digits * TABLE_DIGITS > length) more += digitTokens * (DIGIT - PLAIN);
      start = i + 1;
      digits = 0;
      digitTokens = 0;
    }
    if (unit < 0xc0) continue;
    if (unit < 0x250) accented += 1;
    else {
      if (unit >= 0x1e00 && unit < 0x1f00) vietnamese += 1;
      more += TOKENS_BY_ROW[unit >> 4] - PLAIN;
    }
  }
  more += accented * ((vietnamese * 4 > accented ? VIETNAMESE : ACCENTED) - PLAIN);
  return Math.ceil(text.length / 4 + more);
}
