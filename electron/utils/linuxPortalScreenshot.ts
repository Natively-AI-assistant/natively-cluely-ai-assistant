/**
 * Linux only: screenshots through xdg-desktop-portal (org.freedesktop.portal.Screenshot).
 *
 * On GNOME Wayland the shell tools do not work (gnome-screenshot 50 hangs; X11
 * grabs see only XWayland), and the portal is the supported way. Approach
 * borrowed from PR #327 (portal, not shell tools, on Wayland).
 *
 * The portal answers with a Response signal sent to the caller's own bus
 * connection, so one connection must stay open from the call to the answer
 * (gdbus disconnects at once and the answer is lost; measured on GNOME 50).
 * linuxDbus provides that connection:
 *   1. AddMatch for Request.Response on the request path for our token.
 *   2. Call Screenshot with that handle_token.
 *   3. The Response carries the saved file's URI; we move the file to `out`.
 * interactive=true opens the desktop's own screenshot UI (area/window/screen),
 * which is what "selective screenshot" needs on Wayland. interactive=false asks
 * the user once for permission, then captures silently.
 *
 * Callers: linuxScreenshot.captureLinuxScreenshot, Wayland sessions only.
 */
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { connectSessionBus, type DbusConnection, type Message } from './linuxDbus';

const PORTAL = 'org.freedesktop.portal.Desktop';
const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const REQUEST_IFACE = 'org.freedesktop.portal.Request';

/** Pure: the object path the portal will use for this caller and token. */
export function portalRequestPath(uniqueName: string, token: string): string {
  return `${PORTAL_PATH}/request/${uniqueName.replace(/^:/, '').replace(/\./g, '_')}/${token}`;
}

/** Pure: Screenshot options. */
export function portalScreenshotOptions(token: string, interactive: boolean) {
  return {
    handle_token: { sig: 's', value: token },
    interactive: { sig: 'b', value: interactive },
    modal: { sig: 'b', value: false },
  };
}

export class PortalCancelledError extends Error {
  constructor() {
    super('Screenshot cancelled');
    this.name = 'PortalCancelledError';
  }
}

export interface PortalDeps {
  connect?: () => Promise<DbusConnection>;
  /** Moves the portal's file to `out`. */
  move?: (from: string, to: string) => void;
  timeoutMs?: number;
  token?: string;
}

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

/** Takes a screenshot through the portal into `out`. Rejects on cancel/failure. */
export async function capturePortalScreenshot(out: string, interactive: boolean, deps: PortalDeps = {}): Promise<void> {
  const move = deps.move ?? defaultMove;
  // A user picking an area needs time; the first silent capture waits on the
  // permission dialog.
  const timeoutMs = deps.timeoutMs ?? 120_000;
  const token = deps.token ?? `natively_${randomBytes(6).toString('hex')}`;
  const conn = await (deps.connect ?? (() => connectSessionBus()))();
  let timer: NodeJS.Timeout | undefined;
  let unsubscribe: (() => void) | undefined;
  try {
    const requestPath = portalRequestPath(conn.uniqueName, token);
    const answer = new Promise<{ code: number; results: Record<string, unknown> }>((resolve, reject) => {
      unsubscribe = conn.onSignal((m: Message) => {
        if (m.interface !== REQUEST_IFACE || m.member !== 'Response' || m.path !== requestPath) return;
        resolve({ code: Number(m.body[0]), results: (m.body[1] ?? {}) as Record<string, unknown> });
      });
      timer = setTimeout(() => reject(new Error('portal screenshot timed out')), timeoutMs);
    });
    // Subscribe before calling, so a fast answer cannot slip past.
    await conn.call({
      destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'AddMatch',
      signature: 's', body: [`type='signal',interface='${REQUEST_IFACE}',member='Response',path='${requestPath}'`],
    });
    await conn.call({
      destination: PORTAL, path: PORTAL_PATH, interface: 'org.freedesktop.portal.Screenshot', member: 'Screenshot',
      signature: 'sa{sv}', body: ['', portalScreenshotOptions(token, interactive)],
    });
    const { code, results } = await answer;
    if (code === 1) throw new PortalCancelledError();
    const uri = typeof results.uri === 'string' ? results.uri : '';
    if (code !== 0 || !uri) throw new Error(`portal screenshot failed (code ${code})`);
    move(fileURLToPath(uri), out);
  } finally {
    if (timer) clearTimeout(timer);
    unsubscribe?.();
    conn.close();
  }
}
