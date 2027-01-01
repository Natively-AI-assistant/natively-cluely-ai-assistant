// 2026-12-29: opening a microphone, listing devices and the like are calls into the system the
// main thread waits for. On a starved Mac, or while a dock is plugged in, one can take many
// seconds, and main_freeze could not say so. Every call into the native module is timed by name
// (nativeModuleLoader nameNativeCalls, freezeWatch timeCall). No native module and no platform
// branch in it: the same on macOS and Windows.
//
// Run: node scripts/build-electron.js && node --test electron/audio/__tests__/NativeCallsNamed2026_12_29.test.mjs

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { unlessHeldUp } from '../../diagnostics/__tests__/_heldUp.mjs';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { nameNativeCalls } = require(path.join(DIST, 'audio/nativeModuleLoader.js'));
const FW = require(path.join(DIST, 'diagnostics/freezeWatch.js'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const busy = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* waits for the system */ } };

afterEach(() => FW.__resetFreezeWatchForTests());

function fakeModule(waits) {
  class MicrophoneCapture {
    constructor(id) { this.id = id; busy(waits.open ?? 0); }
    getSampleRate() { return 16_000; }
    start(cb) { busy(waits.start ?? 0); cb(null, this.id); return 'started'; }
    stop() { busy(waits.stop ?? 0); }
  }
  return {
    MicrophoneCapture,
    getInputDevices: (...args) => { busy(waits.list ?? 0); return args; },
    getHardwareId: () => { throw new Error('no id'); },
    version: 3,
  };
}

test('a named native module behaves as before', () => {
  const plain = fakeModule({});
  const Mic = plain.MicrophoneCapture;
  const mod = nameNativeCalls(plain);
  assert.equal(mod, plain, 'the same object: what already holds it sees the names too');
  assert.deepEqual(mod.getInputDevices('a', 2), ['a', 2]);
  assert.throws(() => mod.getHardwareId(), /no id/);
  assert.equal(mod.version, 3);
  const mic = new mod.MicrophoneCapture('usb');
  assert.ok(mic instanceof Mic && mic instanceof mod.MicrophoneCapture);
  let heard = null;
  assert.equal(mic.start((_err, chunk) => { heard = chunk; }), 'started');
  assert.equal(heard, 'usb');
  assert.equal(mic.getSampleRate(), 16_000);
  // The app's bundles each have their own copy of the loader: a second one adds nothing.
  const list = mod.getInputDevices;
  assert.equal(nameNativeCalls(mod).getInputDevices, list);
});

test('a module that refuses the change is used as it is', () => {
  const frozen = Object.freeze({ getInputDevices: () => ['mic'] });
  assert.deepEqual(nameNativeCalls(frozen).getInputDevices(), ['mic']);
});

test('a freeze inside the native module names the call', { timeout: 45_000 }, unlessHeldUp(async () => {
  const freezes = [];
  FW.startFreezeWatch({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'natively-native-calls-')), pid: process.pid,
    runStartedAt: new Date().toISOString(), version: '3.3.5', initialState: { meeting: true, models: [], phase: 'running' },
    timing: { reportMs: 300, markerMs: 60_000, tickMs: 50, beatMs: 25 },
    onFreeze: (_ms, _state, _suspects, how) => freezes.push(how.calls),
  });
  const mod = nameNativeCalls(fakeModule({ open: 1_100, start: 1_300, stop: 1_200, list: 1_100 }));
  await sleep(150);
  const mic = new mod.MicrophoneCapture('usb');
  mic.start(() => {});
  await sleep(250);
  mic.stop();
  await sleep(250);
  mod.getInputDevices();
  await sleep(250);
  const names = freezes.map((calls) => calls.map((c) => c.replace(/=[\d.]+$/, '')));
  assert.deepEqual(names, [
    ['native:MicrophoneCapture.new', 'native:MicrophoneCapture.start'],
    ['native:MicrophoneCapture.stop'],
    ['native:getInputDevices'],
  ]);
}, () => FW.__resetFreezeWatchForTests()));
