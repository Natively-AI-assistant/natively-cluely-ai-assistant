// "How far are we from the target?" gets the gap itself (2026-12-18).
//
// In a team meeting "How far are we from the load test target?" was answered "620 a second, so we're short of the 800
// target" in 6 of 6 recordings: both figures, and the gap left unsaid. Replayed eight times each way, interleaved: the
// gap was stated in 1 of 8 with nothing added and 8 of 8 with one line after the question. Two older gap questions
// that already got the gap still did (8 of 8 each).
// Text only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/GapAskNote2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { gapAskNote, GAP_ASK_NOTE, GAP_ASK_RE, calculationNotice } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);

const SWITCH = 'NATIVELY_GAP_ASK_NOTE';
const off = (fn) => { const before = process.env[SWITCH]; process.env[SWITCH] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; } };
const NOTES = 'Load test: last run 620 requests a second, p95 340 ms. Target for Monday: 800 a second.';

describe('a heard question about a gap', () => {
  test('gets the line when the material holds the figures', () => {
    for (const q of ['How far are we from the load test target?', 'How far off target does that leave us?', 'How short are we on the quota?', 'How close are we to the goal?', 'What is the shortfall?', 'Are we short of the target?']) {
      assert.match(q, GAP_ASK_RE, q);
      assert.equal(gapAskNote(q, true, '', NOTES), GAP_ASK_NOTE, q);
      assert.equal(off(() => gapAskNote(q, true, '', NOTES)), '', `off: ${q}`);
    }
  });
  test('the line names no figure and quotes no sentence', () => {
    assert.doesNotMatch(GAP_ASK_NOTE, /\d|"/);
  });
});

describe('what gets no line', () => {
  test('no figures in the material', () => assert.equal(gapAskNote('How far are we from the target?', true, 'We talked about the plan.', ''), ''));
  test('a typed question', () => assert.equal(gapAskNote('How far are we from the load test target?', false, '', NOTES), ''));
  test('a question the calculation section already covers', () => {
    const q = 'How much are we short of the target in total?';
    assert.equal(gapAskNote(q, true, '', NOTES), '');
    assert.notEqual(calculationNotice(q, NOTES), '');
  });
  test('other "how far" questions', () => {
    for (const q of ['How far along is the migration?', 'How far back does the data go?', 'How far is the office?', 'How far are you from the office?', 'How close are we to signing?', 'How far did you get?', 'How long is the notice period?', 'Did it fall short?']) assert.equal(gapAskNote(q, true, '', NOTES), '', q);
  });
  test('the calculation section is as it was for a gap question', () => {
    assert.equal(calculationNotice('How far are we from the load test target?', NOTES), '');
  });
});
