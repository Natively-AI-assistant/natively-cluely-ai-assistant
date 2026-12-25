// What was said in a meeting reaches its search and its "Ask" (2026-12-25).
//
// The text kept for search was "cleaned" first: every turn of fewer than three
// words was left out, counted by the spaces between them, and "like", "right",
// "sure", "yes" and others were deleted wherever they stood.
//  - Chinese, Japanese and Thai are written without spaces, so about 93 % of a
//    meeting in those languages never reached the search. "Ask" told the model
//    it had the FULL TRANSCRIPT.
//  - "I'm not sure" was kept as "I'm not", the answer "Friday." not at all,
//    German "um zehn Uhr" as "zehn Uhr".
//  - Somebody who hardly pauses became one piece of an hour, which search never
//    returns (it stops at 1,500 tokens).
//
// Run (after `npm run build:electron`), under Electron's ABI for the database:
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test <this file>
//
// Text, and a temporary SQLite database; no platform branch.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(root, 'dist-electron/electron', p);
const { preprocessTranscript, estimateTokens } = require(dist('rag/TranscriptPreprocessor.js'));
const { chunkTranscript } = require(dist('rag/SemanticChunker.js'));
const { loadWholeMeetingContext, WHOLE_MEETING_TOKEN_BUDGET } = require(dist('rag/wholeMeetingContext.js'));

const T0 = 1791118297000; // a real clock time, the scale saved transcripts use
/** Turns ten seconds apart, the two sides in turn; a pair names its own speaker. */
const talk = (...lines) => lines.map((l, i) => (Array.isArray(l)
  ? { speaker: l[0], text: l[1], timestamp: T0 + i * 10_000 }
  : { speaker: i % 2 ? 'user' : 'interviewer', text: l, timestamp: T0 + i * 10_000 }));
const kept = (...lines) => preprocessTranscript(talk(...lines)).map((s) => s.text);

describe('the text kept for search is what was said', () => {
  const languages = {
    Japanese: ['契約書はいつ届きますか？', '来週の金曜日です。', 'わかりました。', '予算は三百万円までです。'],
    Chinese: ['合同什么时候发？', '下周五之前。', '好的。', '预算不超过三百万。'],
    Thai: ['สัญญาจะมาเมื่อไหร่', 'วันศุกร์หน้า', 'งบประมาณไม่เกินสามล้านบาท'],
    Korean: ['계약서는 언제 보내나요?', '다음 주 금요일이요.', '알겠습니다.'],
    German: ['Um wie viel Uhr kommt er?', 'Um zehn.', 'Er kommt also um zehn Uhr.'],
    Portuguese: ['Qual é o orçamento?', 'Um milhão.', 'É um contrato de um ano.'],
    Arabic: ['متى يصل العقد؟', 'الجمعة.', 'الميزانية ثلاثة ملايين.'],
  };
  for (const [name, lines] of Object.entries(languages)) {
    test(`${name}: every turn, word for word`, () => assert.deepEqual(kept(...lines), lines));
  }

  test('words with a meaning stay where they stand', () => {
    for (const line of [
      "I'm not sure we can do that by then.",
      'Turn right at the second light, it looks like a bank.',
      'My number is 555 555 1234.',
      'So the plan is great, but we said no no to the price.',
      'You want it by Monday?! That is well under a week.',
    ]) assert.deepEqual(kept(line), [line]);
  });

  test('a short answer stays with its question', () => {
    assert.deepEqual(kept('When is the deadline?', 'Friday.', 'And is the budget approved?', 'Yes.'),
      ['When is the deadline?', 'Friday.', 'And is the budget approved?', 'Yes.']);
    assert.deepEqual(kept('Is Friday okay? Monday works too.', 'Okay, great.'), ['Is Friday okay? Monday works too.', 'Okay, great.']);
  });

  test('a short opinion is not a nod', () => {
    assert.deepEqual(kept('Here is the new design.', 'I like it.', 'We can ship it.', 'No.'),
      ['Here is the new design.', 'I like it.', 'We can ship it.', 'No.']);
  });

  test('a unit, an abbreviation or a name that looks like a sound is none', () => {
    for (const text of ['The plate is 12 mm thick, the tolerance is 0.2 mm.', 'Der Bohrer hat 8 mm Durchmesser und ist ein paar mm zu lang.', 'La lésion mesurait 6 mm en mars.', 'They raised $40 MM last year.',
      'We built an MMM for the budget and an HMM for the speech.', 'The ERM team signed it.', 'The plant is in Umm Qasr.', 'Tämä sisältää henkilökohtaiset tiedot, mm. salasanat ja kuvat.', 'mm per second is the unit.']) assert.deepEqual(kept(text), [text]);
    assert.deepEqual(kept('mm'), []);
    assert.deepEqual(kept('Mm, I see. And, mmm, the other one is 3 mm. Umm, no. Umm I think uh so.'), ['I see. And, the other one is 3 mm. no. I think so.']);
  });

  test('sounds go, and so does a nod that answers nothing', () => {
    assert.deepEqual(kept('We, uh, moved the hmm launch to March.', 'Mm-hmm.', 'And we hired two people.', 'Yeah. Okay, great.', 'They start in May.'),
      ['We, moved the launch to March.', 'And we hired two people.', 'They start in May.']);
    assert.deepEqual(kept('...', '?'), [], 'nor is punctuation alone a turn');
  });

  test('a question is known by its own mark in every script', () => {
    const asked = (text) => preprocessTranscript(talk(text))[0].isQuestion;
    for (const q of ['契約書はいつ届きますか？', '合同什么时候发？', 'متى يصل العقد؟', 'They asked "when?"']) assert.equal(asked(q), true, q);
    assert.equal(asked('契約書は金曜日に届きます。'), false);
  });
});

