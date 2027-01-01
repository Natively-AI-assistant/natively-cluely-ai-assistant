// Writing notes or a follow-up takes seconds to minutes. What the user changes
// meanwhile must stand, and a meeting written later keeps its own day.
//
//   - The follow-up email wrote back the notes it had read before the model
//     call: an edit, a renamed speaker or a finished Regenerate was undone.
//   - Regenerate carried the speaker names and the follow-up over from the notes
//     as they were when it started.
//   - Regenerate dropped the list of who was in the call, so the next
//     Regenerate and the People view no longer knew them.
//   - A meeting recovered after a crash or quit was dated the day the app was
//     opened again, and its transcript never reached search.
//
// Run under the electron runner (better-sqlite3's ABI). No platform branches.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(REPO, 'dist-electron/electron', p);

describe('notes written over what changed meanwhile', () => {
    let tmpDir, MeetingPersistence, DatabaseManager;
    const originalLoad = Module._load;
    const created = new Set();

    before(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-newer-edits-'));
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
    });
    afterEach(() => {
        for (const id of created) { try { db().deleteMeeting(id); } catch { /* gone */ } }
        created.clear();
    });
    after(() => {
        Module._load = originalLoad;
        delete process.env.NATIVELY_MEETING_MODE_AUTODETECT;
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
    });

    const db = () => DatabaseManager.getInstance();
    const session = () => ({
        flushInterimTranscript() {}, getSessionStartTime: () => Date.now(), markMeetingStart() {}, getMeetingMetadata: () => null,
        getPersistableTranscript: () => [], getPersistableUsage: () => [], getFullSessionContext: () => '', reset() {},
    });
    const DAY = 86_400_000;
    const HELD = Date.now() - 3 * DAY;
    const lines = ['Can we hold the launch?', 'Yes, to the 18th.', 'Billing fix first.', 'Agreed.']
        .map((text, i) => ({ speaker: i % 2 ? 'interviewer' : 'user', text, timestamp: HELD + 1000 * (i + 1), origin: 'stt', final: true }));

    /** A model that answers, and runs `during` once while it is "thinking". */
    const model = (during = () => {}) => {
        let once = during;
        const run = () => { const f = once; once = () => {}; f(); };
        const reply = (prompt) => {
            run();
            if (/ONE chronological transcript chunk/.test(String(prompt))) {
                return JSON.stringify({
                    chunkIndex: 0, timeRange: { startMs: 0, endMs: 1 }, brief: 'The launch moves to Nov 18.', topics: ['launch'],
                    decisions: [{ text: 'Move the launch to Nov 18', confidence: 'high', evidence: [{ speakerName: 'Speaker 1', timestampMs: 2000, quote: 'Yes, to the 18th.' }] }],
                    actionItems: [], openQuestions: [], risks: [], people: [], importantQuotes: [], modeSpecificFindings: {},
                });
            }
            return JSON.stringify({ overview: 'Launch moves to Nov 18.', keyPoints: ['Billing fix first'], actionItems: ['Draft release notes'], subject: 'Launch', body: 'Hi all, the launch moves to Nov 18.' });
        };
        return new Proxy({ generateMeetingSummary: async (prompt) => reply(prompt) }, { get: (o, k) => (k in o ? o[k] : async (...args) => { run(); return typeof args[0] === 'string' ? reply(args[0]) : ''; }) });
    };
    const save = (id, detailedSummary, over = {}) => {
        db().saveMeeting({
            id, title: 'Q4 launch sync', date: new Date(HELD).toISOString(), duration: '10:00', summary: '',
            detailedSummary, transcript: lines, usage: [], isProcessed: true, summaryStatus: 'completed', ...over,
        }, HELD - 600_000, 600_000);
        created.add(id);
        return id;
    };
    const notes = (over = {}) => ({
        schemaVersion: 3, title: 'Q4 launch sync', overview: 'Launch moves to Nov 18.', tldr: ['Launch moves to Nov 18.'], sectionsV3: [], decisions: [],
        actionItems: ['Draft release notes'], actionItemsV3: [{ id: 'a1', text: 'Draft release notes' }], keyPoints: [], openQuestions: [], risks: [], ...over,
    });
    const saved = (id) => db().getMeetingDetailedSummary(id).detailedSummary;

    test('a follow-up email is added to the notes as they are when it is ready', async () => {
        const id = save('followup-edit', notes());
        const edit = () => assert.equal(db().replaceDetailedSummary(id, { ...saved(id), overview: 'Edited while the email was written.', speakerLabels: { speaker_1: 'Priya' } }), true);
        assert.equal(await new MeetingPersistence(session(), model(edit)).regenerateFollowUpDraft(id), true);
        assert.ok(saved(id).followUpDraft, 'the email is there');
        assert.equal(saved(id).overview, 'Edited while the email was written.', 'and the edit stands');
        assert.deepEqual(saved(id).speakerLabels, { speaker_1: 'Priya' });
    });

    test('a follow-up for a meeting deleted meanwhile brings nothing back', async () => {
        const id = save('followup-deleted', notes());
        assert.equal(await new MeetingPersistence(session(), model(() => db().deleteMeeting(id))).regenerateFollowUpDraft(id), false);
        assert.equal(db().getMeetingDetails(id), null);
    });

    test('Regenerate keeps a speaker renamed and an email written while it ran, and archives the notes it replaced', async () => {
        const id = save('regenerate-edit', notes());
        const edit = () => db().replaceDetailedSummary(id, { ...saved(id), overview: 'Edited while Regenerate ran.', speakerLabels: { speaker_1: 'Priya' }, followUpDraft: { subject: 'Kept', body: 'Kept' } });
        assert.equal(await new MeetingPersistence(session(), model(edit)).regenerateSavedMeeting(id, { noteTemplateId: null }), true);
        assert.deepEqual(saved(id).speakerLabels, { speaker_1: 'Priya' });
        assert.deepEqual(saved(id).followUpDraft, { subject: 'Kept', body: 'Kept' });
        assert.match(JSON.stringify(db().getMeetingDetails(id).notesVersions ?? db().getNotesVersions?.(id) ?? []), /Edited while Regenerate ran/, 'the edited text is in the older version, not lost');
    });

    test('Regenerate keeps who was in the call', async () => {
        const id = save('regenerate-people', notes({ callParticipants: ['Priya', 'Sam'], speakerConfidence: { speaker_1: 0.9 } }));
        assert.equal(await new MeetingPersistence(session(), model()).regenerateSavedMeeting(id, { noteTemplateId: null }), true);
        assert.deepEqual(saved(id).callParticipants, ['Priya', 'Sam']);
        assert.deepEqual(saved(id).speakerConfidence, { speaker_1: 0.9 });
    });

    describe('a meeting recovered after a crash or quit', () => {
        const cutOff = (id, transcript = lines) => save(id, { actionItems: [], keyPoints: [] }, { isProcessed: false, title: 'Processing...', summaryStatus: 'queued', transcript });
        const recover = async (listener) => {
            const mp = new MeetingPersistence(session(), model());
            mp.setRecoveredListener?.(listener);
            await mp.recoverUnprocessedMeetings();
        };

        test('keeps the day it was held', async () => {
            const spoken = cutOff('recovered-day');
            const chat = cutOff('recovered-chat', [{ speaker: 'user', text: 'typed only', timestamp: HELD, origin: 'manual_chat' }]);
            await recover(() => {});
            for (const id of [spoken, chat]) {
                assert.equal(db().getMeetingDetails(id).isProcessed, true, id);
                assert.equal(db().getMeetingDetails(id).date, new Date(HELD).toISOString(), id);
            }
        });

        test('is handed to search, once its notes are saved', async () => {
            const id = cutOff('recovered-search');
            const told = [];
            await recover((m) => told.push([m, db().getMeetingDetails(m).isProcessed]));
            assert.deepEqual(told, [[id, true]]);
        });

        test('a listener that fails does not fail the recovery', async () => {
            const id = cutOff('recovered-throw');
            await recover(() => { throw new Error('search is closed'); });
            assert.equal(db().getMeetingDetails(id).summaryStatus, 'completed');
        });
    });
});
