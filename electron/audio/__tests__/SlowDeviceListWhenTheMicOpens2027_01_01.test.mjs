// A sound device that is slow to answer held the whole app as a meeting started and at
// every switch of the microphone: reconfigureAudio listed the devices up to six times
// on the main thread, and so did the default-microphone watcher, the check for the
// Bluetooth call mode and the microphone recovery (2027-01-01, after
// SlowDeviceListInAMeeting2027_01_01.test.mjs, which has the rest of a meeting).
//
// The real methods of main.ts run here, on macOS and on Windows. Their AudioDevices has
// no list for the main thread (a call to it fails the test), and the one from the worker
// thread answers only when it is told to: a lot can happen in that wait.
//
// Run: node --test electron/audio/__tests__/SlowDeviceListWhenTheMicOpens2027_01_01.test.mjs

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { isInternalCaptureDevice, resolveRequestedInputDevice } from '../audioDeviceSelection.mjs';
import { methodBody, readSource } from '../../utils/__tests__/_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const main = readSource('electron/main.ts');
const compiled = (file) => {
  const module = { exports: {} };
  new Function('module', 'exports', 'require', transformSync(readSource(file), { loader: 'ts', format: 'cjs' }).code)(module, module.exports, () => ({}));
  return module.exports;
};
const { defaultInputDecision } = compiled('electron/audio/defaultInputFollow.ts');
const { isBuiltInMicrophoneName } = compiled('electron/audio/builtInMicrophone.ts');
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

const PLATFORMS = {
  darwin: { builtIn: 'MacBook Air Microphone', speakers: { id: 'BuiltInSpeakerDevice', name: 'MacBook Air Speakers' }, buds: { id: 'AA-BB:output', name: 'AirPods Pro' } },
  win32: { builtIn: 'Microphone Array (Realtek(R) Audio)', speakers: { id: '{0.0.0}.{a1}', name: 'Speakers (Realtek(R) Audio)' }, buds: { id: '{0.0.0}.{b2}', name: 'Headphones (AirPods Pro)' } },
};
const mic = (name) => ({ id: name, name });

