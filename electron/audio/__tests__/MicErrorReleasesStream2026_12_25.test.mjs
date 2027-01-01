// A microphone error (device unplugged, taken by another app) arrives through the native data
// callback, and the native side goes on running after it: only stop() ends its thread and closes
// the input stream. The wrapper marked itself "not recording" at the error, so the stop() inside
// destroy() returned early, and the old stream stayed open next to the new one, with the system's
// microphone indicator on, until the garbage collector found it.
//
// SystemAudioCapture has released its monitor on an error since #729; both are held to it here.
// Compiled wrappers on a fake native module, as in CaptureRestartRegression.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const distRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/audio');

let created = [];
/** As lib.rs has it: one consumer per stream, so a second start() without a stop() throws. */
class FakeNativeCapture {
  running = false;
  stops = 0;
  constructor() { created.push(this); }
  start(onData) {
    if (this.running) throw new Error('Failed to get consumer');
    this.running = true;
    this.onData = onData;
  }
  stop() { this.running = false; this.stops++; }
  getSampleRate() { return 16000; }
}

const nativeModule = {
  // The loader takes a module for the native one only with these.
  getHardwareId: () => 'fake', verifyGumroadKey: async () => 'fake', getInputDevices: () => [], getOutputDevices: () => [],
  SystemAudioCapture: FakeNativeCapture,
  MicrophoneCapture: FakeNativeCapture,
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { app: { getAppPath: () => distRoot, isPackaged: false, isReady: () => false } };
  if (request.endsWith('.node')) return nativeModule;
  return load.call(this, request, ...rest);
};
const wrappers = {};
for (const name of ['MicrophoneCapture', 'SystemAudioCapture']) {
  wrappers[name] = (await import(pathToFileURL(path.join(distRoot, `${name}.js`)).href))[name];
}

for (const [name, Capture] of Object.entries(wrappers)) {
  const recording = (t) => {
    created = [];
    const capture = new Capture('a-device');
    const seen = { errors: [], bytes: 0 };
    capture.on('error', (err) => seen.errors.push(err.message));
    capture.on('data', (chunk) => { seen.bytes += chunk.length; });
    capture.start();
    t.after(async () => {
      await capture.destroy();
      for (const timer of capture.sampleRatePollTimers ?? []) clearTimeout(timer); // 8 s, unread by now
    });
    created[0].onData(null, Buffer.alloc(640));
    return { capture, seen };
  };

  test(`${name}: after a native error destroy() has closed the stream, once`, async (t) => {
    const { capture, seen } = recording(t);
    created[0].onData(new Error('the device is gone'));
    assert.deepEqual(seen, { errors: ['the device is gone'], bytes: 640 });

    // What every caller does with it: the recovery and the dictation destroy, the audio test stops.
    await capture.stop();
    await capture.destroy();
    assert.deepEqual(created.map((c) => [c.running, c.stops]), [[false, 1]], 'closed, and nothing opened for later');
  });

  test(`${name}: an error the native side still had queued at the end has nobody to go to, and throws nothing`, async (t) => {
    const { capture, seen } = recording(t);
    const [stream] = created;
    await capture.destroy();
    // Thrown out of the native callback it would be an uncaught exception, which ends the app.
    assert.doesNotThrow(() => stream.onData(new Error('the device is gone')));
    assert.deepEqual(seen.errors, []);
  });

  test(`${name}: start() after a native error opens a new stream`, async (t) => {
    const { capture, seen } = recording(t);
    created[0].onData(new Error('the device is gone'));
    await capture.stop();

    capture.start();
    created[1].onData(null, Buffer.alloc(320));
    assert.deepEqual(seen, { errors: ['the device is gone'], bytes: 960 });
    assert.deepEqual(created.map((c) => c.running), [false, true]);
  });
}
