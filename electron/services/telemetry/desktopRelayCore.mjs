// The desktop telemetry relay, pure half (2026-12-15).
//
// TelemetryService records go to OUR server (natively-api POST
// /v1/telemetry/desktop), which forwards them to Axiom / Sentry / PostHog
// with its own keys. The app ships no telemetry key: anything inside an asar
// can be read, and a packaged app never had the env the direct sinks need, so
// installed copies used to report nothing.
//
// A bounded queue, sent in batches every `flushMs` or sooner when a batch
// fills. Proof of install: the funnel's signed install token (the same one the
// funnel and Auto Answer uploads send). Never throws, never blocks: every send
// is fire-and-forget behind an in-flight flag.
//
// Outcomes: 2xx sent · network error / 5xx → kept however long it lasts, tried
// again further and further apart (30 s, doubling to `maxBackoffMs`) · 404, 408
// and 421 → the same: the host's edge answers them while our service is stopped
// or rolled back to one without this route, which says nothing about the batch ·
// 429 → kept, paused for Retry-After · 401 → kept, and dropped at the third one ·
// other 4xx → the batch can never pass, dropped.
//
// Which launch (2026-12-17): the server reads the launch id, the app and OS
// versions and the build from the batch, not from the event. So each event is
// queued, and saved to disk, with the launch that recorded it, and a batch only
// holds events of one launch. `seq` starts again at 1 in every launch: an
// earlier launch's events sent as this one's would be a false order.
//
// What is lost, and said: a full queue drops its oldest routine event, then its
// oldest ordinary one, then the oldest of the three summaries a support question
// starts from (SUMMARY_EVENTS), and a failure only when nothing else is left; `routine`
// events stop at the daily budget; a batch the server refuses is dropped. The
// counts go out as diagnostics_dropped with the next batch. Drops alone never
// cause a send.
//
// On disk: nothing is sent while a meeting runs, so the queue is written every
// `persistMs` then (a force quit loses at most that), and at quit and on a
// crash. Once written, the file follows the sends: a later crash does not send
// them twice.
//
// No platform branches: the electron wiring passes platform and paths in.

export const RELAY_DEFAULTS = Object.freeze({ maxQueue: 3000, batchSize: 100, flushMs: 30_000, maxBackoffMs: 300_000, maxAttempts: 3, persistMs: 60_000 })

const ENVELOPE_FIELDS = ['app_version', 'platform', 'app_session_id', 'os_version', 'arch', 'build']
const DROP_REASONS = ['queue_full', 'daily_budget', 'send_refused']
const noneDropped = () => Object.fromEntries(DROP_REASONS.map((r) => [r, 0]))
const isReport = (record) => record.name === 'diagnostics_dropped'
/** 4xx answers that are about the host, not the batch: tried again like a 5xx. */
const NOT_THE_BATCH = [404, 408, 421]
const ROUTINE = 0
const ORDINARY = 1
const SUMMARY = 2
const FAILURE = 3
/** One per answer, per meeting channel, per meeting and run: kept longer than other ordinary events in a full queue. */
export const SUMMARY_EVENTS = Object.freeze(['answer_finished', 'meeting_audio', 'resource_summary'])

/** An event that reports a failure, as the server judges it (isErrorShaped in lib/desktopTelemetry.js), or one that names an error type. */
export function isFailureEvent(record) {
  return /error|fail|crash|reject/.test(record.name) || record.status === 'error' || record.status === 'failed'
    || Boolean(record.properties && record.properties.error_type)
}

/** What `headers()` returned, as far as a request can carry it: printable text only, so one bad value cannot fail the send. */
function usableHeaders(extra) {
  const out = {}
  if (!extra || typeof extra !== 'object') return out
  for (const [k, v] of Object.entries(extra)) if (typeof v === 'string' && /^[\x20-\x7e]+$/.test(v)) out[k] = v
  return out
}

/** Saved events by launch: `{ v: 2, launches }`, or a plain list / `{ v: 1, events }` from before launches were recorded. */
function savedLaunches(saved) {
  if (Array.isArray(saved)) return [{ events: saved }]
  if (Array.isArray(saved?.launches)) return saved.launches
  return Array.isArray(saved?.events) ? [{ events: saved.events }] : []
}

