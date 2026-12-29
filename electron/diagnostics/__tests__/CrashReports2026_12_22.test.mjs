// 2026-12-22: native crash reports (electron/diagnostics/crashReports.ts and
// crashReportsCore.mjs). Electron's crash reporter writes a dump for every
// native crash; the app reads each new one at its next scan and sends a
// content-free summary (native_crash). Both systems' dump folders are driven
// here with an injected platform; the dumps are built in the test.
//
// Run: node scripts/build-electron.js && node --test electron/diagnostics/__tests__/CrashReports2026_12_22.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DUMP_WITHOUT_CRASH, summarizeMinidump } from '../minidumpCore.mjs';
import {
  crashEventProps, crashLogLine, crashSignature, dumpFolders, MAX_DUMP_AGE_MS, MAX_REPORTS_PER_LAUNCH, MIN_DUMP_AGE_MS,
  parseSeen, pickDumps, serializeSeen,
} from '../crashReportsCore.mjs';
import { filterByCatalogue } from '../../services/telemetry/catalogueCore.mjs';
import { macDump, winDump } from './minidumpFixture.mjs';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const CATALOGUE = JSON.parse(read('electron/services/telemetry/eventCatalogue.json'));
const CR = require(path.join(repoRoot, 'dist-electron/electron/diagnostics/crashReports.js'));
const DS = require(path.join(repoRoot, 'dist-electron/electron/diagnostics/diagnosticState.js'));

const NOW = Date.parse('2026-12-22T12:00:00Z');

// ── Where the dumps are ─────────────────────────────────────────────────────

test('dump folders: crashpad pending/completed/new on macOS, reports on Windows, none elsewhere', () => {
  const root = path.join('X', 'Crashpad');
  assert.deepEqual(dumpFolders('darwin', root), ['pending', 'completed', 'new'].map((d) => path.join(root, d)));
  assert.deepEqual(dumpFolders('win32', root), [path.join(root, 'reports')]);
  assert.deepEqual(dumpFolders('linux', root), []);
});

// ── Which dumps are read ────────────────────────────────────────────────────

const file = (name, ageMs, size = 4096) => ({ name, path: name, size, mtimeMs: NOW - ageMs });

test('pickDumps: new dumps newest first; one still being written waits; old, huge or empty ones are only marked seen', () => {
  const files = [
    file('a.dmp', 60_000), file('b.dmp', 5_000), file('c.dmp', MAX_DUMP_AGE_MS + 1),
    file('d.dmp', 120_000, 100 * 1024 * 1024), file('e.dmp', 30_000), file('f.dmp', 90_000, 10),
    file('seen.dmp', 70_000), file('notes.txt', 80_000),
  ];
  const { report, skip } = pickDumps(files, new Set(['seen.dmp']), NOW);
  assert.deepEqual(report.map((f) => f.name), ['e.dmp', 'a.dmp']);
  assert.deepEqual(skip.map((f) => f.name).sort(), ['c.dmp', 'd.dmp', 'f.dmp']);
  assert.ok(MIN_DUMP_AGE_MS > 5_000);
});

test(`pickDumps: at most ${MAX_REPORTS_PER_LAUNCH} a scan; the rest wait for the next one`, () => {
  const files = Array.from({ length: 12 }, (_, i) => file(`${i}.dmp`, 60_000 + i * 1000));
  const { report } = pickDumps(files, new Set(), NOW);
  assert.equal(report.length, MAX_REPORTS_PER_LAUNCH);
  assert.equal(report[0].name, '0.dmp');
});

test('the seen list survives a bad file and stays bounded', () => {
  assert.deepEqual([...parseSeen('nonsense')], []);
  assert.deepEqual([...parseSeen('{"seen":["a.dmp",3,null,"b.dmp"]}')], ['a.dmp', 'b.dmp']);
  const many = new Set(Array.from({ length: 400 }, (_, i) => `${i}.dmp`));
  const back = parseSeen(serializeSeen(many));
  assert.equal(back.size, 300);
  assert.ok(back.has('399.dmp') && !back.has('0.dmp'), 'the newest are kept');
});

// ── What one dump becomes ───────────────────────────────────────────────────

