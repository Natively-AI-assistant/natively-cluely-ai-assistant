// The running meeting's copy on disk (DatabaseManager.writeLiveMeeting) and what
// a crash leaves of it.
//
// 1. The copy is written again every few seconds. Screenshot previews (about
//    150 KB each) were part of it, so a meeting with 100 answers on screenshots
//    wrote 15 MB every time, in the main process. Each preview is now stored
//    once, and the answers point at it.
// 2. The running meeting's search index hangs on a `meetings` row with a fixed
//    id. After a crash that row was found by recovery and saved as a meeting of
//    the user's, called "Chat session", with nothing in it.
//
// No platform branches. Run under `ELECTRON_RUN_AS_NODE=1 electron --test`.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DB_PATH = path.join(REPO, 'dist-electron/electron/db/DatabaseManager.js');
const LIVE_INDEX = 'live-meeting-current';

let dir, manager, db;
const quiet = (fn) => {
    const { log, warn } = console;
    console.log = () => {}; console.warn = () => {};
    try { return fn(); } finally { console.log = log; console.warn = warn; }
};
/** Open the database as a launch does. */
const launch = () => quiet(() => {
    delete require.cache[DB_PATH];
    manager = require(DB_PATH).DatabaseManager.getInstance();
    db = manager.getDb();
});
const count = (sql, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args).n;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-live-copy-'));
    process.env.NATIVELY_TEST_USERDATA = dir;
    launch();
});
afterEach(() => {
    quiet(() => manager.close());
    fs.rmSync(dir, { recursive: true, force: true });
});

const preview = (n) => `data:image/jpeg;base64,${String(n).repeat(150_000)}`;
const START = 1_760_000_000_000;
const row = (id, usage, updatedAt = START + 60_000) => ({
    id, startedAt: START, updatedAt,
    transcript: [{ speaker: 'interviewer', text: 'What does this function do?', timestamp: START + 1000 }],
    usage, meta: { title: 'Screens', startTime: START, durationMs: updatedAt - START },
});
const answers = () => [
    { type: 'assist', question: 'first', answer: 'one', timestamp: START + 2000, images: [preview(1), preview(2)] },
    { type: 'assist', question: 'second', answer: 'two', timestamp: START + 3000 },
];

