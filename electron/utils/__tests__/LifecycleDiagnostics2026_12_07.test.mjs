// electron/utils/__tests__/LifecycleDiagnostics2026_12_07.test.mjs
//
// 2026-12-07: the marker keeps the computer's last power signal and the
// windows open, and the tracker tells listeners (FunnelTelemetry process_gone)
// when a process dies while the app keeps running. Both platforms, injected.
//
// Drives the REAL compiled module with an Electron stub.
// Run via: npm run build:electron && node --test electron/utils/__tests__/LifecycleDiagnostics2026_12_07.test.mjs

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
let handlers = {};
let powerHandlers = {};
let windows = [];
const electronStub = {
  app: {
    getPath: (key) => (key === 'userData' ? userData : os.tmpdir()),
    getVersion: () => '3.3.2',
    on: (event, fn) => { (handlers[event] ||= []).push(fn); },
    whenReady: () => Promise.resolve(),
  },
  powerMonitor: { on: (event, fn) => { (powerHandlers[event] ||= []).push(fn); } },
  BrowserWindow: { getAllWindows: () => windows },
  WebContents: class {},
  utilityProcess: {},
};
const electronPath = require.resolve('electron');
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: electronStub };

const { LifecycleTracker, POWER_MONITOR_EVENTS } = skip ? {} : require(COMPILED);
const { summarizeRunEnd, POWER_EVENTS } = await import('../../../src/lib/funnel/runEnd.mjs');

const fire = (event, ...args) => { for (const fn of handlers[event] || []) fn(...args); };
const power = (event) => { for (const fn of powerHandlers[event] || []) fn(); };
const tickAll = () => new Promise((r) => setImmediate(r));
const onDisk = () => JSON.parse(fs.readFileSync(path.join(userData, 'lifecycle-marker.json'), 'utf8'));
const nextLaunchReads = () => { const m = onDisk(); return summarizeRunEnd({ ...m, pid: m.pid + 1 }, '3.3.2').props; };

function fakeWindow() {
  const w = { destroyed: false, closed: [], isDestroyed() { return this.destroyed; }, once(ev, fn) { if (ev === 'closed') this.closed.push(fn); } };
  w.close = () => { w.destroyed = true; windows = windows.filter((x) => x !== w); for (const fn of w.closed) fn(); };
  return w;
}

async function launch(platform) {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-diag-'));
  handlers = {}; powerHandlers = {}; windows = [];
  LifecycleTracker.instance = null;
  const tracker = LifecycleTracker.getInstance();
  tracker.install(() => {}, platform);
  await tickAll(); // whenReady().then(...)
  return tracker;
}

test('the tracker records exactly the power events runEnd.mjs knows', { skip }, () => {
  assert.deepEqual([...POWER_MONITOR_EVENTS].sort(), [...POWER_EVENTS].sort());
});

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: the last power signal is on the marker and reaches the run-end report`, { skip }, async () => {
    await launch(platform);
    for (const ev of POWER_MONITOR_EVENTS) assert.equal((powerHandlers[ev] || []).length, 1, `${ev} is heard once`);
    power('lock-screen');
    power('suspend');
    assert.equal(onDisk().power.event, 'suspend');
    const props = nextLaunchReads();
    assert.equal(props.how, 'vanished');
    assert.equal(props.last_power, 'suspend');
    assert.equal(props.power_min, 0);
  });

  test(`${platform}: the windows open are counted as they come and go, zero included`, { skip }, async () => {
    await launch(platform);
    const a = fakeWindow(); const b = fakeWindow();
    windows.push(a); fire('browser-window-created', {}, a); await tickAll();
    windows.push(b); fire('browser-window-created', {}, b); await tickAll();
    assert.equal(onDisk().windows, 2);
    a.close(); await tickAll();
    assert.equal(onDisk().windows, 1);
    b.close(); await tickAll();
    assert.equal(onDisk().windows, 0);
    assert.equal(nextLaunchReads().windows_open, 0);
  });

  test(`${platform}: listeners hear a dead renderer or helper with what process_gone needs, and a quit's closing windows say so`, { skip }, async () => {
    const tracker = await launch(platform);
    const heard = [];
    tracker.onProcessGone((i) => heard.push(i));
    tracker.onProcessGone(() => { throw new Error('a bad listener'); });
    const wc = { id: 3, getURL: () => 'file:///x/index.html?window=overlay' };
    fire('render-process-gone', {}, wc, { reason: 'crashed', exitCode: 11 });
    fire('child-process-gone', {}, { type: 'GPU', reason: 'oom', exitCode: 1 });
    fire('child-process-gone', {}, { type: 'Utility', reason: 'abnormal-exit', exitCode: 1, serviceName: 'audio' });
    fire('before-quit', {});
    fire('render-process-gone', {}, wc, { reason: 'clean-exit', exitCode: 0 });
    assert.deepEqual(heard, [
      { kind: 'renderer', reason: 'crashed', url: 'file:///x/index.html?window=overlay', quitting: false },
      { kind: 'gpu', reason: 'oom', quitting: false },
      { kind: 'helper', reason: 'abnormal-exit', quitting: false },
      { kind: 'renderer', reason: 'clean-exit', url: 'file:///x/index.html?window=overlay', quitting: true },
    ]);
    // The marker still records the incident as before.
    assert.equal(onDisk().lastIncident.event, 'render-process-gone');
  });

  test(`${platform}: a renderer whose URL cannot be read is still heard`, { skip }, async () => {
    const tracker = await launch(platform);
    const heard = [];
    tracker.onProcessGone((i) => heard.push(i));
    fire('render-process-gone', {}, { id: 4, getURL: () => { throw new Error('destroyed'); } }, { reason: 'crashed', exitCode: 11 });
    assert.equal(heard.length, 1);
    assert.equal(heard[0].url, '');
  });
}
