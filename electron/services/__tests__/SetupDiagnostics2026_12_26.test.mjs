// electron/services/__tests__/SetupDiagnostics2026_12_26.test.mjs
//
// The setup events (device_info, app_settings, ai_setup, speech_setup,
// search_setup): what they say, and above all what they can never say. Pure
// functions; the two places with a platform in them are run for both systems.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as core from '../telemetry/setupCore.mjs'
import { filterByCatalogue, catalogueEntry } from '../telemetry/catalogueCore.mjs'
import { scrubDiagnosticText } from '../telemetry/scrubCore.mjs'
import { onThisComputer } from '../telemetry/userRunAi.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const CATALOGUE = JSON.parse(read('electron/services/telemetry/eventCatalogue.json'))
/** The field names of an interface in a source file. */
function fieldsOf(file, name) {
  const src = read(file)
  const at = src.indexOf(`export interface ${name} {`)
  return [...src.slice(at, src.indexOf('\n}\n', at)).matchAll(/^    (\w+)\??:/gm)].map((m) => m[1])
}

// Everything a person could have typed or that is a secret, in every place it can sit.
const PRIVATE = ['sk-SECRET', 'John', 'Zoë', 'acme', 'https://', '192.168', '/Users/', 'C:\\', 'Kubernetes', 'dossier']
const settings = {
  isUndetectable: true, answerLength: 'shorter', calendarReminderMinutes: 5, meetingRetention: 'John', disguiseMode: 'terminal',
  userBio: 'I am John from acme', userDictionary: ['Kubernetes', 'Zoë'], codexCliPath: '/Users/John/codex', codexCliModel: 'gpt-5.5-codex', codexCliEnabled: true, codexCliTimeoutMs: 90000,
  hindsightBaseUrl: 'http://192.168.1.4', hindsightApiKey: 'sk-SECRET', customEmbeddingEndpoint: 'https://acme.example', customRerankerModel: 'John-rerank',
  autoAnswerTrainingConsent: { version: 1, grantedAt: 'x' }, providerDataScopes: { transcript: true, screenshots: false, John: false },
  localWhisperModel: 'distil-whisper/distil-small.en', localWhisperPerChannelEnabled: true, localWhisperModelMic: 'Xenova/whisper-tiny', localWhisperModelSystem: '/Users/John/model',
  embedding: { mode: 'manual', provider: 'local' }, reranker: { provider: 'custom', candidateCount: 40 },
}
const get = (name) => settings[name]
const credentials = {
  geminiApiKey: 'sk-SECRET', groqApiKey: '  ', nativelyApiKey: 'sk-SECRET', googleServiceAccountPath: 'C:\\Users\\John\\key.json', codexOAuthTokens: { email: 'John@acme.com' },
  customProviders: [{ id: 'x', name: 'John server', curlCommand: 'curl https://acme' }], disabledProviders: ['groq', 'John server'], litellmBaseURL: 'https://acme', litellmMaxTokens: 4096, aiResponseLanguage: 'German',
}
const STT = ['distil-whisper/distil-small.en', 'Xenova/whisper-tiny']
const EMBED = [{ id: 'nomic-embed-text-v1.5', repo: 'nomic-ai/nomic-embed-text-v1.5', runtime: 'onnx', bytes: 138_000_000, contextLength: 2048, maxInputTokens: 2048, maxBatchSize: 4 }]
const all = () => ({
  device_info: core.deviceProps({
    memory: { ram_free_gb: 5.3, pagefile_free_gb: 9.1 }, diskFree: 120 * 2 ** 30, onBattery: false, electron: '43.7.7', locale: 'en-GB',
    gpu: { gpuDevice: [{ vendorId: 0x8086, deviceId: 0xa7a0 }, { active: true, vendorId: 0x10de, deviceId: 0x2684 }], machineModelName: 'MacBookAir', machineModelVersion: '16.12' }, gpuStatus: { gpu_compositing: 'enabled' },
    displays: [{ label: "John's display", size: { width: 1470, height: 956 }, scaleFactor: 2 }], install: core.installPlace('C:\\Users\\John\\AppData\\Local\\Programs\\natively\\Natively.exe', 'win32'),
  }),
  app_settings: core.settingsShare(core.settingsProps(get, { flagsOn: ['calibration'], flagsOff: ['adaptiveTtft'] }), 'app_settings'),
  meeting_settings: core.settingsShare(core.settingsProps(get), 'meeting_settings'),
  ai_setup: core.aiProps({ provider: 'custom', model: 'John server', fastProvider: 'groq', fastModel: 'openai/gpt-oss-120b', credentials, settings: get }),
  speech_setup: core.speechProps({ provider: 'local-whisper', language: 'en', settings: get, catalogueIds: STT, sizes: { 'Xenova/whisper-tiny': 60, 'distil-whisper/distil-small.en': 412 }, installed: [{ id: 'Xenova/whisper-tiny', sizeMb: 60 }, { id: 'distil-whisper/distil-small.en', sizeMb: 412 }, { id: 'John/own', sizeMb: 9 }], precision: 'encoder_model=fp32' }),
  search_setup: core.searchProps({ settings: get, active: { provider: 'local', model: 'nomic-ai/nomic-embed-text-v1.5', dimensions: 768 }, embedCatalogue: EMBED, installed: [{ id: 'nomic-embed-text-v1.5', sizeMb: 132 }], library: { files: 3, totalBytes: 2_500_000, largestBytes: 2_000_000, names: ['John dossier.csv', 'a.CSV', 'x.pages'], modes: 9, ownModes: 2 } }),
})

