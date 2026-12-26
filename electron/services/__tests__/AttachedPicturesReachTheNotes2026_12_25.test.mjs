// "Attach image" in the notepad, 2026-12-25. The picture was described by an AI,
// the button said "1 added", and the notes never heard of it: the function that
// builds the notes' prompts left the pictures out. They were not kept with the
// meeting either, so a crash, a Regenerate or a resumed part would have lost them.
//
// With them in the prompt, what a picture kept on this device shows must not go
// to a hosted model. Shared screens had that hole already: each provider's check
// reads the user part of a request, and the notes carry this text in the system part.
//
// Real database and real notes code, a stand-in model. Same on macOS and Windows.
//   ELECTRON_RUN_AS_NODE=1 electron --test <this file>
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { removeProfile } from '../../db/__tests__/_closeDatabases.mjs';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => require(path.join(REPO, 'dist-electron/electron', p));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-attached-'));
process.env.NATIVELY_TEST_USERDATA = dir;
process.env.NATIVELY_MEETING_MODE_AUTODETECT = 'false';
const electronPath = require.resolve('electron');
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: {
    app: { getPath: () => dir, isPackaged: false, isReady: () => true, getVersion: () => '0.0.0', on() {}, once() {}, whenReady: () => Promise.resolve() },
    BrowserWindow: { getAllWindows: () => [] }, safeStorage: { isEncryptionAvailable: () => false }, shell: {}, ipcMain: { handle() {}, on() {} },
    Notification: class { static isSupported() { return false; } on() {} show() {} },
} };
const { MeetingPersistence } = dist('MeetingPersistence.js');
const { DatabaseManager } = dist('db/DatabaseManager.js');
const { LLMHelper } = dist('LLMHelper.js');
const { attachedPictures, resumedPartAddedNothing } = dist('services/meeting/meetingResume.js');
const { settlePick } = dist('services/meeting/notesCompare.js');
const { ON_DEVICE_SCREEN_MARK } = dist('context-intelligence/question/on-device-screen.js');
after(() => { removeProfile(dir); });

const db = () => DatabaseManager.getInstance();
const TALK = ['Can we hold the launch until the billing fix is in?', 'Yes, we move it to the 18th, and the fix goes first.', 'Then I will draft the release notes this week.', 'Agreed, and the demo video comes after that.'];
const lines = (start, words = TALK) => words.map((text, i) => ({ speaker: i % 2 ? 'interviewer' : 'user', text, timestamp: start + 1000 * (i + 1), origin: 'stt', final: true }));
/** A model that writes notes, and what it was asked. */
const writer = (extra = {}) => {
    const asked = [];
    const helper = new Proxy({
        generateMeetingSummary: async (system) => {
            asked.push(String(system));
            return JSON.stringify(/ONE chronological transcript chunk/.test(system)
                ? { chunkIndex: 0, timeRange: { startMs: 0, endMs: 1 }, brief: 'The launch moves to the 18th.', topics: ['launch'], decisions: [{ text: 'Move the launch to the 18th', confidence: 'high', evidence: [{ speakerName: 'Speaker 1', timestampMs: 2000, quote: 'Yes, we move it to the 18th' }] }], actionItems: [], openQuestions: [], risks: [], people: [], importantQuotes: [], modeSpecificFindings: {} }
                : { overview: 'The launch moves to the 18th.', keyPoints: ['Billing fix first'], actionItems: [] });
        },
        ...extra,
    }, { get: (o, k) => (k in o ? o[k] : async () => '') });
    return { helper, asked };
};
const session = (start, transcript, metadata) => {
    let now = [...transcript], meta = metadata, at = start;
    return { flushInterimTranscript() {}, getSessionStartTime: () => at, markMeetingStart: (v) => { at = v; }, getMeetingMetadata: () => meta,
        getPersistableTranscript: () => now, getPersistableUsage: () => [], getFullSessionContext: () => '', reset() { now = []; meta = null; }, say(l) { now.push(l); } };
};
const written = async (id, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (db().getMeetingDetails(id)?.isProcessed) return db().getMeetingDetails(id).detailedSummary; assert.fail('no notes'); };
const board = { path: '/somewhere/whiteboard.jpg', name: 'whiteboard.jpg', description: 'A whiteboard: beta in June, launch in July.', at: 5 };
const kept = { name: board.name, description: board.description, at: board.at };
const SEEN = /IMAGES THE USER ATTACHED:\n1\. whiteboard\.jpg: A whiteboard: beta in June, launch in July\./;

