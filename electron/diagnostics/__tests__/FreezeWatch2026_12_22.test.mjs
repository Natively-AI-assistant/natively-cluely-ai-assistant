// 2026-12-22: the main-thread freeze watch (electron/diagnostics/freezeWatch.ts).
// A worker thread watches a heartbeat in shared memory. These tests block the
// real main thread (busy loops) with short thresholds: a freeze is reported
// with its length and what began just before it; a short stall, or a dialog
// the app holds on purpose, is not; a process killed mid-freeze leaves a marker
// the next launch reads (app_run_ended frozen / freeze_sec). Plain Node worker
// threads: the same on macOS and Windows (the kill uses child.kill, which is
// TerminateProcess on Windows).
//
// Run: node scripts/build-electron.js && node --test electron/diagnostics/__tests__/FreezeWatch2026_12_22.test.mjs

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { summarizeRunEnd } from '../../../src/lib/funnel/runEnd.mjs';
import { checkFunnelProps } from '../../../src/lib/funnel/funnelCatalog.mjs';
import { filterByCatalogue } from '../../services/telemetry/catalogueCore.mjs';
import { frameFields } from '../crashReportsCore.mjs';
import { unlessHeldUp } from './_heldUp.mjs';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DIST = path.join(repoRoot, 'dist-electron/electron/diagnostics/freezeWatch.js');
const FW = require(DIST);
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const CATALOGUE = JSON.parse(read('electron/services/telemetry/eventCatalogue.json'));

const TIMING = { reportMs: 300, markerMs: 600, tickMs: 50, beatMs: 25 };
const STATE = { meeting: true, models: ['stt_whisper'], phase: 'running' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const busy = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* the main thread is stuck */ } };

function userData() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'natively-freeze-'));
}

function start(dir, freezes, more = {}) {
  return FW.startFreezeWatch({
    ...more,
    userDataDir: dir, pid: process.pid, runStartedAt: new Date().toISOString(), version: '3.3.3',
    initialState: STATE, timing: TIMING,
    onFreeze: (ms, state, suspects, how) => freezes.push({ ms, state, suspects, how }),
  });
}

afterEach(() => FW.__resetFreezeWatchForTests());

/** A test of times: tried again when the computer itself stood still (_heldUp.mjs). */
const timed = (run) => unlessHeldUp(run, () => FW.__resetFreezeWatchForTests());

test('what a held-up computer spoils is tried again; a defect is still told', async () => {
  let runs = 0;
  let resets = 0;
  const failing = (times) => unlessHeldUp(async () => { runs++; assert.ok(runs > times, `run ${runs}`); }, () => { resets++; });
  await failing(0)();
  assert.deepEqual([runs, resets], [1, 0], 'nothing went wrong: once');
  runs = 0;
  await failing(2)();
  assert.deepEqual([runs, resets], [3, 2], 'each try starts anew');
  runs = 0;
  await assert.rejects(failing(Infinity)(), /run 3/);
  assert.equal(runs, 3, 'three times wrong is wrong');
});

test('a freeze is reported once the main thread answers again: how long, what ran, what began just before', { timeout: 45_000 }, timed(async () => {
  const dir = userData();
  const freezes = [];
  assert.equal(start(dir, freezes), true);
  await sleep(200);
  FW.setFreezeWatchState({ meeting: true, models: ['embed', 'stt_whisper'], phase: 'running' });
  await sleep(100);
  FW.noteWorkStart('export-debug-logs');
  busy(1200);
  // The marker was written while it lasted, and is gone once it ended.
  await sleep(400);
  assert.equal(freezes.length, 1, JSON.stringify(freezes));
  assert.ok(freezes[0].ms >= 1000 && freezes[0].ms < 2500, `measured ${freezes[0].ms} ms`);
  assert.deepEqual(freezes[0].state, { meeting: true, models: ['embed', 'stt_whisper'], phase: 'running' });
  assert.deepEqual(freezes[0].suspects, ['export-debug-logs']);
  assert.equal(fs.existsSync(path.join(dir, FW.FREEZE_MARKER_FILE)), false);
}));

