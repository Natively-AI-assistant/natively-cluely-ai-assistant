// "Will I have to work weekends on this rota? (referring to: Christmas)" (2026-12-20). The plain one-word referent the
// resolver adds is left out of the question line the model sees; the follow-up and rephrasing forms stay.
// NATIVELY_QUESTION_NO_REFERENT=0 shows it again. Text only: the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DIST = path.resolve(process.cwd(), 'dist-electron/electron');
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

const questionLine = (q) => {
  const decision = decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId: 'recruiting', scope: { userId: 'u1' }, sessionId: 's', manualQuestion: q });
  const { user } = composer.composePrompt({ decision: { ...decision, resolvedQuestion: q }, policy: MODE_POLICIES.recruiting, evidence: [], heardQuestion: true, conversationSummary: '[INTERVIEWER]: Hello.', now: new Date(2027, 2, 11, 10) });
  return user.slice(user.lastIndexOf('# Question\n') + 11).split('\n')[0];
};

test('a plain referent is left out', () => {
  assert.equal(questionLine('Will I have to work weekends on this rota? (referring to: Christmas)'), 'Will I have to work weekends on this rota?');
});
test('the other forms stay, and the switch', () => {
  assert.equal(questionLine('Why not? (follow-up to: "Do you work weekends?")'), 'Why not? (follow-up to: "Do you work weekends?")');
  process.env.NATIVELY_QUESTION_NO_REFERENT = '0';
  try { assert.equal(questionLine('Will I have to work weekends on this rota? (referring to: Christmas)'), 'Will I have to work weekends on this rota? (referring to: Christmas)'); } finally { delete process.env.NATIVELY_QUESTION_NO_REFERENT; }
});
