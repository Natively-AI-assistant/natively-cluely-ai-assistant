// The first notes of a meeting take seconds to minutes after Stop, and their
// save wrote over whatever happened to the meeting in between:
//
//   - A meeting deleted meanwhile (or wiped with all data) came back complete,
//     transcript included, and went out to its webhooks and automatic sends.
//   - A speaker renamed meanwhile had the old name again, in the notes too.
//
// Run under the electron runner (better-sqlite3's ABI). No platform branches.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(REPO, 'dist-electron/electron', p);

describe('the first notes, saved over what changed while they were written', () => {
    let tmpDir, MeetingPersistence, DatabaseManager, SpeakerLabelService;
    const originalLoad = Module._load;

    before(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-first-notes-'));
        process.env.NATIVELY_TEST_USERDATA = tmpDir;
        process.env.NATIVELY_MEETING_MODE_AUTODETECT = 'false';
        const electronStub = {
            app: { getPath: () => tmpDir, isPackaged: false, isReady: () => true, getVersion: () => '0.0.0', on: () => {}, once: () => {}, whenReady: () => Promise.resolve() },
            BrowserWindow: { getAllWindows: () => [] },
            safeStorage: { isEncryptionAvailable: () => false },
            shell: {}, ipcMain: { handle: () => {}, on: () => {} },
            Notification: class { static isSupported() { return false; } on() {} show() {} },
        };
        Module._load = function (request, parent, isMain) {
            if (request === 'electron') return electronStub;
            return originalLoad.call(this, request, parent, isMain);
        };
        ({ MeetingPersistence } = require(dist('MeetingPersistence.js')));
        ({ DatabaseManager } = require(dist('db/DatabaseManager.js')));
        ({ SpeakerLabelService } = require(dist('services/meeting/SpeakerLabelService.js')));
    });
    after(() => {
        Module._load = originalLoad;
        delete process.env.NATIVELY_MEETING_MODE_AUTODETECT;
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
    });

    const db = () => DatabaseManager.getInstance();
    const talk = [
        'Can we hold the launch until the billing fix is in, the customer asked again',
        'Yes, to the 18th, I will write to them after this call and send the new plan',
        'Billing fix first then and we test it with the two pilot teams before that',
        'Agreed, moving it, and I will also send you the numbers for the quarter tonight',
        'Thanks everyone, let us talk again on Monday about the pilot and the numbers',
    ];
    const chunkReply = JSON.stringify({
        brief: 'Speaker 1 moves the launch.', topics: ['launch'], decisions: [{ text: 'Move the launch to the 18th' }],
        actionItems: [{ text: 'Write to the customer', owner: 'Speaker 1', explicitness: 'explicit' }], openQuestions: [], risks: [], people: [], modeSpecificFindings: {},
    });

    /** Stop a meeting and wait for its notes; `meanwhile(id)` runs once, while the model is writing them. */
    async function stopAndWrite({ meanwhile = () => {}, metadata = null, arrange = () => {} } = {}) {
        const start = Date.now() - 600_000;
        let lines = [...talk, ...talk.map((t) => `And ${t}`), ...talk.map((t) => `So ${t}`)]
            .map((text, i) => ({ speaker: i % 2 ? 'interviewer' : 'user', text, timestamp: start + 5000 * (i + 1), origin: 'stt', final: true }));
        const session = {
            flushInterimTranscript() {}, getSessionStartTime: () => start, markMeetingStart() {}, getMeetingMetadata: () => metadata,
            getPersistableTranscript: () => lines, getPersistableUsage: () => [], getFullSessionContext: () => '', reset() { lines = []; },
        };
        let id; let asked = 0;
        const llm = new Proxy({}, { get: (_o, k) => (k !== 'generateMeetingSummary' ? async () => '' : async (prompt) => {
            if (asked++ === 0) meanwhile(id);
            return /ONE chronological/.test(String(prompt)) ? chunkReply : '{}';
        }) });
        const mp = new MeetingPersistence(session, llm);
        const told = [];
        mp.setNotesSavedListener((m) => told.push(['search', m]));
        mp.connectorsNotesReady = (m) => told.push(['connectors', m]);
        id = mp.beginLiveMeeting(start, {});
        arrange();
        await mp.stopMeeting();
        for (let i = 0; i < 1500 && mp.processing.size > 0; i++) await new Promise((r) => setTimeout(r, 5));
        await new Promise((r) => setTimeout(r, 30)); // what follows a save without being waited for
        assert.ok(asked > 0, 'the model was asked');
        return { id, told, details: db().getMeetingDetails(id) };
    }
    /** What a rename on the meeting page does (IPC update-meeting-speaker-labels). */
    const rename = (labels) => (id) => {
        const svc = new SpeakerLabelService();
        assert.equal(db().updateSpeakerLabels(id, labels, (d) => svc.applyRenamesToSummary(d, d?.speakerLabels, labels)), true);
    };

    for (const [what, wipe] of [['deleted', (id) => assert.equal(db().deleteMeeting(id), true)], ['cleared with all data', () => assert.equal(db().clearAllData(), true)]]) {
        test(`a meeting ${what} meanwhile stays gone, and nobody hears of its notes`, async () => {
            const { details, told } = await stopAndWrite({ meanwhile: wipe });
            assert.equal(details, null);
            assert.deepEqual(told, []);
        });
    }

    /** `prepare` fails for statements `matching`, `times` times (the bundles share only the sqlite module). */
    function failingSql(matching, times = Infinity) {
        const proto = require('better-sqlite3').prototype;
        const prepare = proto.prepare;
        const failed = { count: 0, stop: () => { proto.prepare = prepare; } };
        proto.prepare = function (sql) {
            if (matching.test(sql) && failed.count < times) { failed.count += 1; throw new Error('database is locked'); }
            return prepare.call(this, sql);
        };
        return failed;
    }

    test('a meeting whose first save failed is still saved with its notes', async () => {
        let sql;
        const { details, told, id } = await stopAndWrite({ arrange: () => { sql = failingSql(/INSERT INTO meetings /, 1); } }).finally(() => sql.stop());
        assert.equal(sql.count, 1, 'the save at Stop failed');
        assert.equal(details?.summaryStatus, 'completed');
        assert.equal(details.transcript.length, 15);
        assert.deepEqual(told, [['search', id], ['connectors', id]]);
    });

    test('a read that fails is not taken for a deletion', async () => {
        let sql;
        let id;
        await stopAndWrite({ meanwhile: (m) => { id = m; sql = failingSql(/^SELECT summary_json FROM meetings WHERE id = \?$/); } }).catch(() => {}).finally(() => sql.stop());
        assert.ok(sql.count > 0, 'the row could not be read');
        assert.equal(db().getMeetingDetails(id)?.summaryStatus, 'completed');
    });

    test('a speaker renamed meanwhile keeps the name, in the notes too', async () => {
        const { details } = await stopAndWrite({ meanwhile: rename({ speaker_1: 'Priya' }) });
        assert.deepEqual(details.detailedSummary.speakerLabels, { speaker_1: 'Priya' });
        assert.deepEqual(details.detailedSummary.actionItemsV3.map((a) => a.owner), ['Priya']);
        assert.doesNotMatch(JSON.stringify([details.detailedSummary.overview, details.detailedSummary.actionItemsV3.map((a) => a.text)]), /Speaker 1/);
    });

    test('in a one-to-one call the name the user gave wins over the name the call gave', async () => {
        const metadata = { callKey: 'meet:abc-defg-hij', callRoster: { participants: ['Priya Nair'], spans: [] } };
        const plain = await stopAndWrite({ metadata });
        const voice = plain.details.transcript[1].speakerId;
        assert.equal(plain.details.detailedSummary.speakerLabels[voice], 'Priya Nair', 'the call names the other side');
        const { details } = await stopAndWrite({ metadata, meanwhile: rename({ speaker_1: 'Pri' }) });
        assert.equal(details.detailedSummary.speakerLabels[details.transcript[1].speakerId], 'Pri');
    });
});