/** A meeting with the real methods. `d.answer()` lets the lists that were asked for so far come in. */
function meeting(platform, { inputs, defaultOutput = 'speakers', defaultInput = PLATFORMS[platform].builtIn, fields = {} } = {}) {
  const here = PLATFORMS[platform];
  const d = {
    inputs: inputs ?? [mic(here.builtIn), mic('AirPods Pro'), mic('USB Headset')], outputs: [here.speakers, here.buds],
    defaultOutput: here[defaultOutput].id, defaultInput, asked: [], waiting: [], said: [], told: [], opened: [],
    async answer() { while (d.waiting.length) { d.waiting.splice(0).forEach((go) => go()); await settle(); } },
  };
  class Capture extends EventEmitter {
    constructor(id) { super(); this.id = id; this.destroyed = false; }
    start() { d.opened.push([this.kind, this.id ?? 'default']); this.openOn = this.id ?? d.defaultInput; }
    getOpenDeviceName() { return this.openOn ?? ''; }
    async whenOpen() {}
    async stop() {}
    async destroy() { this.destroyed = true; }
    async retargetDevice(id) { this.id = id ?? undefined; }
    isSilent() { return false; }
    getNativeSampleRate() { return d.rate ?? 48000; }
    getSampleRate() { return 16000; }
    getChannelCount() { return 1; }
  }
  class SystemAudioCapture extends Capture { kind = 'system'; }
  class MicrophoneCapture extends Capture { kind = 'mic'; }
  const onMain = () => assert.fail('the devices were listed on the main thread');
  const log = (...a) => d.said.push(a.join(' '));
  const scope = {
    AudioDevices: {
      getInputDevices: onMain, getOutputDevices: onMain,
      list: (kind) => new Promise((done) => { d.asked.push(kind); d.waiting.push(() => done(kind === 'output' ? d.outputs : [mic('default'), ...d.inputs])); }),
    },
    SystemAudioCapture, MicrophoneCapture, process: { platform }, console: { log, info: log, warn: log, error: log },
    loadNativeModule: () => ({ getDefaultOutputDeviceId: () => d.defaultOutput, getDefaultInputDeviceId: () => d.defaultInput, getMicUsers: () => [] }),
    resolveMacSystemAudioCapability: async () => ({ effectiveDenied: false }), resolveRequestedInputDevice, isInternalCaptureDevice, isBuiltInMicrophoneName, defaultInputDecision,
    MIC_GAVE_UP_MESSAGE: 'gave up', SYSTEM_AUDIO_GAVE_UP_MESSAGE: 'gave up', formatPermissionMessage: (r) => r, permissionTitleKey: (r) => r,
    require: () => ({ meetingAppInputDevice: () => d.callApp, deviceToFollow: ({ target }) => target }), SettingsManager: { getInstance: () => ({ get: () => true }) },
  };
  const NAMES = ['normalizeDeviceId', 'normalizeDeviceName', 'isBluetoothInputName', 'getEffectiveOutputDeviceName', 'checkSameInputOutputDevice', 'pickFallbackInputDevice', 'findBuiltInInputDevice',
    'followedInputDeviceId', 'listAudioDevices', 'reconfigureAudio', 'switchMeetingInputDevice', 'startDefaultInputWatcher', 'setupMicRecoveryHandler'];
  const { code } = transformSync(`class X {${NAMES.map((m) => methodBody(main, m)).join('\n')}\n}`, { loader: 'ts', target: 'es2022' });
  const X = new Function(...Object.keys(scope), `${code}; return X;`)(...Object.values(scope));
  d.app = Object.assign(new X(), {
    isMeetingActive: true, _meetingGeneration: 1, _isQuitting: false, _deviceLists: Promise.resolve(), _inputSwitchChain: Promise.resolve(),
    _defaultInputWatcherInterval: null, _lastObservedDefaultInputId: '', _defaultInputGone: false, _micRecoveryAttempts: 0, _micRecoveryInProgress: false,
    systemAudioCapture: null, microphoneCapture: null, meetingAudio: { device() {}, deviceChanged: (kind) => d.told.push(['changed', kind]) }, noteMicDevice() {},
    wireSystemCapture() {}, wireMicCapture() { this.setupMicRecoveryHandler(); }, sendAudioCaptureFailed: (b) => d.told.push(['failed', b.message]),
    broadcastDeviceSelection: (b) => { if (b.fellBack) d.told.push(['fell back', b.kind, b.requested, b.actual]); },
    startCaptureChannels() { this.microphoneCapture?.start(); this.systemAudioCapture?.start(); }, ...fields,
  });
  d.mics = () => d.opened.filter(([kind]) => kind === 'mic').map(([, id]) => id);
  return d;
}
/** The answers of a call that waits for lists. */
async function through(d, call) { let done = false; const p = call().then((v) => { done = true; return v; }); await settle(); assert.equal(done, false, 'it waits for the lists'); await d.answer(); return p; }