export function createDesktopRelay(deps) {
  const {
    endpoint, getInstallId, getToken, fetchImpl, isEnabled = () => true,
    // A 401 means the server no longer accepts this install's token: forget it,
    // so the next try registers again (the funnel client does the same).
    invalidateToken = () => {},
    // Nothing leaves while a meeting runs (the funnel does the same): the
    // records wait and go after it. Keeps the network quiet mid-call.
    shouldPause = () => false,
    // Added to each request, asked at send time (the identity headers). A throw
    // or an unusable value means the request goes without them.
    headers = () => ({}),
    appVersion = '', platform = '',
    // This launch, for the batch body: app_session_id, os_version, arch, build.
    envelope = {},
    // Whether the catalogue marks a name `routine`, and the day's allowance of those ({ take, saveSync, clear }).
    isRoutine = () => false, budget = null,
    // The outbox file ({ save, saveSync, clear }, relayFiles.mjs). None: the queue lives in memory only.
    store = null,
    // How a dropped count becomes an event. The app sends it through TelemetryService, which numbers it.
    reportDropped = (properties) => enqueue({ name: 'diagnostics_dropped', timestamp: new Date(now()).toISOString(), properties }),
    now = () => Date.now(),
    setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
    clearTimer = (t) => clearTimeout(t),
  } = deps
  const cfg = { ...RELAY_DEFAULTS, ...(deps.config || {}) }
  const launch = { app_version: appVersion, platform, ...envelope }
  let queue = [] // { record, rank, launch }, oldest first
  let sending = [] // the batch on its way, out of the queue until it is known to have gone
  let dropped = noneDropped()
  let attempts = 0 // 401s the batch at the front has had
  let unreachable = 0 // network errors and 5xx in a row
  let stopped = false
  let inflight = false
  let backingOff = false // the last try got nowhere: the next waits for its timer, however full the queue
  let timer = null
  let persistTimer = null
  let pausedUntil = 0
  let unsaved = false // the queue changed since it was last written
  let onDisk = false // the outbox file may hold events
  const stats = { queued: 0, sent: 0, dropped: 0, failed: 0, refused: 0 }

  const size = () => sending.length + queue.length
  const held = () => { try { return !!shouldPause() } catch { return false } }

  function schedule(ms = cfg.flushMs) {
    if (stopped || timer) return
    timer = setTimer(() => { timer = null; void flush() }, ms)
  }
  /** 30 s, or longer the more tries in a row found no server: 30 s, 1, 2, 4, then every 5 minutes. */
  const nextTry = () => Math.min(cfg.flushMs * 2 ** Math.max(0, unreachable - 1), Math.max(cfg.flushMs, cfg.maxBackoffMs))
  function cancelFlush() { if (timer) { clearTimer(timer); timer = null } }

  function entry(record, from) {
    const rank = isFailureEvent(record) ? FAILURE : SUMMARY_EVENTS.includes(record.name) ? SUMMARY : isRoutine(record.name) ? ROUTINE : ORDINARY
    return { record, rank, launch: from }
  }

  /** Count a lost event. A report that is lost itself: what it said is still to be said. */
  function lose(record, reason) {
    dropped[reason]++
    const said = isReport(record) ? record.properties : null
    if (said && DROP_REASONS.includes(said.reason)) dropped[said.reason] += Number(said.count) || 0
  }

  /** Drop events until `extra` more fit: the oldest of the least important kind there is, the rest in order. */
  function makeRoom(extra = 0) {
    while (queue.length && size() + extra > cfg.maxQueue) {
      let at = 0
      for (let i = 1; i < queue.length && queue[at].rank !== ROUTINE; i++) if (queue[i].rank < queue[at].rank) at = i
      lose(queue.splice(at, 1)[0].record, 'queue_full')
      stats.dropped++
    }
  }

  function enqueue(record) {
    try {
      if (!isEnabled() || !record || typeof record.name !== 'string') return
      const e = entry(record, launch)
      if (e.rank === ROUTINE && budget && !budget.take()) { dropped.daily_budget++; stats.dropped++; return }
      queue.push(e)
      stats.queued++
      unsaved = true
      makeRoom()
      if (queue.length >= cfg.batchSize && !inflight && !backingOff) { cancelFlush(); schedule(0) } else schedule()
      armPersist()
    } catch { /* telemetry never breaks the app */ }
  }

  /** One diagnostics_dropped event per reason that dropped something since the last one. */
  function sayDropped() {
    const reasons = () => DROP_REASONS.filter((r) => dropped[r] > 0)
    // The reports need room too, and what that pushes out is in their count.
    makeRoom(reasons().length)
    makeRoom(reasons().length)
    const counts = dropped
    const said = reasons()
    dropped = noneDropped()
    for (const reason of said) reportDropped({ count: counts[reason], reason })
  }

  // ── The outbox file ──
  function exportState() {
    const launches = []
    let last = null
    for (const e of [...sending, ...queue]) {
      if (!last || last.envelope !== e.launch) { last = { envelope: e.launch, events: [] }; launches.push(last) }
      last.events.push(e.record)
    }
    return { v: 2, launches }
  }
  function persist() {
    unsaved = false
    onDisk = true
    void store.save(exportState).then((ok) => { if (!ok) unsaved = true })
  }
  /** Events left the queue: the file must not keep them. */
  function followSends() {
    if (!onDisk) return
    if (size()) persist()
    else { store.clear(); onDisk = false }
  }
  function armPersist() {
    if (!store || stopped || persistTimer) return
    persistTimer = setTimer(() => {
      persistTimer = null
      if (stopped || !size()) return
      if (!isEnabled()) { clear(); return }
      if (unsaved && held()) persist()
      armPersist()
    }, cfg.persistMs)
  }

  /**
   * Forget what was waiting: the queue, the batch on its way (not put back), the
   * counts and the outbox file. The day's routine budget stays: turning Usage
   * statistics off and on again must not start the day's allowance over.
   */
  function clear() {
    queue = []
    sending = []
    dropped = noneDropped()
    attempts = 0
    unsaved = false
    onDisk = false
    cancelFlush()
    if (persistTimer) { clearTimer(persistTimer); persistTimer = null }
    store?.clear()
  }

  /** The front of the queue, as far as it is of one launch. */
  function takeBatch() {
    let n = 1
    while (n < cfg.batchSize && n < queue.length && queue[n].launch === queue[0].launch) n++
    return queue.splice(0, n)
  }

  async function flush() {
    if (stopped) return 'stopped'
    if (inflight || queue.length === 0) return 'idle'
    if (!isEnabled()) { clear(); return 'disabled' }
    backingOff = true
    if (now() < pausedUntil) { schedule(Math.max(1000, pausedUntil - now())); return 'paused' }
    if (held()) { schedule(); return 'held' }
    inflight = true
    let outcome = 'kept'
    let gone = false // the batch has left for good: taken, refused, or given up on
    let batch = []
    try {
      // One report at a time: one per try would fill the queue it reports on.
      if (!queue.some((e) => isReport(e.record))) sayDropped()
      batch = sending = takeBatch()
      const installId = await getInstallId()
      const token = installId ? await getToken(installId) : undefined
      // A token can take a registration to get. Meanwhile the app may have quit
      // (the batch is in the saved copy), the switch gone off or a meeting begun.
      if (stopped) { outcome = 'stopped'; return outcome }
      if (!isEnabled()) clear()
      if (sending !== batch) { outcome = 'disabled'; return outcome }
      if (held()) { outcome = 'held'; return outcome }
      if (!installId || !token) { outcome = 'no_token'; return outcome }
      let extra = {}
      try { extra = usableHeaders(headers()) } catch { extra = {} }
      for (const k of Object.keys(extra)) if (/^(content-type|x-install-token)$/i.test(k)) delete extra[k]
      let res = null
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { ...extra, 'Content-Type': 'application/json', 'X-Install-Token': token },
          body: JSON.stringify({ install_id: installId, ...batch[0].launch, events: batch.map((e) => e.record) }),
        })
      } catch { res = null }
      const status = res ? Number(res.status) : 0
      const before = unreachable
      unreachable = 0
      if (status >= 200 && status < 300) {
        gone = true; stats.sent += batch.length; outcome = 'sent'
      } else if (status === 429) {
        const retry = Number(res?.headers?.get?.('retry-after')) || 600
        pausedUntil = now() + retry * 1000; outcome = 'paused'
      } else if (status === 401) {
        try { await invalidateToken(installId) } catch { /* best effort */ }
        if (++attempts >= cfg.maxAttempts) { gone = true; stats.failed += batch.length; outcome = 'gave_up' }
      } else if (status >= 400 && status < 500 && !NOT_THE_BATCH.includes(status)) {
        gone = true; stats.refused += batch.length; outcome = 'refused'
      } else {
        unreachable = before + 1
      }
      return outcome
    } catch {
      return 'error'
    } finally {
      inflight = false
      if (sending === batch) { // not cleared meanwhile
        sending = []
        if (gone) {
          if (outcome !== 'sent') for (const e of batch) lose(e.record, 'send_refused')
          attempts = 0; unsaved = true; followSends()
        } else queue = batch.concat(queue)
      }
      backingOff = outcome !== 'sent' && outcome !== 'refused'
      // Replaces a timer an event set meanwhile, so a long queue drains batch after batch.
      if (queue.length) { cancelFlush(); schedule(outcome === 'sent' && queue.length >= cfg.batchSize ? 0 : nextTry()) }
    }
  }

  return {
    enqueue,
    flush,
    /** Send what is queued now. Fire-and-forget. */
    flushNow() { cancelFlush(); return flush() },
    // Final: no timer and no send after this (quit saves what is left).
    stop() { stopped = true; cancelFlush(); if (persistTimer) { clearTimer(persistTimer); persistTimer = null } },
    /** Usage statistics went off: nothing that was waiting is kept, in memory or on disk. */
    clear,
    /** Everything not yet sent, for the next launch, written before returning (quit, crash). */
    saveSync() {
      if (!store) return
      if (!isEnabled()) { clear(); budget?.saveSync(); return }
      sayDropped()
      // Nothing left: no saved copy either (an older one would be sent again).
      if (size()) { store.saveSync(exportState()); unsaved = false; onDisk = true } else { store.clear(); onDisk = false }
      budget?.saveSync()
    },
    /** The records not yet sent, oldest first. */
    snapshot: () => [...sending, ...queue].map((e) => e.record),
    /**
     * What an earlier launch saved, back in front of the queue and under that
     * launch (the server takes events up to 7 days old). The file keeps them
     * until they are sent, however long that takes; only a refusal or a full
     * queue drops one, and both are counted.
     */
    restore(saved) {
      try {
        if (!isEnabled()) { clear(); return 0 }
        const back = []
        for (const l of savedLaunches(saved)) {
          if (!l || !Array.isArray(l.events)) continue
          const from = { app_version: appVersion, platform }
          for (const f of ENVELOPE_FIELDS) if (typeof l.envelope?.[f] === 'string') from[f] = l.envelope[f]
          for (const r of l.events) if (r && typeof r.name === 'string') back.push(entry(r, from))
        }
        if (!back.length) { store?.clear(); return 0 }
        queue = back.concat(queue)
        onDisk = Boolean(store)
        makeRoom()
        schedule()
        armPersist()
        return back.length
      } catch { return 0 }
    },
    size,
    stats: () => ({ ...stats, queue: size() }),
  }
}

/**
 * A main-process error, as a telemetry event: its type, its code (ENOENT,
 * ERR_...), and the first frames as file:line of the bundle (POSIX and Windows
 * paths alike). No message: a message can quote what failed, and the privacy
 * policy says diagnostics never carry anything the user said, saw or typed.
 */
export function mainErrorProps(kind, err) {
  const isError = err instanceof Error
  const code = isError && (typeof err.code === 'string' || typeof err.code === 'number') ? String(err.code).slice(0, 40) : ''
  const frames = !isError ? '' : String(err.stack || '').split('\n').slice(1, 6)
    .map((l) => { const m = l.match(/([^/\\()\s]+\.(?:m?js|cjs|ts)):(\d+)(?::\d+)?/); return m ? `${m[1]}:${m[2]}` : '' })
    .filter(Boolean).join(' < ')
  return { kind, error_type: isError ? (err.name || 'Error') : typeof err, code, frames }
}
