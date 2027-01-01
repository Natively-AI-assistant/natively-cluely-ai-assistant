// Settings > Audio > Test Sound (2026-12-26).
//
// It handed the native module's device id to Chromium's setSinkId, which knows
// only its own ids: the call failed every time and the tone always played on the
// system default. It also never closed its AudioContext. Asking Chromium about a
// device starts its device watcher, which restarts a dying audio service for
// ever (measured on Electron 43.7.7: 45 to 105 restarts in 8 s, none without it);
// one PC did that for 12 minutes. So Chromium is asked only when a device was picked.
//
// Run: node --experimental-strip-types --test src/lib/audio/__tests__/testSound2026_12_26.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { playTestSound, chromiumOutputFor } from '../testSound.ts';

const DEVICES = [
  { kind: 'audiooutput', deviceId: 'default', label: 'Default - MacBook Air Speakers (Built-in)' },
  { kind: 'audiooutput', deviceId: 'communications', label: 'Communications - Headset (WH-1000XM4)' },
  { kind: 'audioinput', deviceId: 'in1', label: 'Headset (WH-1000XM4)' },
  { kind: 'audiooutput', deviceId: 'a1', label: 'MacBook Air Speakers (Built-in)' },
  { kind: 'audiooutput', deviceId: 'b2', label: 'Headset (WH-1000XM4)' },
];

function fakeContext(log, { sinkFails = false, state = 'running' } = {}) {
  return class {
    constructor() { this.currentTime = 0; this.destination = {}; this.state = state; log.push('open'); }
    async resume() { log.push('resume'); }
    async close() { log.push('close'); }
    async setSinkId(id) { log.push(`sink:${id}`); if (sinkFails) throw new Error('NotFoundError'); }
    createGain() { return { connect() {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } }; }
    createOscillator() {
      const o = { connect() {}, frequency: { setValueAtTime() {} }, start: () => log.push('start'), stop: () => { log.push('stop'); queueMicrotask(() => o.onended?.()); } };
      return o;
    }
  };
}
const settle = () => new Promise((r) => setTimeout(r, 5));

test('no device picked: Chromium is asked nothing about devices, and the output is closed', async () => {
  for (const picked of [null, { id: '', name: '' }, { id: 'default', name: 'System Default' }]) {
    const log = []; let asked = 0;
    await playTestSound({ AudioContextCtor: fakeContext(log), output: picked, listDevices: async () => { asked++; return DEVICES; } });
    await settle();
    assert.equal(asked, 0);
    assert.deepEqual(log, ['open', 'start', 'stop', 'close']);
  }
});

test('a picked device plays there: its Chromium id, found by name', async () => {
  const log = [];
  await playTestSound({ AudioContextCtor: fakeContext(log), output: { id: '{0.0.0.00000000}.{guid}', name: 'Headset (WH-1000XM4)' }, listDevices: async () => DEVICES });
  await settle();
  assert.deepEqual(log, ['open', 'sink:b2', 'start', 'stop', 'close']);
});

test('names: macOS adds the kind in brackets; default, communications and inputs are never the answer', () => {
  assert.equal(chromiumOutputFor('MacBook Air Speakers', DEVICES), 'a1');
  assert.equal(chromiumOutputFor('headset (wh-1000xm4)', DEVICES), 'b2');
  assert.equal(chromiumOutputFor('LG Monitor', DEVICES), null);
  assert.equal(chromiumOutputFor('', DEVICES), null);
});

test('an unknown device, or one that refuses, still gives a tone and is closed', async () => {
  for (const [name, opts, want] of [
    ['LG Monitor', {}, ['open', 'start', 'stop', 'close']],
    ['MacBook Air Speakers', { sinkFails: true }, ['open', 'sink:a1', 'start', 'stop', 'close']],
  ]) {
    const log = [];
    await playTestSound({ AudioContextCtor: fakeContext(log, opts), output: { id: 'x', name }, listDevices: async () => DEVICES });
    await settle();
    assert.deepEqual(log, want);
  }
});

test('closed also when the tone cannot start', async () => {
  const log = [];
  const Broken = class extends fakeContext(log) { createOscillator() { throw new Error('no audio'); } };
  await assert.rejects(playTestSound({ AudioContextCtor: Broken, output: null, listDevices: async () => DEVICES }));
  assert.deepEqual(log, ['open', 'close']);
});

test('Settings uses it, and opens no output of its own', () => {
  const src = fs.readFileSync(new URL('../../../components/SettingsOverlay.tsx', import.meta.url), 'utf8');
  assert.match(src, /playTestSound\(\{/);
  assert.doesNotMatch(src, /setSinkId|new AudioContext\(/);
});
