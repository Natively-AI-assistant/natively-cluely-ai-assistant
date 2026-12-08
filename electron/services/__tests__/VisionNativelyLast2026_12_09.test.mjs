// Screenshot reading puts Natively first only when Natively is the Active
// Model (2026-12-09). For a user on their own model it reads the screen after
// their own API keys, so a screenshot does not spend the plan's AI usage while
// the user's own vision-capable key is set up.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = (p) => path.join(__dirname, '../../../dist-electron/electron', p);
const electronPath = require.resolve('electron');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-natively-last-'));
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: { app: { isReady: () => true, getPath: () => userData, getVersion: () => '0.0.0-test' }, safeStorage: { isEncryptionAvailable: () => false } },
};
const { buildVisionProviders } = require(dist('services/screen/VisionProviderRegistry.js'));

const KEYS = ['natively', 'openai', 'gemini', 'claude', 'groq'];
const credentials = {
  getNativelyApiKey: () => 'key-natively', getOpenaiApiKey: () => 'key-openai', getGeminiApiKey: () => 'key-gemini',
  getClaudeApiKey: () => 'key-claude', getGroqApiKey: () => 'key-groq', getDeepseekApiKey: () => undefined,
  getOpenrouterApiKey: () => undefined, getNvidiaNimApiKey: () => undefined, getFluxionApiKey: () => undefined,
  getAgentRouterApiKey: () => undefined, getLitellmBaseURL: () => undefined, getNinerouterBaseURL: () => undefined,
  getNinerouterVisionModels: () => [], getAllCredentials: () => ({}),
};

function order(activeModel, selection, extra = {}) {
  if (activeModel === null) delete globalThis.__nativelyGetLLMHelper;
  else globalThis.__nativelyGetLLMHelper = () => ({
    getCurrentModelId: () => activeModel,
    getActiveCustomProvider: () => (selection?.provider === 'custom' ? selection.custom : null), getActiveCurlProvider: () => null,
    getDirectAssistSelection: () => selection ?? ({ provider: activeModel === 'natively' ? 'natively' : 'openai', model: activeModel }),
    getFixedVisionModels: () => ({ openai: 'gpt-5.4', claude: 'claude-sonnet-4-6' }),
    getOllamaRecordTarget: () => null,
  });
  return buildVisionProviders({ mode: 'vision_first', localOnly: false, scopeAllowsScreenshots: true, ...extra }, credentials)
    .filter((p) => p.isConfigured && !p.isLocal).map((p) => p.id);
}

after(() => { delete globalThis.__nativelyGetLLMHelper; });

describe('screenshot reading: where Natively sits', () => {
  test('Natively is the Active Model: it reads the screen first (unchanged)', () => {
    assert.equal(order('natively')[0], 'natively');
  });

  test('an own model is active: every own cloud key reads before Natively', () => {
    const ids = order('gpt-5.4');
    const at = ids.indexOf('natively');
    assert.ok(at > 0, ids.join(','));
    for (const own of ['openai', 'claude']) {
      const i = ids.findIndex((id) => id.startsWith(own));
      assert.ok(i >= 0 && i < at, `${own} before natively: ${ids.join(',')}`);
    }
    assert.ok(ids.filter((id) => id.startsWith('gemini')).every((id) => ids.indexOf(id) < at), ids.join(','));
  });

  test('a stale "natively" id behind a hosted custom endpoint: Natively still follows the own keys', () => {
    const custom = { id: 'c-hosted', name: 'c-hosted', curlCommand: 'curl https://api.example.com/v1/chat -d \'{"image":"{{IMAGE_BASE64}}"}\'', responsePath: 'text' };
    const ids = order('natively', { provider: 'custom', model: 'c-hosted', custom });
    assert.notEqual(ids[0], 'natively', ids.join(','));
    assert.ok(ids.indexOf('natively') > ids.indexOf('openai'), ids.join(','));
  });

  test('automatic screen-share snapshots keep the old order (no new cost on the user\'s own keys)', () => {
    assert.equal(order('gpt-5.4', undefined, { purpose: 'record', allowOAuthRecord: false })[0], 'natively');
    assert.notEqual(order('gpt-5.4', undefined, { purpose: 'record' })[0], 'natively', 'a record after a screenshot answer moves');
  });

  test('no Active Model known yet: order unchanged', () => {
    assert.equal(order(null)[0], 'natively');
  });
});
