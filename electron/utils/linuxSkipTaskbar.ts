// Asks the window manager to keep a window out of the taskbar, the overview
// and Alt+Tab (Linux X11/XWayland only). See src/lib/linuxSkipTaskbarPolicy.mjs.
// Never blocks, never throws: on the first failure it logs once and stops
// trying (the windows then show up in the overview, as before).

import { connectX11, type X11Connection, type ConnectOptions } from './linuxX11';
import { skipTaskbarMessageData, wantsLinuxX11SkipTaskbar } from '../../src/lib/linuxSkipTaskbarPolicy.mjs';

export interface SkipTaskbarHinter {
  /** Send the request for `xid` (idempotent; call after every show). */
  apply(xid: number): void;
  dispose(): void;
}

export interface SkipTaskbarDeps {
  connect?: (opts?: ConnectOptions) => Promise<X11Connection>;
  log?: (msg: string) => void;
}

/** Returns null unless Linux with X11 windows; macOS/Windows/native Wayland get nothing. */
export function createSkipTaskbarHinter(
  platform: string,
  backend: 'x11' | 'wayland' | null,
  deps: SkipTaskbarDeps = {},
): SkipTaskbarHinter | null {
  if (!wantsLinuxX11SkipTaskbar(platform, backend)) return null;
  const connect = deps.connect ?? connectX11;
  const log = deps.log ?? ((m: string) => console.warn(m));

  let failed = false;
  let disposed = false;
  let connP: Promise<{ conn: X11Connection; state: number; data: number[] }> | null = null;
  const queue: number[] = [];
  let running = false;

  const giveUp = (err: unknown) => {
    if (failed) return;
    failed = true;
    queue.length = 0;
    log(`[LinuxSkipTaskbar] Could not keep the overlay out of the overview/Alt+Tab: ${err instanceof Error ? err.message : String(err)}`);
    connP?.then(({ conn }) => conn.close()).catch(() => {});
    connP = null;
  };

  const connection = () => {
    if (!connP) {
      connP = connect().then(async (conn) => {
        const [state, skipTaskbar, skipPager] = await Promise.all([
          conn.internAtom('_NET_WM_STATE'),
          conn.internAtom('_NET_WM_STATE_SKIP_TASKBAR'),
          conn.internAtom('_NET_WM_STATE_SKIP_PAGER'),
        ]);
        return { conn, state, data: skipTaskbarMessageData(skipTaskbar, skipPager) };
      });
    }
    return connP;
  };

  const drain = async () => {
    if (running) return;
    running = true;
    try {
      while (queue.length && !failed && !disposed) {
        const xid = queue.shift()!;
        const { conn, state, data } = await connection();
        if (conn.closed) {
          connP = null;
          throw new Error('X11 connection closed');
        }
        await conn.sendRootClientMessage32(xid, state, data);
      }
    } catch (err) {
      giveUp(err);
    } finally {
      running = false;
    }
  };

  return {
    apply(xid) {
      if (failed || disposed || !Number.isInteger(xid) || xid <= 0) return;
      if (!queue.includes(xid)) queue.push(xid);
      void drain();
    },
    dispose() {
      disposed = true;
      queue.length = 0;
      connP?.then(({ conn }) => conn.close()).catch(() => {});
      connP = null;
    },
  };
}
