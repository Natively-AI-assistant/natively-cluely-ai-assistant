// "Does the user run this AI?", and what an event may say about one that they do
// (2026-12-17, controller ruling AR13; electron/services/telemetry/userRunAi.mjs).
// The events that use it: AnswerTraceWiring2026_12_17 and TelemetryCatalogue2026_12_17.
//
// Pure: no electron, no build. The lists here are copies of names that live in other
// files, so each one is checked against its source.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { OLLAMA_MODELS, UNKNOWN_AI, aiErrorFields, modelToSend, refusedAi, speechCodeToSend, speechProviderToSend, userRunAi } from '../telemetry/userRunAi.mjs'
import { errorFields } from '../telemetry/scrubCore.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const err = (message, extra = {}) => Object.assign(new Error(message), extra)

test('which AIs the user runs', () => {
  for (const id of ['custom', 'curl', 'litellm', 'nvidia_nim', 'ninerouter', 'ollama', UNKNOWN_AI]) assert.equal(userRunAi(id), id)
  for (const id of ['natively', 'gemini', 'openai', 'claude', 'groq', 'deepseek', 'openrouter', 'opencode', 'fluxion', 'agentrouter', 'codex-cli', 'antigravity', '', undefined, null]) assert.equal(userRunAi(id), undefined, String(id))
  // Fails safe (final fix wave F5): anything that is not a built-in id counts as theirs (UserRunAiBuiltIn2026_12_18).
  for (const id of [7, {}, 'brand_new_ai']) assert.equal(userRunAi(id), UNKNOWN_AI, String(id))
  // By the app's id for the model, where the provider is only known coarsely.
  for (const g of ['litellm', 'nvidia_nim', 'ninerouter']) assert.equal(userRunAi('gemini', `${g}/acme/gpt`), g)
  for (const model of ['openrouter/acme/gpt', 'gpt-5.5', 'my-litellm/x', undefined, null, 7]) assert.equal(userRunAi(undefined, model), undefined)
  // Every gateway prefix LLMHelper knows is one of them.
  const src = read('electron/LLMHelper.ts')
  for (const [predicate, prefix] of [['isLiteLLMModel', 'litellm/'], ['isNvidiaNimModel', 'nvidia_nim/'], ['isNinerouterModel', 'ninerouter/']]) {
    assert.match(src, new RegExp(`${predicate}\\(modelId: string\\): boolean \\{\\s*return (?:!!modelId && )?modelId\\.startsWith\\(["']${prefix}["']\\)`))
  }
})

test('the model an event names', () => {
  for (const id of ['custom', 'curl', 'litellm', 'nvidia_nim', 'ninerouter', UNKNOWN_AI]) assert.equal(modelToSend(id, 'qwen2.5:4b'), 'custom')
  assert.equal(modelToSend('gemini', 'litellm/acme'), 'custom')
  assert.equal(modelToSend('openai', 'gpt-5.5'), 'gpt-5.5')
  assert.equal(modelToSend('groq', undefined), undefined)
  for (const m of OLLAMA_MODELS) { assert.equal(modelToSend('ollama', m), m); assert.equal(modelToSend('ollama', `${m}:latest`), m) }
  for (const m of ['acme', 'qwen2.5:4b-acme', 'acme/qwen2.5:4b', 'QWEN2.5:4B', 'qwen2.5vl:acme', undefined, null]) assert.equal(modelToSend('ollama', m), 'custom', String(m))
  // Each one is a model the app itself names to the user.
  const suggested = ['electron/LLMHelper.ts', 'src/components/settings/AIProvidersSettings.tsx', 'src/components/settings/HelpSettings.tsx'].map(read).join('\n')
  for (const m of OLLAMA_MODELS) assert.ok(suggested.includes(m), m)
})

test('a user-run AI: a sentence of ours, its status, and only codes the app knows', () => {
  const said = (provider, e, errorKind) => aiErrorFields(e, { provider, errorKind })
  assert.equal(said('litellm', err('Invalid model acme', { status: 400 }), 'rejected').error_message, 'litellm: rejected (HTTP 400)')
  assert.equal(said('curl', err('acme is down'), 'network').error_message, 'curl: network')
  assert.equal(said('custom', 'acme is down', undefined).error_message, 'custom: other')
  // The status in the app's own words, and never a number from the AI's.
  assert.equal(said('ollama', err("Ollama /api/chat 404: model 'acme' not found"), 'rejected').error_message, 'ollama: rejected (HTTP 404)')
  assert.equal(said('custom', err('Custom Provider HTTP 502'), 'server_error').error_message, 'custom: server_error (HTTP 502)')
  assert.equal(said('custom', err('Custom Provider returned HTTP 502'), 'server_error').error_message, 'custom: server_error (HTTP 502)')
  assert.equal(said('custom', err('acme 502'), 'other').error_message, 'custom: other')
  for (const [code, kept] of [['PROVIDER_CIRCUIT_OPEN', true], ['ENOTFOUND', true], ['model_not_found', true], ['404', true], ['acme_gone', false], ['acme-prod-gpt', false], ['20260', false]]) {
    const f = said('litellm', err('x', { code, error: { code } }), 'other')
    assert.deepEqual([f.error_code, f.provider_code], kept ? [code, code] : [undefined, undefined], code)
  }
  // Whatever is thrown, nothing gets out and nothing throws.
  const hostile = { get message() { throw new Error('no') }, get code() { throw new Error('no') }, name: 'Weird Name!' }
  for (const e of [undefined, null, 7, {}, hostile]) assert.equal(said('custom', e, 'other').error_message, 'custom: other')
  // Where it broke in our own files stays.
  assert.equal(said('custom', err('acme', { stack: 'Error: acme\n    at f (/opt/x/app.asar/dist-electron/electron/main.js:12:3)' }), 'other').error_where, 'main.js:12')
})

