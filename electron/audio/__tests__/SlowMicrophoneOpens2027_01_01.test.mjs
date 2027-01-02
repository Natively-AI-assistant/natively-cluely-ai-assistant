// A microphone that is slow to open, to fail or to close (2027-01-01).
//
// It was opened and closed on the main thread, so the whole app stood still for as
// long as the device took. Now the native side does both on a thread of its own, and
// start() is over before the microphone is open. These tests are about that time.
//
// The real wrapper and the real methods of main.ts run here on a pretend native
// module. Both systems share this code; what each does natively is in lib.rs.

import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { methodBody, readSource, repoRoot } from '../../utils/__tests__/_sourceSlices.mjs';
import { resolveRequestedInputDevice } from '../audioDeviceSelection.mjs';

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const main = readSource('electron/main.ts');
const quiet = { log() {}, info() {}, warn() {}, error() {} };

/** Every native microphone made, in order. It opens, fails and closes when a test says so. */
let mics = [];
class NativeMic {
  constructor(id) { this.id = id ?? 'default'; this.did = []; mics.push(this); }
  start(cb) {
    this.cb = cb; this.did.push('opening');
    return new Promise((yes, no) => { this.opens = () => { this.did.push('open'); yes(); }; this.fails = (why = 'busy') => no(new Error(why)); });
  }
  stop() { this.did.push('stop on the main thread'); }
  stopInBackground() { this.did.push('stop'); return new Promise((r) => { this.closes = r; }); }
  getSampleRate() { return 16000; }
}
class OldNativeMic { constructor() { this.did = []; mics.push(this); } start(cb) { this.cb = cb; } stop() { this.did.push('stop'); } getSampleRate() { return 16000; } }
let Native = NativeMic;

const realLoad = Module._load;
Module._load = function load(request) {
  if (request === 'electron') return { app: { getAppPath: () => repoRoot, isPackaged: false, isReady: () => false } };
  if (request.endsWith('.node') || request.includes('native-module')) {
    return { getHardwareId: () => 'test', verifyGumroadKey: async () => '', getInputDevices: () => [], getOutputDevices: () => [], SystemAudioCapture: class {}, MicrophoneCapture: function make(id) { return new Native(id); } };
  }
  return realLoad.apply(this, arguments);
};
const { MicrophoneCapture } = require(path.join(repoRoot, 'dist-electron/electron/audio/MicrophoneCapture.js'));
const { defaultInputDecision } = require(path.join(repoRoot, 'dist-electron/electron/audio/defaultInputFollow.js'));
Module._load = realLoad;

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const pass = async (ms) => { mock.timers.tick(ms); await settle(); };
/** What became of a promise so far. */
const state = async (p) => { let s = 'waiting'; p.then(() => { s = 'done'; }, (e) => { s = e.message; }); await settle(); return s; };

beforeEach(() => {
  mics = []; Native = NativeMic;
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  for (const k of ['log', 'warn', 'error']) mock.method(console, k, () => {});
});
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

// ── the wrapper ─────────────────────────────────────────────────────────────

function microphone(id = 'usb') {
  const mic = new MicrophoneCapture(id);
  const told = [];
  for (const e of ['start', 'stop']) mic.on(e, () => told.push(e));
  mic.on('error', (e) => told.push(`error: ${e.message}`));
  mic.on('data', () => told.push('sound'));
  return { mic, told };
}

