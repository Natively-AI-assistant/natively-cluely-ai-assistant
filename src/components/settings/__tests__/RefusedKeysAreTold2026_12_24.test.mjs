// 2026-12-24: a locked credential store refuses a key by RESOLVING { success: false }. The
// LiteLLM and 9Router cards and "remove" on an embedding key showed nothing, so the address
// looked saved and the key looked gone; the NVIDIA speech key showed "credential_store_degraded".
//
// The real pages run here on a stand-in DOM; the test plays the main process.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from '../../__tests__/mountRealFixture.mjs';
import { openSettings } from '../../__tests__/settingsOverlayFixture.mjs';

const told = (action) => `Could not ${action} the key: your credential store is unavailable this session. Restart Natively and try again.`;
const refused = (action) => ({ success: false, error: 'credential_store_degraded', message: told(action) });

const GATEWAYS = [
  { name: 'LiteLLM', field: 'litellmBaseURL', has: 'hasLitellmBaseURL', placeholder: 'http://localhost:4000/v1', save: 'setLitellmConfig' },
  { name: '9Router', field: 'ninerouterBaseURL', has: 'hasNinerouterBaseURL', placeholder: 'http://localhost:20128/v1', save: 'setNinerouterConfig' },
];
for (const gateway of GATEWAYS) {
  test(`${gateway.name}: a refused save and a refused remove say why, and an accepted one takes it back`, async () => {
    let locked = true;
    const app = await loadReal(`export { AIProvidersSettings } from './src/components/settings/AIProvidersSettings';`, { api: {
      getStoredCredentials: async () => ({ disabledProviders: [], cloudEnabledModels: {}, [gateway.field]: 'http://one.example/v1', [gateway.has]: true }),
      getAvailableOllamaModels: async () => [], getCustomProviders: async () => [], getProviderDataScopes: async () => ({}),
      [gateway.save]: async (config) => (locked ? refused(config.baseURL ? 'save' : 'remove') : { success: true }),
    } });
    const page = await app.mount(app.AIProvidersSettings, {
      aiResponseLanguage: 'auto', availableAiLanguages: [], isAiLangDropdownOpen: false, onToggleAiLangDropdown() {}, onSelectAiLanguage() {}, aiLangDropdownRef: { current: null },
    });
    await app.settle(150);
    await app.click(app.find('[role="tab"]', 'Local & Gateways'));
    const address = () => app.body.querySelectorAll('input').find((el) => el.getAttribute('placeholder') === gateway.placeholder);
    const card = () => address().closest('.aip-card');
    const save = () => card().querySelectorAll('button').find((el) => el.getAttribute('data-variant') === 'accent');
    const note = () => card().querySelector('[role="alert"]')?.textContent;

    await app.type(address(), 'http://two.example/v1');
    await app.click(save());
    assert.equal(note(), told('save'));
    locked = false;
    await app.click(save());
    assert.equal(note(), undefined);

    locked = true;
    await app.click(card().querySelectorAll('button').find((el) => el.textContent.trim() === 'Remove'));
    await app.click(app.find('[role="alertdialog"], [role="dialog"]').querySelectorAll('button').find((el) => el.textContent.trim() === 'Remove'));
    assert.deepEqual(app.callsTo(gateway.save).at(-1), [{ apiKey: '', baseURL: '' }]);
    assert.equal(note(), told('remove'));
    assert.equal(address().value, 'http://two.example/v1', 'it is still set up');
    await page.unmount();
  });
}

test('the NVIDIA speech key: a sentence, not a code word', async () => {
  const { app, page } = await openSettings('audio', {
    getStoredCredentials: async () => ({ sttProvider: 'nvidia_nim', sttModels: {} }),
    testSttConnection: async () => ({ success: true }),
    setNvidiaNimApiKey: async () => refused('save'),
  });
  const input = () => app.body.querySelectorAll('input').find((el) => /API key$/.test(el.getAttribute('aria-label') ?? ''));
  await app.type(input(), 'nvapi-0123456789');
  await app.click(input().parentNode.querySelector('button'));
  assert.equal(app.callsTo('setNvidiaNimApiKey').length, 1);
  assert.equal(app.find('[role="alert"]')?.textContent, told('save'));
  await page.unmount();
});

test('an embedding key that was not removed is still shown as stored, with the reason', async () => {
  const app = await loadReal(`export { EmbeddingSettings } from './src/components/settings/EmbeddingSettings';`, { api: {
    getEmbeddingStatus: async () => ({ active: { configured: true, provider: 'gemini' }, configured: { mode: 'auto' }, acknowledged: true }),
    getEmbeddingCatalog: async () => ({ providers: [{ id: 'gemini', name: 'Gemini', available: true, cloud: true, models: [] }] }),
    listLocalEmbeddingModels: async () => ({ models: [], selectedId: null, builtInSelected: false }),
    getStoredCredentials: async () => ({ hasGeminiKey: true }),
    setGeminiApiKey: async () => refused('remove'),
  } });
  const page = await app.mount(app.EmbeddingSettings, {});
  await app.settle(150);
  const remove = () => app.body.querySelectorAll('button').find((el) => el.getAttribute('title') === 'Remove API Key');
  await app.click(remove());
  assert.deepEqual(app.callsTo('setGeminiApiKey'), [['']]);
  assert.ok(app.body.textContent.includes(told('remove')));
  assert.ok(remove(), 'the key is still there');
  await page.unmount();
});

test('a speech provider that main refuses is not shown as picked', async () => {
  let locked = true; let stored = 'soniox';
  const { app, page } = await openSettings('audio', {
    getStoredCredentials: async () => ({ sttProvider: stored, sttModels: {} }),
    setSttProvider: async (provider) => { if (locked) return { success: false, error: 'credential_store_degraded', message: told('save').replace('the key', 'the speech provider') }; stored = provider; return { success: true }; },
  });
  const picker = () => app.body.querySelectorAll('button[aria-haspopup="listbox"]').find((el) => /Soniox|Deepgram/.test(el.textContent));
  const pick = async () => {
    await app.click(picker());
    await app.click(app.body.querySelectorAll('button').find((el) => el !== picker() && /Deepgram/.test(el.textContent)), 150);
  };
  assert.match(picker().textContent, /Soniox/);
  await pick();
  assert.deepEqual(app.callsTo('setSttProvider'), [['deepgram']]);
  assert.match(picker().textContent, /Soniox/, 'the one in use');
  assert.match(app.find('[role="alert"]').textContent, /^Could not save the speech provider/);
  locked = false;
  await pick();
  assert.match(picker().textContent, /Deepgram/);
  assert.equal(app.find('[role="alert"]'), undefined);
  await page.unmount();
});
