// Memory and CPU per meeting and per run (2026-12-17, plan C3).
//
// The stability heartbeat in main.ts already reads app.getAppMetrics() every 30 s
// for its log line. That same array is summed here (sample): every process of the
// app (main, GPU, each window, utilities), memory.workingSetSize in KB and
// cpu.percentCPUUsage, which Electron divides by the processor count: each is a
// share of the whole machine, so the sum stays at or under about 100 (25 on an
// 8-core machine is about two cores busy). No timer and no getAppMetrics call of its own.
//
//   resource_summary { scope: 'meeting' }  when a meeting ends, before its id goes
//   resource_summary { scope: 'run' }      when the app quits, restarts or Windows ends the session
//   memory_high { step_mb, mem_mb, … }     once a run for each of MEMORY_STEPS_MB, at the first sample past it
//
// 2026-12-26: both also say WHERE the memory is (breakdownFromMetrics: the app's
// own process, graphics, windows, the speech model's process, …) and which local
// models were loaded (`about`), at the reading that passed a step and at the
// peak. "12 GB" alone never said whether a model or a window held it.
//
// And what the whole COMPUTER was doing (`computer`, diagnostics/computerCore.mjs):
// how busy its processor was with every program together and how little memory was
// left. A slow app on a computer that something else filled is not our leak.
//
// The run's first reading is only a baseline: percentCPUUsage is measured since
// the call before, and the first call of a process reports 0. It can still send
// memory_high. A meeting shorter than one heartbeat has no sample: its summary
// says samples: 0 and has no numbers, rather than zeros. Pure: no electron, no
// platform branch.

export const MEMORY_HIGH_MB = 1536
/** Each is told once a run; a reading past several tells the highest only. */
export const MEMORY_STEPS_MB = Object.freeze([MEMORY_HIGH_MB, 3072, 6144, 10240])

const round1 = (n) => Math.round(n * 10) / 10

/** The app's own helpers by the name they were started with (utilityProcess serviceName, the same on both systems). */
const HELPER_FIELD = new Map([['Natively Speech', 'speech_mb'], ['Natively Search', 'search_mb'], ['Natively Auto Answer', 'auto_answer_mb']])

/**
 * Where the memory is, from the same app.getAppMetrics(): MB per part of the
 * app. A part that does not run is absent. window_max_mb: the largest window.
 */
export function breakdownFromMetrics(metrics) {
  if (!Array.isArray(metrics)) return {}
  const kb = {}
  let windows = 0
  let largest = 0
  for (const m of metrics) {
    const ws = m?.memory?.workingSetSize
    if (typeof ws !== 'number' || !Number.isFinite(ws) || ws < 0) continue
    const field = m.type === 'Browser' ? 'main_mb' : m.type === 'GPU' ? 'gpu_mb' : m.type === 'Tab' ? 'windows_mb' : HELPER_FIELD.get(String(m.name || '')) || 'other_mb'
    kb[field] = (kb[field] || 0) + ws
    if (m.type === 'Tab') { windows++; if (ws > largest) largest = ws }
  }
  const out = {}
  for (const [k, v] of Object.entries(kb)) out[k] = Math.round(v / 1024)
  if (windows) { out.windows = windows; out.window_max_mb = Math.round(largest / 1024) }
  return out
}

/** Peaks and means of the samples added. summary() leaves the numbers out when there is none. */
export function createResourceSummary() {
  let samples = 0
  let memPeak = 0
  let memSum = 0
  let cpuPeak = 0
  let cpuSum = 0
  let atPeak = {}
  let busyPeak = 0
  let busySum = 0
  let busyCount = 0
  let freeMin = Infinity
  return {
    add(sample) {
      const memMb = sample?.memMb
      const cpuPct = sample?.cpuPct
      if (!Number.isFinite(memMb) || memMb < 0 || !Number.isFinite(cpuPct) || cpuPct < 0) return
      samples++
      memSum += memMb
      cpuSum += cpuPct
      if (memMb > memPeak) { memPeak = memMb; atPeak = typeof sample.detail === 'function' ? sample.detail() : {} }
      if (cpuPct > cpuPeak) cpuPeak = cpuPct
      const { cpuPct: busy, freeGb } = sample.computer || {}
      if (Number.isFinite(busy)) { busyCount++; busySum += busy; if (busy > busyPeak) busyPeak = busy }
      if (Number.isFinite(freeGb) && freeGb < freeMin) freeMin = freeGb
    },
    summary() {
      if (!samples) return { samples: 0 }
      return {
        mem_peak_mb: Math.round(memPeak),
        mem_mean_mb: Math.round(memSum / samples),
        cpu_peak_pct: round1(cpuPeak),
        cpu_mean_pct: round1(cpuSum / samples),
        samples,
        ...(busyCount ? { computer_cpu_peak_pct: round1(busyPeak), computer_cpu_mean_pct: round1(busySum / busyCount) } : {}),
        ...(freeMin < Infinity ? { ram_free_min_gb: freeMin } : {}),
        ...atPeak,
      }
    },
  }
}

