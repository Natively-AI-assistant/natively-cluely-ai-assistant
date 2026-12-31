// An Intelligence switch answered "saved" although the settings file could not be written (2026-12-25).
// It answers like the other settings now. The real handler and settings store. No platform branch.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers } from '../../services/__tests__/ipcHandlersHarness.mjs';

const h = loadHandlers({ inside: ['SettingsManager'] });
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });
const settings = h.inside.SettingsManager.getInstance();
const flip = (value) => h.windowOf(1).invoke('intelligence-flags:set', { key: 'hindsightLiveRecall', value });

test('a switch that could not be written is not reported as saved', async () => {
  const save = settings.saveSettings;
  settings.saveSettings = () => false; // a full disk, a read-only folder, a file held by an antivirus
  try {
    assert.deepEqual(await flip(true), { success: false, error: 'settings_store_degraded', enabled: false });
    assert.equal((await flip(null)).success, false);
  } finally { settings.saveSettings = save; }
  assert.deepEqual(await flip(true), { success: true, enabled: true });
  assert.equal(settings.get('hindsightLiveRecallEnabled'), true);
  assert.deepEqual(await flip(null), { success: true, enabled: false });
});
