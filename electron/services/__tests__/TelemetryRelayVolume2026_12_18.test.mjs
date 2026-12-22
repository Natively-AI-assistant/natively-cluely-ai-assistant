// The final fix wave of proper logging (2026-12-18): what reaches our server, how
// much of it, and what the server sends to Sentry.
//
//   F1  answer_finished replaces the per-answer milestones on the relay (spec): every
//       milestone that reports no failure, and Auto Answer's per-pause events, stay in
//       the local log. A heavy day stays far below the server's 5,000 per install, and
//       a full queue keeps answer_finished, meeting_audio and resource_summary longest
//       after the failures.
//   F2  a normal answer-quality outcome whose name says "fail" is expected, so the
//       server's Sentry filter (name has error|fail|crash|reject) skips it; every
//       failure-shaped name is either expected or a real fault, by name, here.
//   F3  no catalogue field carries a hash: the résumé and job description hashes are
//       gone from profile_evidence_diagnostics.
//   M1  a 404, 408 or 421 from the API host is tried again like a 5xx.
//   M2  displays_changed, renderer_unresponsive and renderer_responsive: 20 a launch.
//   M3  turning Usage statistics off and on keeps the day's routine budget.
//
// Pure: catalogue, queue and files modules as they are, TelemetryService bundled with
// esbuild in-process (as TelemetryCatalogue2026_12_17 does), a disk in memory, a fake
// clock. The server's own validator and forwarder run when NATIVELY_API_DIR (or the
// natively-api folder) has them.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { catalogueEntries, catalogueEntry, routeByCatalogue } from '../telemetry/catalogueCore.mjs'
import { createDesktopRelay, isFailureEvent } from '../telemetry/desktopRelayCore.mjs'
import { createDailyBudget, createJsonFile } from '../telemetry/relayFiles.mjs'
import { createWindowSignals } from '../telemetry/windowsShortcutsCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CATALOGUE = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron/services/telemetry/eventCatalogue.json'), 'utf8'))
const ENTRIES = catalogueEntries(CATALOGUE)
const entry = (name) => catalogueEntry(name, CATALOGUE)
const relayed = (name) => routeByCatalogue({ name, properties: {} }, CATALOGUE).relay
const MILESTONE = /One milestone of an answer request/

// ── The decisions, by name (the report lists these) ──────────────────────────

/** Answer milestones that still go to our server: each reports something that went wrong. */
const KEPT_MILESTONES = [
  'degraded_context', 'provider_timeout', 'fallback_answer_used',
  'answer_regeneration_failed', 'validation_failed', 'code_verify_failed', 'code_correction_error', 'code_verify_error',
]
/** Per-answer or per-pause events that are not milestones and stay in the local log. */
const LOCAL_ONLY_OTHERS = [
  'llm_first_token_latency', 'llm_completed',
  'provider_race_started', 'provider_race_won',
  'rag_query', 'rag_hit', 'rag_miss', 'rag_confidence', 'pi_doc_grounded_retrieval_summary',
  'auto_answer_candidate', 'auto_answer_ignored', 'auto_answer_judged', 'auto_answer_decision', 'auto_answer_feedback',
]
/** Failure-shaped names (the server's rule) that are a normal outcome: expected, never Sentry. */
const EXPECTED_FAILURE_NAMES = ['answer_regeneration_failed', 'validation_failed', 'code_verify_failed', 'stt_failover']
/** Failure-shaped names that are a real fault: Sentry may hear of them (a caller can still mark one event expected). */
const FAULT_NAMES = [
  'update_error', 'main_error', 'renderer_error', 'post_call_summary_failed', 'stt_error', 'relay_failed',
  'provider_error', 'code_correction_error', 'code_verify_error', 'capture_failed',
  // 2026-12-22: a native crash read from its dump (electron/diagnostics/crashReports.ts).
  'native_crash',
]
/** The server's isErrorShaped, by name (lib/desktopTelemetry.js). */
const SERVER_FAILURE_NAME = /error|fail|crash|reject/
/** Events the server sends to PostHog (lib/desktopTelemetry.js POSTHOG_EVENTS, 70fb98b). */
const POSTHOG_EVENTS = [
  'app_start', 'meeting_start', 'meeting_stop', 'mode_selected', 'mode_switched',
  'provider_fallback', 'provider_error', 'stt_error', 'stt_reconnect', 'relay_failed',
  'relay_fallback_used', 'screen_context_error', 'post_call_summary_completed',
  'post_call_summary_failed', 'dynamic_action_accepted', 'dynamic_action_dismissed',
  'main_error', 'speech_failed',
]

