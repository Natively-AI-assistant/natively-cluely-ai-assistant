// Settings > Natively API: a connection finding goes when Natively answers again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from './mountRealFixture.mjs';

const OFFLINE = 'This computer does not seem to be online. Check your internet connection, then try again.';
const left = { used: 1, limit: 100, remaining: 99 };

async function page(stored) {
  const app = await loadReal("export { NativelyApiSettings } from './src/components/settings/NativelyApiSettings';", { api: {
    getStoredCredentials: async () => ({ hasNativelyKey: true }), getLocalTrial: async () => ({ hasToken: false }),
    getNativelyUsage: async () => ({ ok: true, plan: 'pro', status: 'active', quota: { transcription: left, ai: left, search: left, resets_at: '2027-01-01T00:00:00Z' } }),
    getLastConnectionNotice: async () => stored,
  } });
  const { unmount } = await app.mount(app.NativelyApiSettings, { initialIsSaved: true });
  await app.settle(200);
  const says = (what) => app.body.textContent.includes(what);
  return { app, says, unmount };
}
const say = async (app, finding) => { await app.emit('onConnectDiagnosis', finding); await app.settle(100); };

test('found while the page was closed: shown, and gone with the first answer', async () => {
  const { app, says, unmount } = await page({ verdict: 'offline', message: OFFLINE, healed: false, at: Date.now() });
  assert.equal(says(OFFLINE), true);
  assert.equal(says('diagnostic report'), true);
  await say(app, { verdict: 'reachable', message: '', healed: false });
  assert.equal(says(OFFLINE), false);
  assert.equal(says('diagnostic report'), false);
  await unmount();
});

test('found while the page is open: the same', async () => {
  const { app, says, unmount } = await page(null);
  assert.equal(says(OFFLINE), false);
  await say(app, { verdict: 'offline', message: OFFLINE, healed: false });
  assert.equal(says(OFFLINE), true);
  await say(app, { verdict: 'reachable', message: '', healed: false });
  assert.equal(says(OFFLINE), false);
  await unmount();
});
