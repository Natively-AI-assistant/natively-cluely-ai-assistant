// "Search past meetings" missed lines in Russian, Greek or accented Latin whenever the word
// was capitalised in the transcript (2026-12-24): SQLite's LIKE ignores case for a-z only,
// and the search terms are lower case, so "договор" never found "Договор подписан".
// Needs Electron's Node ABI for better-sqlite3 (see SearchPastMeetingsTranscript2026_09_25).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

let Database = null;
try { Database = createRequire(import.meta.url)('better-sqlite3'); new Database(':memory:').close(); } catch { Database = null; }

test('a word is found whatever its case, in every script', { skip: Database ? false : 'better-sqlite3 needs the Electron ABI' }, async () => {
  const { DatabaseManager } = await import('../../../dist-electron/electron/db/DatabaseManager.js');
  const db = new Database(':memory:');
  db.exec('CREATE TABLE transcripts (id INTEGER PRIMARY KEY, meeting_id TEXT, speaker TEXT, content TEXT, timestamp_ms INTEGER)');
  const ins = db.prepare('INSERT INTO transcripts (meeting_id, speaker, content, timestamp_ms) VALUES (?, ?, ?, ?)');
  ins.run('start', 'user', 'Договор подписан', 1000);
  ins.run('inside', 'user', 'они прислали договор вчера', 2000);
  ins.run('upper', 'user', 'это ДОГОВОР', 3000);
  ins.run('name', 'user', 'Иван Петров из Санкт-Петербурга', 4000);
  ins.run('name', 'user', 'Иван и другой Петров', 3500);
  ins.run('french', 'user', 'Élodie signe demain', 5000);
  ins.run('chinese', 'user', '安娜把合同发给客户', 6000);
  ins.run('percent', 'user', 'Скидка 50% до пятницы', 7000);
  const search = (terms, phrase) => DatabaseManager.prototype.searchTranscriptLines.call({ db }, terms, 100, phrase);
  const meetings = (...args) => search(...args).map((r) => r.meetingId).sort();

  assert.deepEqual(meetings(['договор']), ['inside', 'start', 'upper']);
  assert.deepEqual(meetings(['санкт-петербурга']), ['name']);
  assert.deepEqual(meetings(['élodie']), ['french']);
  assert.deepEqual(meetings(['合同']), ['chinese']);
  assert.deepEqual(meetings(['скидка', '50%']), ['percent'], 'wildcards stay escaped, a line counts once');
  assert.equal(search(['иван', 'петров'], 'иван петров')[0].timestampMs, 4000, 'the words as typed come before the earlier line that only has both');
  db.close();
});