// 2026-12-29: 42 of 63 freezes told from Macs came while the app did nothing. The
// report now says whether the main process worked, or waited for the system.
test('a freeze says whether the main process was busy or waited', { timeout: 45_000 }, timed(async () => {
  const freezes = [];
  start(userData(), freezes);
  await sleep(200);
  busy(1000);
  await sleep(300);
  // Held in one system call: as long, and hardly any processor time.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  await sleep(300);
  assert.equal(freezes.length, 2, JSON.stringify(freezes));
  const [worked, waited] = freezes.map((f) => f.how);
  assert.ok(worked.cpuMs >= 500, `busy: ${JSON.stringify(worked)}`);
  assert.ok(waited.cpuMs < worked.cpuMs / 2, `waiting ${JSON.stringify(waited)} against busy ${JSON.stringify(worked)}`);
  for (const how of [worked, waited]) assert.ok(how.lateMs >= 0 && how.lateMs < 1000, JSON.stringify(how));
}));

test('a freeze names the calls it was stuck in, and for how long', { timeout: 45_000 }, timed(async () => {
  const freezes = [];
  // Not watching yet: the call just runs.
  assert.equal(FW.timeCall('native:early', () => 7), 7);
  start(userData(), freezes);
  await sleep(200);
  assert.equal(FW.timeCall('quick', () => 'answer'), 'answer');
  assert.throws(() => FW.timeCall('get-input-devices', () => FW.timeCall('native:getInputDevices', () => { busy(1200); throw new Error('no device'); })), /no device/);
  await sleep(300);
  assert.equal(freezes.length, 1);
  assert.equal(freezes[0].how.calls.length, 2, JSON.stringify(freezes[0].how.calls));
  assert.match(freezes[0].how.calls[0], /^native:getInputDevices=1\.[2-9]$/);
  assert.match(freezes[0].how.calls[1], /^get-input-devices=1\.[2-9]$/);
  // The next one was in none of them.
  busy(1200);
  await sleep(300);
  assert.deepEqual(freezes[1].how.calls, []);
}));

// A stand-in for the native module: it says in turn where the main thread stands.
function fakeNative(dir, places) {
  const file = path.join(dir, 'fake-native.cjs');
  fs.writeFileSync(file, `const places = ${JSON.stringify(places)}; let n = 0; exports.mainThreadStack = () => places[Math.min(n++, places.length - 1)];`);
  return file;
}

test('a freeze says where the main thread stood, and whether it moved on', { timeout: 45_000 }, timed(async () => {
  for (const [places, stack, moved] of [
    [[['a+0x1', 'b+0x2']], ['a+0x1', 'b+0x2'], false],
    [[['a+0x1', 'b+0x2'], ['c+0x3', 'b+0x2']], ['a+0x1', 'b+0x2'], true],
    // Not readable at first: the second look is the one told, and nothing is said of moving.
    [[null, ['a+0x1']], ['a+0x1'], null],
    [[null], [], null],
  ]) {
    const dir = userData();
    const freezes = [];
    start(dir, freezes, { nativeFile: fakeNative(dir, places) });
    await sleep(200);
    busy(900);
    await sleep(300);
    assert.equal(freezes.length, 1, JSON.stringify(freezes));
    assert.deepEqual(freezes[0].how.stack, stack);
    assert.equal(freezes[0].how.moved, moved);
    FW.__resetFreezeWatchForTests();
  }
}));

// The whole way with the real module, on whichever system runs this: a main thread that waits in the system.
const BINARY = { darwin: `index.darwin-${process.arch}.node`, win32: `index.win32-${process.arch}-msvc.node` }[process.platform];
const NATIVE = BINARY && path.join(repoRoot, 'native-module', BINARY);
const real = NATIVE && fs.existsSync(NATIVE) ? require(NATIVE) : null;
test('the real native module names where a waiting main thread stands', { timeout: 45_000, skip: typeof real?.noteMainThread !== 'function' && 'no native module built from this code' }, timed(async () => {
  real.noteMainThread();
  assert.equal(real.mainThreadStack(), null, 'never asked about the thread that asks');
  const freezes = [];
  start(userData(), freezes, { nativeFile: NATIVE });
  await sleep(300);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
  await sleep(400);
  assert.equal(freezes.length, 1, JSON.stringify(freezes));
  const { stack, moved } = freezes[0].how;
  console.log(stack.join('\n'));
  assert.ok(stack.length >= 3, JSON.stringify(stack));
  assert.match(stack[0], process.platform === 'win32' ? /^(ntdll|win32u)\.dll\+0x/ : /^libsystem_kernel\.dylib:/);
  assert.equal(moved, false, 'it waited in one place');
  for (const place of stack) assert.match(place, /^(<jit>|[^\\/,]+(\+0x[0-9a-f]+|:[^\\/,]+))$/);
}));

