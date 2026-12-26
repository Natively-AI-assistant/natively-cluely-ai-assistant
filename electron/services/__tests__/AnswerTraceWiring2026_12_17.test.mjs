// Every way an answer can end sends exactly one `answer_finished` (2026-12-17,
// plan task 5; the tracer itself: AnswerTrace2026_12_17.test.mjs).
//
// This EXECUTES the real answer paths out of the compiled bundles with fakes in
// place of the AI: the IntelligenceEngine (What to answer, Auto Answer), the chat
// handler (V3 and legacy), the What to answer handler, Direct Assist and the
// phone's chat. The events are read from the local telemetry log each bundle
// writes, so they have been through TelemetryService and the real catalogue.
//
// Nothing here depends on the platform: one shared implementation, no
// process.platform branch on any of these lines.
//
// Requires: npm run build:electron.
import { test, describe, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import Module, { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { errorFields } from '../telemetry/scrubCore.mjs'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const compiled = (rel) => path.join(ROOT, 'dist-electron/electron', rel)

// ── A place of its own: the telemetry log goes to <cwd>/logs until main.ts configures it.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'answer-trace-wiring-'))
process.chdir(userData)
// The database too. `npm test` points NATIVELY_TEST_USERDATA at one folder for
// every test file, and DatabaseManager prefers it over app.getPath, so without
// this the modes table was shared with the files running beside this one. On
// the Windows runner one of them changed the active mode during the 8 s wait
// below, and the legacy chat box's mode check at the end (correctly) read it
// as a mode change: 'mode_changed' instead of 'timeout'.
process.env.NATIVELY_TEST_USERDATA = userData
const LOG = path.join(userData, 'logs', 'telemetry.jsonl')
const events = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const finished = () => events().filter((e) => e.name === 'answer_finished').map((e) => e.properties)
const brief = (p) => ({ trigger: p.trigger, outcome: p.outcome, ...(p.error_kind ? { error_kind: p.error_kind } : {}), ...(p.route ? { who: `${p.route}/${p.provider}/${p.model}` } : {}) })
/** The one event, short. Fails when there are none or two. */
const only = () => { const all = finished(); assert.equal(all.length, 1, JSON.stringify(all)); return brief(all[0]) }

const noop = () => {}
const handlers = new Map()
const listeners = new Map()
const windowSends = []
const win = { isDestroyed: () => false, webContents: { send: (channel, ...args) => windowSends.push([channel, ...args]) } }
const fakeElectron = {
  app: {
    getPath: () => userData, getAppPath: () => ROOT, isPackaged: false,
    getVersion: () => '0.0.0-test', getName: () => 'natively',
    on: noop, once: noop, off: noop, removeAllListeners: noop, whenReady: () => Promise.resolve(), isReady: () => true,
  },
  BrowserWindow: Object.assign(function BrowserWindow() {}, { getAllWindows: () => [win], getFocusedWindow: () => win }),
  ipcMain: {
    handle: (channel, fn) => handlers.set(channel, fn), handleOnce: (channel, fn) => handlers.set(channel, fn),
    on: (channel, fn) => listeners.set(channel, fn), once: noop, off: noop,
    removeHandler: noop, removeListener: noop, removeAllListeners: noop, listenerCount: () => 0, emit: noop,
  },
  dialog: {}, desktopCapturer: {}, shell: {}, systemPreferences: {},
  safeStorage: {
    isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s, 'utf8'),
    decryptString: (b) => Buffer.from(b).toString('utf8'), getSelectedStorageBackend: () => 'basic_text',
  },
  nativeTheme: { on: noop }, screen: { on: noop, getAllDisplays: () => [] },
  session: {}, globalShortcut: {}, Menu: {}, Tray: {}, clipboard: {},
}
const fakeNative = new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : function nativeStub() {}) })
const origLoad = Module._load
Module._load = function patched(request, ...rest) {
  if (request === 'electron') return fakeElectron
  if (/[\\/]native-module[\\/]index\.[^\\/]+\.node$/.test(request)) return fakeNative
  return origLoad.call(this, request, ...rest)
}
// Nothing here may reach a real endpoint.
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: 'not_stubbed' }) })

const NATIVELY = { route: 'natively', provider: 'natively', model: 'natively' }
const GEMINI = { route: 'own', provider: 'gemini', model: 'gemini-3.1-flash-lite' }
const N = 'natively/natively/natively'
const G = 'own/gemini/gemini-3.1-flash-lite'
const QUESTION = 'Why did you choose PostgreSQL over the alternatives for this service?'
const ANSWER = 'I picked PostgreSQL for the ecosystem and the tooling around it, and because the team already knew it well.'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const gateOf = () => { let open; const p = new Promise((r) => { open = r }); return { p, open } }

beforeEach(() => { fs.rmSync(LOG, { force: true }); windowSends.length = 0 })

// ─────────────────────────────────────────────────────────────────────────────
const { IntelligenceEngine } = require(compiled('IntelligenceEngine.js'))
const { SessionTracker } = require(compiled('SessionTracker.js'))

/** An engine whose AI is `stream(args, run)`. Who answered is noted under the turn's signal, as LLMHelper does when it opens one. */
function makeEngine(stream, { who = NATIVELY } = {}) {
  const notes = new WeakMap()
  const session = new SessionTracker()
  const engine = new IntelligenceEngine({ setNegotiationCoachingHandler() {}, answeredBy: (s) => (s && notes.get(s)) ?? null }, session)
  /** The interviewer asks it aloud: what a press with no question of its own answers. */
  const heard = () => session.addTranscript({ speaker: 'interviewer', text: QUESTION, timestamp: Date.now(), final: true })
  engine.lastTriggerTime = 0
  let run = 0
  engine.whatToAnswerLLM = {
    async *generateStream(...args) {
      const n = run++
      if (who) notes.set(args[12], typeof who === 'function' ? who(n) : who)
      yield* stream(args, n)
    },
  }
  engine.planSuggestionTrigger = async () => ({ kind: 'answer', reason: 'answerable_question', confidence: 0.9 })
  const shown = []
  engine.on('suggested_answer', (a) => shown.push(a))
  engine.on('error', noop)
  return { engine, shown, notes, heard }
}
const says = (text) => async function* () { yield text }
const press = (engine, question = QUESTION, opts = {}) => engine.runWhatShouldISay(question, 0.9, undefined, { skipCooldown: true, ...opts })
const NO_AI = 'No AI provider configured. Please add at least one API key in Settings.'
/** The user saw an error and no AI was ever reached. */
const failedBeforeAi = (trigger, kind) => ({ trigger, outcome: 'failed', error_kind: kind, who: 'none/undefined/undefined' })

