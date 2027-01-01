// Stop pressed while the audio is being rebuilt (2026-12-24).
//
// Three places in main.ts wait (a capture's teardown, macOS's permission
// question) and then build a capture. Stop, a new meeting or a closed Settings
// can land in that wait. The microphone was opened anyway: with no meeting, or
// over the capture of the next one.
//
// The real methods run here, cut out of main.ts, on fake captures. Same code on
// macOS and Windows; only the permission question is macOS's.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { methodBody, readSource } from '../../utils/__tests__/_sourceSlices.mjs';
import { resolveRequestedInputDevice } from '../audioDeviceSelection.mjs';

const { transformSync } = createRequire(import.meta.url)('esbuild');
const main = readSource('electron/main.ts');

/** An object with the named methods of main.ts's AppState, over `fields`. */
function appState(methods, scope, fields) {
  const { code } = transformSync(`class X {${methods.map((m) => methodBody(main, m)).join('\n')}\n}`, { loader: 'ts', target: 'es2022' });
  const X = new Function(...Object.keys(scope), `${code}; return X;`)(...Object.values(scope));
  return Object.assign(Object.create(X.prototype), fields);
}

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const quiet = { log() {}, warn() {}, error() {} };

/** Captures that remember what happened to them; destroy() waits until `release()`, retargetDevice() until `moved()`. */
function captures() {
  const made = [];
  const make = (kind) => class Capture extends EventEmitter {
    constructor(deviceId) {
      super();
      Object.assign(this, { kind, deviceId, started: 0, destroyed: false });
      made.push(this);
    }
    start() { this.started++; if (this.failStart) throw new Error('no such device'); }
    whenOpen() { return this.opening ?? Promise.resolve(); }
    stop() { this.stopped = true; }
    disablePreWarm() {}
    destroy() { this.destroyed = true; return (this.teardown ??= new Promise((r) => { this.release = r; })); }
    retargetDevice() { return new Promise((r) => { this.moved = r; }); }
  };
  return { made, Mic: make('mic'), Sys: make('system') };
}

function resumeRig({ permission = async () => ({ effectiveDenied: false }) } = {}) {
  const c = captures();
  const failures = [];
  const app = appState(['restartCapturesAfterResume', 'whenMicFailsToOpen'], {
    console: quiet,
    MicrophoneCapture: c.Mic,
    SystemAudioCapture: c.Sys,
    resolveMacSystemAudioCapability: permission,
    formatPermissionMessage: String,
    permissionTitleKey: String,
  }, {
    isMeetingActive: true,
    _meetingGeneration: 7,
    microphoneCapture: new c.Mic('old'),
    systemAudioCapture: new c.Sys('old'),
    meetingAudio: { captureFailed: (...a) => failures.push(a) },
    sendAudioCaptureFailed: (p) => failures.push(p),
    sendSystemAudioPermissionDenied() {},
    broadcastDeviceSelection() {},
    wireMicCapture() {},
    wireSystemCapture() {},
    createSTTProvider: () => ({ start() { app.sttStarted = (app.sttStarted ?? 0) + 1; } }),
    sttClientsReplaced() {},
  });
  /** What endMeeting() does to the captures it finds. */
  const stop = () => {
    app.isMeetingActive = false;
    app._meetingGeneration++;
    for (const k of ['microphoneCapture', 'systemAudioCapture']) { void app[k]?.destroy(); app[k] = null; }
  };
  return { app, stop, failures, ...c };
}

const running = (made) => made.filter((c) => c.started && !c.destroyed);

test('wake-up during a meeting: microphone first, then system audio, then transcription', async () => {
  const { app, made, failures } = resumeRig();
  const [mic, sys] = made;
  const done = app.restartCapturesAfterResume();
  await flush();
  mic.release();
  await flush();
  sys.release();
  await done;
  assert.deepEqual(running(made).map((c) => c.kind), ['mic', 'system']);
  assert.equal(app.sttStarted, 2);
  assert.deepEqual(failures, []);
});

for (const [where, upTo] of [['the microphone closes', 0], ['system audio closes', 1], ['macOS answers about system audio', 2]]) {
  test(`Stop while ${where} after a wake-up leaves nothing running`, async () => {
    let answer;
    const { app, stop, made, failures } = resumeRig({ permission: () => new Promise((r) => { answer = r; }) });
    const [mic, sys] = made;
    const done = app.restartCapturesAfterResume();
    await flush();
    if (upTo > 0) { mic.release(); await flush(); }
    if (upTo > 1) { sys.release(); await flush(); }
    stop();
    mic.release?.();
    sys.release?.();
    await flush();
    answer?.({ effectiveDenied: false });
    await done;
    assert.deepEqual(running(made), []);
    assert.equal(app.microphoneCapture, null);
    assert.equal(app.systemAudioCapture, null);
    assert.equal(app.sttStarted, undefined, 'nothing transcribes');
    assert.deepEqual(failures, []);
  });
}

test('a new meeting that began during the wake-up keeps its own captures', async () => {
  const { app, stop, made, Mic, Sys } = resumeRig();
  const [mic, sys] = made;
  const done = app.restartCapturesAfterResume();
  await flush();
  stop();
  app.isMeetingActive = true;
  app._meetingGeneration++;
  const next = { mic: (app.microphoneCapture = new Mic('next')), sys: (app.systemAudioCapture = new Sys('next')) };
  mic.release();
  sys.release?.();
  await done;
  assert.equal(app.microphoneCapture, next.mic);
  assert.equal(app.systemAudioCapture, next.sys);
  assert.equal(made.length, 4, 'and nothing else was built');
});

