// Preparing a job asks the AI for five things. A model on this device works on one request at a time and each is
// given up after two minutes, the waiting included, so they are asked one by one there; with a cloud provider
// three at a time. Whether a local model answers follows the order of generateContentStructured: a user's own
// cloud key comes before a selected local model. No platform branch (macOS and Windows run the same code).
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
  isCodexAvailable: () => false, getProviderScopePolicy: () => ({}), ...state,
});
const oneByOne = (state) => helper(state).structuredAnswersOneAtATime();

test('only a model on this device, and only when it is the one that answers', () => {
  assert.equal(oneByOne({}), false, 'the Natively service or a cloud key');
  assert.equal(oneByOne({ useOllama: true }), true);
  for (const cloud of [{ openaiClient: {} }, { claudeClient: {} }, { client: {} }, { isCodexAvailable: () => true }]) {
    assert.equal(oneByOne({ useOllama: true, ...cloud }), false, `${Object.keys(cloud)} is asked first`);
  }
});

test('an own endpoint: on this device yes, a hosted one no', () => {
  const at = (url) => ({ customProvider: { id: 'x', name: 'x', curlCommand: `curl ${url}/v1/chat/completions -d '{{TEXT}}'` } });
  assert.equal(oneByOne(at('http://localhost:1234')), true);
  assert.equal(oneByOne(at('https://openrouter.ai/api')), false);
});

test('the profile is kept off the cloud: the local model answers, whatever keys there are', () => {
  const policy = { getProviderScopePolicy: () => ({ profile_history: false }), openaiClient: {} };
  assert.equal(oneByOne({ useOllama: true, ...policy }), true);
  assert.equal(oneByOne(policy), false);
});

test('the preparation asks for it', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8'), /setOneCallAtATimeFn\(\(\) => llmHelper\.structuredAnswersOneAtATime\(\)\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'premium/electron/knowledge/KnowledgeOrchestrator.ts'), 'utf8'), /this\.aotPipeline\.setOneCallAtATimeFn\(fn\)/);
});