describe('What to answer: one event for each way it ends', () => {
  test('a whole answer', async () => {
    const { engine, shown } = makeEngine(says(ANSWER))
    await press(engine)
    assert.deepEqual(shown, [ANSWER])
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'answered', who: N })
    const [p] = finished()
    assert.ok(p.first_word_ms <= p.total_ms)
    assert.ok(!JSON.stringify(p).includes('PostgreSQL'), 'nothing of the question or the answer')
  })

  test('a press with no question of its own is a press, counted from the key', async () => {
    const { engine, heard } = makeEngine(says(ANSWER))
    heard()
    await press(engine, '', { pressedAt: performance.now() - 5000 })
    assert.equal(only().trigger, 'press')
    const { first_word_ms: first, total_ms: total } = finished()[0]
    // On the press's own clock (tracerNow): another clock would count from the dispatch, or from 1970.
    for (const ms of [first, total]) assert.ok(ms >= 5000 && ms < 7000, `${first} ${total}`)
  })

  test('a press that starts again from the finished question is one request, answered by the second run', async () => {
    const hold = gateOf()
    const asked = []
    const { engine, shown } = makeEngine(async function* (_args, n) {
      asked.push(n)
      if (n === 0) { yield 'Zero occurrences of a type are fine, and so is '; await hold.p; throw new Error('503 from a run nobody reads any more') }
      yield ANSWER
    }, { who: (n) => (n === 0 ? GEMINI : NATIVELY) })
    const hear = (text, final) => engine.handleTranscript({ speaker: 'interviewer', text, timestamp: Date.now(), final, confidence: 0.9 })
    hear('You know? There could be zero', false)
    const pressed = engine.runWhatShouldISay(undefined, 0.8, undefined, { skipCooldown: true, forceFresh: true })
    while (asked.length < 1) await sleep(5)
    hear('You know? There could be zero one two or, you know, something like that. You know? So', true)
    assert.equal(await pressed, ANSWER)
    hold.open()
    await sleep(50)
    assert.deepEqual(asked, [0, 1])
    assert.deepEqual(shown, [ANSWER])
    assert.deepEqual(only(), { trigger: 'press', outcome: 'answered', who: N })
  })

  test('the AI that gave the words, not the one tried first', async () => {
    const { engine, notes } = makeEngine(async function* (args) { notes.set(args[12], GEMINI); yield ANSWER })
    await press(engine)
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'answered', who: G })
  })

  test('cut off by the AI', async () => {
    const { engine } = makeEngine(async function* (args) { yield ANSWER; args[13].truncated = true; args[13].reason = 'length' })
    await press(engine)
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'answered', error_kind: 'cut_off', who: N })
  })

  test('an AI error that the app put into words is a failure, with the real error', async () => {
    const { engine } = makeEngine(async function* (args) {
      args[13].error = Object.assign(new Error('429 Too Many Requests'), { status: 429 }); args[13].errorAfterText = false
      yield 'The AI is busy right now. Press again in a moment and it should work.'
    })
    await press(engine)
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'failed', error_kind: 'rate_limit', who: N })
    assert.equal(finished()[0].http_status, 429)
  })

  test('an AI error that is thrown', async () => {
    const { engine } = makeEngine(async function* () { throw Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' }) })
    await press(engine)
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'failed', error_kind: 'network', who: N })
  })

  test('nothing came back and the second try gave nothing either: a fixed line was shown', async () => {
    const { engine, shown } = makeEngine(async function* () {})
    await press(engine)
    assert.equal(shown.length, 1)
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'message', error_kind: 'no_text', who: N })
    assert.equal(finished()[0].first_word_ms, undefined)
  })

  test('nothing came back, and the second try answered: answered, by whoever gave it', async () => {
    const { engine, notes } = makeEngine(async function* () {})
    engine.regenerateUsableAnswer = async ({ signal }) => { notes.set(signal, GEMINI); return ANSWER }
    await press(engine)
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'answered', who: G })
  })

  test('the AI said no answer was needed, on a press: a fixed line was shown', async () => {
    const { engine } = makeEngine(says('[[NO_ACTION]]'))
    engine.regenerateUsableAnswer = async () => null
    await press(engine)
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'message', error_kind: 'declined', who: N })
  })

  test('replaced by a newer question: two requests, two events', async () => {
    const gate = gateOf()
    const { engine } = makeEngine(async function* (_a, n) { if (n === 0) { yield ANSWER; await gate.p } yield ANSWER })
    const first = press(engine)
    await sleep(20)
    const second = press(engine)
    gate.open()
    await Promise.all([first, second])
    const all = finished()
    assert.equal(all.length, 2, JSON.stringify(all))
    assert.equal(new Set(all.map((p) => p.request_id)).size, 2)
    assert.deepEqual(all.map((p) => p.error_kind).sort(), ['superseded', undefined])
  })

  for (const [why, kind] of [[undefined, 'session_ended'], ['mode_changed', 'mode_changed']]) {
    test(`stopped by the engine's reset: ${kind}, and not an error`, async () => {
      const gate = gateOf()
      const { engine, shown } = makeEngine(async function* () { await gate.p; yield ANSWER })
      const run = press(engine)
      await sleep(20)
      engine.reset(why)
      gate.open()
      await run
      assert.deepEqual(shown, [])
      assert.deepEqual(only(), { trigger: 'typed', outcome: 'empty', error_kind: kind, who: N })
      assert.equal(finished()[0].error_type, undefined)
    })
  }

  test('a press asked again with a cropped screenshot is one request', async () => {
    const { engine, shown, heard } = makeEngine(says(ANSWER))
    heard()
    const answerRef = {}
    await press(engine, '', { answerRef })
    const { id } = answerRef
    await press(engine, '', { answerRef })
    assert.equal(answerRef.id, id)
    assert.equal(shown.length, 2)
    assert.deepEqual(finished(), [], 'the caller ends it')
    assert.ok(answerRef.id && answerRef.signal)
  })

  test('no AI set up (no key at all): a failed answer', async () => {
    const { engine, shown } = makeEngine(says(ANSWER))
    engine.whatToAnswerLLM = null
    engine.answerLLM = null
    await press(engine)
    assert.equal(shown.length, 1, 'the set-up line')
    assert.deepEqual(only(), failedBeforeAi('typed', 'no_provider'))
  })

  test('no AI set up, as the dispatch says it', async () => {
    await press(makeEngine(boom(NO_AI), { who: null }).engine)
    assert.deepEqual(only(), failedBeforeAi('typed', 'no_provider'))
  })

  test('a screenshot and no AI that reads one: the app says so in place of an answer', async () => {
    const { engine, shown } = makeEngine(says("I can't read screenshots with the current setup. Add an API key (OpenAI, Claude, Gemini, or Groq) or enable a vision-capable Ollama model in Settings."),
      { who: { error: new Error('No vision-capable provider configured. Add an API key (OpenAI, Claude, Gemini, or Groq).') } })
    await press(engine)
    assert.equal(shown.length, 1)
    assert.deepEqual(only(), failedBeforeAi('typed', 'no_provider'))
  })

  test('Natively\'s own error before any AI was opened', async () => {
    const { engine } = makeEngine(says(ANSWER))
    const context = engine.session.getContext.bind(engine.session)
    let threw = 0
    engine.session.getContext = (s) => { if (s === 180) { threw++; throw new TypeError('x is not a function') } return context(s) }
    await press(engine)
    assert.ok(threw > 0)
    assert.deepEqual(only(), failedBeforeAi('typed', 'internal'))
    assert.equal(finished()[0].error_type, 'TypeError')
    fs.rmSync(LOG, { force: true })
    await press(makeEngine(boom('Cannot read properties of undefined'), { who: null }).engine)
    assert.deepEqual(only(), failedBeforeAi('typed', 'internal'))
  })

  test('the older single-call path gives an error: who answered is unknown, not "none"', async () => {
    const { engine } = makeEngine(says(ANSWER))
    engine.whatToAnswerLLM = null
    engine.answerLLM = { generate: async () => { throw Object.assign(new Error('said no'), { status: 502 }) } }
    await press(engine)
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'failed', error_kind: 'server_error' })
  })

  test('a throttled trigger is not an answer: nothing sent', async () => {
    const other = makeEngine(says(ANSWER)).engine
    other.lastTriggerTime = Date.now()
    await other.runWhatShouldISay(QUESTION, 0.9, undefined, {})
    assert.deepEqual(finished(), [])
  })

  for (const [what, text] of [['a leaked schema stub', '{"type": "object"}'], ['a leaked prompt block', '<answer_contract>Answer in two sentences.</answer_contract>']]) {
    test(`${what}: a fixed line was shown in its place`, async () => {
      const { engine, shown } = makeEngine(says(text))
      await press(engine)
      assert.equal(shown.length, 1)
      assert.notEqual(shown[0], text)
      assert.deepEqual(only(), { trigger: 'typed', outcome: 'message', error_kind: 'unusable', who: N })
    })
  }

  test('the old AnswerLLM path: answered, and who answered is left out', async () => {
    const { engine, shown } = makeEngine(says(ANSWER))
    engine.whatToAnswerLLM = null
    engine.answerLLM = { generate: async () => ANSWER }
    await press(engine)
    assert.deepEqual(shown, [ANSWER])
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'answered' })
  })

  test('every word came from the app and none was an error: nothing sent', async () => {
    const { engine } = makeEngine(says('Which source should I use here: your résumé or the attached documents?'), { who: null })
    await press(engine)
    assert.deepEqual(finished(), [])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('Auto Answer: a draft is an answer only when it is taken', () => {
  const untilIdle = (engine) => new Promise((resolve) => {
    if (engine.getActiveMode() === 'idle') return resolve()
    const h = (mode) => { if (mode === 'idle') { engine.off('mode_changed', h); resolve() } }
    engine.on('mode_changed', h)
  })
  const dispatch = (engine, id) => engine.runAutoAnswer({
    id, text: QUESTION, confidence: 0.9, answerability: 0.9, dialogueAct: 'technical_question',
    isFollowUp: false, endpointSource: 'quiet_window', candidateGeneration: 1,
  }, { reuseSpeculative: true, context: '' })

  test('the decider stayed quiet: nothing sent', async () => {
    const { engine } = makeEngine(says(ANSWER))
    engine.prefetchAutoAnswer('q1', QUESTION)
    await untilIdle(engine)
    await sleep(10)
    assert.deepEqual(finished(), [])
  })

  test('a finished draft that is taken: one event, timed from the decision', async () => {
    const { engine, shown } = makeEngine(says(ANSWER))
    engine.prefetchAutoAnswer('q2', QUESTION)
    await untilIdle(engine)
    await sleep(60)
    await dispatch(engine, 'q2')
    assert.deepEqual(shown, [ANSWER])
    assert.deepEqual(only(), { trigger: 'auto_answer', outcome: 'answered', who: N })
    assert.ok(finished()[0].total_ms < 60, 'the time the draft took before is not the wait')
  })

  test('a draft taken while it still streams: one event, when it is on screen', async () => {
    const gate = gateOf()
    const { engine, shown } = makeEngine(async function* () { yield ANSWER.slice(0, 70); await gate.p; yield ANSWER.slice(70) })
    engine.prefetchAutoAnswer('q3', QUESTION)
    await sleep(20)
    await dispatch(engine, 'q3')
    assert.deepEqual(finished(), [])
    await sleep(120)
    gate.open()
    await untilIdle(engine)
    await sleep(20)
    assert.deepEqual(shown, [ANSWER])
    assert.deepEqual(only(), { trigger: 'auto_answer', outcome: 'answered', who: N })
    const { first_word_ms: first, total_ms: total } = finished()[0]
    assert.ok(first < 60 && total >= 120, `the words it had were painted when it was taken: ${first} of ${total}`)
  })

  test('a taken draft that a press replaces: both requests, one event each', async () => {
    const gate = gateOf()
    const { engine } = makeEngine(async function* (_a, n) { if (n === 0) { yield ANSWER.slice(0, 70); await gate.p } yield ANSWER })
    engine.prefetchAutoAnswer('q4', QUESTION)
    await sleep(20)
    await dispatch(engine, 'q4')
    const p = press(engine)
    gate.open()
    await p
    await sleep(20)
    const all = finished()
    assert.equal(all.length, 2, JSON.stringify(all))
    const taken = all.find((e) => e.trigger === 'auto_answer')
    assert.deepEqual([taken.outcome, taken.error_kind], ['answered', 'superseded'], 'its first words were on screen')
  })

  test('no draft, answered at once: auto_answer; the user speaks over it: user_spoke', async () => {
    const gate = gateOf()
    const { engine } = makeEngine(async function* (_a, n) { if (n === 1) await gate.p; yield ANSWER })
    await dispatch(engine, 'q5')
    assert.deepEqual(only(), { trigger: 'auto_answer', outcome: 'answered', who: N })
    fs.rmSync(LOG, { force: true })
    engine.lastTriggerTime = 0
    const run = dispatch(engine, 'q6')
    await sleep(20)
    engine.cancelAutomaticAnswer('user_barge_in')
    gate.open()
    await run
    assert.deepEqual(only(), { trigger: 'auto_answer', outcome: 'empty', error_kind: 'user_spoke', who: N })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// The handlers, as AnswerSaveAfterContextChange2026_09_25.test.mjs runs them.
const stub = (target) => new Proxy(target, { get: (t, key) => (key in t ? t[key] : key === 'then' ? undefined : () => undefined) })
let ai = async function* () {}
let outcome = { truncated: false }
let whoNow = NATIVELY
let answerRefs = []
let wta = async () => ANSWER
const notes = new WeakMap()
const signalIn = (args) => args.find((a) => a instanceof AbortSignal)
const open = (args) => { const s = signalIn(args); if (s && whoNow) notes.set(s, whoNow); return ai(s) }
const intelligenceManager = stub({
  getContextEpoch: () => 0, getFormattedContext: () => '', getLastAssistantMessage: () => null,
  runWhatShouldISay: async (_q, _c, _i, o) => { answerRefs.push(o.answerRef); return wta(o.answerRef) },
})
let directStream = async function* () {}
const llmHelper = stub({
  streamChat: (...args) => open(args),
  streamChatWithOutcome: (...args) => ({ stream: open(args), outcome }),
  answeredBy: (s) => (s && notes.get(s)) ?? null,
  isUsingOllama: () => false, isUsingCodexCli: () => false, getCodexSelectionAuthError: () => null,
  performanceIdentity: undefined,
  selectionStaysOnDevice: () => false,
  getDirectAssistSelection: () => ({ provider: 'gemini', model: 'gemini-3.1-flash-lite' }),
  getDirectAssistContextWindowTokens: () => 100000,
  listDirectAssistRungs: () => [
    { provider: 'gemini', model: 'gemini-3.1-flash-lite', priority: 0, isFallback: false },
    { provider: 'natively', model: 'natively', priority: 1, isFallback: true },
  ],
  streamDirectAssist: (...args) => directStream(...args),
})
const appState = stub({
  getIntelligenceManager: () => intelligenceManager,
  processingHelper: { getLLMHelper: () => llmHelper },
  getMainWindow: () => win,
  getWindowHelper: () => stub({ getOverlayWindow: () => win }),
  withFormulaScreenshot: async (_d, p) => p, formulaTextFor: (d) => d,
})
const phoneListeners = []
const origAdd = Set.prototype.add
Set.prototype.add = function capture(value) {
  if (typeof value === 'function' && /cmd\.type === ["']chat["']/.test(Function.prototype.toString.call(value))) phoneListeners.push(value)
  return origAdd.call(this, value)
}
try {
  try { require(compiled('ipcHandlers.js')).initializeIpcHandlers(appState) } catch { /* lifecycle wiring only */ }
} finally { Set.prototype.add = origAdd }

function senderOf(id) {
  const sent = []
  return { sent, event: { sender: { id, send: (...a) => sent.push(a), isDestroyed: () => false, once: noop, on: noop, removeListener: noop, getURL: () => 'http://127.0.0.1/?window=launcher' } } }
}
/** An AI that was asked and refused, and after it one the app held back: the note LLMHelper leaves, and what its dispatch throws. */
const OFF = () => Object.assign(new Error('Provider custom_provider is switched off in Settings > AI Providers'), { name: 'ProviderDisabledError' })
const heldBackAfter = (failed) => {
  const last = OFF()
  return {
    note: { route: 'own', provider: 'custom', model: 'custom', failed: last, before: { ...GEMINI, failed } },
    thrown: ['All configured AI providers failed to answer.', { code: 'PROVIDERS_EXHAUSTED', cause: last, firstProviderError: last }],
  }
}
const boom = (message, extra = {}) => async function* () { throw Object.assign(new Error(message), extra) }

for (const v3 of [true, false]) {
  describe(`the chat box, ${v3 ? 'V3' : 'legacy'} path`, () => {
    let id = v3 ? 100 : 200
    const ask = (opts = {}, s = senderOf(++id)) => {
      process.env.NATIVELY_CONTEXT_INTELLIGENCE_V3 = v3 ? '1' : '0'
      return { ...s, run: handlers.get('gemini-chat-stream')(s.event, 'What is the Q3 plan?', undefined, undefined, { skipSystemPrompt: false, ...opts }) }
    }
    beforeEach(() => { outcome = { truncated: false }; whoNow = NATIVELY; ai = says('The plan for Q3 is to ship the new pricing page first.') })

    test('a whole answer in the main window, typed in the overlay, and from the Answer button', async () => {
      const a = ask()
      await a.run
      assert.ok(a.sent.some(([c]) => c === 'gemini-stream-done'))
      await ask({ surface: 'live' }).run
      await ask({ surface: 'live', liveQuestion: true }).run
      assert.deepEqual(finished().map(brief), [
        { trigger: 'chat', outcome: 'answered', who: N },
        { trigger: 'typed', outcome: 'answered', who: N },
        { trigger: 'press', outcome: 'answered', who: N },
      ])
    })

    test('cut off', async () => {
      outcome = { truncated: true, reason: 'length' }
      await ask().run
      assert.deepEqual(only(), { trigger: 'chat', outcome: 'answered', error_kind: 'cut_off', who: N })
    })

    test('the error an AI gave, shown as the answer text', async () => {
      whoNow = { ...GEMINI, error: Object.assign(new Error('401 invalid key'), { status: 401 }) }
      ai = says('Error: the provider refused the request.')
      await ask().run
      assert.deepEqual(only(), { trigger: 'chat', outcome: 'failed', error_kind: 'auth', who: G })
    })

    test('the error an AI threw, with no other AI left', async () => {
      ai = boom('503 Service Unavailable', { status: 503 })
      await ask().run.catch(noop)
      const e = only()
      assert.equal(e.outcome, 'failed')
      assert.ok(['overloaded', 'server_error'].includes(e.error_kind), e.error_kind)
      assert.equal(e.who, N)
    })

    test('an AI that was asked and refused, then one that is switched off: the one that was asked, with its error', async () => {
      const { note, thrown } = heldBackAfter(Object.assign(new Error('429 Too Many Requests'), { status: 429 }))
      whoNow = note
      ai = boom(...thrown)
      const a = ask()
      await a.run.catch(noop)
      assert.ok(a.sent.some(([c]) => c === 'gemini-stream-error'), 'the user saw an error')
      assert.deepEqual(only(), { trigger: 'chat', outcome: 'failed', error_kind: 'rate_limit', who: G })
      assert.match(finished()[0].error_message, /429/)
    })

    test('the AI breaks off after its first words', async () => {
      ai = async function* () { yield 'The plan for Q3 is to ship the new pricing page '; throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) }
      await ask().run.catch(noop)
      const e = only()
      // V3 falls back to the legacy path, which meets the same error here.
      assert.deepEqual([e.outcome, e.error_kind], ['answered', 'cut_off'])
      assert.equal(finished()[0].error_code, 'ECONNRESET')
    })

    test('no AI is set up, or the only one is switched off', async () => {
      whoNow = null
      for (const message of [NO_AI, 'No AI provider is available: OpenAI is switched off in Settings > AI Providers. Switch one back on, or add another provider key.']) {
        fs.rmSync(LOG, { force: true })
        ai = boom(message)
        const a = ask()
        await a.run.catch(noop)
        assert.ok(a.sent.some(([c]) => c === 'gemini-stream-error'), 'the user saw an error')
        assert.deepEqual(only(), failedBeforeAi('chat', 'no_provider'))
      }
    })

    test('a screenshot and no AI that reads one: the app says so in place of an answer', async () => {
      whoNow = { error: new Error('No vision-capable provider configured. Please add an API key.') }
      ai = says('Error: no AI that can read screenshots is set up.')
      await ask().run
      assert.deepEqual(only(), failedBeforeAi('chat', 'no_provider'))
    })

    test('Natively\'s own error, and a used-up plan, before any AI was asked', async () => {
      whoNow = null
      for (const [message, kind] of [['Cannot read properties of undefined', 'internal'], ['Natively API HTTP 429 requestId=1: ai_quota_exceeded', 'plan_limit']]) {
        fs.rmSync(LOG, { force: true })
        ai = boom(message)
        await ask().run.catch(noop)
        assert.deepEqual(only(), failedBeforeAi('chat', kind))
      }
    })

    test('Codex is selected and signed out', async () => {
      const real = llmHelper.getCodexSelectionAuthError
      llmHelper.getCodexSelectionAuthError = () => 'Not signed in to ChatGPT. Sign in from Settings → AI Providers → OpenAI Codex, or run `codex login` in your terminal.'
      const a = ask()
      try { await a.run } finally { llmHelper.getCodexSelectionAuthError = real }
      assert.ok(a.sent.some(([c]) => c === 'gemini-stream-error'))
      assert.deepEqual(only(), failedBeforeAi('chat', 'no_provider'))
    })

    test('a skill that does not exist', async () => {
      const s = senderOf(++id)
      await handlers.get('gemini-chat-stream')(s.event, '/no-such-skill hello', undefined, undefined, {})
      assert.match(s.sent.find(([c]) => c === 'gemini-stream-error')[1], /not found/)
      assert.deepEqual(only(), failedBeforeAi('chat', 'not_sent'))
    })

    test('stopped before any AI was reached: nothing sent', async () => {
      whoNow = null
      const gate = gateOf()
      let asked = false
      ai = async function* () { asked = true; await gate.p; throw new Error('late') }
      const first = ask()
      for (let i = 0; i < 200 && !asked; i++) await sleep(10)
      assert.ok(asked)
      listeners.get('gemini-chat-stream-stop')(first.event)
      gate.open()
      await first.run.catch(noop)
      assert.deepEqual(finished(), [])
    })

    test('nothing came back', async () => {
      ai = async function* () {}
      await ask().run
      const e = only()
      assert.equal(e.error_kind, 'no_text')
      assert.equal(e.outcome, v3 ? 'empty' : 'message', 'the legacy path shows a fixed line')
    })

    for (const [how, kind] of [['stop', 'user_stopped'], ['newer', 'superseded']]) {
      test(`${kind}: one event for the stopped question, no error on it`, async () => {
        const gate = gateOf()
        let n = 0
        ai = async function* () { if (n++ === 0) { yield 'The plan for Q3 is to ship the new pricing page. '; await gate.p } yield 'And more after that.' }
        const first = ask()
        for (let i = 0; i < 200 && !first.sent.some(([c]) => c === 'gemini-stream-token'); i++) await sleep(10)
        let second
        if (how === 'stop') listeners.get('gemini-chat-stream-stop')(first.event)
        else second = ask({}, { sent: [], event: first.event })
        gate.open()
        await first.run
        await second?.run
        const all = finished()
        assert.equal(all.length, how === 'stop' ? 1 : 2, JSON.stringify(all))
        const stopped = all.find((p) => p.error_kind)
        assert.deepEqual(brief(stopped), { trigger: 'chat', outcome: 'answered', error_kind: kind, who: N })
        assert.equal(stopped.error_type, undefined)
      })
    }
  })
}

test('V3 fails before a word and the legacy path answers: one event, answered, no error', async () => {
  process.env.NATIVELY_CONTEXT_INTELLIGENCE_V3 = '1'
  outcome = { truncated: false }; whoNow = NATIVELY
  let n = 0
  ai = async function* () { if (n++ === 0) throw new Error('500 upstream'); yield 'The plan for Q3 is to ship the new pricing page first.' }
  await handlers.get('gemini-chat-stream')(senderOf(300).event, 'What is the Q3 plan?', undefined, undefined, { skipSystemPrompt: false })
  assert.equal(n, 2)
  assert.deepEqual(only(), { trigger: 'chat', outcome: 'answered', who: N })
  assert.equal(finished()[0].error_type, undefined)
})

describe('the What to answer handler', () => {
  test('hands one request to every run of the press, and ends it', async () => {
    answerRefs = []
    await handlers.get('generate-what-to-say')(senderOf(400).event, undefined, undefined, {})
    assert.equal(answerRefs.length, 1)
    assert.equal(typeof answerRefs[0], 'object')
    assert.deepEqual(finished(), [], 'the engine, replaced here, never said it was a request')
  })

  test('a press that ended in an error before the engine ran', async () => {
    const r = await handlers.get('generate-what-to-say')(senderOf(401).event, undefined, [''], {})
    assert.equal(r.error, 'Invalid image path payload')
    assert.deepEqual(only(), failedBeforeAi('press', 'not_sent'))
    fs.rmSync(LOG, { force: true })
    const real = wta
    wta = async () => { throw new TypeError('x is not a function') }
    try { await handlers.get('generate-what-to-say')(senderOf(402).event, undefined, undefined, {}) } finally { wta = real }
    assert.deepEqual(only(), failedBeforeAi('press', 'internal'))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('a question from the phone', () => {
  const ask = () => phoneListeners[0]({ type: 'chat', message: 'what did we decide on pricing?' })
  beforeEach(() => { whoNow = NATIVELY; ai = says('You decided to keep the monthly plan at the same price.') })

  test('answered', async () => {
    assert.equal(phoneListeners.length, 1)
    await ask()
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'answered', who: N })
  })
  test('an AI error', async () => {
    ai = boom('fetch failed', { code: 'ECONNRESET' })
    await ask()
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'failed', error_kind: 'network', who: N })
  })
  test('an AI that was asked and refused, then one that is switched off', async () => {
    const { note, thrown } = heldBackAfter(Object.assign(new Error('429 Too Many Requests'), { status: 429 }))
    whoNow = note
    ai = boom(...thrown)
    await ask()
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'failed', error_kind: 'rate_limit', who: G })
  })
  test('no AI is set up, and Natively\'s own error before any AI', async () => {
    whoNow = null
    for (const [message, kind] of [[NO_AI, 'no_provider'], ['Cannot read properties of undefined', 'internal']]) {
      fs.rmSync(LOG, { force: true })
      ai = boom(message)
      await ask()
      assert.deepEqual(only(), failedBeforeAi('typed', kind))
    }
  })
  test('nothing came back', async () => {
    ai = async function* () {}
    await ask()
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'empty', error_kind: 'no_text', who: N })
  })
  test('replaced by a newer phone question', async () => {
    const gate = gateOf()
    let n = 0
    ai = async function* () { if (n++ === 0) { yield 'You decided '; await gate.p } yield 'to keep the plan as it is.' }
    const first = ask()
    await sleep(60)
    const second = ask()
    gate.open()
    await Promise.all([first, second])
    const all = finished()
    assert.equal(all.length, 2, JSON.stringify(all))
    assert.deepEqual(all.map((p) => p.error_kind).sort(), ['superseded', undefined])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
describe('Direct Assist', () => {
  let seq = 0
  const ask = async (extra = {}, s = senderOf(500 + seq)) => {
    process.env.NATIVELY_DIRECT_ASSIST = '1'
    const requestId = `da-${++seq}`
    const reply = await handlers.get('direct-assist-stream')(s.event, { requestId, source: 'typed', currentRequest: 'Summarise the plan.', ...extra })
    return { ...s, requestId, reply }
  }
  const settle = async (n = 1) => { for (let i = 0; i < 300 && finished().length < n; i++) await sleep(10) }
  const on = async () => { const r = await handlers.get('set-direct-assist-enabled')({}, true); assert.equal(r.success, true, JSON.stringify(r)) }

  test('answered by the fallback: its name, one event, no error', async () => {
    await on()
    directStream = async function* (_r, _s, rung) {
      if (rung.provider === 'gemini') throw Object.assign(new Error('401 invalid api key'), { status: 401 })
      yield 'The plan is to ship first.'
    }
    const r = await ask()
    assert.equal(r.reply.accepted, true, JSON.stringify(r.reply))
    await settle()
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'answered', who: N })
    assert.equal(finished()[0].error_type, undefined)
  })

  test('a screenshot or spoken question is a press; every AI refusing is a failure', async () => {
    await on()
    directStream = async function* () { throw Object.assign(new Error('401 invalid api key'), { status: 401 }) }
    await ask({ source: 'stt' })
    await settle()
    const e = only()
    assert.equal(e.trigger, 'press')
    assert.deepEqual([e.outcome, e.error_kind, e.who], ['failed', 'auth', G])
  })

  test('stopped by the user, and replaced by the next one', async () => {
    await on()
    const gate = gateOf()
    let n = 0
    directStream = async function* () { if (n++ < 2) { yield 'The plan '; await gate.p } yield 'is to ship.' }
    const s = senderOf(900)
    const first = await ask({}, s)
    await sleep(60)
    await handlers.get('direct-assist-cancel')(s.event, first.requestId)
    await settle(1)
    await ask({}, s)
    await sleep(60)
    await ask({}, s)
    gate.open()
    await settle(3)
    assert.deepEqual(finished().map((p) => p.error_kind), ['user_stopped', 'superseded', undefined])
  })

  describe('an AI the user runs never sends its own words (AR13)', () => {
    /** `rung` is picked and throws `error`, and so does each of `spares` with its own: the event, and what the window was told. */
    const failing = async (rung, error, spares = []) => {
      await on()
      fs.rmSync(LOG, { force: true })
      const { listDirectAssistRungs, getDirectAssistSelection } = llmHelper
      Object.assign(llmHelper, { getDirectAssistSelection: () => rung, listDirectAssistRungs: () => [rung, ...spares.map((x) => x.rung)].map((r, i) => ({ ...r, priority: i, isFallback: i > 0 })) })
      try {
        directStream = async function* (_r, _s, at) { throw spares.find((x) => x.rung.provider === at.provider)?.error ?? error }
        const r = await ask()
        assert.equal(r.reply.accepted, true, JSON.stringify(r.reply))
        await settle()
        only()
        return { event: finished()[0], told: r.sent.map(([, e]) => e).find((e) => e?.type === 'error') }
      } finally { Object.assign(llmHelper, { listDirectAssistRungs, getDirectAssistSelection }) }
    }

    test('a gateway model name that the 240 characters cut off', async () => {
      const { event, told } = await failing({ provider: 'litellm', model: 'litellm/acme-finance-prod-gpt-4o-mini' }, Object.assign(new Error(
        '400 litellm.BadRequestError: AzureException - The API deployment for this resource does not exist. If you created the deployment within the last 5 minutes, please wait a moment and try again. See docs. Received Model Group=acme-finance-prod-gpt-4o-mini Available Model Group Fallbacks=None'), { status: 400 }))
      assert.match(told.error.detail, /Model Group=acme-finance[a-z0-9-]*…?$/, 'the window is told what it was told before')
      assert.ok(!told.error.detail.includes('acme-finance-prod-gpt-4o-mini'), 'the name is cut off')
      assert.doesNotMatch(JSON.stringify(event), /acme|finance/i)
      assert.deepEqual([event.provider, event.model, event.error_message, event.error_code, event.http_status], ['litellm', 'custom', `litellm: ${event.error_kind} (HTTP 400)`, 'PROVIDER_ERROR', 400])
    })

    test('a saved endpoint whose host cannot be found', async () => {
      const { event, told } = await failing({ provider: 'custom', model: 'acme-7b' }, Object.assign(new Error('getaddrinfo ENOTFOUND llm.globex.example'), { code: 'ENOTFOUND' }))
      assert.equal(told.error.detail, 'llm.globex.example')
      assert.doesNotMatch(JSON.stringify(event), /globex|acme/i)
      assert.deepEqual([event.error_kind, event.error_message], ['network', 'custom: network'])
    })

    test('a gateway error that lists the other models on it', async () => {
      const { event } = await failing({ provider: 'ninerouter', model: 'ninerouter/acme/gpt' }, Object.assign(new Error("key can only access models=['northwind-llm', 'initech-70b']. Tried acme/gpt"), { status: 403 }))
      assert.doesNotMatch(JSON.stringify(event), /northwind|initech|acme/i)
      assert.deepEqual([event.error_kind, event.error_message], ['auth', 'ninerouter: auth (HTTP 403)'])
    })

    test('two AIs were tried and only one of them is theirs: the error and the name are the same AI\'s', async () => {
      const notFound = Object.assign(new Error('getaddrinfo ENOTFOUND llm.globex.example'), { code: 'ENOTFOUND' })
      const first = await failing({ provider: 'custom', model: 'acme-7b' }, notFound, [{ rung: { provider: 'openai', model: 'gpt-5.5' }, error: Object.assign(new Error('401 no'), { status: 401 }) }])
      assert.equal(first.told.error.attempts.length, 2)
      assert.deepEqual([first.event.provider, first.event.model, first.event.error_message], ['custom', 'custom', 'custom: network'])
      // The picked one is switched off, so the first that was sent the request is Ollama, with a model of their own.
      const then = await failing({ provider: 'gemini', model: 'gemini-3.1-flash-lite' }, OFF(), [{ rung: { provider: 'ollama', model: 'acme-support-7b' }, error: Object.assign(new Error("Ollama /api/chat 500: acme-support-7b crashed"), { status: 500 }) }])
      assert.deepEqual([then.event.provider, then.event.model, then.event.error_message], ['ollama', 'custom', 'ollama: server_error (HTTP 500)'])
      assert.doesNotMatch(JSON.stringify([first.event, then.event]), /acme|globex/i)
    })

    test('a built-in AI keeps its scrubbed words', async () => {
      const { event } = await failing({ provider: 'openai', model: 'gpt-5.5' }, Object.assign(new Error('400 The requested model cannot be used with this endpoint.'), { status: 400 }))
      assert.deepEqual([event.model, event.error_message], ['gpt-5.5', 'The requested model cannot be used with this endpoint.'])
    })
  })

  test('cut off after its first words', async () => {
    await on()
    directStream = async function* () { yield 'The plan '; throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) }
    await ask()
    await settle()
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'answered', error_kind: 'cut_off', who: G })
  })

  test('a request refused before an AI sees it: the user saw an error, so it is a failed answer', async () => {
    await on()
    const r = await ask({ currentRequest: '' })
    assert.equal(r.reply.accepted, false)
    assert.deepEqual(only(), failedBeforeAi('typed', 'not_sent'))
  })

  test('a skill that does not exist: not sent, and its name is not in the event', async () => {
    await on()
    const r = await ask({ currentRequest: 'hello', skillId: 'my-private-skill' })
    assert.equal(r.reply.error.code, 'SKILL_NOT_FOUND')
    assert.deepEqual(only(), failedBeforeAi('typed', 'not_sent'))
    assert.ok(!JSON.stringify(events()).includes('my-private-skill'))
  })

  test('ChatGPT refuses a login that has expired: Codex was asked', async () => {
    await on()
    directStream = async function* () { throw new Error('Codex session expired. Please sign in again from Settings → AI Providers.') }
    await oneAi(async () => { await ask(); await settle() })
    const e = only()
    assert.deepEqual([e.outcome, e.who], ['failed', G])
  })

  test('no AI is selected', async () => {
    await on()
    const real = llmHelper.getDirectAssistSelection
    llmHelper.getDirectAssistSelection = () => null
    try { assert.equal((await ask({ source: 'screenshot' })).reply.accepted, false) } finally { llmHelper.getDirectAssistSelection = real }
    assert.deepEqual(only(), failedBeforeAi('press', 'no_provider'))
  })

  const oneAi = async (run) => {
    const real = llmHelper.listDirectAssistRungs
    llmHelper.listDirectAssistRungs = () => [{ provider: 'gemini', model: 'gemini-3.1-flash-lite', priority: 0, isFallback: false }]
    try { await run() } finally { llmHelper.listDirectAssistRungs = real }
  }
  const switchedOff = () => Object.assign(new Error('Provider gemini is switched off in Settings > AI Providers'), { name: 'ProviderDisabledError' })
  for (const [what, error] of [
    ['not set up', new Error('Codex CLI provider not configured')],
    ['switched off', switchedOff()],
    ['signed out', new Error('Not signed in to ChatGPT. Sign in from Settings → AI Providers → OpenAI Codex, or run `codex login` in your terminal.')],
  ]) {
    test(`the only AI is ${what}: no AI was reached, though one was named`, async () => {
      await on()
      directStream = async function* () { throw error }
      await oneAi(async () => { await ask(); await settle() })
      assert.deepEqual(only(), failedBeforeAi('typed', 'no_provider'))
    })
  }

  test('the selected AI cannot take it and the fallback gives an error: the fallback\'s error, under its name', async () => {
    await on()
    directStream = async function* (_r, _s, rung) {
      throw rung.provider === 'gemini'
        ? switchedOff()
        : Object.assign(new Error('401 invalid api key'), { status: 401 })
    }
    await ask()
    await settle()
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'failed', error_kind: 'auth', who: N })
  })

  test('the same request sent twice is one answer', async () => {
    await on()
    const gate = gateOf()
    directStream = async function* () { await gate.p; yield 'The plan is to ship first.' }
    const s = senderOf(901)
    const first = await ask({}, s)
    const again = await handlers.get('direct-assist-stream')(s.event, { requestId: first.requestId, source: 'typed', currentRequest: 'Summarise the plan.' })
    assert.equal(again.accepted, false)
    gate.open()
    await settle()
    await sleep(30)
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'answered', who: G })
  })
})

