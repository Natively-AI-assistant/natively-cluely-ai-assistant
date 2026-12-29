// Crash dumps, read on the user's machine (2026-12-22).
//
// Electron's crash reporter (crashpad) writes a minidump when any of the app's
// processes crashes. The dump holds the crashed process's stacks and some of
// its memory, which can hold anything the app had in hand: transcript text,
// an answer, a key. PRIVACY.md promises diagnostics never carry that, so the
// dump itself never leaves the machine. This module reads it there and keeps
// only what says WHERE the crash was: the kind of exception, which program
// file and at what offset, the call chain as file+offset pairs, the process
// type, the crashing thread's name and a few annotations from a fixed list.
// That summary is what crashReports.ts sends; the dump stays on disk for a
// customer who chooses to send it.
//
// Format: Microsoft's minidump (MINIDUMP_HEADER, stream directory, streams),
// as crashpad writes it on macOS and Windows, plus crashpad's own info stream
// (annotations). Frames: macOS keeps frame pointers (arm64 x29, x86-64 rbp),
// so the chain is walked; Windows x64 code does not, so its stack is scanned
// for addresses inside loaded modules (marked method 'scan': some of those
// are stale values, not callers). Frame 0 (the faulting instruction) is exact
// either way.
//
// Pure: a Buffer in, a plain object out. No fs, no electron. Never throws.

const MDMP = 0x504d444d

const STREAM = Object.freeze({
  THREAD_LIST: 3,
  MODULE_LIST: 4,
  MEMORY_LIST: 5,
  EXCEPTION: 6,
  SYSTEM_INFO: 7,
  MISC_INFO: 15,
  THREAD_NAMES: 24,
  CRASHPAD_INFO: 0x43500001,
})

const CPU = Object.freeze({ X86: 0, ARM: 5, AMD64: 9, ARM64: 12, ARM64_BREAKPAD: 0x8003 })
const OS = Object.freeze({ WIN32_NT: 2, MACOS: 0x8101 })

/** Windows exception codes worth a name; anything else is reported as its hex code. */
export const WINDOWS_EXCEPTIONS = Object.freeze({
  0xc0000005: 'EXCEPTION_ACCESS_VIOLATION',
  0xc0000006: 'EXCEPTION_IN_PAGE_ERROR',
  0xc000001d: 'EXCEPTION_ILLEGAL_INSTRUCTION',
  0xc0000025: 'EXCEPTION_NONCONTINUABLE_EXCEPTION',
  0xc0000094: 'EXCEPTION_INT_DIVIDE_BY_ZERO',
  0xc0000096: 'EXCEPTION_PRIV_INSTRUCTION',
  0xc00000fd: 'EXCEPTION_STACK_OVERFLOW',
  0xc0000374: 'STATUS_HEAP_CORRUPTION',
  0xc0000409: 'STATUS_STACK_BUFFER_OVERRUN',
  0xc0000602: 'STATUS_FAIL_FAST_EXCEPTION',
  0xc000041d: 'STATUS_FATAL_USER_CALLBACK_EXCEPTION',
  0x80000003: 'EXCEPTION_BREAKPOINT',
  0x80000004: 'EXCEPTION_SINGLE_STEP',
  0xe06d7363: 'CPP_EXCEPTION',
  0x40000015: 'STATUS_FATAL_APP_EXIT',
  0xc0000017: 'STATUS_NO_MEMORY',
  0xc0000142: 'STATUS_DLL_INIT_FAILED',
  0xc0000135: 'STATUS_DLL_NOT_FOUND',
  0xc0000139: 'STATUS_ENTRYPOINT_NOT_FOUND',
})

/**
 * What Crashpad writes as the exception when Chromium asks for a dump and goes
 * on (DumpWithoutCrashing): nothing crashed. 'CPsx' on macOS, on Windows its own number.
 */
export const DUMP_WITHOUT_CRASH = 'dump_without_crash'
const SIMULATED_MACOS = 0x43507378
const SIMULATED_WINDOWS = 0x0517a7ed

/** Mach exception types (macOS). */
export const MACH_EXCEPTIONS = Object.freeze({
  1: 'EXC_BAD_ACCESS',
  2: 'EXC_BAD_INSTRUCTION',
  3: 'EXC_ARITHMETIC',
  4: 'EXC_EMULATION',
  5: 'EXC_SOFTWARE',
  6: 'EXC_BREAKPOINT',
  7: 'EXC_SYSCALL',
  8: 'EXC_MACH_SYSCALL',
  9: 'EXC_RPC_ALERT',
  10: 'EXC_CRASH',
  11: 'EXC_RESOURCE',
  12: 'EXC_GUARD',
  13: 'EXC_CORPSE_NOTIFY',
})

