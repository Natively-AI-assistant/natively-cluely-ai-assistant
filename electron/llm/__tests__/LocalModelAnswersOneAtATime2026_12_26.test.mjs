// Preparing a job asks the AI for five things. A model on this device works on one request at a time and each is
// given up after two minutes, the waiting included, so they are asked one by one there; with a cloud provider
// three at a time. Beside a cloud key too: when the key has run out, every request ends at the local model.
// No platform branch (macOS and Windows run the same code).
//
// Run: npm run build:electron && node --test electron/llm/__tests__/LocalModelAnswersOneAtATime2026_12_26.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { LLMHelper } = createRequire(import.meta.url)(path.join(ROOT, 'dist-electron/electron/LLMHelper.js'));

const helper = (state) => Object.assign(Object.create(LLMHelper.prototype), {
  useOllama: false, ollamaUrl: 'http://127.0.0.1:11434', customProvider: null, activeCurlProvider: null, openaiClient: null, claudeClient: null, client: null,
  isCodexAvailable: () => false, ...state,
});
const oneByOne = (state) => helper(state).structuredAnswersOneAtATime();

test('a model on this device is selected: yes, also beside a cloud key', () => {
  assert.equal(oneByOne({}), false, 'the Natively service or a cloud key');
  assert.equal(oneByOne({ useOllama: true }), true);
  for (const cloud of [{ openaiClient: {} }, { claudeClient: {} }, { client: {} }, { isCodexAvailable: () => true }]) {
    assert.equal(oneByOne({ useOllama: true, ...cloud }), true, `${Object.keys(cloud)} may have run out`);
    assert.equal(oneByOne(cloud), false);
  }
});

test('an own endpoint: on this device yes, a hosted one no', () => {
  const at = (url) => ({ customProvider: { id: 'x', name: 'x', curlCommand: `curl ${url}/v1/chat/completions -d '{{TEXT}}'` } });
  assert.equal(oneByOne(at('http://localhost:1234')), true);
  assert.equal(oneByOne(at('https://openrouter.ai/api')), false);
});

test('the stories of a résumé: four at a time from the Natively service, one from an own key or a local model', () => {
  const atOnce = (state) => helper({ nativelyKey: 'k', currentModelId: 'natively', isProviderDisabled: () => false, hasAgentRouterCredential: () => false, structuredSelectedModelRung: () => null, ...state }).structuredAnswersAtOnce();
  assert.equal(atOnce({}), 4);
  for (const other of [{ openaiClient: {} }, { claudeClient: {} }, { client: {} }, { isCodexAvailable: () => true }, { useOllama: true }, { customProvider: {} }, { activeCurlProvider: {} },
    { nativelyKey: null }, { isProviderDisabled: (p) => p === 'natively' },
    // Asked after Natively, so by every request once its allowance is used up.
    { _deepseekClient: {} }, { hasAgentRouterCredential: () => true }, { structuredSelectedModelRung: () => ({ name: 'Groq' }) }]) assert.equal(atOnce(other), 1, Object.keys(other)[0]);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8'), /setAnswersAtOnceFn\(\(\) => llmHelper\.structuredAnswersAtOnce\(\)\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'premium/electron/knowledge/KnowledgeOrchestrator.ts'), 'utf8'), /const atOnce = this\.answersAtOnceFn\?\.\(\) \?\? 1;[^]*?generateStarStories\([^;]*\{ atOnce \}\)[^]*?generateStarStoryNodes\([^;]*\{ atOnce, stories \}\)/);
});

test('the preparation asks for it', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8'), /setOneCallAtATimeFn\(\(\) => llmHelper\.structuredAnswersOneAtATime\(\)\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'premium/electron/knowledge/KnowledgeOrchestrator.ts'), 'utf8'), /this\.aotPipeline\.setOneCallAtATimeFn\(fn\)/);
});