// The real deadlines, so this one takes as long as a user waits (about 8 s): all three at once.
test('no word by the deadline: What to answer, the chat box (legacy) and the phone', async () => {
  const hang = () => async function* () { await new Promise(() => {}); yield '' }
  whoNow = NATIVELY; outcome = { truncated: false }; ai = hang()
  process.env.NATIVELY_CONTEXT_INTELLIGENCE_V3 = '0'
  const { engine, shown } = makeEngine(hang())
  await Promise.all([
    press(engine),
    handlers.get('gemini-chat-stream')(senderOf(800).event, 'What is the Q3 plan?', undefined, undefined, { skipSystemPrompt: false }),
    phoneListeners[0]({ type: 'chat', message: 'what did we decide on pricing?' }),
  ])
  assert.equal(shown.length, 1)
  assert.deepEqual(finished().map((p) => [p.trigger, p.outcome, p.error_kind, p.provider]).sort(), [
    ['chat', 'message', 'timeout', 'natively'], ['typed', 'empty', 'timeout', 'natively'], ['typed', 'message', 'timeout', 'natively'],
  ])
})

// ─────────────────────────────────────────────────────────────────────────────
describe('who answered, as LLMHelper knows it', () => {
  const { LLMHelper } = require(compiled('LLMHelper.js'))
  const helper = (over) => Object.assign(Object.create(LLMHelper.prototype), {
    textHealth: new Map(), currentModelId: 'gpt-5.5', useOllama: false, customProvider: null, activeCurlProvider: null, isLocalOnlyMode: false,
    activeModelIsUserEndpoint: () => false, observedLatencyFor: () => undefined, activeAnswerLatencyKey: () => 'test',
    hasNatively: () => true,
    ...over,
  })
  const drain = async (g) => { let t = ''; for await (const c of g) t += c; return t }

  test('the rung that answered after the selected one failed', async () => {
    const spare = { id: 'natively', name: 'Natively', isLocal: false, priority: 1, maxAttempts: 1, open: async function* () { yield 'Answer.' } }
    const h = helper({ buildTextSpareRungs: () => [spare] })
    const signal = new AbortController().signal
    const text = await drain(h.streamSelectedProviderWithFailover({
      id: 'openai_selected', name: 'OpenAI', open: async function* () { throw Object.assign(new Error('401'), { status: 401 }) },
      userContent: 'q', finalSystemPrompt: 's', thinkingBudget: 0, abortSignal: signal,
    }))
    assert.equal(text, 'Answer.')
    const { route, provider, model } = h.answeredBy(signal)
    assert.deepEqual({ route, provider, model }, NATIVELY)
    assert.equal(h.answeredBy(new AbortController().signal), null, 'another answer is another signal')
    assert.equal(h.answeredBy(undefined), null)
  })

  test('the Gemini ladder names the rung it is on', async () => {
    const h = helper({ client: {}, currentModelId: 'gemini-3.8-flash', streamWithGeminiModel: async function* () { yield 'Answer.' } })
    const signal = new AbortController().signal
    await drain(h.streamGeminiTextCascade('q', undefined, 's', signal))
    const who = h.answeredBy(signal)
    assert.deepEqual([who.route, who.provider], ['own', 'gemini'])
    assert.match(who.model, /^gemini-/)
  })

  test('khd0738: a Natively plan whose default model is another id is served by Natively; nothing else changes', () => {
    const plan = { client: null, openaiClient: null, claudeClient: null, groqClient: null }
    assert.equal(helper(plan).modelServedByNatively('gemini-3.1-flash-lite'), true)
    assert.equal(helper(plan).modelServedByNatively('gpt-5.5'), true)
    assert.equal(helper(plan).modelServedByNatively('natively'), true)
    assert.equal(helper({ ...plan, client: {} }).modelServedByNatively('gemini-3.1-flash-lite'), false, 'their own Gemini key answers')
    assert.equal(helper({ ...plan, openaiClient: {} }).modelServedByNatively('gpt-5.5'), false, 'their own OpenAI key answers')
    assert.equal(helper({ ...plan, useOllama: true }).modelServedByNatively('gemini-3.1-flash-lite'), false)
    assert.equal(helper({ ...plan, hasNatively: () => false }).modelServedByNatively('gemini-3.1-flash-lite'), false)
    assert.equal(helper(plan).modelServedByNatively(''), false)
  })
})

