// electron/services/__tests__/LocalModelDiagnostics2026_12_26.test.mjs
//
// What the reports say about local models, memory and a run that ended badly:
// local_model, memory_high / resource_summary by part of the app, and
// previous_run. The TypeScript is bundled on its own; no electron, no model.

import { test, describe, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import * as esbuild from 'esbuild'
import { createResourceMonitor, breakdownFromMetrics, MEMORY_STEPS_MB } from '../telemetry/resourceCore.mjs'
import { filterByCatalogue } from '../telemetry/catalogueCore.mjs'
import { scrubDiagnosticText } from '../telemetry/scrubCore.mjs'
import { crashEventProps, childGoneProps } from '../../diagnostics/crashReportsCore.mjs'
import { ANNOTATION_ALLOW } from '../../diagnostics/minidumpCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CATALOGUE = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron/services/telemetry/eventCatalogue.json'), 'utf8'))
const require = createRequire(import.meta.url)
const turn = () => new Promise((r) => setImmediate(r))

let m // the bundled modules
const tracked = []
before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-local-model-'))
  const out = path.join(dir, 'bundle.cjs')
  await esbuild.build({
    stdin: {
      contents: `
        export * as registry from './electron/utils/onnxWorkerShutdown';
        export * as snapshot from './electron/services/telemetry/setupSnapshot';
        export * as previous from './electron/services/telemetry/previousRun';
        export * as trail from './electron/diagnostics/eventTrail';
        export * as search from './electron/rag/searchModelAbout';
        export * as speech from './electron/audio/whisper/speechModelAbout';
        export * as signal from './electron/utils/setupSignal';
        export { telemetryService } from './electron/services/telemetry/TelemetryService';`,
      resolveDir: ROOT, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
    external: ['electron', 'better-sqlite3', 'onnxruntime-node', 'sqlite-vec', 'natively-audio', '@huggingface/transformers', 'node-llama-cpp', 'keytar', 'sharp', '*.node'],
  })
  m = require(out)
  m.telemetryService.track = (e) => { tracked.push(e) }
})

class FakeWorker extends EventEmitter { postMessage() {} }
/** What the event looks like once the catalogue let it through; a dropped field fails. */
function whole(name, properties) {
  const { event, droppedFields } = filterByCatalogue({ name, properties }, CATALOGUE)
  assert.deepEqual(droppedFields, [], name)
  for (const v of Object.values(event.properties)) if (typeof v === 'string') assert.equal(scrubDiagnosticText(v, 300), v)
  return event.properties
}

