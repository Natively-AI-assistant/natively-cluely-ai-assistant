// Crash dumps on disk → one content-free report each (2026-12-22).
//
// Pure helpers for crashReports.ts: where crashpad keeps its dumps on each
// system, which dumps are new since the last launch, and the telemetry event
// one dump becomes (minidumpCore.summarizeMinidump decides what a dump may
// say). Platform and file access are parameters, so both systems' branches
// run in tests.

import path from 'node:path'

/**
 * The crashpad database's report folders, under app.getPath('crashDumps').
 * macOS: new/ (being written), pending/ (complete, not uploaded: ours, since
 * uploads are off), completed/. Windows: reports/ (all of them; the state is
 * kept in the database's own metadata file).
 */
export function dumpFolders(platform, crashDumpsDir) {
  switch (platform) {
    case 'darwin':
      return ['pending', 'completed', 'new'].map((d) => path.join(crashDumpsDir, d))
    case 'win32':
      return [path.join(crashDumpsDir, 'reports')]
    default:
      return []
  }
}

export const MAX_REPORTS_PER_LAUNCH = 5
export const MAX_DUMP_BYTES = 64 * 1024 * 1024
/** A dump younger than this may still be being written. */
export const MIN_DUMP_AGE_MS = 15_000
/** Older dumps are noted as seen without a report: stale for anyone fixing it. */
export const MAX_DUMP_AGE_MS = 30 * 24 * 60 * 60 * 1000
const MAX_SEEN = 300

/** The seen-list file's contents as a Set of dump file names. */
export function parseSeen(raw) {
  try {
    const v = JSON.parse(raw)
    return new Set(Array.isArray(v?.seen) ? v.seen.filter((s) => typeof s === 'string').slice(-MAX_SEEN) : [])
  } catch {
    return new Set()
  }
}

export function serializeSeen(seen) {
  return JSON.stringify({ v: 1, seen: [...seen].slice(-MAX_SEEN) })
}

/**
 * Which dumps to read now, newest first: `files` are { name, path, size,
 * mtimeMs } from every folder. Returns { report, skip }: `skip` are dumps to
 * mark seen without reading (too old or too large).
 */
export function pickDumps(files, seen, nowMs) {
  const fresh = files
    .filter((f) => f && typeof f.name === 'string' && f.name.endsWith('.dmp') && !seen.has(f.name))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
  const report = []
  const skip = []
  for (const f of fresh) {
    const age = nowMs - f.mtimeMs
    if (age < MIN_DUMP_AGE_MS) continue // next launch
    if (age > MAX_DUMP_AGE_MS || f.size > MAX_DUMP_BYTES || f.size < 32) { skip.push(f); continue }
    if (report.length < MAX_REPORTS_PER_LAUNCH) report.push(f)
    // The rest wait for the next launch, so one bad day does not flood the queue.
  }
  return { report, skip }
}

const SPLIT = 8

/**
 * The crash site in one short string: process, then the crashing file and
 * offset (or, with no frame, the exception). The same crash on another
 * machine has the same signature, as long as the version is the same.
 */
export function crashSignature(summary) {
  const proc = summary.process || 'unknown'
  if (summary.module) return `${proc}:${summary.module}+${summary.offset}`.slice(0, 120)
  return `${proc}:${summary.exception || 'unknown'}`.slice(0, 120)
}

/**
 * The native_crash event's properties from a summary (minidumpCore). Every
 * value is from the dump's fixed reading: no path, no memory, no page address.
 */
export function crashEventProps(summary, nowMs, live) {
  const a = summary.annotations || {}
  const frames = Array.isArray(summary.frames) ? summary.frames : []
  const props = {
    signature: crashSignature(summary),
    process: summary.process,
    cpu: summary.cpu,
    exception: summary.exception,
    module: summary.module ?? undefined,
    offset: summary.offset ?? undefined,
    frames: frames.slice(0, SPLIT),
    frames_more: frames.length > SPLIT ? frames.slice(SPLIT, SPLIT * 2) : undefined,
    frame_method: summary.frame_method ?? undefined,
    exception_kind: summary.detail ?? undefined,
    near_null: typeof summary.near_null === 'boolean' ? summary.near_null : undefined,
    thread: summary.thread ?? undefined,
    crash_version: a._version,
    utility: a['utility-sub-type'],
    process_age_sec: typeof summary.process_age_sec === 'number' ? summary.process_age_sec : undefined,
    meeting: a.natively_meeting === 'yes' ? true : a.natively_meeting === 'no' ? false : undefined,
    models: typeof a.natively_models === 'string' ? (a.natively_models ? a.natively_models.split(',') : []) : undefined,
    model_ids: a.natively_model_ids ? a.natively_model_ids.split(',') : undefined,
    last_events: a.natively_events ? a.natively_events.split(',') : undefined,
    phase: a.natively_phase,
    audio_start: a.natively_capture ? a.natively_capture.split(',') : undefined,
    rss_mb: a.natively_rss_mb ? Number(a.natively_rss_mb) : undefined,
  }
  const at = Date.parse(summary.crashed_at || '')
  if (Number.isFinite(at)) props.minutes_ago = Math.max(0, Math.round((nowMs - at) / 60000))
  // Only the app's own (browser) process carries our notes. A window's or a
  // helper's crash from this run gets the app's state as it is now, seconds
  // after the crash, and says so.
  if (live && props.meeting === undefined) {
    props.meeting = live.meeting === true
    props.models = Array.isArray(live.models) ? live.models.slice(0, 12) : []
    if (live.modelIds?.length) props.model_ids = live.modelIds.slice(0, 8)
    props.state_now = true
  }
  for (const k of Object.keys(props)) if (props[k] === undefined) delete props[k]
  return props
}