// The real routing (_streamChatInner) with only the calls to each AI replaced.
describe('who answered, through the real dispatch', () => {
  const { LLMHelper } = require(compiled('LLMHelper.js'))
  const { WhatToAnswerLLM } = require(compiled('llm/WhatToAnswerLLM.js'))
  function realHelper({ model, keys = [], natively = true }) {
    const called = []
    const h = Object.create(LLMHelper.prototype)
    Object.assign(h, {
      useOllama: false, checkOllamaAvailable: async () => false, ensureOllamaModelSelected: async () => false,
      currentModelId: model, pickConfiguredCustomProviderForFallback: () => null, getActiveModeGroundingInfo: () => null,
      isLocalOnlyMode: false, customProvider: null, activeCurlProvider: null, configuredCustomProviders: [],
      textHealth: new Map(), visionHealth: new Map(), answerLatency: new Map(), rateLimiters: {},
      assertOutboundScopes: noop, isProviderDisabled: () => false, hasNatively: () => natively,
      antigravityFallbackModel: () => null, isCodexAvailable: () => false, setNegotiationCoachingHandler: noop,
      modelVersionManager: { getAllVisionTiers: () => [] }, codexCliConfig: { enabled: false, model: '' },
    })
    for (const k of keys) h[`_${k}Client`] = {}
    if (keys.includes('gemini')) h._client = {}
    for (const k of Object.getOwnPropertyNames(LLMHelper.prototype)) {
      if (/^streamWith/.test(k)) h[k] = async function* () { called.push(k); yield ANSWER }
    }
    return { h, called }
  }
  const cases = [
    // model, the user's own keys, the AI that is called, as the event names it
    ['gemini-3.1-flash-lite', [], 'streamWithNatively', 'natively'],
    ['gemini-3.1-flash-lite', ['openai'], 'streamWithNatively', 'natively'],
    ['gemini-3.1-flash-lite', ['claude'], 'streamWithNatively', 'natively'],
    ['gemini-3.1-flash-lite', ['groq'], 'streamWithNatively', 'natively'],
    ['gemini-3.1-flash-lite', ['gemini'], 'streamWithGeminiModel', 'gemini'],
    ['gpt-5.5', [], 'streamWithNatively', 'natively'],
    ['gpt-5.5', ['openai'], 'streamWithOpenai', 'openai'],
    ['gpt-5.5', ['gemini'], 'streamWithGeminiModel', 'gemini'],
    ['natively', ['openai', 'gemini'], 'streamWithNatively', 'natively'],
  ]
  for (const [model, keys, streamer, provider] of cases) {
    test(`${model}, own keys: ${keys.join(', ') || 'none'} → ${provider}, and the funnel says the same`, async () => {
      const { h, called } = realHelper({ model, keys })
      const signal = new AbortController().signal
      const { stream } = h.streamChatWithOutcome('hello', undefined, undefined, 'SYS', true, true, [], signal, 0, { v3Owned: true })
      let text = ''
      for await (const t of stream) text += t
      assert.match(text, /PostgreSQL/)
      assert.deepEqual(called, [streamer])
      assert.equal(h.answeredBy(signal).provider, provider)
      assert.equal(h.modelServedByNatively(model), provider === 'natively')
    })
  }

  test('nothing is set up: What to answer, engine to dispatch', async () => {
    const { h, called } = realHelper({ model: 'gpt-5.5', natively: false })
    const engine = new IntelligenceEngine(h, new SessionTracker())
    engine.lastTriggerTime = 0
    engine.whatToAnswerLLM = new WhatToAnswerLLM(h)
    engine.on('error', noop)
    await press(engine)
    assert.deepEqual(called, [])
    assert.deepEqual(only(), failedBeforeAi('typed', 'no_provider'))
  })

  describe('every AI failed: the last one that was really asked, with its own error', () => {
    const TOO_MANY = () => Object.assign(new Error('[429 Too Many Requests] Resource has been exhausted'), { status: 429 })
    const fails = (called, name, error) => async function* () { called.push(name); throw error() }
    /** The user's saved endpoint, tried last and switched off in Settings: the real pick, the real call and its real refusal. */
    const withSwitchedOffEndpoint = (h) => Object.assign(h, {
      configuredCustomProviders: [{ id: 'mine', name: 'My gateway', curlCommand: 'curl https://gateway.example/v1/chat/completions -d {{TEXT}}' }],
      pickConfiguredCustomProviderForFallback: LLMHelper.prototype.pickConfiguredCustomProviderForFallback,
      streamWithCustom: LLMHelper.prototype.streamWithCustom,
      assertOutboundScopes: LLMHelper.prototype.assertOutboundScopes,
      isProviderDisabled: (id) => id === 'custom',
    })
    /** The press, from the engine to the dispatch: its one event, and the lines the user saw. */
    const pressed = async (h) => {
      const engine = new IntelligenceEngine(h, new SessionTracker())
      engine.lastTriggerTime = 0
      engine.whatToAnswerLLM = new WhatToAnswerLLM(h)
      const shown = []
      engine.on('suggested_answer', (a) => shown.push(a))
      engine.on('error', noop)
      await press(engine)
      return { event: only(), message: finished()[0].error_message, shown }
    }
    /** What the dispatch throws at its caller: what the user's line is made from. */
    const thrown = async (h, signal = new AbortController().signal) => {
      try { for await (const _ of h.streamChatWithOutcome('hello', undefined, undefined, 'SYS', true, true, [], signal, 0, { v3Owned: true }).stream); } catch (e) { return e }
      return undefined
    }

    test('Gemini gives a 429, and the saved endpoint after it is switched off', async () => {
      const { h, called } = realHelper({ model: 'gemini-3.1-flash-lite', keys: ['gemini'], natively: false })
      withSwitchedOffEndpoint(h)
      h.streamWithGeminiModel = fails(called, 'gemini', TOO_MANY)
      const { event, message, shown } = await pressed(h)
      assert.ok(called.includes('gemini'))
      assert.deepEqual([event.outcome, event.error_kind], ['failed', 'rate_limit'])
      assert.match(event.who, /^own\/gemini\/gemini-/)
      assert.match(message, /429/)
      assert.equal(shown.length, 1)
      // What the user's line is made from is the chain's last error, as before.
      const e = await thrown(h)
      assert.deepEqual([e.code, e.cause.name, e.firstProviderError.name], ['PROVIDERS_EXHAUSTED', 'ProviderDisabledError', 'ProviderDisabledError'])
    })

    test('the selected Groq model gives a 429 and falls through to it', async () => {
      const { h, called } = realHelper({ model: 'llama-3.3-70b-versatile', keys: ['groq'], natively: false })
      withSwitchedOffEndpoint(h)
      h.streamWithGroq = fails(called, 'groq', TOO_MANY)
      const { event } = await pressed(h)
      assert.ok(called.includes('groq'))
      assert.deepEqual([event.outcome, event.error_kind, event.who.split('/')[1]], ['failed', 'rate_limit', 'groq'])
    })

    test('Natively as the last resort gives an error, and the saved endpoint after it is switched off', async () => {
      const { h, called } = realHelper({ model: 'gemini-3.1-flash-lite' })
      withSwitchedOffEndpoint(h)
      h.streamWithNatively = fails(called, 'natively', () => Object.assign(new Error('Natively API stream HTTP 502 : bad gateway'), { status: 502 }))
      const { event } = await pressed(h)
      assert.ok(called.includes('natively'))
      assert.deepEqual([event.outcome, event.error_kind, event.who], ['failed', 'server_error', N])
    })

    test('every AI is switched off: none was reached', async () => {
      const { h, called } = realHelper({ model: 'gemini-3.1-flash-lite', keys: ['gemini'], natively: false })
      withSwitchedOffEndpoint(h)
      h.isProviderDisabled = () => true
      h.streamWithGeminiModel = async function* () { h.assertOutboundScopes('gemini', 'hello') }
      const { event } = await pressed(h)
      assert.deepEqual(called, [])
      assert.deepEqual(event, failedBeforeAi('typed', 'no_provider'))
    })

    test('two AIs were asked: the second one, and not the first one\'s error under its name', async () => {
      const { h, called } = realHelper({ model: 'gemini-3.1-flash-lite', keys: ['gemini'] })
      h.streamWithGeminiModel = fails(called, 'gemini', TOO_MANY)
      h.streamWithNatively = fails(called, 'natively', () => Object.assign(new Error('Natively API stream HTTP 502 : bad gateway'), { status: 502 }))
      const { event } = await pressed(h)
      assert.equal(called.at(-1), 'natively')
      assert.deepEqual([event.outcome, event.error_kind, event.who], ['failed', 'server_error', N])
    })

    test('a spare behind the selected AI is held back: the selected one, with its error', async () => {
      const t = require(compiled('services/telemetry/answerTrace.js'))
      for (const held of [
        OFF,
        () => Object.assign(new Error('blocked'), { name: 'VisionPolicyError' }),
        () => new Error('Cloud providers disabled in local-only mode'),
        () => new Error('Groq client not initialized'),
        () => new Error('Custom provider endpoint refused: 169.254.169.254'),
        () => Object.assign(new Error('Groq failed repeatedly (503 unavailable); not calling it again for 9s'), { status: 503, code: 'PROVIDER_CIRCUIT_OPEN' }),
        () => Object.assign(new Error('Groq: this turn already used its 3 provider attempts (503 unavailable)'), { status: 503, code: 'TURN_CALL_BUDGET_EXHAUSTED' }),
      ]) {
        const { h } = realHelper({ model: 'gpt-5.5', keys: ['openai'], natively: false })
        h.streamWithOpenai = async function* () { throw Object.assign(new Error('Incorrect API key provided'), { status: 401 }) }
        h.buildTextSpareRungs = () => [{ id: 'groq', name: 'Groq', isLocal: false, priority: 1, maxAttempts: 1, open: async function* () { throw held() } }]
        const signal = new AbortController().signal
        const error = await thrown(h, signal)
        assert.ok(error)
        const ending = t.streamEnding(t.nameAnsweringAi('x', h, signal, error), { error })
        assert.deepEqual([t.nameAnsweringAi('x', h, signal, error).provider, ending.errorKind, ending.unreached], ['openai', 'auth', undefined], held().message)
      }
    })

    test('the only AI fails and its parallel retry is held back by the breaker: its own error, not the breaker\'s', async () => {
      const t = require(compiled('services/telemetry/answerTrace.js'))
      const { h, called } = realHelper({ model: 'gpt-5.5', keys: ['openai'], natively: false })
      h.buildTextSpareRungs = () => []
      h.streamWithOpenai = fails(called, 'openai', () => Object.assign(new Error('429 Rate limit reached for requests'), { status: 429 }))
      const kinds = []
      for (let question = 0; question < 2; question++) {
        const signal = new AbortController().signal
        const error = await thrown(h, signal)
        const who = t.nameAnsweringAi('x', h, signal, error)
        kinds.push([who.provider, t.streamEnding(who, { error }).errorKind])
        if (question === 1) assert.equal(error.code, 'PROVIDER_CIRCUIT_OPEN', 'what the dispatch throws is as before')
      }
      assert.equal(called.length, 3, 'the breaker stopped the fourth call')
      assert.deepEqual(kinds, [['openai', 'rate_limit'], ['openai', 'rate_limit']])
    })

    test('two parallel calls to one AI: each failure is told, and the one that was cancelled is not', async () => {
      const { runStreamingTextFallback, DEFAULT_TEXT_FALLBACK_CONFIG } = require(compiled('llm/textStreamFallback.js'))
      const cfg = { ...DEFAULT_TEXT_FALLBACK_CONFIG, maxAttempts: 1, hedgeEnabled: true, hedgeDelayDefaultMs: 5, hedgeDelayMinMs: 5, hedgeDelayMaxMs: 5 }
      const run = async (primary, partner) => {
        const told = []
        let text = ''
        let error
        const rung = { id: 'a', name: 'A', isLocal: false, priority: 0, open: primary, hedgeWith: { id: 'a#hedge', name: 'A again', open: partner } }
        try {
          for await (const c of runStreamingTextFallback([rung], new Map(), cfg, { onRungFailed: (id, e) => told.push([id, e.message]) })) text += c
        } catch (e) { error = e.message }
        await sleep(30)
        return { told, text, error }
      }
      const after = (ms, message) => async function* () { await sleep(ms); throw new Error(message) }
      // The retry is refused at once while the first call is still out: the chain throws the refusal, as before.
      // In that order whatever the computer is busy with: two timers of 5 and 30 ms came due together on a loaded Mac.
      let refused
      const retryRefused = new Promise((r) => { refused = r })
      const both = await run(async function* () { await retryRefused; await sleep(10); throw new Error('429') }, async function* () { refused(); throw new Error('held back') })
      assert.equal(both.error, 'held back')
      assert.deepEqual(both.told, [['a', 'held back'], ['a', '429'], ['a', 'held back']])
      // The retry answers: the first call is cancelled, which is not a failure.
      const won = await run(async function* (signal) { await new Promise((r) => signal.addEventListener('abort', r)); throw new Error('aborted') }, says(ANSWER))
      assert.deepEqual(won, { told: [], text: ANSWER, error: undefined })
    })

    describe('pressed again and again while it keeps failing', () => {
      const AGAIN = "No answer came back this time. Press again and I'll take another run at it."
      /** Four presses in a row in one session: for each, the calls that went out, its one event, and the line the user saw. */
      const four = async (h, called) => {
        const engine = new IntelligenceEngine(h, new SessionTracker())
        engine.whatToAnswerLLM = new WhatToAnswerLLM(h)
        let shown = []
        engine.on('suggested_answer', (a) => shown.push(a))
        engine.on('error', noop)
        const presses = []
        for (let n = 0; n < 4; n++) {
          fs.rmSync(LOG, { force: true })
          called.length = 0
          shown = []
          engine.lastTriggerTime = 0
          await press(engine)
          const e = only()
          presses.push({ calls: called.length, event: [e.outcome, e.error_kind, e.who], shown, raw: finished()[0] })
        }
        return presses
      }
      const onlyOpenAi = (error) => {
        const { h, called } = realHelper({ model: 'gpt-5.5', keys: ['openai'], natively: false })
        h.buildTextSpareRungs = () => []
        h.streamWithOpenai = fails(called, 'openai', error)
        return { h, called }
      }
      const NOBODY = 'none/undefined/undefined'

      for (const [what, error, kind] of [
        ['a wrong key', () => Object.assign(new Error('Incorrect API key provided'), { status: 401 }), 'auth'],
        ['a 429', () => Object.assign(new Error('429 Rate limit reached for requests'), { status: 429 }), 'rate_limit'],
      ]) {
        test(`${what}, and no other AI: named while it is asked, held back once the breaker is open`, async () => {
          const { h, called } = onlyOpenAi(error)
          const presses = await four(h, called)
          assert.deepEqual(presses.map((p) => p.calls), [2, 1, 0, 0])
          assert.deepEqual(presses.map((p) => p.event), [
            ['failed', kind, 'own/openai/gpt-5.5'], ['failed', kind, 'own/openai/gpt-5.5'],
            ['failed', 'held_back', NOBODY], ['failed', 'held_back', NOBODY],
          ])
          for (const { raw } of presses.slice(2)) {
            assert.equal(raw.error_code, 'PROVIDER_CIRCUIT_OPEN')
            assert.match(raw.error_message, /failed repeatedly \(503 unavailable\)/)
          }
          // The user's line is the one they got before this event had a name for it.
          assert.match(presses[0].shown[0], /^I couldn't reach the AI provider/)
          assert.deepEqual(presses.slice(1).map((p) => p.shown), [[AGAIN], [AGAIN], [AGAIN]])
        })
      }

      test('the only AI is the saved endpoint, switched off in Settings: never reached, never "overloaded"', async () => {
        const { h, called } = realHelper({ model: 'custom', natively: false })
        withSwitchedOffEndpoint(h)
        h.customProvider = h.configuredCustomProviders[0]
        h.buildTextSpareRungs = () => []
        const presses = await four(h, called)
        // Each refusal by the switch counts as a failed call. The third one, on press 2, opens the breaker: that press
        // still met the switch. Presses 3 and 4 meet only the breaker.
        assert.deepEqual(presses.map((p) => p.event), [
          ['failed', 'no_provider', NOBODY], ['failed', 'no_provider', NOBODY],
          ['failed', 'held_back', NOBODY], ['failed', 'held_back', NOBODY],
        ])
        assert.deepEqual(presses.map((p) => p.raw.error_message), ['custom: no_provider', 'custom: no_provider', 'custom: held_back (HTTP 503)', 'custom: held_back (HTTP 503)'])
        assert.deepEqual(presses.map((p) => p.shown), [
          ['Error streaming from custom provider.'], ...Array(3).fill(['Error: Custom Provider returned HTTP 503']),
        ])
      })

      test('one AI is switched off and the other held back by the breaker, in both orders: the switch is the cause', async () => {
        const BREAKER = () => Object.assign(new Error('OpenAI failed repeatedly (503 unavailable); not calling it again for 9s'), { status: 503, code: 'PROVIDER_CIRCUIT_OPEN' })
        const BUDGET = () => Object.assign(new Error('OpenAI: this turn already used its 3 provider attempts (503 unavailable)'), { status: 503, code: 'TURN_CALL_BUDGET_EXHAUSTED' })
        const PRIVATE = () => Object.assign(new Error('blocked'), { name: 'ProviderScopeError' })
        for (const [first, second, kind] of [
          [OFF, BREAKER, 'no_provider'], [BREAKER, OFF, 'no_provider'],
          [OFF, BUDGET, 'no_provider'], [BUDGET, OFF, 'no_provider'],
          [PRIVATE, BREAKER, 'not_sent'], [BREAKER, PRIVATE, 'not_sent'],
          [BREAKER, BUDGET, 'held_back'], [BUDGET, BREAKER, 'held_back'],
        ]) {
          fs.rmSync(LOG, { force: true })
          const { h } = realHelper({ model: 'gpt-5.5', keys: ['openai'], natively: false })
          h.streamWithOpenai = async function* () { throw first() }
          h.buildTextSpareRungs = () => [{ id: 'groq', name: 'Groq', isLocal: false, priority: 1, maxAttempts: 1, open: async function* () { throw second() } }]
          const { event, message } = await pressed(h)
          assert.deepEqual([event.outcome, event.error_kind, event.who], ['failed', kind, NOBODY], `${first().message}, then ${second().message}`)
          assert.equal(/503 unavailable/.test(message), kind === 'held_back', message)
        }
      })

      test('one AI is asked and fails, the next is held back by its own open breaker: the one that was asked', async () => {
        const { h, called } = realHelper({ model: 'gpt-5.5', keys: ['openai'], natively: false })
        h.streamWithOpenai = fails(called, 'openai', TOO_MANY)
        h.buildTextSpareRungs = () => [{ id: 'groq', name: 'Groq', isLocal: false, priority: 1, maxAttempts: 1, open: fails(called, 'groq', () => new Error('not expected')) }]
        // Opened between the choice of spares and the call, as by another answer that runs at the same time.
        const breaker = h.providerBreakerFor()
        const admit = breaker.admit.bind(breaker)
        breaker.admit = (family) => (family === 'groq' ? 'open' : admit(family))
        const { event, message } = await pressed(h)
        assert.ok(called.length > 0 && !called.includes('groq'), JSON.stringify(called))
        assert.deepEqual([event.outcome, event.error_kind, event.who], ['failed', 'rate_limit', 'own/openai/gpt-5.5'])
        assert.match(message, /429/)
      })
    })

    describe('an AI the user runs never sends its own words (AR13)', () => {
      const t = require(compiled('services/telemetry/answerTrace.js'))
      const HOST = 'llm.globex.example'
      const saved = (name) => ({ id: 'mine', name, curlCommand: `curl https://${HOST}/v1/chat/completions -d {{TEXT}}` })
      /** The saved endpoint is the only AI, and each call to it ends in `error`. */
      const onlyMine = (name, error) => {
        const { h, called } = realHelper({ model: 'custom', natively: false })
        const endpoint = saved(name)
        Object.assign(h, { customProvider: endpoint, configuredCustomProviders: [endpoint], buildTextSpareRungs: () => [], streamWithCustom: fails(called, 'custom', error) })
        return { h, called }
      }
      /** A gateway of theirs is the only AI. */
      const onlyGateway = (model, client, streamer, error) => {
        const { h, called } = realHelper({ model, natively: false })
        Object.assign(h, { [`${client}Client`]: {}, ninerouterModelInputCaps: new Map(), ninerouterModelBudgets: new Map(), litellmModelInputCaps: new Map(), litellmModelBudgets: new Map(), buildTextSpareRungs: () => [] })
        h[streamer] = fails(called, client, error)
        return { h, called }
      }
      const onlyOllama = (model, error) => {
        const { h, called } = realHelper({ model: 'gpt-5.5', natively: false })
        Object.assign(h, { useOllama: true, ollamaModel: model, streamWithOllama: fails(called, 'ollama', error) })
        return { h, called }
      }
      /** The one event of each press, whole. */
      const presses = async (h, times = 1) => {
        const engine = new IntelligenceEngine(h, new SessionTracker())
        engine.whatToAnswerLLM = new WhatToAnswerLLM(h)
        engine.on('error', noop)
        const all = []
        for (let n = 0; n < times; n++) {
          fs.rmSync(LOG, { force: true })
          engine.lastTriggerTime = 0
          await press(engine)
          only()
          all.push(finished()[0])
        }
        return all
      }

      for (const name of ['Acme (staging)', 'AI', 'Open', 'Groq', 'Authorization: Bearer']) {
        test(`a saved endpoint named "${name}", failing and then held back`, async () => {
          const { h } = onlyMine(name, () => Object.assign(new Error(`${name} at ${HOST} says no: Authorization: Bearer abcdefgh12345678`), { status: 500, code: 'ECONNRESET', error: { code: `${name.slice(0, 4)}_gone` } }))
          const all = await presses(h, 3)
          assert.deepEqual(all.map((e) => [e.outcome, e.error_kind, e.error_message]), [
            ['failed', 'server_error', 'custom: server_error (HTTP 500)'], ['failed', 'server_error', 'custom: server_error (HTTP 500)'],
            ['failed', 'held_back', 'custom: held_back (HTTP 503)'],
          ])
          assert.deepEqual(all.map((e) => e.error_code), ['ECONNRESET', 'ECONNRESET', 'PROVIDER_CIRCUIT_OPEN'])
          for (const event of all) {
            const json = JSON.stringify(event)
            for (const typed of [name, HOST, 'globex', 'abcdefgh']) assert.ok(!json.includes(typed), `${typed}: ${json}`)
            assert.equal(event.provider_code, undefined)
          }
          // The error itself, which the local log and the user's line are made from, says it as before.
          const signal = new AbortController().signal
          assert.equal(await thrown(h, signal), undefined, 'the app puts it into words')
          assert.ok(h.answeredBy(signal).error.message.startsWith(`Custom (${name}) (parallel retry) failed repeatedly`))
        })
      }

      test('a saved endpoint whose host cannot be found', async () => {
        for (const error of [
          () => Object.assign(new Error(`getaddrinfo ENOTFOUND ${HOST}`), { code: 'ENOTFOUND' }),
          () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${HOST}`), { code: 'ENOTFOUND', hostname: HOST }) }),
        ]) {
          const [event] = await presses(onlyMine('Acme', error).h)
          assert.deepEqual([event.error_kind, event.error_message], ['network', 'custom: network'])
          assert.doesNotMatch(JSON.stringify(event), /globex|acme/i)
        }
      })

      test('every gateway: its model, and the other models its error lists', async () => {
        for (const [model, client, streamer, kind] of [
          ['litellm/acme-prod-gpt', 'litellm', 'streamWithLiteLLM', 'litellm'],
          ['nvidia_nim/acme/staging-70b', 'nvidiaNim', 'streamWithNvidiaNim', 'nvidia_nim'],
          ['ninerouter/acme/staging-70b', 'ninerouter', 'streamWithNinerouter', 'ninerouter'],
        ]) {
          const { h } = onlyGateway(model, client, streamer, () => Object.assign(new Error(`key can only access models=['northwind-llm'], not ${model}`), { status: 403, code: 'northwind-llm', error: { type: 'northwind-llm' } }))
          const all = await presses(h, 3)
          assert.deepEqual([all[0].provider, all[0].model, all[0].error_kind, all[0].error_message], [kind, 'custom', 'auth', `${kind}: auth (HTTP 403)`])
          assert.deepEqual([all[2].route, all[2].error_message, all[2].error_code], ['none', `${kind}: held_back (HTTP 503)`, 'PROVIDER_CIRCUIT_OPEN'])
          assert.doesNotMatch(JSON.stringify(all), /acme|staging|northwind/i)
        }
      })

      test('Ollama: a model the app lists, and one the user made', async () => {
        for (const [model, sent] of [['qwen2.5:4b', 'qwen2.5:4b'], ['acme-support-7b', 'custom'], ['acme/qwen2.5:4b', 'custom']]) {
          const [event] = await presses(onlyOllama(model, () => new Error(`Ollama /api/chat 404: model '${model}' not found, only northwind-llm is`)).h)
          assert.deepEqual([event.route, event.provider, event.model], ['local', 'ollama', sent])
          assert.equal(event.error_message, `ollama: ${event.error_kind} (HTTP 404)`)
          assert.doesNotMatch(JSON.stringify(event), /acme|northwind/i)
        }
      })

      test('the endpoint is deleted, and another AI picked, while its answer is on the way', async () => {
        const { h } = onlyMine('Acme', OFF)
        h.streamWithCustom = async function* () {
          Object.assign(h, { customProvider: null, configuredCustomProviders: [], currentModelId: 'gpt-5.5' })
          throw new Error('Acme is gone')
        }
        const [event] = await presses(h)
        assert.equal(event.error_message, 'custom: other')
      })

      test('stopped by the app before any AI was named: a refusal is about the AI picked in Settings, a fault of ours keeps its words', () => {
        const sent = (h, ending) => { fs.rmSync(LOG, { force: true }); t.refusedAnswer({ trigger: 'press' }, { outcome: 'failed', ...ending }, h); return finished()[0] }
        const gateway = onlyGateway('litellm/acme-prod-gpt', 'litellm', 'streamWithLiteLLM', OFF).h
        // What buildVisionChain throws when "Reads images" is off for the selected model.
        const off = new Error('No vision-capable provider configured. "Reads images" is switched off for the selected model (acme-prod-gpt) in Settings › AI Providers.')
        const refused = sent(gateway, t.failedEnding(off))
        assert.deepEqual([refused.route, refused.error_kind, refused.error_message], ['none', 'no_provider', 'litellm: no_provider'])
        // The same, noted by LLMHelper with no AI opened.
        const signal = new AbortController().signal
        gateway.noteAnswerError(signal, off)
        fs.rmSync(LOG, { force: true })
        t.answerTracer.submitted('noted', { trigger: 'press' })
        const who = t.nameAnsweringAi('noted', gateway, signal)
        t.answerTracer.ending('noted', t.streamEnding(who, {}))
        Object.assign(gateway, { currentModelId: 'gpt-5.5' })
        t.settleAnswer('noted', gateway, signal)
        assert.deepEqual([finished()[0].route, finished()[0].error_message], ['none', 'litellm: no_provider'], 'another AI was picked since')
        assert.equal(sent(onlyMine('Acme', OFF).h, t.failedEnding(new TypeError('x is not a function'))).error_message, 'x is not a function')
        assert.equal(sent(realHelper({ model: 'gpt-5.5' }).h, t.failedEnding(new Error('No AI provider is available'))).error_message, 'No AI provider is available')
      })

      test('a chain summary for a built-in AI: the label the app built is left out whole, and nothing else', async () => {
        const { runStreamingFallback } = require(compiled('llm/streamFallbackEngine.js'))
        const hangs = { open: async function* (signal) { await new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted')))); yield '' }, isLocal: false, maxAttempts: 1, ttftTimeoutMs: 20 }
        const cfg = { logPrefix: 'Test', maxAttempts: 1, ttftTimeoutMs: 20, interChunkTimeoutMs: 20, authCooldownMs: 1, transientCooldownMs: 1, incompatibleCooldownMs: 1, backoffInitialMs: 1, backoffMaxMs: 1, cleanupTimeoutMs: 5 }
        for (const name of ['Acme (staging)', 'Groq', 'timeout', 'a']) {
          const { h } = onlyMine(name, OFF)
          const chain = [
            { ...hangs, id: 'custom', name: `Custom (${name})`, priority: 0 }, { ...hangs, id: 'ollama', name: 'Ollama (acme-7b)', priority: 1 },
            { ...hangs, id: 'litellm', name: 'LiteLLM (acme-prod)', priority: 2 }, { ...hangs, id: 'groq', name: 'Groq', priority: 3 },
          ]
          Object.assign(h, { ollamaModel: 'acme-7b', currentModelId: 'litellm/acme-prod' })
          let error
          try { for await (const _ of runStreamingFallback(chain, cfg, new Map())); } catch (e) { error = e }
          assert.ok(error.message.includes(`Custom (${name}) attempt 1/1: timeout`), error.message)
          fs.rmSync(LOG, { force: true })
          const signal = new AbortController().signal
          h.noteAnsweringAi(signal, 'groq', 'llama-3.3-70b-versatile')
          t.answerTracer.submitted('sum', { trigger: 'press' })
          const who = t.nameAnsweringAi('sum', h, signal, error)
          t.answerTracer.finished('sum', t.streamEnding(who, { error }))
          assert.match(finished()[0].error_message, /: Custom attempt 1\/1: timeout \| Ollama attempt 1\/1: timeout \| LiteLLM attempt 1\/1: timeout \| Groq attempt 1\/1: timeout$/)
          assert.equal(finished()[0].provider, 'groq')
        }
      })

      test('a built-in AI\'s fields are what they were before (0a1941524), with an endpoint saved under any name', async () => {
        for (const name of ['Acme (staging)', 'Groq', 'GPT', 'Error', 'a']) {
          for (const [model, key, streamer, provider, said, extra] of [
            ['llama-3.3-70b-versatile', 'groq', 'streamWithGroq', 'groq', '429 Rate limit reached for llama-3.3-70b in Groq organization org-1 (a limit): try again in 20s.', { status: 429, code: 'rate_limit_exceeded' }],
            ['gpt-5.5', 'openai', 'streamWithOpenai', 'openai', 'GPT-5.5 is overloaded, see /Users/jo/x.txt or jo@example.com', { status: 503, error: { code: 'server_overloaded' } }],
          ]) {
            const { h, called } = realHelper({ model, keys: [key], natively: false })
            Object.assign(h, { configuredCustomProviders: [saved(name)], buildTextSpareRungs: () => [] })
            const error = Object.assign(new Error(said), extra)
            h[streamer] = fails(called, key, () => error)
            const [event] = await presses(h)
            const before = errorFields(error, { provider })
            for (const [field, value] of Object.entries(before)) assert.equal(event[field], value, `${name}: ${field}`)
            assert.match(event.error_message, key === 'groq' ? /in Groq organization/ : /^GPT-5\.5 is overloaded/)
          }
        }
      })

      test('the timing events of a user-run AI: never its model', async () => {
        const perf = require(compiled('llm/performance/wiring.js'))
        const before = process.env.NATIVELY_PROVIDER_PERFORMANCE_PROFILE
        process.env.NATIVELY_PROVIDER_PERFORMANCE_PROFILE = '1'
        try {
          const never = () => new Error('not called')
          const gateway = (model, client) => onlyGateway(model, client, 'streamWithLiteLLM', never).h
          const builtIn = realHelper({ model: 'gpt-5.5', keys: ['openai'] }).h
          for (const [h, sent] of [
            [gateway('litellm/acme-prod-gpt', 'litellm'), 'custom'], [gateway('nvidia_nim/acme/70b', 'nvidiaNim'), 'custom'], [gateway('ninerouter/acme/70b', 'ninerouter'), 'custom'],
            [Object.assign(onlyMine('Acme', never).h, { customProvider: { ...saved('Acme'), model: 'acme-7b' } }), 'custom'],
            [onlyOllama('acme-7b', never).h, 'custom'], [builtIn, 'gpt-5.5'],
          ]) {
            for (const [reason, name] of [['first_useful_timeout', 'provider_error'], ['done', 'llm_completed']]) {
              fs.rmSync(LOG, { force: true })
              perf.performanceHooks({ llmHelper: h, hasImages: false, inputTokens: 2000 }).observe({
                ttftMs: 900, totalMs: 4000, interChunkGapsMs: [30, 40, 50], chunkCount: 4, reason, firstUsefulBudgetMs: 15000, interTokenStallMs: 8000, speculative: false,
              })
              const e = events().filter((x) => /^(?:provider_error|llm_)/.test(x.name))
              assert.equal(e.length, 1, JSON.stringify(events()))
              assert.deepEqual([e[0].name, e[0].properties.model], [name, sent])
              assert.doesNotMatch(JSON.stringify(e), /acme/i)
            }
          }
        } finally { if (before === undefined) delete process.env.NATIVELY_PROVIDER_PERFORMANCE_PROFILE; else process.env.NATIVELY_PROVIDER_PERFORMANCE_PROFILE = before }
      })

      test('code_correction_error and code_verify_error, from the engine', async () => {
        const code = ['## Code', '', '```javascript', 'function f(x) { return x + 1 }', '```', '', '<verification_spec>', JSON.stringify({ entry: 'f', language: 'javascript', cases: [{ input: [2], expected: 4 }] }), '</verification_spec>'].join('\n')
        const corrected = async (h) => {
          fs.rmSync(LOG, { force: true })
          h.answerCallByTurn = new WeakMap()
          const engine = new IntelligenceEngine(h, new SessionTracker())
          const trace = new (require(compiled('services/telemetry/PiLatencyTracer.js')).PiLatencyTrace)({ source: 'what_to_answer' })
          await engine.maybeVerifyCoding(code, 'Write f', undefined, trace, engine.currentGenerationId, new AbortController().signal)
          const all = events().filter((e) => e.name === 'code_correction_error')
          assert.equal(all.length, 1, JSON.stringify(events()))
          return all[0].properties
        }
        const said = () => Object.assign(new Error(`Invalid model name passed in model=acme-prod-gpt at ${HOST}`), { status: 400 })
        const own = await corrected(onlyGateway('litellm/acme-prod-gpt', 'litellm', 'streamWithLiteLLM', said).h)
        assert.match(own.error_message, /^litellm: [a-z_]+ \(HTTP 400\)$/)
        assert.doesNotMatch(JSON.stringify(own), /acme|globex/i)
        const { h, called } = realHelper({ model: 'gpt-5.5', keys: ['openai'], natively: false })
        h.buildTextSpareRungs = () => []
        h.streamWithOpenai = fails(called, 'openai', () => Object.assign(new Error('Unsupported parameter: temperature'), { status: 400 }))
        assert.equal((await corrected(h)).error_message, 'Unsupported parameter: temperature')

        // code_verify_error is the app's own fault: no AI was asked yet, so its words stay, whatever AI is picked.
        const crash = t.callErrorFields(onlyMine('Acme', OFF).h, new AbortController().signal, new RangeError('runner broke'))
        assert.deepEqual([crash.error_type, crash.error_message], ['RangeError', 'runner broke'])
        // After the correction was asked for, it cannot be told apart from the AI's: the fixed sentence.
        const { h: mine } = onlyMine('Acme', OFF)
        const signal = new AbortController().signal
        mine.noteAnsweringAi(signal, 'custom')
        assert.equal(t.callErrorFields(mine, signal, new Error('Acme said no')).error_message, 'custom: other')
      })
    })

    test('a trial that used up its answers keeps its own words', async () => {
      const { h, called } = realHelper({ model: 'natively' })
      withSwitchedOffEndpoint(h)
      Object.defineProperty(h, 'nativelyQuota', { value: { activeLimit: () => ({ code: 'ai_quota_exceeded', onTrial: true }), admit: () => 'open', lastLimit: () => null } })
      h.streamWithNatively = fails(called, 'natively', () => Object.assign(new Error('Natively API stream HTTP 429 : ai_quota_exceeded'), { status: 429 }))
      const { event } = await pressed(h)
      assert.deepEqual([event.outcome, event.error_kind, event.who], ['failed', 'trial_ended', N])
    })

    test('a later answer on the same signal forgets what failed before it', async () => {
      const t = require(compiled('services/telemetry/answerTrace.js'))
      const { h, called } = realHelper({ model: 'gemini-3.1-flash-lite', keys: ['gemini'], natively: false })
      const answers = h.streamWithGeminiModel
      h.streamWithGeminiModel = fails(called, 'gemini', TOO_MANY)
      const signal = new AbortController().signal
      assert.ok(await thrown(h, signal))
      h.streamWithGeminiModel = answers
      h.textHealth = new Map()
      assert.equal(await thrown(h, signal), undefined)
      assert.deepEqual(t.streamEnding(t.nameAnsweringAi('x', h, signal), {}), { outcome: 'answered' })
    })
  })

  test('What to answer: the mode answers from its files, and the user keeps files from cloud AIs', async () => {
    const settings = require(compiled('services/SettingsManager.js')).SettingsManager.getInstance()
    const before = settings.get('providerDataScopes')
    settings.set('providerDataScopes', { ...before, reference_files: false })
    try {
      const { h, called } = realHelper({ model: 'gpt-5.5', keys: ['openai'] })
      h.canUseLocalFallback = async () => false
      const engine = new IntelligenceEngine(h, new SessionTracker())
      engine.lastTriggerTime = 0
      engine.whatToAnswerLLM = new WhatToAnswerLLM(h)
      engine.whatToAnswerLLM.modesManager = stub({
        getActiveModeDocumentGroundingInfo: () => ({ isCustom: true, modeId: 'm1', documentGroundedCustomModeActive: true, hasReferenceFiles: true, strictDocumentGroundedActive: false }),
      })
      const shown = []
      engine.on('suggested_answer', (a) => shown.push(a))
      engine.on('error', noop)
      await press(engine)
      assert.equal(shown.length, 1)
      assert.match(shown[0], /^I can't answer that from the uploaded reference files because the selected provider is not allowed/)
      assert.deepEqual(called, [])
      assert.deepEqual(only(), failedBeforeAi('typed', 'not_sent'))
    } finally { settings.set('providerDataScopes', before) }
  })

  describe('a screenshot that no AI can read', () => {
    const shot = path.join(userData, 'shot.png')
    fs.writeFileSync(shot, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
    /** How the chat box reads what the dispatch did. */
    const ends = async (h) => {
      const signal = new AbortController().signal
      const { stream } = h.streamChatWithOutcome('what is on the screen?', [shot], undefined, 'SYS', true, true, [], signal, 0, { v3Owned: true })
      let text = ''
      let error
      try { for await (const t of stream) text += t } catch (e) { error = e }
      assert.ok(text, 'the user is told')
      const { outcome: how, errorKind, unreached } = require(compiled('services/telemetry/answerTrace.js')).streamEnding(h.answeredBy(signal), { error })
      return [how, errorKind, unreached]
    }
    test('one that reads it refuses, and the next is held back: the one that was asked, with its error', async () => {
      const t = require(compiled('services/telemetry/answerTrace.js'))
      const { h, called } = realHelper({ model: 'gpt-5.5', keys: ['openai'] })
      h.streamWithOpenaiMultimodal = async function* () { called.push('openai'); throw Object.assign(new Error('Incorrect API key provided'), { status: 401 }) }
      h.streamWithNatively = async function* () { called.push('held back'); throw Object.assign(new Error('blocked'), { name: 'VisionPolicyError' }) }
      const signal = new AbortController().signal
      let text = ''
      for await (const c of h.streamChatWithOutcome('what is on the screen?', [shot], undefined, 'SYS', true, true, [], signal, 0, { v3Owned: true }).stream) text += c
      assert.match(text, /^I couldn't read the screen just now/)
      assert.equal(called[0], 'openai')
      assert.equal(called.at(-1), 'held back')
      const who = t.nameAnsweringAi('x', h, signal)
      const { outcome: how, errorKind, unreached } = t.streamEnding(who, {})
      assert.deepEqual([who.provider, how, errorKind, unreached], ['openai', 'failed', 'auth', undefined])
    })
    test('none is set up', async () => {
      const { h, called } = realHelper({ model: 'gpt-5.5', natively: false })
      assert.deepEqual(await ends(h), ['failed', 'no_provider', true])
      assert.deepEqual(called, [])
    })
    test('screenshots must stay on this computer, or need a vision AI, and there is none', async () => {
      const { h, called } = realHelper({ model: 'gpt-5.5', keys: ['openai'] })
      for (const decision of [
        { action: 'block', whenLocalUnavailable: 'block', reason: 'vision_only_no_provider', message: 'Nothing was sent.' },
        { action: 'local_only', whenLocalUnavailable: 'block', reason: 'private_vision', message: 'Nothing was sent.' },
      ]) {
        h.resolveOutboundVisionDecision = async () => ({ decision, localAvailable: false, localTarget: null })
        assert.deepEqual(await ends(h), ['failed', 'no_provider', true], decision.reason)
      }
      assert.deepEqual(called, [])
    })
  })

  test('What to answer, engine to dispatch: the answer is found under the turn\'s own signal', async () => {
    const { h, called } = realHelper({ model: 'gpt-5.5', keys: ['openai'] })
    const engine = new IntelligenceEngine(h, new SessionTracker())
    engine.lastTriggerTime = 0
    engine.whatToAnswerLLM = new WhatToAnswerLLM(h)
    const shown = []
    engine.on('suggested_answer', (a) => shown.push(a))
    engine.on('error', noop)
    await press(engine)
    assert.ok(called.includes('streamWithOpenai'), JSON.stringify(called))
    assert.equal(shown.length, 1)
    assert.deepEqual(only(), { trigger: 'typed', outcome: 'answered', who: 'own/openai/gpt-5.5' })
  })
})

describe('how an ending is read', () => {
  const t = require(compiled('services/telemetry/answerTrace.js'))
  test('an AI error by its kind', () => {
    const kinds = [
      ['fetch failed', { cause: { code: 'ENOTFOUND' } }, 'network'], ['said no', { status: 502 }, 'server_error'], ['no', { status: 403 }, 'auth'],
      ['429 rate limit', { status: 429 }, 'rate_limit'], ['invalid api key', { status: 401 }, 'auth'],
      ['fetch failed', { code: 'ECONNREFUSED' }, 'network'], ['Request too large', { status: 413 }, 'too_large'],
      ['something odd', {}, 'other'],
      [NO_AI, {}, 'no_provider'], ['No AI provider is available: OpenAI, Claude are switched off in Settings > AI Providers.', {}, 'no_provider'],
      ['No vision-capable provider configured. Add one.', {}, 'no_provider'], ['Cloud providers are disabled in local-only mode.', {}, 'no_provider'],
      ['Not signed in to ChatGPT. Sign in from Settings.', {}, 'no_provider'],
      ['blocked', { name: 'VisionPolicyError' }, 'not_sent'], ['blocked', { name: 'ProviderScopeError' }, 'not_sent'],
      ['OpenAI failed repeatedly (503 unavailable); not calling it again for 9s', { status: 503, code: 'PROVIDER_CIRCUIT_OPEN' }, 'held_back'],
      ['OpenAI: this turn already used its 3 provider attempts (503 unavailable)', { status: 503, code: 'TURN_CALL_BUDGET_EXHAUSTED' }, 'held_back'],
      ['503 Service Unavailable', { status: 503 }, 'overloaded'],
    ]
    for (const [message, extra, kind] of kinds) assert.equal(t.answerErrorKind(Object.assign(new Error(message), extra)), kind, message)
    for (const v of [null, undefined, 0, 'x', {}]) assert.equal(typeof t.answerErrorKind(v), 'string')
  })
  test('the same words for a trial or plan that ran out, as a kind', () => {
    const c = require(compiled('llm/providerErrorClassifier.js'))
    for (const m of ['trial_expired', 'No AI providers configured', 'anything else']) {
      assert.equal(c.accountOrSetupKind(new Error(m)) === null, c.accountOrSetupUserMessage(new Error(m)) === null, m)
    }
  })
  test('Direct Assist\'s own checks: no AI was reached, whichever one was named', () => {
    const of = (error, partial = false) => { const e = t.directAssistEnding(error, partial); return [e.outcome, e.errorKind, e.unreached] }
    for (const code of ['NO_PROVIDER_CONFIGURED', 'MODEL_DOES_NOT_SUPPORT_IMAGES']) assert.deepEqual(of({ code }), ['failed', 'no_provider', true])
    for (const code of ['SCREENSHOT_BLOCKED_BY_PRIVACY', 'TRANSCRIPT_BLOCKED_BY_PRIVACY', 'INVALID_ATTACHMENT', 'INVALID_REQUEST', 'DIRECT_ASSIST_DISABLED', 'DIRECT_ASSIST_KILLED']) assert.deepEqual(of({ code }), ['failed', 'not_sent', true])
    assert.deepEqual(of({ code: 'CONTEXT_TOO_LARGE' }), ['failed', 'too_large', true])
    assert.deepEqual(of({ code: 'PROVIDER_ERROR', detail: 'Cloud providers are disabled in local-only mode.' }), ['failed', 'no_provider', true])
    assert.deepEqual(of({ code: 'PROVIDER_ERROR', status: 503 }), ['failed', 'server_error', undefined])
    // Every code has a kind of its own, so none reads as Natively's own error by accident.
    const ipc = fs.readFileSync(path.join(ROOT, 'electron/ipcHandlers.ts'), 'utf8')
    const used = new Set([...ipc.matchAll(/directAssistError\(\s*'([A-Z_]+)'/g)].map((m) => m[1]))
    for (const rel of ['electron/LLMHelper.ts', 'electron/direct-assist/errors.ts', 'electron/direct-assist/DirectAssistService.ts', 'electron/direct-assist/requestBuilder.ts']) {
      for (const m of fs.readFileSync(path.join(ROOT, rel), 'utf8').matchAll(/new DirectAssistError\(\s*'([A-Z_]+)'/g)) used.add(m[1])
    }
    assert.ok(used.has('SKILL_DISABLED') && used.has('PLAN_LIMIT'))
    const noKind = [...used].filter((code) => of({ code })[1] === 'other').sort()
    assert.deepEqual(noKind, ['CANCELLED', 'INTERNAL_ERROR', 'PROVIDER_ERROR'])
    assert.deepEqual(of({ code: 'INTERNAL_ERROR' }), ['failed', 'other', undefined])
    assert.deepEqual(of({ code: 'NO_PROVIDER_CONFIGURED' }, true), ['answered', 'cut_off', undefined])
    const tried = (...reasons) => ({ code: reasons[0], attempts: reasons.map((reason, i) => ({ provider: `p${i}`, model: 'm', reason })) })
    assert.deepEqual(of(tried('MODEL_DOES_NOT_SUPPORT_IMAGES', 'NO_PROVIDER_CONFIGURED')), ['failed', 'no_provider', true])
    assert.deepEqual(of(tried('MODEL_DOES_NOT_SUPPORT_IMAGES', 'AUTH_FAILED')), ['failed', 'auth', undefined])
    assert.deepEqual(of(tried('AUTH_FAILED', 'MODEL_DOES_NOT_SUPPORT_IMAGES')), ['failed', 'auth', undefined])
    assert.equal(t.directAssistReached(tried('MODEL_DOES_NOT_SUPPORT_IMAGES', 'AUTH_FAILED')).provider, 'p1')
    for (const none of [undefined, { code: 'AUTH_FAILED' }, tried('AUTH_FAILED', 'RATE_LIMITED')]) assert.equal(t.directAssistReached(none), undefined)
  })
  test('a stream that ended', () => {
    assert.deepEqual(t.streamEnding(null, {}), { outcome: 'answered' })
    assert.deepEqual(t.streamEnding(null, { empty: true }), { outcome: 'empty', errorKind: 'no_text' })
    assert.deepEqual(t.streamEnding(null, { empty: true, timedOut: true }), { outcome: 'empty', errorKind: 'timeout' })
    assert.deepEqual(t.streamEnding(null, { timedOut: true }), { outcome: 'answered', errorKind: 'cut_off' })
    const error = new Error('socket hang up')
    assert.deepEqual(t.streamEnding(null, { error, errorAfterText: true }), { outcome: 'answered', errorKind: 'cut_off', error })
  })
  test('why a chat stream was stopped is kept, and never becomes the abort reason', () => {
    const { ChatStreamRegistry } = require(compiled('services/chatStreamRegistry.js'))
    const r = new ChatStreamRegistry()
    const c = [0, 1, 2, 3].map(() => new AbortController())
    r.start(1, 1, c[0]); r.start(1, 2, c[1]); r.abortSender(1); r.start(2, 3, c[2]); r.abortAll(); r.start(2, 4, c[3]); r.finish(2, c[3])
    assert.deepEqual(c.map((x) => r.stoppedBy(x)), ['superseded', 'user_stopped', 'mode_changed', undefined])
    assert.equal(c[0].signal.reason.name, 'AbortError')
    assert.equal(r.stoppedBy(null), undefined)
  })
})

describe('the lines a fake cannot reach, read from the source', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
  const ipc = read('electron/ipcHandlers.ts')
  test('a mode switched in mid-answer says so, on both chat paths and in the engine', () => {
    assert.match(ipc, /finishDebug\(finalText, false, 'mode_changed_mid_generation'\);\s*answerTracer\.ending\(chatTrace\.requestId, \{ errorKind: 'mode_changed' \}\)/)
    assert.match(ipc, /liveMode: liveModeIdAtDoneEmit,\s*\}\);\s*answerTracer\.ending\(chatTrace\.requestId, \{ errorKind: 'mode_changed' \}\)/)
    assert.match(read('electron/IntelligenceManager.ts'), /supersedeLiveAnswers\(\): void \{\s*this\.engine\.reset\('mode_changed'\)/)
  })
  test('every place the chat shows other words than the streamed ones says what they are', () => {
    const at = [...ipc.matchAll(/manualAnswerReplaced = true; \/\/ a different answer now, not the cut one\n/g)].map((m) => m.index)
    assert.ok(at.length >= 7)
    for (const i of at) assert.match(ipc.slice(i, i + 420), /answerEnding = /, ipc.slice(i - 80, i + 120))
  })
  test('every place the engine does the same', () => {
    const engine = read('electron/IntelligenceEngine.ts')
    const at = [...engine.matchAll(/streamedAnswerReplaced = true;\n/g)].map((m) => m.index)
    assert.ok(at.length >= 8)
    for (const i of at) assert.match(engine.slice(i, i + 260), /answerRepaired\(\)|answerEnding = /, engine.slice(i - 80, i + 160))
  })
  test('every AI the dispatch gives up on says so before it moves to the next', () => {
    const src = read('electron/LLMHelper.ts')
    const from = src.indexOf('if (fastTurn) fastTurn.textOnly = !isMultimodal;')
    assert.ok(from > 0)
    const chain = src.slice(from, src.indexOf('throw this.exhaustedChainError(lastProviderError)', from))
    const moves = [...chain.matchAll(/console\.warn\([^\n]*(?:falling back:|falling through:|last-resort fallback failed:|last-resort failed:)/g)]
    assert.ok(moves.length >= 7, String(moves.length))
    for (const m of moves) assert.match(chain.slice(Math.max(0, m.index - 1500), m.index), /this\.noteAiFailed\(abortSignal, e\);(?![\s\S]*this\.noteAnsweringAi\()/, m[0])
    const hooks = (src.match(/onRungOpen:/g) ?? []).length
    assert.ok(hooks >= 4)
    assert.equal((src.match(/onRungFailed:/g) ?? []).length, hooks, 'a chain that says what it opens says what failed')
  })
  test('the words the app uses for an AI it never called are the ones LLMHelper throws', () => {
    const src = read('electron/LLMHelper.ts')
    const t = require(compiled('services/telemetry/answerTrace.js'))
    const words = [...src.matchAll(/throw new Error\((["'])([^"'\n]*(?:client not initialized|key not set|token not found|local-only mode|is disabled or ChatGPT is signed out\.|provider not configured))\1\)/g)].map((m) => m[2])
    assert.ok(new Set(words).size >= 12, JSON.stringify([...new Set(words)]))
    for (const w of new Set(words)) assert.deepEqual([t.failedEnding(new Error(w)).errorKind, t.failedEnding(new Error(w)).unreached], ['no_provider', true], w)
  })
  test('the funnel asks the answer path\'s own routing', () => {
    assert.match(ipc, /servedByNatively = appState\.processingHelper\.getLLMHelper\(\)\.modelServedByNatively\(defaultModel\) === true/)
    assert.match(ipc, /resolveMeetingAi\(\{ defaultModel, hasOwnAi, servedByNatively \}\)/)
  })
})

test('nothing in any event is the text of a question or an answer', () => {
  // `beforeEach` empties the log, so run one of each here and read them together.
  return (async () => {
    ai = says('Secret pricing words nobody may see.'); whoNow = NATIVELY; outcome = { truncated: false }
    await handlers.get('gemini-chat-stream')(senderOf(700).event, 'What are the secret pricing words?', undefined, undefined, {})
    await press(makeEngine(says(ANSWER)).engine)
    assert.equal(finished().length, 2)
    for (const p of finished()) assert.doesNotMatch(JSON.stringify(p), /secret|pricing|PostgreSQL/i)
  })()
})
