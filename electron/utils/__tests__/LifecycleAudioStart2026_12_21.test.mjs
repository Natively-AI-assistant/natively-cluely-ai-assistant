// 2026-12-21: the audio start breadcrumbs (audio/captureStartGuard.ts) live on
// the lifecycle marker and are written at once, so a run that dies inside a
// native capture start leaves them for the next launch. Both platforms.
//
// Drives the REAL compiled module with an Electron stub.
// Run via: npm run build:electron && node --test electron/utils/__tests__/LifecycleAudioStart2026_12_21.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPILED = path.join(__dirname, '../../../dist-electron/electron/utils/lifecycleTracker.js');
const skip = fs.existsSync(COMPILED) ? false : 'run `npm run build:electron` first';

let userData = '';
const electronStub = {
  app: {
    getPath: (key) => (key === 'userData' ? userData : os.tmpdir()),
    getVersion: () => '3.3.3',
    on: () => {},
    whenReady: () => Promise.resolve(),
  },
  powerMonitor: { on: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
  WebContents: class {},
  utilityProcess: {},
};
const electronPath = require.resolve('electron');
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: electronStub };

const { LifecycleTracker } = skip ? {} : require(COMPILED);
const { summarizeRunEnd } = await import('../../../src/lib/funnel/runEnd.mjs');
const onDisk = () => JSON.parse(fs.readFileSync(path.join(userData, 'lifecycle-marker.json'), 'utf8'));

async function launch(platform) {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-audio-start-'));
  LifecycleTracker.instance = null;
  const tracker = LifecycleTracker.getInstance();
  tracker.install(() => {}, platform);
  await new Promise((r) => setImmediate(r));
  return tracker;
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: a start is on disk at once and cleared per channel`, { skip }, async () => {
    const tracker = await launch(platform);
    tracker.noteAudioStart('mic', 'default');
    tracker.noteAudioStart('system', 'default');
    assert.deepEqual(Object.keys(onDisk().audioStart).sort(), ['mic', 'system']);
    // The process dies here: the next launch reports both.
    const died = onDisk();
    assert.equal(summarizeRunEnd({ ...died, pid: died.pid + 1 }, '3.3.3').props.audio_start, 'both');

    tracker.clearAudioStart('mic');
    assert.deepEqual(Object.keys(onDisk().audioStart), ['system']);
    tracker.clearAudioStart('system');
    assert.equal(onDisk().audioStart, undefined, 'nothing pending, nothing reported');
    tracker.clearAudioStart('system'); // idempotent
    fs.rmSync(userData, { recursive: true, force: true });
  });
}

// 2026-12-22 review: the native step reached rides on the pending start, and the
// marker is written by temp file + rename, so a crash mid-write cannot leave it
// empty (it carries the breadcrumbs, written while a native start runs).
const { writeFileAtomic } = skip ? {} : require(COMPILED);

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: the native step is recorded on a pending start only`, { skip }, async () => {
    const tracker = await launch(platform);
    tracker.noteAudioStage('system', 'tap');
    assert.equal(onDisk().audioStart, undefined, 'no start, no step');
    tracker.noteAudioStart('system', 'default');
    tracker.noteAudioStage('system', 'tap');
    assert.equal(onDisk().audioStart.system.stage, 'tap');
    assert.equal(onDisk().audioStart.system.route, 'default');
    tracker.clearAudioStart('system');
    assert.equal(onDisk().audioStart, undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  });
}

test('the marker write leaves no temp file and replaces the old contents whole', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-atomic-'));
  const file = path.join(dir, 'lifecycle-marker.json');
  try {
    fs.writeFileSync(file, '{"old":true,"padding":"' + 'x'.repeat(500) + '"}');
    writeFileAtomic(file, '{"new":true}');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"new":true}');
    assert.deepEqual(fs.readdirSync(dir), ['lifecycle-marker.json'], 'the temp file was renamed away');
    // Rename refused (a Windows scanner holding the file): the plain write still lands.
    const realRename = fs.renameSync;
    fs.renameSync = () => { const e = new Error('EPERM'); e.code = 'EPERM'; throw e; };
    try { writeFileAtomic(file, '{"fallback":true}'); } finally { fs.renameSync = realRename; }
    assert.equal(fs.readFileSync(file, 'utf8'), '{"fallback":true}');
    assert.deepEqual(fs.readdirSync(dir), ['lifecycle-marker.json'], 'the temp file was cleaned up');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
