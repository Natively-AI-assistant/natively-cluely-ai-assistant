// Minimal X11 protocol client (Linux only) — just enough to set one CARDINAL
// property on one of our own windows: _GTK_FRAME_EXTENTS on the overlay, so
// GNOME measures the visible panel rather than the transparent gutters.
//
// Scope is deliberately tiny: connect (DISPLAY + XAUTHORITY, MIT-MAGIC-COOKIE-1
// or no auth), InternAtom, ChangeProperty (format 32, Replace) and a
// GetInputFocus round trip so an X error on the ChangeProperty is reported.
// Little-endian ('l') byte order throughout. No windows, events or grabs.

import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

export interface XDisplay {
  host: string;
  display: number;
  screen: number;
}

/** ":0", ":1.0", "unix:0" → local display; "host:0" → TCP (unsupported here, returns null). */
export function parseDisplay(value: string | undefined | null): XDisplay | null {
  if (!value) return null;
  const m = /^([^:]*):(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!m) return null;
  const host = m[1];
  if (host !== '' && host !== 'unix') return null; // remote displays are out of scope
  return { host, display: Number(m[2]), screen: m[3] ? Number(m[3]) : 0 };
}

export interface XauthEntry {
  family: number;
  address: string;
  number: string;
  name: string;
  data: Buffer;
}

/** Parse an Xauthority file (big-endian length-prefixed records). Truncated tails are ignored. */
export function parseXauthority(buf: Buffer): XauthEntry[] {
  const out: XauthEntry[] = [];
  let o = 0;
  const field = (): Buffer | null => {
    if (o + 2 > buf.length) return null;
    const len = buf.readUInt16BE(o);
    if (o + 2 + len > buf.length) return null;
    const v = buf.subarray(o + 2, o + 2 + len);
    o += 2 + len;
    return v;
  };
  while (o + 2 <= buf.length) {
    const family = buf.readUInt16BE(o);
    o += 2;
    const address = field();
    const number = field();
    const name = field();
    const data = field();
    if (!address || !number || !name || !data) break;
    out.push({ family, address: address.toString('latin1'), number: number.toString('latin1'), name: name.toString('latin1'), data: Buffer.from(data) });
  }
  return out;
}

const FAMILY_LOCAL = 256;
const FAMILY_WILD = 65535;
const COOKIE = 'MIT-MAGIC-COOKIE-1';

/** The cookie for a local display: matching (or empty) display number, local host or wildcard. */
export function pickXauth(entries: XauthEntry[], display: number, hostname: string): XauthEntry | null {
  const num = String(display);
  return (
    entries.find(
      (e) =>
        e.name === COOKIE &&
        (e.number === num || e.number === '') &&
        (e.family === FAMILY_WILD || (e.family === FAMILY_LOCAL && e.address === hostname)),
    ) ?? null
  );
}

const pad4 = (n: number): number => (4 - (n % 4)) % 4;

/** Connection setup request: byte order 'l', protocol 11.0, optional auth. */
export function encodeSetup(authName = '', authData: Buffer = Buffer.alloc(0)): Buffer {
  const name = Buffer.from(authName, 'latin1');
  const b = Buffer.alloc(12 + name.length + pad4(name.length) + authData.length + pad4(authData.length));
  b.writeUInt8(0x6c, 0);
  b.writeUInt16LE(11, 2);
  b.writeUInt16LE(0, 4);
  b.writeUInt16LE(name.length, 6);
  b.writeUInt16LE(authData.length, 8);
  name.copy(b, 12);
  authData.copy(b, 12 + name.length + pad4(name.length));
  return b;
}

export function encodeInternAtom(atomName: string, onlyIfExists = false): Buffer {
  const name = Buffer.from(atomName, 'latin1');
  const len = 8 + name.length + pad4(name.length);
  const b = Buffer.alloc(len);
  b.writeUInt8(16, 0);
  b.writeUInt8(onlyIfExists ? 1 : 0, 1);
  b.writeUInt16LE(len / 4, 2);
  b.writeUInt16LE(name.length, 4);
  name.copy(b, 8);
  return b;
}

