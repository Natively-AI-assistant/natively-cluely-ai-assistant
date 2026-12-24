/*
  The notepad's text outside its editor (2026-12-24). NotesEditor.tsx stores Markdown:
  what the user typed carries backslash escapes ("foo\_bar") and HTML entities
  ("R&amp;D"), an empty line is "&nbsp;", and underlined words stand between plus signs
  (++text++), which no Markdown renderer knows.

  Those plus signs have one reading here, for the editor, the meeting page and the notes
  prompt. Each of them took any two pairs in a line for an underline, so "knows C++ but
  prefers modern C++" lost all four. The editor escapes the user's own plus signs where
  this reading would still take them for one (withOwnSignsKept in notesMarkdown.ts).
*/

const LETTER = /\p{L}/u;

/**
 * The words underlined from `at`, where `text` has "++", or null when those are the user's
 * own plus signs: nothing closes them in the line, a space is on the inner side, or they end
 * a word (ownSigns). `before` is the character in front of them.
 */
export function underlineAt(text, at, before = text[at - 1]) {
    const start = at + 2;
    if (!text.startsWith('++', at) || !/[^\s+]/.test(text.charAt(start))) return null;
    let i = start;
    while (i < text.length && text[i] !== '\n' && !text.startsWith('++', i)) i = pastOne(text, i);
    if (!text.startsWith('++', i)) return null;
    while (text[i + 2] === '+') i += 1; // "++C++++": the last two close it
    const words = text.slice(start, i);
    return /\s$/.test(words) || ownSigns(before, words) ? null : words;
}

/** A sign that follows a word: "C++, Java", "C++/Go". */
export const SIGN_AFTER_WORD = /^[,;:./)&|]+\s*/;

/**
 * "C++, Java, C++" and "C++11 and C++14", in notes saved before the signs were escaped: after
 * a Latin letter comes no letter but a sign, or a version up to the same word again. Other
 * scripts put no space between words, so there an underline may well start in the middle:
 * "予算は++40万円++です".
 */
function ownSigns(before, words) {
    if (!before || !/[A-Za-z]/.test(before) || LETTER.test(words[0])) return false;
    return SIGN_AFTER_WORD.test(words) || words.at(-1).toLowerCase() === before.toLowerCase();
}

/** Past one character: an escaped one with its backslash, a link's address whole ("](…)" is no text). */
function pastOne(text, i) {
    if (text[i] === '\\') return i + 2;
    if (!text.startsWith('](', i)) return i + 1;
    const end = text.indexOf(')', i);
    return end === -1 ? text.length : end + 1;
}

/** The notepad's Markdown with underlined words as plain ones. */
export function withoutUnderline(markdown) {
    if (!markdown.includes('++')) return markdown;
    let out = '';
    for (let i = 0; i < markdown.length;) {
        const words = markdown[i] === '+' ? underlineAt(markdown, i) : null;
        const next = words === null ? pastOne(markdown, i) : i + words.length + 4;
        out += words ?? markdown.slice(i, next);
        i = next;
    }
    return out;
}

const IN_WORD = /[\p{L}\p{N}]/u;

/**
 * The notepad's Markdown for a Markdown renderer. One takes no bold that ends in a sign
 * right before a letter ("**Owner:**Priya", "**予算：**40万円") and shows its stars, so
 * such a sign is put outside the bold.
 */
export function readableNotes(markdown) {
    return withoutUnderline(markdown).replace(/(?<![\\*])(\*{1,3})((?:\\.|[^*\\\n])+)\1(?!\*)/g, (whole, stars, inside, at, text) => {
        const first = IN_WORD.test(text[at - 1] ?? '') ? inside.match(/^(?:\\?[\p{P}\p{S}])+/u)?.[0] ?? '' : '';
        const last = IN_WORD.test(text[at + whole.length] ?? '') ? inside.slice(first.length).match(/(?:\\?[\p{P}\p{S}])+$/u)?.[0] ?? '' : '';
        if (!first && !last) return whole;
        const words = inside.slice(first.length, inside.length - last.length);
        return words.trim() === words && words ? `${first}${stars}${words}${stars}${last}` : inside;
    });
}

/** The five entities the editor writes; "&amp;" last, so "&amp;gt;" stays "&gt;". */
export function decodeNoteEntities(text) {
    return text.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

/** Escaped marks as the user typed them ("foo\_bar", "C:\\temp"), and empty lines empty. */
export function withoutEscapes(markdown) {
    return markdown.replace(/^[ \t]*&nbsp;[ \t]*$/gm, '').replace(/\\([\\*_#[\]()~`>+\-!.])/g, '$1');
}

/** What the user typed, to copy or to hand on: headings, lists and bold keep their Markdown signs. */
export function notesAsText(markdown) {
    return decodeNoteEntities(withoutEscapes(withoutUnderline(markdown)));
}
