// electron/services/__tests__/PrewarmPromptCache.test.mjs
// Runs LLMHelper.prewarmPromptCache itself, with clients that only take notes:
//   - only a model that a request makes faster is asked: Ollama (loads the model), Groq
//   - Claude, OpenAI and Gemini are sent nothing (PromptCacheMarks2026_12_29 says why)
//   - dedupes per (model|prompt) so repeat activations are free
//   - skips when cloud is switched off and the model is not Ollama's
//   - never throws (best-effort) even if the request fails
// Until 2026-12-29 this file tested a copy of the routing that it kept itself.
// Run: node --test electron/services/__tests__/PrewarmPromptCache.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { LLMHelper } = await import('../../../dist-electron/electron/LLMHelper.js');

function helper({ model = 'llama-3.3-70b-versatile', fail = false, clients = ['claude', 'openai', 'gemini', 'groq'], ...state } = {}) {
  const h = Object.create(LLMHelper.prototype);
  const sent = [];
  const answer = (name) => async function* () { sent.push(name); if (fail) throw new Error('network down'); yield 'Hi'; };
  Object.assign(h, {
    currentModelId: model, useOllama: false, ollamaModel: 'qwen3:8b', ollamaUrl: 'http://127.0.0.1:1', isLocalOnlyMode: false,
    customProvider: null, activeCurlProvider: null, isProviderDisabled: () => false, _prewarmedKeys: new Set(),
    getPromptTier: () => 'standard', resolveLocalSystemPrompt: (p) => p, injectLanguageInstruction: (p) => p,
    _claudeClient: clients.includes('claude') ? {} : null, _openaiClient: clients.includes('openai') ? {} : null,
    _client: clients.includes('gemini') ? {} : null, _groqClient: clients.includes('groq') ? {} : null,
    geminiPromptCache: { getCachedOrWarmInBackground: () => { sent.push('gemini'); return null; } },
    streamWithClaude: answer('claude'), streamWithOpenai: answer('openai'), streamWithGroq: answer('groq'),
    // what the real one does with every request (OllamaHold2026_12_29)
    streamWithOllama: (...args) => { h.ollamaHold.keepAliveFor(h.ollamaUrl, h.ollamaModel); return answer('ollama')(...args); },
    ...state,
  });
  return { h, sent };
}

describe('prewarm: who is asked', () => {
  test('Groq for a llama model', async () => {
    const { h, sent } = helper();
    await h.prewarmPromptCache();
    assert.deepEqual(sent, ['groq']);
  });

  test('Ollama when it is in use, whatever the cloud model was', async () => {
    const { h, sent } = helper({ useOllama: true, model: 'gemini-3.1-flash' });
    await h.prewarmPromptCache();
    assert.deepEqual(sent, ['ollama']);
  });

  test('nobody for Claude, OpenAI, Gemini, Natively or an address of the user\'s own', async () => {
    for (const state of [{ model: 'claude-opus-5-6' }, { model: 'gpt-5.4' }, { model: 'gemini-3.7-flash' }, { model: 'natively' }, { customProvider: { id: 'x' } }]) {
      const { h, sent } = helper(state);
      await h.prewarmPromptCache();
      assert.deepEqual(sent, [], JSON.stringify(state));
    }
  });
});

describe('prewarm: guards', () => {
  test('cloud switched off: only Ollama', async () => {
    const cloud = helper({ isLocalOnlyMode: true }), local = helper({ isLocalOnlyMode: true, useOllama: true });
    await cloud.h.prewarmPromptCache();
    await local.h.prewarmPromptCache();
    assert.deepEqual([cloud.sent, local.sent], [[], ['ollama']]);
  });

  test('the same model and prompt once only', async () => {
    const { h, sent } = helper();
    await h.prewarmPromptCache();
    await h.prewarmPromptCache();
    assert.deepEqual(sent, ['groq']);
    assert.equal(h._prewarmedKeys.size, 1);
  });

  test('Ollama is asked again unless a meeting holds the model: it may have left memory', async () => {
    const { h, sent } = helper({ useOllama: true });
    await h.prewarmPromptCache();
    await h.prewarmPromptCache();
    assert.deepEqual(sent, ['ollama', 'ollama'], 'chosen twice, minutes or hours apart');
    await h.meetingStarted();
    assert.equal(h.holdsOllamaModel(), true);
    await h.prewarmPromptCache();
    assert.equal(sent.length, 3, 'held: nothing to do');
    h.meetingEnded();
    await h.releaseOllamaModels();
  });

  test('a failing request does not reject', async () => {
    const { h, sent } = helper({ fail: true });
    await h.prewarmPromptCache();
    assert.deepEqual(sent, ['groq']);
  });

  test('no client: nothing', async () => {
    const { h, sent } = helper({ clients: [] });
    await h.prewarmPromptCache();
    assert.deepEqual(sent, []);
  });
});
