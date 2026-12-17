// One diagnostic event per answer (2026-12-17): who answered, how fast, and how
// it ended. A refund case could not be settled because nothing said which AI had
// answered the customer, or whether it had failed.
//
// The answer paths tell the tracer what happened to a request, by its id:
//
//   submitted        it was asked (press time, what asked, the mode)
//   providerStarted  it went to an AI; said again when another AI took over, and
//                    the last one named is the one that answered
//   firstText        the AI's first words are on screen
//   ending           how it ended, as far as this line of code knows; the last
//                    one said wins, and its time is the end of the answer
//   finished         the request is over: sends the one `answer_finished`
//   unsent           no AI was opened for it
//   abandon          the request is over and was not an answer: sends nothing
//
// What `finished` is told counts only when no `ending` was said: in a `finally` it
// is the guess ("it was stopped"), and the code that ended the answer knew better.
// `finished` belongs in a `finally`, so every way out of an answer sends exactly
// one event. A request that ended in an error before any AI was reached (no AI is
// set up, a setting stopped it, our own code threw) is a failed answer with route
// 'none': the user saw an error where an answer belonged. Any other request that
// went to no AI (a clarifying question, a decider that stayed quiet, one replaced
// before it ran) is not an answer and sends nothing. Every call with an unknown id
// does nothing, so an unadopted Auto Answer draft may call the same lines as an
// answer.
//
// `answer_waiting` goes once when no words came for 15 seconds.
//
// The answer streams live while this runs: no call awaits, none runs per token,
// none throws, and none sees a word of the question or the answer.
//
// Pure: no electron, no fs.

import { errorFields, scrubDiagnosticText } from './scrubCore.mjs'

/** What asked: the What to answer press, Auto Answer, the chat window, a question typed in the overlay (or on the phone). */
export const ANSWER_TRIGGERS = Object.freeze(['press', 'auto_answer', 'chat', 'typed'])
/** Who served it: Natively's server, the user's own key or account, an AI on this computer. none: it failed before any AI was reached. */
export const ANSWER_ROUTES = Object.freeze(['natively', 'own', 'local', 'none'])
/** answered: an AI's answer was shown. message: a fixed Natively line was shown instead. empty: nothing. failed: an error, from the AI or before one was reached. */
export const ANSWER_OUTCOMES = Object.freeze(['answered', 'message', 'empty', 'failed'])

/** Someone or something ended it early. Not errors: they carry no error fields. */
export const ANSWER_STOP_KINDS = Object.freeze(['user_stopped', 'superseded', 'mode_changed', 'session_ended', 'user_spoke'])
/** Why an answer is not a plain, whole answer. The catalogue lists the same values with their meanings (a test holds the two equal). */
export const ANSWER_ERROR_KINDS = Object.freeze([
  ...ANSWER_STOP_KINDS,
  'timeout', 'cut_off', 'declined', 'unusable', 'no_text',
  'no_provider', 'trial_ended', 'plan_limit', 'plan_expired',
  'rate_limit', 'auth', 'overloaded', 'server_error', 'network', 'rejected', 'too_large', 'not_sent', 'held_back', 'internal', 'other',
])
/** What can stop a request before an AI is reached. Any other error there is our own code's: 'internal'. */
const BEFORE_ANY_AI = new Set(['no_provider', 'trial_ended', 'plan_limit', 'plan_expired', 'too_large', 'not_sent', 'held_back'])

/** The built-in modes (ModesManager's ModeTemplateType), and 'custom' for a mode the user made. Never a mode's name. */
export const ANSWER_MODES = Object.freeze([
  'general', 'looking-for-work', 'sales', 'recruiting', 'team-meet', 'lecture', 'technical-interview', 'seminar', 'call-center', 'custom',
])

/** Far above what can run at once: a path that forgot to finish cannot pile requests up. */
const MAX_OPEN = 64
const PROVIDER_SHAPE = /^[a-z0-9][a-z0-9_-]{0,39}$/
const MODEL_SHAPE = /^[A-Za-z0-9@][\w./:@+-]{0,99}$/

/** A model id as the code knows it. Anything else (typed text, a URL, something shaped like a key) is 'custom'. */
function modelId(model) {
  if (typeof model !== 'string' || !model) return undefined
  return MODEL_SHAPE.test(model) && !model.includes('//') && scrubDiagnosticText(model) === model ? model : 'custom'
}

const oneOf = (list, v) => (list.includes(v) ? v : undefined)
const modeId = (mode) => (typeof mode === 'string' && mode ? (oneOf(ANSWER_MODES, mode) ?? 'custom') : undefined)

