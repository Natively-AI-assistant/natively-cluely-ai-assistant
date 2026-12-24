// Opening the meeting database at launch.
//
// NEVER delete natively.db-wal or -shm. The WAL is not a leftover of an
// interrupted write: until a checkpoint copies it into natively.db it holds
// COMMITTED meetings, and the live copy of the one that was running. This step
// used to delete both when the open failed (2026-07-10, "a poisoned WAL"), and
// that lost meetings for good: saved, then a crash before the next checkpoint,
// then one launch during which another program held the file (reproduced
// 2026-12-24). It never helped either. Opening does not read the WAL, so the
// only failure that reached the delete was natively.db itself being
// unreadable; a cut or garbled WAL opens fine, SQLite recovers it on its own.
//
// What helps with a file that an antivirus or a backup holds for a moment is
// waiting for it. If it stays unreadable the launch goes on without a database,
// as before, and the next one finds every meeting still there.
//
// No electron import and no platform branch: macOS and Windows run this code.

import type Database from 'better-sqlite3';

/** Waits between the tries: 2 s in all, and only when the files cannot be opened. */
export const OPEN_RETRY_WAITS_MS = [100, 300, 600, 1000];

function waitSync(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Could another try a moment later succeed? SQLITE_BUSY is not listed: the
 * connection has already waited out its own 5 s timeout by then.
 */
export function isMomentaryOpenFailure(err: unknown): boolean {
    return /^SQLITE_(CANTOPEN|IOERR)/.test(String((err as { code?: unknown } | null)?.code ?? ''));
}

export function openMeetingDatabase(
    open: () => Database.Database,
    wait: (ms: number) => void = waitSync,
): Database.Database {
    for (let attempt = 0; ; attempt++) {
        let db: Database.Database | null = null;
        try {
            db = open();
            // The first statement is what opens -wal and -shm, so a hold on
            // either of those shows up here and not in the open.
            db.pragma('journal_mode = WAL');
            if (attempt > 0) console.warn(`[DB-RECOVERY] the database opened on try ${attempt + 1}`);
            return db;
        } catch (err) {
            try { db?.close(); } catch { /* it never opened properly */ }
            if (attempt >= OPEN_RETRY_WAITS_MS.length || !isMomentaryOpenFailure(err)) throw err;
            console.warn(`[DB-RECOVERY] the database could not be opened (${(err as { code?: string }).code}); trying again in ${OPEN_RETRY_WAITS_MS[attempt]} ms. Nothing is deleted.`);
            wait(OPEN_RETRY_WAITS_MS[attempt]);
        }
    }
}
