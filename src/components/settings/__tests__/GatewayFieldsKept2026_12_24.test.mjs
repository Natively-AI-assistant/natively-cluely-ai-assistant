// 2026-12-24: a LiteLLM or 9Router address that was being typed vanished. Settings › AI
// Providers loads everything again whenever any key is saved (another card saves its own
// five seconds after the last key press) and whenever a model list arrives in the background,
// and each time it put the stored address, often none, over the typed one.
//
// The real page runs here on a stand-in DOM; the test plays the main process.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from '../../__tests__/mountRealFixture.mjs';

const GATEWAYS = [
  { name: 'LiteLLM', field: 'litellmBaseURL', tokens: 'litellmMaxTokens', has: 'hasLitellmBaseURL', placeholder: 'http://localhost:4000/v1', save: 'setLitellmConfig' },
  { name: '9Router', field: 'ninerouterBaseURL', tokens: 'ninerouterMaxTokens', has: 'hasNinerouterBaseURL', placeholder: 'http://localhost:20128/v1', save: 'setNinerouterConfig' },
];

/** The open page; `stored` is what main has of the gateway. */
async function openPage(gateway, stored) {
  const app = await loadReal(`export { AIProvidersSettings } from './src/components/settings/AIProvidersSettings';`, { api: {
    getStoredCredentials: async () => ({ hasNativelyKey: true, disabledProviders: [], cloudEnabledModels: {}, [gateway.field]: stored.url, [gateway.tokens]: stored.tokens, [gateway.has]: !!stored.url }),
    getDefaultModel: async () => ({ model: 'natively' }),
    getAvailableOllamaModels: async () => [],
    getCustomProviders: async () => [],
    getProviderDataScopes: async () => ({}),
    [gateway.save]: async (config) => { stored.url = config.baseURL; return { success: true }; },
  } });
  const page = await app.mount(app.AIProvidersSettings, {
    aiResponseLanguage: 'auto', availableAiLanguages: [], isAiLangDropdownOpen: false, onToggleAiLangDropdown() {}, onSelectAiLanguage() {}, aiLangDropdownRef: { current: null },
  });
  await app.settle(150);
  await app.click(app.find('[role="tab"]', 'Local & Gateways'));
  const address = () => app.body.querySelectorAll('input').find((el) => el.getAttribute('placeholder') === gateway.placeholder);
  const maxTokens = () => address().closest('.aip-card').querySelectorAll('button').find((el) => el.getAttribute('aria-haspopup') === 'listbox' && /^(Auto|[\d,]+ \()/.test(el.textContent.trim()));
  return {
    app, page, address,
    /** What the form shows: the address and the output limit. */
    shown: () => [address().value, maxTokens().textContent.trim()],
    async pickMaxTokens(label) {
      await app.click(maxTokens());
      await app.click(app.body.querySelectorAll('[role="option"]').find((el) => el.textContent.trim() === label));
    },
    async reload(event = 'onCredentialsChanged') { await app.emit(event, {}); await app.settle(150); },
  };
}

for (const gateway of GATEWAYS) {
  describe(gateway.name, () => {
    test('what is being typed stays when the page loads again', async () => {
      for (const url of ['', 'http://old.example:4000/v1']) {
        const { app, page, address, shown, pickMaxTokens, reload } = await openPage(gateway, { url });
        assert.equal(address().value, url);
        await app.type(address(), 'http://192.168.1.20:40');
        await pickMaxTokens('8,192 (8K)');
        for (const event of ['onCredentialsChanged', 'onLiveCatalogUpdated']) {
          await reload(event);
          assert.deepEqual(shown(), ['http://192.168.1.20:40', '8,192 (8K)'], event);
        }
        await page.unmount();
      }
    });

    test('what is saved follows what main has, also when another window removes it', async () => {
      const stored = { url: '' };
      const { app, page, address, shown, reload } = await openPage(gateway, stored);
      await app.type(address(), ' http://192.168.1.20:4000/v1 ');
      await app.click(address().closest('.aip-card').querySelectorAll('button').find((el) => el.getAttribute('data-variant') === 'accent'));
      assert.equal(app.callsTo(gateway.save).length, 1);
      await reload();
      assert.equal(address().value, 'http://192.168.1.20:4000/v1');

      Object.assign(stored, { url: 'http://changed.example/v1', tokens: 4096 }); // in another window
      await reload();
      assert.deepEqual(shown(), ['http://changed.example/v1', '4,096 (4K)']);
      Object.assign(stored, { url: '', tokens: undefined });
      await reload();
      assert.deepEqual(shown(), ['', 'Auto (per-model)']);
      await page.unmount();
    });
  });
}
