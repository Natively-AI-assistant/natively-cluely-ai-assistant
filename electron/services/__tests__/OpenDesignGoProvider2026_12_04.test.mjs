/**
 * OpenDesignGoProvider2026_12_04.test.mjs
 *
 * Verifies the OpenDesign Go OpenAI-compatible provider integration across
 * routing predicates, vision resolution, credential helpers, trial policy,
 * and UI/settings wiring.
 *
 * Run:
 *   npm run build:electron:core-smoke
 *   node --test electron/services/__tests__/OpenDesignGoProvider2026_12_04.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const require = createRequire(import.meta.url);

const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: {
    app: { isReady: () => true, getPath: () => os.tmpdir(), getVersion: () => '0.0.0-test' },
    safeStorage: { isEncryptionAvailable: () => false },
  },
};

const { stripProviderRoutingPrefix } = require(path.join(root, 'dist-electron/electron/llm/modelCapabilities.js'));
const { gatewaySeatReadsImages, resolveVision } = require(path.join(root, 'dist-electron/electron/llm/visionResolver.js'));
const { LLMHelper } = require(path.join(root, 'dist-electron/electron/LLMHelper.js'));
const { hasOwnAiKey } = await import(path.join(root, 'src/lib/trialPolicy.mjs'));
const { credentialKeyLabel } = await import(path.join(root, 'src/lib/credentialStoresConflict.mjs'));

test('stripProviderRoutingPrefix strips opendesign/ prefix for capability lookup', () => {
  assert.equal(stripProviderRoutingPrefix('opendesign/deepseek-v4.1-flash'), 'deepseek-v4.1-flash');
  assert.equal(stripProviderRoutingPrefix('opendesign/claude-haiku-5.5'), 'claude-haiku-5.5');
  assert.equal(stripProviderRoutingPrefix('opendesign/gpt-6-luna'), 'gpt-6-luna');
});

test('LLMHelper isolates opendesign/ ids from direct vendor predicates', () => {
  const helper = Object.create(LLMHelper.prototype);
  const samples = [
    'opendesign/deepseek-v4.1-flash',
    'opendesign/claude-haiku-5.5',
    'opendesign/gpt-6-luna',
    'opendesign/gemini-3.8-flash',
    'opendesign/openai/gpt-oss-120b',
  ];

  for (const id of samples) {
    assert.equal(helper.isOpenDesignModel(id), true, `isOpenDesignModel(${id})`);
    assert.equal(helper.isOpenAiModel(id), false, `isOpenAiModel(${id}) must be false`);
    assert.equal(helper.isClaudeModel(id), false, `isClaudeModel(${id}) must be false`);
    assert.equal(helper.isDeepseekModel(id), false, `isDeepseekModel(${id}) must be false`);
    assert.equal(helper.isGeminiModel(id), false, `isGeminiModel(${id}) must be false`);
    assert.equal(helper.isGroqModel(id), false, `isGroqModel(${id}) must be false`);
    assert.equal(helper.resolveFastModelFamily(id), 'opendesign', `resolveFastModelFamily(${id})`);
    assert.deepEqual(helper.classifyCloudModel(id), { provider: 'opendesign', model: id });
  }
});

test('opendesignWireModel strips only the leading opendesign/ segment', () => {
  const helper = Object.create(LLMHelper.prototype);
  assert.equal(helper.opendesignWireModel('opendesign/deepseek-v4.1-flash'), 'deepseek-v4.1-flash');
  assert.equal(helper.opendesignWireModel('opendesign/claude-haiku-5.5'), 'claude-haiku-5.5');
});

test('visionResolver respects OpenDesign Go catalogue vision answers and seats unknown', () => {
  const yes = resolveVision(
    { provider: 'opendesign', model: 'opendesign/deepseek-v4.1-flash' },
    { providerReportsVision: () => true },
  );
  assert.equal(yes.reads, 'yes');
  assert.equal(yes.source, 'provider');

  const no = resolveVision(
    { provider: 'opendesign', model: 'opendesign/deepseek-v4-pro' },
    { providerReportsVision: () => false },
  );
  assert.equal(no.reads, 'no');
  assert.equal(no.source, 'provider');
  assert.equal(
    gatewaySeatReadsImages('opendesign', 'opendesign/deepseek-v4-pro', { providerReportsVision: () => false }),
    false,
  );

  // Unknown model with no catalogue answer yet still seats (SEAT_ON_UNKNOWN.opendesign = true).
  assert.equal(gatewaySeatReadsImages('opendesign', 'opendesign/unknown-model-x', {}), true);
});

test('trialPolicy and credentialStoresConflict recognize opendesignApiKey', () => {
  assert.equal(hasOwnAiKey({ opendesignApiKey: 'sk-test-key' }), true);
  assert.equal(hasOwnAiKey({ opendesignApiKey: '   ' }), false);
  assert.equal(credentialKeyLabel('opendesignApiKey'), 'OpenDesign Go');
});

test('AIProvidersSettings uses clean OpenDesign Go URL and modelFetcher uses /v1/models', () => {
  const settingsSrc = fs.readFileSync(path.join(root, 'src/components/settings/AIProvidersSettings.tsx'), 'utf8');
  assert.match(settingsSrc, /id:\s*'opendesign'\s*as const,\s*name:\s*'OpenDesign Go',\s*placeholder:\s*'sk-\.\.\.',\s*url:\s*'https:\/\/go\.open-design\.ai\/'/);

  const fetcherSrc = fs.readFileSync(path.join(root, 'electron/utils/modelFetcher.ts'), 'utf8');
  assert.match(fetcherSrc, /https:\/\/amr-link\.open-design\.ai\/v1\/models/);
});
