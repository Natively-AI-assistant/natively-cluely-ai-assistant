// electron/audio/__tests__/DefaultOutputRow2026_12_24.test.mjs
//
// The system default can be picked as the Output Device in Settings > Audio, and
// a meeting follows it when the picked device is not connected at its start.
//
// BACKGROUND (3.3.3, macOS)
// The list held only devices, so one that was picked once stayed picked for
// good. That used to make no difference to what a meeting heard: the tap mixed
// every output. Since b665a2e10 (#870) an ordinary output is heard alone, so
// with "MacBook Pro Speakers" saved and the call in the headphones the
// transcript has no other side. A saved device that was not connected ended the
// same way: the meeting opened on the default and did not follow it from there.
//
// The code under test has no platform branch. The lists are samples in the
// shape list_output_devices() returns on each system.
//
// Run via: node --test electron/audio/__tests__/DefaultOutputRow2026_12_24.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { transformSync } from 'esbuild';
import { isOutputDeviceGone, resolveRequestedInputDevice, withDefaultOutputRow } from '../audioDeviceSelection.mjs';
import { meetingAudioRequest } from '../../../src/lib/meetingAudioRequest.mjs';

const read = (file) => fs.readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');
const main = read('electron/main.ts');
const LISTS = {
  darwin: [{ id: 'BuiltInSpeakerDevice', name: 'MacBook Pro Speakers' }, { id: 'AA-11-22-33-44-55:output', name: 'AirPods Pro' }],
  win32: [{ id: '{0.0.0.00000000}.{a1}', name: 'Speakers (Realtek(R) Audio)' }, { id: '{0.0.0.00000000}.{b2}', name: 'Headset (Default Communications)' }],
};
const row = ({ id, name }) => ({ deviceId: id, label: name, kind: 'audioinput', groupId: '' });

/**
 * Starts a meeting with the real methods of main.ts and stand-ins for what they open.
 * `late`: it started with Ambient AI Chat on, which is now turned off.
 */
async function startMeeting(savedOutput, outputs, { experimentalSck = false, late = false } = {}) {
  const method = (name) => {
    const source = new RegExp(`\\n  private (?:async )?${name}\\([\\s\\S]*?\\n  \\}\\n`).exec(main)?.[0];
    assert.ok(source, `could not find ${name}`);
    return source;
  };
  const { code } = transformSync(
    `class Meeting {${['normalizeDeviceId', 'connectedOutputDeviceId', 'listAudioDevices', 'reconfigureAudio', 'startAudioForMeetingWithoutAudio'].map(method).join('')}}`, { loader: 'ts' });
  const opened = [];
  class Capture { constructor(id) { opened.push(id); } }
  const Meeting = new Function('AudioDevices', 'SystemAudioCapture', 'MicrophoneCapture', 'resolveMacSystemAudioCapability',
    'resolveRequestedInputDevice', 'isOutputDeviceGone', 'ensureMacMicrophoneAccess', 'require', 'console', `${code}; return Meeting;`)(
    {
      getInputDevices: () => assert.fail('the inputs are listed on the main thread'),
      getOutputDevices: () => assert.fail('the outputs are listed on the main thread'),
      list: async (kind) => (kind === 'output' ? outputs : [{ id: 'default', name: 'Default Microphone' }]),
    },
    Capture, class {}, async () => ({ effectiveDenied: false }),
    resolveRequestedInputDevice, isOutputDeviceGone, async () => true, () => ({ checkPermissions() {} }), { log() {}, warn() {}, error() {} });
  const meeting = Object.assign(new Meeting(), {
    meetingAudio: { device() {} }, getEffectiveOutputDeviceName: () => 'Speakers', isBluetoothInputName: () => false,
    wireSystemCapture() {}, wireMicCapture() {}, broadcastDeviceSelection() {},
    isMeetingActive: true, _meetingWithoutAudio: late, _inputSwitchChain: Promise.resolve(), _deviceLists: Promise.resolve(),
    followedInputDeviceId: (id) => id, setupSystemAudioPipeline: async () => {}, startCaptureChannels() {}, sttClientsReplaced() {},
  });
  const audio = meetingAudioRequest({ savedInput: null, savedOutput, experimentalSck, isMac: true, isInternal: () => false });
  if (late) {
    meeting._meetingAudioRequest = audio;
    await meeting.startAudioForMeetingWithoutAudio();
  } else {
    await meeting.reconfigureAudio(audio.inputDeviceId, await meeting.connectedOutputDeviceId(audio.outputDeviceId), { start: false });
  }
  // The default-output watcher stands still while an id is on record.
  return { opened, onRecord: meeting._lastRequestedOutputDeviceId };
}

