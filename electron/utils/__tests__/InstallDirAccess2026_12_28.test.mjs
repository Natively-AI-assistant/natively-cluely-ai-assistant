// 2026-12-28: on Windows, Electron ends the app before any window when its sandboxed processes may not read the
// install folder: the folder's permissions name one AppContainer package (left by other software, inherited from
// %LOCALAPPDATA%) and not ALL APPLICATION PACKAGES (electron/electron#54382, install_dir_access.cc). One 3.3.3 install
// had it four times in a row. The app's own code runs before that check, so it adds the missing entry itself.
//
// The platform and icacls are passed in: both branches run on either system. The real thing, with a real entry on a
// real folder: scripts/ci/windows-app-check.mjs.
//
// Run: node scripts/build-electron.js && node --test electron/utils/__tests__/InstallDirAccess2026_12_28.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readSource, repoRoot } from './_sourceSlices.mjs';

const { sandboxCannotRead, repairInstallDirAccess, noteStartedFrom } = createRequire(import.meta.url)(path.join(repoRoot, 'dist-electron/electron/utils/installDirAccess.js'));

const PACKAGE = 'S-1-15-2-1430448594-2639229838-973813799-439329657-1197984847-4069167804-1277922394';
const USUAL = 'D:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;S-1-5-21-1-2-3-1001)';
const STRAY = `${USUAL}(A;ID;0x1200a9;;;${PACKAGE})`;
const DIR = 'C:\\Users\\Ann Lee\\AppData\\Local\\Programs\\natively';

test('which permissions stop the sandbox', () => {
  for (const [sddl, stopped] of [
    [USUAL, false],
    [STRAY, true],
    [`${STRAY}(A;ID;0x1200a9;;;AC)`, false], // Program Files: ALL APPLICATION PACKAGES
    [`${STRAY}(A;ID;0x1200a9;;;S-1-15-2-1)`, false],
    [`${STRAY}(A;ID;FR;;;S-1-15-2-2)`, false], // ALL RESTRICTED APPLICATION PACKAGES
    [`${STRAY}(A;ID;0x100000;;;AC)`, true], // named, but may not read
    [`${STRAY}(D;ID;FR;;;AC)`, true], // named to be refused
    [`${USUAL}(A;ID;0x1200a9;;;S-1-15-3-1)`, false], // a capability is no package
    ['', false], ['nonsense', false],
  ]) assert.equal(sandboxCannotRead(sddl), stopped, sddl);
});

/** A Windows folder with these permissions. icacls /save writes them, /grant adds the entry. */
function machine(sddl, { grants = true, throws = false } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'install access '));
  const calls = [];
  let changed = 1000; // Windows notes when a file's permissions change (ctime), also for an entry it inherits
  const changedAt = () => changed;
  return {
    calls, profile,
    /** Other software changes the permissions of a folder that was fine. */
    becomes(now) { sddl = now; changed++; },
    start: (over = {}) => repairInstallDirAccess({
      platform: 'win32', packaged: true, installDir: DIR, userDataDir: profile, version: '3.3.4', log() {}, changedAt,
      run: (args) => {
        calls.push(args);
        if (throws) throw new Error('icacls: access denied');
        if (args[1] === '/save') fs.writeFileSync(args[2], Buffer.from(`\ufefficudtl.dat\r\n${sddl}\r\n`, 'utf16le'));
        else if (grants) { sddl += '(A;ID;0x1200a9;;;AC)'; changed++; }
      },
      ...over,
    }),
    ready: (over = {}) => noteStartedFrom({ platform: 'win32', packaged: true, installDir: DIR, userDataDir: profile, version: '3.3.4', changedAt, ...over }),
  };
}

test('a folder the sandbox may not read gets the one missing entry, before the first window', () => {
  const m = machine(STRAY);
  assert.equal(m.start(), 'repaired');
  assert.deepEqual(m.calls[1], [DIR, '/grant', '*S-1-15-2-1:(OI)(CI)(RX)', '/q']);
  assert.equal(m.calls[0][0], `${DIR}\\icudtl.dat`);
});

test('a usual folder is left as it is', () => {
  const m = machine(USUAL);
  assert.equal(m.start(), 'fine');
  assert.equal(m.calls.length, 1, 'looked, changed nothing');
});

test('a start that got as far as a window makes the next one skip the look', () => {
  const m = machine(USUAL);
  m.start(); m.ready();
  assert.equal(m.start(), 'started_before');
  assert.equal(m.calls.length, 1);
});

test('an entry that comes after good starts: the very next start is repaired, not the one after it', () => {
  // A real Windows, 2026-12-28: the note of the good starts was believed and the first click opened nothing.
  const m = machine(USUAL);
  m.start(); m.ready();
  assert.equal(m.start(), 'started_before'); m.ready();
  m.becomes(STRAY);
  assert.equal(m.start(), 'repaired'); m.ready();
  assert.equal(m.start(), 'started_before', 'its own repair is not looked at again');
});

test('a start that ended before a window is looked into by the next one, whatever the note said', () => {
  const m = machine(USUAL);
  m.start(); m.ready();
  assert.equal(m.start(), 'started_before'); // and it ends here: no ready()
  assert.equal(m.start(), 'fine');
});

test('a file whose change time cannot be read is looked at', () => {
  const unknown = () => { throw new Error('EPERM'); };
  const m = machine(USUAL);
  m.ready({ changedAt: unknown });
  assert.equal(m.start({ changedAt: unknown }), 'fine');
});

test('another version or folder is looked at again', () => {
  for (const over of [{ version: '3.3.5' }, { installDir: 'D:\\natively' }]) {
    const m = machine(USUAL);
    m.ready();
    assert.equal(m.start(over), 'fine');
    assert.equal(m.calls.length, 1);
  }
});

test('nothing here can stop a start', () => {
  assert.equal(machine(STRAY, { throws: true }).start(), 'failed');
  assert.equal(machine(STRAY, { grants: false }).start(), 'failed');
  assert.equal(machine(USUAL).start({ userDataDir: path.join(os.tmpdir(), 'not', 'there') }), 'failed');
});

test('macOS, Linux and a run from source are not touched', () => {
  for (const over of [{ platform: 'darwin' }, { platform: 'linux' }, { packaged: false }]) {
    const m = machine(STRAY);
    assert.equal(m.start(over), 'not_needed');
    m.ready(over);
    assert.deepEqual([m.calls.length, fs.readdirSync(m.profile).length], [0, 0]);
  }
});

test('main.ts: only the app that got the lock, before ready; the note once Electron is ready', () => {
  const main = readSource('electron/main.ts');
  const at = (s) => { const i = main.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at('const gotSingleInstanceLock =') < at('repairInstallDirAccess({'));
  assert.ok(at('repairInstallDirAccess({') < at('await app.whenReady()'));
  assert.ok(at('await app.whenReady()') < at('noteStartedFrom(installDirInput())'));
});
