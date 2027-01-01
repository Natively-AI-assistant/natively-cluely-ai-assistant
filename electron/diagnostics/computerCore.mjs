// The computer, on the reports themselves (2026-12-26).
//
// "12 GB of memory" or "the speech model took 40 s" means one thing on a 64 GB
// desktop and another on an 8 GB laptop. device_info has the computer once a
// launch, but it is another event: every question needed a join. So each report
// whose catalogue entry says `computer: true` carries the same five fields
// (system, cpu_name, cpu_threads, ram_gb, gpu_name) and, when it has a size in
// it, ram_share_pct: that size against the memory installed. TelemetryService
// adds them; no sender has to.
//
// Also the two cheap readings of the moment: how much memory the system could
// still hand out, and how busy the processor is with every program together.
//
// Makers' names and numbers only: never the computer's name, a user's name or a
// serial number. Pure: the platform and the readings come in.
//
// No .d.mts beside it: tsc would then leave this file out of the trees some tests
// compile, and TelemetryService loads it (as catalogueCore.mjs, the same way).

const GB = 1073741824
const round1 = (n) => Math.round(n * 10) / 10
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))

/**
 * A processor, computer or graphics model as its maker names it, plain characters only.
 * @param {unknown} v @returns {string | undefined}
 */
export const hardwareName = (v) => (typeof v === 'string' ? v.replace(/\((R|TM)\)/gi, '').replace(/[^A-Za-z0-9 .,@+-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || undefined : undefined)

/**
 * "macOS 27.0", "Windows 11 (26100)": the name people know, and on Windows the
 * build. Windows 11 still calls itself 10.0; it starts at build 22000.
 * @param {NodeJS.Platform} platform @param {string} [version] process.getSystemVersion() @param {string} [edition] os.version()
 */
export function systemName(platform, version, edition = '') {
  const v = /^\d+(\.\d+){1,3}/.exec(String(version ?? ''))?.[0]
  switch (platform) {
    case 'darwin':
      return v ? `macOS ${v.replace(/^(\d+\.\d+)\.0$/, '$1')}` : 'macOS'
    case 'win32': {
      const build = Number(v?.split('.')[2])
      if (!Number.isInteger(build)) return 'Windows'
      return `Windows ${/server/i.test(edition) ? 'Server' : build >= 22000 ? '11' : '10'} (${build})`
    }
    default:
      return 'other'
  }
}

/**
 * The graphics card's name from WebGL's renderer text:
 *   macOS    ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)
 *   Windows  ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)
 * 'software': no graphics card draws the windows.
 * @param {unknown} renderer @returns {string | undefined}
 */
export function graphicsName(renderer) {
  if (typeof renderer !== 'string' || !renderer) return undefined
  if (/swiftshader|llvmpipe|basic render/i.test(renderer)) return 'software'
  const name = /Metal Renderer: ([^,]+)/i.exec(renderer)?.[1] ?? /^ANGLE \([^,]+, (.+?)(?: \(0x[0-9a-f]+\)| Direct3D|,|\)$)/i.exec(renderer)?.[1] ?? renderer
  return hardwareName(name)
}

/**
 * The five fields. Memory in whole GB: Windows keeps some for itself and says
 * 15.7 for 16, and computers of one size should count as one.
 * @param {{ platform: NodeJS.Platform, version?: string, edition?: string, cpus?: Array<{ model?: string }>, totalMem?: number, graphics?: string }} c
 * @returns {{ system?: string, cpu_name?: string, cpu_threads?: number, ram_gb?: number, gpu_name?: string }}
 */
export function computerFields({ platform, version, edition, cpus, totalMem, graphics }) {
  return defined({
    system: systemName(platform, version, edition),
    cpu_name: hardwareName(cpus?.[0]?.model),
    cpu_threads: cpus?.length || undefined,
    ram_gb: totalMem > 0 ? Math.round(totalMem / GB) : undefined,
    gpu_name: graphics || undefined,
  })
}

/**
 * `mb` as a percentage of the memory installed (bytes), or undefined.
 * @param {any} mb @param {any} totalMem @returns {number | undefined}
 */
export function ramShare(mb, totalMem) {
  return Number.isFinite(mb) && mb >= 0 && totalMem > 0 ? round1((mb * 1048576 * 100) / totalMem) : undefined
}

/**
 * From process.getSystemMemoryInfo() (KB). ram_free_gb: what the system can hand
 * out without closing or squeezing anything. macOS keeps nearly nothing "free":
 * its file cache and purgeable memory count too. pagefile_free_gb (Windows): what
 * programs can still ask for, memory and page file together; near 0, they fail to
 * get memory although some is free.
 * @param {any} info @returns {{ ram_free_gb?: number, pagefile_free_gb?: number }}
 */
export function memoryFields(info) {
  const gb = (kb) => (Number.isFinite(kb) && kb >= 0 ? round1(kb / 1048576) : undefined)
  if (!Number.isFinite(info?.free)) return {}
  return defined({ ram_free_gb: gb(info.free + (info.fileBacked || 0) + (info.purgeable || 0)), pagefile_free_gb: info.swapTotal > 0 ? gb(info.swapFree) : undefined })
}

/**
 * How busy the processor was since the call before, every program together, in
 * percent of the whole computer. `read`: os.cpus.
 * @param {() => Array<{ times?: object }> | null | undefined} read @returns {() => number | undefined}
 */
export function createCpuLoad(read) {
  let last = null
  return () => {
    const now = { idle: 0, all: 0 }
    for (const c of read() || []) for (const [k, ms] of Object.entries(c?.times || {})) { now.all += ms; if (k === 'idle') now.idle += ms }
    const before = last
    last = now
    const all = before ? now.all - before.all : 0
    return all > 0 ? round1(Math.min(100, Math.max(0, (100 * (all - (now.idle - before.idle))) / all))) : undefined
  }
}
