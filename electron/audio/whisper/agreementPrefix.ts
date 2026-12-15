// electron/audio/whisper/agreementPrefix.ts
//
// LocalAgreement-2 for the local models that transcribe the open segment again
// on every tick (Whisper, Distil-Whisper, Cohere Transcribe): the interim text
// shown is what two passes in a row agree on, from the start.
//
// A cut inside a word is moved back to the start of that word, so half a word
// is never shown. Japanese and Chinese are written without spaces, where that
// rule saw a whole sentence as one word: one differing character at the end
// (the "。" these models put after cut-off audio) moved the cut back to the
// start, and that pass showed nothing. After a Han, Hiragana or Katakana
// character the cut stays where it is.

const WRITTEN_WITHOUT_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** The part of `a` that `b` starts with too, ending on a word boundary. */
export function agreedPrefix(a: string, b: string): string {
  if (!a || !b) return '';
  const len = Math.min(a.length, b.length);
  let i = 0;
  while (i < len && a[i] === b[i]) i++;
  // Snap back only when the cut is inside a word: both sides non-whitespace.
  if (i < a.length && /\S/.test(a[i]) && i > 0 && /\S/.test(a[i - 1])) {
    while (i > 0 && /\S/.test(a[i - 1]) && !WRITTEN_WITHOUT_SPACES.test(a[i - 1])) i--;
  }
  return a.slice(0, i);
}