describe('F1: answer_finished replaces the per-answer milestones on the relay', () => {
  test('every answer milestone is local only, unless it reports a failure', () => {
    const milestones = ENTRIES.filter((e) => MILESTONE.test(e.tells)).map((e) => e.name)
    assert.ok(milestones.length >= 39, `the milestones are found (${milestones.length})`)
    for (const name of KEPT_MILESTONES) assert.ok(milestones.includes(name), `${name} is a milestone`)
    for (const name of milestones) {
      if (KEPT_MILESTONES.includes(name)) assert.equal(relayed(name), true, `${name} still goes`)
      else assert.equal(relayed(name), false, `${name} is relay: false`)
    }
  })

  test('Auto Answer\'s per-pause events, the race and the per-question file search are local only', () => {
    for (const name of LOCAL_ONLY_OTHERS) {
      assert.ok(entry(name), `${name} is catalogued`)
      assert.equal(relayed(name), false, `${name} is relay: false`)
    }
  })

  test('what still goes: answer_finished, auto_answer_decided, every failure-shaped event, and every event the server gives PostHog', () => {
    for (const name of ['answer_finished', 'answer_waiting', 'auto_answer_decided', 'meeting_audio', 'resource_summary']) assert.equal(relayed(name), true, name)
    for (const e of ENTRIES) if (SERVER_FAILURE_NAME.test(e.name)) assert.equal(relayed(e.name), true, `${e.name} is a failure and still goes`)
    for (const name of POSTHOG_EVENTS) if (entry(name)) assert.equal(relayed(name), true, `${name} is a PostHog event`)
  })

  test('nothing local-only is routine (routine is a relay limit)', () => {
    for (const e of ENTRIES) if (e.relay === false) assert.notEqual(e.routine, true, e.name)
  })
})

describe('F1: a full queue drops routine, then ordinary, then the three summaries, then failures', () => {
  test('the order, with a queue of five', () => {
    const relay = createDesktopRelay({
      endpoint: 'https://api.example/v1/telemetry/desktop', getInstallId: () => 'i', getToken: () => 't',
      fetchImpl: async () => ({ status: 200 }), setTimer: () => 0, clearTimer: () => {},
      shouldPause: () => true, isRoutine: (n) => n === 'overlay_visibility', config: { maxQueue: 5 },
    })
    const r = (name, n, extra = {}) => relay.enqueue({ name, timestamp: '2026-12-18T10:00:00.000Z', properties: { n }, ...extra })
    r('stt_error', 1, { status: 'error' })
    r('answer_finished', 2)
    r('rag_lexical_fallback', 3)
    r('meeting_audio', 4)
    r('overlay_visibility', 5)
    r('resource_summary', 6) // full: the routine one goes
    assert.deepEqual(relay.snapshot().map((e) => e.properties.n), [1, 2, 3, 4, 6])
    r('capture_started', 7) // the oldest ordinary goes (3), then 7 is the only ordinary
    assert.deepEqual(relay.snapshot().map((e) => e.properties.n), [1, 2, 4, 6, 7])
    r('main_error', 8, { status: 'error' }) // the ordinary 7 goes before any summary
    assert.deepEqual(relay.snapshot().map((e) => e.properties.n), [1, 2, 4, 6, 8])
    r('stt_error', 9, { status: 'error' }) // no ordinary left: the oldest summary (answer_finished 2)
    assert.deepEqual(relay.snapshot().map((e) => e.properties.n), [1, 4, 6, 8, 9])
    r('relay_failed', 10)
    r('provider_error', 11, { status: 'error' })
    r('renderer_error', 12) // the summaries are gone, oldest first; then the oldest failure
    assert.deepEqual(relay.snapshot().map((e) => e.properties.n), [8, 9, 10, 11, 12])
  })

  test('a failed answer_finished (error fields) is a failure, as before', () => {
    assert.equal(isFailureEvent({ name: 'answer_finished', properties: { outcome: 'failed', error_type: 'Error' } }), true)
    assert.equal(isFailureEvent({ name: 'answer_finished', properties: { outcome: 'answered' } }), false)
  })
})

