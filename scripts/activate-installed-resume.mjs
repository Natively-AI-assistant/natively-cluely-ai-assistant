#!/usr/bin/env node
// Explicit Windows maintenance only. Never launches, quits, or kills an app.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ORIGINAL_ARCHIVE_SHA256, ORIGINAL_EXE_SHA256 } from './prepare-installed-resume.mjs';

const REPORT = 'installed-resume-activation.json';
const ARCHIVE = 'resources/app.asar';
const EXE = 'Natively.exe';
const within = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
};
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && path.relative(path.resolve(a), path.resolve(b)) === '';
function requireWindows(platform) {
  assert.equal(platform, 'win32', 'Activation/rollback is Windows-only; macOS signed packaging is not implemented.');
}
async function regularFile(filename) {
  const stat = await fs.lstat(filename);
  assert.ok(stat.isFile(), `Expected a regular file, no symlinks: ${filename}`);
  return stat;
}
async function summary(filename) {
  await regularFile(filename);
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(filename)) { hash.update(chunk); size += chunk.length; }
  return { sha256: hash.digest('hex'), size };
}
function validSummary(value) {
  assert.ok(value && /^[a-f0-9]{64}$/.test(value.sha256) && Number.isSafeInteger(value.size) && value.size > 0,
    'Expected SHA256 and positive file size');
  return { sha256: value.sha256, size: value.size };
}
async function verify(filename, expected) {
  assert.deepEqual(await summary(filename), validSummary(expected), `Hash/size mismatch: ${filename}`);
}
async function readJson(filename) {
  await regularFile(filename);
  return JSON.parse(await fs.readFile(filename, 'utf8'));
}
async function optionalJson(filename) {
  try { return await readJson(filename); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function writeReport(filename, report) {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
    await fs.rename(temporary, filename);
  } finally { await fs.rm(temporary, { force: true }); }
}

/** Fail closed if process enumeration fails or a Natively.exe path is unavailable. */
export function assertInstallationStopped(originalRoot, { platform = process.platform, run = spawnSync } = {}) {
  requireWindows(platform);
  const command = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
    "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter \"Name='Natively.exe'\" -ErrorAction Stop | Select-Object ProcessId,ExecutablePath)";
  const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(command, 'utf16le').toString('base64')], { shell: false, windowsHide: true, encoding: 'utf8', timeout: 30_000 });
  if (result.error || result.status !== 0) throw new Error(`Unable to check running Natively.exe processes: ${result.error?.message || result.stderr}`);
  const processes = JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
  assert.ok(Array.isArray(processes), 'Invalid PowerShell process result');
  const root = path.win32.resolve(originalRoot).toLowerCase();
  for (const entry of processes) {
    assert.ok(typeof entry.ExecutablePath === 'string' && path.win32.isAbsolute(entry.ExecutablePath),
      `Cannot establish executable path for Natively.exe PID ${entry.ProcessId}; close it before maintenance.`);
    const relative = path.win32.relative(root, path.win32.resolve(entry.ExecutablePath).toLowerCase());
    assert.ok(path.win32.isAbsolute(relative) || relative === '..' || relative.startsWith('..\\'),
      `Natively.exe PID ${entry.ProcessId} is running under ${originalRoot}; close it before maintenance.`);
  }
}

/**
 * Two-file transaction, with temporary and restore files beside each destination.
 * io/checkStopped/commit are injectable so failures can be tested without real apps.
 * A caught failure restores the previous pair. Process/power loss is not atomic:
 * retained .old files and the pending report are then the recovery evidence.
 */
export async function replaceInstalledPair(entries, { io = fs, checkStopped = async () => {}, commit = async () => {} } = {}) {
  assert.equal(entries.length, 2, 'Expected executable/archive pair');
  const id = randomUUID();
  const files = entries.map((entry) => ({ ...entry, temporary: `${entry.destination}.resume-${id}.new`,
    previous: `${entry.destination}.resume-${id}.old`, moved: false, installed: false }));
  let committed = false;
  let restored = true;
  try {
    await checkStopped();
    for (const file of files) {
      await verify(file.destination, file.before);
      await io.copyFile(file.source, file.temporary, constants.COPYFILE_EXCL);
      await verify(file.temporary, file.after);
    }
    for (const file of files) await verify(file.destination, file.before);
    await checkStopped(); // Copy/hash checks can take seconds; recheck immediately before renames.
    for (const file of files) { await io.rename(file.destination, file.previous); file.moved = true; }
    for (const file of files) { await io.rename(file.temporary, file.destination); file.installed = true; }
    for (const file of files) await verify(file.destination, file.after);
    await commit(); // A report failure is also a failed transaction.
    committed = true;
  } catch (error) {
    const failures = [];
    for (const file of [...files].reverse()) {
      if (!file.moved) continue;
      try {
        if (file.installed) await io.rename(file.destination, file.temporary);
        await io.rename(file.previous, file.destination);
        await verify(file.destination, file.before);
      } catch (restoreError) { failures.push(restoreError); }
    }
    restored = failures.length === 0;
    if (!restored) throw new AggregateError([error, ...failures],
      `Restore incomplete; keep all recovery files: ${files.map((file) => file.previous).join(', ')}. Cause: ${error.message}`);
    throw error;
  } finally {
    // Keep all evidence if restoration failed. Cleanup failures never undo a committed pair.
    if (committed || restored) {
      const results = await Promise.allSettled(files.flatMap((file) => [
        io.rm(file.temporary, { force: true }), ...(committed ? [io.rm(file.previous, { force: true })] : []),
      ]));
      for (const result of results) if (result.status === 'rejected') console.error(`Recovery-file cleanup: ${result.reason.message}`);
    }
  }
}

