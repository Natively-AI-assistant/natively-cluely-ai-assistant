// The first question after a start read all stored vectors of the attached files from the disk and
// counted the words of every file twice, all while the app stood still: five files of 200 pages
// 1.3 s, later questions 0.1 s (2026-12-25). When a meeting starts, the files are now read ahead in
// small steps, and the words are counted once.
//
// Run under Electron's Node (better-sqlite3).
import { test, describe, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { removeProfile } from '../../db/__tests__/_closeDatabases.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'large-files-'));
const before = process.env.NATIVELY_TEST_USERDATA;
process.env.NATIVELY_TEST_USERDATA = tmp;
for (const k of ['log', 'warn', 'info']) console[k] = () => {};

const Database = require('better-sqlite3');
const { ModesManager } = require(path.join(root, 'dist-electron/electron/services/ModesManager.js'));

// what is read from the stored pieces, statement by statement
let reads = [];
const prepare = Database.prototype.prepare;
Database.prototype.prepare = function (sql) {
  const statement = prepare.call(this, sql);
  if (!/embedding\b.* FROM mode_reference_chunks/s.test(sql)) return statement;
  const all = statement.all;
  statement.all = (...args) => { const rows = all.apply(statement, args); reads.push({ whole: /SELECT chunk_index/.test(sql), file: args[0], rows: rows.length }); return rows; };
  return statement;
};
after(() => {
  Database.prototype.prepare = prepare;
  if (before === undefined) delete process.env.NATIVELY_TEST_USERDATA; else process.env.NATIVELY_TEST_USERDATA = before;
  removeProfile(tmp);
});

const DIM = 32, SPACE = `natively:test:${DIM}`;
const TOPICS = 'budget contract turbine harbour glacier orchard violin lantern falcon meadow'.split(' ');
const vec = (text) => { const v = new Array(DIM).fill(0.01); for (const w of text.toLowerCase().match(/[a-z]+/g) ?? []) v[(w.length * 7 + w.charCodeAt(0)) % DIM] += 1; return v; };
const pipeline = () => ({
  isReady: () => true, getActiveSpaceKey: () => SPACE, getActiveProviderName: () => 'natively', getActiveProviderMaxBatch: () => 100, isRunningOnStandIn: () => false,
  getEmbeddingsWithFallback: async (texts) => ({ embeddings: texts.map(vec), space: SPACE }), getEmbeddingForQuery: async (text) => vec(text), getEmbedding: async (text) => vec(text),
});
const manual = (topic, sections) => Array.from({ length: sections }, (_, s) => `## ${topic} part ${s}\n\n${Array.from({ length: 25 }, (_, k) => `The ${topic} of area ${s} needs step ${k} before the ${TOPICS[(s + k) % TOPICS.length]} is moved by crew ${(s * k) % 17}.`).join(' ')}`).join('\n\n');

const modes = ModesManager.getInstance();
modes.setSharedEmbeddingPipeline(pipeline());
const add = async (name, sizes) => {
  const mode = modes.createMode({ name, templateType: 'general' });
  for (const [i, sections] of sizes.entries()) await modes.indexReferenceFile(modes.addReferenceFile({ modeId: mode.id, fileName: `${TOPICS[i]}.md`, content: manual(TOPICS[i], sections) }));
  return mode;
};
const large = await add('Large', [90, 70, 80]);
const small = await add('Small', [4, 4]);
const files = modes.getReferenceFiles(large.id);
const pieces = modes.getReferenceFileIndexStatuses(large.id).map((s) => s.chunkCount);
assert.ok(Math.max(...pieces) > 64, `a file of several steps, ${pieces}`);

/** As after a start of the app: nothing of the files is in memory. */
const start = (mode) => { modes.setActiveMode(mode.id); modes.setSharedEmbeddingPipeline(pipeline()); reads = []; };
const ask = async (query, mode = large) => {
  const from = reads.length;
  const r = await modes.retrieveHybridRaw(mode, modes.getReferenceFiles(mode.id), { query, topK: 8, tokenBudget: 4000, allowRerank: false });
  return { found: r.chunks.map((c) => `${c.sourceId}:${c.chunkIndex}`), read: reads.slice(from) };
};
const QUESTION = 'What does the violin need before crew 5 moves the harbour in area 12?';

describe('the first question with large files', () => {
  beforeEach(() => start(large));

  test('finds the vectors in memory, and the same pieces as without', async () => {
    const without = await ask(QUESTION);
    assert.equal(without.read.length, files.length, 'the question reads them itself');
    assert.ok(without.found.length > 0);
    start(large);
    await modes.readActiveReferencesAhead();
    const ahead = await ask(QUESTION);
    assert.deepEqual(ahead.read, []);
    assert.deepEqual(ahead.found, without.found);
  });

  test('is prepared in steps of at most 64 pieces, with the app running in between', async () => {
    let turns = 0;
    const timer = setInterval(() => { turns++; }, 1);
    await modes.readActiveReferencesAhead();
    clearInterval(timer);
    const steps = reads.filter((r) => !r.whole);
    assert.equal(steps.reduce((n, r) => n + r.rows, 0), pieces.reduce((a, b) => a + b, 0), 'every piece once');
    assert.ok(steps.every((r) => r.rows <= 64));
    assert.ok(turns >= steps.length / 2, `${turns} turns, ${steps.length} steps`);
  });

  test('a second meeting reads nothing again', async () => {
    await modes.readActiveReferencesAhead();
    reads = [];
    await modes.readActiveReferencesAhead();
    assert.deepEqual(reads, []);
  });

  test('a question in the middle of it gets its full answer', async () => {
    const without = await ask(QUESTION);
    start(large);
    const running = modes.readActiveReferencesAhead();
    await new Promise((resolve) => { setTimeout(resolve, 12); });
    assert.deepEqual((await ask(QUESTION)).found, without.found);
    await running;
    assert.deepEqual((await ask(QUESTION)).found, without.found);
  });

  test('a file removed meanwhile is not kept', async () => {
    const extra = modes.addReferenceFile({ modeId: large.id, fileName: 'extra.md', content: manual('zeppelin', 40) });
    await modes.indexReferenceFile(extra);
    reads = [];
    const running = modes.readActiveReferencesAhead();
    modes.deleteReferenceFile(extra.id);
    await running;
    assert.ok(!reads.some((r) => r.file === extra.id));
    assert.ok((await ask('How does the zeppelin of area 3 move?')).found.every((id) => !id.startsWith(extra.id)));
  });
});

test('files that go into the prompt whole are left alone', async () => {
  start(small);
  await modes.readActiveReferencesAhead();
  assert.deepEqual(reads, []);
});

test('the check whether the files speak of a question counts no words a second time', async () => {
  start(large);
  const tokens = require(path.join(root, 'dist-electron/electron/services/modes/lexicalTokens.js'));
  assert.equal(typeof tokens.poolWords, 'function');
  const texts = files.map((f) => f.content), counted = texts.flatMap((t) => t.split('\n\n'));
  assert.deepEqual(tokens.buildLexicalStats(counted, counted.map(tokens.poolWords)), tokens.buildLexicalStats(counted));
  const retriever = modes.modeContextRetriever.ensureHybridRetriever();
  await ask(QUESTION);
  assert.equal(modes.probeReferenceAnchors(large, files, QUESTION), modes.probeReferenceAnchors(large, files, QUESTION));
  assert.equal(retriever.probePoolCache.stats, retriever.lexicalStatsByChunks.stats, 'one set of statistics');
});