// ── A heavy day, end to end ──────────────────────────────────────────────────

function memFs() {
  const files = new Map()
  const missing = (f) => Object.assign(new Error(`ENOENT ${f}`), { code: 'ENOENT' })
  return {
    files,
    readFileSync(f) { if (!files.has(f)) throw missing(f); return files.get(f) },
    writeFileSync(f, d) { files.set(f, d) },
    renameSync(a, b) { if (!files.has(a)) throw missing(a); files.set(b, files.get(a)); files.delete(a) },
    rmSync(f) { files.delete(f) },
    promises: { async writeFile(f, d) { files.set(f, d) }, async rm(f) { files.delete(f) } },
  }
}
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)) }

async function loadTelemetryService() {
  const result = await build({
    entryPoints: [path.join(ROOT, 'electron/services/telemetry/TelemetryService.ts')],
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-volume-'))
  const out = path.join(dir, 'TelemetryService.mjs')
  fs.writeFileSync(out, result.outputFiles[0].text)
  return import(pathToFileURL(out).href)
}

function findServerLib() {
  const apiDir = process.env.NATIVELY_API_DIR ? path.resolve(process.env.NATIVELY_API_DIR) : path.join(ROOT, 'natively-api')
  const lib = path.join(apiDir, 'lib', 'desktopTelemetry.js')
  return fs.existsSync(lib) ? lib : null
}

const INSTALL = '3f1c2a9e-1111-4222-8333-444455556666'
const meetingUuid = (m) => `c2d5e8f1-aaaa-4bbb-8ccc-${String(m).padStart(12, '0')}`

/** The events of one answer, as the emit sites send them (IntelligenceEngine, ipcHandlers, LLMHelper, verifyCodingAnswer). */
function answerEvents(i) {
  const ev = []
  const m = (name, properties = {}, extra = {}) => ev.push({ name, properties: { source: 'what_to_answer', requestId: `pi_${i}`, ...properties }, ...extra })
  const typed = i % 10 < 3 // 30% typed or chat, 70% What to answer (a press or Auto Answer)
  const auto = !typed && i % 10 >= 7
  if (typed) {
    m('question_submitted'); m('intent_classified'); m('answer_type_selected'); m('context_selected')
    m('profile_evidence_diagnostics', { activeResumeHash: 'a1b2c3d4e5f60708', activeJDHash: '0807f6e5d4c3b2a1', jdEvidenceCount: 2 })
    m('profile_evidence_selected')
    m('rag_query'); m('rag_hit'); m('rag_confidence'); m('pi_doc_grounded_retrieval_summary')
    m('provider_race_started'); m('provider_race_won')
    if (i % 20 === 0) m('coding_followup_resolved')
  } else {
    m('what_to_answer_clicked'); m('transcript_window_loaded'); m('latest_question_extracted'); m('intent_classified')
    m('answer_type_selected'); m('context_selected'); m('context_build_completed')
  }
  if (i % 20 === 7) m('degraded_context', { reason: 'grounding_timeout' }) // 5%
  m('provider_request_started')
  const timedOut = i % 33 === 5 // 3%
  if (timedOut) {
    m('provider_timeout', { budgetMs: 9000 })
    m('answer_regeneration_started')
    if (i % 2) m('answer_regeneration_succeeded')
    else { m('answer_regeneration_failed', { attempted: true }); m('fallback_answer_used', { reason: 'timeout' }) }
  }
  m('first_useful_token'); m('first_visible_text'); m('response_completed')
  ev.push({ name: 'llm_first_token_latency', properties: { model: 'gemini-3.8-flash' } }, { name: 'llm_completed', properties: { model: 'gemini-3.8-flash' } })
  m('validation_started')
  m('validation_completed', { ok: true }); m('validation_completed', { ok: true }); m('validation_completed', { ok: true })
  if (i % 10 === 4) { m('validation_failed', { missingSections: 1 }); m('repair_used', { answerType: 'coding_question_answer' }) } // 10%
  if (i % 7 === 0) m('claim_verifier_skipped', { reason: 'no_claims' })
  if (!typed) { m('wta_diversity_guard_checked'); m('code_syntax_checked'); m('ui_render_completed') }
  if (i % 5 === 1) { // 20% coding answers: the code is run in the background
    m('code_verify_started'); m('tests_extracted'); m('code_executed')
    if (i % 15 === 1) { m('code_verify_failed', { language: 'python' }); m('code_correction_used'); m('code_correction_reverified') } else m('code_verify_passed', { language: 'python' })
  }
  if (i % 50 === 9) ev.push({ name: 'provider_error', status: 'error', properties: { stage: 'race_exhausted', error_type: 'Error' } }) // 2%
  if (i % 25 === 3) ev.push({ name: 'answer_waiting', properties: { request_id: `pi_${i}`, waited_ms: 15000 } }) // 4%
  ev.push({ name: 'answer_finished', properties: { request_id: `pi_${i}`, trigger: typed ? 'typed' : auto ? 'auto_answer' : 'press', route: 'natively', total_ms: 2400, outcome: 'answered' } })
  return ev
}

/** One Auto Answer meeting's pauses: the many it ignores, the candidates the decider and judge rule on, the answers it starts. */
function autoAnswerEvents(m, { ignored = 160, candidates = 45, decisions = 12 } = {}) {
  const ev = []
  for (let k = 0; k < ignored; k++) ev.push({ name: 'auto_answer_ignored', properties: { meetingGeneration: m, skipReason: k % 3 ? 'backchannel' : 'not_question', candidateWordCount: 4 } })
  for (let k = 0; k < candidates; k++) {
    ev.push({ name: 'auto_answer_candidate', properties: { meetingGeneration: m, questionId: `q${m}_${k}` } })
    ev.push({ name: 'auto_answer_decided', properties: { questionId: `q${m}_${k}`, decisionMode: 'shadow', decisionAction: 'escalate', decisionMs: 40 } })
    ev.push({ name: 'auto_answer_judged', properties: { meetingGeneration: m, questionId: `q${m}_${k}`, judgeOutcome: 'verdict', judgeMs: 600 } })
    if (k < decisions) {
      ev.push({ name: 'auto_answer_decision', properties: { meetingGeneration: m, questionId: `q${m}_${k}`, action: 'auto' } })
      ev.push({ name: 'auto_answer_feedback', properties: { meetingGeneration: m, questionId: `q${m}_${k}`, feedback: k % 4 ? 'kept' : 'superseded' } })
    }
  }
  return ev
}

/** Once a launch: start-up checks. */
const launchEvents = () => [
  { name: 'app_start', properties: { platform: 'win32', release: '3.4.0' } },
  { name: 'credential_storage_status', properties: {} },
  { name: 'shortcuts_registered', properties: {} },
  { name: 'permission_state', properties: { kind: 'microphone' } },
  { name: 'update_check', properties: { result: 'none' } },
  { name: 'key_check', properties: { result: 'ok', at: 'startup' } },
  { name: 'licence_check', properties: { provider: 'none', result: 'not_found', at: 'startup' } },
]

/** Around one meeting, outside the answers. */
const meetingEvents = (m) => [
  { name: 'meeting_start', properties: {} },
  { name: 'setting_changed', properties: { setting: 'mode', by: 'user' } },
  { name: 'relay_selected', properties: {} }, { name: 'relay_connected', properties: {} }, { name: 'relay_connected', properties: {} },
  { name: 'stt_connected', properties: { channel: 'mic' } }, { name: 'stt_connected', properties: { channel: 'system' } },
  { name: 'capture_started', properties: { channel: 'mic' } }, { name: 'capture_started', properties: { channel: 'system' } },
  { name: 'first_transcript_latency_bucket', properties: {} },
  ...(m % 3 === 0 ? [{ name: 'stt_reconnect', properties: { channel: 'system' } }] : []),
  { name: 'dynamic_action_detected', properties: {} }, { name: 'dynamic_action_detected', properties: {} }, { name: 'dynamic_action_detected', properties: {} },
  ...Array.from({ length: 30 }, (_, k) => ({ name: 'overlay_visibility', properties: { shown: k % 2 === 0 } })),
  ...Array.from({ length: 10 }, (_, k) => ({ name: 'click_through', properties: { on: k % 2 === 0 } })),
  { name: 'audio_devices_changed', properties: {} }, { name: 'audio_devices_changed', properties: {} },
  { name: 'capture_stopped', properties: { channel: 'mic' } }, { name: 'capture_stopped', properties: { channel: 'system' } },
  { name: 'meeting_stop', properties: {} },
  { name: 'meeting_audio', properties: { channel: 'mic', stt_route: 'natively' } },
  { name: 'meeting_audio', properties: { channel: 'system', stt_route: 'natively' } },
  { name: 'resource_summary', properties: { scope: 'meeting' } },
]

describe('F1: a heavy day stays far under the server\'s limit, and keeps every answer_finished and meeting_audio', () => {
  test('8 meetings, 200 answers, Auto Answer on in all 8: under 1,500 relayed, nothing dropped', async () => {
    const svcMod = await loadTelemetryService()
    const SERVER = findServerLib()
    const server = SERVER ? await import(pathToFileURL(SERVER).href) : null
    const sentry = []
    const forward = server?.createDesktopForwarder({ telemetry: { axiomBatch: () => {}, captureMessage: (msg, o) => sentry.push(o?.tags?.event), posthogCapture: () => {} } })

    let t = new Date(2026, 11, 18, 8, 0, 0).getTime()
    const timers = new Set()
    const setTimer = (fn, ms) => { const h = { fn, at: t + ms }; timers.add(h); return h }
    const clearTimer = (h) => { timers.delete(h) }
    const disk = memFs()
    let meeting = false
    let perDay = 0
    const received = []
    let rejected = 0
    const relay = createDesktopRelay({
      endpoint: 'https://api.example/v1/telemetry/desktop', appVersion: '3.4.0', platform: 'win32',
      envelope: { app_session_id: '0b7e6a52-3c1d-4f7a-9a55-1d2c3b4a5f60', os_version: '10.0.22631', arch: 'x64', build: 'release' },
      isEnabled: () => true, shouldPause: () => meeting,
      isRoutine: (name) => catalogueEntry(name, CATALOGUE)?.routine === true,
      budget: createDailyBudget({ file: 'telemetry_budget.json', fs: disk, now: () => t, setTimer, clearTimer }),
      store: createJsonFile({ file: 'telemetry_outbox.json', fs: disk }),
      getInstallId: () => INSTALL, getToken: async () => 'fit1.tok.sig', now: () => t, setTimer, clearTimer,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body)
        // The server's guard: 5,000 per install per day, then 429.
        if (perDay + body.events.length > 5000) return { status: 429, headers: { get: () => '600' } }
        perDay += body.events.length
        if (server) {
          const v = server.validateDesktopBatch(body, t)
          assert.equal(v.ok, true)
          rejected += v.rejected
          forward(v, {})
        }
        received.push(...body.events)
        return { status: 200, headers: { get: () => null } }
      },
    })
    const svc = new svcMod.TelemetryService({ localEnabled: false, sinks: [{ name: 'natively', enabled: true }] })
    svc.setRelay((r) => relay.enqueue(r))
    const advance = async (ms) => {
      const end = t + ms
      for (;;) {
        const due = [...timers].filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        t = Math.max(t, due.at); timers.delete(due); due.fn(); await settle()
      }
      t = end; await settle()
    }
    const send = (events) => { for (const e of events) svc.track(e) }

    let tracked = 0
    let answer = 0
    const count = (events) => { tracked += events.length; return events }
    send(count(launchEvents()))
    await advance(5 * 60_000)
    for (let m = 0; m < 8; m++) {
      meeting = true
      svc.setMeetingId(meetingUuid(m))
      const around = meetingEvents(m)
      const stop = around.findIndex((e) => e.name === 'capture_stopped')
      send(count(around.slice(0, stop)))
      const auto = autoAnswerEvents(m)
      for (let a = 0; a < 25; a++) {
        send(count(answerEvents(answer++)))
        send(count(auto.slice(Math.floor((a * auto.length) / 25), Math.floor(((a + 1) * auto.length) / 25))))
        await advance(2 * 60_000) // a 50-minute meeting: the queue is held, and written every minute
      }
      send(count(around.slice(stop)))
      svc.setMeetingId(null)
      meeting = false
      await advance(15 * 60_000)
      if (m === 3) { send(count([{ name: 'resource_summary', properties: { scope: 'run' } }, ...launchEvents()])); await advance(60_000) } // a restart at lunch
    }
    send(count([{ name: 'resource_summary', properties: { scope: 'run' } }]))
    await advance(60 * 60_000)

    const by = (name) => received.filter((e) => e.name === name).length
    const dropped = received.filter((e) => e.name === 'diagnostics_dropped').map((e) => e.properties)
    const summary = {
      tracked, relayed: received.length, answer_finished: by('answer_finished'), meeting_audio: by('meeting_audio'),
      auto_answer_decided: by('auto_answer_decided'), resource_summary: by('resource_summary'),
      routine: received.filter((e) => entry(e.name)?.routine).length, dropped, left_in_queue: relay.size(),
      server_rejected: server ? rejected : 'server lib not found', sentry: server ? sentry : 'server lib not found',
    }
    console.log(`[heavy day] ${JSON.stringify(summary)}`)

    assert.equal(answer, 200)
    assert.ok(received.length < 1500, `relayed ${received.length}, want under 1,500`)
    assert.equal(summary.answer_finished, 200, 'every answer_finished arrived')
    assert.equal(summary.meeting_audio, 16, 'every meeting_audio arrived')
    assert.equal(summary.resource_summary, 10)
    assert.equal(relay.size(), 0)
    assert.ok(!dropped.some((d) => d.reason === 'queue_full'), 'the queue never filled')
    for (const name of [...LOCAL_ONLY_OTHERS, 'what_to_answer_clicked', 'first_useful_token', 'validation_completed', 'profile_evidence_diagnostics']) assert.equal(by(name), 0, `${name} stays local`)
    if (server) {
      assert.equal(rejected, 0, 'the server accepts every event')
      for (const name of EXPECTED_FAILURE_NAMES) assert.ok(!sentry.includes(name), `${name} never reaches Sentry`)
    }
  })
})

