// With a Bluetooth headset as the default, a meeting takes the computer's own microphone, so that the headset stays
// in music quality. On Windows no laptop's microphone was recognised as its own: the rule knew only Mac names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const { isBuiltInMicrophoneName: own } = createRequire(import.meta.url)('../../../dist-electron/electron/audio/builtInMicrophone.js');

const WINDOWS = ['Microphone Array (2- Intel® Smart Sound Technology for Digital Microphones)', 'Microphone Array (Realtek(R) Audio)', 'Microphone Array (AMD Audio Device)', 'Mikrofonarray (Realtek(R) Audio)'];
const MAC = ['MacBook Pro Microphone', 'Built-in Microphone', 'iMac Microphone', 'Internal Microphone'];
const OTHERS = ['Headset (AirPods Pro)', 'Headset (WH-1000XM5 Hands-Free AG Audio)', 'Microphone (Yeti Stereo Microphone)', 'Microphone (Realtek(R) Audio)', 'Microphone Array (Xbox NUI Sensor)', 'Microphone (HD Pro Webcam C920)', 'Default Microphone', 'CABLE Output (VB-Audio Virtual Cable)', ''];

test('win32: the microphone of a laptop is known by its driver', () => { for (const n of WINDOWS) assert.equal(own(n, 'win32'), true, n); });
test('darwin: Mac names as before, and nothing new', () => { for (const n of MAC) assert.equal(own(n, 'darwin'), true, n); for (const n of WINDOWS) assert.equal(own(n, 'darwin'), false, n); });
test('a headset, a webcam, a USB microphone or a jack is never taken for it', () => { for (const p of ['win32', 'darwin']) for (const n of OTHERS) assert.equal(own(n, p), false, `${p} ${n}`); });
test('the app asks this rule', () => { assert.match(fs.readFileSync(new URL('../../main.ts', import.meta.url), 'utf8'), /getInputDevices\(\)\.find\(d => isBuiltInMicrophoneName\(d\.name, process\.platform\)\)/); });
