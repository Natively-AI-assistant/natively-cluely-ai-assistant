// A mute that lets go of the microphone is not the end of the call (2026-12-25).
//
// Whether the user is muted in Zoom or Teams was read from the app's window only while the
// app held the microphone. Some let go of it for the mute, and then:
//  - "Follow the meeting app's mute" did not: what the user said into the room was theirs in
//    the transcript;
//  - near the end of the calendar event, a short silence of the others ended the meeting;
//  - Stop pressed during the mute, and Natively offered the same call again once the user
//    spoke, or recorded it by itself ("Start automatically").
//
// The real reader, mute state, automatic end and offers on one clock, wired as in main.ts;
// the microphone list and the windows are stand-ins for both platforms'.
//
// Run: npm run build:electron && node --test electron/services/__tests__/MutedCallGoesOn2026_12_25.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readSource, repoRoot } from '../../utils/__tests__/_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const dist = (p) => require(`${repoRoot}/dist-electron/electron/services/${p}`);
const { DesktopCallSpeakers } = dist('meetingDetection/desktopCallSpeakers.js');
const { wireMeetingDetection } = dist('meetingDetection/wireMeetingDetection.js');
const { createMeetingAutoStop } = dist('meeting/wireMeetingAutoStop.js');
const { MeetingMuteSync } = dist('meeting/MeetingMuteSync.js');

const APPS = {
  darwin: {
    zoom: { pid: 99, path: '/Applications/zoom.us.app/Contents/MacOS/zoom.us', bundleId: 'us.zoom.xos' },
    teams: { pid: 98, path: '/Applications/Microsoft Teams.app/Contents/MacOS/MSTeams', bundleId: 'com.microsoft.teams2' },
    webex: { pid: 97, path: '/Applications/Webex.app/Contents/MacOS/Webex', bundleId: 'Cisco-Systems.Spark' },
  },
  win32: {
    zoom: { path: 'C:\\Program Files\\Zoom\\bin\\Zoom.exe' },
    teams: { path: 'C:\\Program Files\\WindowsApps\\MSTeams_24_x64__8wekyb3d8bbwe\\ms-teams.exe' },
    webex: { path: 'C:\\Program Files\\Cisco Spark\\CiscoCollabHost.exe' },
  },
};
const WINDOW_PID = 99;

/** One call, half second by half second; every `…At`, `muted: [from, to]` and `silent: [from, to]` in seconds. */
async function call(platform, app, { muted, stopAt, callEndsAt = Infinity, silent = [Infinity, 0], eventEnd, until, auto = false, followMute = true, readable = true }) {
  let ms = 0;
  const now = () => 1_800_000_000_000 + ms, s = () => ms / 1000;
  const timers = [];
  const setTimeout = (fn, wait) => { const h = { at: now() + wait, fn }; timers.push(h); return h; };
  const clearTimeout = (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); };
  const isMuted = () => s() >= muted[0] && s() < muted[1], on = () => s() < callEndsAt;
  const proc = APPS[platform][app], self = { pid: 1, execPath: '/x' };
  const button = (name) => ({ role: platform === 'win32' ? 'Button' : 'AXButton', id: app === 'teams' ? 'microphone-button' : '', name, description: '', value: '', help: '' });
  const native = {
    getMicUsers: () => (on() && !isMuted() ? [proc] : []),
    getVisibleWindows: () => [{ pid: WINDOW_PID, owner: app, title: app, path: proc.path }],
    readCallTree: async () => (readable
      ? { trusted: true, truncated: false, elapsedMs: 20, windows: [{ title: app, nodes: on() ? [button(isMuted() ? 'Unmute' : 'Mute')] : [button('New meeting')] }] }
      : { trusted: false, truncated: false, elapsedMs: 1, windows: [] }),
  };
  let active = true, tick, ended = null;
  const offered = [], started = [], gated = [];
  const mute = new MeetingMuteSync(now);
  mute.setEnabled(followMute);
  mute.setMeetingActive(true);
  const reader = new DesktopCallSpeakers({
    platform, native, self, now, setTimeout, clearTimeout, log() {},
    onFacts: (report) => (report ? mute.report(`${report.app}-app`, report.selfMuted) : mute.clear(`${app}-app`)),
  });
  const live = { list: () => [], keys: () => [], on() {}, off() {} };
  const end = (why) => { ended ??= { why, at: s() }; active = false; autoStop.end(); reader.stop(); mute.setMeetingActive(false); };
  const autoStop = createMeetingAutoStop({
    platform, self, live, native, now, metadata: () => (eventEnd ? { calendarEvent: { endTime: new Date(now() - ms + eventEnd * 1000).toISOString() } } : {}),
    speakerNames: () => ({ me: 'Me', them: 'Priya' }), settings: () => ({ enabled: true, inactivityMinutes: 15 }), generate: async () => 'NOT_ENDED',
    muted: () => mute.appShowsMute(), stopMeeting: end, notify() {}, log() {}, setInterval: (fn) => { tick = fn; return 1; }, clearInterval() {},
  });
  const offers = wireMeetingDetection({
    platform, self, native, live, now, setTimeout, clearTimeout, isMeetingActive: () => active, promptsBlocked: () => false, events: () => null,
    muted: () => mute.appShowsMute() || autoStop.goesOnWithoutMic,
    requestStart: () => { started.push(s()); active = true; }, notify: () => { offered.push(s()); return true; }, showPanel() {}, autoStart: () => auto,
  });
  autoStop.start({ ambientChat: false, undetectable: false });
  reader.start();
  for (; ms < until * 1000 && !(ended && ended.why !== 'Stop'); ms += 500) {
    for (const h of [...timers]) if (h.at <= now()) { clearTimeout(h); h.fn(); }
    for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
    if (s() === stopAt) end('Stop');
    if (active && on() && ms % 3000 === 0 && !(s() >= silent[0] && s() < silent[1])) autoStop.noteTranscript('interviewer', 'so the next thing we should look at is the rollout', true);
    if (ms % 2000 === 0) {
      if (active) tick();
      offers.tick();
      if (active && isMuted() && s() >= muted[0] + 4) gated.push(mute.gate(Buffer.from([1, 2]))[0] === 0);
    }
  }
  if (active) end('test over');
  return { ended, offered, started, gated };
}

