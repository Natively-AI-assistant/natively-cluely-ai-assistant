// 2026-12-21: a customer on macOS 14.4.1 (M3 Pro) lost the app at every meeting
// start. His debug log ended 1 ms after the microphone and system audio native
// starts; the next launch said "vanished" and nothing said which channel did
// it. captureStartGuard leaves a breadcrumb per channel on the lifecycle
// marker, the next launch reports it (app_run_ended audio_start) and, on macOS,
// moves system audio to ScreenCaptureKit for that app version when system
// audio was starting on the Core Audio tap route. Windows: report only.
//
// Both platform branches are driven with an injected platform; process.platform
// is never touched.
//
// Run: node scripts/build-electron.js && ELECTRON_RUN_AS_NODE=1 npx electron --test electron/audio/__tests__/CaptureStartGuard2026_12_21.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const guard = require(path.join(repoRoot, 'dist-electron/electron/audio/captureStartGuard.js'));
const {
  audioStartCulprit, decideCaptureFallback, parseCaptureFallback, effectiveSystemAudioDevice,
  applyCaptureFallback, captureFallbackPath, CaptureStartWatch, setCaptureStartSink,
  setSystemAudioForceSck, systemAudioForceSck,
} = guard;
const { summarizeRunEnd, AUDIO_START } = await import(pathToFileURL(path.join(repoRoot, 'src/lib/funnel/runEnd.mjs')).href);
const { checkFunnelProps } = await import(pathToFileURL(path.join(repoRoot, 'src/lib/funnel/funnelCatalog.mjs')).href);
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const AT = '2026-12-21T15:30:39.997Z';
const fixedNow = () => new Date('2026-12-22T09:00:00.000Z');
const both = { system: { at: AT, route: 'default' }, mic: { at: AT, route: 'default' } };

test('the culprit names what was mid-start', () => {
  assert.equal(audioStartCulprit(both), 'both');
  assert.equal(audioStartCulprit({ system: { at: AT, route: 'default' } }), 'system');
  assert.equal(audioStartCulprit({ mic: { at: AT, route: 'default' } }), 'mic');
  assert.equal(audioStartCulprit({}), null);
  assert.equal(audioStartCulprit(undefined), null);
  assert.equal(audioStartCulprit({ system: { route: 'default' } }), null, 'a breadcrumb without a time is not one');
});

test('macOS: a run that died while system audio started on the tap moves it to ScreenCaptureKit for this version', () => {
  for (const audioStart of [both, { system: { at: AT, route: 'default' } }, { system: { at: AT, route: 'BuiltInSpeakerDevice' } }]) {
    // Both pending needs evidence since 2026-12-22 (CaptureStartGuardReview): Screen Recording granted here.
    const d = decideCaptureFallback({ platform: 'darwin', previousRunCrashed: true, previousAudioStart: audioStart, currentVersion: '3.3.3', existing: null, screenRecordingGranted: true }, fixedNow);
    assert.equal(d.reason, 'system_start_crashed');
    assert.deepEqual(d.state, { forceSck: true, version: '3.3.3', since: '2026-12-22T09:00:00.000Z', culprit: audioStartCulprit(audioStart) });
  }
});

test('macOS: no fallback without a crash, for the microphone alone, or when it was already on ScreenCaptureKit', () => {
  const base = { platform: 'darwin', currentVersion: '3.3.3', existing: null };
  assert.deepEqual(decideCaptureFallback({ ...base, previousRunCrashed: false, previousAudioStart: both }), { state: null, reason: 'none', culprit: null },
    'a clean exit with a stale breadcrumb is not a crash');
  assert.equal(decideCaptureFallback({ ...base, previousRunCrashed: true, previousAudioStart: { mic: { at: AT, route: 'default' } } }).reason, 'mic_only');
  const sck = decideCaptureFallback({ ...base, previousRunCrashed: true, previousAudioStart: { system: { at: AT, route: 'sck' } } });
  assert.equal(sck.reason, 'already_on_sck');
  assert.equal(sck.state, null);
  assert.equal(decideCaptureFallback({ ...base, previousRunCrashed: true, previousAudioStart: undefined }).reason, 'none');
});

