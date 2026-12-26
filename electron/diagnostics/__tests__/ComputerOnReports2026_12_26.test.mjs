// electron/diagnostics/__tests__/ComputerOnReports2026_12_26.test.mjs
//
// The computer on the reports themselves (diagnostics/computerCore.mjs,
// computer.ts): which system, processor, memory and graphics, and how much of
// the memory a model or the app takes. Both systems' branches are run from here
// with their own strings; nothing reads process.platform.

import { test, describe, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import * as esbuild from 'esbuild'
import * as core from '../computerCore.mjs'
import { catalogueEntries, filterByCatalogue, routeByCatalogue } from '../../services/telemetry/catalogueCore.mjs'
import { scrubDiagnosticText } from '../../services/telemetry/scrubCore.mjs'
import { createResourceMonitor } from '../../services/telemetry/resourceCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CATALOGUE = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron/services/telemetry/eventCatalogue.json'), 'utf8'))
const require = createRequire(import.meta.url)
const GB = 1073741824

describe('the computer in five fields', () => {
  test('the system by the name people know it by', () => {
    assert.equal(core.systemName('darwin', '27.0.0'), 'macOS 27.0')
    assert.equal(core.systemName('darwin', '14.4.1'), 'macOS 14.4.1')
    assert.equal(core.systemName('win32', '10.0.26100'), 'Windows 11 (26100)')
    assert.equal(core.systemName('win32', '10.0.22000'), 'Windows 11 (22000)')
    assert.equal(core.systemName('win32', '10.0.19045'), 'Windows 10 (19045)')
    assert.equal(core.systemName('win32', '10.0.20348', 'Windows Server 2022 Datacenter'), 'Windows Server (20348)')
    assert.equal(core.systemName('darwin', undefined), 'macOS')
    assert.equal(core.systemName('win32', 'x'), 'Windows')
    assert.equal(core.systemName('linux', '6.1'), 'other')
  })
  test('the graphics card from what the driver calls itself, on both systems', () => {
    const name = {
      'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)': 'Apple M4',
      'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Version 27.0 (Build 26A428))': 'Apple M4',
      'ANGLE (Intel Inc., ANGLE Metal Renderer: Intel(R) Iris(TM) Plus Graphics 645, Unspecified Version)': 'Intel Iris Plus Graphics 645',
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'NVIDIA GeForce RTX 3060',
      'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x0000A7A0) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'Intel Iris Xe Graphics',
      'ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)': 'AMD Radeon Graphics',
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)': 'software',
      'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'software',
    }
    for (const [said, want] of Object.entries(name)) assert.equal(core.graphicsName(said), want, said)
    for (const none of ['', undefined, null, 42]) assert.equal(core.graphicsName(none), undefined)
  })
  test('memory in whole GB, so computers of one size group together (Windows says 15.7 for 16)', () => {
    const win = core.computerFields({ platform: 'win32', version: '10.0.26100', cpus: Array(12).fill({ model: 'AMD Ryzen 5 5600H with Radeon Graphics         ' }), totalMem: 15.36 * GB, graphics: 'NVIDIA GeForce GTX 1650' })
    assert.deepEqual(win, { system: 'Windows 11 (26100)', cpu_name: 'AMD Ryzen 5 5600H with Radeon Graphics', cpu_threads: 12, ram_gb: 15, gpu_name: 'NVIDIA GeForce GTX 1650' })
    assert.equal(core.computerFields({ platform: 'win32', totalMem: 15.7 * GB }).ram_gb, 16)
    assert.equal(core.computerFields({ platform: 'win32', totalMem: 7.8 * GB }).ram_gb, 8)
    const mac = core.computerFields({ platform: 'darwin', version: '27.0.0', cpus: Array(10).fill({ model: 'Apple M4' }), totalMem: 16 * GB })
    assert.deepEqual(mac, { system: 'macOS 27.0', cpu_name: 'Apple M4', cpu_threads: 10, ram_gb: 16 }, 'no graphics name yet: absent, not empty')
    assert.deepEqual(core.computerFields({ platform: 'win32' }), { system: 'Windows' })
  })
})

