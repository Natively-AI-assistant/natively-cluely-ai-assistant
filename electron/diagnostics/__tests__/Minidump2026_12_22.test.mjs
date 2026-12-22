// 2026-12-22: the crash-dump reader (electron/diagnostics/minidumpCore.mjs).
// A native crash's dump never leaves the machine; this reader keeps only where
// the crash was. Every dump here is built in the test, byte by byte, in the
// layout crashpad writes on macOS (arm64, frame records) and Windows (x64,
// stack scan): no real dump is in the repository (they hold memory).
//
// Run: node --test electron/diagnostics/__tests__/Minidump2026_12_22.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeMinidump, moduleBasename, ANNOTATION_ALLOW } from '../minidumpCore.mjs';

import { AUDIO, buildDump, CPU, ELECTRON, macDump, OS, winDump } from './minidumpFixture.mjs';

// ── macOS, Apple Silicon: a browser-process crash, walked by frame records ──

test('macOS arm64: exception, crashing file and offset, the frame-record chain, the thread and the process age', () => {
  const s = summarizeMinidump(macDump());
  assert.equal(s.process, 'browser');
  assert.equal(s.os, 'darwin');
  assert.equal(s.cpu, 'arm64');
  assert.equal(s.exception, 'EXC_BAD_ACCESS');
  assert.equal(s.detail, 'KERN_INVALID_ADDRESS');
  assert.equal(s.near_null, true);
  assert.equal(s.module, 'Electron Framework');
  assert.equal(s.offset, '0x2977228');
  assert.equal(s.frame_method, 'fp');
  assert.deepEqual(s.frames, [
    'Electron Framework+0x1f46f68', // lr: the leaf's caller, before its frame record
    'natively-audio.darwin-arm64.node+0x1a2b', // pointer-authentication bits stripped
    '<jit>', // two JavaScript frames, one entry
    'Electron Framework+0x2a3de4',
  ]);
  assert.equal(s.thread, 'CrBrowserMain');
  assert.equal(s.crashed_at, new Date(1_766_390_042 * 1000).toISOString());
  assert.equal(s.process_age_sec, 42);
});

test('only allow-listed notes come out, and only in their expected shape', () => {
  const s = summarizeMinidump(macDump());
  assert.deepEqual(s.annotations, {
    ptype: 'browser', _version: '3.3.3', natively_meeting: 'yes', natively_models: 'embed,stt_whisper',
    natively_phase: 'running', natively_capture: 'system', natively_rss_mb: '812',
  });
  const text = JSON.stringify(s);
  for (const leak of ['example.com', 'secret', 'zoe', 'user-data-dir', '/Users', '/Applications']) {
    assert.ok(!text.includes(leak), `${leak} must not leave the machine`);
  }
  // A known key with a value outside its pattern is dropped too.
  const odd = summarizeMinidump(macDump({ moduleAnnotations: { ptype: 'browser', natively_models: 'stt; rm -rf /', natively_meeting: 'maybe' } }));
  assert.equal(odd.annotations.natively_models, undefined);
  assert.equal(odd.annotations.natively_meeting, undefined);
  assert.equal(odd.annotations.ptype, 'browser');
  assert.ok(Object.keys(ANNOTATION_ALLOW).every((k) => /^[a-z_-]+$/.test(k)));
});

test('macOS abort: EXC_CRASH carries the signal', () => {
  const s = summarizeMinidump(macDump({ exception: { code: 10, flags: (6 << 24) >>> 0, address: 0n } }));
  assert.equal(s.exception, 'EXC_CRASH');
  assert.equal(s.detail, 'SIGABRT');
  assert.equal(s.near_null, null);
});

test('a crash inside JavaScript (pc outside every file) has no module, and keeps the chain', () => {
  const s = summarizeMinidump(macDump({ regs: { pc: 0x3000777700n, sp: 0x16f000000n, fp: 0x16f000020n, lr: 0n } }));
  assert.equal(s.module, null);
  assert.equal(s.offset, null);
  assert.equal(s.frames[0], 'natively-audio.darwin-arm64.node+0x1a2b');
});

test('a window ended without a crash (dump without an exception) says so, with no frames', () => {
  const s = summarizeMinidump(macDump({ exception: null, moduleAnnotations: { ptype: 'renderer' } }));
  assert.equal(s.process, 'renderer');
  assert.equal(s.exception, 'dump_without_crash');
  assert.deepEqual(s.frames, []);
  assert.equal(s.frame_method, null);
  assert.equal(s.thread, null);
});

