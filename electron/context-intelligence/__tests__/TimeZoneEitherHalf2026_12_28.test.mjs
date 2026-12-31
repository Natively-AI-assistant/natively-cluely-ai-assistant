// "6:15" across places, with neither morning nor evening said: the note gives both. Since 25 December a written hour
// from 1 to 6 is read as the afternoon (windowCheck.ts), right for an appointment and 12 hours off for a morning flight,
// and the note stated it as worked out. Before that it was the night for all, 12 hours off for a call at 3:30.
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/TimeZoneEitherHalf2026_12_28.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { timeZoneNote } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/timeZoneCheck.js')).href);
const now = new Date(2027, 0, 11, 10, 0, 0);
const note = (question) => timeZoneNote({ question, heard: true, material: '', now });

test('a flight at 6:15 and a stand-up at 5:30 are given for the morning and for the evening', () => {
  const flight = note('The flight leaves New York at 6:15 tomorrow. What time is that in London?');
  assert.match(flight, /06:15 in New York is 11:15 in London/);
  assert.match(flight, /if the afternoon or evening is meant, 18:15 in New York is 23:15 in London/);
  assert.match(flight, /London is 5 hours ahead of New York/);
  assert.match(note('Our stand-up is at 5:30 in Berlin. What time is that in New York?'), /05:30 in Berlin is 23:30 in New York on Sunday 10 January 2027; if the afternoon or evening is meant, .*17:30 in Berlin is 11:30 in New York/);
  assert.match(note('The train leaves Paris at 2:10 tomorrow, what time is that in New York?'), /02:10 in Paris is 20:10 in New York on Monday 11 January 2027; if the afternoon or evening is meant, .*14:10 in Paris is 08:10 in New York/);
});

test('one reading where the half is said, written or plain', () => {
  const one = (question, says) => { const n = note(question); assert.match(n, says, question); assert.doesNotMatch(n, /is meant/, question); };
  one('The flight leaves New York at 6:15 in the morning. What time is that in London?', /06:15 in New York is 11:15 in London/);
  one('The early flight leaves New York at 6:15. What time is that in London?', /06:15 in New York is 11:15 in London/);
  one('The flight leaves New York at 06:15. What time is that in London?', /06:15 in New York is 11:15 in London/);
  one('The flight leaves New York at 6:15 pm. What time is that in London?', /18:15 in New York is 23:15 in London/);
  one('The flight leaves New York at 18:15. What time is that in London?', /18:15 in New York is 23:15 in London/);
  one('Dinner is at 6:15 in New York. What time is that in London?', /18:15 in New York is 23:15 in London/);
  one('Our call is at 3:30 in New York. What time is that in London?', /15:30 in New York is 20:30 in London/);
  one('Our call is at 9:30 in New York. What time is that in London?', /09:30 in New York is 14:30 in London/);
});