describe('the wrapper', () => {
  test('start() is over before the microphone is open', async () => {
    const { mic, told } = microphone();
    mic.start();
    assert.equal(await state(mic.whenOpen()), 'waiting');
    mics[0].opens();
    assert.equal(await state(mic.whenOpen()), 'done');
    mics[0].cb(null, Buffer.alloc(640));
    await pass(20_000);
    mics[0].cb(null, Buffer.alloc(640));
    assert.deepEqual(told.filter((t) => !t.includes('stopped delivering')), ['start', 'sound', 'sound'], 'the limit is over once it is open');
  });

  test('one that cannot be opened: told once, stopped after that, and it can be started again', async () => {
    const { mic, told } = microphone();
    mic.on('error', () => told.push(`stopped by then: ${mics[0].did.includes('stop on the main thread')}`));
    mic.start();
    const open = mic.whenOpen();
    mics[0].fails('the device is in use');
    assert.equal(await state(open), 'the device is in use');
    assert.deepEqual(told, ['start', 'error: the device is in use', 'stopped by then: false']);
    assert.deepEqual(mics[0].did, ['opening', 'stop on the main thread']);
    await mic.retargetDevice(null);
    mic.start(); mics[1].opens();
    assert.equal(await state(mic.whenOpen()), 'done');
    assert.deepEqual([mics[1].id, mics.length], ['default', 2]);
  });

  test('one that never opens counts as failed after 15 s, and changes nothing when it opens after all', async () => {
    const { mic, told } = microphone();
    mic.start();
    await pass(14_900);
    assert.deepEqual(told, ['start']);
    await pass(200);
    assert.equal(await state(mic.whenOpen()), 'The microphone did not open within 15 s');
    mics[0].opens(); await settle();
    assert.deepEqual(told, ['start', 'error: The microphone did not open within 15 s']);
    assert.equal(mics[0].did[1], 'stop on the main thread');
  });

  test('stopped while it opens: nobody waits on, no error, and the stop is over when it is closed', async () => {
    for (const later of ['opens', 'fails']) {
      mics = [];
      const { mic, told } = microphone();
      mic.start();
      const open = mic.whenOpen();
      const stop = mic.destroy();
      assert.equal(await state(open), 'done', later);
      assert.deepEqual([await state(stop), mics[0].did], ['waiting', ['opening', 'stop']]);
      mics[0][later](); await settle(); await pass(20_000);
      assert.equal(await state(stop), 'waiting');
      mics[0].closes();
      assert.equal(await state(stop), 'done');
      assert.ok(!told.some((t) => t.startsWith('error')), `${later}: ${told}`);
    }
  });

  test('a stream that breaks is closed beside the main thread too', async () => {
    const { mic } = microphone();
    mic.start(); mics[0].opens(); await settle();
    mics[0].cb(new Error('unplugged')); await settle();
    assert.deepEqual(mics[0].did, ['opening', 'open', 'stop']);
  });

  test('it says which device is open, and nothing while none is', async () => {
    NativeMic.prototype.getDeviceName = function name() { return this.did.includes('open') ? 'MacBook Air Microphone' : ''; };
    try {
      const { mic } = microphone(null);
      const said = [mic.getOpenDeviceName()];
      mic.start(); said.push(mic.getOpenDeviceName());
      mics[0].opens(); await settle(); said.push(mic.getOpenDeviceName());
      mics[0].cb(new Error('unplugged')); said.push(mic.getOpenDeviceName());
      assert.deepEqual(said, ['', '', 'MacBook Air Microphone', '']);
    } finally { delete NativeMic.prototype.getDeviceName; }
    const { mic } = microphone(null);
    mic.start(); mics[1].opens(); await settle();
    assert.equal(mic.getOpenDeviceName(), '', 'an older native module cannot say');
  });

  test('an older native module opens in start() and has only stop()', async () => {
    Native = OldNativeMic;
    const { mic, told } = microphone();
    mic.start();
    assert.equal(await state(mic.whenOpen()), 'done');
    assert.equal(await state(mic.destroy()), 'done');
    assert.deepEqual([mics[0].did, told], [['stop'], ['start', 'stop']]);
  });
});

// ── main.ts ─────────────────────────────────────────────────────────────────

