import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertInstallationStopped, maintainInstalledResume, replaceInstalledPair } from '../activate-installed-resume.mjs';

const digest = (text) => ({ sha256: createHash('sha256').update(text).digest('hex'), size: Buffer.byteLength(text) });
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "resume activation 测试 ' $-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const installed = path.join(root, 'installed');
  const stage = path.join(root, 'stage');
  await fs.mkdir(path.join(installed, 'resources', 'app.asar.unpacked'), { recursive: true });
  await fs.mkdir(path.join(stage, 'resources'), { recursive: true });
  const entries = [];
  for (const relative of ['resources/app.asar', 'Natively.exe']) {
    const before = `original ${relative}`;
    const after = `staged ${relative}`;
    const destination = path.join(installed, relative);
    const source = path.join(stage, relative);
    await fs.writeFile(destination, before);
    await fs.writeFile(source, after);
    entries.push({ destination, source, before: digest(before), after: digest(after) });
  }
  // Only synthetic sentinels: the production implementation never opens either.
  await fs.writeFile(path.join(installed, 'resources', 'app.asar.unpacked', 'binding.node'), 'keep native');
  await fs.writeFile(path.join(installed, 'config.json'), 'keep config');
  return { root, installed, stage, entries };
}
async function assertPair(f, kind) {
  for (const entry of f.entries) {
    assert.deepEqual(digest(await fs.readFile(entry.destination)), entry[kind]);
    assert.deepEqual(digest(await fs.readFile(entry.source)), entry.after);
  }
  assert.equal(await fs.readFile(path.join(f.installed, 'resources', 'app.asar.unpacked', 'binding.node'), 'utf8'), 'keep native');
  assert.equal(await fs.readFile(path.join(f.installed, 'config.json'), 'utf8'), 'keep config');
}
async function recoveryFiles(f) {
  return (await Promise.all([f.installed, path.join(f.installed, 'resources')].map((directory) => fs.readdir(directory))))
    .flat().filter((name) => name.includes('.resume-'));
}

test('verified replacement commits both files, checks twice, preserves sidecars, and supports reversal', async (t) => {
  const f = await fixture(t);
  let checks = 0;
  let commits = 0;
  await replaceInstalledPair(f.entries, {
    checkStopped: async () => { checks++; },
    commit: async () => { await assertPair(f, 'after'); commits++; },
  });
  assert.equal(checks, 2);
  assert.equal(commits, 1);
  await assertPair(f, 'after');
  assert.deepEqual(await recoveryFiles(f), []);
  const backup = path.join(f.root, 'backup');
  await fs.mkdir(backup);
  const reverse = [];
  for (const [index, entry] of f.entries.entries()) {
    const source = path.join(backup, `${index}.original`);
    await fs.writeFile(source, `original ${index === 0 ? 'resources/app.asar' : 'Natively.exe'}`);
    reverse.push({ ...entry, source, before: entry.after, after: entry.before });
  }
  await replaceInstalledPair(reverse);
  await assertPair(f, 'before');
  assert.deepEqual(await recoveryFiles(f), []);
});

for (const failAt of [1, 2, 3, 4]) {
  test(`rename failure ${failAt}/4 restores the complete previous pair`, async (t) => {
    const f = await fixture(t);
    let calls = 0;
    await assert.rejects(replaceInstalledPair(f.entries, { io: { ...fs, rename: async (...args) => {
      if (++calls === failAt) throw new Error(`injected rename ${failAt}`);
      return fs.rename(...args);
    } } }), new RegExp(`injected rename ${failAt}`));
    await assertPair(f, 'before');
    assert.deepEqual(await recoveryFiles(f), []);
  });
}

test('copied hash mismatch fails before any installed rename', async (t) => {
  const f = await fixture(t);
  let renames = 0;
  await assert.rejects(replaceInstalledPair(f.entries, { io: { ...fs,
    copyFile: async (_source, destination) => fs.writeFile(destination, 'corrupt temporary copy', { flag: 'wx' }),
    rename: async (...args) => { renames++; return fs.rename(...args); },
  } }), /Hash\/size mismatch/);
  assert.equal(renames, 0);
  await assertPair(f, 'before');
  assert.deepEqual(await recoveryFiles(f), []);
});

