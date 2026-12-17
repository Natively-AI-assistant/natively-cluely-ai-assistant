// One diagnostic event per answer (2026-12-17, plan task 5): who answered, how
// fast, and how it ended. A refund case could not be settled because nothing
// said which AI had answered a customer or whether it had failed.
//
//   - the tracer (electron/services/telemetry/answerTraceCore.mjs): one
//     answer_finished per request on every ending, one answer_waiting after 15 s
//     without a word, and no timer left behind;
//   - the catalogue: both events whole through the real filter, the per-answer
//     milestones they replace kept in the local log only;
// The answer paths that use it: AnswerTraceWiring2026_12_17.test.mjs.
//
// Pure: no electron, no build.
import { test, describe, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAnswerTracer, answeringAi, ANSWER_TRIGGERS, ANSWER_ROUTES, ANSWER_OUTCOMES, ANSWER_ERROR_KINDS, ANSWER_STOP_KINDS, ANSWER_MODES } from '../telemetry/answerTraceCore.mjs'
import { filterByCatalogue, routeByCatalogue, catalogueEntry } from '../telemetry/catalogueCore.mjs'
import { errorFields } from '../telemetry/scrubCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const CATALOGUE = JSON.parse(read('electron/services/telemetry/eventCatalogue.json'))

/** A tracer on a hand-driven clock, with every event it sent. */
function rig(opts = {}) {
  const clock = { t: 1000 }
  const events = []
  const tracer = createAnswerTracer({ now: () => clock.t, emit: (name, properties) => events.push({ name, properties }), ...opts })
  return { clock, events, tracer, finished: () => events.filter((e) => e.name === 'answer_finished').map((e) => e.properties), waiting: () => events.filter((e) => e.name === 'answer_waiting').map((e) => e.properties) }
}
const NATIVELY = { route: 'natively', provider: 'natively', model: 'natively' }
const GEMINI = { route: 'own', provider: 'gemini', model: 'gemini-3.1-flash-lite' }

/** Press at 1000, sent at +200, first word at +900, then `ending` at +2500. */
function run(r, ending, { who = NATIVELY, firstText = true, id = 'r1' } = {}) {
  r.tracer.submitted(id, { trigger: 'press', mode: 'looking-for-work' })
  r.clock.t += 200
  r.tracer.providerStarted(id, who)
  r.clock.t += 700
  if (firstText) r.tracer.firstText(id)
  r.clock.t += 1600
  r.tracer.finished(id, ending)
}

