// A sound device that is slow to answer held the whole app wherever a meeting listed
// the outputs on the main thread: 3 s for a list of 3 s, seen on macOS on 2027-01-01
// in the check that runs when a meeting has had no sound for 12 s. The same list was
// made when the default microphone or speaker changed (diagnostics) and at a
// meeting's end (the kind of speaker, just before the meeting is saved).
//
// The real methods of main.ts run here. Their AudioDevices has no list for the main
// thread: a call to it fails the test.
//
// Run: node --test electron/audio/__tests__/SlowDeviceListInAMeeting2027_01_01.test.mjs

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { SystemAudioHealthClassifier, peakToPeakInt16LE } from '../systemAudioHealthClassifier.mjs';
import { methodBody, readSource } from '../../utils/__tests__/_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const ts = require('typescript');
const main = readSource('electron/main.ts');
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

const OUTPUTS = [{ id: 'AA-BB:output', name: 'Ann’s AirPods Pro' }, { id: 'BuiltInSpeakerDevice', name: 'MacBook Air Speakers' }];
const NAMES = ['checkSameInputOutputDevice', 'detectSameInputOutputDevice', 'getEffectiveOutputDeviceName', 'noteSpeakerDevice'];

/** AudioDevices.list() that answers when it is told to. */
function devices() {
  const asked = [];
  const listOnMain = () => assert.fail('the devices were listed on the main thread');
  const list = (kind) => new Promise((answer) => { asked.push({ kind, answer: () => answer(kind === 'output' ? OUTPUTS : [{ id: 'default', name: 'Default' }, { id: 'mic', name: 'mic' }]) }); });
  return { asked, AudioDevices: { list, getOutputDevices: listOnMain, getInputDevices: listOnMain } };
}
function host(methods, scope, fields = {}) {
  const { code } = transformSync(`class X {${methods.map((m) => methodBody(main, m)).join('\n')}\n}`, { loader: 'ts', target: 'es2022' });
  const X = new Function(...Object.keys(scope), `${code}; return X;`)(...Object.values(scope));
  return Object.assign(new X(), fields);
}

describe('no sound for 12 s', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
  afterEach(() => mock.timers.reset());

  function silent({ platform = 'darwin', input = 'Ann’s AirPods Pro', output = 'AA-BB:output' } = {}) {
    const d = devices();
    const said = [];
    const sent = [];
    const log = (...a) => said.push(a.join(' '));
    const app = host(['wireSystemCapture', ...NAMES], {
      AudioDevices: d.AudioDevices, SystemAudioHealthClassifier, peakToPeakInt16LE, audioLevel: () => 0, process: { platform }, console: { log, info: log, warn: log, error: log },
      formatPermissionMessage: (reason) => reason, permissionTitleKey: (reason) => reason, loadNativeModule: () => null,
    }, {
      isMeetingActive: true, _lastRequestedInputDeviceId: input, _lastRequestedOutputDeviceId: output,
      listenForMeetingAudio: () => () => {}, setupAudioRecoveryHandler() {}, sendAudioCaptureFailed: (b) => sent.push(b),
      _captureRecovery: { isArmed: () => false }, _sttFailover: {}, _sysSttRateApplied: true, noteCaptureAudio() {},
      transcriptionPause: { gate: (chunk) => chunk, isPaused: () => false }, audioLevelMeter: { note() {} }, sttGap: { isActive: () => false, onAudio() {} },
    });
    const capture = Object.assign(new EventEmitter(), { getSampleRate: () => 16000, getActiveBackend: () => 'coreaudio' });
    app.systemAudioCapture = capture;
    app.wireSystemCapture(capture);
    capture.emit('start');
    return { app, capture, asked: d.asked, sent, silence: () => said.filter((l) => /0 chunks in 12s/.test(l)).length };
  }

  test('the outputs are listed off the main thread, and then the answer is the same: one device on both sides, or silence', async () => {
    const same = silent();
    mock.timers.tick(12000);
    assert.deepEqual(same.asked.map((a) => a.kind), ['output']);
    assert.equal(same.sent.length, 0);
    same.asked[0].answer(); await settle();
    assert.deepEqual(same.sent.map((b) => [b.channel, b.message]), [['system', 'mac-same-device-input-output']]);
    assert.equal(same.silence(), 0);

    const other = silent({ input: 'MacBook Air Microphone' });
    mock.timers.tick(12000);
    other.asked[0].answer(); await settle();
    assert.equal(other.sent.length, 0);
    assert.equal(other.silence(), 1);
  });

  test('nothing is listed for the system default, or on Windows', async () => {
    for (const rig of [silent({ input: null }), silent({ output: null }), silent({ platform: 'win32' })]) {
      mock.timers.tick(12000); await settle();
      assert.equal(rig.asked.length, 0);
      assert.equal(rig.silence(), 1);
      assert.equal(rig.sent.length, 0);
    }
  });

  for (const [what, change] of [
    ['sound has come', ({ capture }) => capture.emit('data', Buffer.alloc(640))],
    ['the meeting has ended', ({ app }) => { app.isMeetingActive = false; }],
    ['the capture was stopped', ({ capture }) => capture.emit('stop')],
    ['the capture was started again', ({ capture }) => capture.emit('start')],
    ['another capture took over', ({ app }) => { app.systemAudioCapture = new EventEmitter(); }],
  ]) {
    test(`an answer that comes after ${what} says nothing`, async () => {
      const rig = silent();
      mock.timers.tick(12000);
      change(rig);
      rig.asked[0].answer(); await settle();
      assert.equal(rig.sent.length, 0);
      assert.equal(rig.silence(), 0);
    });
  }
});

