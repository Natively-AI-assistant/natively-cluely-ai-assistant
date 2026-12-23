// 2026-12-22: after a window crash loop (or three GPU process crashes within an
// hour), Windows starts the next launches with graphics acceleration off, until
// a new Electron tries the GPU again. macOS never does. Both platform branches
// are driven with an injected platform; the main.ts wiring is read from source.
//
// Run: node scripts/build-electron.js && node --test electron/utils/__tests__/GpuFallback2026_12_22.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const G = require(path.join(repoRoot, 'dist-electron/electron/utils/gpuFallback.js'));
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-fallback-'));
  return { dir, file: G.gpuFallbackPath(dir) };
}

function record(file, platform, over = {}) {
  return G.recordGpuFallback({
    file, platform, electronVersion: '43.7.7', appVersion: '3.3.3',
    reason: 'renderer_crash_loop', runningWithGpuOff: false, ...over,
  }, () => new Date('2026-12-22T10:00:00Z'));
}

function startup(file, platform, electronVersion = '43.7.7') {
  let disabled = 0;
  const lines = [];
  const out = G.applyGpuFallbackAtStartup({ file, platform, electronVersion, disable: () => { disabled++; }, log: (l) => lines.push(l) });
  return { out, disabled, lines };
}

test('Windows: a crash loop turns graphics acceleration off from the next launch', () => {
  const { dir, file } = tmpFile();
  try {
    assert.equal(record(file, 'win32'), 'recorded');
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(state, { disableGpu: true, electron: '43.7.7', app: '3.3.3', since: '2026-12-22T10:00:00.000Z', reason: 'renderer_crash_loop' });
    assert.deepEqual(fs.readdirSync(dir), ['gpu-fallback.json'], 'written whole: no temp file left');
    const { out, disabled, lines } = startup(file, 'win32');
    assert.equal(out.apply, true);
    assert.equal(disabled, 1, 'app.disableHardwareAcceleration ran');
    assert.match(lines[0], /graphics acceleration OFF for this run \(renderer_crash_loop on Electron 43\.7\.7/);
    // It stays off for the following launches on the same Electron.
    assert.equal(startup(file, 'win32').disabled, 1);
    assert.equal(fs.existsSync(file), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows: a new Electron tries the GPU again, and a loop on it records it again', () => {
  const { dir, file } = tmpFile();
  try {
    record(file, 'win32');
    const { out, disabled, lines } = startup(file, 'win32', '44.0.0');
    assert.equal(out.apply, false);
    assert.equal(out.reason, 'new_electron_retries');
    assert.equal(disabled, 0);
    assert.equal(fs.existsSync(file), false, 'the old decision is removed');
    assert.match(lines[0], /graphics acceleration on: new_electron_retries/);
    assert.equal(record(file, 'win32', { electronVersion: '44.0.0' }), 'recorded');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('macOS: never turned off, and a file from elsewhere is removed', () => {
  const { dir, file } = tmpFile();
  try {
    assert.equal(G.gpuFallbackSupported('darwin'), false);
    assert.equal(record(file, 'darwin'), 'not_on_this_platform');
    assert.equal(fs.existsSync(file), false, 'nothing written on macOS');
    record(file, 'win32'); // e.g. a profile copied over
    const { out, disabled } = startup(file, 'darwin');
    assert.equal(out.apply, false);
    assert.equal(out.reason, 'not_on_this_platform');
    assert.equal(disabled, 0);
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('other platforms have no fallback', () => {
  assert.equal(G.gpuFallbackSupported('linux'), false);
  assert.equal(G.gpuFallbackSupported('win32'), true);
  assert.deepEqual(G.decideGpuFallbackAtStartup('linux', { disableGpu: true, electron: '1', app: '', since: '', reason: 'gpu_crash_loop' }, '1'),
    { apply: false, remove: true, reason: 'not_on_this_platform' });
});

test('a loop while the GPU is already off records nothing new', () => {
  const { dir, file } = tmpFile();
  try {
    assert.equal(record(file, 'win32', { runningWithGpuOff: true }), 'already_off');
    assert.equal(fs.existsSync(file), false);
    assert.equal(record(file, 'win32'), 'recorded');
    assert.equal(record(file, 'win32', { reason: 'gpu_crash_loop' }), 'already_off', 'same Electron: kept as first written');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).reason, 'renderer_crash_loop');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no file, a broken file, or a file that cannot be read: the GPU stays on, never throws', () => {
  const { dir, file } = tmpFile();
  try {
    let r = startup(file, 'win32');
    assert.equal(r.out.apply, false);
    assert.equal(r.out.reason, 'none');
    assert.deepEqual(r.lines, [], 'nothing to say without a file');
    fs.writeFileSync(file, '{"disableGpu": tr');
    r = startup(file, 'win32');
    assert.equal(r.out.apply, false);
    assert.equal(fs.existsSync(file), false, 'a broken file is removed');
    for (const raw of ['null', '[]', '{"disableGpu":false,"electron":"43.7.7"}', '{"disableGpu":true}', '{"disableGpu":true,"electron":""}']) {
      assert.equal(G.parseGpuFallback(raw), null, raw);
    }
    // disable() throwing (called after app ready by mistake) leaves the GPU on.
    record(file, 'win32');
    const lines = [];
    const out = G.applyGpuFallbackAtStartup({ file, platform: 'win32', electronVersion: '43.7.7', disable: () => { throw new Error('after ready'); }, log: (l) => lines.push(l) });
    assert.equal(out.apply, false);
    assert.ok(lines.some((l) => /could not turn graphics acceleration off: after ready/.test(l)));
    // A folder that cannot be written: 'failed', never a throw.
    const blocker = path.join(dir, 'blocker');
    fs.writeFileSync(blocker, '');
    assert.equal(record(path.join(blocker, 'gpu-fallback.json'), 'win32'), 'failed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GPU crash loop: three crashes inside an hour, older ones forgiven', () => {
  let now = 0;
  const d = new G.GpuCrashLoopDetector(() => now);
  assert.equal(d.note(), false);
  now += 20 * 60_000;
  assert.equal(d.note(), false);
  now += 41 * 60_000; // the first is now over an hour old
  assert.equal(d.note(), false);
  now += 10 * 60_000;
  assert.equal(d.note(), true, 'three within the last hour');
  assert.equal(G.GPU_CRASH_LOOP_COUNT, 3);
  assert.equal(G.GPU_CRASH_LOOP_WINDOW_MS, 3_600_000);
  for (const r of ['crashed', 'abnormal-exit', 'oom', 'launch-failed', 'integrity-failure']) assert.equal(G.isProcessCrashReason(r), true, r);
  for (const r of ['killed', 'clean-exit', undefined, 7]) assert.equal(G.isProcessCrashReason(r), false, String(r));
});

test('the give-up dialog says when the next launch runs without the GPU', () => {
  assert.match(G.crashLoopDialogMessage('recorded'), /start with graphics acceleration turned off next time/);
  for (const o of ['already_off', 'not_on_this_platform', 'failed', null]) {
    assert.equal(G.crashLoopDialogMessage(o), 'A window keeps crashing while rendering. Please restart Natively. If this continues, update to the latest version.');
  }
});

test('main.ts: decided before app ready after the userData override; recorded on both loops; the dialog uses it', () => {
  const main = read('electron/main.ts');
  const override = main.indexOf("app.setPath('userData', agentUserData);");
  const apply = main.indexOf('applyGpuFallbackAtStartup({');
  const lock = main.indexOf('const gotSingleInstanceLock = ');
  assert.ok(override > 0 && apply > override && apply < lock, 'after the profile override, at module scope');
  assert.ok(apply < main.indexOf('async function initializeApp()'), 'module scope, so before app ready');
  assert.match(main, /disable: \(\) => app\.disableHardwareAcceleration\(\),/);
  assert.match(main, /runningWithGpuOff: gpuOffThisRun,/);
  const giveUp = main.slice(main.indexOf("logCrashConsole('render-process-gone-loop-giveup'"));
  const rec = giveUp.indexOf("recordGpuFallbackSafely('renderer_crash_loop')");
  assert.ok(rec > 0 && rec < giveUp.indexOf('dialog.showErrorBox('), 'recorded before the blocking dialog');
  assert.ok(giveUp.indexOf('crashLoopDialogMessage(gpuOutcome)') > rec);
  assert.ok(rec < giveUp.indexOf("terminateAfterFatalError('render-process-gone-loop-giveup', 1)"));
  const child = main.slice(main.indexOf("app.on('child-process-gone', (_event, details) => {"));
  const handler = child.slice(0, child.indexOf('\n  });'));
  const quitting = handler.indexOf("emergencyCloseDatabase('child-process-gone');\n      return;");
  const loop = handler.indexOf("if (details?.type === 'GPU' && isProcessCrashReason(details?.reason) && gpuCrashLoop.note()) {");
  assert.ok(quitting > 0 && loop > quitting, 'counted only when not quitting: the quit branch returns first');
  assert.ok(handler.indexOf("recordGpuFallbackSafely('gpu_crash_loop')") > loop);
});

test('the run summary says when a run had the GPU off', async () => {
  const { summarizeRunEnd } = await import(pathToFileURL(path.join(repoRoot, 'src/lib/funnel/runEnd.mjs')).href);
  const base = { pid: 4242, version: '3.3.3', lastEvent: 'will-quit', quitReason: 'user-quit', startedAt: '2026-12-22T10:00:00Z', lastEventAt: '2026-12-22T10:30:00Z' };
  const on = summarizeRunEnd({ ...base, env: { platform: 'win32', arch: 'x64', osRelease: '10.0.26100', gpuOff: true } }, '3.3.3');
  const off = summarizeRunEnd({ ...base, env: { platform: 'win32', arch: 'x64', osRelease: '10.0.26100' } }, '3.3.3');
  assert.equal(on.props.gpu_off, true);
  assert.equal(on.props.os_version, 26100);
  assert.equal('gpu_off' in off.props, false, 'left out when the GPU was on');
  const catalog = read('src/lib/funnel/funnelCatalog.mjs');
  assert.match(catalog, /gpu_off: BOOL,/);
  const tracker = read('electron/utils/lifecycleTracker.ts');
  assert.match(tracker, /noteGpuOff\(\): void \{/);
});