describe('one answer_finished per request', () => {
  test('a normal answer: who, when the first word came, how long it took', () => {
    const r = rig()
    run(r, { outcome: 'answered' })
    assert.deepEqual(r.events, [{ name: 'answer_finished', properties: {
      request_id: 'r1', trigger: 'press', route: 'natively', provider: 'natively', model: 'natively',
      first_word_ms: 900, total_ms: 2500, outcome: 'answered', mode: 'looking-for-work',
    } }])
    assert.equal(r.tracer.open(), 0)
  })

  test('a second finish, a late first word and an unknown request send nothing', () => {
    const r = rig()
    run(r, { outcome: 'answered' })
    r.tracer.finished('r1', { outcome: 'failed', errorKind: 'timeout' })
    r.tracer.firstText('r1')
    r.tracer.providerStarted('r1', GEMINI)
    r.tracer.ending('nope', { outcome: 'answered' })
    r.tracer.finished('nope', { outcome: 'answered' })
    assert.equal(r.events.length, 1)
  })

  test('a request that needed no AI is not an answer', () => {
    const r = rig()
    r.tracer.submitted('r1', { trigger: 'chat' })
    r.tracer.finished('r1', { outcome: 'message' })
    assert.deepEqual(r.events, [])
    assert.equal(r.tracer.open(), 0)
  })

  test('no AI was opened after all: nothing is sent, unless it ended in an error, which says no AI was reached', () => {
    const r = rig()
    for (const [id, ending] of [['r1', undefined], ['r2', { outcome: 'answered' }], ['r3', { outcome: 'failed', errorKind: 'no_provider' }]]) {
      r.tracer.submitted(id, { trigger: 'chat' })
      r.tracer.providerStarted(id, null)
      if (ending) r.tracer.ending(id, ending)
      r.tracer.unsent(id)
      r.tracer.finished(id)
    }
    assert.deepEqual(r.finished(), [{ request_id: 'r3', trigger: 'chat', route: 'none', total_ms: 0, outcome: 'failed', error_kind: 'no_provider' }])
    assert.equal(r.tracer.open(), 0)
  })

  test('an error before any AI was reached: what stopped it, or Natively\'s own error', () => {
    const r = rig()
    const kinds = ['no_provider', 'trial_ended', 'plan_limit', 'plan_expired', 'too_large', 'not_sent', 'held_back', 'rate_limit', 'server_error', 'other', undefined]
    kinds.forEach((errorKind, i) => {
      r.tracer.submitted(`r${i}`, { trigger: 'press' })
      r.tracer.finished(`r${i}`, { outcome: 'failed', errorKind, error: new TypeError('x is not a function') })
    })
    assert.deepEqual(r.finished().map((p) => p.error_kind), [...kinds.slice(0, 7), 'internal', 'internal', 'internal', 'internal'])
    for (const p of r.finished()) {
      assert.deepEqual([p.route, p.outcome, p.provider, p.model, p.error_type], ['none', 'failed', undefined, undefined, 'TypeError'])
    }
  })

  test('the app stopped it after its AI was named: no AI was reached', () => {
    const r = rig()
    run(r, { outcome: 'failed', errorKind: 'no_provider', unreached: true })
    const [p] = r.finished()
    assert.deepEqual([p.route, p.provider, p.model, p.error_kind], ['none', undefined, undefined, 'no_provider'])
  })

  test('an error from an AI nobody could name is not called Natively\'s own', () => {
    const r = rig()
    r.tracer.submitted('r1', { trigger: 'press' })
    r.tracer.providerStarted('r1', null)
    r.tracer.finished('r1', { outcome: 'failed', errorKind: 'server_error' })
    assert.deepEqual([r.finished()[0].route, r.finished()[0].error_kind], [undefined, 'server_error'])
  })

  test('stopped or replaced before any AI was reached: nothing is sent', () => {
    const r = rig()
    for (const errorKind of ['user_stopped', 'superseded', 'mode_changed', 'session_ended', 'user_spoke']) {
      r.tracer.submitted(errorKind, { trigger: 'chat' })
      r.tracer.finished(errorKind, { errorKind })
    }
    assert.deepEqual(r.events, [])
  })

  test('the AI that answered is the last one named, not the first one tried', () => {
    const r = rig()
    r.tracer.submitted('r1', { trigger: 'typed' })
    r.tracer.providerStarted('r1', GEMINI)
    r.tracer.providerStarted('r1', NATIVELY)
    r.tracer.providerStarted('r1', null) // "started" again, saying nothing new
    r.tracer.firstText('r1')
    r.tracer.finished('r1', { outcome: 'answered' })
    const [e] = r.finished()
    assert.deepEqual([e.route, e.provider, e.model], ['natively', 'natively', 'natively'])
  })

  test('an error followed by a fallback that answers is one answered event, with no error on it', () => {
    const r = rig()
    r.tracer.submitted('r1', { trigger: 'typed' })
    r.tracer.providerStarted('r1', GEMINI)
    r.tracer.ending('r1', { outcome: 'failed', errorKind: 'overloaded', error: new Error('503') })
    r.tracer.providerStarted('r1', NATIVELY)
    r.tracer.firstText('r1')
    r.tracer.ending('r1', { outcome: 'answered' })
    r.tracer.finished('r1')
    const all = r.finished()
    assert.equal(all.length, 1)
    assert.equal(all[0].outcome, 'answered')
    assert.equal(all[0].provider, 'natively')
    for (const k of ['error_kind', 'error_type', 'error_message']) assert.ok(!(k in all[0]), k)
  })

  test('the end is when it was said, not when the clean-up ran', () => {
    const r = rig()
    r.tracer.submitted('r1', { trigger: 'press' })
    r.tracer.providerStarted('r1', NATIVELY)
    r.clock.t += 500
    r.tracer.firstText('r1')
    r.clock.t += 500
    r.tracer.ending('r1', { outcome: 'answered' })
    r.clock.t += 9000 // saving, learning, verifying
    r.tracer.finished('r1')
    assert.equal(r.finished()[0].total_ms, 1000)
  })

  test('the press time can be earlier than the call', () => {
    const r = rig()
    r.tracer.submitted('r1', { trigger: 'press', at: 400 })
    r.tracer.submitted('r1', { trigger: 'typed', at: 900 }) // a restart of the same press keeps the first
    r.tracer.providerStarted('r1', NATIVELY)
    r.tracer.firstText('r1')
    r.tracer.finished('r1', { outcome: 'answered' })
    assert.equal(r.finished()[0].first_word_ms, 600)
    assert.equal(r.finished()[0].trigger, 'press')
  })

  test('what the code said when the answer ended beats the clean-up\'s guess', () => {
    const r = rig()
    r.tracer.submitted('r1', { trigger: 'typed' })
    r.tracer.providerStarted('r1', NATIVELY)
    r.tracer.firstText('r1')
    r.tracer.ending('r1', { outcome: 'answered' })
    r.tracer.finished('r1', { errorKind: 'superseded' }) // the next question came while this one was being saved
    assert.deepEqual([r.finished()[0].outcome, r.finished()[0].error_kind], ['answered', undefined])
  })

  test('two answers at once stay apart', () => {
    const r = rig()
    r.tracer.submitted('a', { trigger: 'auto_answer' })
    r.tracer.submitted('b', { trigger: 'press' })
    r.tracer.providerStarted('a', NATIVELY)
    r.tracer.providerStarted('b', GEMINI)
    r.tracer.finished('b', { outcome: 'empty', errorKind: 'no_text' })
    r.tracer.finished('a', { outcome: 'answered' })
    assert.deepEqual(r.finished().map((e) => [e.request_id, e.trigger, e.provider]), [['b', 'press', 'gemini'], ['a', 'auto_answer', 'natively']])
  })
})

