// 2026-12-22: the Intel build on an Apple Silicon Mac starts (it runs under
// Rosetta and loads its own x64 binaries) instead of being refused at every
// launch, and offers the Apple Silicon build once per version. The packaged
// boot gate now holds binaries against the process that loads them; a binary
// that this process cannot load is still refused, and development keeps the
// Mac's chip as the rule. Both nativeArch twins are exercised; platforms are
// injected (darwin, win32) for the notice.
//
// Run: node scripts/build-electron.js && node --test electron/utils/__tests__/AppleSiliconNotice2026_12_22.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const cjs = require(path.join(repoRoot, 'electron/lib/nativeArch.cjs'));
const N = require(path.join(repoRoot, 'dist-electron/electron/utils/appleSiliconNotice.js'));
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const isArm64Mac = process.platform === 'darwin' && cjs.detectHardwareArch() === 'arm64';

/** A 32-byte mach_header_64 that `file -b` reads as a bundle of that arch. */
function macho(arch) {
  const b = Buffer.alloc(32);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(arch === 'x64' ? 0x01000007 : 0x0100000c, 4);
  b.writeUInt32LE(arch === 'x64' ? 3 : 0, 8);
  b.writeUInt32LE(8, 12);
  return b;
}

function packagedTree(arch) {
  const res = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-rosetta-'));
  for (const rel of cjs.TARGETS) {
    const abs = cjs.resolveTargetPath(rel, { resourcesPath: res });
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, macho(arch));
  }
  return res;
}

async function bothTwins(fn) {
  const esm = await import(pathToFileURL(path.join(repoRoot, 'electron/lib/nativeArch.mjs')).href);
  for (const [name, mod] of [['cjs', cjs], ['esm', esm]]) fn(name, mod);
}

test('packaged Intel build in a Rosetta (x64) process on Apple Silicon: starts, marked translated', { skip: !isArm64Mac && 'needs an Apple Silicon Mac (sysctl hw.optional.arm64)' }, async () => {
  const res = packagedTree('x64');
  try {
    await bothTwins((name, mod) => {
      const r = mod.verifyAll(undefined, { resourcesPath: res, packaged: true, processArch: 'x64' });
      assert.equal(r.ok, true, `${name}: x64 binaries load in an x64 process`);
      assert.deepEqual(r.mismatches, []);
      assert.equal(r.hardware, 'arm64');
      assert.equal(r.translated, true, name);
    });
  } finally {
    fs.rmSync(res, { recursive: true, force: true });
  }
});

test('packaged x64 binaries in an arm64 process: still refused (they cannot load)', { skip: !isArm64Mac && 'needs an Apple Silicon Mac' }, async () => {
  const res = packagedTree('x64');
  try {
    await bothTwins((name, mod) => {
      const r = mod.verifyAll(undefined, { resourcesPath: res, packaged: true, processArch: 'arm64' });
      assert.equal(r.ok, false, name);
      assert.equal(r.mismatches.length, 2);
      assert.ok(r.mismatches.every((m) => m.actual === 'x64' && m.expected === 'arm64'), JSON.stringify(r.mismatches));
      assert.equal(r.translated, false);
      assert.match(r.fix, /releases\/latest/);
    });
  } finally {
    fs.rmSync(res, { recursive: true, force: true });
  }
});

test('the Apple Silicon build on Apple Silicon: ok, not translated; processArch defaults to this process', { skip: !isArm64Mac && 'needs an Apple Silicon Mac' }, async () => {
  const res = packagedTree('arm64');
  try {
    await bothTwins((name, mod) => {
      const r = mod.verifyAll(undefined, { resourcesPath: res, packaged: true });
      assert.equal(r.ok, process.arch === 'arm64', name);
      assert.equal(r.translated, false);
    });
  } finally {
    fs.rmSync(res, { recursive: true, force: true });
  }
});

test('development keeps the Mac chip as the rule: Rosetta-built binaries are refused even in an x64 process', { skip: !isArm64Mac && 'needs an Apple Silicon Mac' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-rosetta-dev-'));
  try {
    for (const rel of cjs.TARGETS) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), macho('x64'));
    }
    await bothTwins((name, mod) => {
      const r = mod.verifyAll(root, { processArch: 'x64' });
      assert.equal(r.ok, false, `${name}: processArch is a packaged-only input`);
      assert.equal(r.translated, false);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Windows packaged: held against the process arch as before, never translated', async () => {
  // A PE stub (MZ, e_lfanew, "PE\0\0", machine) is all pePlatformArch reads.
  const res = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-rosetta-win-'));
  try {
    for (const rel of cjs.TARGETS) {
      const abs = cjs.resolveTargetPath(rel, { resourcesPath: res });
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const b = Buffer.alloc(0x90);
      b.write('MZ', 0, 'latin1');
      b.writeInt32LE(0x80, 0x3c);
      b.write('PE\0\0', 0x80, 'latin1');
      b.writeUInt16LE(0x8664, 0x84);
      fs.writeFileSync(abs, b);
    }
    await bothTwins((name, mod) => {
      const ok = mod.verifyAll(undefined, { resourcesPath: res, packaged: true, platform: 'win32', processArch: 'x64' });
      assert.equal(ok.ok, true, name);
      assert.equal(ok.translated, false);
      const bad = mod.verifyAll(undefined, { resourcesPath: res, packaged: true, platform: 'win32', processArch: 'ia32' });
      assert.equal(bad.ok, false, `${name}: x64 DLLs in a 32-bit process`);
    });
  } finally {
    fs.rmSync(res, { recursive: true, force: true });
  }
});

