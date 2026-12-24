// Buttons that opened nothing, or the wrong page, until 2026-12-24. Main's open-external takes
// web pages only (and macOS System Settings links), so the two e-mail buttons did nothing at
// all; and "Allow permissions" > Open went to Screen Recording when only the microphone was
// missing. The real pages on a stand-in DOM, for macOS and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from './mountRealFixture.mjs';

/** The first button whose words start with `text`. */
const button = (app, text) => app.body.querySelectorAll('button').find((b) => b.textContent.trim().startsWith(text));

for (const platform of ['darwin', 'win32']) describe(platform, () => {
  test('About > Contact Me writes an e-mail', async () => {
    const app = await loadReal(`export { AboutSection } from './src/components/AboutSection';`, { platform });
    const page = await app.mount(app.AboutSection);
    await app.click(button(app, 'Contact Me'));
    assert.deepEqual(app.callsTo('openMailto'), [[{ to: 'evin@heynatively.com', subject: '', body: '' }]]);
    assert.deepEqual(app.callsTo('openExternal'), []);
    await app.click(button(app, 'Star'));
    assert.deepEqual(app.callsTo('openExternal'), [['https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant']], 'web pages as before');
    await page.unmount();
  });

  test('Plans > refund policy > Email writes an e-mail', async () => {
    const app = await loadReal(`export { HowItWorksRefund } from './src/components/settings/HowItWorksRefund';`, { platform });
    const page = await app.mount(app.HowItWorksRefund);
    if (!button(app, 'Cancel & support')) await app.click(button(app, 'How it works'));
    await app.click(button(app, 'Cancel & support'));
    await app.click(button(app, 'Email'));
    assert.deepEqual(app.callsTo('openMailto'), [[{ to: 'refund@heynatively.com', subject: '', body: '' }]]);
    assert.deepEqual(app.callsTo('openExternal'), []);
    await page.unmount();
  });
});

describe('Allow permissions > Open goes to what is missing', () => {
  const MAC = 'x-apple.systempreferences:com.apple.preference.security?Privacy_';
  for (const [platform, microphone, screen, page] of [
    ['darwin', 'denied', 'granted', `${MAC}Microphone`],
    ['darwin', 'granted', 'denied', `${MAC}ScreenCapture`],
    ['darwin', 'denied', 'denied', `${MAC}ScreenCapture`],
    ['darwin', 'denied', 'restricted', `${MAC}Microphone`],
    ['win32', 'denied', 'granted', 'the Windows microphone page'],
  ]) test(`${platform}: microphone ${microphone}, screen ${screen}`, async () => {
    const app = await loadReal(`export { HelpSettings } from './src/components/settings/HelpSettings';`, { platform, api: {
      checkPermissions: async () => ({ platform, microphone, screen }),
      getStoredCredentials: async () => ({ sttProvider: 'none' }), getCurrentLlmConfig: async () => ({ provider: 'gemini', modelId: 'x' }),
      licenseGetDetails: async () => ({ isPremium: false }), getKeybinds: async () => [], getKeybindRegistrationFailures: async () => [],
    } });
    const mounted = await app.mount(app.HelpSettings, { platform, onNavigate: () => {} });
    await app.settle(100);
    let row = app.body.querySelectorAll('*').find((el) => el.children.length === 0 && el.textContent.trim() === 'Allow permissions');
    while (row && !row.querySelectorAll('button').length) row = row.parentElement;
    await app.click(row.querySelectorAll('button').find((b) => b.textContent.trim() === 'Open'));
    assert.deepEqual([...app.callsTo('openExternal').flat(), ...app.callsTo('openMicSettings').map(() => 'the Windows microphone page')], [page]);
    await mounted.unmount();
  });
});
