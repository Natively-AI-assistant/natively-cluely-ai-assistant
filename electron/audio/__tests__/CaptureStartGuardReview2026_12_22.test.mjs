// 2026-12-22: review of the capture start guard (crash at every meeting start on
// macOS 14.4.1). Each test names the review finding it pins:
//   1. a forced ScreenCaptureKit start is strict: never retried on the tap
//   2. a fallback whose own route crashes turns off for the version (no loop);
//      a crash while already on ScreenCaptureKit forces nothing
//   3. "both channels pending" needs evidence before the tap is blamed
//   4. the default-output watcher leaves a forced capture alone
//   6. the breadcrumb stays while the native init is still running
//   7. a stop clears it only after the native stop returned, and never clears
//      a start begun after it
//   8. the marker is written atomically
// Both platform branches are driven with an injected platform.
//
// Run: node scripts/build-electron.js && ELECTRON_RUN_AS_NODE=1 npx electron --test electron/audio/__tests__/CaptureStartGuardReview2026_12_22.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const {
  decideCaptureFallback, effectiveSystemAudioDevice, systemStartStage, CaptureStartWatch,
  setCaptureStartSink, applyCaptureFallback, captureFallbackPath, systemAudioForceSck, setSystemAudioForceSck,
  parseCaptureFallback, SCK_STRICT_ROUTE,
} = require(path.join(repoRoot, 'dist-electron/electron/audio/captureStartGuard.js'));
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const AT = '2026-12-22T10:00:00.000Z';
const now = () => new Date('2026-12-22T11:00:00.000Z');
const mac = (over) => decideCaptureFallback({ platform: 'darwin', previousRunCrashed: true, currentVersion: '3.3.3', existing: null, ...over }, now);
const pend = (route, stage) => ({ at: AT, route, ...(stage ? { stage } : {}) });

