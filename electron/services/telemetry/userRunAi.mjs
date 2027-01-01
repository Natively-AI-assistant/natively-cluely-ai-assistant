// The AIs (and the speech-to-text) the user runs or sets up themselves, and what
// an event may say about one (2026-12-17, controller ruling AR13).
//
// A saved endpoint, a cURL provider, a LiteLLM, NVIDIA NIM or 9Router gateway and
// Ollama are known by names and addresses the user typed, and their errors repeat
// them in any form: cut off, in capitals, beside the other models of a gateway.
// Taking known names out of free text missed one form after another and damaged
// good text, so nothing such an AI says is sent at all: the event gets a sentence
// made here from fixed parts, and its model is 'custom'.
//
// Every built-in AI (BUILT_IN_AI, an explicit list) keeps its own scrubbed words
// (scrubCore.mjs): it was never told a typed name. An id on neither list counts as
// one the user runs. The one way in is a label the app builds itself ("Custom (<name>)")
// in a sentence that sums a chain up, and that label is taken out whole.
//
// Pure: no electron, no fs.

import { errorFields, scrubErrorMessage } from './scrubCore.mjs'

/** Gateways at the user's own address or with a model id they typed. The app's id for such a model is "<gateway>/<model>". */
const GATEWAYS = ['litellm', 'nvidia_nim', 'ninerouter']
/** An AI was asked and nothing says which: it may be one of theirs. */
export const UNKNOWN_AI = 'unknown'
/** Speech-to-text on this computer. */
const LOCAL_SPEECH = ['local-whisper', 'apple-speech']
/** 'extension': a reranker extension the user installed from a folder of their own (RerankerRegistry.ts says so only for those). */
export const USER_RUN_AI = Object.freeze(['custom', 'curl', ...GATEWAYS, 'ollama', 'extension', ...LOCAL_SPEECH, UNKNOWN_AI])
const USER_RUN = new Set(USER_RUN_AI)

/**
 * The AIs the app itself knows the address and the models of: the only ids that keep their model and their own
 * (scrubbed) words in an event. Every other id counts as one the user runs. A new built-in provider must be added
 * here (UserRunAiBuiltIn2026_12_18.test.mjs reads every id the code can name and fails until it is on one list).
 */
export const BUILT_IN_AI = Object.freeze([
  // AI: Direct Assist's providers and LLMHelper's names for them (getCurrentProvider, the Background Model
  // families, where 'codex' is the Codex CLI), and the screenshot chain's own rung names for Groq and the CLIs.
  'natively', 'gemini', 'openai', 'claude', 'groq', 'deepseek', 'openrouter', 'fluxion', 'agentrouter', 'opencode',
  'codex-cli', 'codex', 'antigravity', 'groq_scout', 'oauth_model',
  // Speech to text at the vendor's own address (the OpenAI one at an address the user typed is sent as 'custom').
  'deepgram', 'soniox', 'qwen', 'elevenlabs', 'azure', 'ibmwatson', 'google',
  // Hosted rerankers (Natively and OpenRouter are above).
  'jina', 'voyage',
])

const BUILT_IN = new Set(BUILT_IN_AI)
/** No AI named: the app itself (no provider, or speech set to none). */
const noProvider = (provider) => provider === undefined || provider === null || provider === '' || provider === 'none'

/**
 * Does the user run this AI? Its fixed kind ('custom', 'curl', 'litellm', 'nvidia_nim', 'ninerouter', 'ollama') when
 * they do. Fails safe: an id that is not on BUILT_IN_AI is one they run ('unknown' when it is on neither list). No
 * provider at all (undefined, empty, 'none') is the app itself. `model`: the app's id for it, for a caller whose
 * provider id is coarse or absent (a gateway model id says whose it is).
 * @param {unknown} provider @param {unknown} [model] @returns {string | undefined}
 */
