// Ask about a folder (2026-10-15): a global question asked while a folder is
// open searches only that folder's meetings, chunks and summaries alike. The
// scoped search reads the stored vectors (not a global vec0 top-k filtered
// afterwards, which would miss a folder's matches ranked below other meetings').
//
// Real SQLite on a scratch file; the embedder is a stub. No platform branches.
// Run under `ELECTRON_RUN_AS_NODE=1 electron --test` (native ABI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const require = Module.createRequire(path.join(repoRoot, 'package.json'));

let Database = null;
let skipReason = null;
try {
    Database = require('better-sqlite3');
    new Database(':memory:').close();
} catch (err) {
    skipReason = `better-sqlite3 unavailable here: ${err?.message}`;
}
const opts = skipReason ? { skip: skipReason } : {};

const { VectorStore } = await import(pathToFileURL(path.join(repoRoot, 'dist-electron/electron/rag/VectorStore.js')).href);
const { RAGRetriever } = await import(pathToFileURL(path.join(repoRoot, 'dist-electron/electron/rag/RAGRetriever.js')).href);

const DIM = 8;
const SPACE = 'stub:model:8';
const vec = (lead) => { const v = new Float32Array(DIM).fill(0.05); v[0] = lead; return v; };

function makeDb() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-folder-scope-'));
    const db = new Database(path.join(dir, 'natively.db'));
    db.exec(`
        CREATE TABLE meetings (id TEXT PRIMARY KEY, title TEXT, start_time INTEGER, duration_ms INTEGER, created_at TEXT,
            embedding_provider TEXT, embedding_dimensions INTEGER, embedding_space TEXT);
        CREATE TABLE chunks (id INTEGER PRIMARY KEY AUTOINCREMENT, meeting_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, speaker TEXT,
            start_timestamp_ms INTEGER, end_timestamp_ms INTEGER, cleaned_text TEXT NOT NULL, token_count INTEGER NOT NULL,
            embedding BLOB, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE chunk_summaries (id INTEGER PRIMARY KEY AUTOINCREMENT, meeting_id TEXT NOT NULL UNIQUE, summary_text TEXT, embedding BLOB);
    `);
    // Meeting A matches the question best; B (the folder's) less well, but still matches.
    for (const [id, lead] of [['A', 1.0], ['B', 0.8], ['C', 0.7]]) {
        db.prepare('INSERT INTO meetings (id, title, start_time, duration_ms, created_at, embedding_space) VALUES (?, ?, ?, ?, ?, ?)')
            .run(id, `Meeting ${id}`, Date.now(), 1000, new Date().toISOString(), SPACE);
        db.prepare(`INSERT INTO chunks (meeting_id, chunk_index, cleaned_text, token_count, embedding, start_timestamp_ms, end_timestamp_ms)
            VALUES (?, 0, ?, 5, ?, 0, 1000)`).run(id, `pricing talk in ${id}`, Buffer.from(vec(lead).buffer));
        db.prepare('INSERT INTO chunk_summaries (meeting_id, summary_text, embedding) VALUES (?, ?, ?)')
            .run(id, `summary of ${id}`, Buffer.from(vec(lead).buffer));
    }
    return { db, dir };
}