/** ChangeProperty, mode Replace, format 32. */
export function encodeChangeProperty32(window: number, property: number, type: number, values: number[]): Buffer {
  const b = Buffer.alloc(24 + 4 * values.length);
  b.writeUInt8(18, 0);
  b.writeUInt8(0, 1); // Replace
  b.writeUInt16LE(6 + values.length, 2);
  b.writeUInt32LE(window >>> 0, 4);
  b.writeUInt32LE(property >>> 0, 8);
  b.writeUInt32LE(type >>> 0, 12);
  b.writeUInt8(32, 16);
  b.writeUInt32LE(values.length, 20);
  values.forEach((v, i) => b.writeUInt32LE(Math.max(0, Math.round(v)) >>> 0, 24 + 4 * i));
  return b;
}

export function encodeGetInputFocus(): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt8(43, 0);
  b.writeUInt16LE(1, 2);
  return b;
}

export const XA_CARDINAL = 6;

/**
 * SendEvent of a format-32 ClientMessage to `destination` (the root window),
 * with SubstructureRedirect|SubstructureNotify: how an EWMH client asks the
 * window manager to change a mapped window's state (_NET_WM_STATE etc.).
 */
export function encodeSendClientMessage32(destination: number, window: number, messageType: number, data: number[]): Buffer {
  const b = Buffer.alloc(44);
  b.writeUInt8(25, 0); // SendEvent
  b.writeUInt8(0, 1); // propagate: false
  b.writeUInt16LE(11, 2);
  b.writeUInt32LE(destination >>> 0, 4);
  b.writeUInt32LE(((1 << 20) | (1 << 19)) >>> 0, 8); // SubstructureRedirect | SubstructureNotify
  // The 32-byte event: ClientMessage (33), format 32.
  b.writeUInt8(33, 12);
  b.writeUInt8(32, 13);
  b.writeUInt32LE(window >>> 0, 16);
  b.writeUInt32LE(messageType >>> 0, 20);
  for (let i = 0; i < 5; i++) b.writeUInt32LE((data[i] ?? 0) >>> 0, 24 + 4 * i);
  return b;
}

/** The first screen's root window from a successful setup reply (0 if unreadable). */
export function rootFromSetupReply(reply: Buffer): number {
  if (reply.length < 40) return 0;
  const vendorLen = reply.readUInt16LE(24);
  const formats = reply.readUInt8(29);
  const screen = 40 + vendorLen + ((4 - (vendorLen % 4)) % 4) + 8 * formats;
  return reply.length >= screen + 4 ? reply.readUInt32LE(screen) : 0;
}

export class X11Error extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
    this.name = 'X11Error';
  }
}

export interface X11Connection {
  internAtom(name: string): Promise<number>;
  setCardinal32(window: number, property: number, values: number[]): Promise<void>;
  /** Format-32 ClientMessage about `window` to the root window (EWMH requests). */
  sendRootClientMessage32(window: number, messageType: number, data: number[]): Promise<void>;
  /** The first screen's root window (0 if the setup reply did not carry one). */
  readonly root: number;
  close(): void;
  readonly closed: boolean;
}

export interface ConnectOptions {
  display?: string;
  xauthority?: string;
  hostname?: string;
  timeoutMs?: number;
  /** Test seam: open the socket. */
  connect?: (socketPath: string) => net.Socket;
  /** Test seam: read the Xauthority file. */
  readFile?: (p: string) => Buffer;
}

function socketCandidates(d: XDisplay): string[] {
  const p = `/tmp/.X11-unix/X${d.display}`;
  // Abstract-namespace socket first is what libxcb does on Linux; the
  // filesystem socket is the fallback (and what a sandbox usually exposes).
  return [`\0${p}`, p];
}

