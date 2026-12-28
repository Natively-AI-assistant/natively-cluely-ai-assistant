// Stop on Windows: closing the system-audio stream takes 0.1-0.2 s, and the main process waited for it
// just when the main window was to come up. The wait is now on a worker thread there; macOS keeps it.
//
// Run: npm run build:electron && node --test electron/audio/__tests__/StopDoesNotHoldTheApp2026_12_29.test.mjs
import './_noNetwork.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { stopNative } = createRequire(import.meta.url)(path.join(REPO, 'dist-electron/electron/audio/SystemAudioCapture.js'));

const monitor = ({ background = true } = {}) => {
    const m = { calls: [], close: null, stop() { m.calls.push('stop'); } };
    if (background) m.stopInBackground = () => { m.calls.push('background'); return new Promise((ok) => { m.close = ok; }); };
    return m;
};

test('Windows: the wait is in the background, and the promise ends only when the stream is closed', async () => {
    const m = monitor();
    let closed = false;
    const stopped = Promise.resolve(stopNative(m, 'win32')).then(() => { closed = true; });
    await new Promise((ok) => setTimeout(ok, 20));
    assert.deepEqual([m.calls, closed], [['background'], false]);
    m.close();
    await stopped;
    assert.equal(closed, true);
});

test('macOS: closed before the call returns, so that no new tap opens beside the old one', () => {
    const m = monitor();
    assert.equal(stopNative(m, 'darwin'), undefined);
    assert.deepEqual(m.calls, ['stop']);
});

test('an older native module and no capture at all work on both', () => {
    for (const platform of ['win32', 'darwin']) {
        const m = monitor({ background: false });
        assert.equal(stopNative(m, platform), undefined);
        assert.deepEqual(m.calls, ['stop']);
        assert.equal(stopNative(null, platform), undefined);
    }
});
