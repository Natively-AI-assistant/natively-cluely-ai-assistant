// "What have I told them so far?": the "them" that "I" tell is the people in the room (2026-12-18).
//
// Typed in a team meeting after a question about the rollback plan, it went out as "what have i told them so far
// (referring to: rollback plan)", and every answer covered the rollback alone: the cutover date and the budget, both
// said aloud, were left out (8 of 8). Only "I" or "we" with "tell": every other "them" reads as before.
// Replayed across 8,270 recorded questions with the change on and off: that one question differs.
// Text only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ToldThemPeople2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(HERE, '../../../dist-electron/electron');
const env = (name, value, fn) => { const before = process.env[name]; if (value === undefined) delete process.env[name]; else process.env[name] = value; try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; } };
const { advance, resolveReference } = require(path.join(DIST, 'context-intelligence/question/conversation-state.js'));

const scope = { userId: 'local', sessionId: 'told-them' };
const state = () => advance(null, { scope, question: 'What is the rollback plan?', answerSummary: 'We have a 48 hour rollback window after cutover, and the old system stays read-only during that time.' });
const without = (fn) => env('NATIVELY_TOLD_THEM_PEOPLE', '0', fn);
const read = (q, heard) => resolveReference(q, state(), scope, { heard });

describe('"told them"', () => {
  test('"what have i told them so far" goes out as asked', () => {
    for (const q of ['what have i told them so far', 'did i tell them the cutover date', 'what did we tell them about the budget']) {
      assert.equal(read(q, false).resolved, q, q);
    }
    assert.match(without(() => read('what have i told them so far', false)).resolved, /\(referring to: /);
  });
  test('another pronoun in the same question still points back', () => {
    const q = 'did i tell them how long it lasts';
    assert.equal(read(q, false).resolved, without(() => read(q, false)).resolved);
    assert.match(read(q, false).resolved, /\(referring to: /);
  });
  test('somebody else telling them, and every "them" that is not told to anyone, read as before', () => {
    for (const q of ['Have you told them the cutover date?', 'Did she tell them?', 'Who used them?', 'how do i tell them apart', 'can i tell them from the old ones', 'can you send them?', 'should we move them?', 'give me three questions to ask them', 'How many are there, and can I pick them?']) {
      for (const heard of [true, false]) assert.equal(read(q, heard).resolved, without(() => read(q, heard)).resolved, q);
    }
  });
});
