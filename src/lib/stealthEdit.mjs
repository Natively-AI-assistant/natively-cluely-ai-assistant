/**
 * Editing shortcuts for the overlay's stealth-typed box: paste, select all,
 * copy and cut (Ctrl+V/A/C/X on Windows, Cmd on macOS).
 *
 * The keyboard hooks pass every Ctrl/Cmd combination through to the
 * foreground app, so these never reached the box: Ctrl+V pasted into the
 * meeting app instead. The hooks now deliver just these four, tagged with the
 * modifier flag (native-module/src/edit_shortcut.rs), and this decides what
 * they do to the box's text.
 *
 * The box has no caret: typing appends and Backspace removes the last
 * character. So the only selection is "everything" (select all), which the
 * next keystroke replaces.
 */

/** CGEventFlags bits both hooks use: Cmd (macOS), Ctrl (Windows). */
export const EDIT_MODIFIER_FLAGS = (1 << 20) | (1 << 18);

/** Shift, which the hooks leave to the meeting app (Zoom's Cmd+Shift+A / V). */
const SHIFT_FLAG = 1 << 17;

/** The command letter ('a' | 'c' | 'v' | 'x') of an editing shortcut, else null. */
export function editShortcutLetter(ev) {
  const flags = Number(ev?.flags);
  if (!ev || !ev.isKeyDown || !(flags & EDIT_MODIFIER_FLAGS) || flags & SHIFT_FLAG) return null;
  const c = typeof ev.chars === 'string' ? ev.chars.toLowerCase() : '';
  return c === 'a' || c === 'c' || c === 'v' || c === 'x' ? c : null;
}

/** Clipboard text as the one-line box holds it: line breaks become spaces. */
export function pastedText(raw) {
  return String(raw ?? '').replace(/\r\n|\r|\n|\t/g, ' ');
}

/**
 * Applies a non-paste command. Paste needs the clipboard, so it is paste().
 *
 * `pageSelection` is the text selected elsewhere in the window (an answer, a
 * code block). The hooks take Ctrl/Cmd+C for the whole typing session, and on
 * Windows that session stays on after Enter, so copying a selected answer
 * arrives here too (issue #758). A selected box still wins; cut never takes
 * page text, since the answers are read-only.
 * @param {{ value: string, allSelected: boolean }} state
 * @param {'a' | 'c' | 'x'} letter
 * @param {string} [pageSelection]
 * @returns {{ value: string, allSelected: boolean, copy?: string }}
 */
export function editCommand(state, letter, pageSelection = '') {
  const { value, allSelected } = state;
  if (letter === 'a') return { value, allSelected: value.length > 0 };
  if (letter === 'c') {
    if (allSelected) return { value, allSelected, copy: value };
    return pageSelection.trim() ? { value, allSelected, copy: pageSelection } : state;
  }
  if (letter === 'x') return allSelected ? { value: '', allSelected: false, copy: value } : state;
  return state;
}

/** Paste: replaces the selection, else appends. */
export function paste(state, clipboardText) {
  const text = pastedText(clipboardText);
  if (!text) return state;
  return { value: (state.allSelected ? '' : state.value) + text, allSelected: false };
}

/** A typed character: replaces the selection, else appends. */
export function typed(state, chars) {
  return { value: (state.allSelected ? '' : state.value) + chars, allSelected: false };
}

// Made at the first use: the first one costs 6 ms, and every overlay loads this file.
let characters;
let words;

/**
 * Backspace: clears the selection, else removes the last character. An emoji goes
 * whole: half of one is a broken character (2026-12-24). A letter with a vowel sign or
 * an accent of its own still loses the sign first, as in any text field.
 */
export function backspace({ value, allSelected }) {
  if (allSelected) return { value: '', allSelected: false };
  characters ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const last = characters.segment(value).containing(value.length - 1)?.segment ?? '';
  const whole = /[\u{10000}-\u{10FFFF}\uFE0F]/u.test(last);
  return { value: value.slice(0, whole ? -last.length : -1), allSelected: false };
}

/**
 * CGEventFlags bits a word-delete arrives with: Ctrl (Windows, Ctrl+Backspace /
 * Ctrl+Delete) or Option (macOS, Option+Backspace). Distinct from
 * EDIT_MODIFIER_FLAGS on purpose — word-delete is keyed off the Backspace
 * keyCode (51), never a character, so it can never collide with Cmd/Ctrl+V/A/C/X.
 */
export const WORD_DELETE_FLAGS = (1 << 18) | (1 << 19);

/** True when a delivered Backspace (keyCode 51) key-down carries the word-delete modifier. */
export function isWordDelete(ev) {
  return !!ev && ev.isKeyDown === true && ev.keyCode === 51 && (Number(ev.flags) & WORD_DELETE_FLAGS) !== 0;
}

/** The scripts that are written without spaces between the words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * Word-delete: removes the last word and the whitespace before it, so repeated
 * presses chew back through the box word by word. With a selection it clears
 * everything (same as Backspace on a selection). The box has no caret, so there
 * is nothing after the end — "delete word" only ever means backward.
 */
export function deleteWord({ value, allSelected }) {
  if (allSelected) return { value: '', allSelected: false };
  let gone = /\s*\S+\s*$/.exec(value)?.[0] ?? '';
  // In Chinese, Japanese or Thai that is the whole line (2026-12-24): only its last word goes.
  if (UNSPACED.test(gone)) {
    words ??= new Intl.Segmenter(undefined, { granularity: 'word' });
    const at = [...words.segment(gone)].findLast((part) => part.isWordLike)?.index ?? 0;
    if (gone.slice(0, at).trim()) gone = gone.slice(at);
  }
  return { value: value.slice(0, value.length - gone.length), allSelected: false };
}
