// A meeting's search index goes to the provider the user has, in few requests,
// and comes back to it after trouble.
//
//   - Every piece of a meeting was a request of its own: 110 for two meetings of
//     an hour, and a meeting of three hours ran into the limit of 120 a minute,
//     three refusals moved it to the on-device model, and it was not found.
//   - A provider that was down when the app opened was still waited for after the
//     user had chosen "On this computer": a minute later the app was back on it,
//     and the next meeting's text was sent there.
//   - In auto mode a network that came three seconds late meant the on-device
//     model for the whole session, with every meeting indexed anew, twice.
//   - A meeting that went to the on-device model because of a short outage, a key
//     that had ended or a provider changed during a re-index stayed there, where
//     no question looks.
//
// Real SQLite, VectorStore, EmbeddingPipeline and RAGManager; the providers are
// stubs. No platform branches. Run under `ELECTRON_RUN_AS_NODE=1 electron --test`.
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
const electronId = require.resolve('electron');
require.cache[electronId] = { id: electronId, filename: electronId, loaded: true, exports: { app: { isPackaged: false, getAppPath: () => REPO, getPath: () => os.tmpdir() } } };
const DB_PATH = dist('db/DatabaseManager.js');
const { VectorStore } = require(dist('rag/VectorStore.js'));
const { EmbeddingPipeline } = require(dist('rag/EmbeddingPipeline.js'));
const { RAGManager } = require(dist('rag/RAGManager.js'));

let dir, manager, db, pipeline, waits;
const quiet = async (fn) => {
    const { log, warn, error } = console;
    console.log = console.warn = console.error = () => {};
    try { return await fn(); } finally { Object.assign(console, { log, warn, error }); }
};
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

const failure = (status, extra = {}) => Object.assign(new Error(`answered ${status}`), { status, ...extra });
/** A provider whose vectors say who made them and of which piece. `on(texts)` runs before each answer and may throw. */
const provider = (name, mark, on = () => {}) => ({
    name, dimensions: 4, space: `${name}:model:4`, requests: [],
    async answer(texts) { this.requests.push(texts.length); await on(texts, this.requests.length); return texts.map((t) => [mark, Number(t.match(/\d+/)?.[0] ?? 0), 1, 0]); },
    async embed(text) { return (await this.answer([text]))[0]; },
    async embedQuery() { this.probes = (this.probes ?? 0) + 1; await this.onProbe?.(); return [mark, 1, 0, 0]; },
    async embedBatch(texts) { return this.answer(texts); },
});
const HOSTED = 7, LOCAL = 3, OTHER = 5;

const meeting = (id, count) => {
    db.prepare(`INSERT INTO meetings (id, title, start_time, duration_ms, summary_json, created_at, is_processed)
        VALUES (?, ?, 1, 1, '{}', '2026-12-01T10:00:00.000Z', 1)`).run(id, id);
    for (let i = 0; i < count; i++) {
        const chunk = db.prepare(`INSERT INTO chunks (meeting_id, chunk_index, speaker, start_timestamp_ms, end_timestamp_ms, cleaned_text, token_count)
            VALUES (?, ?, 'Them', ?, ?, ?, 3)`).run(id, i, i * 1000, i * 1000 + 900, `piece ${i} of the meeting`).lastInsertRowid;
        db.prepare(`INSERT INTO embedding_queue (meeting_id, chunk_id, status) VALUES (?, ?, 'pending')`).run(id, chunk);
    }
};
const vectors = (id) => db.prepare('SELECT chunk_index AS i, embedding AS e FROM chunks WHERE meeting_id = ? ORDER BY chunk_index').all(id)
    .map(({ i, e }) => (e ? { i, v: [...new Float32Array(e.buffer.slice(e.byteOffset, e.byteOffset + e.byteLength))] } : { i, v: null }));
