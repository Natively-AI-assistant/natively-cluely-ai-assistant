// A microphone or a picked speaker that disappears during a meeting (2026-12-24).
//
// macOS: cpal reports a lost device only when it was picked by name. The default
// microphone just stopped: when a USB hub blinked (same name before and after),
// nothing reopened it and the user went untranscribed until the meeting ended.
// macOS and Windows: when the only microphone was away for longer than the three
// attempts of the recovery, it was not opened again after it came back.
// macOS: a tap on a picked output device that is unplugged ends without an error
// as well, and the watcher that follows the default left picked devices alone.
//
// The real MicrophoneCapture and the real methods of main.ts run here, on a
// pretend sound system and a pretend clock. No device is opened.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/DeviceGoneMidMeeting2026_12_24.test.mjs

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { methodBody, readSource, repoRoot } from '../../utils/__tests__/_sourceSlices.mjs';
import { isOutputDeviceGone, resolveRequestedInputDevice } from '../audioDeviceSelection.mjs';

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const main = readSource('electron/main.ts');
const has = (name) => { try { methodBody(main, name); return true; } catch { return false; } };

function appState(methods, scope, fields) {
  const { code } = transformSync(`class X {${methods.filter(has).map((m) => methodBody(main, m)).join('\n')}\n}`, { loader: 'ts', target: 'es2022' });
  const X = new Function(...Object.keys(scope), `${code}; return X;`)(...Object.values(scope));
  return Object.assign(Object.create(X.prototype), fields);
}
const quiet = { log() {}, warn() {}, error() {} };

// ── the pretend sound system ────────────────────────────────────────────────

let world;
/** Plugged in: name -> a number that is new each time. A stream lives as long as its device does. */
const newWorld = () => ({ plugged: new Map(), plugs: 0, defaultIn: '', streams: new Set(), opened: [], silent: false, reports: false });
const plug = (name) => { world.plugged.set(name, ++world.plugs); world.defaultIn ||= name; };
const unplug = (name) => {
  const gone = world.plugged.get(name);
  world.plugged.delete(name);
  if (world.defaultIn === name) world.defaultIn = [...world.plugged.keys()][0] ?? '';
  for (const s of world.streams) if (s.device === gone && (world.reports || s.picked)) s.cb(new Error('device is no longer available'));
};
class NativeMic {
  constructor(deviceId) {
    const name = deviceId || world.defaultIn;
    if (!world.plugged.has(name)) throw new Error(`no such device: ${name || 'default'}`);
    Object.assign(this, { name, picked: !!deviceId, device: world.plugged.get(name) });
  }
  start(cb) { this.cb = cb; world.opened.push(this.name); world.streams.add(this); }
  stop() { world.streams.delete(this); }
  getSampleRate() { return 16000; }
  getNativeSampleRate() { return 48000; }
}
/** What a device delivers in 100 ms: speech, or the keep-alive of a silent room. */
const deliver = () => {
  for (const s of world.streams) if (world.plugged.get(s.name) === s.device) s.cb(null, Buffer.alloc(640, world.silent ? 0 : 60));
};

const realLoad = Module._load;
Module._load = function load(request) {
  if (request === 'electron') return { app: { getAppPath: () => repoRoot, isPackaged: false, isReady: () => false } };
  if (request.endsWith('.node') || request.includes('native-module')) return { getHardwareId: () => 'test', verifyGumroadKey: async () => '', getInputDevices: () => [], getOutputDevices: () => [], SystemAudioCapture: class {}, MicrophoneCapture: NativeMic };
  return realLoad.apply(this, arguments);
};
const dist = (p) => require(path.join(repoRoot, 'dist-electron/electron/audio', p));
const { MicrophoneCapture } = dist('MicrophoneCapture.js');
const { defaultInputDecision } = dist('defaultInputFollow.js');
Module._load = realLoad;