test('unknown installed bytes are refused without renames or misleading restore errors', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.entries[0].destination, 'unknown current version');
  let renames = 0;
  await assert.rejects(replaceInstalledPair(f.entries, { io: { ...fs, rename: async (...args) => {
    renames++; return fs.rename(...args);
  } } }), (error) => !(error instanceof AggregateError) && /Hash\/size mismatch/.test(error.message));
  assert.equal(renames, 0);
  assert.equal(await fs.readFile(f.entries[0].destination, 'utf8'), 'unknown current version');
  assert.deepEqual(await recoveryFiles(f), []);
});

test('source changing after preflight is rejected by verification of the copied bytes', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.entries[1].source, 'changed stage');
  await assert.rejects(replaceInstalledPair(f.entries), /Hash\/size mismatch/);
  for (const entry of f.entries) assert.deepEqual(digest(await fs.readFile(entry.destination)), entry.before);
  assert.deepEqual(await recoveryFiles(f), []);
});

test('process appearing during copy aborts before swapping either file', async (t) => {
  const f = await fixture(t);
  let checks = 0;
  await assert.rejects(replaceInstalledPair(f.entries, { checkStopped: async () => {
    if (++checks === 2) throw new Error('app started');
  } }), /app started/);
  await assertPair(f, 'before');
  assert.deepEqual(await recoveryFiles(f), []);
});

test('failure to write completion report restores the pair', async (t) => {
  const f = await fixture(t);
  await assert.rejects(replaceInstalledPair(f.entries, { commit: async () => { throw new Error('report write failed'); } }), /report write failed/);
  await assertPair(f, 'before');
  assert.deepEqual(await recoveryFiles(f), []);
});

test('failed restore retains both original siblings and replacement evidence', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  await assert.rejects(replaceInstalledPair(f.entries, { io: { ...fs, rename: async (...args) => {
    if (++calls >= 4) throw new Error('persistent file lock');
    return fs.rename(...args);
  } } }), /Restore incomplete; keep all recovery files/);
  const retained = await recoveryFiles(f);
  assert.equal(retained.filter((name) => name.endsWith('.old')).length, 2);
  for (const entry of f.entries) {
    const oldName = (await fs.readdir(path.dirname(entry.destination))).find((name) => name.startsWith(`${path.basename(entry.destination)}.resume-`) && name.endsWith('.old'));
    assert.deepEqual(digest(await fs.readFile(path.join(path.dirname(entry.destination), oldName))), entry.before);
  }
});

test('process query uses a fixed encoded PowerShell program with argument arrays, no interpolated root', () => {
  const originalRoot = "D:\\runtime with 'quotes' $()\\原始";
  let seen;
  const run = (command, args, options) => { seen = { command, args, options }; return { status: 0, stdout: '[]' }; };
  assertInstallationStopped(originalRoot, { platform: 'win32', run });
  assert.equal(seen.options.shell, false);
  assert.ok(path.win32.isAbsolute(seen.command));
  const code = Buffer.from(seen.args.at(-1), 'base64').toString('utf16le');
  assert.match(code, /Get-CimInstance Win32_Process/);
  assert.ok(!code.includes(originalRoot));
  assert.doesNotMatch(code, /Stop-Process|taskkill|\.Quit\(/);
});

test('process check blocks running descendants case-insensitively, permits sibling roots, and fails closed', () => {
  const check = (processes) => assertInstallationStopped('D:\\App', { platform: 'win32', run: () => ({ status: 0, stdout: JSON.stringify(processes) }) });
  assert.throws(() => check([{ ProcessId: 12, ExecutablePath: 'd:\\APP\\Natively.exe' }]), /PID 12 is running/);
  assert.throws(() => check([{ ProcessId: 13, ExecutablePath: 'D:\\App\\sub\\Natively.exe' }]), /PID 13 is running/);
  check([{ ProcessId: 14, ExecutablePath: 'D:\\App-stage\\Natively.exe' }]);
  assert.throws(() => check([{ ProcessId: 15, ExecutablePath: null }]), /Cannot establish executable path/);
  assert.throws(() => check(null), /Invalid PowerShell/);
  assert.throws(() => assertInstallationStopped('D:\\App', { platform: 'win32', run: () => ({ status: 1, stderr: 'denied' }) }), /Unable to check/);
});

test('macOS and unsupported platforms fail before filesystem or process access', async () => {
  for (const platform of ['darwin', 'linux']) {
    const checkStopped = () => { throw new Error('must not query'); };
    await assert.rejects(maintainInstalledResume({ action: 'activate', originalRoot: 'nonexistent', stageRoot: 'unused', backupRoot: 'unused' }, { platform, checkStopped }), /Windows-only/);
    assert.throws(() => assertInstallationStopped('unused', { platform, run: checkStopped }), /Windows-only/);
  }
});
