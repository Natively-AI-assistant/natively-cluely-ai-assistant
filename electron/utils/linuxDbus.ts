/**
 * Linux only: a minimal D-Bus session-bus client, just enough for
 * xdg-desktop-portal requests (method calls, signal matches, replies).
 *
 * Why not gdbus/dbus-send: a portal sends its Response signal to the CALLER's
 * connection, and those CLIs disconnect as soon as the call returns, so the
 * answer is dropped (measured on GNOME 50: the screenshot was saved, the reply
 * never arrived). Why not a package: the only maintained Node D-Bus library
 * pulls a large, partly unmaintained dependency tree into a production app.
 *
 * Little-endian wire format, SASL EXTERNAL auth, no unix-fd passing. Types:
 * y b n q i u x t d s o g v a ( ) { }. Callers: linuxPortalScreenshot.
 */
import net from 'node:net';
import os from 'node:os';

// ── Marshalling ────────────────────────────────────────────────────────────

/** A value tagged with its D-Bus signature, for variants. */
export interface Variant {
  sig: string;
  value: unknown;
}

const ALIGN: Record<string, number> = {
  y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, v: 1, a: 4, '(': 8, '{': 8,
};

/** Splits a signature into its complete types: "sa{sv}" → ["s", "a{sv}"]. */
export function splitSignature(sig: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < sig.length) {
    const end = completeTypeEnd(sig, i);
    out.push(sig.slice(i, end));
    i = end;
  }
  return out;
}

function completeTypeEnd(sig: string, i: number): number {
  const c = sig[i];
  if (c === 'a') return completeTypeEnd(sig, i + 1);
  if (c === '(' || c === '{') {
    const close = c === '(' ? ')' : '}';
    let depth = 0;
    for (let j = i; j < sig.length; j++) {
      if (sig[j] === c) depth++;
      else if (sig[j] === close && --depth === 0) return j + 1;
    }
    throw new Error(`unbalanced signature: ${sig}`);
  }
  if (!(c in ALIGN)) throw new Error(`unsupported D-Bus type '${c}' in ${sig}`);
  return i + 1;
}

class Writer {
  private chunks: number[] = [];
  /** Offset of this buffer's first byte within the message (alignment base). */
  constructor(private readonly base = 0) {}
  get length() { return this.chunks.length; }
  pad(n: number) { while ((this.base + this.chunks.length) % n) this.chunks.push(0); }
  bytes(b: ArrayLike<number>) { for (let i = 0; i < b.length; i++) this.chunks.push(b[i]); }
  u8(v: number) { this.chunks.push(v & 0xff); }
  fixed(size: number, write: (b: Buffer) => void) {
    this.pad(size);
    const b = Buffer.alloc(size);
    write(b);
    this.bytes(b);
  }
  u32(v: number) { this.fixed(4, (b) => b.writeUInt32LE(v >>> 0)); }
  setU32(at: number, v: number) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0);
    for (let i = 0; i < 4; i++) this.chunks[at + i] = b[i];
  }
  toBuffer() { return Buffer.from(this.chunks); }

  write(sig: string, value: any): void {
    const c = sig[0];
    switch (c) {
      case 'y': return this.u8(Number(value));
      case 'b': return this.u32(value ? 1 : 0);
      case 'n': return this.fixed(2, (b) => b.writeInt16LE(Number(value)));
      case 'q': return this.fixed(2, (b) => b.writeUInt16LE(Number(value)));
      case 'i': return this.fixed(4, (b) => b.writeInt32LE(Number(value)));
      case 'u': return this.u32(Number(value));
      case 'x': return this.fixed(8, (b) => b.writeBigInt64LE(BigInt(value)));
      case 't': return this.fixed(8, (b) => b.writeBigUInt64LE(BigInt(value)));
      case 'd': return this.fixed(8, (b) => b.writeDoubleLE(Number(value)));
      case 's':
      case 'o': {
        const s = Buffer.from(String(value), 'utf8');
        this.u32(s.length);
        this.bytes(s);
        return this.u8(0);
      }
      case 'g': {
        const s = Buffer.from(String(value), 'utf8');
        this.u8(s.length);
        this.bytes(s);
        return this.u8(0);
      }
      case 'v': {
        const v = value as Variant;
        this.write('g', v.sig);
        return this.write(v.sig, v.value);
      }
      case '(': {
        this.pad(8);
        const inner = splitSignature(sig.slice(1, -1));
        inner.forEach((t, k) => this.write(t, (value as unknown[])[k]));
        return;
      }
      case 'a': {
        const elem = sig.slice(1);
        this.u32(0);
        const lenAt = this.length - 4;
        this.pad(ALIGN[elem[0]]);
        const start = this.length;
        if (elem[0] === '{') {
          const [kt, vt] = splitSignature(elem.slice(1, -1));
          const entries = value instanceof Map ? [...value.entries()] : Object.entries(value ?? {});
          for (const [k, v] of entries) {
            this.pad(8);
            this.write(kt, k);
            this.write(vt, v);
          }
        } else {
          for (const v of value as unknown[]) this.write(elem, v);
        }
        this.setU32(lenAt, this.length - start);
        return;
      }
      default:
        throw new Error(`cannot write D-Bus type ${sig}`);
    }
  }
}