describe('the notice "No audio from your microphone" (#886)', () => {
  /** The watchdog of wireMicCapture, around a real wrapper. */
  function watched(fields = {}) {
    const body = methodBody(main, 'wireMicCapture');
    const part = body.slice(body.indexOf('const STUCK_WATCHDOG_MS'), body.indexOf('let lastChunkAt'));
    assert.ok(part.includes("capture.on('start'"), 'the watchdog is still there');
    const { code } = transformSync(`function wire(capture, prefix, chunkCount) { ${part} }`, { loader: 'ts', target: 'es2022' });
    const { mic } = microphone(); const banners = [];
    const app = { microphoneCapture: mic, isMeetingActive: true, sendAudioCaptureFailed: (b) => banners.push(b.message), ...fields };
    new Function('console', `${code}; return wire;`)(quiet).call(app, mic, '', 0);
    return { mic, banners };
  }
  const SILENT = 'No audio from your microphone for 12s. Check it is unmuted and not in use by another app.';

  test('not while it opens, and not for one that never opens: that one has its own error', async () => {
    const { mic, banners } = watched(); mic.start();
    await pass(15_000); await pass(60_000);
    assert.deepEqual([await state(mic.whenOpen()), banners], ['The microphone did not open within 15 s', []]);
  });

  test('one that is open and stays silent is told 12 s after it opened', async () => {
    const { mic, banners } = watched(); mic.start();
    await pass(10_000); mics[0].opens(); await settle();
    await pass(11_999); assert.deepEqual(banners, []);
    await pass(1); assert.deepEqual(banners, [SILENT]);
  });

  test('stopped while it opens, or by the end of the meeting: nothing is told later', async () => {
    const a = watched(); a.mic.start(); a.mic.stop(); mics[0].opens(); await settle(); await pass(60_000);
    const b = watched(); b.mic.start(); b.mic.__disarmStuckWatchdog(); mics[1].opens(); await settle(); await pass(60_000);
    assert.deepEqual([a.banners, b.banners], [[], []]);
  });

  // A microphone that broke in the meeting: its recovery says nothing before the third try
  // has failed, 50 to 65 s later when each one hangs.
  test('opened again by a recovery: one that hangs is told 12 s after its start, unless a warning is up', async () => {
    const recovery = (warned) => ({ _micRecoveryInProgress: true, _captureRecovery: { isArmed: () => warned } });
    const hangs = watched(recovery(false)); hangs.mic.start();
    await pass(11_999); assert.deepEqual(hangs.banners, []);
    await pass(60_000); assert.deepEqual(hangs.banners, [SILENT]);
    const warned = watched(recovery(true)); warned.mic.start(); await pass(60_000);
    const refused = watched(recovery(false)); refused.mic.start(); mics[2].fails(); await settle(); await pass(60_000);
    const late = watched(recovery(false)); late.mic.start(); await pass(10_000); mics[3].opens(); await settle(); await pass(11_999);
    assert.deepEqual([warned.banners, refused.banners, late.banners], [[], [], []]);
    await pass(1); assert.deepEqual(late.banners, [SILENT]);
  });
});

const METHODS = ['startCaptureChannels', 'whenMicFailsToOpen', 'setupMicRecoveryHandler', 'restartCapturesAfterResume', 'startAudioTest', '_startAudioTestImpl', 'stopAudioTest',
  'reconfigureAudio', 'normalizeDeviceId', 'normalizeDeviceName', 'isBluetoothInputName', 'getEffectiveOutputDeviceName', 'checkSameInputOutputDevice', 'pickFallbackInputDevice', 'findBuiltInInputDevice', 'startDefaultInputWatcher'];

