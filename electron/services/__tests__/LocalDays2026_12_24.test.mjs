// A meeting's day in the outputs is the day on the user's own calendar. Until
// 2026-12-24 three of them took the UTC day: the MCP server's from / to range,
// Salesforce's ActivityDate and the name of an exported file. A meeting at
// 16:30 in Los Angeles was dated the next day, one at 09:15 in Sydney the day
// before.
//
// The zone is set through TZ, and each test first checks that it is in use. Run
// on macOS only so far.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => require(path.join(REPO, 'dist-electron/electron/services/outputs', p));
const { runTool, parseDateBound } = dist('mcpServer.js');
const { salesforceActivityDate } = dist('crm.js');
const { notesFileStem } = dist('exportFiles.js');
const { sampleNotesDocument } = dist('webhooks.js');
const { briefPromptInput } = dist('../assist/meetingBrief.js');
const { buildWebSearchPromptBlock } = dist('../webSearch/chatWebSearch.js');
const { exportBundleRoot, exportPack } = dist('../knowledge/OkfMarkdownExporter.js');

const zoneBefore = process.env.TZ;
after(() => { if (zoneBefore === undefined) delete process.env.TZ; else process.env.TZ = zoneBefore; });

for (const [zone, evening, morningAfter] of [
    // Local time of the two meetings: 23 December 16:30, 24 December 09:15.
    ['America/Los_Angeles', '2026-12-24T00:30:00.000Z', '2026-12-24T17:15:00.000Z'],
    ['Europe/Berlin', '2026-12-23T15:30:00.000Z', '2026-12-24T08:15:00.000Z'],
    ['Australia/Sydney', '2026-12-23T05:30:00.000Z', '2026-12-23T22:15:00.000Z'],
]) {
    test(`${zone}: a meeting belongs to the day it was held on`, () => {
        process.env.TZ = zone;
        assert.deepEqual([new Date(evening).getDate(), new Date(evening).getHours(), new Date(morningAfter).getDate()], [23, 16, 24], 'the zone is in use');
        const meetings = [{ id: 'morning-after', title: 'B', date: morningAfter }, { id: 'evening', title: 'A', date: evening }];
        const on = (day) => JSON.parse(runTool({ listMeetings: () => meetings }, 'list_meetings', { from: day, to: day })).meetings.map((m) => m.id);
        assert.deepEqual(on('2026-12-23'), ['evening']);
        assert.deepEqual(on('2026-12-24'), ['morning-after']);
        assert.equal(salesforceActivityDate(evening), '2026-12-23');
        assert.equal(salesforceActivityDate(morningAfter), '2026-12-24');
        assert.equal(notesFileStem('Weekly sync', evening), 'Weekly sync 2026-12-23');
        assert.equal(notesFileStem('Weekly sync', morningAfter), 'Weekly sync 2026-12-24');

        // Added 2026-12-25: what the AI is told, the change log of exported knowledge, the test delivery.
        for (const [at, day] of [[evening, '2026-12-23'], [morningAfter, '2026-12-24']]) {
            const brief = briefPromptInput({
                title: 'Next', people: [{ name: 'Ana', lastMet: { startMs: Date.parse(at), title: 'Sync' }, theirOpenItems: [] }],
                lastTime: { date: at, bullets: [] }, yourOpenItems: [], recentEmails: [{ subject: 'SOW', from: 'ana@example.com', date: at, snippet: '' }],
            });
            assert.deepEqual(brief.match(/\d{4}-\d\d-\d\d/g), [day, day, day], brief);
            assert.match(buildWebSearchPromptBlock({ kind: 'explicit', query: 'kafka' }, [], new Date(at)), new RegExp(`just now \\(${day}\\)`));
            const pack = { fileName: 'guide.pdf', updatedAt: at, packVersion: 1, cards: [], stats: { cardCount: 0, entityCount: 0 } };
            const logs = [...exportBundleRoot([pack]), ...exportPack(pack, { sourceFileId: 'f', sourceFileName: 'guide.pdf' })].filter((f) => f.path.endsWith('log.md'));
            assert.deepEqual(logs.map((f) => f.content.match(/^## (.*)$/m)[1]), [day, day]);
            assert.equal(sampleNotesDocument(Date.parse(at)).dateLabel, day);
        }
    });
}

test('a day of 23 or 25 hours is covered whole; a time or a bad date is read as before', () => {
    process.env.TZ = 'Europe/Berlin';
    const hours = (day) => (parseDateBound(day, true) + 1 - parseDateBound(day, false)) / 3_600_000;
    assert.deepEqual([hours('2026-03-29'), hours('2026-06-01'), hours('2026-10-25')], [23, 24, 25]);
    assert.equal(parseDateBound('2026-12-23T09:00:00Z', true), Date.parse('2026-12-23T09:00:00Z'));
    assert.equal(parseDateBound(undefined, true), undefined);
    assert.throws(() => parseDateBound('last week', false), /is not a date/);
    assert.equal(notesFileStem('Weekly sync', '2026-12-23'), 'Weekly sync 2026-12-23', 'a day alone stays as written');
});