/** A meeting run and stopped, as the app does it. */
async function meeting(metadata, llm, transcript) {
    const start = Date.now() - 600_000;
    const mp = new MeetingPersistence(session(start, transcript ?? lines(start), metadata), llm.helper);
    const id = mp.beginLiveMeeting(start, { surface: 'notepad' });
    await mp.stopMeeting();
    return { id, notes: await written(id) };
}

test('the notes are written with the picture, and the meeting keeps what it showed', async () => {
    const llm = writer();
    const { notes } = await meeting({ title: 'Launch', attachedImages: [board] }, llm);
    assert.ok(llm.asked.length > 0 && llm.asked.some((p) => SEEN.test(p)), 'no prompt had the picture');
    assert.deepEqual(notes.attachedImages, [kept], 'without the path: that file is gone');
});

test('a picture still being read at Stop is waited for', async () => {
    const { notePendingImageDescription, awaitPendingImageDescriptions } = dist('services/screen/screenTranscription.js');
    assert.equal(typeof notePendingImageDescription, 'function');
    // Each compiled file has its own list of pictures being read, so the wait itself is checked here.
    const entry = { name: 'slide.png', description: 'Image "slide.png" (not described)', at: 1 };
    notePendingImageDescription(entry, new Promise((r) => setTimeout(() => { entry.description = 'A pricing slide.'; r(entry.description); }, 60)));
    await awaitPendingImageDescriptions([entry]);
    assert.deepEqual(attachedPictures([entry]), [{ name: 'slide.png', description: 'A pricing slide.', at: 1 }]);
});

test('a very short meeting has the picture in its one call too', async () => {
    const llm = writer(), start = Date.now() - 600_000;
    await meeting({ attachedImages: [board] }, llm, lines(start, ['Hi there.', 'Hello.', 'See the board.', 'Yes.']));
    assert.ok(llm.asked.some((p) => SEEN.test(p)));
});

test('Regenerate writes from the same pictures and keeps them', async () => {
    const { id } = await meeting({ title: 'Again', attachedImages: [board] }, writer());
    const llm = writer();
    assert.equal(await new MeetingPersistence(session(Date.now(), [], null), llm.helper).regenerateSavedMeeting(id), true);
    assert.ok(llm.asked.some((p) => SEEN.test(p)), 'the new notes were written without it');
    assert.deepEqual(db().getMeetingDetails(id).detailedSummary.attachedImages, [kept]);
});

test('after a crash the recovered notes have it', async () => {
    const start = Date.now() - 600_000;
    const crashed = new MeetingPersistence(session(start, lines(start), { title: 'Crash', attachedImages: [board] }), writer().helper);
    const id = crashed.beginLiveMeeting(start, { surface: 'overlay' });
    crashed.noteLiveChange(true);
    assert.equal(crashed.flushLiveMeeting('quit'), true);
    const llm = writer();
    await new MeetingPersistence(session(Date.now(), [], null), llm.helper).recoverUnprocessedMeetings();
    assert.deepEqual((await written(id)).attachedImages, [kept]);
    assert.ok(llm.asked.some((p) => SEEN.test(p)));
});

test('a resumed meeting has the pictures of both parts, and one picture alone is something new', async () => {
    const { id } = await meeting({ title: 'Resumed', attachedImages: [board] }, writer());
    const llm = writer(), at = Date.now() - 10_000;
    const slide = { name: 'slide.png', description: 'A slide: three price tiers.', at: 9 };
    const mp = new MeetingPersistence(session(at, [], { attachedImages: [slide] }), llm.helper);
    mp.beginLiveMeeting(at, { resume: mp.loadResumeBase(id) });
    await mp.stopMeeting();
    for (let i = 0; i < 200 && !llm.asked.length; i += 1) await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual((await written(id)).attachedImages, [kept, slide]);
    assert.ok(llm.asked.some((p) => SEEN.test(p) && /\n2\. slide\.png: A slide: three price tiers\./.test(p)));

    const nothing = { lines: 0, answers: 0, sharedScreens: 0, userNotes: '', savedUserNotes: '', noteTemplatePicked: false };
    assert.equal(resumedPartAddedNothing(nothing), true);
    assert.equal(resumedPartAddedNothing({ ...nothing, attachedImages: 1 }), false);
});

