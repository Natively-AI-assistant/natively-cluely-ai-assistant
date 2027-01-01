// Two places named in the question are the two asked about, even when the documents mention a third zone.
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/TimeZoneQuestionPlaces2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { timeZoneNote } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/timeZoneCheck.js')).href);
const now = new Date(2027, 2, 11, 10, 0, 0);
const MATERIAL = 'Résumé: I live in Nice. I am deciding whether to relocate to San José or work remotely from Quito.';
const Q = 'Our stand-up is at nine in San José. What time is that for you in Quito?';

test('a third zone in the documents does not hide the note', () => {
  const n = timeZoneNote({ question: Q, heard: true, material: MATERIAL, now });
  assert.match(n, /09:00 in San José is 10:00 in Quito/);
  assert.match(n, /Quito is 1 hour ahead of San José/);
});
test('the switch restores the old mix', () => {
  process.env.NATIVELY_TIME_ZONE_QUESTION_PLACES = '0';
  try { assert.equal(timeZoneNote({ question: Q, heard: true, material: MATERIAL, now }), ''); } finally { delete process.env.NATIVELY_TIME_ZONE_QUESTION_PLACES; }
});