test('macOS: the fallback holds for its version and a new version tries the default route again', () => {
  const existing = { forceSck: true, version: '3.3.3', since: AT, culprit: 'both' };
  const kept = decideCaptureFallback({ platform: 'darwin', previousRunCrashed: false, previousAudioStart: undefined, currentVersion: '3.3.3', existing });
  assert.equal(kept.reason, 'kept');
  assert.equal(kept.state, existing);
  // Still on ScreenCaptureKit and it died again while starting: keep it (nothing else to move to).
  const again = decideCaptureFallback({ platform: 'darwin', previousRunCrashed: true, previousAudioStart: { system: { at: AT, route: 'sck' } }, currentVersion: '3.3.3', existing });
  assert.equal(again.reason, 'kept');
  const retry = decideCaptureFallback({ platform: 'darwin', previousRunCrashed: false, previousAudioStart: undefined, currentVersion: '3.3.4', existing });
  assert.deepEqual(retry, { state: null, reason: 'new_version_retries', culprit: null });
});

test('Windows: reported only, never a fallback; an unsupported platform is refused', () => {
  const d = decideCaptureFallback({ platform: 'win32', previousRunCrashed: true, previousAudioStart: both, currentVersion: '3.3.3', existing: { forceSck: true, version: '3.3.3', since: AT, culprit: 'system' } });
  assert.deepEqual(d, { state: null, reason: 'no_fallback_on_windows', culprit: 'both' });
  assert.equal(decideCaptureFallback({ platform: 'win32', previousRunCrashed: false, previousAudioStart: undefined, currentVersion: '3.3.3', existing: null }).reason, 'none');
  assert.throws(() => decideCaptureFallback({ platform: 'linux', previousRunCrashed: true, previousAudioStart: both, currentVersion: '3.3.3', existing: null }), /Unsupported platform: linux/);
});

test('the system audio device: ScreenCaptureKit only on macOS with the fallback on', () => {
  // The strict route: never retried on the tap (native lib.rs, 2026-12-22).
  assert.equal(effectiveSystemAudioDevice('darwin', null, true), 'sck-strict');
  assert.equal(effectiveSystemAudioDevice('darwin', 'BuiltInSpeakerDevice', true), 'sck-strict');
  assert.equal(effectiveSystemAudioDevice('darwin', 'BuiltInSpeakerDevice', false), 'BuiltInSpeakerDevice');
  assert.equal(effectiveSystemAudioDevice('darwin', undefined, false), null);
  // Windows never takes "sck" as a device id (it would break WASAPI loopback, F-003).
  assert.equal(effectiveSystemAudioDevice('win32', '{0.0.0.00000000}.{abc}', true), '{0.0.0.00000000}.{abc}');
  assert.equal(effectiveSystemAudioDevice('win32', null, true), null);
});

test('a malformed fallback file is no fallback', () => {
  for (const raw of [null, '', 'not json', '[]', '{}', '{"forceSck":true}', '{"forceSck":"yes","version":"3.3.3"}']) {
    assert.equal(parseCaptureFallback(raw), null, String(raw));
  }
  assert.deepEqual(parseCaptureFallback('{"forceSck":true,"version":"3.3.3","since":"x","culprit":"both"}'), { forceSck: true, version: '3.3.3', since: 'x', culprit: 'both' });
});

test('startup: the file is written, kept for the version, removed for a new one; the flag follows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-capture-guard-'));
  const file = captureFallbackPath(dir);
  const logs = [];
  const run = (over) => applyCaptureFallback({ file, platform: 'darwin', previousRunCrashed: false, previousAudioStart: undefined, currentVersion: '3.3.3', log: (l) => logs.push(l), ...over }, fixedNow);
  try {
    assert.equal(run({ previousRunCrashed: true, previousAudioStart: both, screenRecordingGranted: true }).reason, 'system_start_crashed');
    assert.equal(systemAudioForceSck(), true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, '3.3.3');
    assert.match(logs.at(-1), /audio_start=both decision=system_start_crashed systemAudio=ScreenCaptureKit/);

    assert.equal(run({}).reason, 'kept', 'a clean next run keeps it');
    assert.equal(systemAudioForceSck(), true);

    assert.equal(run({ currentVersion: '3.3.4' }).reason, 'new_version_retries');
    assert.equal(systemAudioForceSck(), false);
    assert.equal(fs.existsSync(file), false);

    // Windows never writes one, even after a crash mid-start.
    assert.equal(run({ platform: 'win32', previousRunCrashed: true, previousAudioStart: both }).reason, 'no_fallback_on_windows');
    assert.equal(fs.existsSync(file), false);
    assert.equal(systemAudioForceSck(), false);
  } finally {
    setSystemAudioForceSck(false);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the start watch: one breadcrumb per start, cleared once, by flow, stop, error or the start window; the native log is drained meanwhile', async () => {
  const events = [];
  setCaptureStartSink({ starting: (ch, route) => events.push(['starting', ch, route]), settled: (ch, how) => events.push(['settled', ch, how]) });
  try {
    let flushes = 0;
    const w = new CaptureStartWatch('system', { flush: () => { flushes++; }, windowMs: 60, pollMs: 10 });
    w.begin(null);
    assert.deepEqual(events.shift(), ['starting', 'system', 'default']);
    await new Promise((r) => setTimeout(r, 120));
    assert.deepEqual(events.shift(), ['settled', 'system', 'survived'], 'surviving the window clears it');
    assert.ok(flushes >= 2, `the native log was drained while starting (${flushes})`);
    const after = flushes;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(flushes, after, 'no drain after it settled');

    const m = new CaptureStartWatch('mic');
    m.begin('USB Mic');
    m.settle('flowing');
    m.settle('stopped');
    assert.deepEqual(events.splice(0), [['starting', 'mic', 'USB Mic'], ['settled', 'mic', 'flowing']], 'settled once');
    m.settle('error');
    assert.equal(events.length, 0, 'nothing pending, nothing cleared');
  } finally {
    setCaptureStartSink(null);
  }
});