async function rootsFor(originalRoot, backupRoot, stageRoot) {
  const roots = await Promise.all([originalRoot, backupRoot, ...(stageRoot ? [stageRoot] : [])].map((root) => fs.realpath(path.resolve(root))));
  for (let a = 0; a < roots.length; a++) {
    assert.ok((await fs.stat(roots[a])).isDirectory(), `Expected directory: ${roots[a]}`);
    for (let b = 0; b < a; b++) assert.ok(!within(roots[a], roots[b]) && !within(roots[b], roots[a]), 'Original, backup, and stage roots must not overlap');
  }
  assert.ok((await fs.lstat(path.join(roots[0], 'resources'))).isDirectory(), 'Original resources must be a real directory');
  if (stageRoot) assert.ok((await fs.lstat(path.join(roots[2], 'resources'))).isDirectory(), 'Staged resources must be a real directory');
  return roots;
}
async function backupPair(originalRoot, backupRoot) {
  const backup = await readJson(path.join(backupRoot, 'backup.json'));
  assert.ok(samePath(backup.source, path.join(originalRoot, ARCHIVE)) && samePath(backup.executable?.source, path.join(originalRoot, EXE)), 'Backup belongs to another installation');
  const entries = [
    { relative: ARCHIVE, source: backup.backup, expected: { sha256: backup.sha256, size: backup.bytes }, pinned: ORIGINAL_ARCHIVE_SHA256 },
    { relative: EXE, source: backup.executable.backup, expected: { sha256: backup.executable.sha256, size: backup.executable.bytes }, pinned: ORIGINAL_EXE_SHA256 },
  ];
  for (const entry of entries) {
    assert.equal(entry.expected.sha256, entry.pinned, 'Backup does not match the pinned original version');
    assert.ok(samePath(path.dirname(entry.source), backupRoot), 'Backup files must be directly under the backup root');
    await verify(entry.source, entry.expected);
  }
  return entries;
}
function validateRecord(record, originalRoot, backupRoot, original) {
  assert.ok(record?.version === 1 && samePath(record.originalRoot, originalRoot) && samePath(record.backupRoot, backupRoot), 'Activation report belongs to another installation');
  assert.deepEqual(record.original, original, 'Activation report original pair mismatch');
  assert.deepEqual(Object.keys(record.staged).sort(), [ARCHIVE, EXE].sort(), 'Invalid recorded staged pair');
  for (const value of Object.values(record.staged)) validSummary(value);
}

