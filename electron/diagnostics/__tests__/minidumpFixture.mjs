// Test fixture (2026-12-22): minidumps built byte by byte, in the layout
// crashpad writes on macOS and Windows. No real dump is in the repository:
// a real one holds the crashed process's memory.

// ── A small minidump writer ─────────────────────────────────────────────────

export const CPU = { ARM64: 12, AMD64: 9 };
export const OS = { MACOS: 0x8101, WIN32: 2 };

class Dump {
  constructor() {
    this.buf = Buffer.alloc(256 * 1024);
    this.top = 32;
    this.streams = [];
  }
  alloc(size, align = 8) {
    this.top = Math.ceil(this.top / align) * align;
    const at = this.top;
    this.top += size;
    return at;
  }
  utf16(s) {
    const bytes = Buffer.from(s, 'utf16le');
    const at = this.alloc(4 + bytes.length + 2, 4);
    this.buf.writeUInt32LE(bytes.length, at);
    bytes.copy(this.buf, at + 4);
    return at;
  }
  utf8(s) {
    const bytes = Buffer.from(s, 'utf8');
    const at = this.alloc(4 + bytes.length + 1, 4);
    this.buf.writeUInt32LE(bytes.length, at);
    bytes.copy(this.buf, at + 4);
    return at;
  }
  stream(type, size, write) {
    const rva = this.alloc(size, 8);
    write(rva);
    this.streams.push({ type, size, rva });
    return rva;
  }
  finish(timeDateStamp) {
    const dir = this.alloc(this.streams.length * 12, 4);
    this.streams.forEach((s, i) => {
      this.buf.writeUInt32LE(s.type, dir + i * 12);
      this.buf.writeUInt32LE(s.size, dir + i * 12 + 4);
      this.buf.writeUInt32LE(s.rva, dir + i * 12 + 8);
    });
    this.buf.writeUInt32LE(0x504d444d, 0);
    this.buf.writeUInt32LE(0xa793, 4);
    this.buf.writeUInt32LE(this.streams.length, 8);
    this.buf.writeUInt32LE(dir, 12);
    this.buf.writeUInt32LE(timeDateStamp, 20);
    return this.buf.subarray(0, this.top);
  }
}

/**
 * spec: { cpu, os, modules: [{ name, base, size }], thread: { id, name?, stackStart, words: BigInt[] },
 *         regs: { pc, sp, fp, lr? }, exception?: { code, flags, address, params }, created?, crashedAt,
 *         simple?: {k: v}, moduleAnnotations?: {k: v}, objectAnnotations?: {k: v} }
 */