for (const platform of Object.keys(PLATFORMS)) {
  const { builtIn, buds, speakers } = PLATFORMS[platform];

  describe(`${platform}: the devices of a meeting`, () => {
    test('one list of each, beside the main thread, and the same microphone as before', async () => {
      for (const [input, output, opened, more = {}] of [
        [null, null, 'default'],
        ['USB Headset', null, 'USB Headset'],
        ['USB Headset', speakers.id, 'USB Headset'],
        [null, buds.id, builtIn], // the default one would put the headphones into call mode
        [null, null, builtIn, { defaultOutput: 'buds' }],
        ['AirPods Pro', null, builtIn],
        ['Unplugged Mic', null, 'default'],
        // One device on both sides, and no built-in one. Windows names the sides differently.
        ['AirPods Pro', buds.id, platform === 'darwin' ? 'default' : 'AirPods Pro', { inputs: [mic('AirPods Pro'), mic('USB Headset')] }],
      ]) {
        const d = meeting(platform, more);
        await through(d, () => d.app.reconfigureAudio(input, output));
        assert.deepEqual(d.asked, ['input', 'output'], `${input} / ${output}`);
        assert.deepEqual(d.opened, [['mic', opened], ['system', output ?? 'default']], `${input} / ${output}`);
        assert.deepEqual(d.told, input === 'Unplugged Mic' ? [['fell back', 'input', input, 'default'], ['fell back', 'input', input, 'default']] : []);
      }
    });

    test('a meeting that ends, or another that began, while they are listed: nothing is built', async () => {
      for (const change of [(a) => { a.isMeetingActive = false; }, (a) => { a._meetingGeneration++; }]) {
        const d = meeting(platform);
        const call = d.app.reconfigureAudio('USB Headset', null);
        await settle(); change(d.app); await d.answer(); await call;
        assert.deepEqual([d.opened, d.app.microphoneCapture, d.app.systemAudioCapture, d.app._lastRequestedInputDeviceId], [[], null, null, undefined]);
      }
    });

    test('two requests: the last one is what the meeting ends up with', async () => {
      const d = meeting(platform);
      const first = d.app.reconfigureAudio(null, null);
      const second = d.app.reconfigureAudio('USB Headset', null);
      await settle();
      assert.deepEqual(d.asked, ['input', 'output'], 'the second waits for its turn');
      await d.answer(); await Promise.all([first, second]);
      assert.equal(d.app.microphoneCapture.id, 'USB Headset');
      assert.equal(d.app._lastRequestedInputDeviceId, 'USB Headset');
    });

    test('the microphone is switched as the picked output goes: the output that was let go of does not come back', async () => {
      const d = meeting(platform, { fields: { _lastRequestedOutputDeviceId: buds.id } });
      const call = d.app.switchMeetingInputDevice('USB Headset');
      await settle(); d.app._lastRequestedOutputDeviceId = undefined; await d.answer();
      assert.equal(await call, true);
      assert.equal(d.app._lastRequestedOutputDeviceId, undefined);
      assert.deepEqual(d.opened, [['mic', 'USB Headset'], ['system', 'default']]);
    });

    test("the call app's microphone is looked up beside the main thread", async () => {
      const d = meeting(platform); d.callApp = 'usb headset';
      assert.equal(await through(d, () => d.app.followedInputDeviceId(null)), 'usb headset');
      d.callApp = 'Virtual Mic';
      assert.equal(await through(d, () => d.app.followedInputDeviceId('default')), 'default', 'not one of ours to open');
      assert.deepEqual(d.asked, ['input', 'input']);
      d.callApp = null;
      assert.equal(await d.app.followedInputDeviceId(null), null, 'no call app: nothing is listed');
      assert.equal(await d.app.followedInputDeviceId('USB Headset'), 'USB Headset', "the user's pick: nothing is listed");
    });
  });

  describe(`${platform}: the default microphone changes`, () => {
    beforeEach(() => mock.timers.enable({ apis: ['setInterval', 'setTimeout'] }));
    afterEach(() => mock.timers.reset());

    async function watched({ silent = false, openOn, ...options } = {}) {
      const d = meeting(platform, options);
      const errors = [];
      const on = openOn ?? d.defaultInput;
      d.app.microphoneCapture = Object.assign(new EventEmitter(), { isSilent: () => silent, getOpenDeviceName: () => on });
      d.app.microphoneCapture.on('error', (e) => errors.push(e.message));
      d.app.startDefaultInputWatcher(); await settle();
      return Object.assign(d, { errors, look: async () => { mock.timers.tick(4000); await settle(); } });
    }

    test('one list, beside the main thread, however long it takes; then the new one is opened', async () => {
      const d = await watched();
      await d.look();
      assert.deepEqual(d.asked, [], 'nothing is listed while it stays');
      d.defaultInput = 'USB Headset';
      await d.look(); await d.look(); await d.look();
      assert.deepEqual([d.asked, d.errors], [['input'], []]);
      await d.answer();
      assert.deepEqual(d.errors, ['Default microphone changed to "USB Headset"']);
      await d.look(); await d.answer();
      assert.equal(d.errors.length, 1, 'once');
      assert.deepEqual(d.asked, ['input']);
    });

    test('headphones with a microphone: the meeting stays on the built-in one, and takes theirs when it is the only one', async () => {
      const d = await watched(); d.defaultInput = 'AirPods Pro';
      await d.look(); await d.answer();
      assert.deepEqual([d.errors, d.told], [[], [['changed', 'input']]]);
      const only = await watched({ inputs: [mic('AirPods Pro')], defaultInput: 'Old Mic' }); only.defaultInput = 'AirPods Pro';
      await only.look(); await only.answer();
      assert.equal(only.errors.length, 1);
    });

    // It was opened a second time, which also stops system audio for 1.5 s: with real
    // AirPods 1.8 s of the other side were lost each time they left (2027-01-01).
    test('headphones that join and leave: the built-in one was open all along, and is not opened again', async () => {
      const d = await watched();
      for (const now of ['AirPods Pro', builtIn, 'AirPods Pro', builtIn]) { d.defaultInput = now; await d.look(); await d.answer(); }
      assert.deepEqual([d.errors, d.told.length], [[], 4]);
      d.defaultInput = 'USB Headset'; await d.look(); await d.answer();
      assert.deepEqual(d.errors, ['Default microphone changed to "USB Headset"'], 'another one is still followed');
    });

    test('it is opened again when it has gone silent, or when nobody can say which one is open', async () => {
      for (const more of [{ silent: true }, { openOn: '' }]) {
        const d = await watched(more);
        for (const now of ['AirPods Pro', builtIn]) { d.defaultInput = now; await d.look(); await d.answer(); }
        assert.deepEqual(d.errors, [`Default microphone changed to "${builtIn}"`], JSON.stringify(more));
      }
    });

    test('the default one is unplugged: the next one is opened by the recovery, and not once more by this', async () => {
      const d = meeting(platform, { defaultInput: 'USB Headset' });
      await through(d, () => d.app.reconfigureAudio(null, null)); d.app.microphoneCapture.start(); d.opened.length = 0;
      d.app.startDefaultInputWatcher(); await settle();
      d.defaultInput = builtIn; d.app.microphoneCapture.emit('error', new Error('unplugged'));
      for (let i = 0; i < 6; i++) { await settle(); mock.timers.tick(2000); await settle(); await d.answer(); }
      assert.deepEqual(d.mics(), ['default']);
    });

    test('what changed while they were listed counts', async () => {
      for (const [what, change] of [
        ['a microphone was picked', (d) => { d.app._lastRequestedInputDeviceId = 'USB Headset'; }],
        ['the meeting ended', (d) => { d.app.isMeetingActive = false; }],
        ['the watcher was stopped', (d) => { clearInterval(d.app._defaultInputWatcherInterval); d.app._defaultInputWatcherInterval = null; }],
        ['the app quits', (d) => { d.app._isQuitting = true; }],
        ['the old default is back', (d) => { d.defaultInput = builtIn; }],
      ]) {
        const d = await watched(); d.defaultInput = 'USB Headset';
        await d.look(); change(d); await d.answer();
        assert.deepEqual(d.errors, [], what);
      }
    });

    test('a third one is the default by then: it is looked for in a list of its own', async () => {
      const d = await watched(); d.defaultInput = 'USB Headset';
      await d.look(); d.defaultInput = 'Desk Mic';
      d.waiting.splice(0).forEach((go) => go()); await settle();
      assert.deepEqual([d.asked, d.errors], [['input', 'input'], []], 'the first list was made before it was plugged in');
      d.inputs.push(mic('Desk Mic')); await d.answer();
      assert.deepEqual(d.errors, ['Default microphone changed to "Desk Mic"']);
    });
  });

  describe(`${platform}: a microphone that failed is opened again`, () => {
    beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
    afterEach(() => mock.timers.reset());

    async function failed(picked, options = {}) {
      const d = meeting(platform, options);
      const call = d.app.reconfigureAudio(picked, null); await settle(); await d.answer(); await call;
      d.asked.length = 0; d.opened.length = 0;
      d.app.microphoneCapture.emit('error', new Error('unplugged'));
      await settle(); mock.timers.tick(1500); await settle();
      return d;
    }

    test('a picked one: listed beside the main thread first, then opened by its name', async () => {
      const d = await failed('USB Headset');
      assert.deepEqual([d.asked, d.mics()], [['input'], []]);
      await d.answer();
      assert.deepEqual([d.mics(), d.told], [['USB Headset'], []]);
    });

    test('a picked one that is gone: the default one, without asking for the lost one', async () => {
      const d = await failed('USB Headset');
      d.inputs = d.inputs.filter((i) => i.name !== 'USB Headset');
      await d.answer();
      assert.deepEqual([d.mics(), d.told], [['default'], [['fell back', 'input', 'USB Headset', 'default']]]);
      assert.equal(d.app._lastRequestedInputDeviceId, undefined);
    });

    test('the default one: nothing is listed', async () => {
      const d = await failed(null);
      assert.deepEqual([d.asked, d.mics()], [[], ['default']]);
    });

    test('a list that says nothing takes no microphone away', async () => {
      const d = await failed('USB Headset'); d.inputs = [];
      await d.answer();
      assert.deepEqual(d.mics(), ['USB Headset']);
    });

    test('the meeting ends, or another microphone is picked, while they are listed', async () => {
      const over = await failed('USB Headset');
      over.app.isMeetingActive = false; over.app.microphoneCapture = null; await over.answer();
      assert.deepEqual([over.mics(), over.app.microphoneCapture], [[], null], 'as Stop leaves it');
      const d = await failed('USB Headset');
      d.inputs = [mic(builtIn)]; d.app._lastRequestedInputDeviceId = builtIn; await d.answer();
      assert.deepEqual([d.mics(), d.told], [[builtIn], []]);
    });
  });
}