export async function maintainInstalledResume({ action, originalRoot, stageRoot, backupRoot }, { platform = process.platform, checkStopped = assertInstallationStopped } = {}) {
  requireWindows(platform);
  assert.ok(action === 'activate' || action === 'rollback', 'Expected activate or rollback');
  assert.ok(action !== 'activate' || stageRoot, 'Activation requires a stage root');
  [originalRoot, backupRoot, stageRoot] = await rootsFor(originalRoot, backupRoot, action === 'activate' ? stageRoot : undefined);
  // Installation-local lock also serializes callers using different backup directories.
  const lockPath = path.join(originalRoot, '.installed-resume-activation.lock');
  const lock = await fs.open(lockPath, 'wx').catch((error) => {
    if (error.code === 'EEXIST') throw new Error(`Maintenance lock exists: ${lockPath}. Inspect any pending report/recovery files before removing a stale lock.`);
    throw error;
  });
  try {
    const backup = await backupPair(originalRoot, backupRoot);
    const original = Object.fromEntries(backup.map((entry) => [entry.relative, entry.expected]));
    const reportPath = path.join(backupRoot, REPORT);
    const previous = await optionalJson(reportPath);
    if (previous) validateRecord(previous, originalRoot, backupRoot, original);
    let staged = previous?.staged;
    let stageReportSha256 = previous?.stageReportSha256;
    if (action === 'activate') {
      const stageReportPath = path.join(stageRoot, 'stage-asar-patch-report.json');
      const report = await readJson(stageReportPath);
      assert.ok(report.version === 1 && samePath(report.originalRoot, originalRoot) && samePath(report.outputRoot, stageRoot), 'Staging report roots/version mismatch');
      assert.equal(report.archivePath, ARCHIVE);
      assert.equal(report.executable?.path, EXE);
      assert.deepEqual(validSummary(report.archive?.original), original[ARCHIVE], 'Staging original archive mismatch');
      assert.deepEqual(validSummary(report.executable.original), original[EXE], 'Staging original executable mismatch');
      assert.equal(report.executable.fuses?.unchanged, true, 'Staging report must preserve Electron fuses');
      staged = { [ARCHIVE]: validSummary(report.archive.staged), [EXE]: validSummary(report.executable.staged) };
      for (const relative of [ARCHIVE, EXE]) await verify(path.join(stageRoot, relative), staged[relative]);
      stageReportSha256 = (await summary(stageReportPath)).sha256;
      if (previous && previous.state !== 'rolled-back') assert.deepEqual(previous.staged, staged, 'Rollback the recorded stage before activating a different one');
    }
    const current = Object.fromEntries(await Promise.all([ARCHIVE, EXE].map(async (relative) => [relative, await summary(path.join(originalRoot, relative))])));
    const matches = (pair) => pair && [ARCHIVE, EXE].every((relative) =>
      current[relative].sha256 === pair[relative].sha256 && current[relative].size === pair[relative].size);
    const isOriginal = matches(original);
    const isStaged = matches(staged);
    assert.ok(isOriginal || (previous && isStaged), 'Installed pair is unknown or mixed; refusing to overwrite it. Inspect the activation report and any .resume-*.old files.');
    await checkStopped(originalRoot);
    if ((action === 'activate' && isStaged) || (action === 'rollback' && isOriginal)) {
      if (previous) await writeReport(reportPath, { ...previous, state: action === 'activate' ? 'activated' : 'rolled-back', updatedAt: new Date().toISOString() });
      return { state: action === 'activate' ? 'already-activated' : 'already-original', reportPath: previous ? reportPath : null };
    }
    assert.ok(staged, 'No recorded activation to roll back');
    const record = { version: 1, action, state: 'pending', originalRoot, backupRoot, stageRoot: stageRoot || previous.stageRoot,
      original, staged, stageReportSha256, updatedAt: new Date().toISOString() };
    await writeReport(reportPath, record); // Establish rollback metadata before touching either installed file.
    const target = action === 'activate' ? staged : original;
    const entries = backup.map((entry) => ({ source: action === 'activate' ? path.join(stageRoot, entry.relative) : entry.source,
      destination: path.join(originalRoot, entry.relative), before: current[entry.relative], after: target[entry.relative] }));
    await replaceInstalledPair(entries, { checkStopped: () => checkStopped(originalRoot), commit: () => writeReport(reportPath,
      { ...record, state: action === 'activate' ? 'activated' : 'rolled-back', updatedAt: new Date().toISOString() }) });
    return { state: action === 'activate' ? 'activated' : 'rolled-back', reportPath };
  } finally {
    await lock.close();
    await fs.rm(lockPath);
  }
}

export const HELP = `Usage:
  node scripts/activate-installed-resume.mjs activate <original-root> <stage-root> <backup-root>
  node scripts/activate-installed-resume.mjs rollback <original-root> <backup-root>

Windows only. Close Natively under the original root yourself first. This script
never launches, quits, or kills apps. Verifies the pinned original backup pair,
stage report and staged pair hashes; swaps only Natively.exe/resources/app.asar.
Unpacked files and configuration are untouched. Records pending/completed state
in <backup-root>/${REPORT}. Repeat operations are no-ops for known pairs.
Two renames are not crash-atomic; a mixed/unknown pair is refused for inspection.
`;
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [action, ...args] = process.argv.slice(2);
  if (['--help', '-h'].includes(action) && !args.length) process.stdout.write(HELP);
  else if ((action === 'activate' && args.length === 3) || (action === 'rollback' && args.length === 2)) {
    maintainInstalledResume({ action, originalRoot: args[0], stageRoot: action === 'activate' ? args[1] : undefined, backupRoot: args.at(-1) })
      .then((report) => console.log(JSON.stringify(report, null, 2)))
      .catch((error) => { console.error(`activate-installed-resume: ${error.message}`); process.exitCode = 1; });
  } else { process.stderr.write(HELP); process.exitCode = 1; }
}
