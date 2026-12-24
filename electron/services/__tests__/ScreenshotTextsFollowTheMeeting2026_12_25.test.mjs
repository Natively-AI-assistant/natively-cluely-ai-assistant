// The text read off a screenshot was written to natively.db at once (2026-12-25): with "Do not save
// meetings" on, the last 500 screens of meetings the user did not want kept were on the disk, and
// deleting a meeting left everything that had been read off the screen during it.
//
// It now waits in memory (follow-ups still find it), reaches the disk with its meeting, and is deleted
// with it.
//
// The real classes against a real database in a temporary folder, bundled from source in one piece as
// in the app: MeetingPersistence and the store share the module that knows which meeting is running.
// Only the vision model is a stand-in. No platform branch: one run is the same code on macOS and Windows.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-texts-'));
process.env.NATIVELY_TEST_USERDATA = userData;
delete globalThis.__nativelySettingsManagerV1__;
const electron = {
    app: { isReady: () => true, getPath: () => userData, getAppPath: () => ROOT, getVersion: () => '0.0.0-test', isPackaged: false, on() {} },
    BrowserWindow: { getAllWindows: () => [] }, safeStorage: { isEncryptionAvailable: () => false }, ipcMain: { handle() {}, on() {} },
};

const app = await (async () => {
    const out = await build({
        stdin: {
            contents: `
              export { DatabaseManager } from './db/DatabaseManager';
              export { SettingsManager } from './services/SettingsManager';
              export { MeetingPersistence } from './MeetingPersistence';
              export { SessionTracker } from './SessionTracker';
              export { getScreenUnderstandingService } from './services/screen/ScreenUnderstandingService';
              export * from './services/screen/screenTranscription';
              export * from './services/screen/ScreenshotDescriptionStore';`,
            resolveDir: path.join(ROOT, 'electron'), loader: 'ts',
        },
        bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', packages: 'external', external: ['../../premium/*'], loader: { '.node': 'empty' },
    });
    const m = { exports: {} };
    const real = createRequire(path.join(ROOT, 'package.json'));
    new Function('module', 'exports', 'require', '__dirname', '__filename', out.outputFiles[0].text)(
        m, m.exports, (id) => (id === 'electron' ? electron : real(id)), path.join(ROOT, 'dist-electron/electron'), path.join(ROOT, 'dist-electron/electron/main.js'),
    );
    return m.exports;
})();
const { DatabaseManager, SettingsManager, MeetingPersistence, SessionTracker, transcribeScreenForMemory, getDescriptionForImageSet, putScreenshotDescription } = app;

let dm;
let reads = 0;
let answer = null; // the model's reply waits for this, when set
const db = () => dm.getDb();
const rows = () => db().prepare('SELECT * FROM screenshot_descriptions ORDER BY rowid').all();
const onDisk = () => rows().map((r) => r.description);
/** The app is started again. */
const restart = () => { dm.close(); DatabaseManager.instance = undefined; dm = DatabaseManager.getInstance(); };
const retention = (value) => SettingsManager.getInstance().set('meetingRetention', value);

before(() => {
    for (const level of ['log', 'warn', 'error']) console[level] = () => {};
    dm = DatabaseManager.getInstance();
    app.getScreenUnderstandingService().understand = async ({ imagePaths }) => {
        reads += 1;
        const text = fs.readFileSync(imagePaths[0], 'utf8');
        await answer;
        return { status: 'available', errors: [], visibleSummary: '', extractedText: text, codeBlocks: [], tables: [], providerUsed: 'stub', modelUsed: 'stub' };
    };
});
beforeEach(() => { reads = 0; answer = null; retention('forever'); db().exec('DELETE FROM screenshot_descriptions; DELETE FROM meetings'); });
after(() => { dm.close(); fs.rmSync(userData, { recursive: true, force: true }); });

let n = 0;
/** A screenshot whose picture "shows" these words. */
function shot(words) {
    const p = path.join(userData, `shot-${n += 1}.png`);
    fs.writeFileSync(p, `${words} (${n})`);
    return p;
}
const llm = { getLLMHelper: () => ({}) };
/** A meeting that started ten minutes ago, with one line said. */
function meeting() {
    const session = new SessionTracker();
    const persistence = new MeetingPersistence(session, llm);
    persistence.processAndSaveMeeting = async () => {}; // the notes: a model call
    const id = persistence.beginLiveMeeting(Date.now() - 600_000);
    session.addTranscript({ speaker: 'user', text: 'Let us look at the balance.', timestamp: Date.now() - 500_000, final: true });
    return { id, persistence, session, stop: () => persistence.stopMeeting() };
}

test('"Do not save meetings": a follow-up still has the screen\'s text, and nothing of it is on the disk', async () => {
    retention('never');
    const outside = shot('IBAN DE00');
    const during = shot('Balance 48,211.07');
    await transcribeScreenForMemory([outside]);
    const m = meeting();
    assert.match(await transcribeScreenForMemory([during], 'what is the balance?'), /48,211\.07/);
    assert.match(getDescriptionForImageSet([during]), /48,211\.07/, 'the follow-up');
    await transcribeScreenForMemory([during]);
    assert.equal(reads, 2, 'and the same screen is not read a second time');
    assert.deepEqual(onDisk(), []);

    assert.equal(await m.stop(), null);
    assert.deepEqual(onDisk(), []);
    assert.match(getDescriptionForImageSet([during]), /48,211\.07/, 'a follow-up after Stop, from memory');
});

test('what was read in a meeting is stored with the meeting, and deleted with it', async () => {
    await transcribeScreenForMemory([shot('read before the meeting')]);
    const m = meeting();
    const during = shot('Severance 4 months');
    await transcribeScreenForMemory([during]);
    assert.equal(onDisk().length, 1, 'the running meeting is not saved yet, so neither is this');
    assert.match(getDescriptionForImageSet([during]), /Severance/);

    await m.stop();
    assert.deepEqual(rows().map((r) => r.meeting_id), [null, m.id]);
    assert.match(getDescriptionForImageSet([during]), /Severance/);

    assert.equal(dm.deleteMeeting(m.id), true);
    assert.equal(getDescriptionForImageSet([during]), null);
    assert.equal(onDisk().length, 1);
    assert.match(onDisk()[0], /read before the meeting/, 'only what was read in it goes');
});

test('a read that ends after Stop goes with its meeting; nothing comes back for a deleted one', async () => {
    const [kept, deleted] = [shot('late, saved meeting'), shot('late, deleted meeting')];
    const one = meeting();
    let reply;
    answer = new Promise((r) => { reply = r; });
    const late = transcribeScreenForMemory([kept]);
    await one.stop();
    reply(); await late;
    assert.deepEqual(rows().map((r) => r.meeting_id), [one.id]);

    const two = meeting();
    answer = new Promise((r) => { reply = r; });
    const tooLate = transcribeScreenForMemory([deleted]);
    await two.stop();
    dm.deleteMeeting(two.id);
    reply();
    assert.match(await tooLate, /late, deleted meeting/, 'whoever waits for it still gets it');
    assert.deepEqual(rows().map((r) => r.meeting_id), [one.id]);
});

test('a meeting that is thrown away takes its texts with it, however that is decided', async () => {
    const turnedOn = meeting();
    await transcribeScreenForMemory([shot('the setting was turned on during the meeting')]);
    retention('never');
    assert.equal(await turnedOn.stop(), null);

    retention('forever');
    const marked = meeting();
    marked.session.setMeetingMetadata({ doNotPersist: true });
    const late = shot('this meeting is not to be kept');
    let reply;
    answer = new Promise((r) => { reply = r; });
    const reading = transcribeScreenForMemory([late]);
    assert.equal(await marked.stop(), null);
    reply(); await reading;
    assert.deepEqual(onDisk(), []);
});

test('settings that cannot be read count as "do not save"', () => {
    const settings = SettingsManager.getInstance();
    settings.get = () => { throw new Error('unreadable'); };
    try { putScreenshotDescription('a'.repeat(64), 'a page'); } finally { delete settings.get; }
    assert.deepEqual(onDisk(), []);
});

test('texts from before this version, whose meeting nobody knows, go once; clearing all data clears the rest', () => {
    db().exec(`
      DROP TABLE screenshot_descriptions;
      CREATE TABLE screenshot_descriptions (image_sha256 TEXT PRIMARY KEY, description TEXT NOT NULL, provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
      INSERT INTO screenshot_descriptions VALUES ('old', 'IBAN DE00', '', '', 1);`);
    restart();
    assert.deepEqual(onDisk(), []);

    putScreenshotDescription('b'.repeat(64), 'read today');
    // An older version of the app writes the row without the new column.
    db().prepare('INSERT INTO screenshot_descriptions (image_sha256, description, provider, model, created_at) VALUES (?, ?, ?, ?, ?)').run('c', 'read in an older version', '', '', 2);
    restart();
    assert.deepEqual(onDisk(), ['read today', 'read in an older version']);

    assert.equal(dm.clearAllData(), true);
    assert.deepEqual(onDisk(), []);
});