describe('how it ended', () => {
  test('a failure carries its kind and the scrubbed message', () => {
    const r = rig()
    run(r, { outcome: 'failed', errorKind: 'auth', error: Object.assign(new Error('401 for jo@example.com with key sk-abcdefghijklmnopqrstuvwxyz123456 at /Users/jo/x.json'), { status: 401 }) }, { firstText: false, who: GEMINI })
    const [e] = r.finished()
    assert.equal(e.outcome, 'failed')
    assert.equal(e.error_kind, 'auth')
    assert.equal(e.error_type, 'Error')
    assert.equal(e.http_status, 401)
    for (const bad of ['jo@example.com', 'sk-abcdef', '/Users/jo']) assert.ok(!e.error_message.includes(bad), bad)
    assert.ok(e.error_message.startsWith('401 for'))
    assert.ok(!('first_word_ms' in e))
  })

  test('a kind that is not in the list reads other; a failure never goes without one', () => {
    const r = rig()
    run(r, { outcome: 'failed', errorKind: 'Something the user typed' }, { id: 'a' })
    run(r, { outcome: 'failed' }, { id: 'b' })
    assert.deepEqual(r.finished().map((e) => e.error_kind), ['other', 'other'])
  })

  test('stopped, replaced, mode switched, meeting over, user spoke: answered when words were shown, else empty, and no error', () => {
    assert.deepEqual([...ANSWER_STOP_KINDS].sort(), ['mode_changed', 'session_ended', 'superseded', 'user_spoke', 'user_stopped'])
    for (const kind of ANSWER_STOP_KINDS) {
      for (const firstText of [true, false]) {
        const r = rig()
        run(r, { errorKind: kind, error: new DOMException('This operation was aborted', 'AbortError') }, { firstText })
        const [e] = r.finished()
        assert.equal(e.outcome, firstText ? 'answered' : 'empty', kind)
        assert.equal(e.error_kind, kind)
        assert.ok(!('error_type' in e), `${kind} is not an error, so neither the relay nor Sentry may read it as one`)
      }
    }
  })

  test('a fixed Natively line in place of an answer is a message, and its time is not the AI\'s first word', () => {
    const r = rig()
    run(r, { outcome: 'message', errorKind: 'timeout' })
    const [e] = r.finished()
    assert.equal(e.outcome, 'message')
    assert.equal(e.error_kind, 'timeout')
    assert.ok(!('first_word_ms' in e))
  })

  test('cut off part-way is still an answer', () => {
    const r = rig()
    run(r, { outcome: 'answered', errorKind: 'cut_off' })
    assert.deepEqual([r.finished()[0].outcome, r.finished()[0].error_kind, r.finished()[0].first_word_ms], ['answered', 'cut_off', 900])
  })

  test('nothing said about the ending: words shown mean answered, none mean empty', () => {
    const r = rig()
    run(r, undefined, { id: 'a' })
    run(r, undefined, { id: 'b', firstText: false })
    assert.deepEqual(r.finished().map((e) => [e.outcome, e.error_kind]), [['answered', undefined], ['empty', 'no_text']])
  })

  test('an answer shown in one piece has its first word at the end', () => {
    const r = rig()
    run(r, { outcome: 'answered' }, { firstText: false })
    assert.equal(r.finished()[0].first_word_ms, 2500)
  })
})