for (const [platform, list] of Object.entries(LISTS)) {
  test(`${platform}: the system default is the first row and the devices follow unchanged`, () => {
    const devices = list.map(row);
    const rows = withDefaultOutputRow(devices, 'Default Speakers');
    assert.deepEqual(rows[0], row({ id: 'default', name: 'Default Speakers' }));
    assert.deepEqual(rows.slice(1), list.map(row));
    assert.equal(devices.length, list.length, 'the list it was given is not changed');
  });

  test(`${platform}: the default row, or nothing saved: the meeting follows the system`, async () => {
    for (const saved of ['default', null]) {
      assert.deepEqual(await startMeeting(saved, list), { opened: [undefined], onRecord: undefined });
    }
  });

  test(`${platform}: a connected device is opened and stays the user's pick`, async () => {
    for (const late of [false, true]) {
      assert.deepEqual(await startMeeting(list[1].id, list, { late }), { opened: [list[1].id], onRecord: list[1].id });
    }
  });

  test(`${platform}: a device that is not connected: the meeting follows the system`, async () => {
    for (const late of [false, true]) {
      assert.deepEqual(await startMeeting(list[1].id, list.slice(0, 1), { late }), { opened: [undefined], onRecord: undefined });
    }
  });
}

test('no devices listed: the picker says that it found none, and a saved device is not given up', async () => {
  assert.deepEqual(withDefaultOutputRow([], 'Default Speakers'), []);
  assert.equal((await startMeeting('BuiltInSpeakerDevice', [])).onRecord, 'BuiltInSpeakerDevice');
});

test('ScreenCaptureKit is a way to capture, not a device that could be missing', async () => {
  assert.equal((await startMeeting('BuiltInSpeakerDevice', LISTS.darwin, { experimentalSck: true })).onRecord, 'sck');
});

test('ids are compared as output_position() in core_audio.rs does', () => {
  assert.equal(isOutputDeviceGone('aa-11-22-33-44-55', LISTS.darwin), false);
  assert.equal(isOutputDeviceGone('aa-11-22-33-44-55:input', LISTS.darwin), false);
  assert.equal(isOutputDeviceGone('AA-11-22-33-44-66:output', LISTS.darwin), true);
});

test('a meeting that starts checks the saved output, and one stopped during that check opens nothing', () => {
  assert.match(main, /const connectedOutput = await this\.connectedOutputDeviceId\(metadata\.audio\.outputDeviceId\);\s+if \(!isCurrentMeeting\(\)\) \{\s+abortStaleAudioInit\(\);\s+return;\s+\}\s+await this\.reconfigureAudio\(followedInput, connectedOutput\);/);
});

test('no capture is built on the saved output without that check, also not later in a meeting', () => {
  const calls = [...main.matchAll(/this\.reconfigureAudio\(([^;]*?)\);/g)].map((m) => m[1]);
  assert.equal(calls.filter((args) => args.includes('await this.connectedOutputDeviceId(meetingAudio.outputDeviceId)')).length, 2, 'the STT rebuild and Ambient AI Chat turned off');
  for (const args of calls) assert.doesNotMatch(args.replace(/connectedOutputDeviceId\([^)]*\)/g, ''), /\.outputDeviceId/, args);
});

test('Settings lists the row, saves what is picked, and shows the row when no connected device is saved', () => {
  const settings = read('src/components/SettingsOverlay.tsx');
  assert.match(settings, /value=\{selectedOutput\}\s+options=\{withDefaultOutputRow\(outputDevices, t\('Default Speakers'\)\)\}\s+onChange=\{\(id\) => \{\s+setSelectedOutput\(id\);\s+localStorage\.setItem\('preferredOutputDeviceId', id\);/);
  assert.match(settings, /setSelectedOutput\(savedOutput\);\s+\} else if \(outputs\.length > 0\) \{\s+(?:\/\/[^\n]*\s+)*setSelectedOutput\('default'\);/);
});
