// A long meeting is read in parts. When the model answered only some of them (a
// rate limit in the middle of a 3-hour call), the notes were made from those and
// saved as if they covered everything: coverage 100 %, and the sentence that says
// how many parts are missing was put where no screen shows it (found 2026-12-24).
//
// Pure pipeline with a fake model; no platform branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isHiddenQualityNote } from '../../../../src/lib/meetingNotesView.mjs';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const { MeetingContextAssembler } = require(path.join(REPO, 'dist-electron/electron/services/meeting/MeetingContextAssembler.js'));

const WORDS = 'pricing renewal contract supplier launch budget onboarding migration customer security review roadmap invoice support regression latency forecast hiring design partner'.split(' ');
const line = (n) => Array.from({ length: 22 }, (_, i) => WORDS[(n * 7 + i * 5) % WORDS.length]).join(' ');
const transcript = Array.from({ length: 700 }, (_, i) => ({ speaker: i % 2 ? 'interviewer' : 'user', text: `${line(i)}.`, timestamp: 1_000_000 + i * 8000, origin: 'stt', final: true }));

/** Notes of the meeting when the model answers part number n (counted from 0) only if `answers(n)`. */
async function notes(answers) {
    const parts = new Map();
    const llm = new Proxy({}, { get: (_o, k) => (k !== 'generateMeetingSummary' ? async () => '' : async (prompt, text) => {
        // A part asked again (a retry) gets the answer it got before.
        if (!parts.has(text)) parts.set(text, parts.size);
        if (!answers(parts.get(text))) throw new Error('429');
        return JSON.stringify({ brief: 'They went over the plan.', topics: ['plan'], decisions: [{ text: `Decision of part ${parts.get(text)}` }], actionItems: [], openQuestions: [], risks: [], people: [], modeSpecificFindings: {} });
    }) });
    const { summary, meta } = await new MeetingContextAssembler(llm).assembleSummary({ transcript, title: 'Quarterly review' });
    const shown = summary.sourceQuality.warnings.filter((w) => !isHiddenQualityNote(w));
    return { summary, meta, shown };
}

test('notes made from one part of many say so on the page, and do not count as full coverage', async () => {
    const { summary, meta, shown } = await notes((n) => n === 0);
    assert.ok(meta.chunkCount >= 8, `a long meeting (${meta.chunkCount} parts)`);
    assert.equal(summary.decisions.length, 1);
    assert.equal(shown.length, 1);
    assert.equal(shown[0], `${meta.chunkCount - 1} of the meeting's ${meta.chunkCount} parts could not be summarized and are missing from these notes.`);
    const share = 100 / meta.chunkCount;
    assert.ok(Math.abs(meta.transcriptCoveragePercent - share) <= share / 2, `coverage ${meta.transcriptCoveragePercent} %`);
});

test('one missing part is said in the singular', async () => {
    const { meta, shown } = await notes((n) => n !== 2);
    assert.equal(shown[0], `1 of the meeting's ${meta.chunkCount} parts could not be summarized and is missing from these notes.`);
});

test('a meeting whose every part was answered is as before: full coverage, nothing to say', async () => {
    const { summary, meta, shown } = await notes(() => true);
    assert.equal(summary.decisions.length, meta.chunkCount);
    assert.equal(meta.transcriptCoveragePercent, 100);
    assert.deepEqual(shown, []);
});