describe('a size against the memory installed', () => {
  test('a percentage of it', () => {
    assert.equal(core.ramShare(4693, 8 * GB), 57.3)
    assert.equal(core.ramShare(129, 16 * GB), 0.8)
    assert.equal(core.ramShare(12_800, 16 * GB), 78.1)
    for (const [mb, total] of [[undefined, GB], [-1, GB], [5, 0], [5, undefined], [NaN, GB]]) assert.equal(core.ramShare(mb, total), undefined)
  })
})

describe('how full and how busy the computer is', () => {
  test('macOS: what the system can hand out without closing anything; Windows: free memory, and the page file with it', () => {
    assert.deepEqual(core.memoryFields({ total: 16777216, free: 79216, fileBacked: 4413280, purgeable: 52928 }), { ram_free_gb: 4.3 })
    assert.deepEqual(core.memoryFields({ total: 8 * 1048576, free: 0.6 * 1048576, swapTotal: 12 * 1048576, swapFree: 0.31 * 1048576 }), { ram_free_gb: 0.6, pagefile_free_gb: 0.3 })
    assert.deepEqual(core.memoryFields(undefined), {})
    assert.deepEqual(core.memoryFields({ free: 'x' }), {})
  })
  test('the processor between two readings, all programs together', () => {
    const cpu = (busy, idle) => ({ times: { user: busy, nice: 0, sys: 0, irq: 0, idle } })
    const reads = [[cpu(100, 900), cpu(0, 1000)], [cpu(400, 1100), cpu(100, 1400)], [cpu(400, 1100), cpu(100, 1400)], null]
    const load = core.createCpuLoad(() => reads.shift())
    assert.equal(load(), undefined, 'the first reading has nothing to compare with')
    assert.equal(load(), 40)
    assert.equal(load(), undefined, 'no time went by')
    assert.equal(load(), undefined)
  })
  test('resource_summary says it for the whole computer, next to the app', () => {
    const out = []
    const now = [{ freeGb: 6, cpuPct: undefined }, { freeGb: 3.1, cpuPct: 40 }, { freeGb: 0.7, cpuPct: 95.5 }, { freeGb: 5, cpuPct: 20 }]
    const mon = createResourceMonitor({ emit: (n, p) => out.push(p), computer: () => now.shift() })
    const at = (mb) => [{ type: 'Browser', memory: { workingSetSize: mb * 1024 }, cpu: { percentCPUUsage: 2 } }]
    mon.sample(at(500)); mon.meetingStarted(); mon.sample(at(500)); mon.sample(at(500)); mon.meetingEnded(); mon.sample(at(500)); mon.runEnded()
    const [meeting, run] = out
    assert.deepEqual([meeting.computer_cpu_peak_pct, meeting.computer_cpu_mean_pct, meeting.ram_free_min_gb], [95.5, 67.8, 0.7])
    assert.deepEqual([run.computer_cpu_peak_pct, run.computer_cpu_mean_pct, run.ram_free_min_gb], [95.5, 51.8, 0.7])
  })
  test('a computer that cannot be read leaves the app\'s own numbers alone', () => {
    const out = []
    const mon = createResourceMonitor({ emit: (n, p) => out.push(p), computer: () => { throw new Error('no') } })
    const at = [{ type: 'Browser', memory: { workingSetSize: 500 * 1024 }, cpu: { percentCPUUsage: 2 } }]
    mon.sample(at); mon.sample(at); mon.runEnded()
    assert.equal(out[0].mem_peak_mb, 500)
    assert.ok(!('ram_free_min_gb' in out[0]) && !('computer_cpu_peak_pct' in out[0]))
  })
})

