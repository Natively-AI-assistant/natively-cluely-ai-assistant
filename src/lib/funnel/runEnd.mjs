// src/lib/funnel/runEnd.mjs
//
// How the previous run of the app ended, as the `app_run_ended` funnel event
// says it (added 2026-11-14). Read from the lifecycle marker that run left in
// userData (electron/utils/lifecycleTracker.ts). Pure, so every case can be
// tested with plain values.
//
// Why: meeting_cut_off could not tell a crash from a force quit or a power cut,
// and no crash ever reached the server. This is the server's first look at how
// often the app crashes, on which platform and version.

/** Quit reasons on the marker, by what they mean for the run. */
const HOW_BY_REASON = Object.freeze({
  'user-quit': 'quit',
  'window-close': 'quit',
  'second-instance': 'quit',
  'updater-quit-install': 'update',
  'manual-relaunch': 'update',
  'app-restart': 'restart',
  'os-shutdown': 'os_shutdown',
  'os-signal': 'signal',
  'fatal-main-error': 'crash',
  // Written by builds before 2026-10-31, when a dying renderer, helper or GPU
  // process set the quit reason. The run may have quit normally afterwards;
  // there is no telling, so it reads as the crash it was logged as.
  'renderer-gone': 'crash',
  'child-process-gone': 'crash',
  'gpu-process-crashed': 'crash',
  unknown: 'vanished',
})

// What a fatal exit reports about itself (2026-11-16). 3.2.0's first day had
// 9 Mac runs end in 'crash' with nothing to say why: the marker kept the label
// of the path that killed the app, and nothing left the computer. These are
// fixed lists, so no message, path or name of the user's ever does.

/** The fatal path, from the `source` main.ts gives terminateAfterFatalError. */
const FATAL_SOURCE_BY_LABEL = Object.freeze({
  uncaughtException: 'uncaught_exception',
  'unhandledRejection-loop-giveup': 'rejection_loop',
  'render-process-gone-loop-giveup': 'window_crash_loop',
  'initializeApp-failed': 'startup_failed',
  'native-arch-gate': 'native_arch',
})
export const FATAL_SOURCES = Object.freeze([...Object.values(FATAL_SOURCE_BY_LABEL), 'other'])

/** Error classes worth telling apart, as the catalogue spells them. Node's system errors are plain Error with a code. */
const ERROR_NAME_BY_CLASS = Object.freeze({
  Error: 'error',
  TypeError: 'type_error',
  ReferenceError: 'reference_error',
  RangeError: 'range_error',
  SyntaxError: 'syntax_error',
  URIError: 'uri_error',
  EvalError: 'eval_error',
  AggregateError: 'aggregate_error',
  SqliteError: 'sqlite_error',
  AbortError: 'abort_error',
  SystemError: 'system_error',
})
export const ERROR_NAMES = Object.freeze([...Object.values(ERROR_NAME_BY_CLASS), 'not_an_error', 'other'])

/** Codes that point at a cause: the filesystem, a native module, the database, a pipe. Lower case, as the catalogue spells them. */
export const ERROR_CODES = Object.freeze([
  'enoent', 'eacces', 'eperm', 'enospc', 'emfile', 'enfile', 'ebusy', 'eexist', 'eisdir', 'enotdir', 'eio',
  'erofs', 'enomem', 'eagain', 'epipe', 'econnreset', 'econnrefused', 'etimedout', 'eaddrinuse',
  'err_dlopen_failed', 'module_not_found', 'err_module_not_found', 'err_require_esm', 'err_invalid_arg_type',
  'err_invalid_arg_value', 'err_stream_destroyed', 'err_stream_write_after_end', 'err_ipc_channel_closed',
  'err_socket_closed', 'sqlite_corrupt', 'sqlite_notadb', 'sqlite_busy', 'sqlite_locked', 'sqlite_cantopen',
  'sqlite_full', 'sqlite_ioerr', 'sqlite_readonly', 'sqlite_error', 'sqlite_misuse', 'sqlite_constraint',
  'other',
])

