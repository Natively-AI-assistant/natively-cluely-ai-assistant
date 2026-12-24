// Test helper: the real Settings overlay on the stand-in DOM (mountRealFixture.mjs). It is
// mounted closed and then opened, as in the app, where it stays mounted from the start.
import { loadReal } from './mountRealFixture.mjs';

/**
 * @param tab     the tab it opens on ('general', 'audio', ...)
 * @param api     answers of the main process, over those of a fresh profile
 * @param options as for loadReal (platform, window)
 */
export async function openSettings(tab, api = {}, options = {}) {
  const app = await loadReal(`export { default as SettingsOverlay } from './src/components/SettingsOverlay';`, { ...options, api: {
    getStoredCredentials: async () => ({ sttProvider: 'none', sttModels: {} }),
    getThemeMode: async () => ({ mode: 'dark', resolved: 'dark' }),
    getInputDevices: async () => [],
    getOutputDevices: async () => [],
    getRecognitionLanguages: async () => ({ auto: { label: 'Auto', bcp47: 'auto', iso639: 'auto', group: 'Auto' } }),
    getAiResponseLanguages: async () => [],
    getKeybinds: async () => [],
    getKeybindRegistrationFailures: async () => [],
    getMeetingRetention: async () => 'forever',
    ...api,
  } });
  const page = await app.mount(app.SettingsOverlay, { onClose() {}, initialTab: tab, isOpen: false });
  const show = (isOpen) => page.render({ onClose() {}, initialTab: tab, isOpen });
  await show(true);
  await app.settle(150);
  return { app, page, open: () => show(true), close: () => show(false) };
}