test('any other AI, or the app itself: exactly the scrubbed fields, without the app\'s labels for the user\'s AIs', () => {
  const labels = ['Custom (Acme)', 'Custom (Acme (staging))', 'Ollama (acme)', 'LiteLLM (groq)']
  for (const e of [err('Groq said 429 for Acme', { status: 429, code: 'x_y', error: { code: 'acme_gone' } }), err('see /Users/jo/x.txt'), 'text', null]) {
    for (const provider of ['groq', undefined]) assert.deepEqual(aiErrorFields(e, { provider, errorKind: 'other', labels }), errorFields(e, { provider }))
  }
  const said = (m) => aiErrorFields(err(m), { provider: 'groq', labels }).error_message
  assert.equal(said('Custom (Acme (staging)) attempt 1/1: timeout | Ollama (acme): auth | LiteLLM (groq) | Custom (Acme) | Groq'), 'Custom attempt 1/1: timeout | Ollama: auth | LiteLLM | Custom | Groq')
  assert.equal(said('custom (acme) and Custom (Acme2)'), 'custom (acme) and Custom (Acme2)', 'the exact label and nothing else')
})

test('no AI was named: a refusal is about the picked one, the rest is our own fault', () => {
  for (const kind of ['no_provider', 'not_sent', 'held_back', 'network', 'auth']) assert.equal(refusedAi('custom', kind), 'custom')
  for (const kind of ['internal', 'other', undefined]) assert.equal(refusedAi('custom', kind), undefined)
  assert.equal(refusedAi(undefined, 'no_provider'), undefined)
})

test('the codes the app has are all known to it', () => {
  const list = /DIRECT_ASSIST_ERROR_CODES = \[([\s\S]*?)\] as const/.exec(read('electron/direct-assist/types.ts'))[1]
  const codes = [...list.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1])
  for (const [file, re] of [['electron/llm/providerCallBudget.ts', /_CODE = '([A-Z_]+)'/g], ['electron/llm/providerErrorClassifier.ts', /_CODE = '([A-Z_]+)'/g]]) codes.push(...[...read(file).matchAll(re)].map((m) => m[1]))
  assert.ok(codes.length > 18)
  for (const code of codes) assert.equal(aiErrorFields(err('x', { code }), { provider: 'custom' }).error_code, code)
})

test('LLMHelper: the labels taken out are written as they are where the app builds them', () => {
  const src = read('electron/LLMHelper.ts')
  const a = src.indexOf('  public ownAis(): OwnAis {')
  const own = src.slice(a, src.indexOf('\n  }\n', a))
  const prefix = /`(Custom|Custom Provider|cURL Provider|LiteLLM|NVIDIA NIM|9Router|Ollama) \(\$\{/g
  const built = (text) => new Set([...text.matchAll(prefix)].map((m) => m[1]))
  assert.deepEqual([...built(own)].sort(), [...built(src.replace(own, ''))].sort())
})

test('the speech-to-text an event names: the app\'s own ids, "custom" for a server of the user\'s, "unknown" for the rest', () => {
  // Every provider the app can be set to has a name here, so a new one cannot go out as 'unknown' unseen.
  const ids = /getSttProvider\(\): ([^{]+)\{/.exec(read('electron/services/CredentialsManager.ts'))[1].match(/'([^']+)'/g).map((q) => q.slice(1, -1))
  assert.ok(ids.length >= 10, String(ids))
  for (const id of ids) assert.equal(speechProviderToSend(id), id)
  assert.equal(speechProviderToSend('openai', { ownServer: true }), 'custom')
  assert.equal(speechProviderToSend('deepgram', { ownServer: true }), 'deepgram')
  for (const id of ['stt.acme.example', 'my-whisper', '', null, undefined, 7, {}]) assert.equal(speechProviderToSend(id), UNKNOWN_AI, String(id))
  for (const id of ['local-whisper', 'apple-speech', 'custom', 'nvidia_nim', UNKNOWN_AI]) assert.equal(userRunAi(id), id)
  for (const id of ['natively', 'deepgram', 'soniox', 'none']) assert.equal(userRunAi(id), undefined, id)
})

test('the code of a speech error: any for a hosted provider, a fixed one for speech the user runs', () => {
  assert.equal(speechCodeToSend('deepgram', 'NET-0001'), 'NET-0001')
  assert.equal(speechCodeToSend('natively', 1006), '1006')
  assert.equal(speechCodeToSend('deepgram', 'x'.repeat(100)).length, 40)
  for (const p of ['custom', 'local-whisper', 'nvidia_nim', UNKNOWN_AI]) {
    assert.equal(speechCodeToSend(p, 'acme-whisper-large'), '')
    assert.equal(speechCodeToSend(p, 503), '503')
    assert.equal(speechCodeToSend(p, 'ECONNREFUSED'), 'ECONNREFUSED')
  }
  assert.equal(speechCodeToSend('local-whisper', 'local_stt_unavailable'), 'local_stt_unavailable')
  for (const none of [undefined, null, {}, new Error('x')]) assert.equal(speechCodeToSend('deepgram', none), '')
})