/** 'initializeApp:start' → 'initialize_app_start', 'SIGTERM' → 'sigterm'. */
export function toSnake(label) {
  return String(label)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
}

/** main.ts logStartupPhase(), in order. A test keeps this in step with main.ts. */
export const STARTUP_PHASES = Object.freeze([
  'single_instance_lock', 'initialize_app_start', 'before_app_when_ready', 'after_app_when_ready',
  'telemetry_configure_start', 'telemetry_configure_complete', 'credentials_init_start',
  'credentials_init_complete', 'app_state_get_instance_start', 'app_state_get_instance_complete',
  'create_window_start', 'create_window_complete', 'initialize_app_complete', 'other',
])

/** What the marker last recorded (lifecycleTracker.ts). Says what a silent end was in the middle of. */
export const LAST_EVENTS = Object.freeze([
  'app_start', 'before_quit', 'will_quit', 'window_all_closed', 'clean_exit', 'quit_reason_set',
  'render_process_gone', 'child_process_gone', 'gpu_process_crashed',
  'query_session_end', 'session_end', 'power_shutdown', 'session_end_cancelled', 'session_end_cancelled_by_quit',
  'uncaught_exception', 'unhandled_rejection', 'sigterm', 'sigint', 'sighup', 'other',
])

/** Where the error's first stack frame is. */
export const CRASH_WHERE = Object.freeze(['app', 'dependency', 'node_internal', 'electron_internal', 'unknown'])
/** Which of the app's built files its first own frame is in. The bundle is one main.js, so line and column say the rest. */
export const CRASH_FILES = Object.freeze(['main', 'preload', 'premium', 'app_other'])
export const ARCHES = Object.freeze(['arm64', 'x64', 'ia32', 'other'])

const oneOf = (list, v) => (list.includes(v) ? v : 'other')

/** A stack frame's location, slashes made forward: { path, line, col } or null. */
function frameLocation(frame) {
  const m = /\(?((?:[A-Za-z]:)?[^()\s]+?):(\d+):(\d+)\)?\s*$/.exec(frame)
  if (!m) return null
  return { path: m[1].replace(/\\/g, '/'), line: Number(m[2]), col: Number(m[3]) }
}

