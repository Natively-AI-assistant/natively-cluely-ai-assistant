// What kind of device a meeting used, from its name, on both platforms
// (electron/audio/deviceKindCore.mjs). The platform is an argument, so both
// branches run on either machine.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deviceKind } from '../deviceKindCore.mjs'

const CASES = {
  darwin: [
    ['MacBook Pro Microphone', 'builtin'],
    ['MacBook Pro Microphone:input', 'builtin'],
    ['MacBook Air Speakers:output', 'builtin'],
    ['iMac Microphone', 'builtin'],
    ['Built-in Microphone', 'builtin'],
    ['External Headphones', 'builtin'],
    ['AirPods Pro', 'bluetooth'],
    ['Ann’s AirPods Max:output', 'bluetooth'],
    ['WH-1000XM4', 'bluetooth'],
    ['BlackHole 2ch', 'virtual'],
    ['ZoomAudioDevice', 'virtual'],
    ['Multi-Output Device', 'virtual'],
    ['USB Audio Device', 'usb'],
    ['Yeti Stereo Microphone', 'usb'],
    ['HD Pro Webcam C920', 'usb'],
    ['LG HDR 4K', 'unknown'],
    ['Ann’s iPhone Microphone', 'unknown'],
  ],
  win32: [
    ['Microphone (Realtek(R) Audio)', 'builtin'],
    ['Speakers (Realtek(R) Audio)', 'builtin'],
    ['Microphone Array (Intel® Smart Sound Technology for Digital Microphones)', 'builtin'],
    ['Mikrofon (High Definition Audio Device)', 'builtin'],
    ['Headset (WH-1000XM4 Hands-Free AG Audio)', 'bluetooth'],
    ['Headphones (AirPods Pro – Find My)', 'bluetooth'],
    ['Headphones (Galaxy Buds2 Pro)', 'bluetooth'],
    ['CABLE Output (VB-Audio Virtual Cable)', 'virtual'],
    ['VoiceMeeter Output (VB-Audio VoiceMeeter VAIO)', 'virtual'],
    ['Microphone (NVIDIA Broadcast)', 'virtual'],
    ['USB Audio Device', 'usb'],
    ['Microphone (2- USB Audio Device)', 'usb'],
    ['Headset Microphone (Jabra Link 380)', 'usb'],
    ['Microphone (HD Pro Webcam C920)', 'usb'],
    ['LG ULTRAWIDE (NVIDIA High Definition Audio)', 'unknown'],
    ['DELL U2720Q (Intel(R) Display Audio)', 'unknown'],
    ['Headset (Jabra Evolve2 65)', 'unknown'],
  ],
}

for (const [platform, cases] of Object.entries(CASES)) {
  test(`${platform}: the kind is read from the name`, () => {
    for (const [name, kind] of cases) assert.equal(deviceKind(platform, name), kind, name)
  })
}

test('a built-in name of the other system says nothing, and any other platform is unknown', () => {
  assert.equal(deviceKind('win32', 'MacBook Pro Microphone'), 'unknown')
  assert.equal(deviceKind('darwin', 'Microphone (Realtek(R) Audio)'), 'unknown')
  for (const platform of ['linux', 'freebsd', '', 'constructor', undefined]) assert.equal(deviceKind(platform, 'AirPods Pro'), 'unknown', String(platform))
})

test('no name, or something that is not one, is unknown and never throws', () => {
  for (const name of ['', '   ', ':input', null, undefined, 5, {}, []]) assert.equal(deviceKind('darwin', name), 'unknown')
})