// ── F2 ───────────────────────────────────────────────────────────────────────

describe('F2: a normal outcome named "fail" is expected; every failure-shaped name has a call', () => {
  test('every catalogue name the server reads as a failure is either expected or a fault, and marked so', () => {
    const shaped = ENTRIES.filter((e) => SERVER_FAILURE_NAME.test(e.name)).map((e) => e.name).sort()
    assert.deepEqual(shaped, [...EXPECTED_FAILURE_NAMES, ...FAULT_NAMES].sort(), 'a new failure-shaped name needs a call here')
    for (const name of EXPECTED_FAILURE_NAMES) {
      assert.equal(entry(name).expected, true, `${name} is expected`)
      assert.equal(routeByCatalogue({ name, properties: { reason: 'x' } }, CATALOGUE).event.properties.expected, true)
    }
    for (const name of FAULT_NAMES) assert.notEqual(entry(name).expected, true, `${name} is a real fault`)
  })

  test('the server keeps the three answer-quality events out of Sentry, and still sends a real fault', { skip: findServerLib() ? false : 'natively-api lib/desktopTelemetry.js not present' }, async () => {
    const server = await import(pathToFileURL(findServerLib()).href)
    const sentry = []
    const forward = server.createDesktopForwarder({ telemetry: { axiomBatch: () => {}, captureMessage: (m, o) => sentry.push(o.tags.event), posthogCapture: () => {} } })
    const events = ['validation_failed', 'answer_regeneration_failed', 'code_verify_failed', 'code_verify_error']
      .map((name, n) => ({ name, timestamp: new Date().toISOString(), seq: n + 1, properties: routeByCatalogue({ name, properties: { reason: 'r' } }, CATALOGUE).event.properties }))
    const v = server.validateDesktopBatch({ install_id: INSTALL, app_version: '3.4.0', platform: 'darwin', events }, Date.now())
    forward(v, {})
    assert.deepEqual(sentry, ['code_verify_error'])
  })
})

