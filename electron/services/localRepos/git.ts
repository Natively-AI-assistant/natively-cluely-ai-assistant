// electron/services/localRepos/git.ts
//
// Runs the Git already installed on this computer, read-only and offline.
//
// The folder is the user's, but its content may not be: a cloned repository can
// carry configuration that starts programs. So Git is always started by its full
// path from a neutral folder, with a short list of environment variables, no
// network protocol, no file-system monitor and no converters.

import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Where Git can be, most direct first. The platform is a parameter so tests cover both. */
export function gitCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform === 'win32') {
    const w = path.win32;
    // Windows env names are case-insensitive; a ProcessEnv copy is not.
    const get = (name: string) => env[Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase()) ?? ''];
    const local = get('LOCALAPPDATA');
    const homes = [get('ProgramW6432'), get('ProgramFiles'), get('ProgramFiles(x86)'), local && w.join(local, 'Programs')]
      .filter((dir): dir is string => Boolean(dir)).map((dir) => w.join(dir, 'Git'));
    return [...new Set([
      // cmd\git.exe only starts one of the other two, which would leave the real process running when it is stopped.
      ...homes.flatMap((dir) => ['mingw64', 'clangarm64'].map((kind) => w.join(dir, kind, 'bin', 'git.exe'))),
      ...homes.map((dir) => w.join(dir, 'cmd', 'git.exe')),
      ...(get('Path') ?? '').split(';').map((dir) => dir.replace(/^"|"$/g, '')).filter((dir) => w.isAbsolute(dir))
        .map((dir) => w.join(dir, 'git.exe')),
    ])];
  }
  const fromPath = (env.PATH ?? '').split(':').filter((dir) => path.posix.isAbsolute(dir));
  if (platform !== 'darwin') return fromPath.map((dir) => path.posix.join(dir, 'git'));
  return [...new Set([
    // An app opened from Finder gets a PATH without Homebrew.
    '/opt/homebrew/bin/git',
    '/usr/local/bin/git',
    '/opt/local/bin/git',
    '/Library/Developer/CommandLineTools/usr/bin/git',
    '/var/db/xcode_select_link/usr/bin/git',
    '/Applications/Xcode.app/Contents/Developer/usr/bin/git',
    // /usr/bin/git is a stub: without Apple's tools it opens an installer window instead of running.
    ...fromPath.filter((dir) => path.posix.normalize(`${dir}/`) !== '/usr/bin/').map((dir) => path.posix.join(dir, 'git')),
  ])];
}

const isFile = (file: string): boolean => { try { return fs.statSync(file).isFile(); } catch { return false; } };

/** Links and Windows short names resolved, so two spellings of one folder compare equal. */
export const realPath = (folder: string): string => { try { return fs.realpathSync.native(folder); } catch { return folder; } };

let working: string | null = null;

/** The full path of a Git that runs, or null. One can be there and not start: a Mac set up from an Intel one keeps its
 *  /usr/local/bin/git, ahead of the Git that came with this Mac. */
export async function findGit(candidates: readonly string[] = gitCandidates()): Promise<string | null> {
  if (working && candidates.includes(working) && isFile(working)) return working;
  for (const git of candidates.filter(isFile)) {
    const { code } = await runGit(git, os.tmpdir(), ['--version'], { signal: AbortSignal.timeout(5000), maxBytes: 1000 });
    if (code === 0) return (working = git);
  }
  return null;
}

const KEPT_ENV = /^(?:home|userprofile|homedrive|homepath|systemroot|windir|tmpdir|temp|tmp|xdg_config_home)$/i;

/** HOME stays, so a folder the user marked as safe for Git is still safe here. */
export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(env).filter(([name]) => KEPT_ENV.test(name))),
    GIT_ALLOW_PROTOCOL: 'none', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C',
  };
}

const SAFE_CONFIG = ['core.fsmonitor=false', 'core.longpaths=true', 'submodule.recurse=false', 'grep.threads=2']
  .flatMap((setting) => ['-c', setting]);

export function stop(child: ChildProcess, platform: NodeJS.Platform = process.platform, start: typeof spawn = spawn): void {
  const kill = () => { try { child.kill('SIGKILL'); } catch { /* already gone */ } };
  if (platform !== 'win32' || !child.pid) { kill(); return; }
  // Ending a process on Windows leaves the ones it started running, and taskkill finds those through the one that
  // started them. Without a listener a taskkill that cannot be started would end the app.
  start('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    .on('error', kill).on('close', kill).unref();
}

export interface GitResult {
  /** The exit code; null when Git was stopped here or never started. */
  code: number | null;
  out: Buffer;
  /** The start of what Git complained about. Never shown or logged as is: it can name files. */
  err: string;
  /** Stopped at `maxBytes`: `out` is the beginning of the output. */
  capped: boolean;
}

export function runGit(
  git: string, folder: string, args: readonly string[],
  opts: { signal: AbortSignal; maxBytes: number; input?: string },
): Promise<GitResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let err = '';
    let capped = false;
    let onAbort = () => { /* nothing runs yet */ };
    // The first call decides: what a stopped Git does after that is not waited for.
    const finish = (code: number | null) => {
      opts.signal.removeEventListener('abort', onAbort);
      resolve({ code: opts.signal.aborted ? null : code, out: Buffer.concat(chunks, size), err, capped });
    };
    if (opts.signal.aborted) { finish(null); return; }
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(git, ['--no-pager', ...SAFE_CONFIG, '-C', folder, ...args], {
        cwd: os.tmpdir(), env: gitEnv(), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch { finish(null); return; } // a file that is no program for this computer
    onAbort = () => { stop(child); finish(null); };
    opts.signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      if (capped || opts.signal.aborted) return;
      const room = opts.maxBytes - size;
      chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      size += Math.min(room, chunk.length);
      if (chunk.length > room) { capped = true; stop(child); finish(null); }
    });
    child.stderr.on('data', (chunk: Buffer) => { if (err.length < 2000) err += chunk.toString('utf8'); });
    child.stdin.on('error', () => { /* Git ended before it read everything */ });
    child.on('error', () => finish(null));
    child.on('close', (code) => finish(code));
    child.stdin.end(opts.input ?? '');
  });
}
