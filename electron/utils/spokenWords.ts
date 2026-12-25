// electron/utils/spokenWords.ts
//
// The words of a spoken line, its marks, and what its words say about its language.
//
// Japanese, Chinese, Thai, Lao, Burmese and Khmer are written without spaces, so
// text.split(/\s+/) reads a whole sentence as one word. Rules such as "fewer than
// four words is not a question yet" then dropped everything said in those languages:
// Auto Answer never answered in them (2026-12-25). Their marks differ too: "？" and
// "。" in Japanese and Chinese, "؟" in Arabic, "।" in Hindi.
//
// A line without such letters is split at its spaces exactly as split(/\s+/) does.
// Pure: no Electron, no state but the word splitter, the same on macOS and Windows.

/** The letters of the scripts written without spaces between their words, as a regular expression's character class has them. */
const UNSPACED = '\\u0e00-\\u0eff\\u1000-\\u109f\\u1780-\\u17ff\\u3005-\\u3007\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uff66-\\uff9f';
const UNSPACED_LETTER = new RegExp(`[${UNSPACED}]`);
const STRETCH = new RegExp(`[${UNSPACED}]+|[^${UNSPACED}]+`, 'g');

/** A question mark of any script, anywhere in the text. */
export const ANY_QUESTION_MARK = /[?？؟]/;

/** The words that make a Thai line a question: Thai is written without question marks. */
export const THAI_QUESTION = /ทำไม|อะไร|ไหน|เมื่อไร|เมื่อไหร่|เท่าไร|เท่าไหร่|อย่างไร|ยังไง|ใคร|ไหม|มั้ย|หรือเปล่า|ล่ะ/;

/** A text that ends on a question mark of any script. */
export const ENDS_ASKING = /[?？؟]\s*$/;

/** A text that ends its sentence: a full stop, question or exclamation mark of any script, a closing quote or bracket after it allowed. */
export const ENDS_SENTENCE = /[.?!。？！؟।]["'”’)\]」』）]*$/;

/** Whether a text has letters of a script written without spaces. */
export function isWrittenWithoutSpaces(text: string): boolean {
    return UNSPACED_LETTER.test(text);
}

/** Whether most of its words are: a name in it ("Is the office in 東京 open?") makes no line a Japanese one. */
export function isMostlyWithoutSpaces(text: string): boolean {
    if (!UNSPACED_LETTER.test(text)) return false;
    const words = spokenWords(text);
    return 2 * words.filter((w) => UNSPACED_LETTER.test(w)).length >= words.length;
}

let splitter: Intl.Segmenter | null = null;

/** The words of a line. */
export function spokenWords(text: string): string[] {
    if (!UNSPACED_LETTER.test(text)) return text.split(/\s+/).filter(Boolean);
    splitter ??= new Intl.Segmenter(undefined, { granularity: 'word' });
    const words: string[] = [];
    for (const part of splitter.segment(text)) if (part.isWordLike) words.push(part.segment);
    return words;
}

/** The words of a run of letters and digits: its stretches without spaces cut into words, what stands between them ("inc-2601") left whole. */
export function wordsOfRun(run: string): string[] {
    if (!UNSPACED_LETTER.test(run)) return [run];
    return run.match(STRETCH)!.flatMap((part) => (UNSPACED_LETTER.test(part) ? spokenWords(part) : [part]));
}

/**
 * What a search looks for in a text: the words typed, those of one letter left out. A run without spaces
 * is looked for as it was typed and by its words, so that "製品の発売日" also finds "製品は三月に発売".
 * There a single letter can be the whole word ("税", tax).
 */
export function wordsToFind(query: string): string[] {
    return query.toLowerCase().split(/\s+/).flatMap((typed) => {
        if (!UNSPACED_LETTER.test(typed)) return typed.length > 1 ? [typed] : [];
        return [...new Set([typed, ...spokenWords(typed).filter((word) => word.length > 1)])];
    });
}

/** The sentences of a stretch of speech. "。？！" need no space after them, the other marks do. */
export function spokenSentences(text: string): string[] {
    return text.split(/(?<=[.?!؟।])\s+|(?<=[。？！])\s*/).map(s => s.trim()).filter(Boolean);
}

// Words that nearly every English line has one of, and that no other language of the
// app writes the same way. Left out for that reason: "is", "of", "was", "so", "in" and
// "my" (Dutch, German, Polish), "are" (Romanian), "have" (Danish), "will" (German).
const ENGLISH_WORD = /(?<![\p{L}\p{M}])(?:the|and|you|your|what|how|that|this|with|would|could|about|which|where|when|why|they|there|from|because|should|(?:it|that|let|what)['’]s|(?:we|you|they)['’]re|(?:i|we|you)['’](?:ll|ve|d)|i['’]m|(?:do|did|does|can|is|was|would|could)n?['’]t)(?![\p{L}\p{M}])/giu;
/** English has one of those words in every four or five; a German meeting that names an English product has one in a hundred. */
const WORDS_PER_ENGLISH_WORD = 15;
/** This many words with none of them is another language. */
const WORDS_TO_TELL = 8;

/** Whether the English words of `text` are as many as English speech has. */
function readsEnglish(text: string): boolean {
    const found = text.match(ENGLISH_WORD)?.length ?? 0;
    return found > 0 && found * WORDS_PER_ENGLISH_WORD >= spokenWords(text).length;
}

/**
 * What a line's own words say about its language. `around` is what was said just before
 * it, read when the line is too short to tell ("Sounds good."). 'unknown' when both are.
 */
export function spokenLanguage(line: string, around = ''): 'english' | 'other' | 'unknown' {
    const letters = line.match(/\p{L}/gu)?.length ?? 0;
    const latin = line.match(/\p{Script=Latin}/gu)?.length ?? 0;
    if (letters > 0 && latin * 2 < letters) return 'other';
    if (readsEnglish(line)) return 'english';
    const all = around ? `${around} ${line}` : line;
    if (around && readsEnglish(all)) return 'english';
    // No English word in either. A letter English does not write settles it, and so does length.
    if (/[^\x00-\x7f]/.test(all.replace(/[^\p{L}]/gu, ''))) return 'other';
    return spokenWords(all).length >= WORDS_TO_TELL ? 'other' : 'unknown';
}
