// electron/audio/whisper/settledSpeech.ts
//
// Live text for Cohere, which transcribes the open sentence again on every tick. The part of
// it that is over is settled at a quiet place: its words are kept as they were shown, and only the
// sound after that place is transcribed again. The final text still comes from the whole sentence.

import { WINDOW_SIZE } from './vadProcessor';

/** A live pass longer than this is replaced by one that settles the first part. */
export const SETTLE_AFTER_SAMPLES = 6 * 16000;
/** The first part is at least this long: a model needs something to go by. */
export const SETTLE_MIN_SAMPLES = 3 * 16000;
/** It ends at least this long before the end of the sound the last live text came from: the newest words still change. */
export const SETTLE_KEEP_SAMPLES = 16000;
/** After a try that settled nothing, this much more has to be said before the next one. */
export const SETTLE_RETRY_SAMPLES = 2 * 16000;

const QUIET_WINDOWS = 5; // 150 ms

/** The middle of the quietest 150 ms between two samples, on a boundary of the voice detector's windows; 0 when there is no room for one. */
export function quietestPlace(samples: Float32Array, from: number, to: number): number {
    const first = Math.ceil(from / WINDOW_SIZE), end = Math.floor(Math.min(to, samples.length) / WINDOW_SIZE);
    if (end - first < QUIET_WINDOWS) return 0;
    const power: number[] = [];
    for (let w = first; w < end; w++) {
        let sum = 0;
        for (let i = w * WINDOW_SIZE; i < (w + 1) * WINDOW_SIZE; i++) sum += samples[i] * samples[i];
        power.push(sum);
    }
    let quietest = Infinity, place = 0;
    for (let at = 0; at + QUIET_WINDOWS <= power.length; at++) {
        let sum = 0;
        for (let i = at; i < at + QUIET_WINDOWS; i++) sum += power[i];
        // Of equals the last: the less there is left to transcribe again.
        if (sum <= quietest) { quietest = sum; place = first + at + (QUIET_WINDOWS >> 1); }
    }
    return place * WINDOW_SIZE;
}

const bare = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const wordsOf = (text: string): string[] => text.split(/\s+/).filter((word) => bare(word) !== '');

/** How many words have to be changed, added or left out to make one list from the other. */
function wordDistance(a: string[], b: string[]): number {
    let row = b.map((_, i) => i + 1);
    row.unshift(0);
    for (let i = 1; i <= a.length; i++) {
        const next = [i];
        for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        row = next;
    }
    return row[b.length];
}

/**
 * Splits the last live text (`shown`) where the first part of its sound ends. `heard` is what the
 * model says to that first part alone. The words stay as they were shown: with the rest of the
 * sentence in its ear the model wrote them better, and nothing on the screen changes.
 *
 * Null when the two do not fit, when the last word is another one (the cut went through it), or when
 * nothing is left after it. Then nothing is settled.
 */
export function splitWhereSettled(shown: string, heard: string): { done: string; rest: string } | null {
    const all = wordsOf(shown), first = wordsOf(heard).map(bare);
    if (first.length === 0 || all.length < 2) return null;
    const known = all.map(bare), last = first[first.length - 1], allowed = Math.max(1, Math.floor(first.length / 5));
    let count = 0, fewest = Infinity;
    for (let n = Math.max(1, first.length - 2); n <= Math.min(all.length - 1, first.length + 2); n++) {
        if (known[n - 1] !== last) continue;
        const changes = wordDistance(first, known.slice(0, n));
        if (changes < fewest || (changes === fewest && Math.abs(n - first.length) < Math.abs(count - first.length))) { fewest = changes; count = n; }
    }
    if (count === 0 || fewest > allowed) return null;
    return { done: all.slice(0, count).join(' '), rest: all.slice(count).join(' ') };
}

/** A pass that starts in the middle of a sentence writes its first word with a capital: it gets the letter it was shown with. */
export function asShownBefore(text: string, before: string): string {
    const word = /^\S+/.exec(text)?.[0] ?? '', known = /^\S+/.exec(before)?.[0] ?? '';
    return word && known && bare(word) === bare(known) ? known[0] + text.slice(1) : text;
}

/**
 * Sound that stops in the middle of a word can send these models into a loop: "which means which
 * means which means ...", to the end of what they may write. The live text keeps it once.
 * A loop: at the very end, one word four times, two to four words three times, or a longer
 * phrase twice. People do say "no, no, no".
 */
export function withoutLoop(text: string): string {
    const words = text.trim().split(/\s+/), known = words.map(bare);
    for (let size = 1; size <= 10; size++) {
        const same = (at: number): boolean => { for (let i = 0; i < size; i++) if (known[at + i] !== known[at + i + size]) return false; return true; };
        let keep = words.length;
        // The last round may be cut off: `over` words of it are there.
        for (let over = 0; over < size; over++) {
            let start = words.length - over - size, rounds = 1;
            if (start < 0 || known.slice(start + size).some((word, i) => word !== known[start + i])) continue;
            while (start - size >= 0 && same(start - size)) { start -= size; rounds++; }
            if (rounds >= (size === 1 ? 4 : size <= 4 ? 3 : 2)) keep = Math.min(keep, start + size);
            // A longer phrase, one word such as "and", and the phrase again.
            else if (over >= 5 && over === size - 1) keep = Math.min(keep, start + over);
        }
        if (keep < words.length) return words.slice(0, keep).join(' ');
    }
    return text;
}