const madeBy = (id) => [...new Set(vectors(id).map(({ v }) => v && v[0]))];
const spaceOf = (id) => db.prepare('SELECT embedding_space AS s FROM meetings WHERE id = ?').get(id).s;
const rows = (where) => db.prepare(`SELECT COUNT(*) AS n FROM embedding_queue WHERE ${where}`).get().n;
const idle = async () => { do await tick(); while (pipeline.isProcessing); };

beforeEach(() => quiet(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-keeps-provider-'));
    process.env.NATIVELY_TEST_USERDATA = dir;
    delete require.cache[DB_PATH];
    manager = require(DB_PATH).DatabaseManager.getInstance();
    db = manager.getDb();
    pipeline = new EmbeddingPipeline(db, new VectorStore(db, ':memory:', '/nonexistent-ext'));
    waits = [];
    pipeline.delay = async (ms) => { waits.push(ms); };
}));
afterEach(() => quiet(() => {
    pipeline.stop();
    manager.close();
    removeProfile(dir);
}));

test('one text of each meeting is refused: every meeting stays with its provider (2026-12-26)', async () => {
    const BAD = 'piece 0 of the meeting';
    const refuses = provider('natively', HOSTED, (texts) => { if (texts.includes(BAD)) throw failure(400); });
    pipeline.provider = refuses;
    pipeline.fallbackProvider = provider('local', LOCAL);
    const all = Array.from({ length: 12 }, (_, i) => `m${i}`);
    for (const id of all) meeting(id, 10);
    await quiet(() => pipeline.processQueue());
    assert.deepEqual(all.map(spaceOf), all.map(() => refuses.space));
    for (const id of all) assert.equal(vectors(id).filter(({ v }) => v).length, 9);
    assert.deepEqual(pipeline.fallbackProvider.requests, []);
});

for (const [name, times] of [
    ['meetings of different days', (m) => `2026-12-${String(m + 1).padStart(2, '0')} 10:00:00`],
    ['a second that ends after the first piece', (m, i) => (m < 5 || (m === 5 && i === 0) ? '2026-12-01 10:00:00' : '2026-12-01 10:00:01')],
]) test(`one refused text in each of several meetings, ${name}: every meeting stays with its provider (2026-12-27)`, async () => {
    const refuses = provider('natively', HOSTED, (texts) => { if (texts.includes('piece 0 of the meeting')) throw failure(400); });
    pipeline.provider = refuses;
    pipeline.fallbackProvider = provider('local', LOCAL);
    const all = Array.from({ length: 12 }, (_, i) => `m${i}`);
    all.forEach((id, m) => {
        meeting(id, 10);
        db.prepare('SELECT id FROM embedding_queue WHERE meeting_id = ? ORDER BY id').all(id).forEach((row, i) => db.prepare('UPDATE embedding_queue SET created_at = ? WHERE id = ?').run(times(m, i), row.id));
    });
    await quiet(() => pipeline.processQueue());
    assert.deepEqual(all.map(spaceOf), all.map(() => refuses.space));
    for (const id of all) assert.equal(vectors(id).filter(({ v }) => v).length, 9);
    assert.deepEqual(pipeline.fallbackProvider.requests, []);
});

test('a provider that refuses every text is given up after three', async () => {
    const refuses = provider('natively', HOSTED, () => { throw failure(400); });
    pipeline.provider = refuses;
    pipeline.fallbackProvider = provider('local', LOCAL);
    meeting('m', 1); meeting('n', 1); meeting('o', 1);
    await quiet(() => pipeline.processQueue());
    assert.ok(refuses.requests.length <= 9, `${refuses.requests.length} requests`);
    assert.equal(spaceOf('m') ?? spaceOf('n') ?? spaceOf('o'), pipeline.fallbackProvider.space);
});