export function userRunAi(provider, model) {
  if (typeof provider === 'string' && USER_RUN.has(provider)) return provider
  if (!noProvider(provider) && !(typeof provider === 'string' && BUILT_IN.has(provider))) return UNKNOWN_AI
  return typeof model === 'string' ? GATEWAYS.find((g) => model.startsWith(`${g}/`)) : undefined
}

/** The Ollama models the app itself names to the user (LLMHelper.ts, AIProvidersSettings.tsx, HelpSettings.tsx). Any other name can be one they made up. */
export const OLLAMA_MODELS = Object.freeze(['gemma3', 'llama3', 'llama3.2-vision', 'qwen2.5:3b', 'qwen2.5:4b', 'qwen2.5vl'])

/**
 * The model an event names: 'custom' for an AI the user runs, except an Ollama model from the list above (Ollama itself
 * writes "llama3" as "llama3:latest"). Any other AI's model is returned as it is.
 * @template T @param {unknown} provider @param {T} model @returns {T | string}
 */
export function modelToSend(provider, model) {
  const kind = userRunAi(provider, model)
  if (!kind) return model
  return (kind === 'ollama' && OLLAMA_MODELS.find((m) => m === model || `${m}:latest` === model)) || 'custom'
}

/**
 * Codes that may be sent for an AI the user runs: the app's own, the system's, and the vendors' that the code already
 * looks for. A gateway can put anything else in this place, also in `err.code` (the SDKs copy it there).
 */
const FIXED_CODES = new Set([
  // providerCallBudget.ts, providerErrorClassifier.ts, direct-assist/types.ts
  'PROVIDER_CIRCUIT_OPEN', 'TURN_CALL_BUDGET_EXHAUSTED', 'PROVIDERS_EXHAUSTED',
  'INVALID_REQUEST', 'NO_PROVIDER_CONFIGURED', 'MODEL_UNAVAILABLE', 'MODEL_DOES_NOT_SUPPORT_IMAGES',
  'SCREENSHOT_BLOCKED_BY_PRIVACY', 'TRANSCRIPT_BLOCKED_BY_PRIVACY', 'INVALID_ATTACHMENT', 'CONTEXT_TOO_LARGE',
  'AUTH_FAILED', 'RATE_LIMITED', 'QUOTA_EXHAUSTED', 'TRIAL_ENDED', 'PLAN_LIMIT', 'CONNECT_TIMEOUT',
  'STREAM_IDLE_TIMEOUT', 'INCOMPLETE_STREAM', 'PROVIDER_ERROR', 'CANCELLED', 'INTERNAL_ERROR',
  'DIRECT_ASSIST_DISABLED', 'DIRECT_ASSIST_KILLED', 'SKILL_NOT_FOUND', 'SKILL_DISABLED',
  // Node, undici and TLS
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'EHOSTDOWN',
  'ENETUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL', 'EPIPE', 'EPROTO', 'ENOENT', 'EACCES', 'EPERM', 'ABORT_ERR', 'ERR_INVALID_URL',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_ABORTED',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID',
  // The vendors', as the provider code reads them
  'invalid_api_key', 'insufficient_quota', 'rate_limit_exceeded', 'model_not_found', 'invalid_model', 'server_error',
  'api_error', 'authentication_error', 'permission_error', 'invalid_request_error',
  'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'UNAVAILABLE', 'UNAUTHENTICATED', 'INVALID_ARGUMENT',
  // Speech-to-text on this computer (LocalWhisperSTT.ts)
  'local_stt_unavailable', 'local_stt_behind',
])
const fixedCode = (code) => FIXED_CODES.has(code) || /^[1-5]\d\d$/.test(code)

/** The hosted speech-to-text providers: the app's own ids, at the vendor's own address. */
const HOSTED_SPEECH = new Set(['natively', 'deepgram', 'soniox', 'qwen', 'elevenlabs', 'openai', 'groq', 'azure', 'ibmwatson', 'google'])

