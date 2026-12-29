// macOS makes the device lists a window asks for on a worker thread. A sound device that is slow to answer
// held the whole app for 10 to 12 s, three times in one minute (3.3.4, a Mac with a Bluetooth headset,
// 2026-12-29). Windows lists as before.
//
// The compiled class with the native module replaced; both platforms run on any computer.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/MacDeviceListOnTheSide2026_12_30.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { AudioDevices } = createRequire(import.meta.url)(path.join(REPO, 'dist-electron/electron/audio/AudioDevices.js'));

const MIC = { id: 'Desk Mic', name: 'Desk Mic' };
const SPEAKER = { id: 'Speakers', name: 'Speakers' };
const TAP = { id: 'NativelySystemAudioTap', name: 'NativelySystemAudioTap' };
AudioDevices.getInputDevices = () => [{ id: 'in', name: 'as before' }];
AudioDevices.getOutputDevices = () => [{ id: 'out', name: 'as before' }];
const native = () => { const asked = []; return { asked, listDevices: async (outputs) => { asked.push(outputs); return outputs ? [SPEAKER, TAP] : [MIC, TAP]; } }; };

{
  const platform = 'darwin';
  test(`${platform}: each list comes from the worker thread, without our own tap`, async () => {
    const n = native();
    assert.deepEqual(await AudioDevices.list('input', platform, n), [MIC]);
    assert.deepEqual(await AudioDevices.list('output', platform, n), [SPEAKER]);
    assert.deepEqual(n.asked, [false, true]);
  });

  test(`${platform}: a list that fails there, or an older native module, is asked for as before`, async () => {
    for (const n of [{ listDevices: async () => { throw new Error('no'); } }, {}, null]) {
      assert.equal((await AudioDevices.list('input', platform, n))[0].id, 'in');
      assert.equal((await AudioDevices.list('output', platform, n))[0].id, 'out');
    }
  });

  test(`${platform}: the app goes on while a device takes its time`, async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 5);
    const slow = { listDevices: () => new Promise((done) => setTimeout(() => done([MIC]), 120)) };
    const list = await AudioDevices.list('input', platform, slow).finally(() => clearInterval(timer));
    assert.deepEqual(list, [MIC]);
    assert.ok(ticks >= 5, `the main thread ran ${ticks} times meanwhile`);
  });
}

test('win32: as before, the worker thread is never asked', async () => {
  const n = native();
  assert.equal((await AudioDevices.list('input', 'win32', n))[0].id, 'in');
  assert.equal((await AudioDevices.list('output', 'win32', n))[0].id, 'out');
  assert.equal(n.asked.length, 0);
});