// ── F3 ───────────────────────────────────────────────────────────────────────

describe('F3: no hash of a document in any event', () => {
  test('no catalogue field is a hash', () => {
    for (const e of ENTRIES) for (const k of Object.keys(e.fields || {})) assert.doesNotMatch(k, /hash/i, `${e.name}.${k}`)
    const f = entry('profile_evidence_diagnostics').fields
    assert.equal(f.activeResumeHash, undefined)
    assert.equal(f.activeJDHash, undefined)
  })

  test('the two hashes do not survive the catalogue, wherever the event goes', () => {
    const { event, relay } = routeByCatalogue({ name: 'profile_evidence_diagnostics', properties: { activeResumeHash: 'a1b2c3d4e5f60708', activeJDHash: '0807f6e5d4c3b2a1', jdEvidenceCount: 2 } }, CATALOGUE)
    assert.equal(relay, false)
    assert.deepEqual(event.properties, { jdEvidenceCount: 2 })
  })
})

// ── M1 ───────────────────────────────────────────────────────────────────────

function smallRig(statuses) {
  let t = Date.parse('2026-12-18T03:00:00Z')
  const posts = []
  const timers = []
  const relay = createDesktopRelay({
    endpoint: 'https://api.example/v1/telemetry/desktop', appVersion: '3.4.0', platform: 'darwin',
    getInstallId: () => INSTALL, getToken: async () => 't', now: () => t,
    setTimer: (fn, ms) => { const h = { fn, ms }; timers.push(h); return h },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1) },
    fetchImpl: async (url, init) => { posts.push(JSON.parse(init.body)); return { status: statuses.length ? statuses.shift() : 200, headers: { get: () => null } } },
  })
  return { relay, posts, timers, advance: (ms) => { t += ms } }
}