export function buildDump(spec) {
  const d = new Dump();
  d.stream(7, 56, (rva) => {
    d.buf.writeUInt16LE(spec.cpu, rva);
    d.buf.writeUInt32LE(spec.os, rva + 20);
  });
  const names = spec.modules.map((m) => d.utf16(m.name));
  d.stream(4, 4 + spec.modules.length * 108, (rva) => {
    d.buf.writeUInt32LE(spec.modules.length, rva);
    spec.modules.forEach((m, i) => {
      const o = rva + 4 + i * 108;
      d.buf.writeBigUInt64LE(m.base, o);
      d.buf.writeUInt32LE(m.size, o + 8);
      d.buf.writeUInt32LE(names[i], o + 20);
    });
  });
  // The crashing thread's stack and context.
  const t = spec.thread;
  const stackRva = d.alloc(t.words.length * 8, 16);
  t.words.forEach((w, i) => d.buf.writeBigUInt64LE(w, stackRva + i * 8));
  const arm = spec.cpu === CPU.ARM64;
  const ctxSize = arm ? 912 : 1232;
  const ctxRva = d.alloc(ctxSize, 16);
  if (arm) {
    d.buf.writeBigUInt64LE(spec.regs.fp, ctxRva + 240);
    d.buf.writeBigUInt64LE(spec.regs.lr ?? 0n, ctxRva + 248);
    d.buf.writeBigUInt64LE(spec.regs.sp, ctxRva + 256);
    d.buf.writeBigUInt64LE(spec.regs.pc, ctxRva + 264);
  } else {
    d.buf.writeBigUInt64LE(spec.regs.sp, ctxRva + 152);
    d.buf.writeBigUInt64LE(spec.regs.fp ?? 0n, ctxRva + 160);
    d.buf.writeBigUInt64LE(spec.regs.pc, ctxRva + 248);
  }
  d.stream(3, 4 + 48, (rva) => {
    d.buf.writeUInt32LE(1, rva);
    const o = rva + 4;
    d.buf.writeUInt32LE(t.id, o);
    d.buf.writeBigUInt64LE(t.stackStart, o + 24);
    d.buf.writeUInt32LE(t.words.length * 8, o + 32);
    d.buf.writeUInt32LE(stackRva, o + 36);
    d.buf.writeUInt32LE(ctxSize, o + 40);
    d.buf.writeUInt32LE(ctxRva, o + 44);
  });
  if (t.name) {
    const nameRva = d.utf16(t.name);
    d.stream(24, 4 + 12, (rva) => {
      d.buf.writeUInt32LE(1, rva);
      d.buf.writeUInt32LE(t.id, rva + 4);
      d.buf.writeBigUInt64LE(BigInt(nameRva), rva + 8);
    });
  }
  if (spec.exception) {
    const e = spec.exception;
    d.stream(6, 168, (rva) => {
      d.buf.writeUInt32LE(t.id, rva);
      d.buf.writeUInt32LE(e.code, rva + 8);
      d.buf.writeUInt32LE(e.flags ?? 0, rva + 12);
      d.buf.writeBigUInt64LE(e.address ?? 0n, rva + 24);
      const params = e.params ?? [];
      d.buf.writeUInt32LE(params.length, rva + 32);
      params.forEach((p, i) => d.buf.writeBigUInt64LE(p, rva + 40 + i * 8));
      d.buf.writeUInt32LE(ctxSize, rva + 160);
      d.buf.writeUInt32LE(ctxRva, rva + 164);
    });
  }
  if (spec.created) {
    d.stream(15, 24, (rva) => {
      d.buf.writeUInt32LE(24, rva);
      d.buf.writeUInt32LE(0x2, rva + 4);
      d.buf.writeUInt32LE(spec.created, rva + 12);
    });
  }
  // crashpad's info stream: simple annotations, and one module's annotations.
  const dict = (obj) => {
    const entries = Object.entries(obj || {});
    const pairs = entries.map(([k, v]) => [d.utf8(k), d.utf8(v)]);
    const at = d.alloc(4 + entries.length * 8, 4);
    d.buf.writeUInt32LE(entries.length, at);
    pairs.forEach(([k, v], i) => { d.buf.writeUInt32LE(k, at + 4 + i * 8); d.buf.writeUInt32LE(v, at + 8 + i * 8); });
    return { at, size: 4 + entries.length * 8 };
  };
  const simple = dict(spec.simple);
  const modSimple = dict(spec.moduleAnnotations);
  const objs = Object.entries(spec.objectAnnotations || {});
  const objParts = objs.map(([k, v]) => {
    const name = d.utf8(k);
    const bytes = Buffer.from(v, 'utf8');
    const val = d.alloc(4 + bytes.length, 4);
    d.buf.writeUInt32LE(bytes.length, val);
    bytes.copy(d.buf, val + 4);
    return [name, val];
  });
  const objList = d.alloc(4 + objs.length * 12, 4);
  d.buf.writeUInt32LE(objs.length, objList);
  objParts.forEach(([n, v], i) => {
    d.buf.writeUInt32LE(n, objList + 4 + i * 12);
    d.buf.writeUInt16LE(1, objList + 8 + i * 12);
    d.buf.writeUInt32LE(v, objList + 12 + i * 12);
  });
  const modInfo = d.alloc(28, 4);
  d.buf.writeUInt32LE(modSimple.size, modInfo + 12);
  d.buf.writeUInt32LE(modSimple.at, modInfo + 16);
  d.buf.writeUInt32LE(4 + objs.length * 12, modInfo + 20);
  d.buf.writeUInt32LE(objList, modInfo + 24);
  const modList = d.alloc(4 + 12, 4);
  d.buf.writeUInt32LE(1, modList);
  d.buf.writeUInt32LE(0, modList + 4);
  d.buf.writeUInt32LE(28, modList + 8);
  d.buf.writeUInt32LE(modInfo, modList + 12);
  d.stream(0x43500001, 52, (rva) => {
    d.buf.writeUInt32LE(simple.size, rva + 36);
    d.buf.writeUInt32LE(simple.at, rva + 40);
    d.buf.writeUInt32LE(16, rva + 44);
    d.buf.writeUInt32LE(modList, rva + 48);
  });
  return d.finish(spec.crashedAt);
}