beforeEach(() => { world = newWorld(); mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] }); mock.method(console, 'log', () => {}); mock.method(console, 'error', () => {}); });
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
/** The clock moves on, in steps of 100 ms, with a device's audio in each. */
async function pass(seconds) {
  for (let i = 0; i < seconds * 10; i++) { deliver(); mock.timers.tick(100); await settle(); }
}

// ── the microphone ──────────────────────────────────────────────────────────

async function meeting({ picked } = {}) {
  const m = { heard: 0, warnings: [] };
  const app = appState(['startDefaultInputWatcher', 'setupMicRecoveryHandler', 'isBluetoothInputName', 'findBuiltInInputDevice', 'normalizeDeviceName'], {
    console: quiet, MicrophoneCapture, defaultInputDecision,
    MIC_GAVE_UP_MESSAGE: 'gave up', SYSTEM_AUDIO_GAVE_UP_MESSAGE: 'gave up',
    isInternalCaptureDevice: () => false,
    loadNativeModule: () => ({ getDefaultInputDeviceId: () => world.defaultIn }),
    AudioDevices: { list: async () => [...world.plugged.keys()].map((name) => ({ id: name, name })) }, resolveRequestedInputDevice,
  }, {
    isMeetingActive: true, _meetingGeneration: 1, _isQuitting: false,
    _micRecoveryInProgress: false, _micRecoveryAttempts: 0, _defaultInputWatcherInterval: null, _defaultInputGone: false, _lastObservedDefaultInputId: '',
    _lastRequestedInputDeviceId: picked, systemAudioCapture: null,
    meetingAudio: { deviceChanged() {} }, noteMicDevice() {}, broadcastDeviceSelection() {},
    sendAudioCaptureFailed: (w) => m.warnings.push(w.message),
    wireMicCapture(capture) { capture.on('data', () => { m.heard++; }); this.setupMicRecoveryHandler(); },
  });
  app.microphoneCapture = new MicrophoneCapture(picked);
  app.wireMicCapture(app.microphoneCapture);
  app.microphoneCapture.start();
  app.startDefaultInputWatcher();
  m.app = app;
  /** Chunks heard in the next second: ten when the microphone works. */
  m.listens = async () => { const before = m.heard; await pass(1); return m.heard - before; };
  await pass(6);
  assert.equal(await m.listens(), 10);
  return m;
}

for (const [system, reports] of [['macOS, which reports nothing', false], ['Windows, which reports an error', true]]) {
  describe(`the default microphone on ${system}`, () => {
    beforeEach(() => { world.reports = reports; });

    test('gone for a second and back under the same name: open again within 15 s', async () => {
      plug('USB Headset'); plug('MacBook Pro Microphone');
      const m = await meeting();
      await pass(2); // the watcher looks every 4 s: at 8 s, and next at 12 s
      unplug('USB Headset'); await pass(1); plug('USB Headset'); world.defaultIn = 'USB Headset';
      await pass(15);
      assert.equal(await m.listens(), 10);
      assert.deepEqual(world.opened, ['USB Headset', 'USB Headset']);
      assert.deepEqual(m.warnings, []);
    });

    test('the only one, away for half a minute: open again when it is back', async () => {
      plug('USB Microphone');
      const m = await meeting();
      unplug('USB Microphone');
      await pass(30);
      assert.deepEqual(m.warnings, ['gave up'], 'told once that there is no microphone');
      plug('USB Microphone');
      await pass(8);
      assert.equal(await m.listens(), 10);
      assert.equal(m.app._micRecoveryAttempts, 0);
    });

    test('given up on, then another one is plugged in: that one is used', async () => {
      plug('USB Microphone');
      const m = await meeting();
      unplug('USB Microphone');
      await pass(30);
      plug('Desk Microphone');
      await pass(8);
      assert.equal(await m.listens(), 10);
      assert.equal(world.opened.at(-1), 'Desk Microphone');
    });

    test('ten minutes of a silent room change nothing', async () => {
      plug('USB Headset');
      await meeting();
      world.silent = true;
      await pass(600);
      assert.deepEqual(world.opened, ['USB Headset']);
    });

    test('a moment without a default device, while the microphone works, changes nothing', async () => {
      plug('USB Headset');
      const m = await meeting();
      world.defaultIn = ''; await pass(5); world.defaultIn = 'USB Headset'; await pass(20);
      assert.equal(await m.listens(), 10);
      assert.deepEqual(world.opened, ['USB Headset']);
    });
  });
}