describe('M1: 404, 408 and 421 are tried again, like a 5xx', () => {
  for (const status of [404, 408, 421]) {
    test(`${status}: the batch is kept and goes on the next try; nothing is counted as refused`, async () => {
      const h = smallRig([status, status])
      h.relay.enqueue({ name: 'stt_error', timestamp: new Date().toISOString(), status: 'error', properties: { kind: 'auth' } })
      assert.equal(await h.relay.flush(), 'kept')
      assert.equal(h.relay.size(), 1)
      assert.equal(await h.relay.flush(), 'kept')
      assert.equal(h.relay.size(), 1)
      assert.equal(await h.relay.flush(), 'sent')
      assert.deepEqual(h.posts[2].events.map((e) => e.name), ['stt_error'], 'no diagnostics_dropped')
      assert.equal(h.relay.stats().refused, 0)
    })
  }
  test('a 400 is still refused', async () => {
    const h = smallRig([400])
    h.relay.enqueue({ name: 'stt_error', timestamp: new Date().toISOString(), properties: {} })
    assert.equal(await h.relay.flush(), 'refused')
    assert.equal(h.relay.size(), 0)
  })
})

// ── M2 ───────────────────────────────────────────────────────────────────────

describe('M2: at most 20 a launch of displays_changed, renderer_unresponsive and renderer_responsive', () => {
  test('a window that hangs and recovers 30 times: 20 of each, and the state still follows', () => {
    const sent = []
    let t = 0
    const s = createWindowSignals({ emit: (name, p) => sent.push([name, p]), now: () => t, setTimer: () => 0, clearTimer: () => {} })
    for (let k = 0; k < 30; k++) { s.unresponsive('overlay'); t += 5000; s.responsive('overlay') }
    assert.equal(sent.filter(([n]) => n === 'renderer_unresponsive').length, 20)
    assert.equal(sent.filter(([n]) => n === 'renderer_responsive').length, 20)
    // Past the cap a hang is still tracked: no responsive is sent for a hang that was not told.
    const before = sent.length
    s.unresponsive('launcher'); s.responsive('launcher')
    assert.equal(sent.length, before)
  })

  test('displays that change 30 times: 20 events, and the baseline follows every change', () => {
    const sent = []
    const due = []
    let count = 1
    const s = createWindowSignals({
      emit: (name, p) => sent.push([name, p]), now: () => 0,
      setTimer: (fn) => { due.push(fn); return due.length }, clearTimer: () => {},
      readDisplays: () => ({ count, primaryScale: 1 }),
    })
    s.primeDisplays()
    for (let k = 0; k < 30; k++) { count = k % 2 ? 1 : 2; s.displaysChanged(); due.shift()() }
    assert.equal(sent.filter(([n]) => n === 'displays_changed').length, 20)
    // The overlay check after a burst still runs past the cap.
    let checked = 0
    const s2 = createWindowSignals({ emit: () => {}, now: () => 0, setTimer: (fn) => { due.push(fn); return 1 }, clearTimer: () => {}, readDisplays: () => ({ count: 1, primaryScale: 1 }), afterDisplays: () => { checked++ } })
    for (let k = 0; k < 25; k++) { s2.displaysChanged(); due.shift()() }
    assert.equal(checked, 25)
  })
})