describe('a local model that loads, fails or dies', () => {
  test('each is told once, with the model and how long it took', async () => {
    const heard = []
    const stop = m.registry.onLocalModelLoad((l) => heard.push(l))
    const w = m.registry.trackOnnxWorker(new FakeWorker(), 'embed')
    m.registry.describeLocalModel(w, m.search.embedModelAbout('nomic-embed-text-v1.5'))
    w.emit('message', { type: 'status', status: { type: 'ready', backend: 'onnx', modelPath: '/Users/John/models' } })
    w.emit('message', { type: 'ready', requestId: 1 })
    w.emit('message', { type: 'error', requestId: 2, error: 'a later request failed' })
    w.emit('exit', 5)
    stop()
    assert.deepEqual(heard.map((l) => [l.what, l.kind, l.about?.id, l.reason, l.exitCode]), [
      ['loaded', 'embed', 'nomic-embed-text-v1.5', undefined, undefined], ['died', 'embed', 'nomic-embed-text-v1.5', 'process_ended', 5],
    ])
    assert.ok(heard[0].about.sizeMb > 50)
    assert.equal(w.listenerCount('message'), 0, 'lets go of the messages once it knows')
    assert.deepEqual(m.registry.liveLocalModelIds(), [])
  })
  test('a worker asked to stop is not a death, and one that never got ready failed', () => {
    const heard = []
    const stop = m.registry.onLocalModelLoad((l) => heard.push([l.what, l.reason]))
    const [ok, bad, gone] = [0, 1, 2].map(() => m.registry.trackOnnxWorker(new FakeWorker(), 'rerank'))
    ok.emit('message', { type: 'ready' }); ok.emit('exit', 0)
    bad.emit('message', { type: 'error', error: 'Protobuf parsing failed: /Users/John/x.onnx' }); bad.emit('exit', 1)
    gone.emit('exit', 3221225477)
    stop()
    assert.deepEqual(heard, [['loaded', undefined], ['failed', 'damaged_file'], ['failed', 'process_ended']])
  })
  test('the reason is one of our words, never the text', () => {
    const w = m.registry.loadFailureWord
    assert.equal(w('std::bad_alloc'), 'memory')
    assert.equal(w('Cannot find package "x" from C:\\Users\\John'), 'runtime_missing')
    assert.equal(w('The specified module could not be found.'), 'runtime_missing')
    assert.equal(w("ENOENT: no such file, open 'C:\\Users\\John\\m.onnx'"), 'file_missing')
    assert.equal(w('gate-refused'), 'no_free_slot')
    assert.equal(w('John went home'), 'other')
  })
  test('two copies of one model in memory are counted, and a llama.cpp one is named without joining the quit wait', () => {
    const about = m.speech.speechModelAbout('John/model')
    assert.equal(about.id, 'custom')
    const a = m.registry.trackOnnxWorker(new FakeWorker(), 'stt_whisper'), b = m.registry.trackOnnxWorker(new FakeWorker(), 'stt_whisper')
    for (const w of [a, b]) m.registry.describeLocalModel(w, { id: 'distil-whisper/distil-large-v3' })
    const g = new FakeWorker()
    m.registry.noteOtherModelWorker(g, 'rerank', m.search.ggufRerankModelAbout('C:\\Users\\John\\own.gguf'))
    assert.deepEqual(m.registry.liveLocalModelIds(), ['custom', 'distil-whisper/distil-large-v3*2'])
    assert.deepEqual(m.registry.liveLocalModelKinds(), ['rerank', 'stt_whisper'])
    assert.equal(m.registry.liveOnnxWorkerCount(), 2)
    for (const w of [a, b, g]) w.emit('exit', 0)
    assert.deepEqual(m.registry.liveLocalModelIds(), [])
  })
  test('the event: a death is an error, a full computer is not; nothing while quitting', async () => {
    const now = { memory: { ram_free_gb: 3.2 }, mainMb: 900 }
    const about = { id: 'Xenova/whisper-tiny', runtime: 'onnx', precision: 'encoder_model=fp32 decoder_model_merged=q8', sizeMb: 60, threads: 4 }
    const died = m.snapshot.localModelEvent({ kind: 'stt_whisper', about, what: 'died', ms: 61_400, reason: 'process_ended', exitCode: 139 }, now)
    assert.deepEqual(whole('local_model', died.properties), { what: 'died', kind: 'stt_whisper', model: 'Xenova/whisper-tiny', runtime: 'onnx', precision: about.precision, size_mb: 60, threads: 4, ran_sec: 61, reason: 'process_ended', exit_code: 139, ram_free_gb: 3.2, main_mb: 900 })
    assert.equal(died.bug, true)
    assert.equal(m.snapshot.localModelEvent({ kind: 'embed', what: 'failed', ms: 5, reason: 'memory' }, now).bug, false)
    let quitting = false
    tracked.length = 0
    const stop = m.snapshot.startLocalModelDiagnostics(() => quitting)
    m.registry.trackOnnxWorker(new FakeWorker(), 'embed').emit('message', { type: 'ready' })
    await turn()
    quitting = true
    m.registry.trackOnnxWorker(new FakeWorker(), 'embed').emit('exit', 9)
    await turn()
    stop()
    assert.deepEqual(tracked.map((e) => [e.name, e.status, e.properties.what]), [['local_model', undefined, 'loaded']])
  })
})

describe('memory by part of the app', () => {
  const proc = (type, mb, name) => ({ type, name, memory: { workingSetSize: mb * 1024 }, cpu: { percentCPUUsage: 1 } })
  const at = (speech) => [proc('Browser', 900), proc('GPU', 100), proc('Tab', 300), proc('Tab', 120), proc('Utility', 40, 'Network Service'), proc('Utility', speech, 'Natively Speech')]
  test('names the part that holds it', () => {
    assert.deepEqual(breakdownFromMetrics(at(5000)), { main_mb: 900, gpu_mb: 100, windows_mb: 420, other_mb: 40, speech_mb: 5000, windows: 2, window_max_mb: 300 })
    assert.deepEqual(breakdownFromMetrics(null), {})
  })
  test('each step once a run with the models loaded; a jump tells the highest; the summary says where the peak was', () => {
    const out = []
    let measured = 0
    const mon = createResourceMonitor({ emit: (n, p) => out.push([n, p]), about: () => ({ models: ['stt_whisper'], model_ids: ['a*2'] }), onHigh: () => { measured++; return { ram_free_gb: 1.5, pagefile_free_gb: 2 } } })
    for (const speech of [10, 300, 9000, 9000, 400, 9000]) mon.sample(at(speech))
    mon.runEnded()
    assert.deepEqual(out.filter(([n]) => n === 'memory_high').map(([, p]) => [p.step_mb, p.speech_mb]), [[1536, 300], [10240, 9000]])
    assert.equal(measured, 2, 'only at a step')
    whole('memory_high', out[0][1])
    const run = out.at(-1)[1]
    assert.deepEqual([run.scope, run.mem_peak_mb, run.speech_mb, run.model_ids], ['run', 10460, 9000, ['a*2']])
    whole('resource_summary', run)
    assert.deepEqual([...MEMORY_STEPS_MB], [1536, 3072, 6144, 10240])
  })
  test('a failing extra reading never loses the event', () => {
    const out = []
    const boom = () => { throw new Error('no') }
    createResourceMonitor({ emit: (n, p) => out.push(p), about: boom, onHigh: boom }).sample(at(2000))
    assert.equal(out[0].speech_mb, 2000)
  })
})

