// 2026-12-24: main refuses some changes by RESOLVING { success: false }: the settings file
// cannot be written, or an address must not get the key. Settings did not look at the
// answer. "Do not save meetings" stayed on while meetings were saved, a data scope stayed
// off while its data was sent, and a refused region or server said "Saved".
//
// The real pages run here on a stand-in DOM; the test plays the main process. The same
// code runs on macOS and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from './mountRealFixture.mjs';
import { openSettings } from './settingsOverlayFixture.mjs';

const refused = async () => ({ success: false, error: 'settings_store_degraded' });
const accepted = async () => ({ success: true });
const failed = async () => { throw new Error('No handler registered'); };

describe('a switch that main refuses goes back', () => {
  const general = [
    ['Do not save meetings', 'setMeetingRetention'],
    ['Verify coding answers', 'setCodeVerification'],
  ];
  for (const [label, channel] of general) {
    test(label, async () => {
      for (const [answer, shown] of [[refused, 'false'], [failed, 'false'], [accepted, 'true']]) {
        const { app, page } = await openSettings('general', { [channel]: answer });
        await app.click(app.find('button', 'Show advanced settings'));
        const toggle = () => app.find('[role="switch"]', label);
        assert.equal(toggle().getAttribute('aria-checked'), 'false');
        await app.click(toggle());
        assert.equal(app.callsTo(channel).length, 1);
        assert.equal(toggle().getAttribute('aria-checked'), shown);
        await page.unmount();
      }
    });
  }

  const privacy = [
    ['Allow Transcripts to cloud providers', 'setProviderDataScopes'],
    ['High-resolution capture for code', 'setTechnicalInterviewVisionFirst'],
  ];
  for (const [label, channel] of privacy) {
    test(label, async () => {
      for (const [answer, changes] of [[refused, false], [failed, false], [accepted, true]]) {
        const app = await loadReal(`export { AIProvidersSettings } from './src/components/settings/AIProvidersSettings';`, { api: {
          getStoredCredentials: async () => ({ hasGeminiKey: true, disabledProviders: [], cloudEnabledModels: {} }),
          getDefaultModel: async () => ({ model: 'gemini-3.8-flash' }),
          getProviderDataScopes: async () => ({}),
          getTechnicalInterviewVisionFirst: async () => true,
          getAvailableOllamaModels: async () => [],
          getCustomProviders: async () => [],
          [channel]: answer,
        } });
        const page = await app.mount(app.AIProvidersSettings, {
          aiResponseLanguage: 'auto', availableAiLanguages: [], isAiLangDropdownOpen: false, onToggleAiLangDropdown() {}, onSelectAiLanguage() {}, aiLangDropdownRef: { current: null },
        });
        await app.settle(150);
        await app.click(app.find('[role="tab"]', 'Privacy'));
        const toggle = () => app.find('[role="switch"]', label);
        const before = toggle().getAttribute('aria-checked');
        await app.click(toggle());
        assert.equal(app.callsTo(channel).length, 1);
        assert.equal(toggle().getAttribute('aria-checked') !== before, changes);
        await page.unmount();
      }
    });
  }
});

describe('a speech setting that main refuses is not "Saved"', () => {
  const fields = [
    ['azure', 'Region', 'setAzureRegion', 'East US', 'westeurope', 'Invalid Azure region'],
    ['openai', 'Custom Base URL', 'setOpenAiSttBaseUrl', 'http://localhost:8000', 'https://stt.example.com', 'Invalid STT base URL: Loopback addresses are not allowed'],
  ];
  for (const [provider, label, channel, bad, good, error] of fields) {
    test(`${provider}: ${label}`, async () => {
      const { app, page } = await openSettings('audio', {
        getStoredCredentials: async () => ({ sttProvider: provider, sttModels: {} }),
        [channel]: async (value) => (value === good ? { success: true } : { success: false, error }),
      });
      const input = () => app.find('input', label);
      const save = () => input().parentNode.querySelector('button');
      const note = () => app.find('[role="alert"]')?.textContent;

      await app.type(input(), bad);
      await app.click(save());
      assert.deepEqual(app.callsTo(channel), [[bad]]);
      assert.equal(note(), error, 'the reason is on the page');
      assert.notEqual(save().getAttribute('data-tone'), 'ok', 'not "Saved"');
      assert.equal(save().disabled, false, 'what is typed is still not saved');

      await app.type(input(), good);
      await app.click(save());
      assert.equal(save().getAttribute('data-tone'), 'ok');
      assert.equal(note(), undefined, 'the reason is gone');
      await page.unmount();
    });
  }
});
