// "Can we do the operation on Tuesday the twenty fourth?" (2026-12-20). With the weekday note in place both
// recordings answered "Tuesday the 24th isn't a surgery day": the weekday was never corrected. The note now asks for
// the answer to open with it (24 of 24 replays, against 17 of 24). NATIVELY_STATED_WEEKDAY_OPEN=0 turns it off.
// Text only: the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { statedWeekdayNote } = require(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/statedWeekday.js'));
const NOW = new Date(2027, 2, 11, 10);
const Q = 'Fine. Can we do the operation on Tuesday the twenty fourth?';

test('the note asks for the correction first', () => {
  assert.equal(statedWeekdayNote({ question: Q, heard: true, now: NOW }), '\n(Checked for you: 24 March 2027 is a Wednesday, not a Tuesday. The answer opens by saying so.)');
});
test('switched off: as before', () => {
  process.env.NATIVELY_STATED_WEEKDAY_OPEN = '0';
  try { assert.equal(statedWeekdayNote({ question: Q, heard: true, now: NOW }), '\n(Checked for you: 24 March 2027 is a Wednesday, not a Tuesday.)'); } finally { delete process.env.NATIVELY_STATED_WEEKDAY_OPEN; }
});
