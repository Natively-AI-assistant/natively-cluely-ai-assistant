// An Intelligence switch that main refuses goes back, also when the answer does not say what is in
// effect (2026-12-25; the other Settings pages: RefusedSettingsRollBack2026_12_24). The real page on a
// stand-in DOM; the test plays the main process. The same code runs on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from './mountRealFixture.mjs';

const answers = [
  [async () => ({ success: false, error: 'settings_store_degraded', enabled: false }), 'false'],
  [async () => ({ success: false, error: 'set_failed' }), 'false'],
  [async () => { throw new Error('No handler registered'); }, 'false'],
  [async () => ({ success: true, enabled: true }), 'true'],
];

test('a refused switch goes back, a saved one stays', async () => {
  for (const [answer, shown] of answers) {
    const app = await loadReal(`export { IntelligenceSettings } from './src/components/settings/IntelligenceSettings';`, { api: {
      getIntelligenceFlags: async () => [{ key: 'meetingMemoryV2', enabled: false, setting: 's', env: 'E', default: false }],
      setIntelligenceFlag: answer,
    } });
    const page = await app.mount(app.IntelligenceSettings, {});
    await app.settle(50);
    const toggle = () => app.find('[role="switch"]', 'Capture key points');
    assert.equal(toggle().getAttribute('aria-checked'), 'false');
    await app.click(toggle());
    assert.deepEqual(app.callsTo('setIntelligenceFlag'), [['meetingMemoryV2', true]]);
    assert.equal(toggle().getAttribute('aria-checked'), shown);
    await page.unmount();
  }
});

test('a memory server that could not be saved is not "Applied", and what was typed stays', async () => {
  let refused = true;
  const app = await loadReal(`export { IntelligenceSettings } from './src/components/settings/IntelligenceSettings';`, { api: {
    getIntelligenceFlags: async () => [],
    getHindsightConfig: async () => ({ baseUrl: 'http://localhost:8888', hasApiKey: false, autoStart: false, serverCommand: '', llmProvider: '', available: false, mode: 'local', synthetic: true, explicitlyDisabled: false, authFailed: false }),
    setHindsightConfig: async () => (refused ? { success: false, error: 'settings_store_degraded' } : { success: true, healthy: false }),
  } });
  const page = await app.mount(app.IntelligenceSettings, {});
  await app.settle(50);
  const named = (label) => app.body.querySelectorAll('button').find((el) => label.test(el.textContent.trim()));
  await app.click(named(/^(Set up|Edit setup)$/));
  const address = () => app.body.querySelectorAll('input').find((el) => el.value === 'http://localhost:8888' || /example/.test(el.value));
  const button = () => named(/^(Apply now|Applied|Could not save)$/);
  await app.type(address(), 'https://memory.example');
  await app.click(button(), 300); // the label fades over
  assert.equal(app.callsTo('setHindsightConfig').at(-1)[0].baseUrl, 'https://memory.example');
  assert.equal(button().textContent.trim(), 'Could not save');
  assert.equal(address().value, 'https://memory.example');
  refused = false;
  await app.click(button(), 300); // the label fades over
  assert.equal(button().textContent.trim(), 'Applied');
  await page.unmount();
});
