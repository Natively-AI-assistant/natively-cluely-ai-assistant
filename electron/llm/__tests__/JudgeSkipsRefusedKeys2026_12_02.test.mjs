// The Auto Answer judge skips one of the user's own keys after the provider
// refused it for good, and never lets an SDK retry inside its 1.9 s deadline.
//
// Live 2026-12-02 (macOS dev build): an invalid Gemini key and an OpenAI key
// with no credits sat ahead of a working Natively key. Gemini failed twice
// (flash-lite, then flash on the same key, ~0.25 s each) and the OpenAI SDK
// retried its 429 twice (~3.0 s measured; ~0.5 s with maxRetries 0). The judge
// deadline passed on every question before the Natively rung was reached, so
// Auto Answer ran on its fallback for the whole meeting. No platform branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { LLMHelper, JUDGE_DEAD_KEY_SKIP_MS, ownKeyRefusalReason } = require('../../../dist-electron/electron/LLMHelper.js');

const VERDICT = '{"is_ask":true}';
const refused = (status, message) => Object.assign(new Error(message), { status });

function rig({ geminiError, openaiError } = {}) {
  const calls = { gemini: 0, openai: 0, natively: 0, openaiOptions: [] };
  const h = Object.create(LLMHelper.prototype);
  Object.assign(h, {
    isLocalOnlyMode: false, nativelyKey: 'k', groqClient: null, deepseekClient: null, claudeClient: null,
    visionHealth: new Map(), textHealth: new Map(),
    rateLimiters: { gemini: { acquire: async () => {} }, openai: { acquire: async () => {} } },
  });
  h.assertOutboundScopes = () => {};
  h.callFastModel = async () => null;
  h.judgeGatewayModel = () => null;
  h.client = { models: { generateContent: async () => {
    calls.gemini++;
    throw geminiError ?? refused(401, '{"error":{"code":401,"message":"API key not valid. Please pass a valid API key.","status":"UNAUTHENTICATED"}}');
  } } };
  h.openaiClient = { chat: { completions: { create: async (_body, options) => {
    calls.openai++;
    calls.openaiOptions.push(options);
    throw openaiError ?? refused(429, '429 You have no credits remaining. Add credits to continue using the API.');
  } } } };
  h.generateWithNatively = async () => { calls.natively++; return VERDICT; };
  return { h, calls };
}

test('a refused Gemini key is not tried a second time on the next Gemini model', async () => {
  const { h, calls } = rig();
  assert.equal(await h.generateJudgeVerdict('prompt'), VERDICT);
  assert.equal(calls.gemini, 1);
});

test('the OpenAI rung makes one attempt: no SDK retry of a 429 inside the judge deadline', async () => {
  const { h, calls } = rig({ geminiError: refused(503, 'The model is overloaded') });
  await h.generateJudgeVerdict('prompt');
  assert.equal(calls.openaiOptions[0]?.maxRetries, 0);
});

test('after a refusal, a Natively key goes next: the other own keys wait for the next question', async () => {
  const { h, calls } = rig();
  assert.equal(await h.generateJudgeVerdict('q1'), VERDICT);
  assert.deepEqual([calls.gemini, calls.openai, calls.natively], [1, 0, 1], 'OpenAI not tried after Gemini was refused');
});

test('without a Natively key the ladder carries on to the next own key', async () => {
  const { h, calls } = rig({ openaiError: null });
  h.nativelyKey = null;
  h.openaiClient.chat.completions.create = async () => { calls.openai++; return { choices: [{ message: { content: VERDICT } }] }; };
  assert.equal(await h.generateJudgeVerdict('q1'), VERDICT);
  assert.deepEqual([calls.gemini, calls.openai, calls.natively], [1, 1, 0]);
});

test('refused keys are skipped on the next question: it goes straight to Natively', async () => {
  const { h, calls } = rig({ geminiError: refused(503, 'The model is overloaded') });
  await h.generateJudgeVerdict('q1');           // Gemini overloaded (both models), OpenAI refused
  assert.deepEqual([calls.gemini, calls.openai, calls.natively], [2, 1, 1]);
  assert.equal(await h.generateJudgeVerdict('q2'), VERDICT);
  assert.deepEqual([calls.gemini, calls.openai, calls.natively], [4, 1, 2], 'OpenAI skipped on q2; Gemini (only overloaded) tried again');
});

