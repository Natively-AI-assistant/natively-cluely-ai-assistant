// No second AI call reads a finished answer for invented claims any more (the owner's decision, 30 December 2026: "we can't
// use a claim checker, so the answer generated should be correct").
//
// Measured on the real service in whole conversations: on typed answers in five modes the pass changed next to nothing,
// and in Seminar it left the invented "No, we didn't control for caffeine" standing. It cost 0.5 to 1.4 s before an
// answer was final and one more request per answer. The cause in Seminar is fixed in the answer's prompt (workAsked.ts).
//
//   - Off unless NATIVELY_CLAIM_VERIFIER=1, for the button ("What should I say"), typed questions and drafts ahead.
//   - What the code itself cleans up without an AI call (an unbacked "yes", a closing filler) stays on.
//
// Same code on macOS and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const cv = await import(pathToFileURL(path.join(root, 'dist-electron/electron/llm/claimVerifier.js')).href);
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

describe('the switch', () => {
  test('off by default and for any value but 1', () => {
    for (const env of [{}, { NATIVELY_CLAIM_VERIFIER: '0' }, { NATIVELY_CLAIM_VERIFIER: '' }, { NATIVELY_CLAIM_VERIFIER: 'true' }]) assert.equal(cv.claimVerifierEnabled(env), false, JSON.stringify(env));
  });
  test('NATIVELY_CLAIM_VERIFIER=1 brings it back for a comparison', () => assert.equal(cv.claimVerifierEnabled({ NATIVELY_CLAIM_VERIFIER: '1' }), true));
});

describe('the button and drafts ahead (IntelligenceEngine.verifyAnswerClaims)', () => {
  const src = read('electron/IntelligenceEngine.ts');
  const body = src.slice(src.indexOf('private async verifyAnswerClaims('), src.indexOf('private repairFirstUsefulMs('));
  test('returns before any AI call when the switch is off', () => {
    const gate = body.indexOf('if (!cv.claimVerifierEnabled()) return opts.answer;');
    assert.ok(gate > 0, 'the gate is there');
    assert.ok(gate < body.indexOf('cv.runClaimVerifier('), 'before the call');
  });
  test('after the clean-ups that need no AI call', () => {
    const gate = body.indexOf('if (!cv.claimVerifierEnabled()) return opts.answer;');
    for (const step of ['cv.denyUnbackedYes(', 'cv.dropClosingFiller(', 'cv.dropUnlinkedWork(']) assert.ok(body.indexOf(step) > 0 && body.indexOf(step) < gate, step);
  });
  test('the same clean-ups in the answer stream do not depend on the switch', () => {
    const gate = src.slice(src.indexOf('const experienceGate = ('), src.indexOf('const experienceGate = (') + 400);
    assert.ok(!/claimVerifierEnabled/.test(gate), gate);
  });
});

describe('typed questions (ipcHandlers)', () => {
  test('the pass runs only with the switch on', () => {
    const src = read('electron/ipcHandlers.ts');
    const at = src.indexOf('cv.claimVerifierRunsOnTyped(composed.user)');
    assert.ok(at > 0);
    assert.match(src.slice(at - 200, at + 120), /cv\.claimVerifierEnabled\(\) && cv\.claimVerifierRunsOnTyped\(composed\.user\)/);
  });
});
