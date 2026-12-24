// The optional memory server (Hindsight) went on answering from meetings the user had deleted
// (2026-12-25): a meeting's summary was sent there without a document id of its own, and nothing told
// the server about a delete.
//
// The meeting is a document now and is deleted with it, at once or when the server is next there. What
// is still on the server from a deleted meeting (it was off, or the summary was sent before) is not used.
//
// The real save, the real manager and the real client package, bundled from source in one piece as in the
// app. Only the server is a stand-in, behind fetch: no socket, no network. No platform branch in this code.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-server-'));
Object.assign(process.env, {
  NATIVELY_TEST_USERDATA: userData, NATIVELY_MEETING_MODE_AUTODETECT: 'false', NATIVELY_SPEAKER_NAME_SUGGESTIONS: 'off',
  NATIVELY_HINDSIGHT_MEMORY: '1', NATIVELY_HINDSIGHT_POST_MEETING_RETAIN: '1', HINDSIGHT_BASE_URL: 'http://memory.test',
});
delete globalThis.__nativelySettingsManagerV1__;
delete globalThis.__nativelyHindsightManagerV1__;
const electron = {
  app: { isReady: () => true, getPath: () => userData, getAppPath: () => ROOT, getVersion: () => '0.0.0-test', isPackaged: false, on() {}, once() {} },
  BrowserWindow: { getAllWindows: () => [] }, safeStorage: { isEncryptionAvailable: () => false }, ipcMain: { handle() {}, on() {} }, shell: {},
  Notification: class { static isSupported() { return false; } on() {} show() {} },
};