describe('a meeting goes to a hosted provider in few requests', () => {
    test('32 pieces at a time, each with its own vector', async () => {
        pipeline.provider = provider('natively', HOSTED);
        meeting('m', 70);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(pipeline.provider.requests, [32, 32, 6]);
        for (const { i, v } of vectors('m')) assert.deepEqual(v, [HOSTED, i, 1, 0], `piece ${i}`);
        assert.equal(spaceOf('m'), pipeline.provider.space);
        assert.equal(rows(`status = 'completed'`), 70);
    });

    test('a provider that takes fewer gets fewer, and a model on this computer one at a time', async () => {
        pipeline.provider = Object.assign(provider('voyage', HOSTED), { maxBatchSize: 5 });
        meeting('few', 12);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(pipeline.provider.requests, [5, 5, 2]);
        for (const name of ['local', 'ollama', 'custom']) {
            pipeline.provider = provider(name, LOCAL);
            meeting(name, 3);
            await quiet(() => pipeline.processQueue());
            assert.deepEqual(pipeline.provider.requests, [1, 1, 1], name);
        }
    });

    test('a request that fails costs one piece one try, and the others go together again', async () => {
        pipeline.provider = provider('natively', HOSTED, (_t, n) => { if (n === 1) throw failure(503); });
        meeting('m', 20);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(pipeline.provider.requests, [20, 1, 19]);
        assert.deepEqual(madeBy('m'), [HOSTED]);
        assert.deepEqual(waits, [2000]);
    });

    test('one text the provider refuses does not hold up the others', async () => {
        const refused = 'piece 9 of the meeting';
        pipeline.fallbackProvider = provider('local', LOCAL);
        pipeline.provider = provider('natively', HOSTED, (texts) => { if (texts.includes(refused)) throw failure(500); });
        meeting('m', 20);
        await quiet(() => pipeline.processQueue());
        // As with single requests: a piece that fails three times moves its meeting, whole.
        assert.deepEqual(madeBy('m'), [LOCAL]);
        const { requests } = pipeline.provider;
        assert.equal(requests.filter((n) => n > 1).length, 2, 'two refused batches, then one by one');
        assert.ok(requests.length < 20, `${requests.length} requests`);
    });

    test('a text the provider says no to (400) costs that text, not the meeting', async () => {
        for (const [id, bad] of [['late', 17], ['first', 0]]) {
            pipeline.fallbackProvider = provider('local', LOCAL);
            pipeline.provider = provider('voyage', HOSTED, (texts) => { if (texts.includes(`piece ${bad} of the meeting`)) throw failure(400); });
            meeting(id, 40);
            await quiet(() => pipeline.processQueue());
            assert.deepEqual(madeBy(id).sort(), [null, HOSTED].sort(), id);
            assert.deepEqual(vectors(id).filter(({ v }) => !v).map(({ i }) => i), [bad]);
            const asked = pipeline.provider.requests.length;
            await quiet(() => pipeline.processQueue());
            assert.equal(pipeline.provider.requests.length, asked, 'and it is not asked for again');
        }
    });

    test('a provider that says no to every text is not asked for each of them', async () => {
        pipeline.fallbackProvider = provider('local', LOCAL);
        pipeline.provider = provider('voyage', HOSTED, () => { throw failure(400); });
        meeting('m', 60);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(madeBy('m'), [LOCAL]);
        assert.ok(pipeline.provider.requests.length <= 8, `${pipeline.provider.requests.length} requests`);
    });

    test('a vector that cannot be searched is asked for again by itself', async () => {
        const seen = [];
        pipeline.provider = provider('natively', HOSTED);
        const real = pipeline.provider.answer;
        pipeline.provider.answer = async function (texts) {
            seen.push(texts.length);
            const out = await real.call(this, texts);
            return texts.length > 1 ? out.map((v, i) => (i === 3 ? [0, 0, 0, 0] : v)) : out;
        };
        meeting('m', 8);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(seen, [8, 1]);
        for (const { i, v } of vectors('m')) assert.deepEqual(v, [HOSTED, i, 1, 0], `piece ${i}`);
    });

    test('an answer with too few vectors leaves no piece without one', async () => {
        pipeline.provider = provider('natively', HOSTED);
        const real = pipeline.provider.answer;
        pipeline.provider.answer = async function (texts) { return (await real.call(this, texts)).slice(0, texts.length > 1 ? -1 : undefined); };
        meeting('m', 6);
        await quiet(() => pipeline.processQueue());
        for (const { i, v } of vectors('m')) assert.deepEqual(v, [HOSTED, i, 1, 0], `piece ${i}`);
    });
});

