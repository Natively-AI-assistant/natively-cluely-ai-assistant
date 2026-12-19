// Sets _GTK_FRAME_EXTENTS on the overlay window (Linux X11/XWayland only).
// See src/lib/linuxFrameExtentsPolicy.mjs for why. Never blocks, never throws:
// every X11 call is async and on the first failure we log once and stop
// trying (the overlay then keeps the gutter gap at the left/right edges).

import { connectX11, type X11Connection, type ConnectOptions } from './linuxX11';
import { sameExtents, wantsLinuxFrameExtents } from '../../src/lib/linuxFrameExtentsPolicy.mjs';

export interface FrameExtentsSetter {
  /** Set the extents on `xid`. `force` re-sends even if unchanged (after a show). */
  apply(xid: number, extents: [number, number, number, number], force?: boolean): void;
  dispose(): void;
}

export interface FrameExtentsDeps {
  connect?: (opts?: ConnectOptions) => Promise<X11Connection>;
  log?: (msg: string) => void;
  /** Coalescing window for bursts (the width spring streams every frame). */
  throttleMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: any) => void;
  now?: () => number;
}

/** Returns null unless Linux with X11 windows; macOS/Windows/native Wayland get nothing. */
export function createFrameExtentsSetter(
  platform: string,
  backend: 'x11' | 'wayland' | null,
  deps: FrameExtentsDeps = {},
): FrameExtentsSetter | null {
  if (!wantsLinuxFrameExtents(platform, backend)) return null;
  const connect = deps.connect ?? connectX11;
  const log = deps.log ?? ((m: string) => console.warn(m));
  const throttleMs = deps.throttleMs ?? 50;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t));
  const now = deps.now ?? (() => Date.now());
  let lastSentAt = -Infinity;

  let failed = false;
  let disposed = false;
  let connP: Promise<{ conn: X11Connection; atom: number }> | null = null;
  let applied: { xid: number; extents: number[] } | null = null;
  let wanted: { xid: number; extents: [number, number, number, number]; force: boolean } | null = null;
  let timer: unknown = null;
  let inFlight = false;

  const giveUp = (err: unknown) => {
    if (failed) return;
    failed = true;
    log(`[LinuxFrameExtents] Could not set _GTK_FRAME_EXTENTS; the overlay keeps its edge gap: ${err instanceof Error ? err.message : String(err)}`);
    connP?.then(({ conn }) => conn.close()).catch(() => {});
    connP = null;
  };

  const connection = () => {
    if (!connP || failed) {
      connP = connect().then(async (conn) => ({ conn, atom: await conn.internAtom('_GTK_FRAME_EXTENTS') }));
    }
    return connP;
  };

  const flush = async () => {
    timer = null;
    if (failed || disposed || inFlight || !wanted) return;
    const job = wanted;
    wanted = null;
    if (!job.force && applied && applied.xid === job.xid && sameExtents(applied.extents, job.extents)) return;
    inFlight = true;
    lastSentAt = now();
    try {
      const { conn, atom } = await connection();
      if (conn.closed) {
        connP = null; // reconnect next time
        throw new Error('X11 connection closed');
      }
      await conn.setCardinal32(job.xid, atom, job.extents);
      applied = { xid: job.xid, extents: job.extents.slice() };
    } catch (err) {
      giveUp(err);
    } finally {
      inFlight = false;
      if (wanted && !failed && !disposed) timer = setTimer(() => void flush(), throttleMs);
    }
  };

  return {
    apply(xid, extents, force = false) {
      if (failed || disposed || !Number.isInteger(xid) || xid <= 0) return;
      wanted = { xid, extents, force: force || !!wanted?.force };
      if (timer === null && !inFlight) {
        // A change after a quiet spell goes out at once; a burst (the width
        // spring streams every frame) is coalesced to one send per throttleMs.
        timer = setTimer(() => void flush(), Math.max(0, lastSentAt + throttleMs - now()));
      }
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimer(timer);
      connP?.then(({ conn }) => conn.close()).catch(() => {});
      connP = null;
    },
  };
}

/** The X window id from Electron's native handle (Linux: an XID in a Buffer). */
export function xidFromNativeHandle(handle: Buffer | null | undefined): number {
  if (!handle || handle.length < 4) return 0;
  return handle.length >= 8 ? Number(handle.readBigUInt64LE(0) & 0xffffffffn) : handle.readUInt32LE(0);
}