// The main thread stuck in loading a library holds the lock that naming a place needs: the watching
// thread then waits as long. It must not take its own wait for a computer that slept.
test('a look that has to wait for the main thread loses neither the freeze nor its marker', { timeout: 45_000 }, timed(async () => {
  const dir = userData();
  const file = path.join(dir, 'slow-native.cjs');
  const seen = path.join(dir, 'marker-seen');
  fs.writeFileSync(file, `
    const fs = require('node:fs');
    exports.mainThreadStack = () => {
      if (fs.existsSync(${JSON.stringify(path.join(dir, FW.FREEZE_MARKER_FILE))})) fs.writeFileSync(${JSON.stringify(seen)}, '1');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900);
      return ['a+0x1'];
    };`);
  const freezes = [];
  start(dir, freezes, { nativeFile: file });
  await sleep(200);
  busy(1300);
  await sleep(1200);
  assert.equal(freezes.length, 1, JSON.stringify(freezes));
  assert.ok(freezes[0].ms >= 1100 && freezes[0].ms < 2600, `measured ${freezes[0].ms} ms`);
  assert.deepEqual(freezes[0].how.stack, ['a+0x1']);
  assert.ok(fs.existsSync(seen), 'an app ended while the look still waits left its marker');
  assert.equal(fs.existsSync(path.join(dir, FW.FREEZE_MARKER_FILE)), false);
}));

test('a freeze says how busy the computer was and what came back from the disk; without the native module the rest is still told', { timeout: 45_000 }, timed(async () => {
  for (const nativeFile of [undefined, null, path.join(os.tmpdir(), 'not-there.node')]) {
    const freezes = [];
    start(userData(), freezes, { nativeFile });
    await sleep(200);
    busy(1000);
    await sleep(300);
    assert.equal(freezes.length, 1);
    const { how } = freezes[0];
    assert.deepEqual([how.stack, how.moved], [[], null]);
    assert.ok(Number.isInteger(how.computerPct) && how.computerPct > 0 && how.computerPct <= 100, JSON.stringify(how));
    assert.ok(Number.isInteger(how.pageIns) && how.pageIns >= 0, JSON.stringify(how));
    FW.__resetFreezeWatchForTests();
  }
}));

test('the places fit the server\'s 300 characters whole, nearest first', () => {
  const stack = Array.from({ length: 24 }, (_, i) => `CoreFoundation:SomeFunctionName_${i}`);
  const f = frameFields(stack);
  assert.deepEqual(Object.keys(f), ['frames', 'frames_more', 'frames_rest']);
  for (const list of Object.values(f)) assert.ok(list.join(',').length <= 290);
  const told = Object.values(f).flat();
  assert.deepEqual(told, stack.slice(0, told.length));
  assert.ok(told.length >= 20);
  assert.deepEqual(frameFields(['a+0x1']), { frames: ['a+0x1'] });
  for (const none of [[], null, undefined, 'text']) assert.deepEqual(frameFields(none), {});
});

test('slow calls: only those that ran during the freeze, the last four', () => {
  const calls = [
    { label: 'before', at: 1_000, ms: 2_000 },
    { label: 'native:getOutputDevices', at: 9_900, ms: 1_500 },
    { label: 'native:MicrophoneCapture.start', at: 11_500, ms: 18_140 },
    { label: 'after', at: 31_000, ms: 1_200 },
  ];
  assert.deepEqual(FW.slowCallsDuring(10_000, 20_000, calls), ['native:getOutputDevices=1.5', 'native:MicrophoneCapture.start=18.1']);
  const many = Array.from({ length: 6 }, (_, i) => ({ label: `c${i}`, at: 10_000 + i, ms: 1_000 }));
  assert.deepEqual(FW.slowCallsDuring(10_000, 20_000, many), ['c2=1', 'c3=1', 'c4=1', 'c5=1']);
});

test('a stall shorter than the threshold is not a freeze', { timeout: 45_000 }, timed(async () => {
  const freezes = [];
  start(userData(), freezes);
  await sleep(150);
  busy(150);
  await sleep(300);
  assert.equal(freezes.length, 0);
}));

test('a dialog the app holds on purpose (holdFreezeWatch) is not a freeze', { timeout: 45_000 }, timed(async () => {
  const freezes = [];
  start(userData(), freezes);
  await sleep(150);
  const out = FW.holdFreezeWatch(() => { busy(900); return 'ok'; });
  assert.equal(out, 'ok');
  await sleep(400);
  assert.equal(freezes.length, 0);
}));