describe('"too many requests"', () => {
    test('is waited out as long as the server asks, and is no failure', async () => {
        pipeline.fallbackProvider = provider('local', LOCAL);
        pipeline.provider = provider('natively', HOSTED, (_t, n) => { if (n >= 2 && n <= 7) throw failure(429, { retryAfter: '40' }); });
        meeting('m', 40);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(madeBy('m'), [HOSTED]);
        assert.deepEqual(waits, Array(6).fill(40_000));
    });

    test('a used-up allowance (come back in ten days) is one', async () => {
        pipeline.fallbackProvider = provider('local', LOCAL);
        pipeline.provider = provider('natively', HOSTED, () => { throw failure(429, { retryAfter: '864000' }); });
        meeting('m', 3);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(madeBy('m'), [LOCAL]);
        assert.deepEqual(waits, [2000, 4000], 'three tries, as before');
    });

    test('a server that never stops asking does not hold the queue for ever', async () => {
        pipeline.fallbackProvider = provider('local', LOCAL);
        pipeline.provider = provider('natively', HOSTED, () => { throw failure(429, { retryAfter: '5' }); });
        meeting('m', 3);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(madeBy('m'), [LOCAL]);
        assert.equal(waits.filter((ms) => ms === 5000).length, 20);
    });
});

describe('what the user chooses ends the waiting for what was there before', () => {
    const AUTO = { embeddingMode: 'auto', nativelyApiKey: 'nk' };
    const ON_THIS_COMPUTER = { embeddingMode: 'manual', embeddingProvider: 'local' };
    /** initialize() with a resolver that answers from `plan`; the queue is not started by it. */
    const choose = (config, resolution) => quiet(() => {
        pipeline.resolveEmbeddingProvider = async () => ({ demotedPinned: null, ...(await resolution) });
        return pipeline.initialize(config);
    });

    test('"On this computer", with the hosted provider down when the app opened', async () => {
        const hosted = provider('natively', HOSTED);
        await choose(AUTO, { provider: provider('local', LOCAL), demotedPinned: hosted });
        assert.equal(pipeline.isRunningOnStandIn(), true);
        // A question to the old provider is under way when the user chooses.
        let answer;
        hosted.onProbe = () => new Promise((r) => { answer = r; });
        const late = quiet(() => pipeline.reprobePrimaryOnce(hosted));
        await choose(ON_THIS_COMPUTER, { provider: provider('local', LOCAL) });
        assert.equal(pipeline.isRunningOnStandIn(), false, 'nobody is waited for any more');
        assert.equal(pipeline.firstReprobeTimer, null);
        assert.equal(pipeline.primaryReprobeTimer, null);
        answer();
        assert.equal(await late, false);
        assert.equal(pipeline.provider.name, 'local', 'and the old provider\'s late answer changes nothing');

        meeting('m', 3);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(madeBy('m'), [LOCAL]);
        assert.deepEqual(hosted.requests, [], 'no text of the meeting left this computer');
    });

    test('a meeting that was on its way to the on-device model when the app was closed is asked of the provider', async () => {
        meeting('m', 3);
        db.prepare(`UPDATE embedding_queue SET retry_count = -1 WHERE meeting_id = 'm'`).run();
        await choose(AUTO, { provider: provider('natively', HOSTED) });
        await quiet(() => pipeline.processQueue());
        await quiet(idle);
        assert.deepEqual(madeBy('m'), [HOSTED]);
    });

    test('while the choice is being looked up, no meeting goes to the provider of before', async () => {
        const hosted = provider('natively', HOSTED, async (_t, n) => { if (n === 1) await tick(20); });
        pipeline.provider = hosted;
        meeting('m', 40);
        const running = quiet(() => pipeline.processQueue());
        await tick();
        let found;
        const chosen = choose(ON_THIS_COMPUTER, new Promise((r) => { found = r; }));
        await quiet(async () => { await running; await pipeline.processQueue(); });
        assert.deepEqual(hosted.requests, [32], 'the request under way was the last');
        assert.equal(pipeline.isRunningOnStandIn(), true, 'and no file is indexed anew for it');
        found({ provider: provider('local', LOCAL) });
        await chosen;
        await quiet(idle);
        assert.deepEqual(madeBy('m'), [LOCAL], 'then the whole meeting, with the one chosen');
    });

    test('new tries for a meeting that had used them all up without a single vector', async () => {
        meeting('never', 4);
        meeting('partly', 2);
        db.prepare(`UPDATE embedding_queue SET retry_count = 3`).run();
        db.prepare(`UPDATE meetings SET embedding_space = 'natively:model:4', embedding_provider = 'natively' WHERE id = 'partly'`).run();
        await choose(AUTO, { provider: provider('natively', HOSTED) });
        await quiet(idle);
        assert.deepEqual(madeBy('never'), [HOSTED]);
        assert.equal(rows(`meeting_id = 'partly' AND retry_count = 3`), 2, 'one bad piece of an indexed meeting is not tried for ever');
    });
});