class Reader {
  constructor(private readonly buf: Buffer, public pos = 0) {}
  align(n: number) { while (this.pos % n) this.pos++; }
  read(sig: string): any {
    const c = sig[0];
    const b = this.buf;
    switch (c) {
      case 'y': return b.readUInt8(this.pos++);
      case 'b': this.align(4); return b.readUInt32LE((this.pos += 4) - 4) !== 0;
      case 'n': this.align(2); return b.readInt16LE((this.pos += 2) - 2);
      case 'q': this.align(2); return b.readUInt16LE((this.pos += 2) - 2);
      case 'i': this.align(4); return b.readInt32LE((this.pos += 4) - 4);
      case 'u': this.align(4); return b.readUInt32LE((this.pos += 4) - 4);
      case 'x': this.align(8); return b.readBigInt64LE((this.pos += 8) - 8);
      case 't': this.align(8); return b.readBigUInt64LE((this.pos += 8) - 8);
      case 'd': this.align(8); return b.readDoubleLE((this.pos += 8) - 8);
      case 's':
      case 'o': {
        const len = this.read('u') as number;
        const s = b.toString('utf8', this.pos, this.pos + len);
        this.pos += len + 1;
        return s;
      }
      case 'g': {
        const len = b.readUInt8(this.pos++);
        const s = b.toString('utf8', this.pos, this.pos + len);
        this.pos += len + 1;
        return s;
      }
      case 'v': {
        const vs = this.read('g') as string;
        return this.read(vs);
      }
      case '(': {
        this.align(8);
        return splitSignature(sig.slice(1, -1)).map((t) => this.read(t));
      }
      case 'a': {
        const elem = sig.slice(1);
        const len = this.read('u') as number;
        this.align(ALIGN[elem[0]]);
        const end = this.pos + len;
        if (elem[0] === '{') {
          const [kt, vt] = splitSignature(elem.slice(1, -1));
          const out: Record<string, unknown> = {};
          while (this.pos < end) {
            this.align(8);
            const k = this.read(kt);
            out[String(k)] = this.read(vt);
          }
          return out;
        }
        const out: unknown[] = [];
        while (this.pos < end) out.push(this.read(elem));
        return out;
      }
      default:
        throw new Error(`cannot read D-Bus type ${sig}`);
    }
  }
}

/** Pure: marshals values for a signature (alignment from message offset `base`). */
export function marshal(sig: string, values: unknown[], base = 0): Buffer {
  const w = new Writer(base);
  splitSignature(sig).forEach((t, k) => w.write(t, values[k]));
  return w.toBuffer();
}

/** Pure: unmarshals a body for a signature. Variants come back as their plain value. */
export function unmarshal(sig: string, buf: Buffer, base = 0): unknown[] {
  // Alignment is relative to the message start; the body starts 8-aligned.
  const padded = Buffer.concat([Buffer.alloc(base), buf]);
  const r = new Reader(padded, base);
  return splitSignature(sig).map((t) => r.read(t));
}

// ── Messages ───────────────────────────────────────────────────────────────

export const enum MsgType { MethodCall = 1, MethodReturn = 2, Error = 3, Signal = 4 }

export interface Message {
  type: MsgType;
  serial: number;
  path?: string;
  interface?: string;
  member?: string;
  errorName?: string;
  replySerial?: number;
  destination?: string;
  sender?: string;
  signature?: string;
  body: unknown[];
}

const FIELD = { path: 1, interface: 2, member: 3, errorName: 4, replySerial: 5, destination: 6, sender: 7, signature: 8 } as const;
const FIELD_SIG: Record<number, string> = { 1: 'o', 2: 's', 3: 's', 4: 's', 5: 'u', 6: 's', 7: 's', 8: 'g' };

/** Pure: encodes a message. */
export function encodeMessage(m: Omit<Message, 'body'> & { body?: unknown[] }): Buffer {
  const sig = m.signature ?? '';
  const body = sig ? marshal(sig, m.body ?? [], 0) : Buffer.alloc(0);
  const fields: Array<[number, Variant]> = [];
  for (const [name, code] of Object.entries(FIELD)) {
    const v = (m as any)[name];
    if (v === undefined || (name === 'signature' && !sig)) continue;
    fields.push([code, { sig: FIELD_SIG[code], value: v }]);
  }
  const w = new Writer(0);
  w.u8('l'.charCodeAt(0));
  w.u8(m.type);
  w.u8(0); // flags
  w.u8(1); // protocol version
  w.u32(body.length);
  w.u32(m.serial);
  w.write('a(yv)', fields);
  w.pad(8);
  return Buffer.concat([w.toBuffer(), body]);
}

/** Pure: total length of the first message in `buf`, or null if incomplete. */
export function messageLength(buf: Buffer): number | null {
  if (buf.length < 16) return null;
  if (buf[0] !== 'l'.charCodeAt(0)) throw new Error('big-endian D-Bus messages are not supported');
  const bodyLen = buf.readUInt32LE(4);
  const fieldsLen = buf.readUInt32LE(12);
  const headerEnd = 16 + fieldsLen;
  const total = headerEnd + ((8 - (headerEnd % 8)) % 8) + bodyLen;
  return buf.length >= total ? total : null;
}

