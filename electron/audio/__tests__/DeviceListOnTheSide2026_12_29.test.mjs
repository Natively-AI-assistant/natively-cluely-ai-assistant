// The device lists a window asks for are made on a worker thread on Windows: the first one after a start
// loads Windows' audio system and held the whole app for 65-92 ms. macOS lists as before.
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

test('Windows: each list comes from the worker thread, without our own tap', async () => {
  const n = native();
  assert.deepEqual(await AudioDevices.list('input', 'win32', n), [MIC]);
  assert.deepEqual(await AudioDevices.list('output', 'win32', n), [SPEAKER]);
  assert.deepEqual(n.asked, [false, true]);
});

test('Windows: a list that fails there, or an older native module, is asked for as before', async () => {
  for (const n of [{ listDevices: async () => { throw new Error('no'); } }, {}, null]) {
    assert.equal((await AudioDevices.list('input', 'win32', n))[0].id, 'in');
    assert.equal((await AudioDevices.list('output', 'win32', n))[0].id, 'out');
  }
});

test('macOS: as before, the worker thread is never asked', async () => {
  const n = native();
  assert.equal((await AudioDevices.list('input', 'darwin', n))[0].id, 'in');
  assert.equal((await AudioDevices.list('output', 'darwin', n))[0].id, 'out');
  assert.equal(n.asked.length, 0);
});
