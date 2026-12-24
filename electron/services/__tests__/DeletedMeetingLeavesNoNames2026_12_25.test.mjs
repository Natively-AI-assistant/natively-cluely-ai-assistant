// What the app made out of a meeting and kept after the meeting was deleted (2026-12-25):
//
//   - The names, addresses and companies of who it was with stayed in the database until another
//     meeting was saved. They go with the last meeting that had them.
//   - The talking points the model had written from its notes for a coming call stayed for good,
//     also after "Clear all data".
//
// And one model call for each saved meeting went to the People page's suggestions, a page no released
// version has. The meeting is still filed by the folder rules, which that call came after.
//
// The real save, database and handlers, bundled from source in one piece as in the app. No platform branch.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-names-'));
Object.assign(process.env, { NATIVELY_TEST_USERDATA: userData, NATIVELY_MEETING_MODE_AUTODETECT: 'false', NATIVELY_SPEAKER_NAME_SUGGESTIONS: 'off' });
const electron = {
  app: { isReady: () => true, getPath: () => userData, getAppPath: () => ROOT, getVersion: () => '0.0.0-test', isPackaged: false, on() {}, once() {} },
  BrowserWindow: { getAllWindows: () => [] }, safeStorage: { isEncryptionAvailable: () => false }, ipcMain: { handle() {}, on() {} }, shell: {},
  Notification: class { static isSupported() { return false; } on() {} show() {} },
};

