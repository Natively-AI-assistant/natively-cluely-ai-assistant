// A meeting saved moments before a crash must survive the next launch
// (openDatabase.ts). SQLite keeps the newest saves in natively.db-wal until they
// are merged into natively.db. When the database could not be opened, the app
// deleted that file and tried again: every meeting still in it was gone. The
// open fails like that when another program holds the file for a moment (an
// antivirus scan or a backup on Windows, a sync tool on macOS).
//
// Platform-independent except the unreadable-file case, which needs POSIX file
// modes; the same path is covered on Windows by the injected opener above it.
// Run under `ELECTRON_RUN_AS_NODE=1 electron --test` (better-sqlite3's ABI).
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { openMeetingDatabase, isMomentaryOpenFailure, OPEN_RETRY_WAITS_MS } = require(path.join(REPO, 'dist-electron/electron/db/openDatabase.js'));
const Database = require('better-sqlite3');

const failure = (code) => Object.assign(new Error(`unable to open (${code})`), { code });
const quiet = (fn) => {
    const warn = console.warn;
    console.warn = () => {};
    try { return fn(); } finally { console.warn = warn; }
};
/** An opener that fails with these codes in turn (null: the open works), and what was asked of it. */
function opener(steps) {
    const seen = { opens: 0, closed: 0, waits: [] };
    const open = () => {
        const step = steps[Math.min(seen.opens, steps.length - 1)];
        seen.opens += 1;
        if (step?.open) throw failure(step.open);
        return {
            pragma: () => { if (step?.first) throw failure(step.first); return 'wal'; },
            close: () => { seen.closed += 1; },
        };
    };
    return { open, seen, wait: (ms) => seen.waits.push(ms) };
}

describe('opening the meetings database', () => {
    test('a file held for a moment is waited for', () => {
        const o = opener([{ open: 'SQLITE_CANTOPEN' }, { open: 'SQLITE_IOERR_LOCK' }, null]);
        const db = quiet(() => openMeetingDatabase(o.open, o.wait));
        assert.ok(db);
        assert.equal(o.seen.opens, 3);
        assert.deepEqual(o.seen.waits, OPEN_RETRY_WAITS_MS.slice(0, 2));
    });

    test('a failure on the first statement counts too, and that handle is closed', () => {
        // -wal and -shm are opened by the first statement, not by the open itself.
        const o = opener([{ first: 'SQLITE_CANTOPEN' }, null]);
        quiet(() => openMeetingDatabase(o.open, o.wait));
        assert.equal(o.seen.opens, 2);
        assert.equal(o.seen.closed, 1, 'no second handle is left on the file');
    });

    test('it gives up in about two seconds, with the error SQLite gave', () => {
        const o = opener([{ open: 'SQLITE_CANTOPEN' }]);
        assert.throws(() => quiet(() => openMeetingDatabase(o.open, o.wait)), { code: 'SQLITE_CANTOPEN' });
        assert.equal(o.seen.opens, OPEN_RETRY_WAITS_MS.length + 1);
        assert.ok(o.seen.waits.reduce((a, b) => a + b, 0) <= 2_500);
    });

    test('a damaged or busy database is not retried here', () => {
        for (const code of ['SQLITE_NOTADB', 'SQLITE_CORRUPT', 'SQLITE_BUSY', 'ERR_DLOPEN_FAILED']) {
            assert.equal(isMomentaryOpenFailure(failure(code)), false, code);
            const o = opener([{ open: code }]);
            assert.throws(() => quiet(() => openMeetingDatabase(o.open, o.wait)), { code });
            assert.equal(o.seen.opens, 1, code);
        }
        assert.equal(isMomentaryOpenFailure(null), false);
        assert.equal(isMomentaryOpenFailure(new Error('no code')), false);
    });
});

describe('a database left by a crash, with the last meeting still in -wal', () => {
    let dir, file, lock;
    const readable = [];
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-open-wal-'));
        const live = path.join(dir, 'live.db');
        file = path.join(dir, 'natively.db');
        lock = new Database(live);
        lock.pragma('journal_mode = WAL');
        lock.pragma('wal_autocheckpoint = 0');
        lock.exec('CREATE TABLE meetings (id TEXT PRIMARY KEY)');
        lock.pragma('wal_checkpoint(TRUNCATE)');
        lock.prepare('INSERT INTO meetings VALUES (?)').run('saved-just-before-the-crash');
        // The files as a crash leaves them: copied while the app still has them open.
        for (const suffix of ['', '-wal', '-shm']) fs.copyFileSync(live + suffix, file + suffix);
        assert.ok(fs.statSync(`${file}-wal`).size > 0, 'the meeting is only in -wal');
    });
    afterEach(() => {
        for (const f of readable.splice(0)) { try { fs.chmodSync(f, 0o600); } catch { /* gone */ } }
        lock.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const meetings = (db) => db.prepare('SELECT id FROM meetings').all().map((r) => r.id);

    test('the meeting is there', () => {
        const db = openMeetingDatabase(() => new Database(file));
        assert.deepEqual(meetings(db), ['saved-just-before-the-crash']);
        db.close();
    });

    test('the meeting is still there when natively.db was held at first', { skip: process.platform === 'win32' && 'POSIX file modes' }, () => {
        for (const held of [file, `${file}-wal`]) {
            fs.chmodSync(held, 0o000);
            readable.push(held);
            let waits = 0;
            const db = quiet(() => openMeetingDatabase(() => new Database(file), () => { waits += 1; fs.chmodSync(held, 0o600); }));
            assert.equal(waits, 1, 'the first try failed');
            assert.deepEqual(meetings(db), ['saved-just-before-the-crash'], path.basename(held));
            db.close();
            for (const suffix of ['', '-wal', '-shm']) fs.copyFileSync(path.join(dir, `live.db${suffix}`), file + suffix);
        }
    });

    test('while it stays unreadable nothing is deleted', { skip: process.platform === 'win32' && 'POSIX file modes' }, () => {
        fs.chmodSync(file, 0o000);
        readable.push(file);
        assert.throws(() => quiet(() => openMeetingDatabase(() => new Database(file), () => {})), { code: 'SQLITE_CANTOPEN' });
        assert.deepEqual(['', '-wal', '-shm'].map((s) => fs.existsSync(file + s)), [true, true, true]);
    });
});

test('DatabaseManager opens through it and never removes a database file', () => {
    const source = fs.readFileSync(path.join(REPO, 'electron/db/DatabaseManager.ts'), 'utf8');
    assert.match(source, /this\.db = openMeetingDatabase\(\(\) => new Database\(this\.dbPath\)\);/);
    assert.doesNotMatch(source, /unlinkSync\((?:sidecar|`\$\{this\.dbPath\}-(?:wal|shm)`)\)/);
});