describe('what may be in it', () => {
  test('a typed model name, a URL or a key never leaves as a model or provider', () => {
    const r = rig()
    let n = 0
    const who = (w) => { const id = `w${n++}`; run(r, { outcome: 'answered' }, { id, who: w }); return r.finished().at(-1) }
    assert.equal(who({ route: 'own', provider: 'custom', model: 'My Private Model' }).model, 'custom')
    assert.equal(who({ route: 'own', provider: 'custom', model: 'https://u:p@host/v1' }).model, 'custom')
    assert.equal(who({ route: 'own', provider: 'openai', model: 'sk-abcdefghijklmnopqrstuvwxyz123456' }).model, 'custom')
    assert.equal(who({ route: 'own', provider: 'http://x/y', model: 'gpt-5' }).provider, 'other')
    assert.ok(!('route' in who({ route: 'elsewhere', provider: 'openai', model: 'gpt-5' })))
    for (const model of ['gpt-5.4-mini', 'gemini-3.1-flash-lite', 'claude-opus-5-5', 'meta-llama/llama-4-scout-17b-16e-instruct', 'openrouter/anthropic/claude-sonnet-4.5:beta', 'qwen2.5vl:7b', 'natively', 'codex-cli', 'deepseek-chat']) {
      assert.equal(who({ route: 'own', provider: 'openrouter', model }).model, model)
    }
  })

  test('every rung of the dispatch chain reads as its provider, model and route', () => {
    for (const [rung, about, route, provider, model] of [
      ['natively', {}, 'natively', 'natively', 'natively'],
      ['natively#hedge', { model: 'gemini-3.1-flash-lite' }, 'natively', 'natively', 'natively'],
      ['gemini_flash_lite', { model: 'gemini-3.1-flash-lite' }, 'own', 'gemini', 'gemini-3.1-flash-lite'],
      ['gemini_selected:gemini-3.5-flash-lite', {}, 'own', 'gemini', 'gemini-3.5-flash-lite'],
      ['gemini_selected', { model: 'gemini-3.5-pro' }, 'own', 'gemini', 'gemini-3.5-pro'],
      ['openai_selected', { model: 'gpt-5.4' }, 'own', 'openai', 'gpt-5.4'],
      ['codex', { model: 'gpt-5.6-terra' }, 'own', 'codex-cli', 'gpt-5.6-terra'],
      ['ollama', { model: 'qwen2.5vl' }, 'local', 'ollama', 'qwen2.5vl'],
      ['ollama', { model: 'acme-support-7b' }, 'local', 'ollama', 'custom'],
      ['litellm', { model: 'litellm/my-own-name' }, 'own', 'litellm', 'custom'],
      ['custom', { model: 'anything' }, 'own', 'custom', 'custom'],
      ['custom', { local: true }, 'local', 'custom', 'custom'],
      ['curl', {}, 'own', 'curl', 'custom'],
    ]) assert.deepEqual(answeringAi(rung, about), { route, provider, model }, rung)
    assert.equal(answeringAi('groq', { model: null }).model, undefined)
  })

  test('a mode is a built-in id or custom, never a name; no mode is no field', () => {
    const r = rig()
    const modeOf = (mode, id) => { r.tracer.submitted(id, { trigger: 'press', mode }); r.tracer.providerStarted(id, NATIVELY); r.tracer.finished(id); return r.finished().at(-1).mode }
    assert.equal(modeOf('technical-interview', 'a'), 'technical-interview')
    assert.equal(modeOf('My interview at Acme', 'b'), 'custom')
    assert.equal(modeOf(undefined, 'c'), undefined)
    // The built-in ids are ModesManager's own list.
    const src = read('electron/services/ModesManager.ts')
    const union = src.slice(src.indexOf('export type ModeTemplateType'), src.indexOf(';', src.indexOf('export type ModeTemplateType')))
    assert.deepEqual([...ANSWER_MODES].sort(), [...[...union.matchAll(/\|\s*'([a-z-]+)'/g)].map((m) => m[1]), 'custom'].sort())
  })

  test('the mode may be known later than the question, and is set once', () => {
    const r = rig()
    r.tracer.submitted('r1', { trigger: 'chat' })
    r.tracer.inMode('r1', 'sales')
    r.tracer.inMode('r1', 'lecture')
    r.tracer.inMode('unknown', 'lecture')
    r.tracer.providerStarted('r1', NATIVELY)
    r.tracer.finished('r1', { outcome: 'answered' })
    assert.equal(r.finished()[0].mode, 'sales')
  })

  test('both events pass the real catalogue whole', () => {
    const r = rig({ waitingAfterMs: 0 })
    r.tracer.submitted('r1', { trigger: 'press', mode: 'technical-interview' })
    r.tracer.providerStarted('r1', GEMINI)
    r.tracer.firstText('r1')
    const err = Object.assign(new Error('bad key'), { status: 401, code: 'ERR_AUTH', error: { code: 'invalid_api_key' } })
    r.tracer.finished('r1', { outcome: 'failed', errorKind: 'auth', error: err })
    const [event] = r.events
    for (const k of ['request_id', 'trigger', 'route', 'provider', 'model', 'first_word_ms', 'total_ms', 'outcome', 'error_kind', 'mode', 'error_type', 'error_code', 'error_message', 'error_where', 'http_status', 'provider_code']) assert.ok(k in event.properties, k)
    const out = filterByCatalogue(event, CATALOGUE)
    assert.deepEqual(out.droppedFields, [])
    assert.deepEqual(out.event.properties, event.properties)
    const w = filterByCatalogue({ name: 'answer_waiting', properties: { request_id: 'r1', waited_ms: 15000 } }, CATALOGUE)
    assert.deepEqual(w.droppedFields, [])
    assert.deepEqual(w.event.properties, { request_id: 'r1', waited_ms: 15000 })
  })

  test('the catalogue lists exactly the values the tracer can send', () => {
    const fields = catalogueEntry('answer_finished', CATALOGUE).fields
    assert.deepEqual(fields.trigger.values, [...ANSWER_TRIGGERS])
    assert.deepEqual(fields.route.values, [...ANSWER_ROUTES])
    assert.deepEqual(fields.outcome.values, [...ANSWER_OUTCOMES])
    assert.deepEqual(fields.error_kind.values, [...ANSWER_ERROR_KINDS])
    assert.deepEqual(fields.mode.values, [...ANSWER_MODES])
    for (const k of ANSWER_ERROR_KINDS) assert.ok(fields.error_kind.meaning.includes(`'${k}'`), `${k} is explained`)
  })

  test('answer_finished replaces the per-answer milestones on the relay; failures still go', () => {
    const relayed = (name) => routeByCatalogue({ name, properties: {} }, CATALOGUE).relay
    for (const n of ['answer_finished', 'answer_waiting', 'provider_error', 'provider_timeout']) assert.equal(relayed(n), true, n)
    for (const n of ['question_submitted', 'provider_request_started', 'first_visible_text', 'response_completed', 'llm_completed', 'llm_first_token_latency']) assert.equal(relayed(n), false, n)
  })
})

