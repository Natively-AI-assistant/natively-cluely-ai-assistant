// The AI found no task in a meeting, and the meeting page showed none. The shared copy did: "Me: be
// honest with you, the old system was slow" (2026-12-25). An empty list was filled up from the
// wording of the transcript ("I will…", "that should…"), and PDF, share link, Slack, Notion, "Brief
// me" and "Last time" read that list. Notes saved before the repair still hold it.
//
// Run under Electron's Node (better-sqlite3).
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { removeProfile } from '../../../db/__tests__/_closeDatabases.mjs';

const require = createRequire(import.meta.url);
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../dist-electron/electron');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-'));
Object.assign(process.env, { NATIVELY_TEST_USERDATA: tmp, NATIVELY_MEETING_MODE_AUTODETECT: 'false' });
const ep = require.resolve('electron');
require.cache[ep] = { id: ep, filename: ep, loaded: true, exports: {
  app: { getPath: () => tmp, getLocale: () => 'en-US', isPackaged: false, isReady: () => true, getVersion: () => '0.0.0', on() {}, once() {}, whenReady: () => Promise.resolve() },
  BrowserWindow: { getAllWindows: () => [] }, safeStorage: { isEncryptionAvailable: () => false }, ipcMain: { handle() {}, on() {} }, shell: {}, powerMonitor: { on() {} }, net: {},
} };
for (const k of ['log', 'warn', 'info', 'error']) console[k] = () => {};
const { MeetingPersistence } = require(path.join(dist, 'MeetingPersistence.js'));
const { DatabaseManager } = require(path.join(dist, 'db/DatabaseManager.js'));
const { buildNotesDocument } = require(path.join(dist, 'services/outputs/notesDocument.js'));
const { readActions, parseDeadline } = require(path.join(dist, 'services/assist/assistNotes.js'));
const { readPreviousNotes } = require(path.join(dist, 'services/meeting/recurringMeetings.js'));
after(() => { removeProfile(tmp); setTimeout(() => process.exit(process.exitCode ?? 0), 100); });

const TALK = [
  ['interviewer', 'Thanks for joining. Tell me about your last project.'],
  ['user', 'I will be honest with you, the old system was slow and nobody liked it.'],
  ['interviewer', 'You will see a lot of that here too.'],
  ['user', 'We rebuilt the billing service and the load time went from nine seconds to two.'],
  ['interviewer', 'That should be fine for a team of our size.'],
  ['user', 'I should have started with the tests.'],
];
/** The saved notes of that talk, with a stand-in AI that names `tasks`. */
async function save(tasks) {
  const start = Date.now() - 600_000;
  let lines = TALK.map(([speaker, text], i) => ({ speaker, text, timestamp: start + 1000 * (i + 1), origin: 'stt', final: true })), at = start;
  const helper = new Proxy({ generateMeetingSummary: async (system) => JSON.stringify(/ONE chronological transcript chunk/.test(system)
    ? { chunkIndex: 0, timeRange: { startMs: 0, endMs: 1 }, brief: 'The candidate described a billing rebuild.', topics: ['billing'], decisions: [], actionItems: tasks, openQuestions: [], risks: [], people: [], importantQuotes: [], modeSpecificFindings: {} }
    : { overview: 'The candidate described a billing rebuild.', keyPoints: ['Billing rebuilt'], actionItems: tasks.map((t) => t.text) }) }, { get: (o, k) => (k in o ? o[k] : async () => '') });
  const session = { flushInterimTranscript() {}, getSessionStartTime: () => at, markMeetingStart: (v) => { at = v; }, getMeetingMetadata: () => ({ title: 'Interview' }), getPersistableTranscript: () => lines, getPersistableUsage: () => [], getFullSessionContext: () => '', reset() { lines = []; } };
  const persistence = new MeetingPersistence(session, helper);
  const id = persistence.beginLiveMeeting(start, { surface: 'overlay' });
  await persistence.stopMeeting();
  for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => { setTimeout(r, 40); })) {
    const meeting = DatabaseManager.getInstance().getMeetingDetails(id);
    if (meeting?.isProcessed) return meeting;
  }
  throw new Error('the notes were not written');
}
const texts = (list) => list.map((a) => a.text);
const everywhere = (meeting) => ({
  shared: texts(buildNotesDocument({ ...meeting, transcript: [] }).actionItems),
  brief: texts(readActions(meeting.detailedSummary)),
  lastTime: texts(readPreviousNotes(meeting.detailedSummary).openActions),
});

describe('tasks of a meeting', () => {
  test('none found: none shared, owed or recalled', async () => {
    const meeting = await save([]);
    assert.equal(meeting.detailedSummary.schemaVersion, 3);
    assert.deepEqual(meeting.detailedSummary.actionItemsV3, []);
    assert.deepEqual(meeting.detailedSummary.actionItemsStructured, []);
    assert.deepEqual(everywhere(meeting), { shared: [], brief: [], lastTime: [] });
  });
  test('found ones are in all of them', async () => {
    const meeting = await save([{ text: 'Send the test plan', owner: 'Me', deadline: 'Friday' }]);
    const task = meeting.detailedSummary.actionItemsV3.map((a) => a.text);
    assert.equal(task.length, 1);
    assert.deepEqual(everywhere(meeting), { shared: task, brief: task, lastTime: task });
  });
  test('notes that 3.3.3 saved with guessed tasks show none either', () => {
    const detailedSummary = { schemaVersion: 3, overview: 'A talk.', actionItemsV3: [], actionItems: [], actionItemsStructured: [{ id: 'a', text: 'be honest with you', owner: 'Me' }] };
    assert.deepEqual(everywhere({ id: 'm', title: 'Interview', date: new Date().toISOString(), duration: '10:00', summary: '', detailedSummary }), { shared: [], brief: [], lastTime: [] });
  });
  test('older notes without the new list keep their tasks', () => {
    const old = { actionItems: ['Call the bank'], actionItemsStructured: [{ text: 'Email Rob', owner: 'Me' }] };
    assert.deepEqual(texts(readActions(old)), ['Email Rob']);
    assert.deepEqual(texts(readPreviousNotes(old).openActions), ['Email Rob']);
    assert.deepEqual(texts(readActions({ actionItems: ['Call the bank'] })), ['Call the bank']);
  });
});

test('"EOD Friday" is Friday, not the evening of the meeting', () => {
  const monday = Date.UTC(2026, 11, 14, 10);
  const day = (text) => { const ms = parseDeadline(text, monday, 'UTC'); return ms === null ? null : new Date(ms).toISOString().slice(0, 10); };
  for (const [text, want] of [
    ['EOD Friday', '2026-12-18'], ['by end of day Thursday', '2026-12-17'], ['EOD tomorrow', '2026-12-15'], ['end of day Dec 20', '2026-12-20'],
    ['EOD', '2026-12-14'], ['by end of day', '2026-12-14'], ['today', '2026-12-14'], ['tonight', '2026-12-14'], ['end of week', '2026-12-18'], ['soon', null],
  ]) assert.equal(day(text), want, text);
});
