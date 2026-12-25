// "Start Natively?" around the end of a call (2026-12-25).
//
// 1. A Google Meet call in a browser without the extension is known by its window's
//    title. Another tab in front for more than a minute, and the call was over: back in
//    its tab it was a new one, offered again after Not now or the user's Stop. With
//    "Start automatically" on, Natively recorded it by itself.
// 2. A call that began within a minute of the last one's end was never offered nor
//    started: the record of the first call swallowed it.
// 3. The repair of 2 in turn: the microphone changed in the call just as Stop was pressed,
//    and the same call was offered again, or recorded again by itself.
//
// The real detector and offers on a clock of their own, with both platforms' lists of
// microphone users and windows.
//
// Run: npm run build:electron && node --test electron/services/__tests__/OffersAroundTheEndOfACall2026_12_25.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { wireMeetingDetection } = require(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/services/meetingDetection/wireMeetingDetection.js'));

const OS = {
  darwin: {
    chrome: { pid: 50, path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', bundleId: 'com.google.Chrome' },
    edge: { pid: 50, path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', bundleId: 'com.microsoft.edgemac', owner: 'Microsoft Edge' },
    zoom: { pid: 99, path: '/Applications/zoom.us.app/Contents/MacOS/zoom.us', bundleId: 'us.zoom.xos' },
    window: (title) => ({ pid: 50, owner: 'Google Chrome', title, path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
    self: { pid: 1, execPath: '/Applications/Natively.app/Contents/MacOS/Natively' },
  },
  win32: {
    chrome: { path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
    edge: { path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', owner: 'msedge.exe' },
    zoom: { path: 'C:\\Program Files\\Zoom\\bin\\Zoom.exe' },
    window: (title) => ({ pid: 50, owner: 'chrome.exe', title: `${title} - Google Chrome`, path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' }),
    self: { pid: 1, execPath: 'C:\\Program Files\\Natively\\Natively.exe' },
  },
};

function rig(platform, { auto = false } = {}) {
  const os = OS[platform];
  let t = 0, mic = [], windows = [], active = false, muted = false;
  const timers = [], offered = [], started = [];
  const detector = wireMeetingDetection({
    platform, self: os.self,
    native: { getMicUsers: () => mic, getVisibleWindows: () => windows },
    isMeetingActive: () => active, muted: () => active && muted, promptsBlocked: () => false, events: () => null,
    requestStart: () => { started.push(t / 1000); active = true; },
    notify: (n) => { offered.push({ at: t / 1000, ...n }); return true; },
    showPanel() {}, autoStart: () => auto, now: () => t,
    setTimeout: (fn, ms) => { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimeout: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    live: { list: () => [], keys: () => [], on() {}, off() {} },
  });
  const r = {
    offered, started,
    run(seconds) {
      for (let i = 0; i < seconds / 2; i++) {
        t += 2000;
        for (const h of [...timers]) if (h.at <= t) { timers.splice(timers.indexOf(h), 1); h.fn(); }
        detector.tick();
      }
      return r;
    },
    natively(on) { active = on; return r; },
    mute(on) { muted = on; return r; },
    zoom() { mic = [os.zoom]; windows = []; return r; },
    meet(call = 'abc-defg-hij') { mic = [os.chrome]; windows = [os.window(`Meet – ${call}`)]; return r; },
    edge(title, tabs) { mic = [os.edge]; windows = [{ pid: 50, title: `${title}${tabs > 1 ? ` and ${tabs - 1} more page${tabs > 2 ? 's' : ''}` : ''} - Personal - Microsoft Edge`, ...os.edge }]; return r; },
    otherTab() { mic = [os.chrome]; windows = [os.window('Inbox (3) – Gmail')]; return r; },
    noCall() { mic = []; windows = []; return r; },
    at: () => offered.map((o) => o.at),
  };
  return r;
}

for (const platform of ['darwin', 'win32']) {
  for (const auto of [false, true]) {
    describe(`${platform}, start automatically ${auto ? 'on' : 'off'}`, () => {
      test('Not now is kept while the call goes on behind another tab', () => {
        const r = rig(platform, { auto }).meet().run(8);
        assert.equal(r.offered.length, 1);
        r.offered[0].onDismiss();
        r.run(50).otherTab().run(240).meet().run(600);
        assert.deepEqual([r.offered.length, r.started], [1, []]);
      });

      test('so is Stop', () => {
        const r = rig(platform, { auto }).natively(true).meet().run(600).natively(false).run(10).otherTab().run(90).meet().run(600);
        assert.deepEqual([r.at(), r.started], [[], []]);
      });

      test('that call over and another one in the same browser: offered', () => {
        const r = rig(platform, { auto }).meet().run(8);
        r.offered[0].onDismiss();
        r.run(50).noCall().run(600).meet().run(20);
        assert.equal(r.offered.length, 2);
      });

      // Chrome kept the microphone for something else (a web phone), or the next call came within the minute (2026-12-26).
      for (const gap of [14, 40, 120, 600]) for (const between of ['otherTab', 'noCall']) {
        test(`the next Meet call after ${gap} s, ${between === 'otherTab' ? 'the browser keeping the microphone' : 'the microphone free'}`, () => {
          const stopped = rig(platform, { auto }).natively(true).meet().run(600)[between]().run(6).natively(false).run(gap - 6).meet('xyz-uvwx-rst').run(30);
          assert.equal(stopped.offered.length, 1);
          assert.equal(stopped.started.length, auto ? 1 : 0);
          const declined = rig(platform, { auto }).meet().run(8);
          declined.offered[0].onDismiss();
          declined.run(50)[between]().run(gap).meet('xyz-uvwx-rst').run(30);
          assert.equal(declined.offered.length, 2);
        });
      }

      test('what the browser appends to the title, or a call named in the calendar, is no other call', () => {
        const r = rig(platform, { auto }).meet().run(8);
        r.offered[0].onDismiss();
        r.run(20).otherTab().run(90).meet('abc-defg-hij - Camera and microphone recording').run(60).otherTab().run(90).meet('abc-defg-hij – High memory usage').run(60);
        assert.equal(r.offered.length, 1);
        const named = rig(platform, { auto }).meet('Weekly sync').run(8);
        named.offered[0].onDismiss();
        named.run(20).otherTab().run(90).meet('Weekly sync – Audio playing').run(60);
        assert.equal(named.offered.length, 1);
      });

      for (const away of [4, 20, 90]) test(`Edge writes the number of tabs into the title: a new tab for ${away} s makes the same call no other`, () => {
        for (const name of ['Weekly sync', 'abc-defg-hij']) {
          const stopped = rig(platform, { auto }).natively(true).edge(`Meet – ${name}`, 3).run(600).natively(false).run(10).edge('Search', 4).run(away).edge(`Meet – ${name}`, 4).run(60);
          assert.deepEqual([stopped.offered.length, stopped.started], [0, []], name);
          const declined = rig(platform, { auto }).edge(`Meet – ${name}`, 3).run(8);
          declined.offered[0].onDismiss();
          declined.edge('Search', 4).run(away).edge(`Meet – ${name}`, 4).run(60);
          assert.equal(declined.offered.length, 1, name);
        }
        const next = rig(platform, { auto }).natively(true).edge('Meet – abc-defg-hij', 3).run(600).natively(false).run(10).edge('Search', 4).run(away).edge('Meet – xyz-uvwx-rst', 4).run(60);
        assert.equal(next.offered.length, 1, 'another code is another call');
      });

      for (const gap of [10, 20, 40, 58]) {
        test(`the next Zoom call, ${gap} s after the one Natively was in`, () => {
          const r = rig(platform, { auto }).natively(true).zoom().run(600).noCall().run(8).natively(false).run(gap - 8).zoom().run(30);
          assert.equal(r.offered.length, 1);
          assert.ok(r.at()[0] - (600 + gap) <= 8, `offered ${r.at()[0] - 600 - gap} s after it began`);
          assert.equal(r.started.length, auto ? 1 : 0);
        });
      }

      test('a Meet call begun before Natively had ended the Zoom meeting', () => {
        const r = rig(platform, { auto }).natively(true).zoom().run(600).noCall().run(4).meet().run(4).natively(false).run(30);
        assert.equal(r.offered.length, 1);
      });

      test('Stop in the middle of a call that goes on stays silent', () => {
        const r = rig(platform, { auto }).natively(true).zoom().run(600).natively(false).run(1800);
        assert.deepEqual([r.at(), r.started], [[], []]);
      });

      test('also when the microphone is changed just then', () => {
        for (const without of [2, 4]) {
          const r = rig(platform, { auto }).natively(true).zoom().run(600).noCall().run(2).natively(false).run(without).zoom().run(600);
          assert.deepEqual([r.at(), r.started], [[], []], `${without} s`);
        }
      });

      test('also when a mute had let go of the microphone', () => {
        const r = rig(platform, { auto }).natively(true).zoom().run(600).noCall().mute(true).run(20).natively(false).run(10).zoom().run(600);
        assert.deepEqual([r.at(), r.started], [[], []]);
      });
    });
  }
}