test('the event: signature, where, the chain split in two, the notes of the crashed app', () => {
  const s = summarizeMinidump(macDump());
  const props = crashEventProps(s, Date.parse(s.crashed_at) + 3 * 60_000);
  assert.equal(props.signature, 'browser:Electron Framework+0x2977228');
  assert.equal(crashSignature(s), props.signature);
  assert.equal(props.process, 'browser');
  assert.equal(props.cpu, 'arm64');
  assert.equal(props.exception, 'EXC_BAD_ACCESS');
  assert.equal(props.exception_kind, 'KERN_INVALID_ADDRESS');
  assert.equal(props.near_null, true);
  assert.deepEqual(props.frames, s.frames.slice(0, 8));
  assert.equal(props.frames_more, undefined, 'four frames: no second part');
  assert.equal(props.meeting, true);
  assert.deepEqual(props.models, ['embed', 'stt_whisper']);
  assert.equal(props.phase, 'running');
  assert.deepEqual(props.audio_start, ['system']);
  assert.equal(props.rss_mb, 812);
  assert.equal(props.crash_version, '3.3.3');
  assert.equal(props.minutes_ago, 3);
  assert.equal(props.process_age_sec, 42);
  assert.equal(props.state_now, undefined);
});

test('a window or helper from this run gets the app state now, and says so; a browser dump keeps its own notes', () => {
  const gpu = summarizeMinidump(macDump({ moduleAnnotations: { ptype: 'gpu-process' } }));
  const props = crashEventProps(gpu, NOW, { meeting: true, models: ['stt_nemotron'] });
  assert.equal(props.meeting, true);
  assert.deepEqual(props.models, ['stt_nemotron']);
  assert.equal(props.state_now, true);
  const own = crashEventProps(summarizeMinidump(macDump()), NOW, { meeting: false, models: [] });
  assert.equal(own.meeting, true, 'the crashed app\'s own note wins');
  assert.equal(own.state_now, undefined);
});

// 2026-12-29: 3.3.4 told of three "crashes" on its first morning; two were these, written by 3.3.3 as it closed for the update.
test('a dump Chromium wrote on its way, without a crash, is called one, and is no error', () => {
  const mac = summarizeMinidump(macDump({ exception: { code: 0x43507378, flags: 0, address: 0n, params: [] } }));
  const win = summarizeMinidump(winDump({ code: 0x0517a7ed, flags: 0, address: 0n, params: [] }));
  for (const s of [mac, win]) {
    assert.equal(s.exception, DUMP_WITHOUT_CRASH);
    assert.equal(crashEventProps(s, NOW).exception, 'dump_without_crash');
    assert.ok(s.module, 'where it was written is still told');
  }
  assert.notEqual(summarizeMinidump(macDump()).exception, DUMP_WITHOUT_CRASH);
  assert.notEqual(summarizeMinidump(winDump({ code: 0xc0000005, flags: 0, address: 0n, params: [0n, 0x10n] })).exception, DUMP_WITHOUT_CRASH);
});

test('no frame: the signature falls back to the exception', () => {
  const s = summarizeMinidump(macDump({ exception: null, moduleAnnotations: { ptype: 'renderer' } }));
  assert.equal(crashSignature(s), 'renderer:dump_without_crash');
});

test('every property fits the catalogue entry: nothing is dropped on the way out, on either system', () => {
  const long = winDump({ code: 0xc0000005, params: [1n, 8n] });
  for (const s of [summarizeMinidump(macDump()), summarizeMinidump(long), summarizeMinidump(macDump({ exception: null }))]) {
    const props = crashEventProps(s, NOW, { meeting: false, models: ['decider'] });
    const { event, droppedFields } = filterByCatalogue({ name: 'native_crash', properties: props }, CATALOGUE);
    assert.deepEqual(droppedFields, [], JSON.stringify(props));
    assert.equal(event.properties.uncatalogued, undefined);
    for (const v of Object.values(event.properties)) if (typeof v === 'string') assert.ok(v.length <= 300);
  }
});

test('the log line names the crash without a path', () => {
  const line = crashLogLine(summarizeMinidump(winDump({ code: 0xc0000005, params: [1n, 8n] })), 'abc.dmp');
  assert.match(line, /^\[CrashReports\] browser process crashed \(EXCEPTION_ACCESS_VIOLATION\/write\) at index\.win32-x64-msvc\.node\+0x4b00 on thread ThreadPoolForegroundWorker; called from /);
  assert.ok(!line.includes('Users'));
});

// ── The scan, on disk, for both systems ─────────────────────────────────────

function crashFolder(platform) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-crash-'));
  const crashDumpsDir = path.join(root, 'Crashpad');
  const userDataDir = path.join(root, 'userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  for (const d of dumpFolders(platform, crashDumpsDir)) fs.mkdirSync(d, { recursive: true });
  const put = (sub, name, bytes, ageMs) => {
    const f = path.join(crashDumpsDir, sub, name);
    fs.writeFileSync(f, bytes);
    const t = new Date(Date.now() - ageMs);
    fs.utimesSync(f, t, t);
    return f;
  };
  return { root, crashDumpsDir, userDataDir, put };
}

