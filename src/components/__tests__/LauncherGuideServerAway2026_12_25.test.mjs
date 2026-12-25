// The first-run guide when the server cannot be reached as the first meeting starts (2026-12-25).
//
// The overlay offers the trial again then ("Natively could not be reached. Check your connection
// and try again."). The guide left the meeting for Settings > Plans and said "Your free trial isn’t
// available on this device", which was not true, and stayed there when the trial then started.
//
// The real component; no platform branch in it, but the tips name keys, so it runs as both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from './mountRealFixture.mjs';

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: a server out of reach for a moment does not end the walk`, async () => {
    const state = { status: 'active', step: 'overlay', variant: 'normal', outcome: null, startedAt: 1, updatedAt: 1, endedMeetingId: null, stopLockUntil: null };
    const sent = [];
    const app = await loadReal(`export { LauncherGuide } from './src/components/guide/LauncherGuide';`, { platform, api: {
      guideGet: async () => state, guideDispatch: async (event) => { sent.push(event.type); return state; },
    } });
    const page = await app.mount(app.LauncherGuide, { onOpenSettings() {}, onOpenMeeting() {}, onShowHome() {} });
    await app.emit('onTrialAutoStart', { state: 'pending' });
    await app.emit('onTrialAutoStart', { state: 'failed', reason: 'unreachable' });
    assert.deepEqual(sent, []);
    // Refused for a while: there is no trial to go on with now.
    await app.emit('onTrialAutoStart', { state: 'failed', reason: 'rate_limited' });
    assert.deepEqual(sent, ['trial_unavailable']);
    await page.unmount();
  });
}
