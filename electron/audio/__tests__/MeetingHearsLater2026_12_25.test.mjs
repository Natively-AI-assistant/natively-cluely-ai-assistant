// A meeting begun without audio (Ambient AI Chat) that gets it later (2026-12-25).
//
// "Turn on mic" in the overlay, or another transcription provider chosen, starts the
// microphone and the system audio of a meeting that began without them. What the start of
// a meeting switches on for one with audio stayed off:
//  - the automatic end: it recorded, and used up voice minutes, until somebody pressed Stop
//    or the app quit, hours after the call;
//  - the recovery of lost speech, when the meeting had also begun without a provider;
//  - the reading of the Zoom or Teams window: no names, and no "Follow the meeting app's mute".
//
// The real methods, cut out of main.ts, with the real automatic end and recovery on fake
// captures. Same code on macOS and Windows; both platforms' microphone lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { methodBody, readSource, repoRoot } from '../../utils/__tests__/_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const main = readSource('electron/main.ts');
const { SttGapRecoveryCoordinator, LOCAL_STT_PROVIDERS } = require(`${repoRoot}/dist-electron/electron/audio/sttGapRecovery.js`);
const { createMeetingAutoStop } = require(`${repoRoot}/dist-electron/electron/services/meeting/wireMeetingAutoStop.js`);

const ZOOM = { darwin: { pid: 9, bundleId: 'us.zoom.xos' }, win32: { path: 'C:\\Zoom\\bin\\Zoom.exe' } };
const METHODS = ['setAmbientChatEnabled', 'startAudioForMeetingWithoutAudio', 'startCaptureChannels', 'setMeetingWithoutAudio', 'sttClientsReplaced'];