/**
 * `error`: what the AI's call threw, when that was shown as the answer's text.
 * `failed`: its own error, when it gave no word. `before`: the one that failed before it was opened.
 * `unreached`: the app stopped the request itself, whichever AI was named for it.
 * `typed`: what the user typed to name it, to be left out of the event (scrubCore.mjs).
 * @typedef {{ route?: string, provider?: string, model?: string, error?: unknown, failed?: unknown, before?: AnsweringAi, typed?: string[] }} AnsweringAi
 * @typedef {{ outcome?: string, errorKind?: string, error?: unknown, unreached?: boolean }} AnswerEnding
 */

/** Endpoints at an address the user typed: their model names are the user's own words. */
const USER_ENDPOINTS = new Set(['custom', 'curl', 'litellm', 'nvidia_nim', 'ninerouter'])

/**
 * The model a gateway of the user's is asked for, as its errors write it: from the app's id for it ("litellm/acme-gpt",
 * "ninerouter/acme/gpt": with and without its vendor). Empty for any other AI.
 * @param {unknown} modelId @returns {string[]}
 */
export function typedModel(modelId) {
  const typed = /^(?:litellm|nvidia_nim|ninerouter)\/(.+)$/.exec(typeof modelId === 'string' ? modelId : '')?.[1]
  return typed ? [typed, typed.slice(typed.lastIndexOf('/') + 1)] : []
}

/**
 * Who a rung of LLMHelper's dispatch is: its id there (`gemini_flash`,
 * `openai_selected`, `gemini_selected:<model>`, `natively#hedge`, `codex`) as a
 * provider id, the model it runs, and the route. `local`: a custom endpoint on
 * this computer or its network.
 *
 * @param {string} rungId @param {{ model?: string | null, local?: boolean }} [about] @returns {AnsweringAi}
 */
