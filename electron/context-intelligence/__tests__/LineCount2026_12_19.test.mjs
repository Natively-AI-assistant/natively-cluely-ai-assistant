// "... in two lines" (2026-12-19).
//
// Typed in a team meeting, "summarise the open risks in two lines" came back "Two open risks: ..." followed by three
// of them, in both recordings: the count of lines was read as a count of risks. Nothing in the request carried the
// count, because "lines" is not "sentences". One line now does, read from the question's own words only; the count
// has to close its clause, so "in a line management role" is not one. NATIVELY_LINE_COUNT_LINE=0 turns it off.
// Text only: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/LineCount2026_12_19.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

const without = (name, fn) => { const before = process.env[name]; process.env[name] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; } };

describe('a question that asks for a number of lines', () => {
  const COUNTED = [['summarise the open risks in two lines', 'two'], ['give me the budget position in one line', 'one'], ['Odile, can you give us the budget position in one line?', 'one'],
    ['in three lines, what are the key dates', 'three'], ['two-line update i can send the client', 'two'], ['in 2 lines please', 'two'], ['sum it up in two short lines.', 'two'], ['in a single line, where are we', 'one']];
  test('the line names the count', () => {
    for (const [q, n] of COUNTED) assert.match(composer.lineCountLine(q), new RegExp(`^This question asks for ${n} lines?: the answer is exactly ${n} short lines?`), q);
  });
  test('more than one line: the count is of lines, not of the things in them', () => {
    assert.match(composer.lineCountLine('summarise the open risks in two lines'), /"Two" counts the lines, not the things in them: do not say how many things there are, and fit every one of them into those lines\./);
    assert.doesNotMatch(composer.lineCountLine('give me the budget position in one line'), /counts the lines/);
  });
  test('a "line" that is not a length gets nothing', () => {
    for (const q of ['Have you worked in a line management role?', 'Are you in a line manager position?', 'put it in a single line item', 'is it in one line of the contract', 'what is the bottom line',
      'Remind me of the terms on the canning line loan.', 'Write a function to parse the log lines.', 'read the file in two lines of code', 'what do I say in line with the policy', 'is that in line with budget?']) {
      assert.equal(composer.lineCountLine(q), '', q);
    }
  });
  test('an upper bound, a count per item, a count turned down and a count for a first part get nothing', () => {
    for (const q of ['in two lines max', 'explain it in two lines or so', 'give me each risk in one line', 'answer in two lines and then an example', 'not in two lines, give me the detail', 'you answered in one line, say more']) {
      assert.equal(composer.lineCountLine(q), '', q);
    }
  });
  test('a count in the previous question the resolver glued on is not this question\'s', () => {
    assert.equal(composer.lineCountLine('and the budget? (follow-up to: "summarise the open risks in two lines")'), '');
  });
  test('the [[GIST]] line is named as separate only where it is in use', () => {
    assert.match(composer.lineCountLine('summarise the open risks in two lines', true), /The \[\[GIST\]\] line is not part of it\.$/);
    assert.doesNotMatch(composer.lineCountLine('summarise the open risks in two lines'), /GIST/);
  });
  test('with the switch off there is no line', () => {
    assert.equal(without('NATIVELY_LINE_COUNT_LINE', () => composer.lineCountLine('summarise the open risks in two lines')), '');
  });
});

describe('the composed request', () => {
  const item = { evidenceId: 'sheet', sourceType: 'REFERENCE_FILE', sourceId: 's-sheet', versionId: 'v1', scopeId: 'u1', content: '# Quillo price sheet\n- Chain plan: 10 per staff member a month.\n- Annual billing: 10% off.',
    authorityFor: ['USER_PROFILE_FACT'], isDirectFact: true, finalScore: 0.9, trustLevel: 'untrusted_reference', acceptedFor: ['USER_PROFILE_FACT'], documentTitle: 'price-sheet.md', provenance: 'MODE_REFERENCE_FILE', metadata: { wholeDocument: true } };
  const compose = (modeId, q, extra = {}) => { const d = decide({ requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q });
    return composer.composePrompt({ decision: d, policy: MODE_POLICIES[modeId], evidence: [item], attachedSourceCount: 1, profileSourceCount: 0, heardQuestion: true, typedByUser: false, ...extra }).user; };
  test('the line count rides as a length instruction, and the sentence count still wins where both could apply', () => {
    const user = compose('team-meet', 'summarise the open risks in two lines', { heardQuestion: false, typedByUser: true });
    assert.match(user, /<presentation_instruction note="Length this question asks for\. Affects length ONLY\.">\nThis question asks for two lines:/);
    assert.doesNotMatch(without('NATIVELY_LINE_COUNT_LINE', () => compose('team-meet', 'summarise the open risks in two lines', { heardQuestion: false, typedByUser: true })), /asks for two lines/);
    const both = compose('team-meet', 'give me that in one sentence', { heardQuestion: false, typedByUser: true });
    assert.match(both, /asks for one sentence/); assert.doesNotMatch(both, /asks for one line/);
  });
});
