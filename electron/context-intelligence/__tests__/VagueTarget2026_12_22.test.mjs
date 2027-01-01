// "And how would you make it faster?" names no part: the note asks the answer to say which part it takes.
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/VagueTarget2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { vagueTargetNote, VAGUE_TARGET_NOTE } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/vagueTarget.js')).href);
const note = (question, extra = {}) => vagueTargetNote({ question, heard: true, modeId: 'technical-interview', ...extra });

test('a question that names no part gets the note', () => {
  for (const q of ['Nice. And how would you make it faster?', 'How would you speed that up?', 'How would you improve this?', 'Could you make that cheaper?', 'And how would you make it more reliable?']) assert.equal(note(q), VAGUE_TARGET_NOTE, q);
});
test('a named part, a comparison, or a question about what the user did gets nothing', () => {
  for (const q of ['How would you make the API faster?', 'How would you make it faster than the competitor?', 'And how did you make it faster?', 'Have you ever made it faster?', 'How would you make the ETA service more reliable?']) assert.equal(note(q), '', q);
});
test('only the two job modes, heard questions, and the switch', () => {
  assert.equal(note('How would you make it faster?', { modeId: 'general' }), '');
  assert.equal(note('How would you make it faster?', { heard: false }), '');
  process.env.NATIVELY_VAGUE_TARGET = '0';
  try { assert.equal(note('How would you make it faster?'), ''); } finally { delete process.env.NATIVELY_VAGUE_TARGET; }
});