describe('the pieces of a meeting', () => {
  test('their size is counted by script: a Chinese or Japanese letter is about a token', () => {
    assert.equal(estimateTokens('a'.repeat(400)), 100);
    assert.equal(estimateTokens('会'.repeat(400)), 400);
    assert.equal(estimateTokens('ก'.repeat(400)), 200);
    const chunks = chunkTranscript('m', preprocessTranscript(talk(...Array.from({ length: 200 }, (_, i) => `第${i}回の会議では来週の計画と予算について詳しく話し合いました。`))));
    assert.ok(Math.max(...chunks.map((c) => c.text.length)) < 520, 'small enough for a small embedding model');
  });

  test('an hour of one person talking without a pause is many pieces, each small enough to be returned', () => {
    const sentence = (i) => `In part ${i} we look at how the river moved the sand and why the town was built on the other side.`;
    const lecture = Array.from({ length: 900 }, (_, i) => ({ speaker: 'interviewer', text: sentence(i), timestamp: T0 + i * 4000 }));
    const chunks = chunkTranscript('m', preprocessTranscript(lecture));
    assert.ok(Math.max(...chunks.map((c) => c.tokenCount)) <= 480, `biggest piece ${Math.max(...chunks.map((c) => c.tokenCount))} tokens`);
    const all = chunks.map((c) => c.text).join('\n');
    for (const i of [0, 450, 899]) assert.ok(all.includes(sentence(i)));
  });

  test('without the overlap no turn comes twice, and none is missing', () => {
    const lines = Array.from({ length: 80 }, (_, i) => (i % 2 ? `Answer ${i} is that we keep the old plan for now.` : `Question ${i}: what do we do with the plan?`));
    const text = chunkTranscript('m', preprocessTranscript(talk(...lines)), { overlap: false }).map((c) => c.text).join('\n');
    for (const l of lines) assert.equal(text.split(l).length - 1, 1, l);
  });
});