describe('macOS: a Bluetooth microphone in call mode', () => {
  const { builtIn } = PLATFORMS.darwin;
  const another = () => ({ closed: 0, async destroy() { this.closed++; } });
  /** The check runs at the first sound of a microphone. Only that part of wireMicCapture is taken. */
  function sound(d, capture) {
    const wire = methodBody(main, 'wireMicCapture');
    const check = wire.slice(wire.indexOf('if (!hfpDegradationChecked &&'), wire.indexOf('if (!zerofillLatched && !zerofillTriggered)'));
    const { code } = transformSync(`return (function () { ${check} }).call(self);`, { loader: 'ts', tsconfigRaw: {}, format: undefined, supported: { 'top-level-await': true } });
    new Function('self', 'capture', 'prefix', 'process', 'AudioDevices', 'console', 'hfpDegradationChecked', code)(d.app, capture, '', { platform: 'darwin' }, d.devices, { log() {}, warn: (m) => d.said.push(m) }, false);
  }
  async function callMode({ inputs } = {}) {
    const d = meeting('darwin', { inputs });
    const call = d.app.reconfigureAudio(null, null); await settle(); await d.answer(); await call;
    d.asked.length = 0; d.opened.length = 0; d.rate = 16000;
    d.devices = { getInputDevices: () => assert.fail('listed on the main thread'), list: (kind) => new Promise((done) => { d.asked.push(kind); d.waiting.push(() => done(d.inputs)); }) };
    sound(d, d.app.microphoneCapture); await settle();
    return d;
  }

  test('the built-in one is found beside the main thread and takes over', async () => {
    const d = await callMode();
    assert.deepEqual([d.asked, d.mics()], [['input'], []]);
    await d.answer();
    assert.deepEqual(d.mics(), [builtIn]);
  });

  test('none built in: the advice, once', async () => {
    const d = await callMode({ inputs: [mic('AirPods Pro')] });
    await d.answer();
    assert.deepEqual([d.mics(), d.told.map(([what]) => what)], [[], ['failed']]);
  });

  test('the meeting ends, or has another microphone by then: nothing is switched and nothing is said', async () => {
    for (const change of [(a) => { a.isMeetingActive = false; }, (a) => { a.microphoneCapture = another(); }]) {
      for (const inputs of [undefined, [mic('AirPods Pro')]]) {
        const d = await callMode({ inputs });
        change(d.app); await d.answer();
        assert.deepEqual([d.mics(), d.told, d.asked], [[], [], ['input']]);
      }
    }
  });

  test('another microphone is opened during the second list: it stays', async () => {
    const d = await callMode();
    d.waiting.splice(0).forEach((go) => go()); await settle();
    assert.deepEqual(d.asked, ['input', 'input', 'output'], 'reconfigureAudio lists again');
    const theirs = d.app.microphoneCapture = another();
    await d.answer();
    assert.deepEqual([d.mics(), d.app.microphoneCapture === theirs, theirs.closed], [[], true, 0]);
  });
});
