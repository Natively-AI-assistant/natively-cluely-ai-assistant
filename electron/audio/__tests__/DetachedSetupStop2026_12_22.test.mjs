// 2026-12-22: stopping system audio while it is still setting up no longer
// freezes the app. The native stop used to join the capture thread with no
// limit on the JS thread: 5-7 s on macOS, for good if a Windows audio driver
// hung. Now a run still setting up is let go at once (it reads its own stop
// flag when set-up ends and goes quietly), and one that is capturing gets 3 s.
//
// The start breadcrumb (captureStartGuard, the macOS 14.4.1 crash fallback)
// must still cover that background set-up: it can crash inside the tap start.
// These pin both halves. The JS halves are platform-neutral; the native ones
// are read from source (the Rust tests cover the thread behaviour).
//
// Run: node scripts/build-electron.js && node --test electron/audio/__tests__/DetachedSetupStop2026_12_22.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { CaptureStartWatch, setCaptureStartSink } = require(path.join(repoRoot, 'dist-electron/electron/audio/captureStartGuard.js'));
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sink() {
  const events = [];
  setCaptureStartSink({ starting: (ch) => events.push(['starting', ch]), settled: (ch, how) => events.push(['settled', ch, how]) });
  return events;
}

test('a stopped set-up keeps the breadcrumb until the native log says it ended', async () => {
  const events = sink();
  try {
    let lines = [];
    const w = new CaptureStartWatch('system', { flush: () => { const l = lines; lines = []; return l; }, pollMs: 5, windowMs: 60_000 });
    w.begin('default');
    const token = w.token();
    w.holdForStop();
    w.settleAfterDetachedSetup(token);
    await sleep(30);
    assert.equal(w.isActive(), true, 'set-up still running in the background: still pending');
    lines = ['[SystemAudioCapture] sys#3 run 1: stopped during set-up, before opening the stream; ends quietly'];
    await sleep(30);
    assert.equal(w.isActive(), false);
    assert.deepEqual(events, [['starting', 'system'], ['settled', 'system', 'stopped']]);
  } finally {
    setCaptureStartSink(null);
  }
});

test('without that line it settles at the hard cap; with no native log to read, at the start window', async () => {
  const events = sink();
  try {
    let now = 1_000;
    const w = new CaptureStartWatch('system', { flush: () => [], pollMs: 5, windowMs: 15_000, hardCapMs: 40_000 }, () => now);
    w.begin('default');
    const token = w.token();
    w.holdForStop();
    w.settleAfterDetachedSetup(token);
    now = 1_000 + 39_000;
    await sleep(25);
    assert.equal(w.isActive(), true, 'past the window but inside the hard cap: the set-up may still crash');
    now = 1_000 + 40_001;
    await sleep(25);
    assert.equal(w.isActive(), false);
    assert.deepEqual(events.at(-1), ['settled', 'system', 'stopped']);

    let t = 5_000;
    const m = new CaptureStartWatch('mic', { pollMs: 5, windowMs: 15_000, hardCapMs: 40_000 }, () => t);
    m.begin('x');
    const mt = m.token();
    m.holdForStop();
    m.settleAfterDetachedSetup(mt);
    t = 5_000 + 15_001;
    await sleep(25);
    assert.equal(m.isActive(), false, 'no log: the start window');
  } finally {
    setCaptureStartSink(null);
  }
});

test('a line the stop itself drained settles at once', () => {
  const events = sink();
  try {
    const w = new CaptureStartWatch('system', { flush: () => [], pollMs: 1_000_000, windowMs: 60_000 });
    w.begin('default');
    const token = w.token();
    w.holdForStop();
    w.settleAfterDetachedSetup(token, ['[SystemAudioCapture] sys#2 run 1: stopped during set-up, before opening the stream; ends quietly']);
    assert.equal(w.isActive(), false);
    assert.deepEqual(events, [['starting', 'system'], ['settled', 'system', 'stopped']]);
  } finally {
    setCaptureStartSink(null);
  }
});

test('a start on another capture ends the hold at once, and the hold stops reading the shared log', async () => {
  const events = sink();
  try {
    let reads = 0;
    const a = new CaptureStartWatch('system', { flush: () => { reads++; return []; }, pollMs: 5, windowMs: 60_000 });
    const b = new CaptureStartWatch('system', { pollMs: 1_000_000 });
    a.begin('default');
    const ta = a.token();
    a.holdForStop();
    a.settleAfterDetachedSetup(ta);
    await sleep(20);
    assert.ok(reads > 0, 'polling while it owns the breadcrumb');
    b.begin('default'); // a rebuild: a new capture instance starts
    await sleep(20);
    const after = reads;
    await sleep(30);
    assert.equal(reads, after, "no more reads: they would take the new start's lines");
    assert.equal(a.isActive(), false);
    assert.equal(b.isActive(), true);
    assert.deepEqual(events, [['starting', 'system'], ['starting', 'system']], 'b still owns the breadcrumb');
    b.settle('flowing');
  } finally {
    setCaptureStartSink(null);
  }
});

