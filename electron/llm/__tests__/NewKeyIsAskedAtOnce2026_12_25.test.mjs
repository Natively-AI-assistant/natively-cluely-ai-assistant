// A wrong OpenAI key, then the right one: for 20 seconds every question ended with "OpenAI failed
// repeatedly (503 unavailable); not calling it again", because the pause that belongs to the wrong
// key was kept. A typed question also hid why it failed: "All configured AI providers failed to
// answer." for a rejected key, an ended trial, an ended plan and no network alike (2026-12-25).
//
// Pure logic: the same on macOS and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chatFailureFromError } from '../../../src/lib/chatFailure.mjs';

const require = createRequire(import.meta.url);
const { LLMHelper } = require('../../../dist-electron/electron/LLMHelper.js');
const { errorBehind, providerFailureUserMessage } = require('../../../dist-electron/electron/llm/providerErrorClassifier.js');

const rejected = () => Object.assign(new Error('401 Incorrect API key provided: sk-test.'), { status: 401 });

function helperWith(open) {
  const h = Object.create(LLMHelper.prototype);
  Object.assign(h, {
    textHealth: new Map(), visionHealth: new Map(), activeModelIsUserEndpoint: () => false, observedLatencyFor: () => undefined,
    activeAnswerLatencyKey: () => 'test', buildTextSpareRungs: () => [], geminiPromptCache: { clear() {} }, resetNativelyRouteHealth() {},
    async *_streamChatInner(_m, _i, _c, _s, _a, _b, _scopes, abortSignal) {
      yield* this.streamSelectedProviderWithFailover({ id: 'openai', name: 'OpenAI', open, userContent: 'q', finalSystemPrompt: 's', thinkingBudget: 0, abortSignal });
    },
  });
  return h;
}
async function ask(h) {
  try {
    const { stream } = LLMHelper.prototype.streamChatWithOutcome.call(h, 'q', undefined, undefined, 's', true, true, [], new AbortController().signal);
    let text = '';
    for await (const piece of stream) text += piece;
    return text;
  } catch (error) { return error; }
}

describe('a provider whose key was wrong', () => {
  for (const save of ['setApiKey', 'setGroqApiKey', 'setOpenaiApiKey', 'setClaudeApiKey', 'setDeepseekApiKey', 'setNvidiaNimApiKey', 'setOpenrouterApiKey', 'setAgentRouterApiKey', 'setNativelyKey']) {
    test(`${save}: the next question goes out at once`, async () => {
      let right = false, calls = 0;
      const h = helperWith(async function* () { calls++; if (!right) throw rejected(); yield 'Within four hours.'; });
      for (let i = 0; i < 3; i++) await ask(h);
      const before = calls;
      assert.equal((await ask(h)).code, 'PROVIDER_CIRCUIT_OPEN');
      assert.equal(calls, before, 'the wrong key is not asked again');
      right = true;
      h[save]('sk-right-0123456789abcdef');
      assert.equal(await ask(h), 'Within four hours.');
    });
  }
  test('while it is skipped, the reason stays the rejected key', async () => {
    const h = helperWith(async function* () { throw rejected(); });
    for (let i = 0; i < 3; i++) await ask(h);
    const error = await ask(h);
    assert.match(errorBehind(error).message, /Incorrect API key/);
    assert.match(providerFailureUserMessage(error), /API key or permission issue/);
  });
});

describe('what is said when every provider failed', () => {
  const all = (cause) => Object.assign(new Error('All configured AI providers failed to answer.'), { code: 'PROVIDERS_EXHAUSTED', cause });
  const typed = (error) => chatFailureFromError(errorBehind(error).message, { provider: 'OpenAI' }).code;
  test('a typed question names the cause', () => {
    assert.equal(typed(all(new Error('Natively API error 403: trial_expired'))), 'TRIAL_ENDED');
    assert.equal(typed(all(new Error('Natively API error 403: subscription_inactive'))), 'PLAN_EXPIRED');
    assert.equal(typed(all(rejected())), 'AUTH_FAILED');
    assert.equal(typed(all(new Error('connect ENOTFOUND api.openai.com'))), 'PROVIDER_ERROR');
    assert.equal(typed(all(undefined)), 'CHAT_ERROR');
  });
  test('so does a heard one', () => {
    assert.match(providerFailureUserMessage(all(new Error('Natively API error 403: subscription_inactive'))), /plan has expired/);
    assert.match(providerFailureUserMessage(all(undefined)), /unreachable or overloaded/);
    assert.match(providerFailureUserMessage(all(all(new Error('something odd')))), /unreachable or overloaded/);
  });
  test('an error with a cause of its own is left as it is', () => {
    const error = Object.assign(new Error('fetch failed'), { cause: new Error('ENOTFOUND') });
    assert.equal(errorBehind(error), error);
    assert.equal(errorBehind(undefined), undefined);
  });
});