describe('answer_waiting', () => {
  const withTimers = (fn) => { mock.timers.enable({ apis: ['setTimeout'] }); try { fn() } finally { mock.timers.reset() } }

  test('once, after 15 s with no word', () => withTimers(() => {
    const r = rig()
    r.tracer.submitted('r1', { trigger: 'press' })
    r.tracer.providerStarted('r1', NATIVELY)
    r.clock.t += 14_999; mock.timers.tick(14_999)
    assert.deepEqual(r.waiting(), [])
    r.clock.t += 1; mock.timers.tick(1)
    assert.deepEqual(r.waiting(), [{ request_id: 'r1', waited_ms: 15_000 }])
    r.clock.t += 60_000; mock.timers.tick(60_000)
    r.tracer.firstText('r1')
    r.tracer.finished('r1', { outcome: 'answered' })
    assert.equal(r.waiting().length, 1)
    assert.equal(r.finished().length, 1)
  }))

  test('counted from the press, not from the call', () => withTimers(() => {
    const r = rig()
    r.clock.t = 20_000
    r.tracer.submitted('r1', { trigger: 'press', at: 10_000 })
    r.clock.t += 5_000; mock.timers.tick(5_000)
    assert.deepEqual(r.waiting(), [{ request_id: 'r1', waited_ms: 15_000 }])
  }))

  test('not after a first word, a finish, a cancel, or a request that never reached an AI', () => withTimers(() => {
    const r = rig()
    for (const id of ['word', 'done', 'cancelled', 'unsent', 'abandoned']) r.tracer.submitted(id, { trigger: 'press' })
    for (const id of ['word', 'done', 'cancelled']) r.tracer.providerStarted(id, NATIVELY)
    r.tracer.firstText('word')
    r.tracer.finished('done', { outcome: 'answered' })
    r.tracer.finished('cancelled', { errorKind: 'user_stopped' })
    r.tracer.finished('unsent')
    r.tracer.abandon('abandoned')
    r.clock.t += 60_000; mock.timers.tick(60_000)
    assert.deepEqual(r.waiting(), [])
    assert.equal(r.finished().length, 2)
  }))

  test('its timer never keeps the process alive', () => {
    const real = globalThis.setTimeout
    let unrefs = 0
    globalThis.setTimeout = (...a) => { const t = real(...a); const u = t.unref.bind(t); t.unref = () => { unrefs++; return u() }; return t }
    try {
      const r = rig()
      r.tracer.submitted('r1', { trigger: 'press' })
      r.tracer.finished('r1')
    } finally { globalThis.setTimeout = real }
    assert.equal(unrefs, 1)
  })

  test('a request nobody finished cannot pile up', () => {
    const r = rig()
    for (let i = 0; i < 500; i++) r.tracer.submitted(`r${i}`, { trigger: 'press' })
    assert.ok(r.tracer.open() <= 64)
    for (let i = 0; i < 500; i++) r.tracer.abandon(`r${i}`)
    assert.equal(r.tracer.open(), 0)
  })
})