function recoveryRig() {
  const c = captures();
  const app = appState(['setupMicRecoveryHandler'], {
    console: quiet,
    MicrophoneCapture: c.Mic,
    AudioDevices: { list: async () => [{ id: 'usb-mic', name: 'usb-mic' }] },
    resolveRequestedInputDevice,
    MIC_GAVE_UP_MESSAGE: 'gave up',
    SYSTEM_AUDIO_GAVE_UP_MESSAGE: 'gave up',
    setTimeout: (fn) => setImmediate(fn),
  }, {
    isMeetingActive: true,
    _meetingGeneration: 3,
    _micRecoveryInProgress: false,
    _micRecoveryAttempts: 0,
    _lastRequestedInputDeviceId: 'usb-mic',
    systemAudioCapture: null,
    microphoneCapture: new c.Mic('usb-mic'),
    wireMicCapture() {},
    sendAudioCaptureFailed() {},
    broadcastDeviceSelection() {},
  });
  app.setupMicRecoveryHandler();
  const stop = () => { app.isMeetingActive = false; app._meetingGeneration++; void app.microphoneCapture?.destroy(); app.microphoneCapture = null; };
  return { app, stop, ...c };
}

test('Stop while a failed microphone is being closed: it is not opened again', async () => {
  const { app, stop, made } = recoveryRig();
  made[0].emit('error', new Error('device lost'));
  await flush();
  assert.equal(made[0].destroyed, true);
  stop();
  made[0].release();
  await flush();
  assert.equal(made.length, 1);
  assert.equal(app.microphoneCapture, null);
  assert.equal(app._micRecoveryInProgress, false);
});

test('Stop, and a new meeting, while the recovered microphone moves to the default device', async () => {
  const { app, stop, made, Mic } = recoveryRig();
  const failing = function start() { this.started++; if (this.started === 1) throw new Error('no such device'); };
  Mic.prototype.start = failing;
  made[0].emit('error', new Error('device lost'));
  await flush();
  made[0].release();
  await flush();
  const fresh = made[1];
  assert.equal(fresh.started, 1, 'the saved device could not be opened');
  stop();
  app.isMeetingActive = true;
  app._meetingGeneration++;
  const next = (app.microphoneCapture = new Mic('next'));
  fresh.moved();
  await flush();
  assert.equal(fresh.started, 1, 'the old one is not started');
  assert.equal(next.started, 0, 'and the next meeting starts its own');
  assert.equal(app._lastRequestedInputDeviceId, 'usb-mic');
});

test('a microphone that fails is still recovered in a running meeting, on the default device if it must be', async () => {
  const { app, made, Mic } = recoveryRig();
  Mic.prototype.start = function start() { this.started++; if (this.started === 1) throw new Error('no such device'); };
  made[0].emit('error', new Error('device lost'));
  await flush();
  made[0].release();
  await flush();
  made[1].moved();
  await flush();
  assert.equal(app.microphoneCapture, made[1]);
  assert.equal(made[1].started, 2);
  assert.equal(app._lastRequestedInputDeviceId, undefined);
});

function testRig(answers) {
  const c = captures();
  const app = appState(['startAudioTest', '_startAudioTestImpl', 'stopAudioTest'], {
    console: quiet,
    MicrophoneCapture: c.Mic,
    SystemAudioCapture: c.Sys,
    ensureMacMicrophoneAccess: () => new Promise((r) => answers.push(r)),
    resolveMacSystemAudioCapability: async () => ({ effectiveDenied: true, message: 'no' }),
    formatPermissionMessage: String,
    permissionTitleKey: String,
  }, {
    isMeetingActive: false,
    _audioTestStarting: false,
    _audioTestNext: null,
    _audioTestEpoch: 0,
    _audioTestSystemProbeTimer: null,
    audioTestCapture: null,
    audioTestSystemCapture: null,
    settingsWindowHelper: { getSettingsWindow: () => null },
    getWindowHelper: () => ({ getLauncherWindow: () => null, getOverlayWindow: () => null }),
    sendToWindow() {},
  });
  return { app, ...c };
}

test('Settings closed while macOS asks for the microphone: allowing it opens nothing', async () => {
  const answers = [];
  const { app, made } = testRig(answers);
  const done = app.startAudioTest('a');
  await flush();
  app.stopAudioTest();
  answers[0](true);
  await done;
  assert.equal(made.length, 0);

  const refused = app.startAudioTest('a');
  await flush();
  app.stopAudioTest();
  answers[1](false);
  await refused; // no error either: nobody is looking at the test

  const meeting = app.startAudioTest('a');
  await flush();
  app.isMeetingActive = true;
  answers[2](true);
  await meeting;
  assert.equal(made.length, 0, 'the meeting has the microphone');
});

test('the test asked for last is the one that runs, whatever the first was waiting for', async () => {
  const answers = [];
  const { app, made } = testRig(answers);
  const first = app.startAudioTest('a');
  await flush();
  app.stopAudioTest(); // another device picked
  await app.startAudioTest('b');
  answers[0](true);
  await flush();
  answers[1](true);
  await first;
  assert.deepEqual(running(made).map((c) => c.deviceId), ['b']);
  app.stopAudioTest();
  assert.equal(app.audioTestCapture, null);

  const denied = app.startAudioTest('a');
  await flush();
  answers[2](false);
  await assert.rejects(denied, /mic-denied/);
  assert.equal(app._audioTestStarting, false);
});