const { DatabaseManager, MeetingPersistence, organiseStore, registerOrganiseIpc, registerAssistIpc, configureAssistService, PERSON_FACTS_PROMPT } = await (async () => {
  const out = await build({
    stdin: {
      contents: `
        export { DatabaseManager } from './db/DatabaseManager';
        export { MeetingPersistence } from './MeetingPersistence';
        export { organiseStore } from './services/organise/organiseService';
        export { registerOrganiseIpc } from './services/organise/organiseIpc';
        export { registerAssistIpc } from './services/assist/assistIpc';
        export { configureAssistService } from './services/assist/AssistService';
        export { PERSON_FACTS_PROMPT } from './services/organise/personFacts';`,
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

const db = () => DatabaseManager.getInstance();
const all = (sql) => db().getDb().prepare(sql).all();
const jane = { email: 'jane@client.example', name: 'Jane Example' };
const sam = { email: 'sam@other.example', name: 'Sam Other' };
const DAY = 86_400_000;

const chunkReply = JSON.stringify({ brief: 'The launch moves.', topics: ['launch'], decisions: [{ text: 'Move the launch' }], actionItems: [], openQuestions: [], risks: [], people: [], modeSpecificFindings: {} });
/** A meeting with these people on its invite, stopped, with its notes written. */
async function meeting(id, attendees) {
  const start = Date.now() - 600_000;
  let lines = Array.from({ length: 15 }, (_, i) => ({ speaker: i % 2 ? 'interviewer' : 'user', text: `Point ${i}: I lead the sales team here and we agreed to move the launch to the eighteenth`, timestamp: start + 5000 * (i + 1), origin: 'stt', final: true }));
  const event = { id: `event-${id}`, title: `Call ${id}`, attendees };
  const session = {
    flushInterimTranscript() {}, getSessionStartTime: () => start, markMeetingStart() {}, getMeetingMetadata: () => ({ title: event.title, calendarEventId: event.id, calendarEvent: event, source: 'calendar' }),
    getPersistableTranscript: () => lines, getPersistableUsage: () => [], getFullSessionContext: () => '', reset() { lines = []; },
  };
  const asked = [];
  const llm = new Proxy({}, { get: (_o, k) => (k !== 'generateMeetingSummary' ? async () => '' : async (...args) => {
    asked.push(args.join('\n'));
    return /ONE chronological/.test(String(args[0])) ? chunkReply : '{}';
  }) });
  const mp = new MeetingPersistence(session, llm);
  const meetingId = mp.beginLiveMeeting(start, {});
  await mp.stopMeeting();
  for (let i = 0; i < 1500 && mp.processing.size > 0; i += 1) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 30)); // what follows a save without being waited for
  return { id: meetingId, asked };
}

const handlers = new Map();
before(() => {
  for (const level of ['log', 'warn', 'error']) console[level] = () => {};
  const handle = (channel, fn) => handlers.set(channel, fn);
  registerOrganiseIpc({}, handle);
  registerAssistIpc(handle, { getSetting: () => undefined, setSetting: () => true, sender: () => ({ name: null, email: null, google: false }), openExternal: async () => {} });
  configureAssistService({
    loadMeetings: (since) => db().getMeetingsWithNotesSince(since, 400), kvGet: (k) => db().getAppState(k), kvSet: (k, v) => db().setAppState(k, v),
    identity: () => ({ names: ['Me'], emails: ['me@own.example'] }), setting: () => undefined, meetingActive: () => false, modelAllowed: () => true,
    generateTalkingPoints: async (_system, notes) => [`Ask about: ${/they owe: (.+)/.exec(notes)?.[1]}`], broadcast: () => {},
  });
});
beforeEach(() => { db().clearAllData(); db().deleteAppState('assist.briefCache'); });
after(() => { db().close(); fs.rmSync(userData, { recursive: true, force: true }); });

test('a saved meeting costs no model call for the People page, and the folder rules still file it', async () => {
  const folder = organiseStore().createFolder('Client');
  organiseStore().setFolderRules(folder.id, [{ kind: 'attendee', value: 'client.example' }]);
  const { id, asked } = await meeting('a', [jane]);
  assert.ok(asked.length > 0, 'the notes were asked for');
  assert.equal(asked.filter((a) => a.includes(PERSON_FACTS_PROMPT)).length, 0);
  assert.deepEqual(organiseStore().foldersOfMeeting(id), [folder.id]);
  assert.deepEqual(organiseStore().listPeople().map((p) => p.name), ['Jane Example']);
});

test('who a deleted meeting was with goes with it; people of another meeting, or with the user\'s own notes, stay', async () => {
  const first = await meeting('a', [jane, sam]);
  const second = await meeting('b', [sam]);
  organiseStore().updateCompany('client.example', { description: 'What a directory said about Client.', descriptionSource: 'clearbit' });
  organiseStore().updateCompany('other.example', { description: 'What a directory said about Other.', descriptionSource: 'clearbit' });

  assert.equal(db().deleteMeeting(first.id), true);
  assert.deepEqual(all('SELECT name, email FROM people'), [sam]);
  assert.deepEqual(all('SELECT domain FROM companies'), [{ domain: 'other.example' }]);

  const [person] = organiseStore().listPeople();
  organiseStore().updatePerson(person.id, { notes: 'Prefers mornings.' });
  assert.equal(db().deleteMeeting(second.id), true);
  assert.deepEqual(all('SELECT name FROM people'), [{ name: 'Sam Other' }], 'the user wrote about them');
});

test('talking points written from a deleted meeting go with it, the others stay; clearing all data takes them all', async () => {
  const saved = (id, who, task) => db().saveMeeting({
    id, title: `Call ${id}`, date: new Date(Date.now() - DAY).toISOString(), duration: '10:00', summary: '', transcript: [], usage: [], source: 'calendar', isProcessed: true,
    detailedSummary: { overview: 'x', actionItemsV3: [{ text: task, owner: who.name, status: 'open' }], actionItems: [], keyPoints: [] }, calendarEventId: `event-${id}`, calendarEvent: { id: `event-${id}`, title: `Call ${id}`, attendees: [who] },
  }, Date.now() - DAY, 600_000);
  const brief = async (id, who) => (await handlers.get('assist:get-meeting-brief')({}, { id, title: 'Next call', startTime: new Date(Date.now() + 3_600_000).toISOString(), attendees: [who] })).brief;
  const kept = () => db().getAppState('assist.briefCache') ?? '';

  saved('exit', jane, 'Send the severance letter');
  saved('plan', sam, 'Share the plan');
  assert.deepEqual((await brief('next-jane', jane)).talkingPoints, ['Ask about: Send the severance letter']);
  await brief('next-sam', sam);
  db().deleteMeeting('exit');
  assert.doesNotMatch(kept(), /severance/);
  assert.match(kept(), /Share the plan/, 'not asked for again');

  // Written before the meetings were noted with them: gone at the first delete.
  db().setAppState('assist.briefCache', JSON.stringify({ old: { hash: 'h', points: ['Ask about the severance'], at: 1 } }));
  await brief('next-sam', sam);
  db().getDb().prepare("INSERT INTO meetings (id, title) VALUES ('live-meeting-current', 'x')").run();
  db().deleteMeeting('live-meeting-current');
  assert.deepEqual(Object.keys(JSON.parse(kept())), ['next-sam']);

  db().clearAllData();
  assert.equal(kept(), '{}');
});