for (const platform of ['darwin', 'win32']) {
  const inputs = [{ id: 'usb', name: 'usb' }, { id: 'desk', name: 'desk' }];

  function rig({ picked = 'usb', recovers = false, defaultName = async () => 'usb', fields = {} } = {}) {
    const d = { banners: [], failed: [], devices: [], hears: 0, systems: [], stt: 0 };
    class SystemAudioCapture extends EventEmitter {
      constructor(id) { super(); this.id = id; this.did = []; d.systems.push(this); }
      start() { this.did.push(`start, mic ${mics.at(-1)?.did.at(-1)}`); }
      async stop() { this.did.push('stop'); }
      async destroy() { this.did.push('destroy'); }
    }
    const scope = {
      console: quiet, process: { platform }, MicrophoneCapture, SystemAudioCapture, resolveRequestedInputDevice, defaultInputDecision,
      isInternalCaptureDevice: () => false, isBuiltInMicrophoneName: () => false,
      AudioDevices: { list: async () => inputs }, loadNativeModule: () => ({ getDefaultInputDeviceId: () => assert.fail('asked on the main thread'), defaultInputDeviceIdInBackground: defaultName }),
      ensureMacMicrophoneAccess: async () => true, resolveMacSystemAudioCapability: async () => ({ effectiveDenied: false }),
      formatPermissionMessage: String, permissionTitleKey: String, MIC_GAVE_UP_MESSAGE: 'gave up', SYSTEM_AUDIO_GAVE_UP_MESSAGE: 'gave up',
    };
    const { code } = transformSync(`class X {${METHODS.map((m) => methodBody(main, m)).join('\n')}\n}`, { loader: 'ts', target: 'es2022' });
    const X = new Function(...Object.keys(scope), `${code}; return X;`)(...Object.values(scope));
    d.app = Object.assign(Object.create(X.prototype), {
      isMeetingActive: true, _meetingGeneration: 1, _isQuitting: false, _meetingWithoutAudio: true, _lastRequestedInputDeviceId: picked ?? undefined,
      _micRecoveryInProgress: false, _micRecoveryAttempts: 0, _defaultInputWatcherInterval: null, _lastObservedDefaultInputId: '', _defaultInputGone: false,
      _audioTestStarting: false, _audioTestNext: null, _audioTestEpoch: 0, _audioTestSystemProbeTimer: null, audioTestCapture: null, audioTestSystemCapture: null,
      settingsWindowHelper: { getSettingsWindow: () => null }, getWindowHelper: () => ({ getLauncherWindow: () => null, getOverlayWindow: () => null }), sendToWindow() {},
      microphoneCapture: null, systemAudioCapture: null, googleSTT: { start() { d.stt++; } }, googleSTT_User: { start() { d.stt++; } }, listAudioDevices: async () => [inputs, []],
      meetingAudio: { captureFailed: (channel, e) => d.failed.push(`${channel}: ${e.message}`), device() {}, deviceChanged() {} }, noteMicDevice() {},
      sendAudioCaptureFailed: (b) => d.banners.push(`${b.channel}: ${b.message}`), sendSystemAudioPermissionDenied() {},
      broadcastDeviceSelection: (b) => { if (b.fellBack) d.devices.push(`${b.kind}: ${b.requested} -> ${b.actual}`); },
      setMeetingWithoutAudio(v) { this._meetingWithoutAudio = v; }, meetingHearsNow: () => { d.hears++; },
      wireSystemCapture() {}, wireMicCapture(c) { c.on('error', () => {}); if (recovers) this.setupMicRecoveryHandler(); }, createSTTProvider: () => ({ start() { d.stt++; } }), sttClientsReplaced() {},
      ...fields,
    });
    /** A meeting's microphone and system audio, not started. */
    d.begin = ({ system = true } = {}) => {
      d.app.microphoneCapture = new MicrophoneCapture(picked); d.app.wireMicCapture(d.app.microphoneCapture);
      if (system) d.app.systemAudioCapture = new SystemAudioCapture();
      return d.app.startCaptureChannels('test');
    };
    /** What the end of a meeting does to them. */
    d.over = () => { const a = d.app; a.isMeetingActive = false; a._meetingGeneration++; void a.microphoneCapture?.destroy(); void a.systemAudioCapture?.destroy(); a.microphoneCapture = a.systemAudioCapture = null; };
    return d;
  }

  describe(`${platform}: a meeting starts`, () => {
    const BANNER = 'mic: Microphone failed to start. The meeting continues with system audio only.';

    test('both channels are started at once; a microphone that then fails is told, and the rest goes on', async () => {
      const d = rig();
      assert.deepEqual(d.begin(), { mic: true, system: true });
      assert.deepEqual([d.stt, d.hears, d.banners], [2, 1, []]);
      mics[0].fails(); await settle();
      assert.deepEqual([d.banners, d.failed, d.systems[0].did], [[BANNER], ['mic: busy'], ['start, mic opening']]);
    });

    test('a start goes through here twice: the failure is told once, and that of the next start again', async () => {
      const d = rig(); d.begin(); d.app.startCaptureChannels('again');
      mics[0].fails(); await settle();
      assert.deepEqual([mics.length, d.banners, d.failed], [1, [BANNER], ['mic: busy']]);
      d.app.startCaptureChannels('later'); mics[1].fails(); await settle();
      assert.equal(d.banners.length, 2);
    });

    test('not told: one that opens, one of a meeting that is over, one that was replaced', async () => {
      const opens = rig(); opens.begin(); mics[0].opens(); await settle();
      const over = rig(); over.begin(); over.app.isMeetingActive = false; mics[1].fails(); await settle();
      const other = rig(); other.begin(); other.app.microphoneCapture = new MicrophoneCapture('desk'); mics[2].fails(); await settle();
      for (const d of [opens, over, other]) assert.deepEqual([d.banners, d.failed], [[], []]);
    });

    test('without system audio the meeting hears nothing until the microphone is open', async () => {
      const d = rig(); d.begin({ system: false }); await settle();
      assert.deepEqual([d.app._meetingWithoutAudio, d.hears], [true, 0]);
      mics[0].opens(); await settle();
      assert.deepEqual([d.app._meetingWithoutAudio, d.hears], [false, 1]);
      const fails = rig(); fails.begin({ system: false }); mics[1].fails(); await settle();
      const over = rig(); over.begin({ system: false }); over.over(); over.app.isMeetingActive = true; mics[2].opens(); await settle();
      for (const x of [fails, over]) assert.deepEqual([x.app._meetingWithoutAudio, x.hears], [true, 0]);
    });
  });

  describe(`${platform}: a microphone that broke is opened again`, () => {
    async function broke(options) {
      const d = rig({ recovers: true, ...options }); d.begin(); mics[0].opens(); await settle();
      mics[0].cb(new Error('unplugged')); await settle(); mics[0].closes?.(); await pass(1500);
      assert.equal(mics.length, 2); d.systems[0].did.length = 0;
      return d;
    }

    test('it waits until the microphone is open, and system audio starts after that', async () => {
      const d = await broke();
      assert.deepEqual([d.systems[0].did, d.app._micRecoveryInProgress], [[], true]);
      mics[1].opens(); await settle();
      assert.deepEqual([d.systems[0].did, d.app._micRecoveryInProgress, d.app._micRecoveryAttempts], [['start, mic open'], false, 0]);
    });

    test('the picked one fails, or never opens: the default one, and the user is told', async () => {
      for (const how of ['fails', 'never']) {
        mics = [];
        const d = await broke();
        if (how === 'fails') mics[1].fails(); else await pass(15_100);
        await settle();
        assert.deepEqual([mics.length, mics[2]?.id, d.devices], [3, 'default', []], how);
        mics[2].opens(); await settle();
        assert.deepEqual([d.devices, d.app._lastRequestedInputDeviceId, d.app._micRecoveryInProgress], [['input: usb -> default'], undefined, false], how);
      }
    });

    test('three that fail: it gives up, says so once and plays on with system audio', async () => {
      const d = await broke({ picked: null });
      for (const n of [1, 2, 3]) { assert.equal(mics.length, n + 1); mics[n].fails(); await settle(); await pass(1500); }
      assert.deepEqual([d.banners, d.app._micRecoveryInProgress, mics.length], [['mic: gave up'], false, 4]);
      assert.equal(d.systems[0].did.length, 1);
    });

    test('the meeting ends, or another microphone takes over, while it opens: nothing more is opened', async () => {
      for (const later of ['opens', 'fails']) for (const how of ['over', 'other']) {
        mics = [];
        const d = await broke(); const own = new MicrophoneCapture('desk');
        if (how === 'over') d.over(); else { void d.app.microphoneCapture.destroy(); d.app.microphoneCapture = own; }
        mics[1][later](); await settle(); await pass(1500);
        assert.deepEqual([mics.length, d.app.microphoneCapture, d.app._micRecoveryInProgress, d.banners, d.devices], [2, how === 'over' ? null : own, false, [], []], `${later} / ${how}`);
      }
    });

    test('the same while the default one opens: the user is not told of a microphone nobody uses', async () => {
      const d = await broke(); mics[1].fails(); await settle(); assert.equal(mics.length, 3);
      d.over(); await settle();
      assert.deepEqual([d.devices, d.app._micRecoveryInProgress, d.systems[0].did], [[], false, ['destroy']]);
    });
  });

  describe(`${platform}: other places that open one`, () => {
    test('after a wake-up: a microphone that fails later is told', async () => {
      const d = rig({ fields: { _meetingWithoutAudio: false } }); d.app.microphoneCapture = new MicrophoneCapture('usb');
      await d.app.restartCapturesAfterResume(); assert.deepEqual(d.banners, []);
      mics[0].fails(); await settle();
      assert.deepEqual([d.banners, d.failed], [['mic: Microphone did not restart after wake. Close other apps using the mic, then restart the meeting.'], ['mic: busy']]);
    });

    test('another microphone is picked while the old one closes: the last pick is the only one opened', async () => {
      const d = rig(); d.begin(); mics[0].opens(); await settle();
      const first = d.app.reconfigureAudio('desk', null); await settle();
      const second = d.app.reconfigureAudio(null, null); await settle(); await second;
      assert.deepEqual(mics.map((m) => m.id), ['usb', 'default']);
      mics[0].closes(); await first; await settle();
      assert.deepEqual([mics.map((m) => m.id), d.app._lastRequestedInputDeviceId], [['usb', 'default'], undefined]);
    });

    test('the meeting ends, or another begins, while the old one closes: nothing is opened', async () => {
      for (const next of [false, true]) {
        mics = [];
        const d = rig(); d.begin(); mics[0].opens(); await settle();
        const change = d.app.reconfigureAudio('desk', null); await settle();
        d.over(); if (next) d.app.isMeetingActive = true;
        mics[0].closes(); await change;
        assert.deepEqual([mics.length, d.app.microphoneCapture], [1, null], `next: ${next}`);
      }
    });

    test('the meeting ends while system audio is asked about: no capture is made for it', async () => {
      const d = rig(); d.begin(); mics[0].opens(); await settle();
      d.systems[0].destroy = async () => { d.over(); };
      const change = d.app.reconfigureAudio('desk', null); await settle(); mics[0].closes?.(); await change;
      assert.deepEqual([d.systems.length, d.app.systemAudioCapture, d.app.microphoneCapture], [1, null, null]);
    });

    test('the test in Settings: the default one when the picked one fails, none when Settings was closed', async () => {
      const d = rig({ fields: { isMeetingActive: false } });
      const run = d.app.startAudioTest('usb'); await settle();
      assert.equal(await state(run), 'waiting');
      mics[0].fails(); await settle();
      assert.deepEqual(mics.map((m) => m.id), ['usb', 'default']);
      mics[1].opens(); await run; d.app.stopAudioTest(); await settle();
      assert.equal(mics[1].did.at(-1), 'stop');

      for (const later of ['opens', 'fails']) {
        mics = [];
        const closed = d.app.startAudioTest('usb'); await settle();
        d.app.stopAudioTest(); mics[0][later](); await closed; await settle();
        assert.deepEqual([mics.length, d.app.audioTestCapture], [1, null], later);
      }
      mics = [];
      const none = d.app.startAudioTest('usb'); await settle(); mics[0].fails(); await settle(); mics[1].fails('none works');
      await assert.rejects(none, /none works/);
    });

    test('dictation: the default one when the saved one fails', async () => {
      const src = readSource('electron/services/dictation/wireDictation.ts');
      const fn = src.slice(src.indexOf('async function openMicrophone('), src.indexOf('/** The last notice'));
      const { code } = transformSync(fn, { loader: 'ts', target: 'es2022' });
      const open = new Function('require', 'console', `${code}; return openMicrophone;`)(() => ({ MicrophoneCapture }), quiet);
      const got = open({ inputDeviceId: () => 'usb' }, { onAudio() {}, onError() {} }); await settle();
      assert.equal(await state(got), 'waiting');
      mics[0].fails(); await settle();
      assert.deepEqual([mics.length, mics[1].id], [2, 'default']);
      mics[1].opens(); await got;
    });
  });

  describe(`${platform}: the default microphone is slow to say its name`, () => {
    async function watched() {
      const asked = []; const errors = [];
      const d = rig({ picked: null, defaultName: () => new Promise((r) => asked.push(r)) });
      d.app.microphoneCapture = Object.assign(new EventEmitter(), { isSilent: () => false, getOpenDeviceName: () => '' });
      d.app.microphoneCapture.on('error', (e) => errors.push(e.message));
      d.app.startDefaultInputWatcher(); await settle();
      return Object.assign(d, { asked, errors, says: async (name) => { asked.at(-1)(name); await settle(); } });
    }

    test('one question at a time, and the first answer is only where it starts', async () => {
      const d = await watched();
      for (let i = 0; i < 3; i++) await pass(4000);
      assert.equal(d.asked.length, 1);
      await d.says('usb');
      assert.deepEqual([d.app._lastObservedDefaultInputId, d.errors], ['usb', []]);
      await pass(4000); await pass(4000);
      assert.equal(d.asked.length, 2);
      await d.says('desk'); // listed, then asked again
      assert.equal(d.asked.length, 3);
      await d.says('desk');
      assert.deepEqual(d.errors, ['Default microphone changed to "desk"']);
    });

    test('an answer after the meeting is over changes nothing', async () => {
      const first = await watched(); clearInterval(first.app._defaultInputWatcherInterval); first.app._defaultInputWatcherInterval = null;
      await first.says('usb');
      assert.equal(first.app._lastObservedDefaultInputId, '');
      const later = await watched(); await later.says('usb'); await pass(4000);
      later.app.microphoneCapture = null; later.app._defaultInputGone = true; await later.says('desk');
      assert.deepEqual([later.app._lastObservedDefaultInputId, later.errors], ['usb', []], 'there is no microphone to open again');
    });
  });
}

