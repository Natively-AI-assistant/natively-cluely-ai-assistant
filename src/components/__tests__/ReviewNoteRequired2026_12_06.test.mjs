// The owner, 2026-12-06: only 7 of 67 in-app reviews had words. The card still
// opens on five stars; a five-star review may be sent with or without a note,
// but one to four stars needs the reason ("What would make it a 5?" at four),
// so every review that comes in is either five stars or carries what is wrong.
// The card must not get bigger: the rule lives in the existing note box,
// placeholder and button, with no new row.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODAL = readFileSync(join(HERE, '../ReviewModal.tsx'), 'utf8');
const CSS = readFileSync(join(HERE, '../ReviewModal.css'), 'utf8');
const IPC = readFileSync(join(HERE, '../../../electron/ipcHandlers.ts'), 'utf8');

/** Pull one exported pure function out of the modal and evaluate it. */
function load(name) {
    const m = new RegExp(`export function ${name}\\(rating: number\\): \\w+ \\{([\\s\\S]*?)\\n\\}`).exec(MODAL);
    assert.ok(m, `${name} is exported from ReviewModal.tsx`);
    return new Function('rating', m[1]);
}
const required = load('reviewNoteRequired');
const prompt = load('reviewNotePrompt');

describe('Review card: a note below five stars', () => {
    test('the card still opens on five stars', () => {
        assert.match(MODAL, /const DEFAULT_RATING = 5\n/);
    });

    test('a note is required for one to four stars, optional at five', () => {
        for (const r of [1, 2, 3, 4]) assert.equal(required(r), true, `${r} stars`);
        assert.equal(required(5), false);
    });

    test('the box asks the question for the rating', () => {
        assert.equal(prompt(5), 'What do you use Natively for most?');
        assert.match(prompt(4), /^What would make it a 5\?/);
        for (const r of [1, 2, 3]) assert.match(prompt(r), /^What went wrong\?/);
        assert.doesNotMatch(prompt(5), /Optional/, 'the owner removed "Optional"');
        assert.match(MODAL, /placeholder=\{notePrompt\}/);
    });

    test('Send stays off below five stars until there is a note', () => {
        assert.match(MODAL, /const canSubmit = rating >= 1 && rating <= 5 && !submitting && \(!noteRequired \|\| hasNote\)/);
        assert.match(MODAL, /if \(reviewNoteRequired\(rating\) && !note\) return/, 'the submit handler holds the same line');
        assert.match(MODAL, /noteRequired \|\| hasNote \? "Send review" : "Send rating"/);
    });

    test('a lower rating moves the caret into the box', () => {
        assert.match(MODAL, /setRating\(n\)\s*\/\/[^\n]*\n\s*if \(reviewNoteRequired\(n\)\) textareaRef\.current\?\.focus\(\)/);
    });

    test('step 2 only runs when there are words to sign', () => {
        assert.match(MODAL, /if \(note\) \{\s*setStep\("testimonial"\)\s*\} else \{\s*setAttributionSkipped\(true\)\s*setStep\("thanks"\)/);
    });

    test('the asking state is an edge colour, not a new row', () => {
        assert.match(CSS, /\.review-note\.is-asking \{ box-shadow: inset 0 0 0 1px/);
        assert.match(CSS, /\.review-note\.is-asking:focus-within \{ box-shadow:/);
    });

    test('the main process refuses one to four stars with no note', () => {
        assert.match(IPC, /if \(payload\.rating < 5 && !reviewText\) \{\s*return \{ ok: false, error: 'review_text_required_below_5' \};/);
        assert.match(MODAL, /review_text_required_below_5: "/, 'and the card has words for that code');
    });
});