describe('on the reports', () => {
  const PC = { fields: { system: 'Windows 11 (26100)', cpu_name: 'Intel Core i5-1035G1 CPU @ 1.00GHz', cpu_threads: 8, ram_gb: 8, gpu_name: 'Intel UHD Graphics' }, totalMem: 8 * GB }
  const flagged = catalogueEntries(CATALOGUE).filter((e) => e.computer)

  test('every report about a crash, a freeze, memory, a model, a meeting or an answer has the computer on it', () => {
    assert.deepEqual(flagged.map((e) => e.name).sort(), ['ai_setup', 'answer_finished', 'app_start', 'child_gone', 'device_info', 'local_model', 'main_error', 'main_freeze', 'meeting_audio', 'memory_high', 'native_crash',
      'previous_run', 'renderer_gone', 'renderer_unresponsive', 'resource_summary', 'search_setup', 'speech_setup'])
  })
  test('a big model on a small computer reads off one row', () => {
    const { event, droppedFields } = routeByCatalogue({ name: 'local_model', properties: { what: 'loaded', kind: 'stt_whisper', model: 'distil-whisper/distil-large-v3', size_mb: 4100 } }, CATALOGUE, PC)
    assert.deepEqual(droppedFields, [])
    assert.deepEqual(event.properties, { what: 'loaded', kind: 'stt_whisper', model: 'distil-whisper/distil-large-v3', size_mb: 4100, ...PC.fields, ram_share_pct: 50 })
  })
  test('the share is of the field the entry names, and absent without it', () => {
    for (const [name, field] of [['local_model', 'size_mb'], ['memory_high', 'mem_mb'], ['resource_summary', 'mem_peak_mb'], ['previous_run', 'app_mb'], ['ai_setup', 'ollama_size_mb'], ['speech_setup', 'size_mb'], ['search_setup', 'embed_size_mb']]) {
      const e = flagged.find((x) => x.name === name)
      assert.equal(e.ram_share_of, field, name)
      assert.equal(e.fields[field].type, 'number', `${name}.${field}`)
      assert.equal(routeByCatalogue({ name, properties: { [field]: 2048 } }, CATALOGUE, PC).event.properties.ram_share_pct, 25, name)
      assert.ok(!('ram_share_pct' in routeByCatalogue({ name, properties: {} }, CATALOGUE, PC).event.properties), name)
    }
  })
  test('an event without the flag gets nothing, and a caller cannot put these fields on it', () => {
    const { event, droppedFields } = routeByCatalogue({ name: 'meeting_start', properties: { cpu_name: 'x' } }, CATALOGUE, PC)
    assert.deepEqual([event.properties, droppedFields], [{}, ['cpu_name']])
    assert.deepEqual(routeByCatalogue({ name: 'app_start', properties: {} }, CATALOGUE).event.properties, {}, 'no computer known: as before')
  })
  test('the fields are described, collide with none of the event\'s own, and fit the server\'s limits', () => {
    const shared = Object.keys(CATALOGUE.computer_fields)
    assert.deepEqual(shared, ['system', 'cpu_name', 'cpu_threads', 'ram_gb', 'gpu_name', 'ram_share_pct'])
    for (const [f, spec] of Object.entries(CATALOGUE.computer_fields)) assert.ok(['string', 'number'].includes(spec.type) && spec.meaning.length > 10, f)
    for (const e of flagged) {
      assert.deepEqual(shared.filter((f) => f in e.fields), [], e.name)
      assert.ok(Object.keys(e.fields).length + shared.length <= 50, e.name)
    }
    for (const v of Object.values(PC.fields)) if (typeof v === 'string') assert.equal(scrubDiagnosticText(v, 300), v)
  })
  test('the new readings are catalogued where they are sent', () => {
    for (const [name, props] of Object.entries({
      main_freeze: { ram_free_gb: 0.4, pagefile_free_gb: 1 }, child_gone: { ram_free_gb: 0.4, pagefile_free_gb: 1 }, previous_run: { ram_free_gb: 0.4 }, local_model: { ram_free_gb: 1, pagefile_free_gb: 1 },
      memory_high: { ram_free_gb: 1, pagefile_free_gb: 1 }, device_info: { ram_free_gb: 1, pagefile_free_gb: 1 }, resource_summary: { computer_cpu_peak_pct: 1, computer_cpu_mean_pct: 1, ram_free_min_gb: 1 },
      ai_setup: { ollama_loaded_mb: 1, ollama_gpu_pct: 1, ollama_context_tokens: 1, ollama_elsewhere: true }, speech_setup: { size_mb: 1 },
    })) assert.deepEqual(filterByCatalogue({ name, properties: props }, CATALOGUE).droppedFields, [], name)
  })
})

