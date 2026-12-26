// A meeting's search index is in ONE embedding space, and searching one meeting
// looks at that meeting.
//
//   - The provider can change between two pieces of a meeting. The meeting
//     carries a single stamp, so the pieces of the second provider were filed
//     under the first one's name: never found, and never re-indexed because the
//     stamp looked right.
//   - While a stand-in runs for the chosen provider, a meeting that is already
//     in the chosen provider's space is left alone: nothing is cleared (the rule
//     PinnedSpaceNotWipedByFallback holds for the whole corpus) and nothing is
//     added. What waited is embedded when the chosen provider is back.
//   - A question about one meeting asked the global index for the nearest pieces
//     of EVERY meeting and filtered afterwards, so an old meeting came back
//     empty once enough others matched better.
//
// Real SQLite, real VectorStore and EmbeddingPipeline; the providers are stubs.
// No platform branches. Run under `ELECTRON_RUN_AS_NODE=1 electron --test`.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { removeProfile } from '../../db/__tests__/_closeDatabases.mjs';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(REPO, 'dist-electron/electron', p);
const DB_PATH = dist('db/DatabaseManager.js');
const { VectorStore } = require(dist('rag/VectorStore.js'));
const { EmbeddingPipeline } = require(dist('rag/EmbeddingPipeline.js'));

let dir, manager, db, store, pipeline;
const quiet = async (fn) => {
    const { log, warn, error } = console;
    console.log = console.warn = console.error = () => {};
    try { return await fn(); } finally { Object.assign(console, { log, warn, error }); }
};

/** A provider whose vectors say who made them. `onEmbed` runs before each answer. */
const provider = (name, mark, onEmbed = () => {}) => ({
    name, dimensions: 4, space: `${name}:model:4`, calls: 0,
    async embed() { this.calls += 1; onEmbed(this.calls); return [mark, 1, 0, 0]; },
    async embedQuery() { return [mark, 1, 0, 0]; },
    async embedBatch(texts) { return Promise.all(texts.map(() => this.embed())); },
});
const meeting = (id, chunks, { space = null, embedded = 0, mark = 0 } = {}) => {
    db.prepare(`INSERT INTO meetings (id, title, start_time, duration_ms, summary_json, created_at, is_processed, embedding_space, embedding_provider)
        VALUES (?, ?, 1, 1, '{}', '2026-12-01T10:00:00.000Z', 1, ?, ?)`).run(id, id, space, space ? space.split(':')[0] : null);
    const ids = [];
    for (let i = 0; i < chunks; i++) {
        const blob = i < embedded ? Buffer.from(new Float32Array([mark, 1, 0, 0]).buffer) : null;
        ids.push(Number(db.prepare(`INSERT INTO chunks (meeting_id, chunk_index, speaker, start_timestamp_ms, end_timestamp_ms, cleaned_text, token_count, embedding)
            VALUES (?, ?, 'Them', ?, ?, ?, 3, ?)`).run(id, i, i * 1000, i * 1000 + 900, `piece ${i} of ${id}`, blob).lastInsertRowid));
    }
    return ids;
};
const queue = (id, chunkIds) => { for (const c of chunkIds) db.prepare(`INSERT INTO embedding_queue (meeting_id, chunk_id, status) VALUES (?, ?, 'pending')`).run(id, c); };
const madeBy = (id) => db.prepare('SELECT embedding FROM chunks WHERE meeting_id = ? ORDER BY chunk_index').all(id)
    .map((r) => (r.embedding ? new Float32Array(r.embedding.buffer.slice(r.embedding.byteOffset, r.embedding.byteOffset + r.embedding.byteLength))[0] : null));
const spaceOf = (id) => db.prepare('SELECT embedding_space AS s FROM meetings WHERE id = ?').get(id).s;
const pendingOf = (id) => db.prepare(`SELECT COUNT(*) AS n FROM embedding_queue WHERE meeting_id = ? AND status = 'pending'`).get(id).n;

beforeEach(() => quiet(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-one-space-'));
    process.env.NATIVELY_TEST_USERDATA = dir;
    delete require.cache[DB_PATH];
    manager = require(DB_PATH).DatabaseManager.getInstance();
    db = manager.getDb();
    store = new VectorStore(db, ':memory:', '/nonexistent-ext');
    pipeline = new EmbeddingPipeline(db, store);
}));
afterEach(() => quiet(() => {
    pipeline.stop();
    pipeline.stopPrimaryReprobe();
    manager.close();
    removeProfile(dir);
}));

const CHOSEN = 7, STAND_IN = 3, OTHER = 5;