describe('it cannot break an answer', () => {
  test('a throwing emit or clock, and any argument, never reach the caller', () => {
    const bad = createAnswerTracer({ now: () => { throw new Error('clock') }, emit: () => { throw new Error('sink') } })
    const good = createAnswerTracer({ now: () => 1, emit: () => { throw new Error('sink') } })
    const hostile = new Proxy({}, { get() { throw new Error('getter') } })
    for (const t of [bad, good]) {
      for (const a of [undefined, null, 0, 'x', hostile]) {
        t.submitted('r', a); t.submitted(a, a)
        t.providerStarted('r', a); t.firstText(a)
        t.ending('r', a); t.finished('r', a); t.finished(a, a); t.abandon(a)
      }
    }
  })

  test('errorFields never throws, whatever it is given', () => {
    const hostile = new Proxy({}, { get() { throw new Error('getter') } })
    for (const opts of [null, undefined, 0, 'x', [], hostile]) {
      for (const err of [new Error('boom'), null, undefined, 'text', 7, hostile]) {
        const f = errorFields(err, opts)
        assert.equal(typeof f.error_type, 'string')
        assert.equal(typeof f.error_message, 'string')
      }
    }
    assert.equal(errorFields(new Error('boom'), null).error_message, 'boom')
    assert.equal(errorFields(new Error('boom'), { provider: 'openai', httpStatus: 429, providerCode: 'rate_limited' }).provider_code, 'rate_limited')
  })
})