test('a microphone picked by name goes to the default one, as before', async () => {
  plug('MacBook Pro Microphone'); plug('USB Headset');
  const m = await meeting({ picked: 'USB Headset' });
  unplug('USB Headset');
  await pass(6);
  assert.equal(await m.listens(), 10);
  assert.deepEqual(world.opened, ['USB Headset', 'MacBook Pro Microphone']);
});

test('a stopped microphone, and one that never delivered, raise no error', async () => {
  plug('USB Headset');
  const errors = [];
  const mic = new MicrophoneCapture();
  mic.on('error', (e) => errors.push(e.message));
  mic.start();
  unplug('USB Headset');
  await pass(30);
  assert.deepEqual(errors, [], 'nothing came at all: the stuck warning says so');
  await mic.destroy();

  plug('USB Headset');
  const other = new MicrophoneCapture();
  other.on('error', (e) => errors.push(e.message));
  other.start();
  await pass(3);
  assert.equal(other.isSilent(), false);
  await other.destroy();
  await pass(30);
  assert.deepEqual(errors, []);
  assert.equal(other.isSilent(), true);
});

// ── the speaker ─────────────────────────────────────────────────────────────

function speakers({ platform = 'darwin', picked = 'headset-uid', bound = picked, outputs = ['headset-uid', 'speakers-uid'] } = {}) {
  const made = [];
  class Capture extends EventEmitter {
    constructor(id) { super(); this.id = id; this.bound = id || rig.defaultOut; made.push(this); }
    start() { this.started = true; }
    async destroy() { this.destroyed = true; }
    getBoundOutputId() { return this.bound; }
  }
  const rig = { made, outputs: [...outputs], defaultOut: 'speakers-uid', lists: 0, told: 0, slow: null };
  const app = appState(['startDefaultOutputWatcher', 'noteWhereItPlays', 'pickedOutputIsGone', 'handleDefaultOutputChanged'], {
    console: quiet, SystemAudioCapture: Capture, process: { platform }, isOutputDeviceGone,
    loadNativeModule: () => ({ getDefaultOutputDeviceId: () => rig.defaultOut }),
    // No getOutputDevices here: that one asks the devices on the main thread.
    AudioDevices: { list: async (kind) => { assert.equal(kind, 'output'); rig.lists++; const now = rig.outputs.map((id) => ({ id, name: id })); await rig.slow; return now; } },
    systemAudioForceSck: () => false,
    resolveMacSystemAudioCapability: async () => ({ effectiveDenied: false }),
    formatPermissionMessage: String, permissionTitleKey: String,
  }, {
    isMeetingActive: true, _meetingGeneration: 1, _isQuitting: false, _defaultOutputWatcherInterval: null, _pickedOutputMissing: 0, _pickedOutputLookRunning: false,
    _defaultOutputSwitchInProgress: false, _systemAudioRecoveryInProgress: false, _routeChangeRebuildFailures: 0,
    _lastRequestedOutputDeviceId: picked,
    meetingAudio: { deviceChanged() {} }, broadcastDeviceSelection() {}, wireSystemCapture() {},
    sttGap: { outputChanged() { rig.told++; } },
  });
  app.systemAudioCapture = new Capture(picked);
  app.systemAudioCapture.bound = bound;
  app.startDefaultOutputWatcher();
  rig.app = app;
  return rig;
}