describe('screenshot previews in the running meeting\'s copy', () => {
    test('each preview is written once, however often the copy is', () => {
        const usage = answers();
        for (let i = 1; i <= 5; i++) manager.writeLiveMeeting(row('m-1', usage, START + i * 5000));
        assert.equal(count('live_meeting_images'), 2);
        const saved = db.prepare('SELECT usage_json FROM live_meeting_journal WHERE id = ?').get('m-1').usage_json;
        assert.ok(saved.length < 2000, `the row that is written every few seconds holds ${saved.length} characters`);

        // A later answer adds its own, and only its own.
        usage.push({ type: 'assist', question: 'third', answer: 'three', timestamp: START + 9000, images: [preview(3)] });
        manager.writeLiveMeeting(row('m-1', usage, START + 30_000));
        assert.equal(count('live_meeting_images'), 3);
    });

    test('what is read back is what was logged: same answers, same previews, same order', () => {
        const usage = answers();
        manager.writeLiveMeeting(row('m-1', usage));
        const [back] = manager.getLiveMeetings();
        assert.deepEqual(back.usage, usage);
        assert.ok(!('imageIds' in back.usage[0]), 'nothing of the storage shows');
        assert.deepEqual(usage, answers(), 'and the running session\'s own answers were not touched');
    });

    test('a copy an earlier version wrote, with its previews inside, still reads', () => {
        const usage = answers();
        db.prepare('INSERT INTO live_meeting_journal (id, started_at, updated_at, transcript_json, usage_json, meta_json) VALUES (?, ?, ?, ?, ?, ?)')
            .run('m-old', START, START + 1, '[]', JSON.stringify(usage), '{}');
        assert.deepEqual(manager.getLiveMeetings()[0].usage, usage);
    });

    test('they survive a crash: the next launch reads them, and the meeting saved from them keeps them', () => {
        const usage = answers();
        manager.writeLiveMeeting(row('m-1', usage));
        quiet(() => manager.close());
        launch();
        const [left] = manager.getLiveMeetings();
        assert.deepEqual(left.usage, usage);

        const created = manager.promoteLiveMeeting({
            id: 'm-1', title: 'Screens', date: new Date(START).toISOString(), duration: '1:00', summary: '',
            detailedSummary: { actionItems: [], keyPoints: [] }, transcript: left.transcript, usage: left.usage, isProcessed: false,
        }, START, 60_000, { startTime: START, durationMs: 60_000 });
        assert.equal(created, true);
        assert.deepEqual(manager.getMeetingDetails('m-1').usage[0].images, usage[0].images);
        assert.equal(count('live_meeting_images'), 0, 'and the copy is gone');
    });

    test('they go with the copy: at Stop, and with "delete all data"', () => {
        manager.writeLiveMeeting(row('m-1', answers()));
        manager.removeLiveMeeting('m-1');
        assert.equal(count('live_meeting_images'), 0);

        // The same answers again (a resumed meeting keeps its id): written anew, not taken for stored.
        const usage = answers();
        manager.writeLiveMeeting(row('m-1', usage));
        manager.removeLiveMeeting('m-1');
        manager.writeLiveMeeting(row('m-1', usage));
        assert.deepEqual(manager.getLiveMeetings()[0].usage, usage);
        quiet(() => manager.clearAllData());
        assert.equal(count('live_meeting_images'), 0);
    });

    test('a failed write leaves nothing half done: the next one stores them', () => {
        const usage = answers();
        const bad = row('m-1', usage);
        const loop = {}; loop.self = loop;
        assert.throws(() => manager.writeLiveMeeting({ ...bad, meta: loop }));
        assert.equal(count('live_meeting_images'), 0);
        manager.writeLiveMeeting(bad);
        assert.deepEqual(manager.getLiveMeetings()[0].usage, usage);
    });
});

describe('the running meeting\'s search index after a crash', () => {
    const leaveIndexBehind = () => {
        db.prepare(`INSERT INTO meetings (id, title, start_time, duration_ms, summary_json, created_at, source, is_processed)
            VALUES (?, 'Live Meeting', ?, 0, '{}', ?, 'manual', 0)`).run(LIVE_INDEX, START, new Date(START).toISOString());
        db.prepare(`INSERT INTO chunks (meeting_id, chunk_index, speaker, start_timestamp_ms, end_timestamp_ms, cleaned_text, token_count)
            VALUES (?, 0, 'Them', 0, 1000, 'what was being said', 4)`).run(LIVE_INDEX);
        db.prepare(`INSERT INTO embedding_queue (meeting_id, chunk_id, status) VALUES (?, 1, 'pending')`).run(LIVE_INDEX);
    };

    test('it is never listed as a meeting, nor recovered as one', () => {
        leaveIndexBehind();
        assert.deepEqual(manager.getUnprocessedMeetings().map((m) => m.id), []);
        assert.ok(!manager.getRecentMeetings(50).some((m) => m.id === LIVE_INDEX));
        assert.equal(manager.hasOwnMeeting(), false, 'a first meeting is still to come');
    });

    test('the next launch throws it away, chunks and queue with it, and nothing else', () => {
        leaveIndexBehind();
        quiet(() => manager.saveMeeting({
            id: 'mine', title: 'Mine', date: new Date(START).toISOString(), duration: '1:00', summary: '',
            detailedSummary: { actionItems: [], keyPoints: [] }, transcript: [], usage: [], isProcessed: false,
        }, START, 60_000));
        quiet(() => manager.close());
        launch();
        assert.equal(count('meetings WHERE id = ?', LIVE_INDEX), 0);
        assert.equal(count('chunks WHERE meeting_id = ?', LIVE_INDEX), 0);
        assert.equal(count('embedding_queue WHERE meeting_id = ?', LIVE_INDEX), 0);
        assert.deepEqual(manager.getUnprocessedMeetings().map((m) => m.id), ['mine'], 'a meeting cut off is still recovered');
        assert.equal(manager.hasOwnMeeting(), true);
    });
});