describe('auto mode waits a while for a provider that could not be reached', () => {
    const open = async (hosted, standIn = provider('local', LOCAL)) => {
        pipeline.resolveEmbeddingProvider = async () => ({ provider: standIn, demotedPinned: hosted });
        await quiet(() => pipeline.initialize({ embeddingMode: 'auto', nativelyApiKey: 'nk' }));
        await quiet(idle);
    };

    test('it is back: the app returns to it, and what the stand-in indexed follows', async () => {
        const hosted = provider('natively', HOSTED);
        await open(hosted);
        const told = [];
        pipeline.setPinnedSpaceRestoredHandler(() => told.push(pipeline.isRunningOnStandIn()));
        assert.equal(await quiet(() => pipeline.reprobePrimaryOnce(hosted)), true);
        assert.equal(pipeline.provider, hosted);
        assert.deepEqual(told, [false], 'the re-index is asked for once, when nothing holds it back any more');
    });

    test('another hosted provider stands in just the same', async () => {
        await open(provider('natively', HOSTED), provider('openai', OTHER));
        assert.equal(pipeline.isRunningOnStandIn(), true);
    });

    test('it stays away: after ten tries the app settles on what it has', async () => {
        const hosted = provider('natively', HOSTED);
        hosted.onProbe = () => { throw failure(503); };
        await open(hosted);
        let told = 0;
        pipeline.setPinnedSpaceRestoredHandler(() => { told += 1; });
        for (let i = 1; i <= 10; i++) {
            assert.equal(pipeline.isRunningOnStandIn(), true, `before try ${i}`);
            await quiet(() => pipeline.reprobePrimaryOnce(hosted));
        }
        assert.equal(pipeline.isRunningOnStandIn(), false);
        assert.equal(told, 1, 'past meetings are indexed with it now, as they were at once before');
    });

    test('one the user has pinned is waited for as long as it takes', async () => {
        const hosted = provider('natively', HOSTED);
        hosted.onProbe = () => { throw failure(503); };
        pipeline.resolveEmbeddingProvider = async () => ({ provider: provider('local', LOCAL), demotedPinned: hosted });
        await quiet(() => pipeline.initialize({ embeddingMode: 'manual', embeddingProvider: 'natively', nativelyApiKey: 'nk' }));
        for (let i = 0; i < 15; i++) await quiet(() => pipeline.reprobePrimaryOnce(hosted));
        assert.ok(pipeline.primaryReprobeTimer);
        assert.equal(pipeline.isRunningOnStandIn(), true);
    });
});