// ── M3 ───────────────────────────────────────────────────────────────────────

describe('M3: Usage statistics off and on again keeps the day\'s routine budget', () => {
  test('150 routine events used, the switch off and on: the 151st is still over the budget', async () => {
    const disk = memFs()
    let t = new Date(2026, 11, 18, 10, 0, 0).getTime()
    let enabled = true
    const timers = new Set()
    const setTimer = (fn, ms) => { const h = { fn, at: t + ms }; timers.add(h); return h }
    const clearTimer = (h) => { timers.delete(h) }
    const posts = []
    const relay = createDesktopRelay({
      endpoint: 'https://api.example/v1/telemetry/desktop', getInstallId: () => INSTALL, getToken: async () => 't',
      isEnabled: () => enabled, shouldPause: () => true, isRoutine: (n) => n === 'overlay_visibility',
      budget: createDailyBudget({ file: 'telemetry_budget.json', fs: disk, now: () => t, setTimer, clearTimer }),
      store: createJsonFile({ file: 'telemetry_outbox.json', fs: disk }),
      now: () => t, setTimer, clearTimer, fetchImpl: async (u, init) => { posts.push(JSON.parse(init.body)); return { status: 200 } },
    })
    for (let n = 0; n < 150; n++) relay.enqueue({ name: 'overlay_visibility', timestamp: 'x', properties: { n } })
    assert.equal(relay.size(), 150)
    enabled = false
    relay.clear()
    assert.equal(relay.size(), 0)
    assert.equal(disk.files.has('telemetry_outbox.json'), false, 'the waiting events are gone')
    relay.saveSync() // a quit while off: the budget is kept on disk
    assert.deepEqual(JSON.parse(disk.files.get('telemetry_budget.json')), { v: 1, day: '2026-12-18', count: 150 })
    enabled = true
    relay.enqueue({ name: 'overlay_visibility', timestamp: 'x', properties: { n: 151 } })
    assert.equal(relay.size(), 0, 'still over today\'s budget')
    relay.enqueue({ name: 'stt_error', timestamp: 'x', status: 'error', properties: {} })
    assert.equal(relay.size(), 1, 'a failure is never limited')
    // The next day starts again.
    t += 24 * 60 * 60 * 1000
    relay.enqueue({ name: 'overlay_visibility', timestamp: 'x', properties: { n: 152 } })
    assert.equal(relay.size(), 2)
  })
})