export function answeringAi(rungId, { model, local } = {}) {
  let id = String(rungId).replace(/#hedge$/, '')
  const named = id.indexOf(':')
  if (named > 0) { model = id.slice(named + 1); id = id.slice(0, named) }
  id = id.replace(/_selected$/, '')
  if (id.startsWith('gemini_')) id = 'gemini'
  if (id === 'codex') id = 'codex-cli'
  return {
    route: id === 'natively' ? 'natively' : id === 'ollama' || local === true ? 'local' : 'own',
    provider: id,
    model: id === 'natively' ? 'natively' : USER_ENDPOINTS.has(id) ? 'custom' : model || undefined,
  }
}

/**
 * @param {{ now: () => number, emit: (name: 'answer_finished' | 'answer_waiting', properties: Record<string, unknown>) => void, waitingAfterMs?: number }} deps
 */
export function createAnswerTracer({ now, emit, waitingAfterMs = 15000 }) {
  /** @type {Map<string, any>} */
  const requests = new Map()

  const drop = (id, r) => {
    requests.delete(id)
    clearTimeout(r.timer)
    r.timer = undefined
  }

  const send = (name, properties) => {
    try { emit(name, properties) } catch { /* diagnostics never break an answer */ }
  }

  const note = (r, ending) => {
    if (!ending) return
    const { outcome, errorKind, error, unreached } = ending
    r.ending = { outcome, errorKind, error, unreached, at: now() }
  }

  const finishedEvent = (id, r) => {
    const { outcome: said, errorKind: kind, error, unreached, at } = r.ending ?? {}
    const known = [r.who.provider, r.who.model]
    if (said === 'failed' && unreached) r.who = { route: 'none' }
    const errorKind = r.who.route === 'none' && !BEFORE_ANY_AI.has(kind) ? 'internal' : kind
    const stopped = ANSWER_STOP_KINDS.includes(errorKind)
    const outcome = (stopped ? undefined : oneOf(ANSWER_OUTCOMES, said)) ?? (r.firstAt !== undefined ? 'answered' : 'empty')
    const total = Math.max(0, Math.round((at ?? now()) - r.at))
    /** @type {Record<string, unknown>} */
    const p = { request_id: id }
    const set = (k, v) => { if (v !== undefined) p[k] = v }
    set('trigger', r.trigger)
    set('route', oneOf(ANSWER_ROUTES, r.who.route))
    const provider = r.who.provider
    if (typeof provider === 'string' && provider) p.provider = PROVIDER_SHAPE.test(provider) ? provider : 'other'
    set('model', modelId(r.who.model))
    // Only the AI's own words count: not the line shown in place of them.
    if (outcome === 'answered') p.first_word_ms = r.firstAt !== undefined ? Math.min(total, Math.max(0, Math.round(r.firstAt - r.at))) : total
    else if (outcome === 'failed' && r.firstAt !== undefined) p.first_word_ms = Math.min(total, Math.max(0, Math.round(r.firstAt - r.at)))
    p.total_ms = total
    p.outcome = outcome
    if (errorKind) p.error_kind = ANSWER_ERROR_KINDS.includes(errorKind) ? errorKind : 'other'
    else if (outcome === 'failed') p.error_kind = 'other'
    else if (outcome === 'empty') p.error_kind = 'no_text'
    set('mode', r.mode)
    if (error && !stopped) Object.assign(p, errorFields(error, { provider: p.provider, typed: [...r.typed], known }))
    return p
  }

  /** Runs one step and swallows whatever goes wrong in it. */
  const safely = (fn) => { try { fn() } catch { /* diagnostics never break an answer */ } }

  return {
    /** `at`: when it was asked, on the same clock, when that was before this call. A repeat for the same id keeps the first.
     * @param {string} requestId @param {{ trigger?: string, mode?: string | null, at?: number }} [info] */
    submitted(requestId, info) {
      safely(() => {
        if (typeof requestId !== 'string' || !requestId || requests.has(requestId)) return
        const { trigger, mode, at } = info ?? {}
        const t = now()
        const asked = typeof at === 'number' && Number.isFinite(at) && at <= t ? at : t
        const r = {
          at: asked,
          trigger: oneOf(ANSWER_TRIGGERS, trigger),
          mode: modeId(mode),
          who: undefined, firstAt: undefined, ending: undefined, timer: undefined, typed: new Set(),
        }
        if (requests.size >= MAX_OPEN) {
          const [oldest, old] = requests.entries().next().value
          drop(oldest, old)
        }
        requests.set(requestId, r)
        r.timer = setTimeout(() => {
          r.timer = undefined
          safely(() => send('answer_waiting', { request_id: requestId, waited_ms: Math.max(0, Math.round(now() - r.at)) }))
        }, Math.max(0, waitingAfterMs - (t - asked)))
        r.timer.unref?.()
      })
    },

    /** The mode, where it is read after the question came in. @param {string} requestId @param {string | null} [mode] */
    inMode(requestId, mode) {
      safely(() => { const r = requests.get(requestId); if (r) r.mode ??= modeId(mode) })
    },

    /** It went to an AI. Named again when another one takes over; `null` says only that it started.
     * @param {string} requestId @param {AnsweringAi | null} [who] */
    providerStarted(requestId, who) {
      safely(() => {
        const r = requests.get(requestId)
        if (!r) return
        const provider = who?.provider
        for (const name of who?.typed ?? []) r.typed.add(name)
        r.who = provider ? { route: who.route, provider, model: who.model } : (r.who ?? {})
      })
    },

    /** What the user typed to name their own AIs, to be left out of its event. Adds to what is known already.
     * @param {string} requestId @param {readonly unknown[]} names */
    typed(requestId, names) {
      safely(() => { const r = requests.get(requestId); if (r) for (const name of names) r.typed.add(name) })
    },

    /** The AI's first words are on screen. @param {string} requestId */
    firstText(requestId) {
      safely(() => {
        const r = requests.get(requestId)
        if (!r || r.firstAt !== undefined) return
        r.firstAt = now()
        clearTimeout(r.timer)
        r.timer = undefined
      })
    },

    /** How it ended, as far as the caller knows. The last one said wins. @param {string} requestId @param {AnswerEnding} ending */
    ending(requestId, ending) {
      safely(() => { const r = requests.get(requestId); if (r) note(r, ending) })
    },

    /** The request is over: one `answer_finished`, unless it went to no AI and did not fail either. @param {string} requestId @param {AnswerEnding} [ending] */
    finished(requestId, ending) {
      safely(() => {
        const r = requests.get(requestId)
        if (!r) return
        drop(requestId, r)
        if (!r.ending) note(r, ending)
        if (!r.who && r.ending?.outcome === 'failed') r.who = { route: 'none' }
        if (!r.who) return
        send('answer_finished', finishedEvent(requestId, r))
      })
    },

    /** No AI was opened for it after all: it ends without an event, unless it failed. `ending` as for `finished`.
     * @param {string} requestId @param {AnswerEnding} [ending] */
    unsent(requestId, ending) {
      safely(() => {
        const r = requests.get(requestId)
        if (!r) return
        if (!r.ending) note(r, ending)
        if (r.ending?.outcome === 'failed') r.who = { route: 'none' }
        else drop(requestId, r)
      })
    },

    /** The request is over and was not an answer. @param {string} requestId */
    abandon(requestId) {
      safely(() => { const r = requests.get(requestId); if (r) drop(requestId, r) })
    },

    /** Has an AI been named for it? @param {string} requestId */
    knowsWho(requestId) { return Boolean(requests.get(requestId)?.who?.provider) },

    /** How many requests are not finished yet. */
    open() { return requests.size },
  }
}
