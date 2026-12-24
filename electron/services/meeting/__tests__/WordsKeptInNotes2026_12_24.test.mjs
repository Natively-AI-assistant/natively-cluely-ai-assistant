// What the notes model reads is the transcript without its fillers. That
// cleaning also took words that say something (found 2026-12-24): "er" and "um"
// out of German, Danish and Portuguese, the end of "créer" and the start of
// "ahí", digits out of an account number read aloud, "you know" out of "Do you
// know the deadline?", and a reply of one character ("对", "5"). And a decision
// longer than 240 characters was cut in the middle of a word.
//
// Pure functions; no platform branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const dist = (p) => require(path.join(REPO, 'dist-electron/electron/services/meeting', p));
const { TranscriptNormalizer } = dist('TranscriptNormalizer.js');
const { sanitizeDecisions } = dist('MeetingSummaryV3.js');

/** The lines of a meeting as the notes model reads them. */
const read = (lines) => new TranscriptNormalizer()
    .normalize(lines.map((text, i) => ({ speaker: i % 2 ? 'interviewer' : 'user', text, timestamp: 1_000_000 + i * 5000 })))
    .segments.map((s) => s.text);

for (const [language, lines] of Object.entries({
    German: ['Wer übernimmt das?', 'Er.', 'Er kommt um acht.', 'Gut, dann ist das Treffen um 15 Uhr und nicht um 16 Uhr.'],
    Danish: ['Projektet er forsinket.', 'Det er ikke godt, og budgettet er brugt.'],
    Dutch: ['Er zijn drie problemen.', 'Dat is niet goed, maar er is een plan.'],
    Portuguese: ['Quero um.', 'Precisamos de um servidor e não de dois.'],
    French: ['Il faut créer un compte et recréer la base.', 'Oui, il faut gérer ça demain.'],
    Spanish: ['Ahí está el problema.', 'Sí, lo dejamos ahí.'],
})) {
    test(`${language}: nothing is taken out of a sentence`, () => assert.deepEqual(read(lines), lines));
}

test('English that says something is left alone', () => {
    const lines = [
        'My account number is 4 4 4 7 0 0 0 2.', 'And the code is nine nine nine one.',
        'Do you know the deadline?', 'What I mean is we ship on Friday, as far as you know.', 'I mean it.',
        'The ER visit is in the ER diagram.', 'Uh-huh.',
    ];
    assert.deepEqual(read(lines), lines);
});

test('real fillers and stutters still go', () => {
    assert.deepEqual(read([
        'So um we should, uh, ship the the the fix on Friday.',
        'Um, I think, you know, it is late.',
        'I mean, we could wait. I mean we have to.',
        'And you know, er, the budget is, hmm, tight',
        'Um.', 'Uh, um.', 'You know.', 's', 'I',
    ]), ['So we should, ship the fix on Friday.', 'I think, it is late.', 'we could wait. we have to.', 'And the budget is, tight']);
});

test('a reply of one character is kept when it is a word or a number', () => {
    assert.deepEqual(read(['合同今天可以签吗？', '对', '要几份？', '3', '계약서 보내셨어요?', '네.', '。']),
        ['合同今天可以签吗？', '对', '要几份？', '3', '계약서 보내셨어요?', '네.']);
});

test('a decision too long for its line ends on a whole word', () => {
    const cut = (text) => sanitizeDecisions([{ text }], 5)[0].text;
    const long = 'The pilot starts on 4 January with the two Berlin teams, runs for six weeks on the existing contract at the current price of 3,100 euros a month, and only moves to the annual plan at 2,400 euros a month if both team leads sign off in writing before 15 February.';
    const shown = cut(long);
    assert.ok(shown.length <= 240 && shown.length > 200, `${shown.length} characters`);
    assert.ok(shown.endsWith('…'));
    assert.ok(long.startsWith(`${shown.slice(0, -1)} `), 'whole words of the original');
    const fits = 'word '.repeat(48).trim() + '.'; // 240 characters
    assert.equal(fits.length, 240);
    assert.equal(cut(fits), fits);
    assert.ok(cut(`${'契'.repeat(238)}😀契约`).isWellFormed(), 'never half an emoji');
});