describe('the reports written when it fails', () => {
  test('the last events: fixed names only, no repeats, at most eight', () => {
    m.trail.__resetEventTrailForTests()
    for (const n of ['app_start', 'app_start', 'overlay_visibility', 'John was here', 'meeting_start', ...Array.from({ length: 7 }, (_, i) => `e_${i}`)]) m.trail.noteEvent(n)
    assert.deepEqual(m.trail.lastEvents(), ['meeting_start', 'e_0', 'e_1', 'e_2', 'e_3', 'e_4', 'e_5', 'e_6'])
    assert.match(m.trail.lastEvents().join(','), ANNOTATION_ALLOW.natively_events)
  })
  test('a native crash names the models and the last events; its notes accept no path', () => {
    const summary = { process: 'browser', cpu: 'arm64', exception: 'EXC_CRASH', frames: [], annotations: { natively_meeting: 'yes', natively_models: 'embed', natively_model_ids: 'nomic-embed-text-v1.5,distil-whisper/distil-large-v3*2', natively_events: 'meeting_start,local_model' } }
    const p = crashEventProps(summary, Date.now())
    assert.deepEqual([p.model_ids, p.last_events], [['nomic-embed-text-v1.5', 'distil-whisper/distil-large-v3*2'], ['meeting_start', 'local_model']])
    whole('native_crash', p)
    assert.match(summary.annotations.natively_model_ids, ANNOTATION_ALLOW.natively_model_ids)
    for (const bad of ['C:\\Users\\John', 'a b', 'x@y']) assert.doesNotMatch(bad, ANNOTATION_ALLOW.natively_model_ids)
    const helper = childGoneProps({ type: 'Utility', name: 'Natively Speech', reason: 'crashed', exitCode: 11 }, { meeting: true, modelIds: ['Xenova/whisper-tiny'], lastEvents: ['meeting_start'] })
    assert.deepEqual([helper.service, helper.model_ids, helper.last_events], ['speech', ['Xenova/whisper-tiny'], ['meeting_start']])
    whole('child_gone', helper)
  })
  const marker = { pid: 1, startedAt: 'x', lastEvent: 'app-start', lastEventAt: 'x', quitReason: null, startedUp: true, version: '3.3.4', launchId: '0b9f2f5e-7c5e-4a54-9a59-0a4f6f0c1d2e', models: ['embed'], modelIds: ['nomic-embed-text-v1.5'], rssMb: 4900, appMb: 5600, ramFreeGb: 0.2, events: ['meeting_start'] }
  test('a run that vanished is told with its launch id, models, memory and last events', () => {
    const p = m.previous.previousRunProps(marker, { props: { how: 'vanished', minutes: 12, computer_restarted: false } })
    assert.deepEqual(whole('previous_run', p), { how: 'vanished', minutes: 12, computer_restarted: false, version: '3.3.4', launch: marker.launchId, models: 'embed', model_ids: 'nomic-embed-text-v1.5', main_mb: 4900, app_mb: 5600, ram_free_gb: 0.2, last_events: 'meeting_start' })
  })
  test('a normal end says nothing, unless it was frozen', () => {
    for (const how of ['quit', 'update', 'restart', 'os_shutdown']) assert.equal(m.previous.previousRunProps(marker, { props: { how } }), null, how)
    assert.equal(m.previous.previousRunProps(marker, { props: { how: 'os_shutdown', frozen: true } }).frozen, true)
    // Where it stood when it was ended, only of a run that was frozen then.
    const freeze = { stack: ['CoreAudio:AudioObjectGetPropertyData', 'index.darwin-arm64.node+0x1f0'] }
    assert.equal(whole('previous_run', m.previous.previousRunProps(marker, { props: { how: 'vanished', frozen: true } }, freeze)).frames, freeze.stack.join(','))
    assert.equal(m.previous.previousRunProps(marker, { props: { how: 'vanished' } }, freeze).frames, undefined)
    assert.equal(m.previous.previousRunProps(null, null), null)
  })
})

describe('looking at the setup', () => {
  test('one builder that throws does not stop the others, and a change is told once', async () => {
    tracked.length = 0
    let ram = 8
    const builders = { device_info: () => ({ ram_gb: ram }), ai_setup: () => { throw new Error('no') }, search_setup: async () => ({ files: 2 }) }
    await m.snapshot.lookAtSetup({}, builders)
    await m.snapshot.lookAtSetup({}, builders)
    ram = 16
    await m.snapshot.lookAtSetup({}, builders)
    assert.deepEqual(tracked.map((e) => [e.name, e.properties.when]), [['device_info', 'launch'], ['search_setup', 'launch'], ['device_info', 'changed']])
  })
  test('a save tells the listener, and without one it is nothing', () => {
    let n = 0
    m.signal.onSetupChanged(() => { n++ })
    m.signal.tellSetupChanged()
    m.signal.onSetupChanged(undefined)
    m.signal.tellSetupChanged()
    assert.equal(n, 1)
  })
})
