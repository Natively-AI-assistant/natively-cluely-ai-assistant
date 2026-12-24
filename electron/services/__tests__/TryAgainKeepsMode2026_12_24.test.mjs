// When the model could not be reached at Stop, the meeting was saved without
// the mode and the note template its notes were asked for in. "Try again" on
// the meeting page then wrote them in whatever mode was active by then, and a
// custom mode became the built-in General even when it was still active
// (found 2026-12-24).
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

describe('Try again after failed notes', () => {
    let tmpDir, MeetingPersistence, DatabaseManager, modes, investor, hiring;
    const originalLoad = Module._load;

    before(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-try-again-'));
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
        modes = require(dist('services/ModesManager.js')).ModesManager.getInstance();
        modes.ensureSeeded();
        investor = modes.createMode({ name: 'Investor calls', templateType: 'general' });
        modes.replaceNoteSectionsWith(investor.id, [{ title: 'Investor questions', description: 'What was asked' }, { title: 'Terms discussed', description: 'Valuation and round' }]);
        hiring = modes.createMode({ name: 'Hiring loop', templateType: 'general' });
        modes.replaceNoteSectionsWith(hiring.id, [{ title: 'Candidate answers', description: 'What they said' }]);
    });
    after(() => {
        Module._load = originalLoad;
        delete process.env.NATIVELY_MEETING_MODE_AUTODETECT;
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
    });

    const talk = [
        'Thanks for making the time today, shall we start with the round we are raising',
        'Yes, tell me about the valuation and what the money is for this time',
        'We are raising two million at a twelve million cap and most of it is hiring',
        'What does the board look like after the round and who else is in it',
        'Two founders and one investor seat, and our angels are following on again',
    ];
    /** The sections each notes call asks for. */
    let asked;
    const model = (reachable) => new Proxy({}, { get: (_o, k) => (k !== 'generateMeetingSummary' ? async () => '' : async (prompt) => {
        if (!reachable) throw new Error('fetch failed');
        asked.push(...[...String(prompt).matchAll(/SECTION "([^"]+)"/g)].map((m) => m[1]));
        return JSON.stringify({ brief: 'Round terms.', topics: ['round'], decisions: [{ text: 'Send the data room' }], actionItems: [], openQuestions: [], risks: [], people: [], modeSpecificFindings: {} });
    }) });
    /** Holds a meeting in "Investor calls", with `template` picked in the notepad, and stops it while the model is `reachable`. */
    async function hold({ reachable, template = null, lines = 15 }) {
        asked = [];
        modes.setActiveMode(investor.id);
        const start = Date.now() - 600_000;
        let transcript = [...talk, ...talk.map((t) => `And ${t}`), ...talk.map((t) => `So ${t}`)].slice(0, lines)
            .map((text, i) => ({ speaker: i % 2 ? 'interviewer' : 'user', text, timestamp: start + 5000 * (i + 1), origin: 'stt', final: true }));
        const mp = new MeetingPersistence({
            flushInterimTranscript() {}, getSessionStartTime: () => start, markMeetingStart() {}, getMeetingMetadata: () => null,
            getPersistableTranscript: () => transcript, getPersistableUsage: () => [], getFullSessionContext: () => '', reset() { transcript = []; },
        }, model(reachable));
        const id = mp.beginLiveMeeting(start, {});
        if (template) assert.equal(mp.setLiveNoteTemplate(template), true);
        await mp.stopMeeting();
        for (let i = 0; i < 1500 && mp.processing.size > 0; i++) await new Promise((r) => setTimeout(r, 5));
        return id;
    }
    const details = (id) => DatabaseManager.getInstance().getMeetingDetails(id);
    /** What the page's Try again does, with another mode active by then. */
    async function tryAgain(id) {
        asked = [];
        modes.setActiveMode(hiring.id);
        assert.equal(await new MeetingPersistence({}, model(true)).regenerateSavedMeeting(id), true);
        return details(id).detailedSummary.mode;
    }

    test('writes the notes in the mode the meeting ran in', async () => {
        const id = await hold({ reachable: false });
        assert.equal(details(id).summaryStatus, 'failed');
        const mode = await tryAgain(id);
        assert.deepEqual([...new Set(asked)], ['Investor questions', 'Terms discussed']);
        assert.equal(mode.selectedModeId, investor.id);
        assert.equal(mode.selectedModeName, 'Investor calls');
        assert.equal(details(id).summaryStatus, 'completed');
    });

    test('writes them in the note template picked during the meeting', async () => {
        const template = require(dist('services/meeting/noteTemplates.js')).noteTemplateById('stand-up');
        const id = await hold({ reachable: false, template: template.id });
        const mode = await tryAgain(id);
        assert.deepEqual([...new Set(asked)], template.sections.map((s) => s.title));
        assert.equal(mode.noteTemplateId, 'stand-up');
        assert.equal(mode.selectedModeId, investor.id);
    });

    test('notes that were written, and a meeting too short for notes, are saved as before', async () => {
        const written = details(await hold({ reachable: true }));
        assert.equal(written.summaryStatus, 'completed');
        assert.deepEqual(written.detailedSummary.mode, { selectedModeId: investor.id, selectedModeName: 'Investor calls', selectedTemplateType: 'general', summaryModeUsed: 'general' });
        const short = details(await hold({ reachable: false, lines: 2 }));
        assert.equal(short.summaryStatus, 'completed');
        assert.equal(short.detailedSummary.mode, undefined);
    });
});
