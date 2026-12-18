// "These days" means nowadays (2026-12-18).
//
// In a job interview "And how is your Java these days?" followed a question about coming in on Thursday and went out
// as "And how is your Java these days? (referring to: Thursday)": "these" was read as pointing at the last thing
// named. The answers did not change (4 of 4 recordings were right either way), but the glued name is also what
// retrieval and the tool check read, and it kept the code's "not on the résumé" check from seeing the question.
// "These" before any other word still points back.
// Pattern work only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/TheseDaysIdiom2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { advance, resolveReference } = await import(pathToFileURL(path.join(dist, 'context-intelligence/question/conversation-state.js')).href);

const SWITCH = 'NATIVELY_THESE_DAYS_IDIOM';
const off = (fn) => { const before = process.env[SWITCH]; process.env[SWITCH] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; } };
const scope = { userId: 'local', sessionId: 'these-days' };
const STATE = advance(null, { scope, question: 'How is your week looking, could you come in on Thursday?', answerSummary: 'If Thursday works for you: yes, Thursday works for me.' });
const read = (q) => resolveReference(q, STATE, scope, { heard: true }).resolved;

describe('"these days"', () => {
  test('nothing is glued on', () => {
    for (const q of ['And how is your Java these days?', 'What are you working on these days?', 'Who do you report to these days?']) {
      assert.equal(read(q), q, q);
      assert.match(off(() => read(q)), /\(referring to: /, `off: ${q}`);
    }
  });
  test('"these" before another word, and "those days", read as before', () => {
    for (const q of ['Do these work for you?', 'Can you do these dates?', 'Were those days busy?', 'What about that?']) assert.equal(read(q), off(() => read(q)), q);
    assert.match(read('Do these work for you?'), /\(referring to: /);
  });
});
