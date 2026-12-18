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
//   memory_high { mem_mb }                 once a run, the first sample past MEMORY_HIGH_MB
//
// The run's first reading is only a baseline: percentCPUUsage is measured since
// the call before, and the first call of a process reports 0. It can still send
// memory_high. A meeting shorter than one heartbeat has no sample: its summary
// says samples: 0 and has no numbers, rather than zeros. Pure: no electron, no
// platform branch.

export const MEMORY_HIGH_MB = 1536

const round1 = (n) => Math.round(n * 10) / 10

/** Peaks and means of the samples added. summary() leaves the numbers out when there is none. */
export function createResourceSummary() {
  let samples = 0
  let memPeak = 0
  let memSum = 0
  let cpuPeak = 0
  let cpuSum = 0
  return {
    add(sample) {
      const memMb = sample?.memMb
      const cpuPct = sample?.cpuPct
      if (!Number.isFinite(memMb) || memMb < 0 || !Number.isFinite(cpuPct) || cpuPct < 0) return
      samples++
      memSum += memMb
      cpuSum += cpuPct
      if (memMb > memPeak) memPeak = memMb
      if (cpuPct > cpuPeak) cpuPeak = cpuPct
    },
    summary() {
      if (!samples) return { samples: 0 }
      return {
        mem_peak_mb: Math.round(memPeak),
        mem_mean_mb: Math.round(memSum / samples),
        cpu_peak_pct: round1(cpuPeak),
        cpu_mean_pct: round1(cpuSum / samples),
        samples,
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
 * @param {{ emit: (name: 'resource_summary' | 'memory_high', props: Record<string, unknown>) => void, memoryHighMb?: number }} deps
 */
export function createResourceMonitor({ emit, memoryHighMb = MEMORY_HIGH_MB }) {
  const run = createResourceSummary()
  let meeting = null
  let memoryHighSent = false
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
        if (baseline) baseline = false
        else { run.add(t); meeting?.add(t) }
        if (!memoryHighSent && t.memMb > memoryHighMb) {
          memoryHighSent = true
          send('memory_high', { mem_mb: t.memMb })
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
