// "write a two line thank you message to wen jie and hana" (2026-12-20).
//
// A count of lines in front of an email, message, note or summary gets the same line-count instruction as "in two
// lines". Replayed on six recorded requests: exact line count 31 of 36 with it, 20 of 36 without.
// NATIVELY_LINE_COUNT_WRITE_UPS=0 turns it off. Text only: the same on macOS and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { lineCountLine } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);

describe('a count of lines on a write-up', () => {
  test('the recorded requests', () => {
    for (const [q, n] of [['write a two line thank you message to wen jie and hana', 'two'], ['write a three line follow up email to peter', 'three'], ['write a four line summary of this meeting for the executive producer', 'four'],
      ['write a two line booking note for bruno', 'two'], ['write a one line case note for this call', 'one'], ['write a three line message to bence with what we agreed', 'three']])
      assert.match(lineCountLine(q), new RegExp(`^This question asks for ${n} line`), q);
  });
  test('not a count of lines on a write-up', () => {
    for (const q of ['write a follow up email to peter', 'what is the line manager role like?', 'send a one-line fix for the script', 'which line of the email is wrong?', 'draft the email in plain text'])
      assert.equal(lineCountLine(q), '', q);
  });
  test('switched off: as before', () => {
    process.env.NATIVELY_LINE_COUNT_WRITE_UPS = '0';
    try { assert.equal(lineCountLine('write a two line booking note for bruno'), ''); } finally { delete process.env.NATIVELY_LINE_COUNT_WRITE_UPS; }
  });
});