for (const platform of ['darwin', 'win32']) {
  for (const app of ['zoom', 'teams']) {
    describe(`${platform}, ${app} lets go of the microphone for a mute`, () => {
      test("what the user says meanwhile is not theirs in the transcript (the setting's promise)", async () => {
        const r = await call(platform, app, { muted: [600, 660], until: 700 });
        assert.ok(r.gated.length > 20 && r.gated.every(Boolean), `silent in ${r.gated.filter(Boolean).length} of ${r.gated.length} looks`);
        assert.ok((await call(platform, app, { muted: [600, 660], until: 700, followMute: false })).gated.every((zeros) => !zeros), 'the setting off: heard');
      });
      test('Stop during it, and the user speaks again later: not offered, not recorded again', async () => {
        for (const auto of [false, true]) for (const followMute of [true, false]) {
          const r = await call(platform, app, { muted: [600, 640], stopAt: 620, until: 700, auto, followMute });
          assert.deepEqual([r.offered, r.started], [[], []], `start automatically ${auto}, follow the mute ${followMute}`);
        }
      });
      test('four minutes before the event ends, the others silent for twenty seconds: it goes on', async () => {
        const r = await call(platform, app, { muted: [1560, 1700], silent: [1564, 1584], eventEnd: 1800, until: 1750 });
        assert.equal(r.ended.why, 'test over', `ended at ${r.ended.at} s`);
      });
      test('the call ends during the mute: noticed as fast as without one', async () => {
        const r = await call(platform, app, { muted: [1700, 9999], callEndsAt: 1740, eventEnd: 1800, until: 1900 });
        assert.equal(r.ended.why, 'mic_released_calendar_end');
        assert.ok(r.ended.at - 1740 <= 14, `${r.ended.at - 1740} s later`);
      });
    });
  }

  test(`${platform}: a window that cannot be read (Webex; no permission): the others still heard say that the call goes on`, async () => {
    for (const [app, readable] of [['webex', true], ['zoom', false]]) for (const auto of [false, true]) {
      const r = await call(platform, app, { muted: [600, 650], stopAt: 630, until: 700, auto, readable });
      assert.deepEqual([r.offered, r.started], [[], []], app);
    }
  });
}

test('main.ts gives both the mute as the app shows it, whatever "Follow the meeting app\'s mute" says', () => {
  const main = readSource('electron/main.ts');
  assert.equal(main.split('muted: () => meetingMuteSync.appShowsMute(),').length, 2);
  assert.equal(main.split('muted: () => meetingMuteSync.appShowsMute() || appState.getMeetingAutoStop().goesOnWithoutMic,').length, 2);
});