export const ELECTRON = { name: '/Applications/Natively.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework', base: 0x100000000n, size: 0x8000000 };
export const AUDIO = { name: '/Users/zoe.muller/Applications/Natively.app/Contents/Resources/app.asar.unpacked/native-module/natively-audio.darwin-arm64.node', base: 0x120000000n, size: 0x400000 };
export const KERNEL = { name: '/usr/lib/system/libsystem_kernel.dylib', base: 0x180000000n, size: 0x40000 };

export function macDump(over = {}) {
  const stackStart = 0x16f000000n;
  const words = new Array(64).fill(0n);
  const at = (i) => stackStart + BigInt(i * 8);
  // fp0 = word 4: [fp0] = fp1 (word 10), [fp0+8] = a return into natively-audio with PAC bits set.
  words[4] = at(10); words[5] = (0x2a5n << 48n) | (AUDIO.base + 0x1a2bn);
  // fp1: a JavaScript frame (outside every module), then fp2.
  words[10] = at(16); words[11] = 0x3000123400n;
  // fp2: another JIT frame (one '<jit>' for the run), then fp3.
  words[16] = at(22); words[17] = 0x3000555500n;
  // fp3: back into Electron, then the end of the chain.
  words[22] = 0n; words[23] = ELECTRON.base + 0x2a3de4n;
  return buildDump({
    cpu: CPU.ARM64, os: OS.MACOS, modules: [KERNEL, AUDIO, ELECTRON],
    thread: { id: 0x103, name: 'CrBrowserMain', stackStart, words },
    regs: { pc: ELECTRON.base + 0x2977228n, sp: at(0), fp: at(4), lr: ELECTRON.base + 0x1f46f68n },
    exception: { code: 1, flags: 1, address: 0x10n },
    created: 1_766_390_000, crashedAt: 1_766_390_042,
    simple: { _productName: 'Natively', _version: '3.3.3', ver: '43.7.7', plat: 'OS X', 'gpu-url-chunk': 'https://example.com/private?q=secret' },
    moduleAnnotations: { ptype: 'browser', pid: '4242', natively_meeting: 'yes', natively_models: 'embed,stt_whisper', natively_phase: 'running', natively_capture: 'system' },
    objectAnnotations: { 'switch-1': '--user-data-dir=/Users/zoe.muller/Library', natively_rss_mb: '812' },
    ...over,
  });
}


export const EXE = { name: 'C:\\Users\\Zoë Müller\\AppData\\Local\\Programs\\Natively\\Natively.exe', base: 0x7ff600000000n, size: 0x9000000 };
export const NODE = { name: 'C:\\Users\\Zoë Müller\\AppData\\Local\\Programs\\Natively\\resources\\app.asar.unpacked\\native-module\\index.win32-x64-msvc.node', base: 0x7ffa10000000n, size: 0x300000 };
export const NTDLL = { name: 'C:\\Windows\\System32\\ntdll.dll', base: 0x7ffb20000000n, size: 0x200000 };

export function winDump(exception, over = {}) {
  const stackStart = 0xd2f000n;
  const words = [
    0x1234n, // not an address
    NODE.base + 0x4c10n,
    0x5n, // too small to be one
    0x7fff00000000n, // between files
    NTDLL.base + 0x9f1an,
    EXE.base + 0x123456n,
  ];
  return buildDump({
    cpu: CPU.AMD64, os: OS.WIN32, modules: [NTDLL, EXE, NODE],
    thread: { id: 7788, name: 'ThreadPoolForegroundWorker', stackStart, words },
    regs: { pc: NODE.base + 0x4b00n, sp: stackStart, fp: 0n },
    exception, crashedAt: 1_766_390_100,
    moduleAnnotations: { ptype: 'browser', natively_meeting: 'no', natively_models: '' },
    ...over,
  });
}