describe('a meeting that went to the on-device model comes back', () => {
    /** Three failures in a row at the end of the meeting, then the provider is well again. */
    const afterAnOutage = async () => {
        pipeline.fallbackProvider = provider('local', LOCAL);
        let down = true;
        pipeline.provider = provider('natively', HOSTED, () => { if (down) throw failure(503); });
        meeting('m', 5);
        await quiet(() => pipeline.processQueue());
        assert.deepEqual(madeBy('m'), [LOCAL]);
        return { hosted: pipeline.provider, up: () => { down = false; } };
    };

    test('a minute later, once the provider answers, and only once', async () => {
        const { hosted, up } = await afterAnOutage();
        assert.ok(pipeline.returnTimer, 'looked at again in a minute');
        hosted.onProbe = () => { throw failure(503); };
        clearTimeout(pipeline.returnTimer);
        pipeline.returnTimer = null;
        await quiet(() => pipeline.returnFallbackMeetings());
        assert.deepEqual(madeBy('m'), [LOCAL], 'left as it is while the provider does not answer');
        assert.ok(pipeline.returnTimer, 'and looked at again');
        up();
        hosted.onProbe = undefined;
        clearTimeout(pipeline.returnTimer);
        pipeline.returnTimer = null;
        await quiet(() => pipeline.returnFallbackMeetings());
        assert.deepEqual(madeBy('m'), [HOSTED]);
        assert.equal(spaceOf('m'), hosted.space);
        assert.equal(pipeline.returnTimer, null);
    });

    test('one that fails there again waits for the next start', async () => {
        await afterAnOutage();
        clearTimeout(pipeline.returnTimer);
        pipeline.returnTimer = null;
        await quiet(() => pipeline.returnFallbackMeetings());
        assert.deepEqual(madeBy('m'), [LOCAL]);
        assert.equal(pipeline.returnTimer, null);
    });

    test('with the re-index, into the space in use', async () => {
        const { hosted, up } = await afterAnOutage();
        up();
        await quiet(async () => { await pipeline.requeueMeetingForReindex('m'); await idle(); });
        assert.deepEqual(madeBy('m'), [HOSTED]);
        assert.equal(spaceOf('m'), hosted.space);
    });

    test('nothing is asked of a key that has ended', async () => {
        const { hosted } = await afterAnOutage();
        hosted.onProbe = () => { throw failure(401, { permanentAuthFailure: true }); };
        clearTimeout(pipeline.returnTimer);
        pipeline.returnTimer = null;
        await quiet(() => pipeline.returnFallbackMeetings());
        assert.equal(pipeline.returnTimer, null);
    });
});

describe('the re-index of all meetings', () => {
    const sweeper = (ids) => {
        const rag = Object.create(RAGManager.prototype);
        const done = [];
        rag._reindexInFlight = false;
        rag._emitReindex = () => {};
        rag.liveIndexer = { isRunning: () => false };
        rag.embeddingPipeline = {
            getActiveSpaceKey: () => 'natively:model:4',
            getQueueStatus: () => ({ pending: 0 }),
            requeueMeetingForReindex: async (id) => { done.push(id); },
        };
        rag.vectorStore = { getIncompatibleSpaceCount: () => ids.length, getMeetingIdsNeedingReindex: () => ids };
        return { rag, done };
    };

    test('lets the app do other things between two meetings', async () => {
        const { rag, done } = sweeper(Array.from({ length: 50 }, (_, i) => `m${i}`));
        const seen = [];
        const watch = () => { seen.push(done.length); if (done.length < 50) setImmediate(watch); };
        setImmediate(watch);
        await quiet(() => rag._runReindex());
        assert.equal(done.length, 50);
        assert.ok(seen.length > 25, `the app had ${seen.length} turns during 50 meetings`);
    });
});