describe('one meeting, one embedding space', () => {
    test('another provider chosen half-way: the whole meeting is in the new space, once', async () => {
        // 'ollama' is asked for one piece at a time, a hosted provider for 32.
        for (const [name, pieces] of [['ollama', 5], ['gemini', 40]]) {
            const other = provider('openai', OTHER);
            pipeline.provider = provider(name, CHOSEN, (n) => { if (n === 2) pipeline.provider = other; });
            queue(name, meeting(name, pieces));
            await quiet(() => pipeline.processQueue());
            assert.deepEqual(madeBy(name), Array(pieces).fill(OTHER));
            assert.equal(spaceOf(name), other.space);
            assert.equal(other.calls, pieces, 'it starts over once, not again and again');
            assert.equal(pendingOf(name), 0);
        }
    });

    test('the usual case is untouched: one provider, every piece embedded once', async () => {
        pipeline.provider = provider('gemini', CHOSEN);
        queue('m', meeting('m', 3));
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(madeBy('m'), [CHOSEN, CHOSEN, CHOSEN]);
        assert.equal(pipeline.provider.calls, 3);
    });

    test('a stand-in neither clears nor adds to a meeting in the chosen provider\'s space', async () => {
        const chosen = provider('natively', CHOSEN);
        pipeline.pinnedProviderName = 'natively';
        pipeline.provider = provider('local', STAND_IN);
        const half = meeting('half', 4, { space: chosen.space, embedded: 2, mark: CHOSEN });
        queue('half', half.slice(2));
        queue('new', meeting('new', 2));
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(madeBy('half'), [CHOSEN, CHOSEN, null, null], 'what the chosen provider made is still there');
        assert.equal(pendingOf('half'), 2, 'and the rest waits for it');
        assert.equal(spaceOf('half'), chosen.space);
        assert.deepEqual(madeBy('new'), [STAND_IN, STAND_IN], 'a new meeting is searchable meanwhile, and does not wait behind the other');

        // The chosen provider answers again: what waited is embedded at once.
        await quiet(async () => {
            assert.equal(await pipeline.reprobePrimaryOnce(chosen), true);
            while (pipeline.isProcessing) await new Promise((r) => setTimeout(r, 5));
        });
        assert.deepEqual(madeBy('half'), [CHOSEN, CHOSEN, CHOSEN, CHOSEN]);
        assert.equal(pendingOf('half'), 0);
    });

    test('the same in auto mode, where the stand-in was promoted during an outage', async () => {
        const chosen = provider('gemini', CHOSEN);
        const standIn = provider('local', STAND_IN);
        pipeline.fallbackProvider = standIn;
        pipeline.provider = chosen;
        const half = meeting('half', 3, { space: chosen.space, embedded: 1, mark: CHOSEN });
        queue('half', half.slice(1));
        pipeline.promoteFallbackProvider(standIn);
        pipeline.schedulePrimaryReprobe(chosen);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(madeBy('half'), [CHOSEN, null, null]);
        await quiet(async () => {
            await pipeline.reprobePrimaryOnce(chosen);
            while (pipeline.isProcessing) await new Promise((r) => setTimeout(r, 5));
        });
        assert.deepEqual(madeBy('half'), [CHOSEN, CHOSEN, CHOSEN]);
    });
});

describe('a question about one meeting', () => {
    test('finds that meeting\'s pieces however many others match better', async () => {
        // The global index as the app builds it (sqlite-vec), when it loads here.
        // Before the pieces: one made later is only used once it has been refilled.
        await quiet(() => manager.ensureVecTableForDim(4));
        const indexed = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'vec_chunks_4'`).get();
        const ids = [];
        const vector = (x, y) => Buffer.from(new Float32Array([x, y, 0, 0]).buffer);
        const SPACE = 'gemini:model:4';
        const add = (id, count, blob) => {
            meeting(id, 0, { space: SPACE });
            for (let i = 0; i < count; i++) {
                ids.push(Number(db.prepare(`INSERT INTO chunks (meeting_id, chunk_index, speaker, start_timestamp_ms, end_timestamp_ms, cleaned_text, token_count, embedding)
                    VALUES (?, ?, 'Them', 0, 1, ?, 3, ?)`).run(id, i, `${id} ${i}`, blob).lastInsertRowid));
            }
        };
        for (let m = 0; m < 30; m++) add(`other-${m}`, 10, vector(1, 0));
        add('asked', 2, vector(0.8, 0.6));
        if (indexed) {
            store = new VectorStore(db, path.join(dir, 'natively.db'), manager.getExtPath());
            const fill = db.prepare('INSERT INTO vec_chunks_4 (chunk_id, embedding) SELECT id, embedding FROM chunks WHERE id = ?');
            for (const id of ids) fill.run(BigInt(id));
            assert.equal(store.useNativeVec, true, 'the search under test has the global index at hand');
        }
        const found = await quiet(() => store.searchSimilar([1, 0, 0, 0], { meetingId: 'asked', spaceKey: SPACE, limit: 5, minSimilarity: 0.1 }));
        assert.deepEqual(found.map((c) => c.meetingId), ['asked', 'asked'], indexed ? 'with the global index' : 'without it');
        assert.ok(Math.abs(found[0].similarity - 0.8) < 1e-3, `similarity ${found[0].similarity}`);
        const everywhere = await quiet(() => store.searchSimilar([1, 0, 0, 0], { spaceKey: SPACE, limit: 5, minSimilarity: 0.1 }));
        assert.equal(everywhere.length, 5, 'a question about all meetings is answered as before');
        assert.ok(everywhere.every((c) => c.meetingId !== 'asked'), 'the best matches, wherever they are');
        await quiet(() => store.destroy?.());
    });
});