test('process types as the app reports them', () => {
  for (const [ptype, process] of [['gpu-process', 'gpu'], ['utility', 'utility'], ['renderer', 'renderer'], ['zygote', 'other'], ['something-new', 'other']]) {
    assert.equal(summarizeMinidump(macDump({ moduleAnnotations: { ptype } })).process, process, ptype);
  }
  assert.equal(summarizeMinidump(macDump({ moduleAnnotations: {} })).process, 'unknown');
});

// ── Windows x64: an access violation, read by scanning the stack ────────────

test('Windows x64: the access violation, write, near null; the stack scanned for addresses inside files', () => {
  const s = summarizeMinidump(winDump({ code: 0xc0000005, params: [1n, 0x8n] }));
  assert.equal(s.os, 'win32');
  assert.equal(s.cpu, 'x64');
  assert.equal(s.exception, 'EXCEPTION_ACCESS_VIOLATION');
  assert.equal(s.detail, 'write');
  assert.equal(s.near_null, true);
  assert.equal(s.module, 'index.win32-x64-msvc.node');
  assert.equal(s.offset, '0x4b00');
  assert.equal(s.frame_method, 'scan');
  assert.deepEqual(s.frames, ['index.win32-x64-msvc.node+0x4c10', 'ntdll.dll+0x9f1a', 'Natively.exe+0x123456']);
  assert.equal(s.thread, 'ThreadPoolForegroundWorker');
  assert.equal(s.annotations.natively_models, '', 'an empty list is a list: no model loaded');
  assert.ok(!JSON.stringify(s).includes('Zo'), 'never the folder, which names the user');
});

test('Windows: a far address is not near null; read and execute are named; a fast fail gives its code', () => {
  const far = summarizeMinidump(winDump({ code: 0xc0000005, params: [0n, 0x7ff6deadbeefn] }));
  assert.equal(far.detail, 'read');
  assert.equal(far.near_null, false);
  assert.equal(summarizeMinidump(winDump({ code: 0xc0000005, params: [8n, 0x7ff600001000n] })).detail, 'exec');
  const ff = summarizeMinidump(winDump({ code: 0xc0000409, params: [7n] }));
  assert.equal(ff.exception, 'STATUS_STACK_BUFFER_OVERRUN');
  assert.equal(ff.detail, 'fast_fail_7');
  assert.equal(summarizeMinidump(winDump({ code: 0xdeadbeef, params: [] })).exception, 'code_0xdeadbeef');
});

// ── Anything else ───────────────────────────────────────────────────────────

test('not a minidump, a cut-off one, or noise: null or a partial summary, never a throw', () => {
  assert.equal(summarizeMinidump(null), null);
  assert.equal(summarizeMinidump('MDMP'), null);
  assert.equal(summarizeMinidump(Buffer.alloc(8)), null);
  assert.equal(summarizeMinidump(Buffer.from('PK\x03\x04 not a dump at all, a zip maybe')), null);
  const whole = macDump();
  for (const cut of [32, 64, 200, 1000, whole.length >> 1, whole.length - 1]) {
    assert.doesNotThrow(() => summarizeMinidump(whole.subarray(0, cut)), `cut at ${cut}`);
  }
  // Random bytes behind a valid header.
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed & 0xff; };
  for (let n = 0; n < 50; n++) {
    const b = Buffer.alloc(4096, 0).map(() => rnd());
    b.writeUInt32LE(0x504d444d, 0);
    b.writeUInt32LE(n % 9, 8);
    b.writeUInt32LE(32 + (n * 13) % 2000, 12);
    assert.doesNotThrow(() => summarizeMinidump(b));
  }
});

test('a frame chain that loops on itself ends', () => {
  const stackStart = 0x16f000000n;
  const words = new Array(16).fill(0n);
  words[4] = stackStart + 32n; words[5] = ELECTRON.base + 0x10n; // [fp] = fp: a loop
  const s = summarizeMinidump(buildDump({
    cpu: CPU.ARM64, os: OS.MACOS, modules: [ELECTRON],
    thread: { id: 1, stackStart, words },
    regs: { pc: ELECTRON.base + 0x20n, sp: stackStart, fp: stackStart + 32n },
    exception: { code: 6, flags: 0 }, crashedAt: 1,
  }));
  assert.equal(s.exception, 'EXC_BREAKPOINT');
  assert.deepEqual(s.frames, ['Electron Framework+0x10']);
});

test('moduleBasename: the file name only, on both systems', () => {
  assert.equal(moduleBasename('/Users/jo/Library/x/y.dylib'), 'y.dylib');
  assert.equal(moduleBasename('C:\\Users\\Jo\\AppData\\z.dll'), 'z.dll');
  assert.equal(moduleBasename('plain'), 'plain');
  assert.equal(moduleBasename(''), '');
  assert.equal(moduleBasename(null), '');
});
