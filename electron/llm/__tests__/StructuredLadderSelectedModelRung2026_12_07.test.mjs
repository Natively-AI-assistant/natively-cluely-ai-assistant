// Profile Intelligence is Pro, and Pro runs on the user's own keys (Natively API is required only for a
// Light/Heavy pack). Its every AI call (résumé and JD reading, Company Intel, negotiation, cover letter,
// Role Insight) goes through the structured ladder, which had no rung for OpenRouter, NVIDIA NIM, LiteLLM,
// 9Router, Sidrune, OpenCode or Groq: a Pro user whose only key was one of those got "No reasoning model
// available", and only a Natively key made it work (review 2026-12-07). The new last rung is the selected
// model on its own provider; nobody with a working rung above is moved.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/StructuredLadderSelectedModelRung2026_12_07.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { LLMHelper } = require('../../../dist-electron/electron/LLMHelper.js');

function bareHelper(model) {
  const h = Object.create(LLMHelper.prototype);
  Object.assign(h, {
    rateLimitCircuit: new Map(), isLocalOnlyMode: false, client: null, openaiClient: null, claudeClient: null,
    currentModelId: model, useOllama: false, customProvider: null, activeCurlProvider: null, nativelyKey: null,
    deepseekClient: null, deepseekPermanentlyDead: false, rateLimiters: {},
    _groqClient: null, _openrouterClient: null, _nvidiaNimClient: null, _litellmClient: null, _ninerouterClient: null,
    opencodeApiKey: null, fluxionApiKey: null,
  });
  h.assertOutboundScopes = () => {}; h.isCodexAvailable = () => false; h.isProviderDisabled = () => false;
  h.delay = async () => {}; h.hasAgentRouterCredential = () => false;
  return h;
}

const ONLY = [
  ['OpenRouter', 'openrouter/meta-llama/llama-4', (h, calls) => { h._openrouterClient = {}; h.generateWithOpenRouter = async (u, s) => { calls.push([u, s]); return 'or'; }; }, 'or'],
  ['NVIDIA NIM', 'nvidia_nim/meta/llama-4', (h, calls) => { h._nvidiaNimClient = {}; h.generateWithNvidiaNim = async (u, s) => { calls.push([u, s]); return 'nim'; }; }, 'nim'],
  ['LiteLLM', 'litellm/my-model', (h, calls) => { h._litellmClient = {}; h.generateWithLiteLLM = async (u, s) => { calls.push([u, s]); return 'lite'; }; }, 'lite'],
  ['9Router', 'ninerouter/cc/claude', (h, calls) => { h._ninerouterClient = {}; h.generateWithNinerouter = async (u, s) => { calls.push([u, s]); return 'nine'; }; }, 'nine'],
  ['Sidrune', 'fluxion/claude-opus-5', (h, calls) => { h.hasFluxionCredential = () => true; h.generateWithFluxion = async (u, s) => { calls.push([u, s]); return 'flux'; }; }, 'flux'],
  ['OpenCode', 'opencode/claude-sonnet-5-5', (h, calls) => { h.hasOpencodeCredential = () => true; h.generateWithOpencode = async (u, s) => { calls.push([u, s]); return 'oc'; }; }, 'oc'],
  ['Groq', 'llama-3.3-70b-versatile', (h, calls) => { h._groqClient = {}; h.generateWithGroq = async (u, m) => { calls.push([u, m]); return 'groq'; }; }, 'groq'],
];

describe('structured ladder: a Pro user whose only key is one of these gets their selected model', () => {
  for (const [name, model, setup, reply] of ONLY) {
    test(`${name} only: answers instead of "No reasoning model available"`, async () => {
      const without = bareHelper(model);
      await assert.rejects(() => without.generateContentStructured('extract'), /No reasoning model available/);
      const h = bareHelper(model); const calls = []; setup(h, calls);
      assert.equal(await h.generateContentStructured('extract this résumé'), reply);
      assert.equal(calls.length, 1);
      assert.equal(calls[0][0], 'extract this résumé');
    });
  }
  test('Groq runs the selected Groq model, not a default', async () => {
    const h = bareHelper('llama-3.3-70b-versatile'); const calls = []; ONLY[6][2](h, calls);
    await h.generateContentStructured('x');
    assert.equal(calls[0][1], 'llama-3.3-70b-versatile');
  });
  test('the error names no provider that has no rung', async () => {
    await assert.rejects(() => bareHelper('x').generateContentStructured('x'), (e) => !/Groq/.test(e.message) && /AI Providers/.test(e.message));
  });
});

describe('structured ladder: the selected-model rung is last, so nobody with a working rung is moved', () => {
  test('a Natively key that answers: OpenRouter is never called and the extraction loop still runs', async () => {
    const h = bareHelper('openrouter/x'); const calls = []; ONLY[0][2](h, calls);
    let purpose = null;
    h.nativelyKey = 'k'; h.generateWithNatively = async (_m, _s, _i, o) => { purpose = o?.purpose; return 'natively'; };
    assert.equal(await h.generateContentStructured('x'), 'natively');
    assert.equal(purpose, 'extraction');
    assert.equal(calls.length, 0);
  });
  test('an OpenAI key that answers: the selected OpenRouter model is never called', async () => {
    const h = bareHelper('openrouter/x'); const calls = []; ONLY[0][2](h, calls);
    h.openaiClient = {}; h.generateWithOpenai = async () => 'openai';
    assert.equal(await h.generateContentStructured('x'), 'openai');
    assert.equal(calls.length, 0);
  });
  test('the rung catches a ladder whose other rungs all failed', async () => {
    const h = bareHelper('openrouter/x'); const calls = []; ONLY[0][2](h, calls);
    h.openaiClient = {}; h.generateWithOpenai = async () => { throw new Error('quota'); };
    assert.equal(await h.generateContentStructured('x'), 'or');
  });
  test('a selected OpenAI model gets no second OpenAI rung', async () => {
    const h = bareHelper('gpt-5.4'); let n = 0;
    h.openaiClient = {}; h.generateWithOpenai = async () => { n++; throw new Error('down'); };
    await assert.rejects(() => h.generateContentStructured('x'));
    assert.equal(n, 3); // once per rotation: the one OpenAI rung, three rotations
  });
});
