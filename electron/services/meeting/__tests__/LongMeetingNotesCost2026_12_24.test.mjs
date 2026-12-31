// Putting the notes of a 3-hour meeting together held up the main process, so
// every window, for 0.4 to 0.9 s (found 2026-12-24): each finding is compared
// with all those before it, and every comparison took both texts apart again.
//
// Counted rather than timed, so a slow machine cannot fail it. Pure function;
// no platform branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const { MeetingSummaryReducer } = require(path.join(REPO, 'dist-electron/electron/services/meeting/MeetingSummaryReducer.js'));

const reduce = (parts) => new MeetingSummaryReducer().reduce({
    title: 'Call',
    atoms: parts.map((p, i) => ({
        chunkIndex: i, timeRange: { startMs: i * 1000, endMs: i * 1000 + 999 }, brief: '', topics: [], people: [],
        decisions: [], actionItems: [], deadlines: [], openQuestions: [], risks: [], modeSpecificFindings: {}, ...p,
    })),
    normalizedTranscript: { segments: [], totalChars: 1000, totalTokensEstimate: 250, speakerQuality: 'high', qualityWarnings: [] },
    modeNoteSections: [{ title: 'Pricing' }],
});
const item = (text, more = {}) => ({ text, confidence: 'high', explicitness: 'explicit', evidence: [], ...more });

test('each text of a long meeting is taken apart once, not once per comparison', () => {
    let n = 0;
    const point = () => { n++; return `Point ${n} covers supplier${n} and region${n} with budget${n}`; };
    const parts = Array.from({ length: 20 }, () => ({
        modeSpecificFindings: { Pricing: Array.from({ length: 15 }, () => item(point())) },
        decisions: Array.from({ length: 5 }, () => item(point())),
        actionItems: Array.from({ length: 5 }, () => item(point(), { owner: 'Ana' })),
        deadlines: Array.from({ length: 2 }, () => item(point(), { owner: 'Ana', deadline: 'Friday' })),
    }));
    const { toLowerCase } = String.prototype;
    let calls = 0;
    let notes;
    // eslint-disable-next-line no-extend-native
    String.prototype.toLowerCase = function () { if (this.startsWith('Point ')) calls++; return toLowerCase.call(this); };
    try { notes = reduce(parts); } finally { String.prototype.toLowerCase = toLowerCase; } // eslint-disable-line no-extend-native
    assert.deepEqual([notes.sections[0].bullets.length, notes.decisions.length, notes.actionItems.length], [300, 100, 140], 'different points all stay');
    assert.ok(calls <= n * 8, `${n} texts were taken apart ${calls} times`);
});

test('a text replaced by a fuller one is compared as the fuller one', () => {
    const terse = 'Billing fix ships Friday once security review passes';
    const fuller = 'Billing fix ships Friday once security review passes, Dana confirmed';
    const third = 'Billing fix ships Friday once legal review passes, Dana agreed'; // close to the fuller text only
    const texts = (...said) => {
        const notes = reduce(said.map((text) => ({ modeSpecificFindings: { Pricing: [item(text)] }, decisions: [item(text)] })));
        return [notes.sections[0].bullets.map((b) => b.text), notes.decisions.map((d) => d.text)];
    };
    assert.deepEqual(texts(terse, third), [[terse, third], [terse, third]]);
    assert.deepEqual(texts(terse, fuller, third), [[fuller], [fuller]]);
});