function meeting(platform, { ambient, providerAtStart = 'natively', micFails = false }) {
  let now = Date.parse('2026-12-28T10:00:00Z'), tick, inCall = true, paused = false, provider = providerAtStart;
  const quiet = { log() {}, warn() {}, error() {} };
  const seen = { stopped: null, reader: [], starts: 0 };
  const scope = {
    console: quiet, LOCAL_STT_PROVIDERS, formatPermissionMessage: String, permissionTitleKey: String,
    ensureMacMicrophoneAccess: async () => true,
    SettingsManager: { getInstance: () => ({ set() {}, get() {} }) },
    require: (id) => (/CredentialsManager/.test(id) ? { CredentialsManager: { getInstance: () => ({ getSttProvider: () => provider }) } } : { checkPermissions() {} }),
  };
  const methods = [...METHODS, ...(main.includes('private meetingHearsNow(') ? ['meetingHearsNow'] : [])];
  const { code } = transformSync(`class X {${methods.map((m) => methodBody(main, m)).join('\n')}\n}`, { loader: 'ts', target: 'es2022' });
  const X = new Function(...Object.keys(scope), `${code}; return X;`)(...Object.values(scope));
  const capture = (fails) => ({ start() { if (fails) throw new Error('no such device'); this.started = true; } });
  const app = Object.assign(Object.create(X.prototype), {
    isMeetingActive: true, _meetingGeneration: 3, _meetingWithoutAudio: ambient, _ambientChatEnabled: ambient, isUndetectable: false,
    _inputSwitchChain: Promise.resolve(), _meetingAudioRequest: { inputDeviceId: 'a', outputDeviceId: 'b' },
    sttGap: new SttGapRecoveryCoordinator({ transcribers: () => [], onRecovered() {}, restartStt() {}, watchdogEnabled: () => false, log() {} }),
    meetingAutoStop: createMeetingAutoStop({
      platform, self: { pid: 1, execPath: '/x' }, live: { list: () => [], keys: () => [], on() {}, off() {} },
      native: { getMicUsers: () => (inCall ? [ZOOM[platform]] : []) }, now: () => now,
      metadata: () => ({ calendarEvent: { endTime: '2026-12-28T10:30:00Z' } }), speakerNames: () => ({ me: 'Me', them: 'Priya' }),
      settings: () => ({ enabled: true, inactivityMinutes: 15 }), generate: null, stopMeeting: (reason) => { seen.stopped ??= { reason, at: (now - Date.parse('2026-12-28T10:00:00Z')) / 1000 }; },
      notify() {}, log() {}, setInterval: (fn) => { tick = fn; seen.starts++; return 1; }, clearInterval() {},
    }),
    transcriptionPause: { isPaused: () => paused },
    meetingAudio: { captureFailed() {} },
    followedInputDeviceId: (id) => id, connectedOutputDeviceId: async (id) => id,
    sendAudioCaptureFailed() {}, sendToMeetingSurfaces() {}, releaseOrphanedRebuild() {},
    async reconfigureAudio() { app.microphoneCapture = capture(micFails); app.systemAudioCapture = capture(micFails); },
    async setupSystemAudioPipeline() { app.googleSTT = capture(); app.googleSTT_User = capture(); },
    startDesktopCallSpeakers: (...args) => seen.reader.push(args),
  });
  // As a meeting starts.
  app.meetingAutoStop.start({ ambientChat: ambient, undetectable: false });
  if (provider !== 'none') app.sttGap.startMeeting();
  return {
    app, seen,
    chooses(next) { provider = next; }, pauses(on) { paused = on; },
    settled: async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); },
    /** The call goes on and nothing is heard of it for `minutes`. */
    quiet(minutes) {
      for (let s = 0; s < minutes * 60 && !seen.stopped; s += 2, now += 2000) tick();
      return seen.stopped;
    },
    /** The call goes on until 29:00, then nobody says anything for `more` minutes. */
    run(more) {
      for (let s = 0; s < (29 + more) * 60 && !seen.stopped; s++, now += 1000) {
        inCall = s < 29 * 60;
        if (inCall && s % 7 === 0) app.meetingAutoStop.noteTranscript('interviewer', 'so the next thing we should look at is the rollout', true);
        if (s % 2 === 0) tick?.();
      }
      return seen.stopped;
    },
  };
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: "Turn on mic" starts what the meeting's start had left out`, async () => {
    for (const providerAtStart of ['none', 'natively']) {
      const m = meeting(platform, { ambient: true, providerAtStart });
      assert.equal(m.app.meetingAutoStop.detector, null, 'precondition: without audio nothing ends it');
      m.chooses('natively');
      m.app.setAmbientChatEnabled(false);
      await m.settled();
      assert.equal(m.app.isMeetingWithoutAudio?.() ?? m.app._meetingWithoutAudio, false);
      assert.equal(m.app.sttGap.isActive(), true, 'lost speech is recovered');
      assert.deepEqual(m.seen.reader, [[null, 3]], "the call's window is read, for this meeting");
      const stopped = m.run(60);
      assert.equal(stopped?.reason, 'mic_released_calendar_end', `began with ${providerAtStart}: ${stopped ? stopped.reason : 'still recording an hour later'}`);
      assert.ok(stopped.at - 29 * 60 <= 14);
    }
  });

  test(`${platform}: another transcription provider chosen in such a meeting: it ends by itself too`, async () => {
    const m = meeting(platform, { ambient: true });
    await m.app.reconfigureAudio();
    await m.app.setupSystemAudioPipeline();
    m.app.startCaptureChannels('reconfigureSttProvider');
    assert.equal(m.run(60)?.reason, 'mic_released_calendar_end');
  });
}

test('transcription paused in the notepad meanwhile: the silence does not end it', async () => {
  const m = meeting('darwin', { ambient: true });
  m.pauses(true);
  m.app.setAmbientChatEnabled(false);
  await m.settled();
  assert.equal(m.quiet(40), null);
  m.app.meetingAutoStop.setPaused(false);
  assert.equal(m.quiet(40)?.reason, 'inactivity', 'resumed, it counts');
});

test('no microphone and no system audio after all: the meeting stays one without audio', async () => {
  const m = meeting('win32', { ambient: true, micFails: true });
  m.app.setAmbientChatEnabled(false);
  await m.settled();
  assert.equal(m.app._meetingWithoutAudio, true);
  assert.equal(m.app.meetingAutoStop.detector, null);
  assert.deepEqual(m.seen.reader, []);
});

test('a meeting with audio from the start is not started a second time by its captures', async () => {
  const m = meeting('darwin', { ambient: false });
  await m.app.reconfigureAudio();
  await m.app.setupSystemAudioPipeline();
  m.app.startCaptureChannels('startMeeting');
  m.app.startCaptureChannels('reconfigureAudio');
  assert.equal(m.seen.starts, 1);
  assert.deepEqual(m.seen.reader, []);
});
