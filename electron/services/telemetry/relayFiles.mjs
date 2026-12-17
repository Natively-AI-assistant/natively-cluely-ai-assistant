// The telemetry relay's two small files under userData (2026-12-17): what is
// still queued (telemetry_outbox.json) and how much of today's budget of
// routine events is used (telemetry_budget.json). Pure: the file system, the
// clock and the timers are passed in, so both platforms run the same code.

/**
 * One JSON file, always replaced whole: written to a temp file, then renamed,
 * so a crash or a force quit leaves either the old copy or the new one.
 *
 * `save` writes without blocking, never two at once; a save asked for while one
 * runs is done after it, with the state of that moment. `saveSync` and `clear`
 * win over a save still on its way: its rename is checked and made in one step,
 * so an older copy never lands after a quit, and nothing lands after a clear.
 *
 * No method throws. A rename Windows refuses (an antivirus has the file open)
 * keeps the last good copy and resolves false: the caller tries again later.
 */
export function createJsonFile({ file, fs }) {
  const tmp = `${file}.tmp`
  const syncTmp = `${file}.sync.tmp`
  let epoch = 0
  let again = false
  let running = null
  const remove = (f) => { try { fs.rmSync(f, { force: true }) } catch { /* gone, or held open: the next load removes a temp file */ } }

  async function writeLoop(read) {
    let ok = true
    while (again) {
      again = false
      const started = epoch
      try {
        await fs.promises.writeFile(tmp, JSON.stringify(read()), 'utf8')
        if (started === epoch) fs.renameSync(tmp, file)
        else await fs.promises.rm(tmp, { force: true })
        ok = true
      } catch {
        ok = false
        remove(tmp)
      }
    }
    return ok
  }

  return {
    /** Write what `read()` returns, off the main thread. Resolves to whether the newest state is on disk. */
    save(read) {
      again = true
      running ??= writeLoop(read).finally(() => { running = null })
      return running
    },
    /** Write now, before returning (quit, crash). */
    saveSync(state) {
      epoch++
      again = false
      try {
        const body = JSON.stringify(state)
        try { fs.writeFileSync(syncTmp, body, 'utf8'); fs.renameSync(syncTmp, file) } catch { remove(syncTmp); fs.writeFileSync(file, body, 'utf8') }
      } catch { /* best effort: never from a quit or crash path */ }
    },
    clear() {
      epoch++
      again = false
      for (const f of [file, tmp, syncTmp]) remove(f)
    },
    /** What is saved, or null. A damaged file is removed, and so is what a killed write left behind. */
    load() {
      for (const f of [tmp, syncTmp]) remove(f)
      let text
      try { text = fs.readFileSync(file, 'utf8') } catch { return null }
      try { return JSON.parse(text) ?? null } catch { remove(file); return null }
    },
  }
}

const two = (n) => String(n).padStart(2, '0')

/**
 * At most `limit` routine events a day for this install, across restarts. The
 * day is the machine's local calendar day. The count is kept in memory and
 * written shortly after it changes (and at quit), so an event costs no disk
 * access; a file that cannot be read counts as nothing used.
 */
export function createDailyBudget({
  file, fs, limit = 150, now = () => Date.now(), writeDelayMs = 2_000,
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
  clearTimer = (t) => clearTimeout(t),
}) {
  const store = createJsonFile({ file, fs })
  let used = null // { day, count }, read at the first routine event
  let unsaved = false
  let timer = null
  const state = () => ({ v: 1, ...used })
  const today = () => { const d = new Date(now()); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` }
  const cancel = () => { if (timer) { clearTimer(timer); timer = null } }

  function read() {
    const s = store.load()
    return s && typeof s.day === 'string' && Number.isInteger(s.count) && s.count >= 0 ? { day: s.day, count: s.count } : { day: '', count: 0 }
  }

  return {
    /** Use one. False when today's are gone. */
    take() {
      used ??= read()
      const day = today()
      if (used.day !== day) used = { day, count: 0 }
      if (used.count >= limit) return false
      used.count++
      unsaved = true
      timer ??= setTimer(() => {
        timer = null
        // Unsaved until it has landed, so a quit during the write still saves it.
        void store.save(state).then((ok) => { if (ok && !timer) unsaved = false })
      }, writeDelayMs)
      return true
    },
    saveSync() { cancel(); if (used && unsaved) { unsaved = false; store.saveSync(state()) } },
    clear() { cancel(); used = null; unsaved = false; store.clear() },
  }
}