describe('with a database', () => {
  const DB_PATH = dist('db/DatabaseManager.js');
  const { RAGManager } = require(dist('rag/RAGManager.js'));
  const { VectorStore } = require(dist('rag/VectorStore.js'));
  const { EmbeddingPipeline } = require(dist('rag/EmbeddingPipeline.js'));
  const KEY = 'chunk_text_loss_cursor_v1';
  let tmp, dbMgr, db, rag, ready, live;

  const quiet = async (fn) => {
    const { log, warn } = console;
    console.log = console.warn = () => {};
    try { return await fn(); } finally { console.log = log; console.warn = warn; }
  };
  const save = (id, transcript) => dbMgr.saveMeeting({
    id, title: `Meeting ${id}`, date: '2026-09-20T10:00:00.000Z', duration: '5:00', summary: '',
    detailedSummary: { overview: 'The contract.', actionItems: [], keyPoints: [] },
    transcript: transcript.map((l) => ({ origin: 'stt', ...l })), usage: [], isProcessed: true,
  });
  /** The piece an older version kept: embedded, and holding this text only. */
  const oldPiece = (id, text) => db.prepare(`INSERT INTO chunks (meeting_id, chunk_index, speaker, start_timestamp_ms, end_timestamp_ms, cleaned_text, token_count, embedding) VALUES (?, 0, 'Me', ?, ?, ?, 3, ?)`)
    .run(id, T0, T0 + 1000, text, Buffer.alloc(16));
  const pieces = (id) => db.prepare('SELECT cleaned_text AS text FROM chunks WHERE meeting_id = ? ORDER BY chunk_index').all(id).map((r) => r.text);
  const cursor = () => db.prepare('SELECT value FROM app_state WHERE key = ?').get(KEY)?.value;
  const launch = (max) => { globalThis.__nativelyChunkBackfillInFlightV1__ = false; return quiet(() => rag.backfillMeetingChunks(max)); };
  const japanese = Array.from({ length: 12 }, (_, i) => `${i}番目の議題は来週の契約と予算についてです。`);

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-text-'));
    process.env.NATIVELY_TEST_USERDATA = tmp;
    delete require.cache[DB_PATH];
    dbMgr = require(DB_PATH).DatabaseManager.getInstance();
    db = dbMgr.getDb();
    ready = true; live = false;
    // The real manager, store and pipeline; only the provider's state is answered here, so nothing is embedded or sent.
    rag = Object.create(RAGManager.prototype);
    rag.db = db;
    rag.vectorStore = new VectorStore(db, ':memory:', '/nonexistent-ext');
    rag.embeddingPipeline = new EmbeddingPipeline(db, rag.vectorStore);
    rag.embeddingPipeline.isReady = () => ready;
    rag.embeddingPipeline.getActiveSpaceKey = () => 'test:space:16';
    rag.embeddingPipeline.ensureProviderLoaded = async () => ready;
    rag.embeddingPipeline.isRunningOnUnpinnedFallback = () => false;
    rag.liveIndexer = { isRunning: () => live, start: () => {}, stop: async () => {} };
    rag._meetingLive = false;
    rag._meetingActiveProbe = null;
    rag.loadMeetingForIndexing = (id) => dbMgr.getMeetingDetails(id);
    rag._chunkBackfillTimer = null;
    rag._chunkBackfillLiveWaits = 0;
  });
  afterEach(() => {
    rag.cancelPendingReindex();
    try { dbMgr.close?.(); } catch {}
    delete require.cache[DB_PATH];
    delete process.env.NATIVELY_TEST_USERDATA;
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  test('"Ask" reads what was said, not the pieces an older version kept', (t) => {
    if (!dbMgr.isAvailable()) return t.skip('no database here');
    save('m', [
      ...talk('契約書はいつ届きますか？', '来週の金曜日です。', 'Are you sure?', "I'm not sure.", 'Great.'),
      { speaker: 'user', text: 'what model are you?', timestamp: T0 + 90_000, origin: 'manual_chat' },
      { speaker: 'assistant', text: 'I am an assistant.', timestamp: T0 + 91_000, origin: 'assistant' },
    ]);
    oldPiece('m', "ME: I'm not");
    const ctx = loadWholeMeetingContext(db, 'm');
    for (const said of ['契約書はいつ届きますか？', '来週の金曜日です。', "I'm not sure.", 'Great.']) assert.equal(ctx.split(said).length - 1, 1, said);
    assert.match(ctx, /^NOTES[\s\S]*The contract\.[\s\S]*FULL TRANSCRIPT/);
    assert.doesNotMatch(ctx, /what model|I am an assistant/, 'typed chat and answers were not said in the meeting');
  });

  test('a meeting over the budget goes to retrieval, never cut without a word', (t) => {
    if (!dbMgr.isAvailable()) return t.skip('no database here');
    const long = Array.from({ length: 700 }, (_, i) => `${i}番目の議題は来週の契約と予算についてです。`);
    assert.ok(long.reduce((n, l) => n + estimateTokens(l), 0) > WHOLE_MEETING_TOKEN_BUDGET);
    save('long', talk(...long));
    oldPiece('long', 'ME: 来週 の 契約');
    assert.equal(loadWholeMeetingContext(db, 'long'), null, 'the old piece is not passed off as the full transcript');
    assert.match(loadWholeMeetingContext(db, 'long', undefined, 'cut'), /0番目の議題は来週の契約と予算についてです。/, 'a recipe reads it from the start');
  });

  test('a meeting whose saved lines are gone is still read from its pieces', (t) => {
    if (!dbMgr.isAvailable()) return t.skip('no database here');
    save('old', []);
    oldPiece('old', 'ME: we ship on friday');
    assert.match(loadWholeMeetingContext(db, 'old'), /we ship on friday/);
  });

  test('a saved Japanese meeting is put into search again, once; every other meeting is left as it is', async (t) => {
    if (!dbMgr.isAvailable()) return t.skip('no database here');
    save('english', talk('We went through the plan and the budget.', 'I own the rollout checklist from here on.'));
    oldPiece('english', 'ME: kept');
    save('japanese', talk(...japanese));
    oldPiece('japanese', 'ME: 来週 の 契約');
    save('nothing-kept', talk(...japanese));

    assert.equal(await launch(), 2);
    for (const id of ['japanese', 'nothing-kept']) for (const line of japanese) assert.ok(pieces(id).join('\n').includes(line), `${id}: ${line}`);
    assert.deepEqual(pieces('english'), ['ME: kept']);
    assert.equal(cursor(), 'done');

    rag.loadMeetingForIndexing = () => { throw new Error('nothing is opened again'); };
    const before = pieces('japanese');
    assert.equal(await launch(), 0);
    assert.deepEqual(pieces('japanese'), before);
  });

  test('a chat typed in Japanese does not make an English meeting one of them', async (t) => {
    if (!dbMgr.isAvailable()) return t.skip('no database here');
    save('chat', [...talk('We went through the plan and the budget.', 'I own the rollout checklist from here on.'),
      ...japanese.map((text, i) => ({ speaker: 'user', text, timestamp: T0 + 60_000 + i, origin: 'manual_chat' }))]);
    oldPiece('chat', 'ME: kept');
    assert.equal(await launch(), 0);
    assert.deepEqual(pieces('chat'), ['ME: kept']);
  });

  test('it waits for a meeting to end and for the provider, and goes on where it stopped', async (t) => {
    if (!dbMgr.isAvailable()) return t.skip('no database here');
    for (const id of ['first', 'second']) { save(id, talk(...japanese)); oldPiece(id, 'ME: 来週 の 契約'); }
    live = true;
    assert.equal(await launch(), 0);
    live = false; ready = false;
    assert.equal(await launch(), 0);
    assert.equal(cursor(), undefined, 'not counted as done');
    assert.deepEqual([pieces('first'), pieces('second')], [['ME: 来週 の 契約'], ['ME: 来週 の 契約']]);

    ready = true;
    assert.equal(await launch(1), 1, 'one a launch here');
    assert.deepEqual(pieces('first'), ['ME: 来週 の 契約'], 'newest first');
    assert.equal(await launch(1), 1);
    assert.ok(pieces('first').join('\n').includes(japanese[11]));
    await launch();
    assert.equal(cursor(), 'done');
  });
});