async function scan(dir, platform, over = {}) {
  const reports = [];
  const lines = [];
  CR.__resetCrashReportsForTests();
  const n = await CR.scanCrashDumps({
    platform, crashDumpsDir: dir.crashDumpsDir, userDataDir: dir.userDataDir, runStartedAtMs: Date.now() - 10 * 60_000,
    report: (props) => reports.push(props), log: (l) => lines.push(l), live: () => ({ meeting: true, models: ['router'] }), ...over,
  });
  return { n, reports, lines };
}

for (const platform of ['darwin', 'win32']) {
  const sub = platform === 'darwin' ? 'pending' : 'reports';
  test(`${platform}: each new dump is reported once, kept in the history, and the scan after reports nothing`, async () => {
    const dir = crashFolder(platform);
    dir.put(sub, 'one.dmp', platform === 'darwin' ? macDump() : winDump({ code: 0xc0000005, params: [1n, 8n] }), 5 * 60_000);
    dir.put(sub, 'young.dmp', macDump(), 1_000);
    dir.put(sub, 'broken.dmp', Buffer.from('not a minidump at all, really. '.repeat(8)), 5 * 60_000);
    dir.put(sub, 'note.txt', 'x', 5 * 60_000);
    if (platform === 'darwin') dir.put('completed', 'two.dmp', macDump({ moduleAnnotations: { ptype: 'gpu-process' } }), 4 * 60_000);
    const first = await scan(dir, platform);
    assert.equal(first.n, platform === 'darwin' ? 2 : 1);
    assert.equal(first.reports[0].process, platform === 'darwin' ? 'gpu' : 'browser');
    if (platform === 'darwin') {
      assert.equal(first.reports[0].state_now, true, 'a GPU crash from this run gets the state now');
      assert.deepEqual(first.reports[0].models, ['router']);
    }
    assert.ok(first.lines.some((l) => l.includes('broken.dmp: not a readable minidump')));
    assert.ok(first.lines.some((l) => l.startsWith('[CrashReports] ') && l.includes('process crashed')));
    const seen = parseSeen(fs.readFileSync(path.join(dir.userDataDir, CR.CRASH_SEEN_FILE), 'utf8'));
    assert.ok(seen.has('one.dmp') && seen.has('broken.dmp') && !seen.has('young.dmp'));
    const history = JSON.parse(fs.readFileSync(path.join(dir.userDataDir, CR.CRASH_HISTORY_FILE), 'utf8')).reports;
    assert.equal(history.length, first.n);
    assert.ok(history.every((h) => h.signature && h.file && !('path' in h)));
    const again = await scan(dir, platform);
    assert.equal(again.n, 0);
    // The young one, once old enough.
    const t = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(dir.crashDumpsDir, sub, 'young.dmp'), t, t);
    const later = await scan(dir, platform);
    assert.equal(later.n, 1);
    fs.rmSync(dir.root, { recursive: true, force: true });
  });
}

test('a missing crash folder, or a platform without one, is a quiet zero', async () => {
  const dir = crashFolder('darwin');
  fs.rmSync(dir.crashDumpsDir, { recursive: true, force: true });
  assert.equal((await scan(dir, 'darwin')).n, 0);
  assert.equal((await scan(dir, 'linux')).n, 0);
  fs.rmSync(dir.root, { recursive: true, force: true });
});

test('a report that throws does not stop the scan', async () => {
  const dir = crashFolder('win32');
  dir.put('reports', 'a.dmp', winDump({ code: 0xc0000005, params: [0n, 8n] }), 120_000);
  dir.put('reports', 'b.dmp', winDump({ code: 0xc0000409, params: [7n] }), 180_000);
  let calls = 0;
  const r = await scan(dir, 'win32', { report: () => { calls++; throw new Error('telemetry off'); } });
  assert.equal(calls, 2);
  assert.equal(r.n, 0);
  fs.rmSync(dir.root, { recursive: true, force: true });
});

// ── Starting the reporter ───────────────────────────────────────────────────

test('the reporter starts with uploads off, once, and notes what the app is doing', () => {
  CR.__resetCrashReportsForTests();
  const calls = [];
  const fake = { start: (o) => calls.push(['start', o]), addExtraParameter: (k, v) => calls.push([k, v]) };
  assert.equal(CR.startCrashReporter(() => {}, fake), true);
  assert.equal(CR.startCrashReporter(() => {}, fake), true, 'a second start is a no-op');
  assert.deepEqual(calls.filter((c) => c[0] === 'start'), [['start', { uploadToServer: false }]]);
  const notes = Object.fromEntries(calls.filter((c) => c[0] !== 'start'));
  assert.equal(notes.natively_meeting, 'no');
  assert.equal(notes.natively_models, '');
  assert.match(notes.natively_rss_mb, /^\d+$/);
  CR.__resetCrashReportsForTests();
});

