/**
 * Windows: an install folder the sandbox may not read (2026-12-28).
 *
 * Every page and the graphics process run in Chromium's sandbox. Windows
 * refuses that sandbox a file whose permissions name an AppContainer package
 * (S-1-15-2-...) and neither ALL APPLICATION PACKAGES nor ALL RESTRICTED
 * APPLICATION PACKAGES. Other software leaves such an entry on %LOCALAPPDATA%,
 * and a per-user install inherits it. Electron 43 looks for this before its
 * first sandboxed process and ends the app when it finds it, with a line in
 * the log only: the user opens Natively and nothing happens. One 3.3.3 install
 * had it four times in a row; whoever never gets past it is not in the numbers.
 *
 * Electron leaves the repair to the app (electron/electron#54382,
 * shell/browser/win/install_dir_access.cc) and runs the app's main script
 * before it looks (electron_browser_main_parts.cc: PostEarlyInitialization,
 * then PreCreateThreads). So the entry Electron asks for is added here: read
 * and run for ALL APPLICATION PACKAGES, which Program Files has by default.
 *
 * Looking takes a run of icacls, so it is skipped after a start from the same
 * folder and version that got past Electron's check, as long as the file has
 * not changed since: Windows moves its change time with its permissions, also
 * for an entry it inherits. Without that a folder that was fine yesterday cost
 * the user one start that opened nothing. The note is also taken away at every
 * start and written again once Electron is ready: a start that ended in
 * between is looked into by the next one.
 *
 * Windows only. macOS has no such permissions, and a run from source uses the
 * Electron of node_modules.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const STARTED_FROM_FILE = 'started-from.json';

/** Two or more numbers behind S-1-15-2: one package. S-1-15-2-1 and S-1-15-2-2 are the two groups. */
const ONE_PACKAGE = /^S-1-15-2-\d+(?:-\d+)+$/;
const ALL_PACKAGES = new Set(['AC', 'S-1-15-2-1', 'S-1-15-2-2']);
/** FILE_GENERIC_READ, and the SDDL words that contain it. */
const FILE_READ = 0x120089;
const READ_WORDS = /^(?:FA|FR|GA|GR)/;

/** What Electron's check answers for a file with these permissions (SDDL, as icacls /save writes them). */
export function sandboxCannotRead(sddl: string): boolean {
  let onePackage = false;
  for (const [, type, rights, sid] of sddl.matchAll(/\((\w+);[^;()]*;([^;()]*);[^;()]*;[^;()]*;([^;()]+)[^()]*\)/g)) {
    if (ONE_PACKAGE.test(sid)) onePackage = true;
    if (type !== 'A' || !ALL_PACKAGES.has(sid)) continue;
    if (READ_WORDS.test(rights) || (Number(rights) & FILE_READ) === FILE_READ) return false;
  }
  return onePackage;
}

export interface InstallDirInput {
  platform: NodeJS.Platform;
  packaged: boolean;
  /** The folder of Natively.exe. */
  installDir: string;
  userDataDir: string;
  version: string;
  /** When icudtl.dat, or its permissions, last changed; tests pass their own. */
  changedAt?: () => number;
}

export interface RepairInput extends InstallDirInput {
  log?: (line: string) => void;
  /** icacls; tests pass their own. */
  run?: (args: string[]) => void;
}

export type InstallDirOutcome = 'not_needed' | 'started_before' | 'fine' | 'repaired' | 'failed';

function icacls(args: string[]): void {
  const exe = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe');
  execFileSync(exe, args, { windowsHide: true, timeout: 20_000, stdio: 'ignore' });
}

const concerns = (i: InstallDirInput): boolean => i.platform === 'win32' && i.packaged;
const changeTime = (i: InstallDirInput): number => fs.statSync(path.join(i.installDir, 'icudtl.dat')).ctimeMs;
/** What a good start leaves behind. Throws when the change time cannot be read: no note then, and none believed. */
const noteOf = (i: InstallDirInput): string => JSON.stringify({ dir: i.installDir, version: i.version, changed: i.changedAt?.() ?? changeTime(i) });
const noteOrNone = (i: InstallDirInput): string => { try { return noteOf(i); } catch { return ''; } };

/** Before Electron's own check, so before app ready. Never throws. */
export function repairInstallDirAccess(input: RepairInput): InstallDirOutcome {
  if (!concerns(input)) return 'not_needed';
  const run = input.run ?? icacls;
  const note = path.join(input.userDataDir, STARTED_FROM_FILE);
  const saved = path.join(input.userDataDir, `install-access.${process.pid}.tmp`);
  try {
    let before = '';
    try { before = fs.readFileSync(note, 'utf8'); } catch { /* the first start, or the last one ended early */ }
    if (before) fs.rmSync(note, { force: true });
    if (before && before === noteOrNone(input)) return 'started_before';

    const refused = (): boolean => {
      run([path.win32.join(input.installDir, 'icudtl.dat'), '/save', saved, '/q']);
      return sandboxCannotRead(fs.readFileSync(saved, 'utf16le'));
    };
    if (!refused()) return 'fine';
    run([input.installDir, '/grant', '*S-1-15-2-1:(OI)(CI)(RX)', '/q']);
    const outcome = refused() ? 'failed' : 'repaired';
    input.log?.(`[InstallDir] Windows does not let the sandbox read the install folder: ${outcome}`);
    return outcome;
  } catch (err) {
    input.log?.(`[InstallDir] permissions not checked: ${(err as Error)?.message ?? err}`);
    return 'failed';
  } finally {
    try { fs.rmSync(saved, { force: true }); } catch { /* best-effort */ }
  }
}

/** Electron is ready, so its check let this folder pass. Never throws. */
export function noteStartedFrom(input: InstallDirInput): void {
  if (!concerns(input)) return;
  try { fs.writeFileSync(path.join(input.userDataDir, STARTED_FROM_FILE), noteOf(input)); } catch { /* looked at again next time */ }
}