// ── the native side, the same code on both systems ──────────────────────────

describe('lib.rs', () => {
  const rust = readSource('native-module/src/lib.rs');
  const part = (name) => { const at = rust.indexOf(`impl ${name} {`); return rust.slice(at, rust.indexOf('\nimpl ', at + 10)); };

  test('the microphone is opened, played and closed on its own thread only', () => {
    const mic = part('MicrophoneCapture');
    const spawned = mic.indexOf('self.capture_thread.spawn(move |ending| {');
    for (const call of ['MicrophoneStream::new(', 'input.play()', 'input.pause()', 'drop(input)']) {
      assert.equal(rust.split(call).length, 2, `${call} once`);
      assert.ok(mic.indexOf(call) > spawned, call);
    }
  });

  test('the name of the device is there as soon as the microphone counts as open', () => {
    const mic = part('MicrophoneCapture');
    const named = mic.indexOf('*name = input.device_name().to_string();');
    assert.ok(named > mic.indexOf('MicrophoneStream::new(') && named < mic.indexOf('opened.resolve(|_| Ok(()));', named));
    assert.match(readSource('native-module/index.d.ts'), /export declare class MicrophoneCapture \{[^}]*getDeviceName\(\): string/);
  });

  test('system audio opens after the microphone: claimed before start() returns, waited for on its own thread', () => {
    const mic = part('MicrophoneCapture');
    const claim = mic.indexOf('microphone::Opening::begin()');
    assert.ok(claim > mic.indexOf('pub fn start') && claim < mic.indexOf('self.capture_thread.spawn('));
    assert.ok(mic.indexOf('release(&opening);') > mic.indexOf('input.play()'), 'given up once it plays');
    const system = part('SystemAudioCapture');
    const waits = system.indexOf('microphone::wait_until_open(&stop_signal);');
    const thread = system.indexOf('self.capture_thread.spawn(move |ending| {');
    assert.ok(waits > thread && !system.slice(thread, waits).includes('speaker::'), 'before it touches the device');
  });
});
