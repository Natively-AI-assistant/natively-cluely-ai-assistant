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
