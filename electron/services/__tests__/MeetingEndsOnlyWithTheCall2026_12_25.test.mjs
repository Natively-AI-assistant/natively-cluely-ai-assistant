// Natively ended a meeting that was still going on (2026-12-25).
//
// "End meetings automatically when the call ends" is on by default. It took these for
// the end of the call:
//   - the browser tab that had opened the Zoom or Teams app being closed, the next
//     meeting's link being looked at and closed again, a Teams tab whose address no
//     longer names the meeting once joined: stopped ten seconds later;
//   - an app that lets go of the microphone for a mute, near the end of the calendar
//     event, with the others still talking: stopped six seconds later;
//   - a browser that had the microphone first, before the Zoom app took it: stopped
//     five minutes before the event ends.
//   - a call that began in the browser and went on in the Zoom or Teams app, its old tab
//     closed: stopped ten seconds later.
// The rest of the meeting was not recorded. And the other way round (the first repair of
// this): text that came late, or a video after the call, sounded like the others going
// on, and the meeting ran for a quarter of an hour more.
//
// The real detector, wiring and list of tabs on a clock of their own; both platforms'
// microphone readings.
//
// Run: npm run build:electron && node --test electron/services/__tests__/MeetingEndsOnlyWithTheCall2026_12_25.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = (p) => require(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/services', p));
const { createMeetingAutoStop } = dist('meeting/wireMeetingAutoStop.js');
const { LiveMeetings } = dist('meetingDetection/liveMeetings.js');