const base = { platform: 'darwin', isPackaged: true, translated: true, undetectableOn: false, meetingActive: false, currentVersion: '3.3.3', shownForVersion: null };

test('notice: macOS packaged translated run, once per version', () => {
  assert.equal(N.decideAppleSiliconNotice(base), 'show');
  assert.equal(N.decideAppleSiliconNotice({ ...base, shownForVersion: '3.3.3' }), 'already_shown');
  assert.equal(N.decideAppleSiliconNotice({ ...base, shownForVersion: '3.3.2' }), 'show', 'a new version asks again');
  assert.equal(N.decideAppleSiliconNotice({ ...base, translated: false }), 'not_translated');
  assert.equal(N.decideAppleSiliconNotice({ ...base, isPackaged: false }), 'not_packaged');
  assert.equal(N.decideAppleSiliconNotice({ ...base, undetectableOn: true }), 'undetectable');
  assert.equal(N.decideAppleSiliconNotice({ ...base, meetingActive: true }), 'meeting');
});

test('notice: never on Windows (x64 only, nothing better to offer) or other platforms', () => {
  assert.equal(N.decideAppleSiliconNotice({ ...base, platform: 'win32' }), 'not_on_this_platform');
  assert.equal(N.decideAppleSiliconNotice({ ...base, platform: 'linux' }), 'not_on_this_platform');
  assert.equal(N.appleSiliconNoticeSupported('darwin'), true);
  assert.equal(N.appleSiliconNoticeSupported('win32'), false);
  const win = require(path.join(repoRoot, 'package.json')).build.win.target;
  assert.ok(win.every((t) => JSON.stringify(t.arch) === '["x64"]'), 'if a Windows Arm64 build is ever added, revisit this');
});

function deps(dir, over = {}) {
  const calls = { boxes: [], opened: [] };
  const d = {
    platform: 'darwin', isPackaged: true, translated: () => true, undetectableOn: () => false, meetingActive: () => false,
    currentVersion: '3.3.3', userDataDir: dir,
    showMessageBox: async (opts) => { calls.boxes.push(opts); return { response: over.response ?? 0 }; },
    openExternal: (url) => { calls.opened.push(url); },
    log: () => {},
    ...over,
  };
  return { d, calls };
}

test('notice: Download opens the release page; it is not shown again for this version', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-asn-'));
  try {
    const { d, calls } = deps(dir);
    assert.equal(await N.maybeShowAppleSiliconNotice(d), 'show');
    assert.equal(calls.boxes.length, 1);
    assert.deepEqual(calls.boxes[0].buttons, ['Download', 'Not now']);
    assert.match(calls.boxes[0].detail, /arm64/);
    assert.deepEqual(calls.opened, [N.RELEASES_URL]);
    assert.equal(N.readShownForVersion(N.appleSiliconNoticePath(dir)), '3.3.3');
    assert.equal(await N.maybeShowAppleSiliconNotice(d), 'already_shown');
    assert.equal(calls.boxes.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('notice: Not now opens nothing; Undetectable or a meeting skips this launch without using it up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-asn-'));
  try {
    let r = deps(dir, { undetectableOn: () => true });
    assert.equal(await N.maybeShowAppleSiliconNotice(r.d), 'undetectable');
    assert.equal(r.calls.boxes.length, 0);
    r = deps(dir, { meetingActive: () => true });
    assert.equal(await N.maybeShowAppleSiliconNotice(r.d), 'meeting');
    assert.equal(N.readShownForVersion(N.appleSiliconNoticePath(dir)), null, 'still owed');
    r = deps(dir, { response: 1 });
    assert.equal(await N.maybeShowAppleSiliconNotice(r.d), 'show');
    assert.deepEqual(r.calls.opened, []);
    // A dialog that throws: 'error', never a throw.
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-asn-'));
    r = deps(dir2, { showMessageBox: async () => { throw new Error('no dialog'); } });
    assert.equal(await N.maybeShowAppleSiliconNotice(r.d), 'error');
    fs.rmSync(dir2, { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('main.ts and the gate: the notice runs after start-up from a timer; the gate logs a translated start', () => {
  const main = read('electron/main.ts');
  const done = main.indexOf('  markStartupComplete();\n');
  const notice = main.indexOf('void maybeShowAppleSiliconNotice({');
  assert.ok(done > 0 && notice > done, 'after start-up');
  assert.match(main, /translated: \(\) => \(app as any\)\.runningUnderARM64Translation === true,/);
  assert.match(main, /undetectableOn: \(\) => appState\.getUndetectable\(\),/);
  assert.match(main, /meetingActive: \(\) => appState\.getIsMeetingActive\(\),/);
  assert.match(main, /appleSiliconNoticeTimer\.unref\?\.\(\);/);
  const gate = read('electron/nativeArchGate.ts');
  assert.ok(gate.indexOf('if (result.translated) {') < gate.indexOf('if (result.ok || result.skipped) return;'));
});
