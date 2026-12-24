// A call names the people on the other side, and each saved line carries its
// person's id ("speaker_2"). Notes written again from the saved lines read
// "Speaker 2: I will send the deck", not "Priya: …": the names were looked up by
// the line's channel, and the id then overwrote any name. So Regenerate and
// Resume replaced the names in notes that had them.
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

describe('names from the call, when the notes are written again', () => {
    let tmpDir, MeetingPersistence, DatabaseManager;
    const originalLoad = Module._load;

    before(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-call-names-again-'));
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
    after(() => {
        Module._load = originalLoad;
        delete process.env.NATIVELY_MEETING_MODE_AUTODETECT;
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
    });

    const HELD = Date.now() - 86_400_000;
    /** A group call as saved: two people on the other side, each line with its person's id. */
    const saveCall = (id) => DatabaseManager.getInstance().saveMeeting({
        id, title: 'Ship sync', date: new Date(HELD).toISOString(), duration: '10:00', summary: '',
        detailedSummary: { schemaVersion: 3, title: 'Ship sync', overview: 'Priya sends the deck.', tldr: [], sectionsV3: [], decisions: [], actionItems: [], actionItemsV3: [], keyPoints: [], openQuestions: [], risks: [], speakerLabels: { me: 'Sam', speaker_2: 'Priya', speaker_3: 'Dan' } },
        transcript: [
            ['user', 'Can we ship on Friday?'], ['interviewer', 'I will send the deck tomorrow.', 'speaker_2'],
            ['interviewer', 'And I will fix the billing bug.', 'speaker_3'], ['user', 'Great, thanks both.'], ['interviewer', 'Somebody unknown said this.'],
        ].map(([speaker, text, speakerId], i) => ({ speaker, text, timestamp: HELD + 1000 * (i + 1), origin: 'stt', final: true, ...(speakerId ? { speakerId } : {}) })),
        usage: [], isProcessed: true, summaryStatus: 'completed',
    }, HELD, 600_000);
    const reads = [
        'Sam: Can we ship on Friday?', 'Priya: I will send the deck tomorrow.', 'Dan: And I will fix the billing bug.', 'Sam: Great, thanks both.', 'Speaker 1: Somebody unknown said this.',
    ];
    /** A model that answers nothing and keeps the transcript lines it was given. */
    const reader = () => {
        const seen = [];
        const take = (args) => { for (const a of args) if (typeof a === 'string') for (const m of a.matchAll(/^\[\d+s\] (.+)$/gm)) seen.push(m[1]); return '{}'; };
        return { seen, llm: new Proxy({}, { get: () => async (...args) => take(args) }) };
    };
    const session = (startedAt = Date.now()) => {
        let lines = [];
        return {
            flushInterimTranscript() {}, getSessionStartTime: () => startedAt, markMeetingStart() {}, getMeetingMetadata: () => null,
            getPersistableTranscript: () => lines, getPersistableUsage: () => [], getFullSessionContext: () => '', reset() { lines = []; }, say: (l) => lines.push(l),
        };
    };

    test('Regenerate reads each line under its person\'s name', async () => {
        saveCall('regenerate');
        const { seen, llm } = reader();
        await new MeetingPersistence(session(), llm).regenerateSavedMeeting('regenerate', { noteTemplateId: null });
        assert.deepEqual(seen.slice(0, reads.length), reads);
    });

    test('a resumed meeting reads its first part the same way', async () => {
        saveCall('resumed');
        const { seen, llm } = reader();
        const at = Date.now() - 20_000;
        const s = session(at);
        const mp = new MeetingPersistence(s, llm);
        mp.beginLiveMeeting(at, { resume: mp.loadResumeBase('resumed') });
        // The resumed part's "speaker_2" is a voice number of the transcription provider, not the saved part's Priya.
        [['user', 'One more thing: the demo video.', 'speaker_1@0'], ['interviewer', 'I can take the demo video.', 'speaker_2'], ['interviewer', 'Good, by Monday please.']]
            .forEach(([speaker, text, speakerId], i) => s.say({ speaker, text, timestamp: at + 1000 * (i + 1), origin: 'stt', final: true, ...(speakerId ? { speakerId } : {}) }));
        await mp.stopMeeting();
        for (let i = 0; i < 1500 && mp.processing.size > 0; i++) await new Promise((r) => setTimeout(r, 5));
        assert.deepEqual(seen.slice(0, reads.length + 3), [...reads,
            'Sam: One more thing: the demo video.', 'Speaker 2: I can take the demo video.', 'Speaker 1: Good, by Monday please.']);
    });

    test('a voice id gives no line somebody else\'s name', () => {
        const { SpeakerLabelService } = require(dist('services/meeting/SpeakerLabelService.js'));
        const { TranscriptNormalizer } = require(dist('services/meeting/TranscriptNormalizer.js'));
        const say = (speaker, speakerId) => ({ speaker, speakerId, text: 'We ship it on Friday then.', timestamp: 0, final: true });
        const names = (lines, labels) => lines.map((l) => new TranscriptNormalizer().normalize(new SpeakerLabelService().applyLabels([l], labels)).segments[0].speaker);
        const labels = { me: 'Sam', speaker_1: 'Carol', speaker_2: 'Priya' };
        assert.deepEqual(names([
            say('interviewer', 'speaker_2'),
            say('interviewer', 'speaker_4'), // a person without a name is not the unnamed voice
            say('interviewer'),
            say('user', 'speaker_2'), // the microphone, with the transcription provider's own voice ids
            say('user', 'speaker_1@3'),
        ], labels), ['Priya', 'Speaker 4', 'Carol', 'Sam', 'Sam']);
        assert.deepEqual(names([say('Priya Nair', 'speaker_2')]), ['Priya Nair'], 'named by the call while its notes are first written');
    });
});
