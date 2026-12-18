/**
 * Linux only: screenshots through xdg-desktop-portal (org.freedesktop.portal.Screenshot).
 *
 * On GNOME Wayland the shell tools do not work (gnome-screenshot 50 hangs; X11
 * grabs see only XWayland), and the portal is the supported way. Approach
 * borrowed from PR #327 (portal, not shell tools, on Wayland); the transport is
 * different: no D-Bus library ships with the app, so we use the two CLIs every
 * GNOME/KDE desktop has, argv arrays and no shell:
 *   1. dbus-monitor watches for the portal's Request.Response signal.
 *   2. gdbus calls Screenshot with a handle_token unique to this call.
 *   3. The Response for that token carries the saved file's URI; we move the
 *      file to `out`.
 * interactive=true opens the desktop's own screenshot UI (area/window/screen),
 * which is what "selective screenshot" needs on Wayland. interactive=false asks
 * the user once for permission, then captures silently.
 *
 * Callers: linuxScreenshot.captureLinuxScreenshot, Wayland sessions only.
 */
import fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REQUEST_IFACE = 'org.freedesktop.portal.Request';

export interface PortalResponse {
  /** 0 success, 1 cancelled by the user, 2 other failure (portal spec). */
  code: number;
  uri: string | null;
}

/**
 * Pure: reads dbus-monitor text and returns the Response for `token`, once its
 * full message (header, code, results) has arrived. Null until then.
 */
export function parsePortalResponse(text: string, token: string): PortalResponse | null {
  const blocks = text.split(/\n(?=(?:signal|method call|method return|error) )/);
  for (const block of blocks) {
    if (!block.startsWith('signal ')) continue;
    if (!block.includes(`interface=${REQUEST_IFACE}`) || !block.includes('member=Response')) continue;
    const path = /path=(\S+?);/.exec(block)?.[1] ?? '';
    if (!path.endsWith(`/${token}`)) continue;
    const code = /^\s*u?int32 (\d+)/m.exec(block);
    if (!code) return null;
    const n = Number(code[1]);
    if (n !== 0) return { code: n, uri: null };
    const uri = /string "uri"\s*\n?\s*variant\s+string "([^"]*)"/.exec(block)?.[1] ?? null;
    // A success whose results have not been printed yet: wait for more text.
    if (uri === null && !/\]\s*$/.test(block.trimEnd())) return null;
    return { code: 0, uri };
  }
  return null;
}

/** Arguments for the gdbus call. Pure, for tests. */
export function portalScreenshotArgs(token: string, interactive: boolean): string[] {
  return [
    'call', '--session',
    '--dest', 'org.freedesktop.portal.Desktop',
    '--object-path', '/org/freedesktop/portal/desktop',
    '--method', 'org.freedesktop.portal.Screenshot.Screenshot',
    '',
    `{'handle_token': <'${token}'>, 'interactive': <${interactive ? 'true' : 'false'}>, 'modal': <false>}`,
  ];
}

export type Spawn = (cmd: string, args: string[]) => ChildProcess;

export interface PortalDeps {
  spawn?: Spawn;
  /** Moves the portal's file to `out`. */
  move?: (from: string, to: string) => void;
  timeoutMs?: number;
}

const defaultSpawn: Spawn = (cmd, args) => spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });

const defaultMove = (from: string, to: string) => {
  try {
    fs.renameSync(from, to);
  } catch {
    // Different filesystem (Pictures on another mount): copy, then drop the
    // portal's copy so the screenshot does not also pile up in ~/Pictures.
    fs.copyFileSync(from, to);
    try { fs.unlinkSync(from); } catch { /* best effort */ }
  }
};

export class PortalCancelledError extends Error {
  constructor() {
    super('Screenshot cancelled');
    this.name = 'PortalCancelledError';
  }
}

/** Takes a screenshot through the portal into `out`. Rejects on cancel/failure. */
export function capturePortalScreenshot(out: string, interactive: boolean, deps: PortalDeps = {}): Promise<void> {
  const run = deps.spawn ?? defaultSpawn;
  const move = deps.move ?? defaultMove;
  // A user picking an area needs time; a permitted silent capture is instant,
  // but the first one waits on the permission dialog.
  const timeoutMs = deps.timeoutMs ?? 120_000;
  const token = `natively_${randomBytes(6).toString('hex')}`;

  return new Promise<void>((resolve, reject) => {
    let monitor: ChildProcess | null = null;
    let settled = false;
    let text = '';
    let called = false;
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { monitor?.kill(); } catch { /* already gone */ }
      if (err) reject(err); else resolve();
    };
    const timer = setTimeout(() => finish(new Error('portal screenshot timed out')), timeoutMs);

    const callPortal = () => {
      if (called) return;
      called = true;
      const call = run('gdbus', portalScreenshotArgs(token, interactive));
      let err = '';
      call.stderr?.on('data', (d) => { err += String(d); });
      call.on('error', (e) => finish(e));
      call.on('close', (code) => {
        if (code !== 0) finish(new Error(`gdbus Screenshot failed (${code}): ${err.trim()}`));
      });
    };

    monitor = run('dbus-monitor', ['--session', `type='signal',interface='${REQUEST_IFACE}',member='Response'`]);
    monitor.on('error', (e) => finish(e));
    monitor.on('close', (code) => {
      if (!settled) finish(new Error(`dbus-monitor exited (${code}) before the portal answered`));
    });
    monitor.stdout?.on('data', (d) => {
      text += String(d);
      // dbus-monitor's first output is its own NameAcquired/monitor signal:
      // from then on it is listening, so the Response cannot be missed.
      callPortal();
      const res = parsePortalResponse(text, token);
      if (!res) return;
      if (res.code === 1) return finish(new PortalCancelledError());
      if (res.code !== 0 || !res.uri) return finish(new Error(`portal screenshot failed (code ${res.code})`));
      try {
        move(fileURLToPath(res.uri), out);
        finish(null);
      } catch (e) {
        finish(e as Error);
      }
    });
    // Older dbus-monitor builds print nothing until a match: call anyway after
    // a short grace period (the Response needs user action or a portal round
    // trip, which takes longer than this).
    setTimeout(callPortal, 300);
  });
}