test('suspects: only work begun from just before the last beat to just after it', () => {
  const at = 10_000;
  const entries = [
    { label: 'long-before', at: at - 2_000 },
    { label: 'just-before', at: at - 50 },
    { label: 'at-the-beat', at: at + 100 },
    { label: 'just-before', at: at + 120 },
    { label: 'long-after', at: at + 5_000 },
  ];
  assert.deepEqual(FW.suspectsFor(at, entries), ['just-before', 'at-the-beat']);
});

test('a process killed mid-freeze leaves a marker; the next launch reads it once and app_run_ended says frozen', { timeout: 30_000 }, async () => {
  const dir = userData();
  const script = path.join(dir, 'freeze-child.cjs');
  fs.writeFileSync(script, `
    const FW = require(${JSON.stringify(DIST)});
    FW.startFreezeWatch({
      userDataDir: ${JSON.stringify(dir)}, pid: process.pid, runStartedAt: new Date().toISOString(), version: '3.3.3',
      initialState: { meeting: true, models: ['decider'], phase: 'running' },
      nativeFile: ${JSON.stringify(fakeNative(dir, [['CoreAudio:AudioObjectGetPropertyData', 'b+0x2']]))},
      timing: ${JSON.stringify(TIMING)}, onFreeze: () => {},
    });
    // The message goes out first (a send is flushed by the event loop), then the main thread sticks.
    setTimeout(() => process.send('frozen', () => { const end = Date.now() + 30000; while (Date.now() < end) {} }), 200);
  `);
  const child = fork(script, [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const cleanup = () => { try { child.kill('SIGKILL'); } catch { /* gone */ } };
  process.once('exit', cleanup);
  const startedAt = new Date().toISOString();
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('the child never said it was frozen')), 10_000);
    child.once('message', () => { clearTimeout(t); resolve(); });
    child.once('error', reject);
  });
  const marker = path.join(dir, FW.FREEZE_MARKER_FILE);
  const until = Date.now() + 8_000;
  while (!fs.existsSync(marker) && Date.now() < until) await sleep(50);
  assert.ok(fs.existsSync(marker), 'the worker wrote the marker while the main thread was stuck');
  await sleep(700); // a refresh or two of lastSeenAt
  const exited = new Promise((r) => child.once('exit', r));
  child.kill('SIGKILL');
  await exited;

  FW.__resetFreezeWatchForTests();
  const prev = FW.takePreviousRunFreeze(dir);
  assert.deepEqual(prev.stack, ['CoreAudio:AudioObjectGetPropertyData', 'b+0x2'], 'where it stood goes into the marker too');
  assert.equal(prev.pid, child.pid);
  assert.deepEqual(prev.state, { meeting: true, models: ['decider'], phase: 'running' });
  assert.equal(fs.existsSync(marker), false, 'read once, then removed');
  assert.equal(FW.takePreviousRunFreeze(dir), prev, 'a second reader gets the same');

  const runMarker = { pid: child.pid, startedAt, lastEvent: 'app-start', lastEventAt: startedAt, quitReason: null, version: '3.3.3' };
  const r = summarizeRunEnd(runMarker, '3.3.3', { freeze: prev });
  assert.equal(r.props.how, 'vanished');
  assert.equal(r.props.frozen, true);
  assert.ok(Number.isInteger(r.props.freeze_sec) && r.props.freeze_sec >= 0, `freeze_sec ${r.props.freeze_sec}`);
  assert.deepEqual(checkFunnelProps('app_run_ended', r.props), { ok: true, props: r.props });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a freeze marker is not another run\'s, and not said of a run that quit', () => {
  const startedAt = '2026-12-22T10:00:00.000Z';
  const freeze = { pid: 77, runStartedAt: '2026-12-22T10:00:01.000Z', startedAt: '2026-12-22T10:30:00.000Z', lastSeenAt: '2026-12-22T10:30:25.000Z' };
  const marker = (o = {}) => ({ pid: 77, startedAt, lastEvent: 'app-start', lastEventAt: startedAt, quitReason: null, version: '3.3.3', ...o });
  assert.equal(summarizeRunEnd(marker(), '3.3.3', { freeze }).props.freeze_sec, 25);
  assert.equal(summarizeRunEnd(marker({ pid: 78 }), '3.3.3', { freeze }).props.frozen, undefined, 'another pid');
  assert.equal(summarizeRunEnd(marker({ startedAt: '2026-12-21T10:00:00.000Z' }), '3.3.3', { freeze }).props.frozen, undefined, 'a reused pid, another day');
  assert.equal(summarizeRunEnd(marker({ lastEvent: 'clean-exit' }), '3.3.3', { freeze }).props.frozen, undefined, 'a run that quit');
  assert.equal(summarizeRunEnd(marker(), '3.3.3', { freeze: null }).props.frozen, undefined);
});

