// The desktop telemetry relay, pure half (2026-12-15).
//
// TelemetryService records go to OUR server (natively-api POST
// /v1/telemetry/desktop), which forwards them to Axiom / Sentry / PostHog
// with its own keys. The app ships no telemetry key: anything inside an asar
// can be read, and a packaged app never had the env the direct sinks need, so
// installed copies used to report nothing.
//
// A bounded in-memory queue, sent in batches every `flushMs` or sooner when a
// batch fills. Proof of install: the funnel's signed install token (the same
// one the funnel and Auto Answer uploads send). Never throws, never blocks:
// every send is fire-and-forget behind an in-flight flag.
//
// Outcomes: 2xx sent · 401 / 5xx / network → kept and tried again, at most
// 3 times per batch · 429 → kept, paused for Retry-After · other 4xx → the
// batch can never pass, dropped. A full queue drops its oldest events.
// No platform branches: the electron wiring passes platform and paths in.

export const RELAY_DEFAULTS = Object.freeze({ maxQueue: 1000, batchSize: 100, flushMs: 30_000, maxAttempts: 3 })

export function createDesktopRelay(deps) {
  const {
    endpoint, getInstallId, getToken, fetchImpl, isEnabled = () => true,
    // A 401 means the server no longer accepts this install's token: forget it,
    // so the next try registers again (the funnel client does the same).
    invalidateToken = () => {},
    // Nothing leaves while a meeting runs (the funnel does the same): the
    // records wait and go after it. Keeps the network quiet mid-call.
    shouldPause = () => false,
    appVersion = '', platform = '', now = () => Date.now(),
    setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
    clearTimer = (t) => clearTimeout(t),
  } = deps
  const cfg = { ...RELAY_DEFAULTS, ...(deps.config || {}) }
  let queue = []
  let attempts = 0
  let stopped = false
  let inflight = false
  let timer = null
  let pausedUntil = 0
  const stats = { queued: 0, sent: 0, dropped: 0, failed: 0, refused: 0 }

  function schedule(ms = cfg.flushMs) {
    if (stopped) return
    if (timer) return
    timer = setTimer(() => { timer = null; void flush() }, ms)
  }

  function enqueue(record) {
    try {
      if (!isEnabled() || !record || typeof record.name !== 'string') return
      queue.push(record)
      stats.queued++
      if (queue.length > cfg.maxQueue) { const over = queue.length - cfg.maxQueue; queue.splice(0, over); stats.dropped += over }
      if (queue.length >= cfg.batchSize && !inflight) { if (timer) { clearTimer(timer); timer = null } schedule(0) } else schedule()
    } catch { /* telemetry never breaks the app */ }
  }

  async function flush() {
    if (stopped) return 'stopped'
    if (inflight || queue.length === 0) return 'idle'
    if (now() < pausedUntil) { schedule(Math.max(1000, pausedUntil - now())); return 'paused' }
    if (!isEnabled()) { queue = []; return 'disabled' }
    let hold = false
    try { hold = !!shouldPause() } catch { hold = false }
    if (hold) { schedule(cfg.flushMs); return 'held' }
    inflight = true
    const batch = queue.slice(0, cfg.batchSize)
    let outcome = 'kept'
    try {
      const installId = await getInstallId()
      const token = installId ? await getToken(installId) : undefined
      if (!installId || !token) { outcome = 'no_token'; return outcome }
      let res = null
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Install-Token': token },
          body: JSON.stringify({ install_id: installId, app_version: appVersion, platform, events: batch }),
        })
      } catch { res = null }
      const status = res ? Number(res.status) : 0
      if (status >= 200 && status < 300) {
        queue.splice(0, batch.length); attempts = 0; stats.sent += batch.length; outcome = 'sent'
      } else if (status === 429) {
        const retry = Number(res?.headers?.get?.('retry-after')) || 600
        pausedUntil = now() + retry * 1000; outcome = 'paused'
      } else if (status >= 400 && status < 500 && status !== 401) {
        queue.splice(0, batch.length); attempts = 0; stats.refused += batch.length; outcome = 'refused'
      } else if (status === 401) {
        try { await invalidateToken(installId) } catch { /* best effort */ }
        if (++attempts >= cfg.maxAttempts) { queue.splice(0, batch.length); attempts = 0; stats.failed += batch.length; outcome = 'gave_up' }
      } else if (++attempts >= cfg.maxAttempts) {
        queue.splice(0, batch.length); attempts = 0; stats.failed += batch.length; outcome = 'gave_up'
      }
      return outcome
    } catch {
      return 'error'
    } finally {
      inflight = false
      if (queue.length) schedule(outcome === 'sent' && queue.length >= cfg.batchSize ? 0 : cfg.flushMs)
    }
  }

  return {
    enqueue,
    flush,
    /** Send what is queued now (quit, fatal error). Fire-and-forget. */
    flushNow() { if (timer) { clearTimer(timer); timer = null } return flush() },
    // Final: no timer and no send after this (quit saves what is left).
    stop() { stopped = true; if (timer) { clearTimer(timer); timer = null } },
    /** Everything queued, for a synchronous save to disk at quit or crash (sent at the next launch). */
    snapshot: () => queue.slice(),
    /** Records saved by an earlier run, back in front of the queue (the server takes them up to 7 days old). */
    restore(records) {
      try {
        if (!Array.isArray(records) || !records.length || !isEnabled()) return 0
        const ok = records.filter((r) => r && typeof r.name === 'string').slice(-cfg.maxQueue)
        queue = ok.concat(queue).slice(-cfg.maxQueue)
        schedule()
        return ok.length
      } catch { return 0 }
    },
    size: () => queue.length,
    stats: () => ({ ...stats, queue: queue.length }),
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