test('without Electron (plain node) it reports false and never throws', () => {
  CR.__resetCrashReportsForTests();
  const lines = [];
  assert.equal(CR.startCrashReporter((l) => lines.push(l), { start: () => { throw new Error('no crashpad'); }, addExtraParameter() {} }), false);
  assert.match(lines[0], /crash reporter not started: no crashpad/);
});

// ── The state the notes come from ───────────────────────────────────────────

test('diagnostic state: one notice per real change, names cleaned, lists sorted and unique', () => {
  DS.__resetDiagnosticStateForTests();
  const seen = [];
  const off = DS.onDiagnosticState((s) => seen.push(s));
  assert.equal(seen.length, 1, 'the state now, at once');
  DS.updateDiagnosticState({ meeting: true });
  DS.updateDiagnosticState({ meeting: true });
  DS.updateDiagnosticState({ phase: 'initializeApp:complete' });
  DS.updateDiagnosticState({ models: ['stt_whisper', 'embed', 'embed'] });
  DS.updateDiagnosticState({ models: ['embed', 'stt_whisper'] });
  DS.noteAudioStarting('system', true);
  DS.noteAudioStarting('mic', true);
  DS.noteAudioStarting('system', false);
  assert.equal(seen.length, 7);
  const last = seen.at(-1);
  assert.deepEqual(last, { meeting: true, models: ['embed', 'stt_whisper'], modelIds: [], phase: 'initializeapp_complete', audioStarting: ['mic'] });
  off();
  DS.updateDiagnosticState({ meeting: false });
  assert.equal(seen.length, 7, 'unsubscribed');
});

test('a sink that throws does not stop the others', () => {
  DS.__resetDiagnosticStateForTests();
  let got = null;
  DS.onDiagnosticState(() => { throw new Error('x'); });
  DS.onDiagnosticState((s) => { got = s; });
  DS.updateDiagnosticState({ phase: 'running' });
  assert.equal(got.phase, 'running');
});

// ── Wiring (read from source) ───────────────────────────────────────────────

test('main.ts: the reporter starts after the single-instance exit, before app ready; scans after startup and after a crash', () => {
  const main = read('electron/main.ts');
  const lockExit = main.indexOf("console.log('[Main] Another instance is already running. Exiting this instance.');");
  const start = main.indexOf('startCrashReporter((line) => console.warn(line));');
  const ready = main.indexOf('await app.whenReady()');
  assert.ok(lockExit > 0 && start > lockExit, 'after the lock');
  assert.ok(ready > 0 && start < ready, 'module scope, before initializeApp awaits ready');
  assert.match(main, /markStartupComplete\(\);\n\s+updateDiagnosticState\(\{ phase: 'running' \}\);\n[\s\S]{0,200}startFreezeWatchSafely\(\);\n\s+scheduleCrashScan\(30_000\);/);
  assert.match(main, /tellRendererGone\(urlNow, details, webContents\);\n[^\n]*\n\s+if \(isProcessCrashReason\(details\?\.reason\)\) scheduleCrashScan\(20_000\);/);
  // A helper's crash: child_gone at once, then the scan (ModelWorkerHost2026_12_22 pins child_gone).
  assert.match(main, /recordGpuFallbackSafely\('gpu_crash_loop'\);\n\s+\}\n\s+if \(isProcessCrashReason\(details\?\.reason\)\) \{[\s\S]{0,600}?scheduleCrashScan\(20_000\);\n\s+\}/);
  assert.match(main, /telemetryService\.track\(\{ name: 'native_crash', \.\.\.\(props\.exception === DUMP_WITHOUT_CRASH \? \{\} : \{ status: 'error' \}\), properties: props \}\)/);
  assert.match(main, /updateDiagnosticState\(\{ meeting: true \}\)/);
  assert.match(main, /updateDiagnosticState\(\{ meeting: false \}\)/);
  assert.match(main, /noteAudioStarting\(channel, true\)/);
  assert.match(main, /noteAudioStarting\(channel, false\)/);
});

test('npm test runs these tests, and the debug export carries the crash history', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.test, /"electron\/diagnostics\/__tests__\/\*\*\/\*\.test\.mjs"/);
  assert.match(read('electron/ipcHandlers.ts'), /copyIfPresent\(path\.join\(app\.getPath\('userData'\), CRASH_HISTORY_FILE\), CRASH_HISTORY_FILE\);/);
});
