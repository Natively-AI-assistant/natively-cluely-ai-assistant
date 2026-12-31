// Every start of the app read the stored pieces of all meetings from end to end, twice, and the
// notes of all meetings three times, to find a width, a provider or a date that stands behind them
// (2026-12-25). 250 meetings of 40 minutes, 205 MB not yet in the system's cache: 1.2 s in which
// the app stood still. And the first question over all meetings read all vectors (80 MB) in one go,
// 1.1 s. Small indexes answer the first; the second goes block by block, the app running in between.
//
// Run under Electron's Node (better-sqlite3).
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { removeProfile } from './_closeDatabases.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DB = path.join(root, 'dist-electron/electron/db/DatabaseManager.js');
const { VectorStore } = require(path.join(root, 'dist-electron/electron/rag/VectorStore.js'));
const Database = require('better-sqlite3');

const DIM = 16, SPACE = 'natively:test:16', MEETINGS = 12, PIECES = 40;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'many-meetings-'));
const before = process.env.NATIVELY_TEST_USERDATA;
for (const k of ['log', 'warn', 'info']) console[k] = () => {};

const asked = [];
const prepare = Database.prototype.prepare;
Database.prototype.prepare = function (sql) { asked.push(sql); return prepare.call(this, sql); };

let manager;
const open = () => {
  process.env.NATIVELY_TEST_USERDATA = tmp;
  delete require.cache[require.resolve(DB)];
  manager = require(DB).DatabaseManager.getInstance();
  return manager.getDb();
};
const close = () => { try { manager.getDb()?.close(); } catch { /* closed */ } };
after(() => {
  close();
  Database.prototype.prepare = prepare;
  if (before === undefined) delete process.env.NATIVELY_TEST_USERDATA; else process.env.NATIVELY_TEST_USERDATA = before;
  removeProfile(tmp);
});
const vec = (seed) => Array.from({ length: DIM }, (_, i) => Math.sin(seed * 1.7 + i * 0.9) + (i === seed % DIM ? 2 : 0));

/** Statements about meetings or their pieces that go through a table row by row, without an index. */
const readsAll = (db, from) => asked.slice(from)
  .filter((sql) => /^\s*(SELECT|UPDATE|DELETE)/i.test(sql) && /\b(meetings|chunks|transcripts|ai_interactions)\b/.test(sql) && !/[@:$]\w/.test(sql))
  .filter((sql) => prepare.call(db, `EXPLAIN QUERY PLAN ${sql}`).all(...Array((sql.match(/\?/g) ?? []).length).fill(null))
    .some(({ detail }) => /^SCAN (?!.*(USING|VIRTUAL TABLE|CONSTANT ROW))/.test(detail)))
  .map((sql) => sql.replace(/\s+/g, ' ').trim());

{
  const db = open();
  assert.ok(db, String(manager.getInitError?.()));
  const store = new VectorStore(db, '', '');
  for (let m = 0; m < MEETINGS; m++) {
    db.prepare(`INSERT INTO meetings (id, title, start_time, duration_ms, summary_json, created_at, is_processed, embedding_space, embedding_provider, embedding_dimensions)
      VALUES (?, ?, ?, 1000, '{}', ?, 1, ?, ?, ?)`).run(`m${m}`, `Meeting ${m}`, m, new Date(1.7e12 + m * 1e6).toISOString(), m ? SPACE : null, m ? 'natively' : null, m ? DIM : null);
    const ids = store.saveChunks(Array.from({ length: PIECES }, (_, k) => ({ meetingId: `m${m}`, chunkIndex: k, speaker: 'Them', startMs: k, endMs: k + 1, text: `piece ${k} of meeting ${m}`, tokenCount: 5 })));
    for (const id of ids) store.storeEmbedding(id, vec(id));
  }
  close();
}

describe('a start with many meetings', () => {
  test('no statement goes through all meetings or all their pieces', () => {
    const from = asked.length;
    const db = open();
    const store = new VectorStore(db, '', '');
    assert.equal(manager.getRecentMeetings(50)[0].id, `m${MEETINGS - 1}`);
    assert.equal(store.getIncompatibleSpaceCount(SPACE), 1, 'the meeting without a known space');
    assert.equal(store.backfillEmbeddingProviderMetadata('natively', DIM), 1, 'the meeting without a provider');
    assert.equal(store.backfillEmbeddingProviderMetadata('natively', DIM), 0);
    assert.deepEqual(readsAll(db, from), []);
  });

  test('a new width still gets its table at the next start', () => {
    const db = manager.getDb();
    db.prepare('UPDATE chunks SET embedding = ? WHERE id = 1').run(Buffer.from(new Float32Array(24).fill(0.5).buffer));
    close();
    const names = open().prepare("SELECT name FROM sqlite_master WHERE name = 'vec_chunks_24'").all();
    assert.equal(names.length, 1);
  });
});

test('the first question over all meetings lets the app run in between', async () => {
  const db = manager.getDb();
  const store = new VectorStore(db, '', '');
  const blocks = db.prepare(`SELECT COUNT(*) AS n FROM vec_chunks_${DIM}_vector_chunks00`).get().n;
  assert.ok(blocks >= 7, `${blocks} blocks`);
  const ask = async () => {
    let turns = 0, running = true;
    const turn = () => { if (running) { turns++; setImmediate(turn); } };
    setImmediate(turn);
    const found = await store.searchSimilar(vec(100), { limit: 5, minSimilarity: 0, spaceKey: SPACE });
    running = false;
    return { turns, ids: found.map((c) => c.id) };
  };
  const [first, atOnce] = await Promise.all([ask(), ask()]);
  const later = await ask();
  assert.equal(first.ids[0], 100);
  assert.deepEqual(atOnce.ids, first.ids);
  assert.deepEqual(later.ids, first.ids);
  assert.ok(first.turns >= blocks - 1, `${first.turns} turns for ${blocks} blocks`);
  assert.ok(later.turns <= 1, 'read once');
});