describe('what the setup events say', () => {
  const e = all()
  test('the computer', () => {
    assert.deepEqual(e.device_info, {
      ram_free_gb: 5.3, pagefile_free_gb: 9.1, disk_free_gb: 120, machine: 'MacBookAir 16.12', gpus: ['nvidia:2684', 'intel:a7a0'], gpu_drawing: true,
      displays: 1, display_sizes: ['1470x956@2'], on_battery: false, electron: '43.7.7', system_language: 'en', installed_in: 'user_programs',
    })
  })
  test('settings: what was changed, and nothing about the ones left alone', () => {
    assert.deepEqual(e.app_settings, {
      undetectable: true, disguise: 'terminal', codex_cli: true, data_not_shared: ['screenshots'], flags_on: ['calibration'], flags_off: ['adaptiveTtft'],
    })
    assert.deepEqual(e.meeting_settings, { reminder_minutes: 5, answer_length: 'shorter', auto_answer_sharing: true })
  })
  test('AI: provider and model, which keys are saved, how many own endpoints', () => {
    assert.deepEqual(e.ai_setup, {
      provider: 'custom', model: 'custom', fast_provider: 'groq', fast_model: 'openai/gpt-oss-120b', keys_saved: ['natively', 'gemini', 'codex_login', 'google_speech'], providers_off: ['groq', 'custom'],
      own_endpoints: 1, litellm_max_output: 4096, codex_model: 'gpt-5.5-codex', codex_timeout_sec: 90, answer_language: 'German',
    })
  })
  test('speech: the local models, their sizes and precision', () => {
    assert.deepEqual(e.speech_setup, {
      provider: 'local-whisper', model: 'distil-whisper/distil-small.en', model_mic: 'Xenova/whisper-tiny', model_system: 'custom', per_channel: true, size_mb: 60, precision: 'encoder_model=fp32', language: 'en',
      installed_models: ['distil-whisper/distil-small.en:412', 'Xenova/whisper-tiny:60'], dictionary_words: 2,
    })
  })
  test('search: the model with its limits, and how much there is to search', () => {
    assert.deepEqual(e.search_setup, {
      embed_choice: 'manual', embed_provider: 'local', embed_model: 'nomic-embed-text-v1.5', embed_dimensions: 768, embed_runtime: 'onnx', embed_size_mb: 132, embed_max_input: 2048, embed_batch: 4,
      rerank_provider: 'custom', rerank_candidates: 40, installed_models: ['nomic-embed-text-v1.5:132'], files: 3, files_kb: 2441, largest_file_kb: 1953, file_kinds: ['csv:2', 'other:1'], modes: 9, own_modes: 2,
    })
  })
  test('an Ollama model by its library name, with its size; a made-up name never', () => {
    for (const ok of ['llama3.1:8b', 'qwen2.5:7b-instruct-q4_K_M', 'gemma3:27b-it-qat', 'gpt-oss:20b', 'mistral', 'deepseek-r1:latest']) assert.equal(core.ollamaModelWord(ok), ok)
    assert.equal(core.ollamaModelWord('qwen2.5:johns-notes'), 'qwen2.5:custom')
    for (const own of ['johns-model', 'John/llama3', 'hf.co/John/x:Q4_K_M', 'llama3:8b:x']) assert.equal(core.ollamaModelWord(own), 'custom')
    const p = core.aiProps({ provider: 'ollama', model: 'llama3.1:8b', ollama: { name: 'llama3.1:8b', size: 4_920_753_328, details: { parameter_size: '8.0B', quantization_level: 'Q4_K_M', family: 'John' } } })
    assert.deepEqual(p, { provider: 'ollama', model: 'llama3.1:8b', keys_saved: [], ollama_size_mb: 4693, ollama_params: '8.0B', ollama_precision: 'Q4_K_M' })
  })
  test('Ollama: how much of the loaded model the graphics card holds; on another computer no size of it', () => {
    const row = { size: 4_920_753_328, details: { parameter_size: '8.0B' } }
    const running = { size: 6_654_289_920, size_vram: 2_329_001_472, context_length: 8192 }
    assert.deepEqual(core.ollamaDetails(row, running), { ollama_size_mb: 4693, ollama_loaded_mb: 6346, ollama_gpu_pct: 35, ollama_context_tokens: 8192, ollama_params: '8.0B' })
    assert.deepEqual(core.ollamaDetails(row, { size: 6_654_289_920, size_vram: 0 }), { ollama_size_mb: 4693, ollama_loaded_mb: 6346, ollama_gpu_pct: 0, ollama_params: '8.0B' }, 'none of it on the card is an answer')
    assert.deepEqual(core.ollamaDetails(row, running, false), { ollama_elsewhere: true, ollama_gpu_pct: 35, ollama_context_tokens: 8192, ollama_params: '8.0B' })
    for (const here of ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://[::1]:11434', 'http://0.0.0.0:11434']) assert.equal(onThisComputer(here), true, here)
    for (const there of ['http://192.168.1.4:11434', 'https://acme.example', 'http://127.example.com', 'nonsense', '']) assert.equal(onThisComputer(there), false, there)
  })
  test('speech: the size of what was picked, both channels together', () => {
    const sizes = { a: 100, b: 40 }
    const say = (s) => core.speechProps({ provider: 'local-whisper', settings: (n) => s[n], catalogueIds: ['a', 'b'], sizes }).size_mb
    assert.equal(say({ localWhisperModel: 'a' }), 100)
    assert.equal(say({ localWhisperModel: 'a', localWhisperPerChannelEnabled: true, localWhisperModelMic: 'b', localWhisperModelSystem: 'a' }), 140)
    assert.equal(say({}), undefined)
    assert.equal(core.speechProps({ provider: 'deepgram', settings: (n) => ({ localWhisperModel: 'a' })[n], catalogueIds: ['a'], sizes }).size_mb, undefined)
  })
  test('speech: one copy for both channels is what applies, also when nobody chose', () => {
    const say = (s, provider = 'local-whisper') => core.speechProps({ provider, settings: (n) => s[n], catalogueIds: ['nano', 'big'], sharedByDefault: ['nano'] }).shared_copy
    assert.equal(say({ localWhisperModel: 'nano' }), true, 'Nano shares by default since 2026-12-29')
    assert.equal(say({ localWhisperModel: 'nano', localCohereSharedWorker: false }), false, 'switched off by the user')
    assert.equal(say({ localWhisperModel: 'big' }), undefined)
    assert.equal(say({ localWhisperModel: 'big', localCohereSharedWorker: true }), true)
    assert.equal(say({ localWhisperPerChannelEnabled: true, localWhisperModel: 'nano', localWhisperModelMic: 'nano', localWhisperModelSystem: 'big' }), undefined, 'two models: nothing to share')
    assert.equal(say({}), undefined)
    assert.equal(say({ localWhisperModel: 'nano' }, 'deepgram'), undefined)
  })
  test('speech: a model that always shares says so, whatever was chosen for Cohere', () => {
    const say = (s) => core.speechProps({ provider: 'local-whisper', settings: (n) => s[n], catalogueIds: ['tiny', 'other'], sharedAlways: ['tiny', 'other'] }).shared_copy
    assert.equal(say({ localWhisperModel: 'tiny' }), true)
    assert.equal(say({ localWhisperModel: 'tiny', localCohereSharedWorker: false }), true)
    assert.equal(say({ localWhisperPerChannelEnabled: true, localWhisperModelMic: 'tiny', localWhisperModelSystem: 'other' }), undefined, 'a model per channel: two copies')
    assert.match(read('electron/services/telemetry/setupSnapshot.ts'), /sharedAlways: \[\.\.\.MODEL_CATALOG_IDS\]\.filter\(\(id\) => \/nemotron\|tinyasr\/i/)
  })
  test('where the app runs from, on both systems', () => {
    const mac = (p) => core.installPlace(p, 'darwin'), win = (p) => core.installPlace(p, 'win32')
    assert.equal(mac('/Applications/Natively.app/Contents/MacOS/Natively'), 'applications')
    assert.equal(mac('/private/var/folders/x/AppTranslocation/y/d/Natively.app'), 'moved_aside')
    assert.equal(mac('/Volumes/Natively 3.3.3/Natively.app'), 'disk_image_or_volume')
    assert.equal(mac('/Users/John/Applications/Natively.app'), 'user_applications')
    assert.equal(mac('/Users/John/Downloads/Natively.app'), 'other')
    assert.equal(win('C:\\Program Files\\Natively\\Natively.exe'), 'program_files')
    assert.equal(win('D:\\tools\\Natively.exe'), 'other')
  })
})

describe('what they never say', () => {
  test('nothing typed, no key, no address, no path, no file name', () => {
    const text = JSON.stringify(all())
    for (const p of PRIVATE) assert.ok(!text.includes(p), p)
  })
  test('every stored setting is decided about: sent, or not with a reason', () => {
    const stored = fieldsOf('electron/services/SettingsManager.ts', 'AppSettings')
    assert.ok(stored.length > 90, `read ${stored.length} settings`)
    const listed = [...Object.keys(core.SETTINGS_SENT), ...Object.keys(core.SETTINGS_NOT_SENT)]
    assert.equal(new Set(listed).size, listed.length, 'on both lists')
    assert.deepEqual(stored.filter((s) => !listed.includes(s)), [], 'add it to SETTINGS_SENT or SETTINGS_NOT_SENT (setupCore.mjs)')
    assert.deepEqual(listed.filter((s) => !stored.includes(s)), [], 'no longer a setting')
  })
  test('every stored key is a word of keys_saved', () => {
    const keys = fieldsOf('electron/services/CredentialsManager.ts', 'StoredCredentials').filter((f) => /ApiKey$|OAuthTokens$|AccountPath$/.test(f))
    assert.ok(keys.length > 20)
    assert.deepEqual(keys.filter((k) => !core.SAVED_KEYS[k]), [], 'add it to SAVED_KEYS (setupCore.mjs)')
  })
})

describe('they arrive whole', () => {
  // The server takes 60 properties an event, 20 items a list and 300 characters a text.
  test('the catalogue lets every field through, and no rule of the server changes one', () => {
    for (const [name, props] of Object.entries(all())) {
      const { event, droppedFields } = filterByCatalogue({ name, properties: { ...props, when: 'launch', changed: ['x'] } }, CATALOGUE)
      assert.deepEqual(droppedFields, [], name)
      for (const [k, v] of Object.entries(event.properties)) if (typeof v === 'string') assert.equal(scrubDiagnosticText(v, 300), v, `${name}.${k}`)
      assert.ok(Object.keys(catalogueEntry(name, CATALOGUE).fields).length <= 60, `${name} can hold more than 60 fields`)
    }
  })
  test('every field a setting can become is in the catalogue', () => {
    const known = [...Object.values(core.SETTINGS_SENT).map(([field]) => field), 'auto_answer_sharing']
    assert.deepEqual(core.MEETING_FIELDS.filter((f) => !known.includes(f)), [], 'in MEETING_FIELDS and no field of a setting')
    for (const [setting, [field, kind]] of Object.entries(core.SETTINGS_SENT)) {
      const fields = catalogueEntry(core.MEETING_FIELDS.includes(field) ? 'meeting_settings' : 'app_settings', CATALOGUE).fields
      assert.equal(fields[field]?.type, kind === 'flag' ? 'boolean' : kind === 'number' ? 'number' : 'string', `${setting} → ${field}`)
      if (Array.isArray(kind)) assert.deepEqual(fields[field].values, kind, field)
    }
  })
})

describe('when they are sent', () => {
  test('once at launch, then only what changed, with the names of the changes', () => {
    const sent = []
    const r = core.createSetupReporter({ emit: (name, props) => sent.push([name, props]) })
    assert.equal(r.tell('app_settings', { undetectable: true }), true)
    assert.equal(r.tell('app_settings', { undetectable: true }), false)
    r.tell('app_settings', { undetectable: false, dictation: true })
    assert.deepEqual(sent, [
      ['app_settings', { undetectable: true, when: 'launch' }],
      ['app_settings', { undetectable: false, dictation: true, when: 'changed', changed: ['dictation', 'undetectable'] }],
    ])
  })
  test('free memory, the disk and the battery move by themselves; an unknown kind and a flood are not sent', () => {
    let n = 0
    const r = core.createSetupReporter({ emit: () => { n++ } })
    r.tell('device_info', { ram_gb: 16, ram_free_gb: 5 })
    assert.equal(r.tell('device_info', { ram_gb: 16, ram_free_gb: 2 }), false)
    assert.equal(r.tell('nonsense', { a: 1 }), false)
    for (let i = 0; i < 60; i++) r.tell('ai_setup', { own_endpoints: i })
    assert.equal(n, 1 + 1 + core.MAX_CHANGES)
    r.reset()
    assert.equal(r.tell('ai_setup', { own_endpoints: 1 }), true)
  })
})
