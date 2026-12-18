// "Does the user run this AI?" fails safe (final fix wave F5, 2026-12-18;
// electron/services/telemetry/userRunAi.mjs). An id counts as built-in only when it is
// on the explicit built-in list; any other id (a provider added later, a typo, an id
// from a newer caller) counts as one the user runs, so its typed model and its own
// words never leave the app.
//
// Every id the code can hand to userRunAi, modelToSend, aiErrorFields or
// speechCodeToSend is read here from its source (Direct Assist's providers, LLMHelper's
// rung ids, families and provider names, the speech providers of Settings > Audio,
// the hosted rerankers), passed through the same normalisation its caller uses, and
// must be on exactly one of the two lists. Pure: source reads, no build.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BUILT_IN_AI, USER_RUN_AI, UNKNOWN_AI, aiErrorFields, modelToSend, speechCodeToSend, speechProviderToSend, userRunAi,
} from '../telemetry/userRunAi.mjs'
import { answeringAi } from '../telemetry/answerTraceCore.mjs'
import { errorFields } from '../telemetry/scrubCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const err = (message, extra = {}) => Object.assign(new Error(message), extra)
const quoted = (text) => [...text.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])
const union = (src, re) => { const m = re.exec(src); assert.ok(m, `found ${re}`); return quoted(m[1]) }

// ── The ids, from their sources ──────────────────────────────────────────────