// The two places that are not methods: read from the source as they are, and run.
const tree = ts.createSourceFile('main.ts', main, ts.ScriptTarget.ES2022, true);
const find = (node, ok) => (ok(node) ? node : ts.forEachChild(node, (n) => find(n, ok)));
const js = (code) => transformSync(code, { loader: 'ts', target: 'es2022' }).code.trim().replace(/;$/, '');

test('the default microphone or speaker changed: counted off the main thread, one list of each', async () => {
  const d = devices();
  const kinds = [];
  const app = host(NAMES, { AudioDevices: d.AudioDevices, loadNativeModule: () => null }, { systemAudioCapture: { getRequestedDeviceId: () => 'AA-BB:output' }, meetingAudio: { device: (...a) => kinds.push(a) } });
  const source = find(tree, (n) => ts.isPropertyAssignment(n) && n.name.getText() === 'countDevices').initializer.getText();
  const count = new Function('AudioDevices', `return (${js(`(function () { return ${source}; })`)}).call(this)`).call(app, d.AudioDevices);
  const counts = count();
  d.asked[0].answer(); await settle();
  d.asked[1].answer();
  assert.deepEqual(await counts, { inputs: 1, outputs: 2 });
  assert.deepEqual(d.asked.map((a) => a.kind), ['input', 'output']);
  assert.deepEqual(kinds, [['system', 'Ann’s AirPods Pro']]);
});

test('the end of a meeting: the kind of speaker is asked off the main thread, and the meeting waits 2 s for it at most', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const end = find(tree, (n) => ts.isMethodDeclaration(n) && n.name.getText() === 'endMeetingTransition');
    const step = find(end, (n) => ts.isIfStatement(n) && n.expression.getText() === 'dyingSystemCapture' && /noteSpeakerDevice/.test(n.getText()));
    for (const [answers, capture, want] of [[true, { getRequestedDeviceId: () => null }, 1], [false, {}, 0], [false, null, 0]]) {
      const d = devices();
      const told = [];
      const app = { noteSpeakerDevice: (c, outputs) => told.push([c, outputs]) };
      let saved = false;
      const done = new Function('AudioDevices', 'dyingSystemCapture', `return (${js(`(async function () { ${step.getText()} })`)}).call(this)`).call(app, d.AudioDevices, capture).then(() => { saved = true; });
      await settle();
      assert.equal(saved, !capture, 'without the sound of the computer there is nothing to ask');
      if (answers) d.asked[0].answer(); else mock.timers.tick(2000);
      await done;
      assert.equal(told.length, want);
      if (want) assert.deepEqual(told[0], [capture, OUTPUTS]);
    }
  } finally { mock.timers.reset(); }
});