describe('in the app', () => {
  let m
  let dir
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-computer-'))
    const out = path.join(dir, 'bundle.cjs')
    fs.writeFileSync(path.join(dir, 'electron.cjs'), 'module.exports = { app: {} }')
    await esbuild.build({
      stdin: { contents: `export * as computer from './electron/diagnostics/computer'; export { TelemetryService } from './electron/services/telemetry/TelemetryService'; export { LifecycleTracker } from './electron/utils/lifecycleTracker'; export { lastEvents } from './electron/diagnostics/eventTrail';`, resolveDir: ROOT, loader: 'ts' },
      bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent', alias: { electron: path.join(dir, 'electron.cjs') },
    })
    m = require(pathToFileURL(out).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
  })
  const rows = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))

  test('TelemetryService puts this computer on a flagged event, and the graphics name once it is known', () => {
    const logFilePath = path.join(dir, 'a.jsonl')
    const t = new m.TelemetryService({ logFilePath })
    t.track({ name: 'app_start', properties: { platform: 'x', release: '1' } })
    m.computer.noteGraphics('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)')
    t.track({ name: 'local_model', properties: { what: 'loaded', size_mb: 100 } })
    t.track({ name: 'meeting_start' })
    const [start, model, meeting] = rows(logFilePath).map((r) => r.properties)
    assert.equal(start.ram_gb, Math.round(os.totalmem() / GB))
    assert.equal(start.cpu_threads, os.cpus().length)
    assert.ok(!('gpu_name' in start))
    assert.equal(model.gpu_name, 'NVIDIA GeForce RTX 3060')
    assert.equal(model.ram_share_pct, core.ramShare(100, os.totalmem()))
    assert.deepEqual(meeting, {})
  })
  test('the run marker keeps what the computer had left: a third of it gone is worth a write, a flicker is not', () => {
    let freeKb = 6 * 1048576
    process.getSystemMemoryInfo = () => ({ free: freeKb })
    try {
      const t = m.LifecycleTracker.getInstance()
      let writes = 0
      t.previous = null
      t.writeMarker = () => { writes++; t.marker.events = m.lastEvents() } // as the real one does
      const beat = (gb) => { freeKb = gb * 1048576; t.noteBeat(500); return [t.marker.ramFreeGb, writes] }
      assert.deepEqual([6, 5, 3.5, 3.4, 0.6, 0.5, 0.2].map(beat), [[6, 1], [6, 1], [3.5, 2], [3.5, 2], [0.6, 3], [0.6, 3], [0.2, 4]])
    } finally { delete process.getSystemMemoryInfo }
    assert.deepEqual(m.computer.memoryNow(), {}, 'outside Electron: nothing, never a guess')
  })
  test('a window that says nothing, throws or never answers leaves the name out', async () => {
    const win = (executeJavaScript, over = {}) => ({ isDestroyed: () => false, webContents: { isDestroyed: () => false, isLoading: () => false, executeJavaScript }, ...over })
    assert.equal(await m.computer.askWindowForGraphics(win(async () => 'ANGLE (Apple, x)'), 50), 'ANGLE (Apple, x)')
    assert.equal(await m.computer.askWindowForGraphics(win(async () => ''), 50), undefined)
    assert.equal(await m.computer.askWindowForGraphics(win(async () => { throw new Error('gone') }), 50), undefined)
    assert.equal(await m.computer.askWindowForGraphics(win(() => new Promise(() => {})), 20), undefined)
    assert.equal(await m.computer.askWindowForGraphics(win(async () => 'x', { isDestroyed: () => true }), 50), undefined)
    assert.equal(await m.computer.askWindowForGraphics(null, 50), undefined)
  })
})
