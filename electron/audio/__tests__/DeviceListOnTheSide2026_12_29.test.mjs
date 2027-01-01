// The device lists a window asks for are made on a worker thread. Windows: the first one after a start
// loads Windows' audio system and held the whole app for 65-92 ms. macOS: a sound device that is slow to
// answer held it for 10 to 12 s, three times in one minute (3.3.4, a Mac with a Bluetooth headset, 2026-12-29).
//
// The compiled class with the native module replaced; both platforms run on any computer.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/DeviceListOnTheSide2026_12_29.test.mjs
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

for (const platform of ['win32', 'darwin']) {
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

test('a system without either way to list on the side lists as before', async () => {
  const n = native();
  assert.equal((await AudioDevices.list('input', 'linux', n))[0].id, 'in');
  assert.equal(n.asked.length, 0);
});