describe('a picked output device', () => {
  test('that is unplugged: the capture moves to the default output, and follows it from then on', async () => {
    const rig = speakers();
    await pass(20);
    assert.equal(rig.made.length, 1, 'while it is there, the choice is respected');
    assert.equal(rig.told, 0);
    rig.outputs = ['speakers-uid'];
    await pass(10);
    assert.equal(rig.made.length, 2);
    assert.equal(rig.app.systemAudioCapture.bound, 'speakers-uid');
    assert.equal(rig.made[0].destroyed, true);
    assert.equal(rig.told, 1, 'perhaps no headset any more');
    rig.outputs.push('usb-uid'); rig.defaultOut = 'usb-uid';
    await pass(6);
    assert.equal(rig.app.systemAudioCapture.bound, 'usb-uid');
    assert.equal(rig.told, 2);
  });

  test('that is missing for one look only (Bluetooth changing its mode) is kept, also the second time', async () => {
    const rig = speakers();
    await pass(3);
    for (let i = 0; i < 2; i++) {
      rig.outputs = ['speakers-uid']; await pass(2); rig.outputs = ['headset-uid', 'speakers-uid'];
      await pass(22); // 3 s after a look again
    }
    assert.equal(rig.made.length, 1);
  });

  test('that was not there when the meeting began: no rebuild, but later changes are followed', async () => {
    const rig = speakers({ bound: 'speakers-uid', outputs: ['speakers-uid'] });
    await pass(20);
    assert.equal(rig.made.length, 1);
    rig.outputs.push('usb-uid'); rig.defaultOut = 'usb-uid';
    await pass(6);
    assert.equal(rig.app.systemAudioCapture.bound, 'usb-uid');
  });

  test('is left alone by a capture that hears every device, by an unreadable list, and on Windows', async () => {
    for (const rig of [speakers({ picked: 'sck', bound: '' }), speakers({ outputs: [] }), speakers({ platform: 'win32', outputs: ['speakers-uid'] })]) {
      await pass(20);
      assert.equal(rig.made.length, 1);
    }
    assert.equal(speakers({ platform: 'win32' }).lists, 0);
  });

  test('on a sound system that is slow to answer: one look at a time, and it still lets go', async () => {
    const rig = speakers();
    let answer; rig.slow = new Promise((r) => { answer = r; });
    await pass(20);
    assert.equal(rig.lists, 1, 'no second question while the first is open');
    answer(); rig.slow = null; rig.outputs = ['speakers-uid'];
    await pass(10);
    assert.equal(rig.app.systemAudioCapture.bound, 'speakers-uid');
  });

  for (const [what, change] of [
    ['another device was picked', (app) => { app._lastRequestedOutputDeviceId = 'usb-uid'; }],
    ['the meeting has ended', (app) => { clearInterval(app._defaultOutputWatcherInterval); app._defaultOutputWatcherInterval = null; }],
    ['the app began to quit', (app) => { app._isQuitting = true; }],
    ['the meeting is over, with the watcher not stopped yet', (app) => { app.isMeetingActive = false; }],
    ['the capture was replaced', (app) => { app.systemAudioCapture = { getBoundOutputId: () => 'headset-uid', destroy: async () => {} }; }],
  ]) {
    test(`an answer that comes after ${what} changes nothing`, async () => {
      const rig = speakers({ outputs: ['speakers-uid'] });
      await pass(5); // missing once
      let answer; rig.slow = new Promise((r) => { answer = r; });
      await pass(4); // the second look is open
      assert.equal(rig.lists, 2);
      change(rig.app);
      const { systemAudioCapture: capture, _lastRequestedOutputDeviceId: picked } = rig.app;
      answer(); await settle();
      assert.equal(rig.app.systemAudioCapture, capture);
      assert.equal(rig.app._lastRequestedOutputDeviceId, picked);
      assert.equal(rig.made.length, 1);
      assert.equal(rig.told, 0);
    });
  }

  test('ScreenCaptureKit is not a device: on a tap while the displays sleep, it stays what was asked for', async () => {
    const rig = speakers({ picked: 'sck', bound: 'speakers-uid' });
    await pass(20);
    assert.equal(rig.made.length, 1);
    assert.equal(rig.app._lastRequestedOutputDeviceId, 'sck', 'the way back to it (SckReprobe) runs only then');
  });
});