test('a passing failure (503, timeout) does not skip the key', async () => {
  const { h, calls } = rig({ geminiError: refused(503, 'The model is overloaded'), openaiError: refused(500, 'Internal server error') });
  await h.generateJudgeVerdict('q1');
  await h.generateJudgeVerdict('q2');
  assert.equal(calls.openai, 2);
  assert.equal(calls.gemini, 4, 'both Gemini models, both questions');
});

test(`a refused key is tried again after ${JUDGE_DEAD_KEY_SKIP_MS / 60_000} min (credits can be added without a new key)`, async (t) => {
  const { h, calls } = rig({ geminiError: refused(503, 'The model is overloaded') });
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  await h.generateJudgeVerdict('q1');
  now += JUDGE_DEAD_KEY_SKIP_MS - 1;
  await h.generateJudgeVerdict('q2');
  assert.equal(calls.openai, 1, 'still skipped just before');
  now += 1;
  await h.generateJudgeVerdict('q3');
  assert.equal(calls.openai, 2, 'tried again');
});

test('entering a new key ends the skip at once', async () => {
  const { h, calls } = rig({ geminiError: refused(503, 'The model is overloaded') });
  await h.generateJudgeVerdict('q1');
  const stub = h.openaiClient;
  h.setOpenaiApiKey('sk-new');
  h.openaiClient = stub;          // keep the stub: the setter built a real client
  await h.generateJudgeVerdict('q2');
  assert.equal(calls.openai, 2);
});

test('each refused key is reported once, with why; a new key can be reported again', async () => {
  const { h } = rig({ geminiError: refused(503, 'The model is overloaded') });
  const seen = [];
  h.onOwnKeyRefused = (info) => seen.push(info);
  await h.generateJudgeVerdict('q1');           // OpenAI refused: no credits
  h.judgeDeadKeys.clear();                       // as if the skip had run out
  await h.generateJudgeVerdict('q2');           // refused again: not reported again
  assert.deepEqual(seen, [{ provider: 'openai', reason: 'no_credit' }]);
  const stub = h.openaiClient;
  h.setOpenaiApiKey('sk-new');
  h.openaiClient = stub;                         // keep the stub: the setter built a real client
  await h.generateJudgeVerdict('q3');           // the new key is refused too: said again
  assert.equal(seen.length, 2);
});

test('the reason: out of credit for billing / quota / 402, else refused as a key', () => {
  assert.equal(ownKeyRefusalReason(refused(429, '429 You have no credits remaining. Add credits to continue using the API.')), 'no_credit');
  assert.equal(ownKeyRefusalReason(refused(429, 'You exceeded your current quota, please check your plan and billing details.')), 'no_credit');
  assert.equal(ownKeyRefusalReason(refused(402, 'Insufficient Balance')), 'no_credit');
  assert.equal(ownKeyRefusalReason(refused(401, 'API key not valid. Please pass a valid API key.')), 'invalid');
  assert.equal(ownKeyRefusalReason(refused(403, 'permission denied')), 'invalid');
});

test('the fast pick on a refused own key: one attempt, skipped after, and the judge goes to Natively next', async () => {
  const { h, calls } = rig({ geminiError: refused(503, 'The model is overloaded') });
  delete h.callFastModel;                         // the real one
  Object.defineProperty(h, 'fastModelId', { value: 'gpt-fast' });   // the user's pick (a getter on the class)
  h.resolveFastModelFamily = () => 'openai';
  const seen = [];
  h.onOwnKeyRefused = (info) => seen.push(info);
  assert.equal(await h.generateJudgeVerdict('q1'), VERDICT);
  assert.equal(calls.openai, 1, 'the fast pick ran once');
  assert.equal(calls.openaiOptions[0]?.maxRetries, 0, 'without SDK retries');
  assert.equal(calls.gemini, 0, 'Natively went next, not the other own keys');
  assert.deepEqual(seen, [{ provider: 'openai', reason: 'no_credit' }]);
  await h.generateJudgeVerdict('q2');
  assert.equal(calls.openai, 1, 'skipped on q2');
});
