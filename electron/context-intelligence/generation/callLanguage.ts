/**
 * THE CALL'S LANGUAGE (2026-12-22). A greeting in another language opens many calls ("Zdravo Amra, welcome!", "Hola, ..."). Live, with
 * no instruction about the language of the answer, the model took the greeting's language: a typed "write a two line thank you note"
 * came back entirely in Serbian on an English call (new build), and four answers of the old build were in Spanish on an English call
 * (serious in the error definition: wrong language). Read in code: the question and the conversation so far are English (the share of
 * common English words is high), and the user did not ask for another language or a translation. Then the answer is told it is English.
 *
 * The replay model never slipped on the recorded request (0 of 16 either way), so the effect is not measured in replay: it needs the
 * live session. NATIVELY_CALL_LANGUAGE=0 turns it off. Text only: the same on macOS and Windows.
 */
const ENGLISH_WORDS = new Set('the and to of a for with you your thank thanks i we in is it that on this at be our about are was have has will would can could do did not what how when where which who they them there their so but if or as an my me just very really also from one all out up get got here now then well okay yes no think know like want need see time'.split(' '));
const OTHER_LANGUAGE_ASK_RE = /\b(?:in|into|to)\s+(?:spanish|french|german|italian|portuguese|dutch|russian|polish|czech|slovak|serbian|croatian|bosnian|slovenian|hungarian|romanian|bulgarian|ukrainian|turkish|arabic|hebrew|hindi|urdu|bengali|tamil|telugu|marathi|persian|farsi|thai|vietnamese|indonesian|malay|tagalog|filipino|swahili|greek|finnish|swedish|norwegian|danish|estonian|latvian|lithuanian|chinese|mandarin|cantonese|japanese|korean|latin)\b|\b(?:translate|translation|translated|bilingual|in another language|in my language|in their language)\b/i;

export const CALL_LANGUAGE_NOTE = '\n(This call is in English. Write the answer in English, whatever greeting or name in another language was said at the start.)';

function englishShare(text: string): { words: number; share: number } {
  const words = (text.toLowerCase().match(/[\p{L}']+/gu) ?? []);
  if (!words.length) return { words: 0, share: 0 };
  return { words: words.length, share: words.filter((w) => ENGLISH_WORDS.has(w)).length / words.length };
}

export function callLanguageNote(input: { question: string | undefined; conversation?: string; heard: boolean }): string {
  if (process.env.NATIVELY_CALL_LANGUAGE === '0') return '';
  const q = String(input.question ?? '').replace(/\s*\((?:referring to|follow-up to|rephrasing request):[\s\S]*\)\s*$/, '');
  if (!q.trim() || OTHER_LANGUAGE_ASK_RE.test(q)) return '';
  const conv = String(input.conversation ?? '').replace(/\[[A-Za-z ]+\]:?/g, ' ');
  const { words: cw, share: cs } = englishShare(conv);
  const { words: qw, share: qs } = englishShare(q);
  // Both the conversation (at least a few lines) and the question must read as English.
  return cw >= 25 && cs >= 0.3 && (qw < 3 || qs >= 0.2) ? CALL_LANGUAGE_NOTE : '';
}