test('the main_freeze event fits its catalogue entry', () => {
  const props = { freeze_sec: 12.4, meeting: true, models: ['stt_whisper'], phase: 'running', cpu_used_sec: 0.2, watch_late_sec: 0, ipc_before: ['export-debug-logs'], slow_calls: ['native:MicrophoneCapture.start=18.1', 'start-meeting=18.2'] };
  const { droppedFields, event } = filterByCatalogue({ name: 'main_freeze', properties: props }, CATALOGUE);
  assert.deepEqual(droppedFields, []);
  assert.equal(event.properties.ipc_before, 'export-debug-logs');
  assert.equal(event.properties.cpu_used_sec, 0.2);
  assert.equal(event.properties.watch_late_sec, 0);
  assert.equal(event.properties.slow_calls, 'native:MicrophoneCapture.start=18.1,start-meeting=18.2');
  const where = {
    frames: ['libsystem_kernel.dylib:mach_msg2_trap'], frames_more: ['Electron Framework+0x1'], frames_rest: ['<jit>'], moved: false, page_ins: 12000,
    computer_busy_pct: 97, computer_state: 'locked', power_event: 'suspend', power_event_sec: 4.2,
  };
  const told = filterByCatalogue({ name: 'main_freeze', properties: { ...props, ...where } }, CATALOGUE);
  assert.deepEqual(told.droppedFields, []);
  assert.equal(told.event.properties.frames, 'libsystem_kernel.dylib:mach_msg2_trap');
  assert.equal(told.event.properties.computer_state, 'locked');
});

test('wiring: started after startup, the IPC handlers note their channel, deliberate dialogs hold the watch', () => {
  const main = read('electron/main.ts');
  assert.match(main, /function startFreezeWatchSafely\(\): void \{/);
  assert.match(main, /name: 'main_freeze',\n[^\n]*\n\s+\.\.\.\(ms >= 10_000 \? \{ status: 'error' \} : \{\}\),/);
  assert.match(main, /holdFreezeWatch\(\(\) => dialog\.showErrorBox\('Natively — display error', crashLoopDialogMessage\(gpuOutcome\)\)\)/);
  const ipc = read('electron/ipcHandlers.ts');
  assert.match(ipc, /\(\(event: any, \.\.\.args: any\[\]\) => \{ noteWorkStart\(channel\); return timeCall\(channel, \(\) => fn\(event, \.\.\.args\)\); \}\) as F;/);
  assert.match(ipc, /ipcMain\.handle\(channel, notingWork\(channel, listener\)\);/);
  assert.match(ipc, /listener = notingWork\(channel, listener\);\n\s+ipcMain\.on\(channel, listener\);/);
  assert.match(ipc, /holdFreezeWatch\(\(\) => dialog\.showMessageBoxSync\(win, lanBindDialogOptions\)\)/);
  assert.match(read('electron/services/FunnelTelemetry.ts'), /takePreviousRunFreeze\(app\.getPath\('userData'\)\)/);
  assert.match(main, /slow_calls: how\.calls,/);
  assert.match(main, /\.\.\.frameFields\(how\.stack\), moved: how\.moved, page_ins: how\.pageIns, computer_busy_pct: how\.computerPct, \.\.\.computerStateNow\(\)/);
  // The main thread is named by the main thread itself, before the watch starts.
  assert.match(main, /native\.noteMainThread\(\);\n\s+return nativeModuleFile\(\);/);
  assert.match(main, /nativeFile: mainStackSource\(\),/);
  assert.match(read('electron/audio/nativeModuleLoader.ts'), /cached = nameNativeCalls\(mod\);/);
  // Every synchronous dialog in the main process holds the watch, or runs before it starts.
  for (const rel of ['electron/main.ts', 'electron/ipcHandlers.ts']) {
    const src = read(rel);
    for (const m of src.matchAll(/dialog\.(showMessageBoxSync|showErrorBox|showOpenDialogSync|showSaveDialogSync)\(/g)) {
      const line = src.slice(src.lastIndexOf('\n', m.index) + 1, src.indexOf('\n', m.index));
      const early = rel === 'electron/main.ts' && m.index < main.indexOf('function startFreezeWatchSafely');
      assert.ok(line.includes('holdFreezeWatch(') || early, `${rel}: ${line.trim()}`);
    }
  }
});