const { DatabaseManager, MeetingPersistence, HindsightManager, LongTermMemoryService, observeMeetingDeletes } = await (async () => {
  const out = await build({
    stdin: {
      contents: `
        export { DatabaseManager } from './db/DatabaseManager';
        export { observeMeetingDeletes } from './db/meetingDeleteObservers';
        export { MeetingPersistence } from './MeetingPersistence';
        export { HindsightManager } from './services/HindsightManager';
        export { LongTermMemoryService } from './intelligence/memory/LongTermMemoryService';`,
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

// ── The server: what the client package documents ────────────────────────────
const server = { up: true, documents: new Map(), writing: [], calls: [] };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** Whatever was sent is extracted in the background: it can be recalled after this. */
const written = () => { for (const d of server.writing.splice(0)) server.documents.set(d.id, d); };
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const { pathname } = new URL(req.url);
  assert.equal(new URL(req.url).host, 'memory.test');
  if (!server.up) throw new TypeError('fetch failed');
  if (pathname === '/health') return json(200, { status: 'healthy' });
  const [, bank, rest] = /^\/v1\/default\/banks\/([^/]+)\/(.+)$/.exec(pathname);
  assert.match(bank, /^user_local/);
  server.calls.push(`${req.method} ${rest}`);
  if (rest === 'memories/recall') {
    const { tags } = await req.json();
    const results = [...server.documents.values()].filter((d) => tags.every((t) => d.tags.includes(t)));
    return json(200, { results: results.map((d) => ({ id: `fact-${d.id}`, text: d.content, type: 'experience', tags: d.tags, document_id: d.id })) });
  }
  if (rest === 'memories') {
    const { items } = await req.json();
    for (const i of items) server.writing.push({ id: i.document_id ?? crypto.randomUUID(), content: i.content, tags: i.tags });
    return json(200, { success: true, bank_id: bank, items_count: items.length, async: true });
  }
  const id = decodeURIComponent(rest.replace('documents/', ''));
  if (!server.documents.has(id)) return json(404, { detail: 'Document not found' });
  if (req.method === 'DELETE') server.documents.delete(id);
  return json(200, { success: true, message: 'ok', document_id: id, memory_units_deleted: 1 });
};

// ── The app ──────────────────────────────────────────────────────────────────
const db = () => DatabaseManager.getInstance();
const memory = () => HindsightManager.getInstance();
const settled = () => new Promise((r) => setTimeout(r, 20));
const ask = async () => {
  const ltm = LongTermMemoryService.fromFlags({ hindsight: memory().getHindsightConfig() });
  return (await ltm.recallRelevantMemory('severance', { userId: memory().localUserId() })).map((m) => m.text);
};
const rows = () => db().getDb().prepare("SELECT key, value FROM app_state WHERE key LIKE 'hindsight.meeting:%'").all();

const chunkReply = JSON.stringify({
  brief: 'Severance of 4 months agreed.', topics: ['exit'], decisions: [{ text: 'Severance of 4 months' }],
  actionItems: [], openQuestions: [], risks: [], people: [], modeSpecificFindings: {},
});
/** A meeting, stopped, with its notes written. */
async function meeting() {
  const start = Date.now() - 600_000;
  let lines = Array.from({ length: 15 }, (_, i) => ({ speaker: i % 2 ? 'interviewer' : 'user', text: `Point ${i}: we agreed on a severance of four months for the two leads of the team`, timestamp: start + 5000 * (i + 1), origin: 'stt', final: true }));
  const session = {
    flushInterimTranscript() {}, getSessionStartTime: () => start, markMeetingStart() {}, getMeetingMetadata: () => null,
    getPersistableTranscript: () => lines, getPersistableUsage: () => [], getFullSessionContext: () => '', reset() { lines = []; },
  };
  const llm = new Proxy({}, { get: (_o, k) => (k !== 'generateMeetingSummary' ? async () => '' : async (prompt) => (/ONE chronological/.test(String(prompt)) ? chunkReply : '{}')) });
  const mp = new MeetingPersistence(session, llm);
  const id = mp.beginLiveMeeting(start, {});
  await mp.stopMeeting();
  for (let i = 0; i < 1500 && mp.processing.size > 0; i += 1) await new Promise((r) => setTimeout(r, 5));
  await settled();
  return id;
}

before(() => {
  for (const level of ['log', 'warn', 'error']) console[level] = () => {};
  // As main.ts wires it (pinned below).
  observeMeetingDeletes((target) => ({ commit: () => memory().meetingsDeleted(target), abort: () => {} }));
});
beforeEach(async () => {
  db().getDb().exec("DELETE FROM meetings; DELETE FROM app_state WHERE key LIKE 'hindsight.%'");
  Object.assign(server, { up: true, documents: new Map(), writing: [], calls: [] });
  await memory().healthCheck();
});
after(() => { globalThis.fetch = realFetch; db().close(); fs.rmSync(userData, { recursive: true, force: true }); });

test('a deleted meeting is deleted from the memory server; the others stay', async () => {
  const [deleted, kept] = [await meeting(), await meeting()];
  written();
  assert.deepEqual([...server.documents.keys()], [`meeting-${deleted}`, `meeting-${kept}`], 'one document for each');
  assert.equal((await ask()).length, 2);

  assert.equal(db().deleteMeeting(deleted), true);
  await settled();
  assert.deepEqual([...server.documents.keys()], [`meeting-${kept}`]);
  assert.equal((await ask()).length, 1);
  assert.deepEqual(rows().map((r) => r.key), [`hindsight.meeting:${kept}`]);
});

test('a server that is off neither holds up nor fails the delete, and is told when it is back', async () => {
  const id = await meeting();
  written();
  server.up = false;
  const t0 = performance.now();
  assert.equal(db().deleteMeeting(id), true);
  assert.ok(performance.now() - t0 < 200, 'nothing is waited for');
  await settled();
  assert.equal(server.documents.size, 1, 'the server could not hear of it');

  server.up = true;
  await memory().healthCheck();
  assert.deepEqual(await ask(), [], 'not used even before the server has deleted it');
  await settled();
  assert.equal(server.documents.size, 0);
  assert.deepEqual(rows(), []);
});

test('deleted while the server is still writing it: asked again, and given up after ten minutes', async () => {
  const id = await meeting();
  assert.equal(db().deleteMeeting(id), true);
  await settled();
  assert.equal(rows().length, 1, 'not there yet is not the same as deleted');
  written();
  await memory().healthCheck();
  await settled();
  assert.equal(server.documents.size, 0);
  assert.deepEqual(rows(), []);

  const never = await meeting();
  server.writing = [];
  db().deleteMeeting(never);
  await settled();
  db().getDb().prepare("UPDATE app_state SET value = ? WHERE key = ?").run(String(Date.now() - 11 * 60_000), `hindsight.meeting:${never}`);
  await memory().healthCheck();
  await settled();
  assert.deepEqual(rows(), []);
});

test('a summary sent before this version (no document id of its own) is not used once its meeting is deleted', async () => {
  const id = await meeting();
  server.documents.set('from-an-older-version', { ...server.writing[0], id: 'from-an-older-version' });
  server.writing = [];
  assert.equal((await ask()).length, 1);
  db().deleteMeeting(id);
  assert.deepEqual(await ask(), []);
});

test('clearing all data deletes every meeting there; a delete that did not happen deletes nothing', async () => {
  const id = await meeting();
  await meeting();
  written();
  db().getDb().exec(`CREATE TRIGGER keep BEFORE DELETE ON meetings BEGIN SELECT RAISE(ABORT, 'no'); END`);
  assert.equal(db().deleteMeeting(id), false);
  db().getDb().exec('DROP TRIGGER keep');
  await settled();
  assert.equal(server.documents.size, 2);

  assert.equal(db().clearAllData(), true);
  await settled();
  assert.equal(server.documents.size, 0);
});

test('a meeting that was never sent costs no call, and with memory off the server is left alone', async () => {
  const plain = { title: 't', date: new Date().toISOString(), duration: '1:00', summary: '', detailedSummary: { actionItems: [], keyPoints: [] }, transcript: [], usage: [] };
  db().saveMeeting({ id: 'never-sent', ...plain }, Date.now(), 60_000);
  db().deleteMeeting('never-sent');
  await settled();
  assert.deepEqual(server.calls, []);

  const id = await meeting();
  written();
  server.calls = [];
  process.env.NATIVELY_HINDSIGHT_MEMORY = '0';
  try {
    assert.equal(db().deleteMeeting(id), true);
    await settled();
    assert.deepEqual(server.calls, []);
  } finally { process.env.NATIVELY_HINDSIGHT_MEMORY = '1'; }
  await memory().healthCheck();
  await settled();
  assert.equal(server.documents.size, 0, 'sent once memory is on again');
});

test('main.ts tells the memory server about every delete', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8'),
    /observeMeetingDeletes\(\(target\) => \(\{\s*commit: \(\) => require\('\.\/services\/HindsightManager'\)\.HindsightManager\.getInstance\(\)\.meetingsDeleted\(target\),/);
});