const T0 = Date.parse('2026-12-28T10:00:00Z');
const APPS = {
  darwin: {
    Zoom: { name: 'zoom.us', bundleId: 'us.zoom.xos', pid: 1 },
    Teams: { name: 'MSTeams', bundleId: 'com.microsoft.teams2', pid: 3 },
    Chrome: { name: 'Google Chrome', bundleId: 'com.google.Chrome', pid: 2 },
  },
  win32: {
    Zoom: { name: 'Zoom.exe', path: 'C:\\Users\\a\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe', exePath: 'C:\\Users\\a\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe', pid: 1 },
    Teams: { name: 'ms-teams.exe', path: 'C:\\Program Files\\WindowsApps\\MSTeams_24_x64__8wekyb3d8bbwe\\ms-teams.exe', exePath: 'C:\\Program Files\\WindowsApps\\MSTeams_24_x64__8wekyb3d8bbwe\\ms-teams.exe', pid: 3 },
    Chrome: { name: 'chrome.exe', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', pid: 2 },
  },
};
const SAID = 'so the next thing we should look at is the rollout for March';

/**
 * One meeting, second by second. `mic(m)`: apps holding the microphone at minute m,
 * `tab(m)`: the reported tab, `them(m)`: whether the others talk, `end`: the calendar
 * event's end in minutes. Returns when it was stopped (seconds) and why.
 */
async function meeting(platform, { mic, tab = () => null, them, end = null, key, until = 50, muted, text = SAID, interim = false, every = 7, verdict = 'NOT_ENDED' }) {
  let now = T0, tick;
  let stopped = null;
  const live = new LiveMeetings(), browser = {}, asked = [];
  const auto = createMeetingAutoStop({
    platform, self: { pid: 99, execPath: '/x' }, live,
    native: { getMicUsers: () => mic((now - T0) / 60_000).map((n) => APPS[platform][n]) },
    metadata: () => ({ callKey: key, ...(end === null ? {} : { calendarEvent: { endTime: new Date(T0 + end * 60_000).toISOString() } }) }),
    speakerNames: () => ({ me: 'Me', them: 'Priya' }),
    settings: () => ({ enabled: true, inactivityMinutes: 15 }),
    generate: async (prompt) => { asked.push(prompt); return verdict; },
    ...(muted ? { muted: () => muted((now - T0) / 60_000) } : {}),
    stopMeeting: (reason) => { stopped ??= { reason, at: (now - T0) / 1000 }; },
    notify() {}, log() {}, now: () => now, setInterval: (fn) => { tick = fn; return 1; }, clearInterval() {},
  });
  let shown;
  auto.start({ ambientChat: false, undetectable: false });
  for (; now < T0 + until * 60_000 && !stopped; now += 1000) {
    const s = (now - T0) / 1000, m = s / 60;
    const report = JSON.stringify(tab(m));
    if (report !== shown) { shown = report; live.set(browser, tab(m) ? [{ provider: 'meet', via: 'browser', seenAt: now, ...tab(m) }] : []); }
    if (them(m) && s % every === 0) auto.noteTranscript('interviewer', text, !interim || s % 60 === 0);
    if (s % 2 === 0) tick();
    await null;
  }
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
  auto.end();
  return { ...stopped, asked };
}

for (const platform of ['darwin', 'win32']) {
  describe(`${platform}: a call that goes on until 45:00`, () => {
    const inZoom = { mic: (m) => (m < 45 ? ['Zoom'] : []), them: (m) => m < 45, until: 45 };

    test('the tab that opened the Zoom app is closed at 5:00', async () => {
      const r = await meeting(platform, { ...inZoom, key: 'zoom:81234567890', tab: (m) => (m < 5 ? { key: 'zoom:81234567890', provider: 'zoom', audible: false } : null) });
      assert.equal(r.at, undefined, r.reason);
    });
    test('the link of the next meeting is opened at 5:00 and closed at 5:30', async () => {
      const r = await meeting(platform, { ...inZoom, key: 'meet:xyz-abcd-efg', tab: (m) => (m >= 5 && m < 5.5 ? { key: 'meet:xyz-abcd-efg', audible: false } : null) });
      assert.equal(r.at, undefined, r.reason);
    });
    test('a Teams tab whose address stops naming the meeting once joined', async () => {
      const r = await meeting(platform, { mic: (m) => (m > 0.5 ? ['Chrome'] : []), them: () => true, until: 45, key: 'teams:19:meeting_x', tab: (m) => (m < 0.5 ? { key: 'teams:19:meeting_x', provider: 'teams', audible: false } : null) });
      assert.equal(r.at, undefined, r.reason);
    });
    test('a mute that lets go of the microphone at 26:00, four minutes before the event ends', async () => {
      for (const how of [{}, { interim: true }, { every: 9 }]) {
        const r = await meeting(platform, { mic: (m) => (m < 26 ? ['Zoom'] : []), them: () => true, end: 30, until: 34, ...how });
        assert.equal(r.at, undefined, `${r.reason} ${JSON.stringify(how)}`);
      }
    });
    test('the same mute with nobody talking for a while, when the app shows the user as muted', async () => {
      const r = await meeting(platform, { mic: (m) => (m < 26 ? ['Zoom'] : []), them: (m) => m < 26 || m > 28, muted: (m) => m >= 26, end: 30, until: 34 });
      assert.equal(r.at, undefined, r.reason);
    });
    test('the same mute, the others heard for half a minute and then thinking for another', async () => {
      const r = await meeting(platform, { mic: (m) => (m < 26 ? ['Zoom'] : []), them: (m) => m < 26.5 || m > 27.3, end: 30, until: 34 });
      assert.equal(r.at, undefined, r.reason);
    });
    test('it moved from the browser to the app at 5:00, the tab is closed at 6:00', async () => {
      for (const [app, key] of [['Zoom', 'zoom:81234567890'], ['Zoom', 'zoom-my:priya'], ['Teams', 'teams:19:meeting_x']]) {
        const provider = key.startsWith('teams') ? 'teams' : 'zoom';
        const r = await meeting(platform, { mic: (m) => (m < 5 ? ['Chrome'] : [app]), them: () => true, until: 45, key, tab: (m) => (m < 6 ? { key, provider, audible: m < 5 } : null) });
        assert.equal(r.at, undefined, `${key} ${r.reason}`);
      }
    });
    test('a browser had the microphone for the first minute, the Zoom app has it from then on', async () => {
      const r = await meeting(platform, { mic: (m) => (m < 1 ? ['Chrome'] : ['Zoom']), them: () => true, end: 30, until: 45 });
      assert.equal(r.at, undefined, r.reason);
    });
  });

  describe(`${platform}: the call ends at 29:00`, () => {
    const at29 = (r, reason, within) => {
      assert.equal(r.reason, reason);
      assert.ok(r.at >= 29 * 60 && r.at <= 29 * 60 + within, `stopped ${r.at - 29 * 60} s after the end`);
    };
    test('its tab, which had the sound, is closed', async () => {
      at29(await meeting(platform, { mic: (m) => (m < 29 ? ['Chrome'] : []), them: (m) => m < 29, key: 'meet:abc-defg-hij', tab: (m) => (m < 29 ? { key: 'meet:abc-defg-hij', audible: Math.floor(m * 6) % 2 === 1 } : null) }), 'extension_call_closed', 14);
    });
    test('the app lets go of the microphone near the end of the event, the last sentence arrives three seconds later', async () => {
      at29(await meeting(platform, { mic: (m) => (m < 29 ? ['Zoom'] : []), them: (m) => m < 29.05, end: 30, every: 3 }), 'mic_released_calendar_end', 14);
    });
    test('what was said last arrives up to 40 seconds late', async () => {
      for (const late of [15, 25, 40]) {
        at29(await meeting(platform, { mic: (m) => (m < 29 ? ['Zoom'] : []), them: (m) => m < 29 + late / 60, end: 30, every: 3 }), 'mic_released_calendar_end', late + 62);
      }
    });
    test('a video with people talking is played right after it, for three minutes', async () => {
      at29(await meeting(platform, { mic: (m) => (m < 29 ? ['Zoom'] : []), them: (m) => m < 29.02 || (m > 29.1 && m < 32.1), end: 30, every: 3 }), 'mic_released_calendar_end', 186 + 62);
    });
    test('the user was muted from 20:00 on', async () => {
      at29(await meeting(platform, { mic: (m) => (m < 20 ? ['Zoom'] : []), them: (m) => m < 29, muted: (m) => m >= 20 && m < 29, end: 30 }), 'mic_released_calendar_end', 14);
    });
    test('the call had moved from the browser to the Zoom app', async () => {
      at29(await meeting(platform, { mic: (m) => (m < 1 ? ['Chrome'] : m < 29 ? ['Zoom'] : []), them: (m) => m < 29, end: 30 }), 'mic_released_calendar_end', 14);
    });
    test('and the next one is on already, in the browser, with people talking', async () => {
      at29(await meeting(platform, { mic: (m) => (m < 28 ? ['Zoom'] : m < 29 ? ['Zoom', 'Chrome'] : ['Chrome']), them: () => true, end: 30 }), 'mic_released_calendar_end', 14);
    });
  });
}

test('the end-of-call check reads the last 100 words of a Japanese meeting, not all of it', async () => {
  const text = 'テストがまだ終わっていないので、リリースは三月の第二週に延ばしたほうがいいと思います。';
  const r = await meeting('darwin', { mic: (m) => (m < 10 ? ['Zoom'] : []), them: (m) => m < 10, text, until: 11, verdict: 'ENDED' });
  assert.equal(r.reason, 'mic_released_call_ended');
  assert.equal(r.asked.length, 1);
  const read = r.asked[0].match(/<transcript>\n([\s\S]*)\n<\/transcript>/)[1];
  assert.ok(read.endsWith(text));
  assert.ok(read.length < 400, `${read.length} characters`);
  // Two short sentences are enough to judge, as they are in English.
  const short = await meeting('darwin', { mic: (m) => (m < 4 ? ['Zoom'] : []), them: (m) => m > 3.9 && m < 3.95, text: 'では今日はここまでにしましょう。ありがとうございました。', every: 1, until: 5, verdict: 'ENDED' });
  assert.equal(short.reason, 'mic_released_call_ended');
});