export async function connectX11(opts: ConnectOptions = {}): Promise<X11Connection> {
  const d = parseDisplay(opts.display ?? process.env.DISPLAY);
  if (!d) throw new X11Error(`unsupported DISPLAY ${JSON.stringify(opts.display ?? process.env.DISPLAY ?? '')}`);
  const authFile = opts.xauthority ?? process.env.XAUTHORITY ?? path.join(os.homedir(), '.Xauthority');
  let cookie: XauthEntry | null = null;
  try {
    cookie = pickXauth(parseXauthority((opts.readFile ?? fs.readFileSync)(authFile)), d.display, opts.hostname ?? os.hostname());
  } catch {
    cookie = null; // no file: try without auth (local user access)
  }
  const timeoutMs = opts.timeoutMs ?? 2000;
  const open = opts.connect ?? ((p: string) => net.createConnection({ path: p }));

  let lastErr: unknown = null;
  for (const sockPath of socketCandidates(d)) {
    try {
      return await handshake(open(sockPath), cookie, timeoutMs);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new X11Error(String(lastErr));
}

interface Pending {
  seq: number;
  resolve: (reply: Buffer) => void;
  reject: (err: Error) => void;
}

function handshake(sock: net.Socket, cookie: XauthEntry | null, timeoutMs: number): Promise<X11Connection> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let setupDone = false;
    let seq = 0;
    let closed = false;
    let root = 0;
    const pending: Pending[] = [];
    const errorsBySeq = new Map<number, X11Error>();

    const fail = (err: Error) => {
      closed = true;
      for (const p of pending.splice(0)) p.reject(err);
      sock.destroy();
    };
    const timer = setTimeout(() => {
      if (!setupDone) {
        fail(new X11Error('X11 connection setup timed out'));
        reject(new X11Error('X11 connection setup timed out'));
      }
    }, timeoutMs);

    sock.on('error', (err) => {
      clearTimeout(timer);
      fail(err);
      if (!setupDone) reject(err);
    });
    sock.on('close', () => {
      closed = true;
      for (const p of pending.splice(0)) p.reject(new X11Error('X11 connection closed'));
    });
    sock.on('connect', () => sock.write(cookie ? encodeSetup(cookie.name, cookie.data) : encodeSetup()));
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (!setupDone) {
        if (buf.length < 8) return;
        const total = 8 + 4 * buf.readUInt16LE(6);
        if (buf.length < total) return;
        const status = buf.readUInt8(0);
        const reason = status === 0 ? buf.subarray(8, 8 + buf.readUInt8(1)).toString('latin1') : '';
        if (status === 1) root = rootFromSetupReply(buf.subarray(0, total));
        buf = buf.subarray(total);
        clearTimeout(timer);
        if (status !== 1) {
          const err = new X11Error(`X11 connection refused${reason ? `: ${reason}` : ''} (status ${status})`);
          fail(err);
          reject(err);
          return;
        }
        setupDone = true;
        resolve(conn);
      }
      // Replies, errors and events, 32 bytes each plus a reply's extra length.
      while (buf.length >= 32) {
        const kind = buf.readUInt8(0);
        const total = kind === 1 ? 32 + 4 * buf.readUInt32LE(4) : 32;
        if (buf.length < total) return;
        const pkt = buf.subarray(0, total);
        buf = buf.subarray(total);
        const s = pkt.readUInt16LE(2);
        if (kind === 0) {
          const err = new X11Error(`X11 error ${pkt.readUInt8(1)} on request ${s}`, pkt.readUInt8(1));
          const i = pending.findIndex((p) => p.seq === s);
          if (i >= 0) pending.splice(i, 1)[0].reject(err);
          else errorsBySeq.set(s, err);
        } else if (kind === 1) {
          const i = pending.findIndex((p) => p.seq === s);
          if (i >= 0) pending.splice(i, 1)[0].resolve(pkt);
        }
        // kind >= 2: events — none selected; ignore.
      }
    });

    const request = (bytes: Buffer, wantReply: boolean): { seq: number; reply?: Promise<Buffer> } => {
      if (closed) throw new X11Error('X11 connection closed');
      seq = (seq + 1) & 0xffff;
      const mySeq = seq;
      let reply: Promise<Buffer> | undefined;
      if (wantReply) {
        reply = new Promise<Buffer>((res, rej) => pending.push({ seq: mySeq, resolve: res, reject: rej }));
      }
      sock.write(bytes);
      return { seq: mySeq, reply };
    };

    // Round trip: any error for request `s` arrives before this reply.
    const checked = async (s: number) => {
      await request(encodeGetInputFocus(), true).reply!;
      const err = errorsBySeq.get(s);
      errorsBySeq.delete(s);
      if (err) throw err;
    };

    const conn: X11Connection = {
      get closed() {
        return closed;
      },
      async internAtom(name: string) {
        const r = await request(encodeInternAtom(name), true).reply!;
        return r.readUInt32LE(8);
      },
      get root() {
        return root;
      },
      async setCardinal32(window: number, property: number, values: number[]) {
        await checked(request(encodeChangeProperty32(window, property, XA_CARDINAL, values), false).seq);
      },
      async sendRootClientMessage32(window: number, messageType: number, data: number[]) {
        if (!root) throw new X11Error('X11 root window unknown');
        await checked(request(encodeSendClientMessage32(root, window, messageType, data), false).seq);
      },
      close() {
        closed = true;
        sock.end();
      },
    };
  });
}