/** Pure: decodes one complete message. */
export function decodeMessage(buf: Buffer): Message {
  const r = new Reader(buf, 12);
  const fields = r.read('a(yv)') as Array<[number, unknown]>;
  r.align(8);
  const m: Message = { type: buf[1] as MsgType, serial: buf.readUInt32LE(8), body: [] };
  const names = Object.fromEntries(Object.entries(FIELD).map(([k, v]) => [v, k]));
  for (const [code, value] of fields) if (names[code]) (m as any)[names[code]] = value;
  if (m.signature) m.body = unmarshal(m.signature, buf.subarray(r.pos), r.pos % 8);
  return m;
}

// ── Connection ─────────────────────────────────────────────────────────────

/** Pure: socket path for a session-bus address (unix:path= or unix:abstract=). */
export function sessionBusSocket(address: string | undefined, uid: number): string {
  const addr = address || `unix:path=/run/user/${uid}/bus`;
  for (const part of addr.split(';')) {
    if (!part.startsWith('unix:')) continue;
    const kv = Object.fromEntries(part.slice(5).split(',').map((p) => {
      const i = p.indexOf('=');
      return [p.slice(0, i), decodeURIComponent(p.slice(i + 1))];
    }));
    if (kv.path) return kv.path;
    if (kv.abstract) return `\0${kv.abstract}`;
  }
  throw new Error(`no usable unix socket in D-Bus address: ${addr}`);
}

export interface DbusConnection {
  uniqueName: string;
  call(opts: { destination: string; path: string; interface: string; member: string; signature?: string; body?: unknown[] }): Promise<unknown[]>;
  /** Calls `onSignal` for every signal; returns an unsubscribe. AddMatch is the caller's job. */
  onSignal(fn: (m: Message) => void): () => void;
  close(): void;
}

/** Opens a session-bus connection and says Hello. */
export function connectSessionBus(
  address = process.env.DBUS_SESSION_BUS_ADDRESS,
  uid = typeof process.getuid === 'function' ? process.getuid() : os.userInfo().uid,
): Promise<DbusConnection> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(sessionBusSocket(address, uid));
    let authed = false;
    let pending = Buffer.alloc(0);
    let serial = 0;
    const replies = new Map<number, { resolve: (b: unknown[]) => void; reject: (e: Error) => void }>();
    const listeners = new Set<(m: Message) => void>();
    let closed = false;

    const fail = (e: Error) => {
      if (closed) return;
      closed = true;
      for (const r of replies.values()) r.reject(e);
      replies.clear();
      sock.destroy();
      reject(e);
    };

    const conn: DbusConnection = {
      uniqueName: '',
      call(opts) {
        if (closed) return Promise.reject(new Error('D-Bus connection closed'));
        const s = ++serial;
        const msg = encodeMessage({ type: MsgType.MethodCall, serial: s, ...opts });
        return new Promise((res, rej) => {
          replies.set(s, { resolve: res, reject: rej });
          sock.write(msg);
        });
      },
      onSignal(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      close() {
        if (closed) return;
        closed = true;
        for (const r of replies.values()) r.reject(new Error('D-Bus connection closed'));
        replies.clear();
        sock.end();
      },
    };

    const onMessage = (m: Message) => {
      if ((m.type === MsgType.MethodReturn || m.type === MsgType.Error) && m.replySerial !== undefined) {
        const r = replies.get(m.replySerial);
        if (!r) return;
        replies.delete(m.replySerial);
        if (m.type === MsgType.Error) r.reject(new Error(`${m.errorName}: ${String(m.body[0] ?? '')}`));
        else r.resolve(m.body);
      } else if (m.type === MsgType.Signal) {
        for (const fn of listeners) fn(m);
      }
    };

    sock.on('error', fail);
    sock.on('close', () => fail(new Error('D-Bus socket closed')));
    sock.on('connect', () => {
      const hexUid = Buffer.from(String(uid)).toString('hex');
      sock.write(Buffer.concat([Buffer.from([0]), Buffer.from(`AUTH EXTERNAL ${hexUid}\r\n`)]));
    });
    sock.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      if (!authed) {
        const nl = pending.indexOf('\r\n');
        if (nl < 0) return;
        const line = pending.subarray(0, nl).toString();
        pending = pending.subarray(nl + 2);
        if (!line.startsWith('OK ')) return fail(new Error(`D-Bus auth refused: ${line}`));
        authed = true;
        sock.write('BEGIN\r\n');
        conn
          .call({ destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'Hello' })
          .then(([name]) => {
            conn.uniqueName = String(name);
            resolve(conn);
          }, fail);
      }
      try {
        let len: number | null;
        while ((len = messageLength(pending)) !== null) {
          const one = pending.subarray(0, len);
          pending = pending.subarray(len);
          onMessage(decodeMessage(one));
        }
      } catch (e) {
        fail(e as Error);
      }
    });
  });
}