test('a sink that throws never breaks a capture start', () => {
  setCaptureStartSink({ starting: () => { throw new Error('disk full'); }, settled: () => { throw new Error('disk full'); } });
  try {
    const w = new CaptureStartWatch('system', { windowMs: 10_000 });
    assert.doesNotThrow(() => w.begin('default'));
    assert.doesNotThrow(() => w.settle('stopped'));
  } finally {
    setCaptureStartSink(null);
  }
});

test('the crash report carries audio_start for a run that died, and the catalogue accepts it', () => {
  const marker = { pid: 21037, startedAt: '2026-12-21T15:29:19.304Z', lastEvent: 'app-start', lastEventAt: '2026-12-21T15:29:19.305Z', quitReason: null, version: '3.3.3', audioStart: both };
  const props = summarizeRunEnd(marker, '3.3.3').props;
  assert.equal(props.how, 'vanished');
  assert.equal(props.audio_start, 'both');
  assert.equal(checkFunnelProps('app_run_ended', props).ok, true, 'the app catalogue takes it');
  assert.equal(summarizeRunEnd({ ...marker, audioStart: { mic: { at: AT, route: 'x' } } }, '3.3.3').props.audio_start, 'mic');
  assert.equal('audio_start' in summarizeRunEnd({ ...marker, lastEvent: 'clean-exit' }, '3.3.3').props, false, 'a clean exit reports none');
  assert.equal('audio_start' in summarizeRunEnd({ ...marker, audioStart: undefined }, '3.3.3').props, false);
  assert.deepEqual([...AUDIO_START], ['system', 'mic', 'both']);
});

test('wiring: both captures set the breadcrumb before the native start; every system capture goes through the fallback', () => {
  const sys = read('electron/audio/SystemAudioCapture.ts');
  assert.match(sys, /effectiveSystemAudioDevice\(process\.platform, deviceId \|\| null, systemAudioForceSck\(\)\)/);
  assert.ok(sys.indexOf('this.startWatch.begin(this.deviceId);') < sys.indexOf('this.monitor.start('), 'system: breadcrumb before monitor.start');
  for (const how of ["settle('flowing'", "settle('error'", "settle('stopped'"]) assert.ok(sys.includes(`this.startWatch.${how}`), `system ${how}`);

  const mic = read('electron/audio/MicrophoneCapture.ts');
  assert.ok(mic.indexOf('this.startWatch.begin(this.deviceId);') < mic.indexOf('new RustMicCapture(this.deviceId)'), 'mic: breadcrumb before the native monitor opens the input');
  for (const how of ["settle('flowing'", "settle('error'", "settle('stopped'"]) assert.ok(mic.includes(`this.startWatch.${how}`), `mic ${how}`);

  const main = read('electron/main.ts');
  assert.ok(main.includes('setCaptureStartSink({'), 'breadcrumbs go to the lifecycle marker');
  const whenReady = main.indexOf("await app.whenReady()\n  // A run that died while system audio was starting");
  assert.ok(whenReady > 0 && main.indexOf('applyCaptureFallback({', whenReady) > whenReady, 'the fallback is decided right after app ready');
});