/** One line for natively_debug.log, so a log a customer sends carries it too. */
export function crashLogLine(summary, fileName) {
  const where = summary.module ? `${summary.module}+${summary.offset}` : 'unknown'
  const frames = (summary.frames || []).slice(0, 6).join(' < ')
  return `[CrashReports] ${summary.process} process crashed (${summary.exception}${summary.detail ? `/${summary.detail}` : ''}) at ${where}` +
    `${summary.thread ? ` on thread ${summary.thread}` : ''}${frames ? `; called from ${frames}` : ''}` +
    `${summary.annotations?._version ? `; app ${summary.annotations._version}` : ''} [${fileName}]`
}

// ── child_gone: a helper process ended (Electron app 'child-process-gone') ──
//
// A native crash leaves a dump that native_crash reports later. This says at
// once which helper ended and why, also when no dump was written (out of
// memory, a helper blocked from starting), and names the app's own helpers:
// utilityProcess.fork's serviceName comes back as details.name.

const CHILD_PROCESS = { GPU: 'gpu', Utility: 'utility' }
const CHILD_SERVICE = new Map([
  ['Natively Speech', 'speech'],
  ['Natively Search', 'search'],
  ['Natively Auto Answer', 'auto_answer'],
  ['Network Service', 'network'],
  ['Storage Service', 'storage'],
  ['Audio Service', 'audio'],
  ['Video Capture', 'video_capture'],
])
/** One of the processes this app starts itself, by the name it gave it. */
export function isOwnHelper(details) {
  return String(details?.name || '').startsWith('Natively ')
}

const CHILD_REASONS = new Set(['crashed', 'oom', 'abnormal-exit', 'launch-failed', 'integrity-failure', 'killed', 'clean-exit', 'memory-eviction'])

/** The server keeps 300 characters of a text (natively-api lib/desktopTelemetry.js). */
const FRAME_TEXT_MAX = 290

/**
 * Where a thread stood (native-module/src/main_stack.rs), as the fields of a
 * report: `frames` the nearest places, then `frames_more` and `frames_rest`,
 * each as many as fit whole.
 */
export function frameFields(stack) {
  const fields = {}
  const names = ['frames', 'frames_more', 'frames_rest']
  let at = 0, length = 0
  for (const frame of Array.isArray(stack) ? stack : []) {
    if (typeof frame !== 'string' || !frame) continue
    if (length && length + 1 + frame.length > FRAME_TEXT_MAX) { at++; length = 0 }
    if (at >= names.length) break
    ;(fields[names[at]] ??= []).push(frame)
    length += (length ? 1 : 0) + frame.length
  }
  return fields
}

/** Seconds from `since` to `now`, one decimal; undefined when it began at an unknown time. */
export function secondsSince(since, now = Date.now()) {
  return Number.isFinite(since) && since > 0 ? Math.max(0, Math.round((now - since) / 100) / 10) : undefined
}

/** The child_gone props for one child-process-gone `details`; null when there is nothing to say. */
export function childGoneProps(details, live) {
  if (!details || typeof details !== 'object') return null
  const proc = CHILD_PROCESS[details.type] || 'other'
  const props = {
    process: proc,
    reason: CHILD_REASONS.has(details.reason) ? details.reason : 'unknown',
    exit_code: Number.isFinite(details.exitCode) ? Math.trunc(details.exitCode) : 0,
    meeting: !!(live && live.meeting),
  }
  // The registry still names the models of a helper that has just gone: it hears the exit after this.
  if (live?.modelIds?.length) props.model_ids = live.modelIds.slice(0, 8)
  if (live?.lastEvents?.length) props.last_events = live.lastEvents.slice(-8)
  if (proc === 'utility') props.service = CHILD_SERVICE.get(String(details.name || '')) || 'other'
  // Dead within a second or two of its start: it never began to work (a blocked or unreadable file).
  const lived = secondsSince(live?.childStartedAt)
  if (lived !== undefined) props.lived_sec = lived
  const run = secondsSince(live?.runStartedAt)
  if (run !== undefined) props.run_sec = run
  return props
}

// ── a helper that dies over and over ───────────────────────────────────────
//
// 2026-12-25: one PC's audio service crashed at every start, five times a
// second for 12 minutes. That was 3,826 child_gone events and not one dump
// read, since every crash moved the reading 20 s further away.

/** Which repeats of one cause are reported: the first ones, then one per power of ten. */
const REPEATS = [1, 2, 3, 10, 100, 1000]

/**
 * A counter for one run: gate(props) is the number of this crash among those of
 * the same cause when it should be reported, else 0. The cause is the crash
 * site when there is one (native_crash), else the helper and why it ended.
 */
export function createRepeatGate(report = REPEATS) {
  const counts = new Map()
  return (props) => {
    const key = props.signature || [props.process, props.service, props.reason].join('|')
    const nth = (counts.get(key) || 0) + 1
    counts.set(key, nth)
    return report.includes(nth) ? nth : 0
  }
}

/** The longest a stream of crashes can put off the reading of their dumps. */
export const CRASH_SCAN_MAX_WAIT_MS = 60_000

/**
 * When to read the dumps: `delayMs` after the last crash, but never later than
 * CRASH_SCAN_MAX_WAIT_MS after the first request still waiting. `dueAt` is the
 * waiting scan's time (0: none); a scan is never moved to an earlier time.
 */
export function crashScanDueAt({ now, delayMs, firstAskedAt, dueAt }) {
  const latest = Math.max(firstAskedAt + CRASH_SCAN_MAX_WAIT_MS, now)
  return Math.max(dueAt || 0, Math.min(now + delayMs, latest))
}