test('chunks and summaries: only the folder\'s meetings when scoped, all of them otherwise', opts, async () => {
    const { db, dir } = makeDb();
    try {
        const store = new VectorStore(db, path.join(dir, 'natively.db'), '');
        const q = Array.from(vec(1.0));
        const all = await store.searchSimilar(q, { spaceKey: SPACE, limit: 8, minSimilarity: 0 });
        assert.deepEqual(all.map((c) => c.meetingId).sort(), ['A', 'B', 'C']);
        const scoped = await store.searchSimilar(q, { spaceKey: SPACE, limit: 8, minSimilarity: 0, meetingIds: ['B'] });
        assert.deepEqual(scoped.map((c) => c.meetingId), ['B']);
        assert.deepEqual(await store.searchSimilar(q, { spaceKey: SPACE, limit: 8, minSimilarity: 0, meetingIds: [] }), [], 'an empty folder finds nothing');

        const sums = await store.searchSummaries(q, 5, SPACE, ['B', 'C']);
        assert.deepEqual(sums.map((s) => s.meetingId).sort(), ['B', 'C']);
        assert.deepEqual(await store.searchSummaries(q, 5, SPACE, []), []);
        assert.equal((await store.searchSummaries(q, 5, SPACE)).length, 3, 'unscoped is unchanged');
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('retrieveGlobal passes the folder through: the context names only its meetings', opts, async () => {
    const { db, dir } = makeDb();
    try {
        const store = new VectorStore(db, path.join(dir, 'natively.db'), '');
        const pipeline = { getEmbeddingForQuery: async () => Array.from(vec(1.0)), getActiveSpaceKey: () => SPACE };
        const retriever = new RAGRetriever(store, pipeline);
        const scoped = await retriever.retrieveGlobal('what about pricing?', { meetingIds: ['C'] });
        assert.deepEqual(scoped.meetingIds, ['C']);
        assert.doesNotMatch(scoped.formattedContext, /Meeting A|Meeting B/);
        const all = await retriever.retrieveGlobal('what about pricing?');
        assert.ok(all.meetingIds.length >= 2, 'unscoped still searches everything');
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// A short meeting is one piece about many subjects: what was said in it reached 0.23 of the 0.25 a match
// needs, and "That didn't come up in your meetings" was the answer (seen in the real app, 2026-12-26).
test('no piece near enough: the closest few are read, best first, and only from the folder', opts, async () => {
    const { db, dir } = makeDb();
    try {
        const at = (angle) => { const v = new Float32Array(DIM); v[0] = Math.cos(angle); v[1] = Math.sin(angle); return v; };
        db.exec('DELETE FROM chunks; DELETE FROM chunk_summaries;');
        const put = (id, n, similarity) => db.prepare(`INSERT INTO chunks (meeting_id, chunk_index, cleaned_text, token_count, embedding, start_timestamp_ms, end_timestamp_ms)
            VALUES (?, ?, ?, 5, ?, 0, 1000)`).run(id, n, `${id}${n} at ${similarity}`, Buffer.from(at(Math.acos(similarity)).buffer));
        [0.23, 0.05, 0.2, 0.1].forEach((x, n) => put('A', n, x));
        [0.22, 0.02].forEach((x, n) => put('B', n, x));
        const store = new VectorStore(db);
        const retriever = new RAGRetriever(store, { getEmbeddingForQuery: async () => Array.from(at(0)), getActiveSpaceKey: () => SPACE });
        const found = async (options) => (await retriever.retrieveGlobal('Who owns the rollout plan?', options)).chunks.map((c) => c.text);
        assert.deepEqual((await found()).sort(), ['A0 at 0.23', 'A2 at 0.2', 'A3 at 0.1', 'B0 at 0.22']);
        assert.deepEqual((await found({ meetingIds: ['B'] })).sort(), ['B0 at 0.22', 'B1 at 0.02']);
        assert.deepEqual(await found({ meetingIds: ['C'] }), [], 'a folder without a piece finds nothing, as before');
        put('C', 0, 0.4);
        assert.deepEqual(await found(), ['C0 at 0.4', 'A0 at 0.23', 'B0 at 0.22', 'A2 at 0.2'], 'one near enough in another meeting does not hide the others');
        [0.5, 0.45, 0.42].forEach((x, n) => put('C', n + 1, x));
        assert.deepEqual((await found()).sort(), ['C0 at 0.4', 'C1 at 0.5', 'C2 at 0.45', 'C3 at 0.42'], 'four near enough: the far ones stay out, as before');
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// This far from the question, "today" outweighed "closest": the one piece that answered it, three weeks old,
// stood behind three unrelated ones from today and no longer fitted in.
test('of the pieces that are not near enough, the closest is read first, however old it is', opts, async () => {
    const { db, dir } = makeDb();
    try {
        const at = (angle) => { const v = new Float32Array(DIM); v[0] = Math.cos(angle); v[1] = Math.sin(angle); return v; };
        db.exec('DELETE FROM chunks; DELETE FROM chunk_summaries;');
        const put = (id, n, similarity, daysOld, tokens) => db.prepare(`INSERT INTO chunks (meeting_id, chunk_index, cleaned_text, token_count, embedding, start_timestamp_ms, end_timestamp_ms)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, n, `${similarity}`, tokens, Buffer.from(at(Math.acos(similarity)).buffer), Date.now() - daysOld * 86_400_000, Date.now());
        put('A', 0, 0.23, 21, 320); [0.05, 0.04, 0.03].forEach((x, n) => put('B', n, x, 0, 400));
        const retriever = new RAGRetriever(new VectorStore(db), { getEmbeddingForQuery: async () => Array.from(at(0)), getActiveSpaceKey: () => SPACE });
        assert.deepEqual((await retriever.retrieveGlobal('Who owns the rollout plan?')).chunks.map((c) => c.text).sort(), ['0.04', '0.05', '0.23']);
    } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