/**
 * The speech-to-text provider an event names. OpenAI at an address the user typed is a server of theirs: 'custom'. An
 * id the app does not have is 'unknown', which userRunAi counts as one they run. 'none': no provider.
 * @param {unknown} id the provider id of Settings > Audio @param {{ ownServer?: boolean }} [about] `ownServer`: the user typed an address for OpenAI's speech
 * @returns {string}
 */
export function speechProviderToSend(id, { ownServer = false } = {}) {
  if (id === 'openai' && ownServer) return 'custom'
  return typeof id === 'string' && (id === 'none' || id === 'nvidia_nim' || HOSTED_SPEECH.has(id) || LOCAL_SPEECH.includes(id)) ? id : UNKNOWN_AI
}

/**
 * The code of a speech-to-text error, as an event may say it: any for a hosted provider, a fixed one for a provider the
 * user runs. Empty when there is none to say.
 * @param {string} provider as speechProviderToSend gives it @param {unknown} code @returns {string}
 */
export function speechCodeToSend(provider, code) {
  const text = typeof code === 'string' || typeof code === 'number' ? String(code).slice(0, 40) : ''
  return userRunAi(provider) && !fixedCode(text) ? '' : text
}

/** The app's own words for such an AI's HTTP answer, which carry the status when the error does not (LLMHelper.ts). */
const STATUS_IN_WORDS = /^(?:Ollama \/api\/chat|Custom Provider(?: returned)? HTTP) ([1-5]\d\d)\b/

function wordsOf(err) {
  try { const m = typeof err === 'string' ? err : err?.message; return typeof m === 'string' ? m : '' } catch { return '' }
}

/** The text without the labels the app builds for the user's own AIs: "Custom (Acme (staging))" reads "Custom". The exact labels, and nothing else. */
function withoutLabels(text, labels) {
  let s = text
  for (const label of [...labels].sort((a, b) => b.length - a.length)) s = s.split(label).join(label.slice(0, label.indexOf(' (')))
  return s
}

/**
 * Whose error it is when no AI was named for it: the app stopped the request before one was opened. A refusal, or
 * anything that reads as an AI's error, is about the AI picked in Settings; the rest is our own code's error.
 * @param {string | undefined} selected the picked AI's kind, when the user runs it @param {string | undefined} errorKind
 */
export function refusedAi(selected, errorKind) {
  return errorKind && errorKind !== 'other' && errorKind !== 'internal' ? selected : undefined
}

/**
 * The error fields of an event (errorFields), by whose error it is.
 * An AI the user runs: `error_message` is "<kind>: <errorKind> (HTTP <status>)" and only fixed codes are sent.
 * Any other, or the app itself: its own words, scrubbed, without the labels of the user's AIs.
 *
 * @param {unknown} err
 * @param {{ provider?: string, errorKind?: string, labels?: Iterable<string> }} about `provider`: whose error it is.
 * `errorKind`: a fixed word of ours for it. `labels`: "Custom (<name>)" and the like, exactly as LLMHelper builds them.
 * @returns {Record<string, unknown>}
 */
export function aiErrorFields(err, { provider, errorKind = 'other', labels }) {
  const fields = errorFields(err, { provider })
  const words = wordsOf(err)
  const kind = userRunAi(provider)
  if (kind) {
    const status = fields.http_status ?? STATUS_IN_WORDS.exec(words)?.[1]
    fields.error_message = `${kind}: ${errorKind}${status ? ` (HTTP ${status})` : ''}`
    for (const code of ['error_code', 'provider_code']) if (code in fields && !fixedCode(fields[code])) delete fields[code]
    return fields
  }
  const clean = labels ? withoutLabels(words, labels) : words
  if (clean !== words) fields.error_message = scrubErrorMessage(clean)
  return fields
}

/** Whether an address is this computer: a model on another one takes none of this one's memory. */
export function onThisComputer(url) {
  try { return /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1?\])$/.test(new URL(url).hostname) } catch { return false }
}