const LLM = read('electron/LLMHelper.ts')
const DIRECT_ASSIST = union(read('electron/direct-assist/types.ts'), /DIRECT_ASSIST_PROVIDERS = \[([\s\S]*?)\] as const/)
/** Every rung id LLMHelper names an answering AI by (noteAnsweringAi), before answeringAi() normalises it. */
const RUNG_IDS = [...new Set([
  ...[...LLM.matchAll(/\bid: '([a-z][a-z0-9_-]*)'/g)].map((m) => m[1]),
  ...[...LLM.matchAll(/\bid: `([a-z_]+):\$\{/g)].map((m) => `${m[1]}:some-model`),
  ...[...LLM.matchAll(/noteAnsweringAi\([^,]+, '([a-z][a-z0-9_-]*)'/g)].map((m) => m[1]),
])]
const FAST_FAMILIES = union(LLM, /type FastModelFamily = ([^\n]+\n[^\n]+)/)
const CURRENT_PROVIDER = union(LLM, /public getCurrentProvider\(\): ([^{]+)\{/)
const VISION_IDS = union(LLM, /public async runVisionRequest\(\s*providerId: ([^,]+),/)
const SPEECH = union(read('electron/services/CredentialsManager.ts'), /sttProvider\?: ([^;]+);/).filter((id) => id !== 'none')
const RERANKERS = [...union(read('electron/rag/hostedRerankProviders.ts'), /export type HostedRerankProviderId = ([^;]+);/), 'custom', 'extension']

const onBuiltIn = (id) => BUILT_IN_AI.includes(id)
const onUserRun = (id) => USER_RUN_AI.includes(id)
function onExactlyOne(id, where) {
  assert.ok(onBuiltIn(id) !== onUserRun(id), `${where}: '${id}' must be on exactly one list (built-in ${onBuiltIn(id)}, user-run ${onUserRun(id)})`)
  assert.equal(userRunAi(id), onUserRun(id) ? id : undefined, `${where}: userRunAi('${id}')`)
}

describe('every id the code can name is on exactly one list', () => {
  test('the sources were read', () => {
    assert.ok(DIRECT_ASSIST.length >= 18, DIRECT_ASSIST.join())
    assert.ok(RUNG_IDS.length >= 20, RUNG_IDS.join())
    assert.ok(FAST_FAMILIES.includes('codex') && FAST_FAMILIES.length >= 14, FAST_FAMILIES.join())
    assert.deepEqual([...CURRENT_PROVIDER].sort(), ['antigravity', 'codex-cli', 'custom', 'gemini', 'ollama'])
    assert.ok(VISION_IDS.includes('groq_scout') && VISION_IDS.includes('oauth_model'), VISION_IDS.join())
    assert.ok(SPEECH.includes('deepgram') && SPEECH.includes('apple-speech') && SPEECH.length >= 13, SPEECH.join())
    assert.deepEqual(RERANKERS.slice(0, 4).sort(), ['jina', 'natively', 'openrouter', 'voyage'])
  })

  test('the two lists do not overlap, and neither holds the unknown or the no-provider word as built-in', () => {
    for (const id of BUILT_IN_AI) assert.ok(!USER_RUN_AI.includes(id), id)
    assert.ok(USER_RUN_AI.includes(UNKNOWN_AI))
    assert.ok(!BUILT_IN_AI.includes('none') && !BUILT_IN_AI.includes(UNKNOWN_AI))
  })

  test('Direct Assist\'s providers, as they are', () => { for (const id of DIRECT_ASSIST) onExactlyOne(id, 'DIRECT_ASSIST_PROVIDERS') })

  test('LLMHelper\'s rung ids, as answeringAi() names them', () => {
    for (const rung of RUNG_IDS) onExactlyOne(answeringAi(rung).provider, `rung ${rung}`)
  })

  test('the screenshot chain\'s ids, as answeringAi() names them', () => {
    for (const id of VISION_IDS) onExactlyOne(answeringAi(id).provider, `vision ${id}`)
  })

  test('the Background Model families: raw (performanceIdentity) and through answeringAi (the fast pick)', () => {
    for (const f of FAST_FAMILIES) { onExactlyOne(f, `family ${f}`); onExactlyOne(answeringAi(f).provider, `family ${f} via answeringAi`) }
  })

  test('getCurrentProvider()\'s words (the performance recorder\'s provider id)', () => {
    for (const id of CURRENT_PROVIDER) onExactlyOne(id, 'getCurrentProvider')
  })

  test('the speech providers of Settings > Audio, as speechProviderToSend names them', () => {
    for (const id of SPEECH) onExactlyOne(speechProviderToSend(id), `speech ${id}`)
    assert.equal(speechProviderToSend('openai', { ownServer: true }), 'custom')
    assert.equal(userRunAi('none'), undefined, 'no speech provider is no AI')
  })

  test('the rerankers (OpenRouterReranker\'s providerId, RerankerRegistry\'s own extension)', () => {
    for (const id of RERANKERS) onExactlyOne(id, `reranker ${id}`)
  })
})

describe('an id on neither list is one the user runs', () => {
  test('a provider added later, or any odd value: unknown, its model custom, its words never sent', () => {
    for (const id of ['brand_new_ai', 'Gemini', 'openai2', 'gemini_flash', 7, {}, true]) assert.equal(userRunAi(id), UNKNOWN_AI, String(id))
    assert.equal(modelToSend('brand_new_ai', 'acme-prod-gpt'), 'custom')
    const f = aiErrorFields(err('Acme gateway acme-prod-gpt refused you', { status: 401, code: 'acme_gone' }), { provider: 'brand_new_ai', errorKind: 'auth' })
    assert.equal(f.error_message, 'unknown: auth (HTTP 401)')
    assert.equal(f.error_code, undefined)
    assert.equal(speechCodeToSend('brand_new_stt', 'acme_code'), '')
    assert.equal(speechCodeToSend('brand_new_stt', 'ECONNRESET'), 'ECONNRESET')
  })

  test('no provider at all is the app itself: its own scrubbed words', () => {
    for (const id of [undefined, null, '', 'none']) assert.equal(userRunAi(id), undefined, String(id))
    const e = err('ENOENT reading /Users/jo/x.json', { code: 'ENOENT' })
    assert.deepEqual(aiErrorFields(e, { provider: undefined, errorKind: 'internal' }), errorFields(e, {}))
    // A gateway model id still says whose it is, whatever the coarse provider.
    assert.equal(userRunAi(undefined, 'litellm/acme'), 'litellm')
    assert.equal(userRunAi('gemini', 'ninerouter/openai/gpt-5'), 'ninerouter')
    assert.equal(userRunAi('brand_new_ai', 'litellm/acme'), UNKNOWN_AI)
  })
})

describe('no built-in AI on a common set-up reads custom now', () => {
  const COMMON = [
    ['natively', 'natively'], ['openai', 'gpt-5.5'], ['gemini', 'gemini-3.8-flash'], ['claude', 'claude-sonnet-5'],
    ['groq', 'llama-4-scout'], ['openrouter', 'openrouter/anthropic/claude-sonnet-5'], ['deepseek', 'deepseek-v4'],
    ['codex-cli', 'gpt-5.5-codex'], ['codex', 'codex-cli'], ['antigravity', 'gemini-3.8-pro'], ['fluxion', 'fluxion/gpt-5'],
    ['agentrouter', 'agentrouter/claude-sonnet-5'], ['opencode', 'opencode/gpt-5'],
  ]
  test('the model is sent as it is, and the error keeps its own scrubbed words', () => {
    for (const [provider, model] of COMMON) {
      assert.equal(userRunAi(provider), undefined, provider)
      assert.equal(modelToSend(provider, model), model, provider)
      const e = err(`${provider} said 503 Service Unavailable`, { status: 503 })
      assert.deepEqual(aiErrorFields(e, { provider, errorKind: 'server_error' }), errorFields(e, { provider }), provider)
    }
  })

  test('the rungs LLMHelper opens for them name the model, not custom', () => {
    for (const [rung, model] of [['gemini_flash', 'gemini-3.8-flash'], ['openai_selected', 'gpt-5.5'], ['claude_selected', 'claude-sonnet-5'], ['natively#hedge', 'x'], ['codex', 'gpt-5.5-codex'], ['groq', 'llama-4-scout'], ['deepseek', 'deepseek-v4'], ['openrouter', 'openrouter/x/y']]) {
      const ai = answeringAi(rung, { model })
      assert.notEqual(ai.model, 'custom', rung)
    }
  })

  test('the hosted speech and rerank providers keep their codes', () => {
    for (const id of ['natively', 'deepgram', 'soniox', 'qwen', 'elevenlabs', 'openai', 'groq', 'azure', 'ibmwatson', 'google']) assert.equal(speechCodeToSend(speechProviderToSend(id), 'vendor_code_7'), 'vendor_code_7', id)
    for (const id of ['natively', 'openrouter', 'jina', 'voyage']) assert.equal(userRunAi(id), undefined, id)
  })
})