test('one picture recorded twice counts once, the later description wins; the newest twelve stay', () => {
    const early = { name: 'a.png', at: 3, description: 'Image "a.png" (not described)' };
    assert.deepEqual(attachedPictures([early], [{ ...early, path: '/x', description: ' A chart. ' }], null, 'junk', [{ at: 4 }, { description: ' ' }]), [{ name: 'a.png', description: 'A chart.', at: 3 }]);
    const many = attachedPictures(Array.from({ length: 15 }, (_, i) => ({ description: `picture ${i}`, at: 15 - i })));
    assert.deepEqual([many.length, many[0].description, many.at(-1).description], [12, 'picture 11', 'picture 0']);
    assert.ok(settlePick('A', 1, null), 'the picked version becomes the notes');
    assert.match(fs.readFileSync(path.join(REPO, 'electron/services/meeting/notesCompare.ts'), 'utf8'), /MEETING_FIELDS = \[[^\]]*'attachedImages'/, 'and keeps the meeting\'s pictures');
});

test('what was read on this device stays out of notes a hosted model writes', async () => {
    const secret = { name: 'plan.png', at: 7, description: `${ON_DEVICE_SCREEN_MARK} SECRET-ROADMAP in July` };
    const screens = [{ at: 1, until: 2, app: 'Zoom', text: `${ON_DEVICE_SCREEN_MARK} SECRET-ROADMAP slide` }, { at: 3, until: 4, app: 'Zoom', text: 'An open agenda' }];
    const hosted = writer({ notesStayOnDevice: () => false });
    const { id, notes } = await meeting({ attachedImages: [board, secret], sharedScreens: screens }, hosted);
    assert.ok(!hosted.asked.some((p) => p.includes('SECRET-ROADMAP') || p.includes(ON_DEVICE_SCREEN_MARK)), 'LEAK');
    assert.ok(hosted.asked.some((p) => /\n2\. plan\.png: \(kept on this device; /.test(p) && /An open agenda/.test(p)), 'the rest is there, and the picture is named');
    assert.equal(notes.attachedImages[1].description, secret.description, 'the meeting itself keeps it');
    const again = writer();
    await new MeetingPersistence(session(Date.now(), [], null), again.helper).regenerateSavedMeeting(id);
    assert.ok(again.asked.length && !again.asked.some((p) => p.includes('SECRET-ROADMAP')), 'LEAK at Regenerate, or when nobody can say who writes');
    const own = writer({ notesStayOnDevice: () => true });
    await new MeetingPersistence(session(Date.now(), [], null), own.helper).regenerateSavedMeeting(id);
    assert.ok(own.asked.some((p) => (p.match(/SECRET-ROADMAP/g) ?? []).length === 2), 'a model on this device reads both');
});

test('the notes call refuses such a text when a hosted model could get it', async () => {
    const sent = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => { sent.push(String(init?.body ?? url)); return new Response(JSON.stringify({ content: '{"overview":"x"}' }), { status: 200, headers: { 'content-type': 'application/json' } }); };
    try {
        const marked = `Write notes.\n${ON_DEVICE_SCREEN_MARK} SECRET-ROADMAP`;
        const local = { id: 'l', name: 'Local', curlCommand: 'curl http://127.0.0.1:8080/v1/chat/completions -d \'{"messages":[{"role":"user","content":"{{TEXT}}"}]}\'' };
        const h = new LLMHelper();
        assert.equal(h.notesStayOnDevice(), false, 'nothing set up');
        await h.switchToCustom(local);
        assert.equal(h.notesStayOnDevice(), true);
        await h.switchToCustom({ ...local, curlCommand: local.curlCommand.replace('http://127.0.0.1:8080', 'https://ai.example.com') });
        assert.equal(h.notesStayOnDevice(), false, 'a hosted endpoint');
        await h.switchToCustom(local);
        // Behind a local model Natively, a key or a sign-in still writes the notes (orderNotesRungs).
        h.setNativelyKey('natively_sk_invented');
        assert.equal(h.notesStayOnDevice(), false);
        await assert.rejects(h.generateMeetingSummary(marked, 'What was said. '.repeat(20), marked), { name: 'VisionPolicyError' });
        assert.deepEqual(sent.filter((b) => b.includes('SECRET-ROADMAP')), []);
        await h.generateMeetingSummary('Write notes.', 'What was said. '.repeat(20), 'Write notes.');
        assert.equal(sent.length > 0, true, 'anything else is sent as before');
        for (const client of ['_client', '_groqClient', '_openaiClient', '_claudeClient', '_deepseekClient']) {
            const one = new LLMHelper();
            await one.switchToCustom(local);
            one[client] = {};
            assert.equal(one.notesStayOnDevice(), false, client);
            assert.deepEqual(one.buildTextSpareRungs('What was said.', marked, 0), [], 'no hosted stand-in for a failing local endpoint either');
        }
    } finally { globalThis.fetch = realFetch; }
});
