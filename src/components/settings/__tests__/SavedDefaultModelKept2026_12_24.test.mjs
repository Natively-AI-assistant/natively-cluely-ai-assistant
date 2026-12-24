// 2026-12-24: opening Settings › AI Providers moved a user off their local model, for
// good. The page compared the saved default with the models it could list, and an
// Ollama or gateway list that had not arrived yet (or was empty: Ollama not started,
// proxy down) read as "that model is gone", so the first cloud model was saved instead.
//
// The real page runs here on a stand-in DOM; only the main process is played by the
// test. No platform input: the same code runs on macOS and Windows.
import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal, wait } from '../../__tests__/mountRealFixture.mjs';

/** Opens the page. `lists` answers the model lists; `saved` collects what the page saves as the default. */
async function openPage({ model, creds = {}, lists = {} }) {
  const saved = [];
  const app = await loadReal(`export { AIProvidersSettings } from './src/components/settings/AIProvidersSettings';`, { api: {
    getStoredCredentials: async () => ({ hasNativelyKey: true, disabledProviders: [], cloudEnabledModels: {}, ...creds }),
    getDefaultModel: async () => ({ model }),
    setDefaultModel: async (id) => { saved.push(id); return { success: true }; },
    getCodexCliConfig: async () => ({ enabled: false, path: 'codex', model: 'gpt-5.6-luna', timeoutMs: 60000 }),
    getGroqFastTextMode: async () => ({ enabled: false }),
    codexLoginStatus: async () => ({ signedIn: false }),
    antigravityStatus: async () => ({ signedIn: false, inProgress: false }),
    getCustomProviders: async () => [],
    getCloudFetchedModels: async () => ({ models: {}, fetchedAt: {} }),
    getProviderDataScopes: async () => ({}),
    ensureOllamaRunning: async () => ({ success: false }),
    ...lists,
  } });
  const page = await app.mount(app.AIProvidersSettings, {
    aiResponseLanguage: 'auto', availableAiLanguages: [], isAiLangDropdownOpen: false, onToggleAiLangDropdown() {}, onSelectAiLanguage() {}, aiLangDropdownRef: { current: null },
  });
  await app.settle(150);
  // The Active Model picker is the first one on the page.
  return { app, page, saved, picker: () => app.find('.aip-select-trigger').textContent };
}

const ollama = (answer) => ({ getAvailableOllamaModels: answer });
const failing = async () => { throw new Error('unreachable'); };

describe('a saved default whose list is not there is kept, and stays in the picker', () => {
  test('Ollama: the list arrives after the settings', async () => {
    let answer;
    const { app, page, saved, picker } = await openPage({ model: 'ollama-llama3:latest', lists: ollama(() => new Promise((r) => { answer = r; })) });
    assert.deepEqual(saved, []);
    assert.match(picker(), /^llama3:latest \(Local\)/);
    await app.act(async () => { answer(['llama3:latest']); });
    await app.settle();
    assert.deepEqual(saved, []);
    assert.match(picker(), /^llama3:latest \(Local\)/);
    await page.unmount();
  });

  test('Ollama: not running (empty list), or the check fails', async () => {
    for (const answer of [async () => [], failing]) {
      const { page, saved, picker } = await openPage({ model: 'ollama-llama3:latest', lists: ollama(answer) });
      assert.deepEqual(saved, []);
      assert.match(picker(), /^llama3:latest \(Local\)/);
      await page.unmount();
    }
  });

  test('Ollama: it was listed, then stops while the page is open', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    try {
      let installed = ['llama3:latest'];
      const { app, page, saved } = await openPage({ model: 'ollama-llama3:latest', lists: ollama(async () => installed) });
      installed = [];
      await app.act(async () => { mock.timers.tick(3000); await wait(30); });
      assert.ok(app.callsTo('getAvailableOllamaModels').length > 1, 'the page asked again');
      assert.deepEqual(saved, []);
      await page.unmount();
    } finally { mock.timers.reset(); }
  });

  const gateways = [
    ['LiteLLM', 'litellm/openai/gpt-4o', { hasLitellmBaseURL: true, cloudEnabledModels: { litellm: ['litellm/openai/gpt-4o'] } }, 'getAvailableLiteLLMModels', 'gpt-4o (LiteLLM)'],
    ['9Router', 'ninerouter/gemini/gemini-3.6-flash', { hasNinerouterBaseURL: true, cloudEnabledModels: { ninerouter: ['ninerouter/gemini/gemini-3.6-flash'] } }, 'getAvailableNinerouterModels', 'gemini-3.6-flash (9Router)'],
    ['OpenCode', 'opencode/qwen4-coder', { hasOpencodeKey: true }, 'getAvailableOpencodeModels', 'qwen4-coder (OpenCode)'],
    ['Sidrune', 'fluxion/claude-opus-5-5', { hasFluxionKey: true }, 'getCloudFetchedModels', 'claude-opus-5-5 (Sidrune)'],
  ];
  for (const [name, model, creds, channel, label] of gateways) {
    test(`${name}: its list is empty, fails, or never comes`, async () => {
      for (const answer of [async () => [], failing, () => new Promise(() => {})]) {
        const { page, saved, picker } = await openPage({ model, creds, lists: { [channel]: answer } });
        assert.deepEqual(saved, []);
        assert.ok(picker().startsWith(label), picker());
        await page.unmount();
      }
    });
  }
});

describe('a default that is really gone is still replaced', () => {
  const gone = [
    ['Ollama lists other models only', 'ollama-llama3:latest', {}, ollama(async () => ['qwen3:4b'])],
    ['Ollama is switched off', 'ollama-llama3:latest', { disabledProviders: ['ollama'] }, ollama(async () => [])],
    ['the LiteLLM proxy was removed', 'litellm/gpt-4o', { cloudEnabledModels: { litellm: ['litellm/gpt-4o'] } }, {}],
    ['the LiteLLM model was un-ticked', 'litellm/gpt-4o', { hasLitellmBaseURL: true }, { getAvailableLiteLLMModels: async () => [] }],
    ['the LiteLLM proxy lists other models only', 'litellm/gpt-4o', { hasLitellmBaseURL: true, cloudEnabledModels: { litellm: ['litellm/gpt-4o'] } }, { getAvailableLiteLLMModels: async () => ['gpt-6-astra'] }],
    ['the Gemini key was removed', 'gemini-3.8-flash', {}, {}],
  ];
  for (const [why, model, creds, lists] of gone) {
    test(why, async () => {
      const { page, saved } = await openPage({ model, creds, lists });
      assert.deepEqual(saved, ['natively']);
      await page.unmount();
    });
  }

  test('OpenCode: the list comes late and does not have it', async () => {
    let answer;
    const { app, page, saved } = await openPage({ model: 'opencode/qwen4-coder', creds: { hasOpencodeKey: true }, lists: { getAvailableOpencodeModels: () => new Promise((r) => { answer = r; }) } });
    assert.deepEqual(saved, []);
    await app.act(async () => { answer(['opencode/kimi-k3']); });
    await app.settle();
    assert.deepEqual(saved, ['natively']);
    await page.unmount();
  });
});