/**
 * Every process of app.getAppMetrics() summed: { memMb, cpuPct }, or null when
 * no process reported its memory. A process without a number is left out.
 */
export function totalsFromMetrics(metrics) {
  if (!Array.isArray(metrics)) return null
  let kb = 0
  let cpu = 0
  let counted = 0
  for (const m of metrics) {
    const ws = m?.memory?.workingSetSize
    if (typeof ws === 'number' && Number.isFinite(ws) && ws >= 0) { kb += ws; counted++ }
    const pct = m?.cpu?.percentCPUUsage
    if (typeof pct === 'number' && Number.isFinite(pct) && pct >= 0) cpu += pct
  }
  if (!counted) return null
  return { memMb: Math.round(kb / 1024), cpuPct: round1(cpu) }
}

/**
 * The run's monitor. sample(metrics) on each heartbeat; meetingStarted() and
 * meetingEnded() around a meeting; runEnded() at the exit (it ends a meeting
 * still running first). Each summary is sent once. Never throws.
 *
 * @param {{ emit: (name: 'resource_summary' | 'memory_high', props: Record<string, unknown>) => void, about?: () => Record<string, unknown>, onHigh?: () => Record<string, unknown>, computer?: () => { cpuPct?: number, freeGb?: number }, steps?: readonly number[] }} deps
 * `about`: what else to say at a peak or a step (the models loaded). `onHigh`: more, for a step only. `computer`: the whole computer now, read at every sample
 */
export function createResourceMonitor({ emit, about = () => ({}), onHigh = () => ({}), computer = () => ({}), steps = MEMORY_STEPS_MB }) {
  const run = createResourceSummary()
  let meeting = null
  let stepSent = 0
  let runSent = false
  let baseline = true
  const send = (name, props) => { try { emit(name, props) } catch { /* diagnostics never break the app */ } }
  const endMeeting = () => {
    if (!meeting) return
    const m = meeting
    meeting = null
    send('resource_summary', { scope: 'meeting', ...m.summary() })
  }
  return {
    sample(metrics) {
      try {
        if (runSent) return
        const t = totalsFromMetrics(metrics)
        if (!t) return
        let whole = {}
        try { whole = computer() || {} } catch { /* the app's own numbers still count */ }
        // Read at most once a sample, and only when something is told or a peak moves.
        let read = null
        const detail = () => {
          if (!read) { try { read = { ...breakdownFromMetrics(metrics), ...about() } } catch { read = breakdownFromMetrics(metrics) } }
          return read
        }
        if (baseline) baseline = false
        else { run.add({ ...t, detail, computer: whole }); meeting?.add({ ...t, detail, computer: whole }) }
        const step = steps.filter((mb) => t.memMb > mb).pop() || 0
        if (step > stepSent) {
          stepSent = step
          let more = {}
          try { more = onHigh() } catch { /* the reading still goes */ }
          send('memory_high', { step_mb: step, mem_mb: t.memMb, ...detail(), ...more })
        }
      } catch { /* a heartbeat never breaks */ }
    },
    meetingStarted() {
      // A meeting that never ended (its start failed) is dropped, not sent under the new meeting's id.
      try {
        if (runSent) return
        meeting = createResourceSummary()
      } catch { /* diagnostics only */ }
    },
    meetingEnded() {
      try { endMeeting() } catch { /* diagnostics only */ }
    },
    runEnded() {
      try {
        endMeeting()
        if (runSent) return
        runSent = true
        send('resource_summary', { scope: 'run', ...run.summary() })
      } catch { /* never in the way of the exit */ }
    },
  }
}