test('the log lines that end a set-up, and one that does not', async () => {
  for (const [line, ends] of [
    ['[SystemAudioCapture] sys#1 run 2: ended, stream() failed: x', true],
    ['[SystemAudioCapture] sys#1 run 2: stopped after 812 ms of capture (40 frames sent)', true],
    ['[SystemAudioCapture] sys#1 stop: run 2 was still setting up after 0 ms; it finishes on its own', false],
  ]) {
    sink();
    try {
      let lines = [line];
      const w = new CaptureStartWatch('system', { flush: () => { const l = lines; lines = []; return l; }, pollMs: 5, windowMs: 60_000 });
      w.begin('default');
      const token = w.token();
      w.holdForStop();
      w.settleAfterDetachedSetup(token);
      await sleep(30);
      assert.equal(w.isActive(), !ends, line);
      w.settle('stopped');
    } finally {
      setCaptureStartSink(null);
    }
  }
});

test('a start begun meanwhile owns the breadcrumb; the old hold never clears it', async () => {
  const events = sink();
  try {
    let lines = [];
    const w = new CaptureStartWatch('system', { flush: () => { const l = lines; lines = []; return l; }, pollMs: 5, windowMs: 60_000 });
    w.begin('default');
    const old = w.token();
    w.holdForStop();
    w.settleAfterDetachedSetup(old);
    w.begin('default'); // a restart before the old set-up ended
    lines = ['[SystemAudioCapture] sys#3 run 1: stopped during set-up, before publishing the stream; ends quietly'];
    await sleep(30);
    assert.equal(w.isActive(), true, 'the new start is still pending');
    w.settleAfterDetachedSetup(old); // a stale call does nothing
    assert.equal(w.isActive(), true);
    w.settle('flowing');
    assert.deepEqual(events, [['starting', 'system'], ['starting', 'system'], ['settled', 'system', 'flowing']]);
  } finally {
    setCaptureStartSink(null);
  }
});

test('SystemAudioCapture.ts: a set-up still running at the stop is held, anything else settles at once', () => {
  const src = read('electron/audio/SystemAudioCapture.ts');
  const stop = src.slice(src.indexOf('public stop(): Promise<void>'));
  const backend = stop.indexOf('monitor.getActiveBackend()');
  const nativeStop = stop.indexOf('await stopNative(monitor);');
  assert.ok(backend > 0 && backend < nativeStop, 'read before the native stop');
  assert.ok(stop.indexOf('this.startWatch.settleAfterDetachedSetup(startToken, flushed)') > nativeStop);
  assert.ok(stop.indexOf('const flushed = flushNativeCaptureLog();') > nativeStop, 'the lines the stop drained are passed on');
  assert.ok(stop.indexOf("this.startWatch.settle('stopped', startToken)") > nativeStop);
});

test('lib.rs: per-run flags, no wait for a run setting up, a bounded wait for one capturing', () => {
  const lib = read('native-module/src/lib.rs');
  const start = lib.slice(lib.indexOf('impl SystemAudioCapture {'), lib.indexOf('impl Drop for SystemAudioCapture'));
  assert.match(start, /self\.stop_signal = Arc::new\(AtomicBool::new\(false\)\);/, 'a fresh stop flag per run');
  assert.match(start, /self\.sample_rate = Arc::new\(AtomicU32::new\(CANONICAL_STT_RATE\)\);/, "a stale run can't publish over this one");
  assert.doesNotMatch(start, /self\.stop_signal\.store\(false/, 'the shared flag is never reset (that revived a let-go run)');
  assert.match(start, /capturing: self\.capturing\.load\(Ordering::SeqCst\),/);
  assert.match(start, /let limit = if self\.capturing \{ STOP_JOIN_LIMIT \} else \{ Duration::ZERO \};/);
  assert.match(lib, /const STOP_JOIN_LIMIT: Duration = Duration::from_millis\(3000\);/);
  // The let-go run checks its flag before it publishes or reports anything.
  const publish = start.indexOf('*b = stream.backend_name().to_string();');
  const guard = start.lastIndexOf('stopped_during_setup(&stop_signal, &tag, "publishing the stream")', publish);
  assert.ok(guard > 0 && guard < publish);
  const fatal = start.indexOf('"[SystemAudioCapture] FATAL: All init attempts failed: {}"');
  assert.ok(start.lastIndexOf('stopped_during_setup(&stop_signal, &tag, "a failed set-up")', fatal) > 0, 'no error report for a stopped run');
  assert.ok(start.indexOf('capturing.store(true, Ordering::SeqCst);') < start.indexOf('loop {'), 'capturing is raised before the DSP loop');
});