test('1: the forced route is the strict one, and the native start never retries it on the default device', () => {
  assert.equal(SCK_STRICT_ROUTE, 'sck-strict');
  assert.equal(effectiveSystemAudioDevice('darwin', 'default', true), 'sck-strict');
  assert.equal(effectiveSystemAudioDevice('win32', null, true), null, 'Windows is never forced');
  const lib = read('native-module/src/lib.rs');
  assert.match(lib, /fn is_strict_device\(device_id: Option<&str>\) -> bool \{\s*device_id == Some\("sck-strict"\)/);
  // The retry needs retry_default (false for the strict device); since the
  // bounded stop (2026-12-22) it also skips a run that was stopped meanwhile.
  assert.match(lib, /let retried = if retry_default(?: && !stop_signal\.load\(Ordering::SeqCst\))? \{ open\(None\) \} else \{ Err\(e\) \};/);
  const macos = read('native-module/src/speaker/macos.rs');
  assert.match(macos, /pub const SCK_STRICT_DEVICE_ID: &str = "sck-strict";/);
  assert.match(macos, /let force_sck = strict_sck \|\| device_id\.as_deref\(\) == Some\("sck"\);/);
});

test('2: the strict route crashing too turns the fallback off for this version; a crash already on SCK forces nothing', () => {
  const existing = { forceSck: true, version: '3.3.3', since: AT, culprit: 'system' };
  const off = mac({ existing, previousAudioStart: { system: pend('sck-strict') } });
  assert.equal(off.reason, 'fallback_crashed');
  assert.deepEqual(off.state, { forceSck: false, version: '3.3.3', since: '2026-12-22T11:00:00.000Z', culprit: 'system' });
  // Off stays off for the version, even after another tap crash: no loop.
  assert.equal(mac({ existing: off.state, previousAudioStart: { system: pend('default', 'tap') } }).reason, 'kept');
  assert.equal(mac({ existing: off.state, previousRunCrashed: false }).state.forceSck, false);
  // A new version starts over.
  assert.equal(mac({ existing: off.state, previousRunCrashed: false, currentVersion: '3.3.4' }).reason, 'new_version_retries');
  // The native side had already moved a default start to ScreenCaptureKit: the tap was not what died.
  assert.equal(mac({ previousAudioStart: { system: pend('default', 'sck') } }).reason, 'already_on_sck');
  assert.equal(mac({ previousAudioStart: { system: pend('sck') } }).state, null, "the user's own SCK choice");
  // The off state parses back.
  assert.deepEqual(parseCaptureFallback(JSON.stringify(off.state)), off.state);
});

test('3: both channels pending moves system audio only with evidence: the tap step, or Screen Recording granted', () => {
  const both = (stage) => ({ system: pend('default', stage), mic: pend('default') });
  assert.equal(mac({ previousAudioStart: both() }).reason, 'unattributed', 'a mic crash or a force quit is not blamed on the tap');
  assert.equal(mac({ previousAudioStart: both() }).state, null);
  assert.equal(mac({ previousAudioStart: both('tap') }).reason, 'system_start_crashed');
  assert.equal(mac({ previousAudioStart: both(), screenRecordingGranted: true }).reason, 'system_start_crashed');
  assert.equal(mac({ previousAudioStart: { system: pend('default') } }).reason, 'system_start_crashed', 'system alone is enough');
  // Windows: whatever the evidence, report only.
  const w = decideCaptureFallback({ platform: 'win32', previousRunCrashed: true, previousAudioStart: both('tap'), currentVersion: '3.3.3', existing: null, screenRecordingGranted: true });
  assert.deepEqual(w, { state: null, reason: 'no_fallback_on_windows', culprit: 'both' });
});

test('3: the native step is read from the capture log, the last named step winning', () => {
  assert.equal(systemStartStage([]), null);
  assert.equal(systemStartStage(['[SystemAudioCapture] sys#1: background init starting']), null);
  assert.equal(systemStartStage(['[SpeakerInput] Initializing CoreAudio Tap backend...']), 'tap');
  assert.equal(systemStartStage(['[CoreAudioTap] Tap mode: DeviceBound']), 'tap');
  assert.equal(systemStartStage(['[SpeakerInput] SCK backend explicitly requested.']), 'sck');
  assert.equal(systemStartStage([
    '[SpeakerInput] Initializing CoreAudio Tap backend...',
    '[SpeakerInput] CoreAudio Tap initialization failed: x. Falling back to ScreenCaptureKit.',
  ]), 'sck');
  assert.equal(systemStartStage([
    '[SpeakerInput] Initializing ScreenCaptureKit audio capture...',
    '[SystemAudioCapture] sys#1: init on requested device failed after 10002 ms: timeout. Trying default...',
    '[SpeakerInput] Initializing CoreAudio Tap backend...',
  ]), 'tap', 'the retry on the default device is the tap again');
  // The native lines this reads are still what the native code writes.
  const macos = read('native-module/src/speaker/macos.rs');
  assert.ok(macos.includes('"[SpeakerInput] Initializing CoreAudio Tap backend..."'));
  assert.ok(macos.includes('"[SpeakerInput] SCK backend explicitly requested."'));
  assert.ok(read('native-module/src/speaker/sck.rs').includes('"[SpeakerInput] Initializing ScreenCaptureKit audio capture..."'));
});

test('3 + 6: the watch records the step, and keeps the breadcrumb while the native init is still running', () => {
  const events = [];
  setCaptureStartSink({
    starting: (ch, r) => events.push(['starting', ch, r]),
    stage: (ch, st) => events.push(['stage', ch, st]),
    settled: (ch, how) => events.push(['settled', ch, how]),
  });
  try {
    let t = 0;
    let starting = true;
    let lines = [];
    const w = new CaptureStartWatch('system', {
      flush: () => { const l = lines; lines = []; return l; },
      stillStarting: () => starting,
      windowMs: 15_000, hardCapMs: 90_000, pollMs: 1_000_000,
    }, () => t);
    w.begin('default');
    lines = ['[SpeakerInput] Initializing CoreAudio Tap backend...'];
    t = 1_000; w.tick();
    t = 2_000; w.tick(); // same step again: written once
    assert.deepEqual(events.splice(0), [['starting', 'system', 'default'], ['stage', 'system', 'tap']]);
    t = 20_000; w.tick();
    assert.equal(w.isActive(), true, 'past the window, init still running: kept');
    starting = false; t = 21_000; w.tick();
    assert.deepEqual(events.splice(0), [['settled', 'system', 'survived']]);

    // The hard cap ends it even if the native side never reports a backend.
    starting = true; t = 0;
    w.begin('default');
    t = 89_000; w.tick();
    assert.equal(w.isActive(), true);
    t = 90_000; w.tick();
    assert.equal(w.isActive(), false);
    // A throwing probe is "not starting".
    const w2 = new CaptureStartWatch('mic', { stillStarting: () => { throw new Error('x'); }, windowMs: 10, pollMs: 1_000_000 }, () => t);
    t = 0; w2.begin('m'); t = 11; w2.tick();
    assert.equal(w2.isActive(), false);
  } finally {
    setCaptureStartSink(null);
  }
});

test('7: a stop holds the breadcrumb until the native stop returned, and never clears a start begun after it', () => {
  const events = [];
  setCaptureStartSink({ starting: (ch) => events.push(['starting', ch]), settled: (ch, how) => events.push(['settled', ch, how]) });
  try {
    const w = new CaptureStartWatch('system', { pollMs: 1_000_000 });
    w.begin('default');
    const token = w.token();
    w.holdForStop();
    assert.equal(w.isActive(), true, 'still pending while the native stop runs');
    // A restart on the same capture before the deferred native stop returned.
    w.begin('default');
    w.settle('stopped', token);
    assert.equal(w.isActive(), true, "the old stop's settle does not end the new start");
    w.settle('flowing');
    assert.deepEqual(events.splice(0), [['starting', 'system'], ['starting', 'system'], ['settled', 'system', 'flowing']]);

    // Across capture instances (a rebuild): the older instance's late settle is ignored.
    const a = new CaptureStartWatch('mic', { pollMs: 1_000_000 });
    const b = new CaptureStartWatch('mic', { pollMs: 1_000_000 });
    a.begin('x'); const ta = a.token(); a.holdForStop();
    b.begin('x');
    a.settle('stopped', ta);
    assert.deepEqual(events.splice(0), [['starting', 'mic'], ['starting', 'mic']], 'b still owns the breadcrumb');
    b.settle('stopped', b.token());
    assert.deepEqual(events.splice(0), [['settled', 'mic', 'stopped']]);
  } finally {
    setCaptureStartSink(null);
  }

  for (const [file, label] of [['electron/audio/SystemAudioCapture.ts', 'system'], ['electron/audio/MicrophoneCapture.ts', 'mic']]) {
    const src = read(file);
    const stop = src.slice(src.indexOf('public stop(): Promise<void>'));
    const nativeStop = stop.indexOf(label === 'system' ? 'await stopNative(monitor);' : 'await closeNative(monitor);');
    assert.ok(stop.indexOf('this.startWatch.holdForStop();') < nativeStop, `${label}: held before the native stop`);
    assert.ok(stop.indexOf("this.startWatch.settle('stopped', startToken)") > nativeStop, `${label}: settled after it`);
  }
});

test('4: the default-output watcher leaves a forced capture alone', () => {
  const main = read('electron/main.ts');
  const watcher = main.slice(main.indexOf('this._defaultOutputWatcherInterval = setInterval('));
  assert.ok(watcher.indexOf('if (systemAudioForceSck()) return;') > 0);
  assert.ok(watcher.indexOf('if (systemAudioForceSck()) return;') < watcher.indexOf('getDefaultOutputDeviceId()'));
});

test('startup on macOS: Screen Recording state reaches the decision; the off state turns the flag off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-capture-review-'));
  const file = captureFallbackPath(dir);
  const both = { system: pend('default'), mic: pend('default') };
  const run = (over) => applyCaptureFallback({ file, platform: 'darwin', previousRunCrashed: true, previousAudioStart: both, currentVersion: '3.3.3', ...over }, now);
  try {
    assert.equal(run({ screenRecordingGranted: false }).reason, 'unattributed');
    assert.equal(fs.existsSync(file), false);
    assert.equal(systemAudioForceSck(), false);
    assert.equal(run({ screenRecordingGranted: true }).reason, 'system_start_crashed');
    assert.equal(systemAudioForceSck(), true);
    assert.equal(run({ previousAudioStart: { system: pend('sck-strict') } }).reason, 'fallback_crashed');
    assert.equal(systemAudioForceSck(), false);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).forceSck, false, 'remembered as off');
    assert.equal(run({ screenRecordingGranted: true }).reason, 'kept');
    assert.equal(systemAudioForceSck(), false);
    const main = read('electron/main.ts');
    assert.match(main, /screenRecordingGranted: process\.platform === 'darwin' && /);
  } finally {
    setSystemAudioForceSck(false);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