function frameKind(path) {
  if (/\/node_modules\//.test(path) && !/\/dist-electron\//.test(path)) return 'dependency'
  if (/\/dist-electron\//.test(path)) return 'app'
  if (/^node:electron|electron\/js2c|electron\.asar|^electron:/.test(path)) return 'electron_internal'
  if (/^node:|^internal\//.test(path)) return 'node_internal'
  return 'unknown'
}

function appFile(path) {
  const rel = path.slice(path.lastIndexOf('/dist-electron/') + '/dist-electron/'.length)
  if (rel === 'electron/main.js') return 'main'
  if (rel === 'electron/preload.js') return 'preload'
  if (rel.startsWith('premium/')) return 'premium'
  return 'app_other'
}

/**
 * Where in the stack an error was thrown: the kind of its first frame, and the
 * first frame in the app's own built code (file, line, column). Only those: a
 * path is never kept (it holds the user's home folder).
 * @param {unknown} stack
 */
export function stackFacts(stack) {
  if (typeof stack !== 'string') return {}
  const frames = stack.split('\n').filter((l) => /^\s*at\s/.test(l)).slice(0, 40)
  const out = {}
  for (const f of frames) {
    const loc = frameLocation(f)
    if (!loc) continue
    const kind = frameKind(loc.path)
    if (!out.where) out.where = kind
    if (kind === 'app') {
      out.file = appFile(loc.path)
      out.line = loc.line
      out.col = loc.col
      break
    }
  }
  return out
}

const NAME_RE = /^[A-Za-z_$][\w$]{0,63}$/
const CODE_RE = /^[A-Za-z0-9_.-]{1,64}$/

/**
 * A module that failed to load (2026-12-22): which one, from a fixed list,
 * and why, from the loader's message. Windows 3.3.x launches died on
 * err_dlopen_failed (33 installs) and module_not_found (24) with nothing
 * saying which file or why. The message itself is never kept: it holds the
 * install path, which holds the user's name.
 */
export const LOAD_MODULES = Object.freeze([
  'better_sqlite3', 'keytar', 'sharp', 'sqlite_vec', 'onnxruntime', 'onnxruntime_decider',
  'node_llama_cpp', 'natively_audio', 'app', 'other_package', 'other',
])
export const LOAD_ERRORS = Object.freeze([
  'abi_mismatch', 'file_missing', 'missing_dependency', 'wrong_arch', 'access_denied', 'file_in_use',
  'init_failed', 'missing_symbol', 'out_of_memory', 'blocked_by_policy', 'blocked_by_antivirus',
  'code_signature', 'file_corrupt', 'path_too_long', 'other',
])

/** First match wins: the module named in a dlopen path, a "Cannot find module" specifier or a loader's own message. */
const LOAD_MODULE_PATTERNS = Object.freeze([
  ['better_sqlite3', /better[-_]sqlite3/i],
  ['keytar', /keytar/i],
  ['sharp', /@img[\\/]sharp|[\\/]sharp[\\/]|^sharp$|"sharp" module|libvips/i],
  ['sqlite_vec', /sqlite[-_]vec|vec0\.(?:dylib|dll|so)/i],
  ['onnxruntime_decider', /onnxruntime-node-decider/i],
  ['onnxruntime', /onnxruntime/i],
  ['node_llama_cpp', /node-llama-cpp|llama-addon|llama\.node/i],
  ['natively_audio', /natively[-_]audio|native-module[\\/]|index\.(?:darwin|win32)-[a-z0-9-]+\.node|native binding/i],
  ['app', /dist-electron|app\.asar[\\/]dist|^\.{1,2}[\\/]/i],
  ['other_package', /node_modules|^(?:@[\w.-]+\/)?[\w.-]+(?:\/|$)/i],
])

/**
 * Why it failed, from the loader's text: Windows system messages (libuv asks
 * Windows for them in US English, and gets the local language only where
 * English is not installed: those read as 'other'), macOS dyld, Node's own.
 */
const LOAD_ERROR_PATTERNS = Object.freeze([
  ['abi_mismatch', /NODE_MODULE_VERSION/],
  ['blocked_by_antivirus', /contains a virus|potentially unwanted software/i],
  ['blocked_by_policy', /Application Control policy|blocked by group policy|system administrator has blocked|library load disallowed by system policy/i],
  ['code_signature', /code signature|not valid for use in process|verify the digital signature|signature.{0,40}(?:invalid|not valid)/i],
  ['wrong_arch', /not a valid Win32 application|incompatible architecture|wrong ELF class/i],
  ['access_denied', /Access is denied|Operation not permitted|permission denied/i],
  ['file_in_use', /being used by another process/i],
  ['init_failed', /initialization routine failed/i],
  ['missing_symbol', /specified procedure could not be found|symbol not found/i],
  ['out_of_memory', /paging file is too small|Not enough memory|not enough storage|Cannot allocate memory/i],
  ['file_corrupt', /corrupted and unreadable|is corrupt|malformed mach-o|truncated mach-o/i],
  ['path_too_long', /filename or extension is too long|name too long/i],
  ['missing_dependency', /Library not loaded|specified module could not be found/i],
  ['file_missing', /Cannot find module|cannot find the (?:file|path) specified|no such file|image not found|ENOENT/i],
])

const LOAD_CODES = new Set(['ERR_DLOPEN_FAILED', 'MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND'])
const LOADER_MESSAGE = /NODE_MODULE_VERSION|^Cannot find module |^Cannot find native binding|^Failed to load native binding|^Could not load the "sharp" module/

/**
 * The file a failed dlopen named, for a local existence check only (never
 * reported): Windows puts it on the message's last line (with a \\?\ prefix),
 * macOS inside dlopen(…, flags).
 * @param {string} message
 * @returns {string | null}
 */
export function dlopenPathOf(message) {
  const mac = /dlopen\(([^,()]{1,1000}),\s*0x[0-9a-f]+\)/i.exec(message)
  if (mac) return mac[1]
  const lines = message.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const last = lines.length > 1 ? lines[lines.length - 1] : ''
  if (/^(?:\\\\\?\\)?[A-Za-z]:\\.+\.node$/i.test(last)) return last.replace(/^\\\\\?\\/, '')
  return null
}

/**
 * For a module-load failure: { module, load } from the fixed lists above.
 * Anything else: {}. The message is read here and never returned.
 *
 * Windows says "The specified module could not be found" both when the file
 * is gone (an antivirus quarantine) and when a DLL it needs is missing; with
 * opts.fileExists (a local check, main process only) the two read apart.
 * @param {unknown} message
 * @param {unknown} code
 * @param {{ fileExists?: (path: string) => boolean }} [opts]
 */
export function loadFailureFacts(message, code, opts = {}) {
  if (typeof message !== 'string') return {}
  const isLoad = (typeof code === 'string' && LOAD_CODES.has(code)) || LOADER_MESSAGE.test(message)
  if (!isLoad) return {}
  const text = message.slice(0, 4000)
  const named = /Cannot find module '([^']{1,300})'/.exec(text)
  const subject = named ? named[1] : text
  const module = (LOAD_MODULE_PATTERNS.find(([, re]) => re.test(subject)) || ['other'])[0]
  let load = (LOAD_ERROR_PATTERNS.find(([, re]) => re.test(text)) || ['other'])[0]
  if (load === 'other' && (code === 'MODULE_NOT_FOUND' || code === 'ERR_MODULE_NOT_FOUND')) load = 'file_missing'
  if (load === 'missing_dependency' && /specified module could not be found/i.test(text) && typeof opts.fileExists === 'function') {
    const file = dlopenPathOf(text)
    try { if (file && opts.fileExists(file) === false) load = 'file_missing' } catch { /* keep missing_dependency */ }
  }
  return { module, load }
}

/**
 * The same for a thrown value, following `cause` (a loader that wraps the
 * real dlopen error, as the napi-rs loader of natively-audio does): the module
 * comes from the outermost error that names one, the reason from the first
 * error in the chain that gives one.
 * @param {unknown} err
 */
export function loadFailureFactsOf(err, opts = {}) {
  let module
  let load
  let cur = err
  for (let depth = 0; depth < 6 && cur !== null && typeof cur === 'object'; depth++) {
    let facts = {}
    try { facts = loadFailureFacts(cur.message, cur.code, opts) } catch { /* a throwing getter */ }
    if (facts.module && (module === undefined || module === 'other')) module = facts.module
    if (facts.load && (load === undefined || load === 'other')) load = facts.load
    if (module && module !== 'other' && load && load !== 'other') break
    try { cur = cur.cause } catch { break }
  }
  return module ? { module, load: load || 'other' } : {}
}

/**
 * The parts of a thrown value the marker keeps for the crash report: its class
 * and its code, bounded. Never the message (it can hold paths, names, keys).
 * @param {unknown} err
 * @returns {{ name?: string, code?: string }}
 */
export function fatalErrorFacts(err, opts = {}) {
  if (err === null || (typeof err !== 'object' && typeof err !== 'function')) return { name: 'not_an_error' }
  const out = {}
  try {
    const name = err.name
    if (typeof name === 'string' && NAME_RE.test(name)) out.name = name
    const code = err.code
    if (typeof code === 'string' && CODE_RE.test(code)) out.code = code
    Object.assign(out, stackFacts(err.stack))
    Object.assign(out, loadFailureFactsOf(err, opts))
  } catch { /* a throwing getter: nothing to keep */ }
  return out
}

/** SQLite's extended codes (SQLITE_IOERR_SHORT_READ) report as their base. */
function errorCodeOf(code) {
  if (typeof code !== 'string') return null
  const c = code.toLowerCase()
  if (ERROR_CODES.includes(c)) return c
  const base = ERROR_CODES.find((b) => b.startsWith('sqlite_') && c.startsWith(`${b}_`))
  return base || 'other'
}

function errorNameOf(name) {
  if (name === 'not_an_error') return name
  return Object.prototype.hasOwnProperty.call(ERROR_NAME_BY_CLASS, name) ? ERROR_NAME_BY_CLASS[name] : 'other'
}

/** The crash-only props, from a fatal marker's quitMeta. */
function fatalProps(meta, startedUp) {
  const out = {}
  const m = meta && typeof meta === 'object' ? meta : {}
  const label = typeof m.source === 'string' ? m.source : null
  // The tracker's own uncaughtException handler writes the error without a source.
  if (label) out.fatal_source = Object.prototype.hasOwnProperty.call(FATAL_SOURCE_BY_LABEL, label) ? FATAL_SOURCE_BY_LABEL[label] : 'other'
  else if (typeof m.name === 'string') out.fatal_source = 'uncaught_exception'
  if (typeof m.name === 'string') out.error_name = errorNameOf(m.name)
  const code = errorCodeOf(m.code)
  if (code) out.error_code = code
  if (typeof startedUp === 'boolean') out.started_up = startedUp
  if (typeof m.where === 'string') out.crash_where = oneOf(CRASH_WHERE, m.where)
  if (typeof m.file === 'string' && isLineCol(m.line) && isLineCol(m.col)) {
    out.crash_file = oneOf(CRASH_FILES, m.file) === 'other' ? 'app_other' : m.file
    out.crash_line = m.line
    out.crash_col = m.col
  }
  if (typeof m.module === 'string') out.error_module = oneOf(LOAD_MODULES, m.module)
  if (typeof m.load === 'string') out.load_error = oneOf(LOAD_ERRORS, m.load)
  return out
}

const isLineCol = (v) => Number.isInteger(v) && v >= 0 && v <= 10_000_000

/** Every run: what it last recorded, how far startup got, and the machine it ran on. */
function contextProps(marker) {
  const out = {}
  if (typeof marker.lastEvent === 'string') {
    out.last_event = marker.lastEvent.startsWith('quit-reason:') ? 'quit_reason_set' : oneOf(LAST_EVENTS, toSnake(marker.lastEvent))
  }
  if (marker.startedUp === false && typeof marker.startupPhase === 'string') {
    out.startup_phase = oneOf(STARTUP_PHASES, toSnake(marker.startupPhase))
  }
  const env = marker.env && typeof marker.env === 'object' ? marker.env : null
  if (env) {
    if (typeof env.arch === 'string') out.arch = oneOf(ARCHES, env.arch)
    if (typeof env.translated === 'boolean') out.translated = env.translated
    if (env.gpuOff === true) out.gpu_off = true
    // macOS: the Darwin major (25 = macOS 26). Windows: the build (26100 = 24H2).
    const parts = typeof env.osRelease === 'string' ? env.osRelease.split('.').map((n) => parseInt(n, 10)) : []
    const v = env.platform === 'win32' ? parts[2] : parts[0]
    if (isLineCol(v)) out.os_version = v
  }
  return out
}

const isCount = (v) => Number.isInteger(v) && v >= 0

/**
 * What the run carried (2026-12-22, diagnostics/diagnosticState.ts): which
 * kinds of local model were loaded at its last change, and its memory at the
 * last heartbeat. Absent from markers written before.
 */
const MODEL_GROUPS = Object.freeze({
  stt_whisper: 'local_stt', stt_nemotron: 'local_stt', stt_preload: 'local_stt', model_check: 'local_stt',
  embed: 'local_rag', rerank: 'local_rag',
  router: 'local_router',
  decider: 'local_other', other: 'local_other',
})
function loadProps(marker) {
  const out = {}
  if (Array.isArray(marker.models)) {
    out.local_stt = false
    out.local_rag = false
    out.local_router = false
    out.local_other = false
    for (const m of marker.models) {
      const group = typeof m === 'string' && Object.prototype.hasOwnProperty.call(MODEL_GROUPS, m) ? MODEL_GROUPS[m] : 'local_other'
      out[group] = true
    }
  }
  if (isCount(marker.rssMb)) out.rss_mb = Math.min(marker.rssMb, 1_000_000)
  if (isCount(marker.appMb)) out.app_mb = Math.min(marker.appMb, 1_000_000)
  return out
}

/**
 * The run's main process had stopped answering when it ended (2026-12-22,
 * diagnostics/freezeWatch.ts): the freeze marker it left, if it is this run's
 * (same pid, same start). Not said of a run that quit, restarted or updated:
 * those finished their own way.
 */
function freezeProps(freeze, marker, how) {
  if (!freeze || typeof freeze !== 'object') return {}
  if (how === 'quit' || how === 'restart' || how === 'update') return {}
  if (freeze.pid !== marker.pid) return {}
  const runStart = ms(freeze.runStartedAt)
  const markerStart = ms(marker.startedAt)
  // The two clocks were read moments apart at launch: the same run within a minute.
  if (!Number.isFinite(runStart) || !Number.isFinite(markerStart) || Math.abs(runStart - markerStart) > 60_000) return {}
  const from = ms(freeze.startedAt)
  const to = ms(freeze.lastSeenAt)
  const out = { frozen: true }
  if (Number.isFinite(from) && Number.isFinite(to) && to >= from) out.freeze_sec = Math.min(Math.round((to - from) / 1000), 10_000_000)
  return out
}

/** powerMonitor's event names (lifecycleTracker.ts), as the catalogue spells them. */
const POWER_BY_EVENT = Object.freeze({
  suspend: 'suspend',
  resume: 'resume',
  'lock-screen': 'lock_screen',
  'unlock-screen': 'unlock_screen',
})
export const POWER_EVENTS = Object.freeze(Object.keys(POWER_BY_EVENT))

/**
 * The computer's last power or session signal and the windows open (2026-12-07):
 * what a run that vanished was doing. `last` is the run's last sign of life (ms).
 */
function powerProps(marker, last) {
  const out = {}
  const p = marker.power
  if (p && typeof p === 'object' && Object.prototype.hasOwnProperty.call(POWER_BY_EVENT, p.event)) {
    out.last_power = POWER_BY_EVENT[p.event]
    const at = ms(p.at)
    if (Number.isFinite(at) && Number.isFinite(last)) out.power_min = Math.max(0, Math.min(10_000_000, Math.floor((last - at) / 60_000)))
  }
  if (isCount(marker.windows)) out.windows_open = Math.min(marker.windows, 1000)
  return out
}

/**
 * Which audio channels were mid-start when the run died (2026-12-21,
 * electron/audio/captureStartGuard.ts): 'system', 'mic' or 'both'. Only for a
 * run that did not end cleanly; a native crash in a capture start leaves it.
 */
export const AUDIO_START = Object.freeze(['system', 'mic', 'both'])

function audioStartProps(marker, how) {
  if (how !== 'vanished' && how !== 'crash') return {}
  const a = marker.audioStart
  if (!a || typeof a !== 'object') return {}
  const pending = (p) => !!p && typeof p === 'object' && typeof p.at === 'string'
  const system = pending(a.system)
  const mic = pending(a.mic)
  if (system && mic) return { audio_start: 'both' }
  if (system) return { audio_start: 'system' }
  if (mic) return { audio_start: 'mic' }
  return {}
}

/** Renderer and helper exit reasons (Electron), as the catalogue spells them. */
export const PROCESS_GONE_REASONS = Object.freeze([
  'crashed', 'oom', 'abnormal_exit', 'launch_failed', 'integrity_failure', 'memory_eviction', 'killed', 'other',
])
/** The app's windows (the ?window= each loads, WindowHelper.ts), as the catalogue spells them. */
export const PROCESS_GONE_WINDOWS = Object.freeze([
  'launcher', 'overlay', 'settings', 'model_selector', 'notes', 'cropper', 'capture', 'pdf', 'other', 'none',
])
/** At most this many process_gone events per run: a crash loop is one story, not hundreds of events. */
export const PROCESS_GONE_PER_RUN = 5
/**
 * Reasons worth a live report: the failures lifecycleTracker CRASH_REASONS
 * counts. Not a clean exit, and not 'killed': the app and the OS stop helper
 * and GPU processes in normal use (seen often in debug logs), and those would
 * use up the per-run limit before a real crash.
 */
const LIVE_REASONS = new Set(['crashed', 'oom', 'abnormal-exit', 'launch-failed', 'integrity-failure', 'memory-eviction'])

/** Which window a renderer belonged to, from the URL it had loaded. Never the URL itself. */
export function windowOfUrl(url) {
  if (typeof url !== 'string' || url === '') return 'none'
  let u
  try { u = new URL(url) } catch { return 'other' }
  const w = u.searchParams.get('window')
  if (w) {
    const name = w.replace(/-/g, '_')
    return PROCESS_GONE_WINDOWS.includes(name) && name !== 'none' && name !== 'capture' && name !== 'pdf' ? name : 'other'
  }
  if (/\/capture\.html$/i.test(u.pathname)) return 'capture'
  if (u.protocol === 'file:' && /\.html?$/i.test(u.pathname)) return 'pdf'
  return 'other'
}

/**
 * The props of a live process_gone report (2026-12-07), or null when this one
 * is not reported: a clean exit, during a quit, or past the run's limit.
 * @param {{ kind: 'renderer'|'gpu'|'helper', reason: unknown, url?: string, startedAt: number, now: number, nth: number, inMeeting: boolean, quitting?: boolean }} d
 */
export function processGoneProps(d) {
  if (!d || d.quitting) return null
  if (!['renderer', 'gpu', 'helper'].includes(d.kind)) return null
  if (typeof d.reason !== 'string' || !LIVE_REASONS.has(d.reason)) return null
  if (!Number.isInteger(d.nth) || d.nth < 1 || d.nth > PROCESS_GONE_PER_RUN) return null
  const reason = d.reason.replace(/-/g, '_')
  const minutes = Number.isFinite(d.startedAt) && Number.isFinite(d.now) ? Math.max(0, Math.min(10_000_000, Math.floor((d.now - d.startedAt) / 60_000))) : 0
  return {
    kind: d.kind,
    reason: PROCESS_GONE_REASONS.includes(reason) ? reason : 'other',
    window: d.kind === 'renderer' ? windowOfUrl(d.url) : 'none',
    in_meeting: d.inMeeting === true,
    minutes,
    nth: d.nth,
  }
}
const ms = (iso) => {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : NaN
}

/**
 * A marker from a build before 2026-11-14 whose run ended this long before the
 * debug log was last written is stale: another run came after it, left no
 * marker (older builds wrote nothing until they quit or a process died) and
 * ended without a word.
 */
export const STALE_MARKER_MS = 3 * 60_000

/** How far past a marker's last sign of life the log may still be that run: a heartbeat, and a minute. */
export const LOG_REACH_MS = 6 * 60_000

/**
 * @param {object|null|undefined} marker the previous run's lifecycle marker
 * @param {string} [currentVersion] this run's app version
 * @param {{ lastLogAt?: number|null, bootAt?: number|null }} [evidence]
 *   lastLogAt: when the debug log was last written before this run wrote to it
 *   (ms; every build writes it). bootAt: when the computer last started (ms).
 * @returns {{ key: string, props: Record<string, string|number|boolean> } | null}
 *   null when there is no previous run to speak of. `key` identifies the run,
 *   so it is reported once.
 */
export function summarizeRunEnd(marker, currentVersion, evidence = {}) {
  if (!marker || typeof marker !== 'object') return null
  const started = ms(marker.startedAt)
  if (!Number.isFinite(started) || !Number.isInteger(marker.pid)) return null
  const logAt = Number.isFinite(evidence?.lastLogAt) ? evidence.lastLogAt : NaN
  const bootAt = Number.isFinite(evidence?.bootAt) ? evidence.bootAt : NaN
  const markerLast = Math.max(ms(marker.lastEventAt) || 0, ms(marker.aliveAt) || 0, started)
  const fromThisBuild = typeof marker.version === 'string' && marker.version.length > 0

  // An older build's marker, followed by a run that left none.
  if (!fromThisBuild && logAt > markerLast + STALE_MARKER_MS) {
    const props = { how: 'vanished' }
    if (Number.isFinite(bootAt)) props.computer_restarted = bootAt > logAt
    return { key: `log:${Math.floor(logAt)}`, props }
  }

  let how
  const reason = typeof marker.quitReason === 'string' ? marker.quitReason : null
  if (reason && Object.prototype.hasOwnProperty.call(HOW_BY_REASON, reason)) how = HOW_BY_REASON[reason]
  else if (reason) how = 'vanished'
  // No reason: a run that reached the end of a clean shutdown, or one that
  // ended without a word (a native crash, a force quit, a power cut, the OS
  // killing it).
  else how = marker.lastEvent === 'clean-exit' ? 'quit' : 'vanished'

  // The last sign of life: the marker's last event or heartbeat, or a later
  // line in the log, but only for a run whose end was not recorded (it can
  // die up to a heartbeat after its last one), and only within a heartbeat of
  // the marker: a later write is another launch that failed before it wrote a
  // marker (the native-module guard exits that early), not this run.
  const recordedEnd = how !== 'vanished'
  const last = !recordedEnd && logAt >= started && logAt <= markerLast + LOG_REACH_MS
    ? Math.max(markerLast, logAt)
    : markerLast
  const props = {
    how,
    minutes: Math.max(0, Math.min(10_000_000, Math.floor((last - started) / 60_000) || 0)),
  }

  const c = marker.crashes
  if (c && typeof c === 'object' && isCount(c.renderer) && isCount(c.gpu) && isCount(c.helper)) {
    props.renderer_crashes = c.renderer
    props.gpu_crashes = c.gpu
    props.helper_crashes = c.helper
    props.out_of_memory = isCount(c.oom) && c.oom > 0
  }
  if (reason === 'fatal-main-error') Object.assign(props, fatalProps(marker.quitMeta, marker.startedUp))
  Object.assign(props, contextProps(marker))
  Object.assign(props, powerProps(marker, last))
  Object.assign(props, audioStartProps(marker, how))
  Object.assign(props, loadProps(marker))
  Object.assign(props, freezeProps(evidence?.freeze, marker, how))

  // Only known for markers that carry their version (2026-11-14 on).
  if (fromThisBuild && typeof currentVersion === 'string' && currentVersion) {
    props.updated = marker.version !== currentVersion
  }
  // The computer has started since the run's last sign of life: it went down
  // with the computer (a shutdown it did not hear, a power cut, a system crash)
  // or died first and the computer was restarted later. When false, the
  // computer stayed up: a run that vanished was the app dying (a crash or a
  // force quit). Windows Fast Startup does not reset the boot time, so a
  // Windows shutdown can read false; the app hears those (query-session-end).
  if (Number.isFinite(bootAt)) props.computer_restarted = bootAt > last

  return { key: `${marker.pid}:${marker.startedAt}`, props }
}