const SIGNALS = Object.freeze({ 4: 'SIGILL', 5: 'SIGTRAP', 6: 'SIGABRT', 7: 'SIGEMT', 8: 'SIGFPE', 9: 'SIGKILL', 10: 'SIGBUS', 11: 'SIGSEGV', 12: 'SIGSYS', 13: 'SIGPIPE', 15: 'SIGTERM' })
const KERN = Object.freeze({ 1: 'KERN_INVALID_ADDRESS', 2: 'KERN_PROTECTION_FAILURE', 0x32: 'KERN_CODESIGN_ERROR' })

/** Chromium's process types, as the app reports them. */
const PROCESS_TYPES = Object.freeze({
  browser: 'browser',
  renderer: 'renderer',
  'gpu-process': 'gpu',
  utility: 'utility',
  'crashpad-handler': 'crashpad',
  zygote: 'other',
  'ppapi': 'other',
})

/**
 * Annotations that may leave the machine, by key. Everything else crashpad
 * and Chromium record stays (page addresses, command-line switches, GPU
 * strings): only these, and only matching their pattern.
 */
export const ANNOTATION_ALLOW = Object.freeze({
  ptype: /^[a-z-]{1,24}$/,
  _version: /^[0-9A-Za-z.+-]{1,32}$/,
  'utility-sub-type': /^[A-Za-z0-9_.:-]{1,80}$/,
  natively_meeting: /^(yes|no)$/,
  natively_models: /^[a-z0-9_,.-]{0,120}$/,
  // 2026-12-26: which models (our catalogue's ids) and the names of the last events (eventTrail.ts).
  natively_model_ids: /^[A-Za-z0-9_,./*-]{0,400}$/,
  natively_events: /^[a-z0-9_,]{0,600}$/,
  natively_phase: /^[a-z0-9_-]{1,40}$/,
  natively_window: /^[a-z0-9_-]{1,40}$/,
  natively_capture: /^[a-z0-9_,-]{0,60}$/,
  natively_rss_mb: /^[0-9]{1,6}$/,
})

const MAX_FRAMES = 16
const MAX_SCAN_WORDS = 4096 // 32 KB of a 64-bit stack
const MAX_MODULES = 2048
const MAX_STR = 1024

function u64(buf, off) {
  try { return buf.readBigUInt64LE(off) } catch { return null }
}

function u32(buf, off) {
  return off >= 0 && off + 4 <= buf.length ? buf.readUInt32LE(off) : null
}

function u16(buf, off) {
  return off >= 0 && off + 2 <= buf.length ? buf.readUInt16LE(off) : null
}

function utf16String(buf, rva) {
  const len = u32(buf, rva)
  if (len === null || len > MAX_STR * 2 || rva + 4 + len > buf.length) return ''
  return buf.toString('utf16le', rva + 4, rva + 4 + len)
}

function utf8String(buf, rva) {
  const len = u32(buf, rva)
  if (len === null || len > MAX_STR * 16 || rva + 4 + len > buf.length) return ''
  return buf.toString('utf8', rva + 4, rva + 4 + len)
}

/** The file name only: never the folder (which names the user on both systems). */
export function moduleBasename(name) {
  const s = String(name || '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return (i >= 0 ? s.slice(i + 1) : s).slice(0, 80)
}

function streamsOf(buf) {
  const n = u32(buf, 8)
  const dir = u32(buf, 12)
  const out = new Map()
  if (n === null || dir === null || n > 256) return out
  for (let i = 0; i < n; i++) {
    const o = dir + i * 12
    const type = u32(buf, o)
    const size = u32(buf, o + 4)
    const rva = u32(buf, o + 8)
    if (type === null || size === null || rva === null) break
    if (rva + size > buf.length) continue
    if (!out.has(type)) out.set(type, { size, rva })
  }
  return out
}

function readSystemInfo(buf, s) {
  if (!s) return { cpu: null, os: null }
  // MINIDUMP_SYSTEM_INFO: ProcessorArchitecture @0, PlatformId @20.
  return { cpu: u16(buf, s.rva), os: u32(buf, s.rva + 20) }
}

function readModules(buf, s) {
  if (!s) return []
  const n = Math.min(u32(buf, s.rva) ?? 0, MAX_MODULES)
  const mods = []
  for (let i = 0; i < n; i++) {
    const o = s.rva + 4 + i * 108
    const base = u64(buf, o)
    const size = u32(buf, o + 8)
    const nameRva = u32(buf, o + 20)
    if (base === null || size === null || nameRva === null) break
    mods.push({ base, end: base + BigInt(size), name: moduleBasename(utf16String(buf, nameRva)) })
  }
  mods.sort((a, b) => (a.base < b.base ? -1 : a.base > b.base ? 1 : 0))
  return mods
}

function moduleAt(mods, addr) {
  let lo = 0
  let hi = mods.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const m = mods[mid]
    if (addr < m.base) hi = mid - 1
    else if (addr >= m.end) lo = mid + 1
    else return m
  }
  return null
}

function readThreads(buf, s) {
  if (!s) return []
  const n = Math.min(u32(buf, s.rva) ?? 0, 4096)
  const threads = []
  for (let i = 0; i < n; i++) {
    const o = s.rva + 4 + i * 48
    const id = u32(buf, o)
    const stackStart = u64(buf, o + 24)
    const stackSize = u32(buf, o + 32)
    const stackRva = u32(buf, o + 36)
    const ctxSize = u32(buf, o + 40)
    const ctxRva = u32(buf, o + 44)
    if (id === null || stackStart === null) break
    threads.push({ id, stackStart, stackSize, stackRva, ctxSize, ctxRva })
  }
  return threads
}

function readThreadNames(buf, s) {
  const names = new Map()
  if (!s) return names
  const n = Math.min(u32(buf, s.rva) ?? 0, 4096)
  for (let i = 0; i < n; i++) {
    const o = s.rva + 4 + i * 12
    const id = u32(buf, o)
    const rva = u64(buf, o + 4)
    if (id === null || rva === null || rva > BigInt(buf.length)) break
    names.set(id, utf16String(buf, Number(rva)))
  }
  return names
}

function readException(buf, s) {
  if (!s) return null
  const o = s.rva
  const threadId = u32(buf, o)
  const code = u32(buf, o + 8)
  const flags = u32(buf, o + 12)
  const address = u64(buf, o + 24)
  const nParams = u32(buf, o + 32)
  const params = []
  for (let i = 0; i < Math.min(nParams ?? 0, 15); i++) params.push(u64(buf, o + 40 + i * 8))
  const ctxSize = u32(buf, o + 160)
  const ctxRva = u32(buf, o + 164)
  return { threadId, code, flags, address, params, ctxSize, ctxRva }
}

function readMiscInfo(buf, s) {
  if (!s) return null
  const flags = u32(buf, s.rva + 4)
  const created = u32(buf, s.rva + 12)
  return flags !== null && (flags & 0x2) && created ? created : null
}

function readAnnotations(buf, s) {
  const out = {}
  if (!s) return out
  const o = s.rva
  const put = (k, v) => { if (typeof k === 'string' && k && !(k in out)) out[k] = v }
  const dict = (rva, size) => {
    if (!size) return
    const c = Math.min(u32(buf, rva) ?? 0, 512)
    for (let i = 0; i < c; i++) {
      const e = rva + 4 + i * 8
      const k = u32(buf, e)
      const v = u32(buf, e + 4)
      if (k === null || v === null) return
      put(utf8String(buf, k), utf8String(buf, v))
    }
  }
  dict(u32(buf, o + 40) ?? 0, u32(buf, o + 36) ?? 0)
  const mlSize = u32(buf, o + 44) ?? 0
  const mlRva = u32(buf, o + 48) ?? 0
  if (mlSize) {
    const c = Math.min(u32(buf, mlRva) ?? 0, 256)
    for (let i = 0; i < c; i++) {
      const loc = u32(buf, mlRva + 4 + i * 12 + 8)
      if (loc === null) break
      dict(u32(buf, loc + 16) ?? 0, u32(buf, loc + 12) ?? 0)
      const objSize = u32(buf, loc + 20) ?? 0
      const objRva = u32(buf, loc + 24) ?? 0
      if (!objSize) continue
      const k = Math.min(u32(buf, objRva) ?? 0, 1024)
      for (let j = 0; j < k; j++) {
        const a = objRva + 4 + j * 12
        const nameRva = u32(buf, a)
        const type = u16(buf, a + 4)
        const valRva = u32(buf, a + 8)
        if (nameRva === null || valRva === null) break
        if (type !== 1) continue // strings only
        const len = u32(buf, valRva)
        if (len === null || len > 4096 || valRva + 4 + len > buf.length) continue
        put(utf8String(buf, nameRva), buf.toString('utf8', valRva + 4, valRva + 4 + len))
      }
    }
  }
  return out
}

/** Reads a 64-bit word at a virtual address from the thread's stack copy. */
function stackReader(buf, thread) {
  const start = thread.stackStart
  const size = BigInt(thread.stackSize || 0)
  return {
    contains: (addr) => addr >= start && addr + 8n <= start + size,
    read: (addr) => {
      if (addr < start || addr + 8n > start + size) return null
      return u64(buf, thread.stackRva + Number(addr - start))
    },
  }
}

function contextRegs(buf, cpu, rva, size) {
  if (cpu === CPU.ARM64 || cpu === CPU.ARM64_BREAKPAD) {
    if (size < 272) return null
    return { pc: u64(buf, rva + 264), sp: u64(buf, rva + 256), fp: u64(buf, rva + 240), lr: u64(buf, rva + 248) }
  }
  if (cpu === CPU.AMD64) {
    if (size < 256) return null
    return { pc: u64(buf, rva + 248), sp: u64(buf, rva + 152), fp: u64(buf, rva + 160), lr: null }
  }
  return null
}

const JIT = Object.freeze({ module: '<jit>', offset: null })

const frameOf = (mods, addr) => {
  const m = moduleAt(mods, addr)
  return m ? { module: m.name, offset: addr - m.base } : null
}

/**
 * Frame records: [fp] = the caller's fp, [fp+8] = the return address. A run of
 * return addresses outside every module (JavaScript compiled by V8, which
 * keeps frame records too) becomes one '<jit>' entry and the walk goes on.
 */
const MAX_JIT_RUN = 64

function walkFramePointers(mods, stack, regs, mask) {
  const frames = []
  let fp = regs.fp
  const seen = new Set()
  let jitRun = 0
  if (regs.lr) {
    // A leaf that has not saved its frame record yet: lr is its caller. Kept
    // only when the walk's first caller is not the same address.
    const viaRecord = fp && stack.contains(fp) ? stack.read(fp + 8n) : null
    const lr = regs.lr & mask
    if (lr && (viaRecord === null || (viaRecord & mask) !== lr)) {
      const f = frameOf(mods, lr)
      if (f) frames.push(f)
    }
  }
  while (frames.length < MAX_FRAMES && fp && stack.contains(fp) && !seen.has(fp)) {
    seen.add(fp)
    const ret = stack.read(fp + 8n)
    const next = stack.read(fp)
    if (ret === null) break
    const pc = ret & mask
    if (!pc) break
    const f = frameOf(mods, pc)
    if (f) {
      frames.push(f)
      jitRun = 0
    } else {
      if (++jitRun > MAX_JIT_RUN) break
      if (jitRun === 1) frames.push(JIT)
    }
    if (next === null || next <= fp) break
    fp = next
  }
  return frames
}

/** Windows x64: values on the stack that point into a loaded module. */
function scanStack(mods, stack, regs) {
  const frames = []
  let addr = regs.sp
  if (!addr || !stack.contains(addr)) return frames
  for (let i = 0; i < MAX_SCAN_WORDS && frames.length < MAX_FRAMES; i++, addr += 8n) {
    const v = stack.read(addr)
    if (v === null) break
    if (v < 0x10000n) continue
    const f = frameOf(mods, v)
    if (f) frames.push(f)
  }
  return frames
}

const hex = (n) => `0x${BigInt(n).toString(16)}`

function describeException(os, ex) {
  if (!ex || (os === OS.MACOS && ex.code === SIMULATED_MACOS) || (os === OS.WIN32_NT && ex.code === SIMULATED_WINDOWS)) {
    return { exception: DUMP_WITHOUT_CRASH, detail: null, near_null: null }
  }
  if (os === OS.WIN32_NT) {
    const name = WINDOWS_EXCEPTIONS[ex.code] || `code_${hex(ex.code)}`
    let detail = null
    let nearNull = null
    if (ex.code === 0xc0000005 || ex.code === 0xc0000006) {
      const kind = ex.params[0]
      detail = kind === 0n ? 'read' : kind === 1n ? 'write' : kind === 8n ? 'exec' : null
      if (ex.params[1] !== undefined && ex.params[1] !== null) nearNull = ex.params[1] < 0x10000n
    } else if (ex.code === 0xc0000409 && ex.params[0] !== undefined && ex.params[0] !== null) {
      detail = `fast_fail_${Number(ex.params[0])}` // FAST_FAIL_* code
    }
    return { exception: name, detail, near_null: nearNull }
  }
  if (os === OS.MACOS) {
    let type = ex.code
    let detail = null
    if (type === 10) {
      // EXC_CRASH: the signal (and original type) are packed into code[0].
      const sig = (ex.flags >>> 24) & 0xff
      const orig = (ex.flags >>> 20) & 0xf
      if (SIGNALS[sig]) detail = SIGNALS[sig]
      if (orig && MACH_EXCEPTIONS[orig]) type = orig
    } else if (type === 1) {
      detail = KERN[ex.flags] || null
    }
    const name = MACH_EXCEPTIONS[type] || `exc_${type}`
    const nearNull = type === 1 && ex.address !== null ? ex.address < 0x10000n : null
    return { exception: name, detail, near_null: nearNull }
  }
  return { exception: `code_${hex(ex.code ?? 0)}`, detail: null, near_null: null }
}

/**
 * The content-free summary of one dump, or null when it is not a minidump.
 * `frames` are "file+0xoffset", nearest first, frame 0 excluded (it is
 * `module`+`offset`).
 */
export function summarizeMinidump(buf) {
  try {
    if (!Buffer.isBuffer(buf) || buf.length < 32 || u32(buf, 0) !== MDMP) return null
    const streams = streamsOf(buf)
    const { cpu, os } = readSystemInfo(buf, streams.get(STREAM.SYSTEM_INFO))
    const mods = readModules(buf, streams.get(STREAM.MODULE_LIST))
    const threads = readThreads(buf, streams.get(STREAM.THREAD_LIST))
    const names = readThreadNames(buf, streams.get(STREAM.THREAD_NAMES))
    const ex = readException(buf, streams.get(STREAM.EXCEPTION))
    const annotations = readAnnotations(buf, streams.get(STREAM.CRASHPAD_INFO))
    const crashedAt = u32(buf, 20)
    const created = readMiscInfo(buf, streams.get(STREAM.MISC_INFO))

    const out = {
      process: PROCESS_TYPES[annotations.ptype] || (annotations.ptype ? 'other' : 'unknown'),
      os: os === OS.MACOS ? 'darwin' : os === OS.WIN32_NT ? 'win32' : 'other',
      cpu: cpu === CPU.ARM64 || cpu === CPU.ARM64_BREAKPAD ? 'arm64' : cpu === CPU.AMD64 ? 'x64' : cpu === CPU.X86 ? 'ia32' : 'other',
      ...describeException(os, ex),
      module: null,
      offset: null,
      frames: [],
      frame_method: null,
      thread: null,
      crashed_at: crashedAt ? new Date(crashedAt * 1000).toISOString() : null,
      process_age_sec: crashedAt && created && crashedAt >= created ? crashedAt - created : null,
      annotations: {},
    }
    for (const [k, re] of Object.entries(ANNOTATION_ALLOW)) {
      const v = annotations[k]
      if (typeof v === 'string' && re.test(v)) out.annotations[k] = v
    }

    const thread = ex ? threads.find((t) => t.id === ex.threadId) : null
    if (thread) {
      const name = names.get(thread.id)
      if (name) out.thread = name.replace(/[^\x20-\x7e]/g, '').slice(0, 40) || null
    }
    const ctxRva = ex?.ctxRva || thread?.ctxRva
    const ctxSize = ex?.ctxRva ? ex.ctxSize : thread?.ctxSize
    const regs = ctxRva ? contextRegs(buf, cpu, ctxRva, ctxSize ?? 0) : null
    if (regs && regs.pc !== null) {
      // arm64e return addresses carry pointer-authentication bits above the
      // 47-bit user address space.
      const mask = cpu === CPU.AMD64 ? 0xffffffffffffffffn : (1n << 47n) - 1n
      const f0 = frameOf(mods, regs.pc & mask)
      if (f0) { out.module = f0.module; out.offset = hex(f0.offset) }
      if (thread && thread.stackRva) {
        const stack = stackReader(buf, thread)
        const useScan = os === OS.WIN32_NT && cpu === CPU.AMD64
        const frames = useScan ? scanStack(mods, stack, regs) : walkFramePointers(mods, stack, regs, mask)
        // A trailing '<jit>' says nothing a caller can use.
        while (frames.length && frames[frames.length - 1] === JIT) frames.pop()
        out.frames = frames.map((f) => (f === JIT ? '<jit>' : `${f.module}+${hex(f.offset)}`))
        out.frame_method = useScan ? 'scan' : 'fp'
      }
    }
    return out
  } catch {
    return null
  }
}
