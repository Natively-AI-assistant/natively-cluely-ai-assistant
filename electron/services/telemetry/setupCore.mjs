// How the app is set up, as events may say it (2026-12-26).
//
// A crash, a slow answer or 12 GB of memory cannot be explained without knowing
// what was switched on and which models ran. On 3.3.3 an install's search model
// ended the app at 5 GB twice and nothing said which model it was. These events
// say it, once per launch and again after a change:
//
//   device_info    the computer: memory, disk, graphics, displays (system, processor and
//                  memory installed are on it as on every report: diagnostics/computerCore.mjs)
//   app_settings, meeting_settings   every switch and choice in Settings that is not at its
//                  default (two events: the server keeps 60 properties of one)
//   ai_setup       the AI and model picked, the fast model, which keys are saved
//   speech_setup   speech to text: provider, model, language, installed models
//   search_setup   search and reranking models, and how much there is to search
//
// ONLY fixed words, catalogue ids, numbers and switches. Never a key, an
// address, a path, a name somebody typed (an endpoint, a mode, a file, a word of
// the dictionary) or a text ("About you"). A stored setting is on exactly one of
// two lists below, SETTINGS_SENT or SETTINGS_NOT_SENT; a test fails for one that
// is on neither, so a new setting is decided about when it is added.
//
// Pure: no electron, no fs, no platform branch (the caller passes both in).

import { hardwareName } from '../../diagnostics/computerCore.mjs'
import { modelToSend, userRunAi } from './userRunAi.mjs'

/** Stored setting → its field in app_settings or meeting_settings, and what it may hold: 'flag', 'number' or a list of words. */
export const SETTINGS_SENT = Object.freeze({
  isUndetectable: ['undetectable', 'flag'],
  hideDockIcon: ['hide_dock_icon', 'flag'],
  quitWhenClosingWithoutTray: ['close_quits', 'flag'],
  disguiseMode: ['disguise', ['terminal', 'settings', 'activity', 'none']],
  verboseLogging: ['verbose_logging', 'flag'],
  stealthShortcutGuard: ['shortcut_guard', 'flag'],
  globalShortcutsEnabled: ['global_shortcuts', 'flag'],
  contextDebugLevel: ['context_debug', ['off', 'standard', 'verbose']],
  ambientChatEnabled: ['ambient_chat', 'flag'],
  autoAnswerEnabled: ['auto_answer_on', 'flag'],
  autoAnswerOnByTrial: ['auto_answer_by_trial', 'flag'],
  autoAnswerModelRemovedByUser: ['auto_answer_model_removed', 'flag'],
  meetingDetectionEnabled: ['meeting_detection', 'flag'],
  meetingAutoStartEnabled: ['meeting_auto_start', 'flag'],
  calendarReminderMinutes: ['reminder_minutes', 'number'],
  meetingAutoStopEnabled: ['meeting_auto_stop', 'flag'],
  meetingInactivityStopMinutes: ['auto_stop_minutes', 'number'],
  assistCatchUpEnabled: ['catch_up', 'flag'],
  assistCatchUpGapMinutes: ['catch_up_minutes', 'number'],
  followMeetingMute: ['follow_mute', 'flag'],
  dictationEnabled: ['dictation', 'flag'],
  screenShareSnapshots: ['share_snapshots', 'flag'],
  meetingSurface: ['meeting_surface', ['overlay', 'notepad']],
  directAssistEnabled: ['direct_assist', 'flag'],
  actionButtonMode: ['action_button', ['recap', 'brainstorm']],
  groqFastTextMode: ['fast_response', 'flag'],
  codexCliEnabled: ['codex_cli', 'flag'],
  hindsightAutoStart: ['memory_auto_start', 'flag'],
  hindsightExplicitlyDisabled: ['memory_turned_off', 'flag'],
  knowledgeMode: ['knowledge_mode', 'flag'],
  phoneMirrorEnabled: ['phone_mirror', 'flag'],
  phoneMirrorExposeOnLan: ['phone_mirror_lan', 'flag'],
  phoneMirrorPhoneOnly: ['phone_mirror_phone_only', 'flag'],
  autoStartOllama: ['ollama_auto_start', 'flag'],
  browserAutoDetectCoding: ['browser_find_coding', 'flag'],
  browserAutoAttachCoding: ['browser_attach_coding', 'flag'],
  browserAskBeforeUnknown: ['browser_ask_unknown', 'flag'],
  browserAiClassifierEnabled: ['browser_ai_classifier', 'flag'],
  browserAutoDetectJobDescriptions: ['browser_find_jobs', 'flag'],
  browserAutoDetectDeveloperDocs: ['browser_find_docs', 'flag'],
  browserExperimentalFullPageCapture: ['browser_full_page', 'flag'],
  roomSpeakersEnabled: ['room_speakers', 'flag'],
  followMeetingAppMicDevice: ['meeting_app_mic', 'flag'],
  meetingRetention: ['retention', ['forever', '7d', '30d', 'never']],
  codeVerificationEnabled: ['code_verification', 'flag'],
  screenUnderstandingMode: ['screen_mode', ['vision_first', 'vision_only', 'private_vision']],
  answerLength: ['answer_length', ['shorter', 'smart', 'longer']],
  technicalInterviewVisionFirst: ['technical_vision_first', 'flag'],
  enableLiveSessionMemory: ['live_memory', 'flag'],
  liveSessionMemoryKillSwitch: ['live_memory_stopped', 'flag'],
  regionalSttRelayEnabled: ['speech_relay', 'flag'],
  forceSttRelayRegion: ['speech_relay_region', ['us', 'asia']],
  sttRailwayFallbackEnabled: ['speech_relay_fallback', 'flag'],
})

const IN_SPEECH = 'speech_setup says it'
const IN_SEARCH = 'search_setup says it'
const IN_AI = 'ai_setup says it'
const IN_FLAGS = 'flags_on / flags_off say it'
const TYPED = 'the user typed it (an address, a path, a name or a text)'
const LEDGER = "the app's own note, not a setting"

/** The fields that go in meeting_settings: meetings, Auto Answer, answers and speech. Every other one goes in app_settings. */
export const MEETING_FIELDS = Object.freeze([
  'auto_answer_on', 'auto_answer_by_trial', 'auto_answer_model_removed', 'auto_answer_sharing',
  'meeting_detection', 'meeting_auto_start', 'reminder_minutes', 'meeting_auto_stop', 'auto_stop_minutes',
  'catch_up', 'catch_up_minutes', 'follow_mute', 'meeting_app_mic', 'room_speakers', 'dictation', 'share_snapshots',
  'meeting_surface', 'action_button', 'retention', 'live_memory', 'live_memory_stopped',
  'answer_length', 'direct_assist', 'fast_response', 'code_verification', 'screen_mode', 'technical_vision_first',
  'speech_relay', 'speech_relay_region', 'speech_relay_fallback',
])

/** Stored setting → why neither event carries it. */
export const SETTINGS_NOT_SENT = Object.freeze({
  packProStandDownModeId: LEDGER, proStandDownNotice: LEDGER, calendarFirstNameMigratedFor: TYPED, placeholderNotesCleaned: LEDGER,
  contextDebugLevelBeforeVerbose: LEDGER, ambientChatResetOnUpgrade: LEDGER, openAtLoginDefault: LEDGER, autoAnswerOfferPending: LEDGER,
  autoAnswerAcceptedKeyFingerprint: 'made from a key', autoAnswerTrainingConsent: 'auto_answer_sharing says yes or no',
  notesWindowState: LEDGER, guideSurfaceBefore: LEDGER,
  codexCliPath: TYPED, codexCliModel: IN_AI, codexCliTimeoutMs: IN_AI, codexCliSandboxMode: IN_AI, codexCliServiceTier: IN_AI, codexCliModelReasoningEffort: IN_AI,
  hindsightBaseUrl: TYPED, hindsightApiKey: 'a key', hindsightServerCommand: TYPED, hindsightLlmProvider: TYPED,
  hindsightMemoryEnabled: IN_FLAGS, hindsightMemoryEnabledExplicit: LEDGER,
  localWhisperModel: IN_SPEECH, userDictionary: 'speech_setup says how many words', localWhisperPerChannelEnabled: IN_SPEECH,
  localWhisperModelMic: IN_SPEECH, localWhisperModelSystem: IN_SPEECH, localCohereSharedWorker: IN_SPEECH,
  sttMaxSampleRate: IN_SPEECH, sttMaxChannels: IN_SPEECH, sttAllowDualStream: IN_SPEECH,
  userBio: TYPED, telemetryEnabled: 'off: nothing is sent at all',
  embedding: IN_SEARCH, reranker: IN_SEARCH, customEmbeddingEndpoint: TYPED, customRerankerEndpoint: TYPED, customRerankerModel: TYPED,
  localEmbeddingModelId: IN_SEARCH, embeddingLightweightAcknowledged: LEDGER,
  providerDataScopes: 'data_not_shared says which are off', screenshotDisplay: 'an id of the display',
  seenStartup: LEDGER, seenProfileOnboarding: LEDGER, seenModesOnboarding: LEDGER, permsShown: LEDGER, permissionsCard: LEDGER, firstRunGuide: LEDGER,
  trialExpiryWipedFor: LEDGER, trialCampaignReset: LEDGER,
  liveSessionMemoryRolloutPercent: 'the same for everyone', regionalSttRelayPercent: 'the same for everyone',
  providerPerformanceProfileEnabled: IN_FLAGS, adaptiveStreamIdleEnabled: IN_FLAGS, adaptiveTtftEnabled: IN_FLAGS, providerPerformanceDiagnosticsEnabled: IN_FLAGS,
  providerCalibrationEnabled: IN_FLAGS, capabilityProbeEnabled: IN_FLAGS, adaptiveConnectTimeoutEnabled: IN_FLAGS, adaptiveImageQualityEnabled: IN_FLAGS,
  lastAppVersion: 'app_updated says it',
})

/** The data a user can keep from cloud AIs (Settings: what may be shared). */
export const DATA_SCOPES = Object.freeze(['transcript', 'screenshots', 'reference_files', 'profile_history', 'embeddings', 'post_call_summary', 'code_execution'])

/** One of the two settings events' share of settingsProps. @param {Record<string, unknown>} props @param {'app_settings' | 'meeting_settings'} event */
export function settingsShare(props, event) {
  return Object.fromEntries(Object.entries(props).filter(([field]) => MEETING_FIELDS.includes(field) === (event === 'meeting_settings')))
}

/** Without the fields that have nothing to say. */
function compact(props) {
  const out = {}
  for (const [k, v] of Object.entries(props)) if (v !== undefined && v !== null && !(typeof v === 'number' && !Number.isFinite(v))) out[k] = v
  return out
}

function fits(v, kind) {
  if (kind === 'flag') return typeof v === 'boolean' ? v : undefined
  if (kind === 'number') return typeof v === 'number' && Number.isFinite(v) ? v : undefined
  return kind.includes(v) ? v : undefined
}

/**
 * app_settings and meeting_settings (settingsShare): what is stored and differs from an untouched install. A field
 * that is absent was never changed, so the default of that version applies.
 * @param {(name: string) => unknown} get @param {{ flagsOn?: string[], flagsOff?: string[] }} [flags]
 */
export function settingsProps(get, flags = {}) {
  const read = (name) => { try { return get(name) } catch { return undefined } }
  const out = {}
  for (const [name, [field, kind]] of Object.entries(SETTINGS_SENT)) out[field] = fits(read(name), kind)
  const consent = read('autoAnswerTrainingConsent')
  if (consent && typeof consent === 'object') out.auto_answer_sharing = true
  const scopes = read('providerDataScopes')
  const off = scopes && typeof scopes === 'object' ? DATA_SCOPES.filter((s) => scopes[s] === false) : []
  if (off.length) out.data_not_shared = off
  if (flags.flagsOn?.length) out.flags_on = flags.flagsOn
  if (flags.flagsOff?.length) out.flags_off = flags.flagsOff
  return compact(out)
}

// ── AI ───────────────────────────────────────────────────────────────────────

/** Stored key → the word keys_saved uses for it. Whether one is saved, never the key. */
export const SAVED_KEYS = Object.freeze({
  nativelyApiKey: 'natively', nativelyPackApiKey: 'natively_pack', geminiApiKey: 'gemini', groqApiKey: 'groq', openaiApiKey: 'openai', claudeApiKey: 'claude',
  deepseekApiKey: 'deepseek', nvidiaNimApiKey: 'nvidia_nim', litellmApiKey: 'litellm', ninerouterApiKey: 'ninerouter', openrouterApiKey: 'openrouter',
  fluxionApiKey: 'fluxion', agentrouterApiKey: 'agentrouter', opencodeApiKey: 'opencode', jinaApiKey: 'jina', voyageApiKey: 'voyage', tavilyApiKey: 'tavily',
  customEmbeddingApiKey: 'custom_search', customRerankerApiKey: 'custom_reranker', codexOAuthTokens: 'codex_login', antigravityOAuthTokens: 'antigravity_login',
  groqSttApiKey: 'groq_speech', openAiSttApiKey: 'openai_speech', deepgramApiKey: 'deepgram', elevenLabsApiKey: 'elevenlabs', azureApiKey: 'azure',
  ibmWatsonApiKey: 'ibmwatson', sonioxApiKey: 'soniox', qwenAsrApiKey: 'qwen', googleServiceAccountPath: 'google_speech',
})

const present = (v) => (typeof v === 'string' ? v.trim() !== '' : !!v && typeof v === 'object')

/** Which services have a key or login saved, by our word for each. @param {Record<string, unknown>} credentials */
export function savedKeys(credentials) {
  return Object.entries(SAVED_KEYS).filter(([field]) => present(credentials?.[field])).map(([, word]) => word)
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9 ._:/@+-]{0,99}$/

/** A built-in AI's own model id; 'custom' for one the user runs or a text that is no id. */
export function modelWord(provider, model) {
  if (typeof model !== 'string' || !model) return undefined
  const sent = modelToSend(provider, model)
  return typeof sent === 'string' && MODEL_ID.test(sent) ? sent : 'custom'
}

/**
 * An Ollama model by its library name. A tag is only repeated when every part
 * of it is a size, a precision or a variant word: "qwen2.5:7b-instruct-q4_K_M"
 * goes as it is, "qwen2.5:johns-notes" as "qwen2.5:custom", "johns-model" as "custom".
 */
export const OLLAMA_LIBRARY = Object.freeze(['llama2', 'llama3', 'llama3.1', 'llama3.2', 'llama3.2-vision', 'llama3.3', 'llama4', 'codellama', 'tinyllama', 'gemma', 'gemma2', 'gemma3', 'gemma3n', 'gemma4',
  'qwen', 'qwen2', 'qwen2.5', 'qwen2.5-coder', 'qwen2.5vl', 'qwen3', 'qwen3-coder', 'qwen3-vl', 'qwen3.5', 'qwen3.8', 'qwq', 'mistral', 'mistral-nemo', 'mistral-small', 'mistral-small3.1', 'mistral-small3.2', 'mistral-large', 'mixtral', 'ministral-3', 'magistral', 'devstral', 'codestral',
  'phi3', 'phi3.5', 'phi4', 'phi4-mini', 'phi4-reasoning', 'deepseek-r1', 'deepseek-v3', 'deepseek-coder', 'deepseek-coder-v2', 'gpt-oss', 'granite3.3', 'granite4', 'smollm2', 'llava', 'llava-llama3', 'minicpm-v', 'moondream', 'command-r', 'command-r7b', 'olmo2', 'falcon3', 'glm4', 'cogito', 'nomic-embed-text', 'mxbai-embed-large', 'bge-m3', 'all-minilm', 'embeddinggemma', 'qwen3-embedding', 'snowflake-arctic-embed2'])
const OLLAMA_TAG_PART = /^(latest|instruct|text|chat|base|it|qat|vision|coder|thinking|cloud|mini|small|medium|large|e?\d+(\.\d+)?[bm]|\d+x\d+b|a\d+b|v\d+(\.\d+)?|q\d(_(k|k_[sml]|\d))?|iq\d(_\w{1,3})?|fp16|f16|bf16|int[48]|mlx)$/i

export function ollamaModelWord(name) {
  if (typeof name !== 'string' || !name) return undefined
  const [base, tag, ...rest] = name.split(':')
  if (rest.length || !OLLAMA_LIBRARY.includes(base)) return 'custom'
  if (tag === undefined) return base
  return tag.split('-').every((part) => OLLAMA_TAG_PART.test(part)) ? name : `${base}:custom`
}

/**
 * The setup of the Ollama model in use: sizes and precision, never another name.
 * `row` is its /api/tags row. `running`, its /api/ps row, is there only while it
 * is loaded: what it takes with its context, and how much of that the graphics
 * card holds (the rest runs on the processor, many times slower).
 */
export function ollamaDetails(row, running, here = true) {
  const word = (v, re) => (typeof v === 'string' && re.test(v) ? v : undefined)
  const size = (v) => (here && Number.isFinite(v) && v > 0 ? Math.round(v / 1048576) : undefined)
  return compact({
    ollama_elsewhere: here ? undefined : true,
    ollama_size_mb: size(row?.size),
    ollama_loaded_mb: size(running?.size),
    ollama_gpu_pct: running?.size > 0 && running.size_vram >= 0 ? Math.round(Math.min(1, running.size_vram / running.size) * 100) : undefined,
    ollama_context_tokens: Number.isInteger(running?.context_length) && running.context_length > 0 ? running.context_length : undefined,
    ollama_params: word(row?.details?.parameter_size, /^\d{1,6}(\.\d{1,3})?[KMBT]$/i),
    ollama_precision: word(row?.details?.quantization_level, /^[A-Z0-9_]{2,16}$/i),
  })
}

const count = (v) => (Array.isArray(v) ? v.length : 0)
const LANGUAGE = /^[A-Za-z][A-Za-z -]{0,31}(\([A-Za-z ]{1,24}\))?$/
const languageWord = (v) => (typeof v === 'string' && v ? (LANGUAGE.test(v) ? v : 'other') : undefined)

/**
 * ai_setup. `credentials` is read for what is saved and never copied.
 * @param {{ provider?: string, model?: string, fastProvider?: string, fastModel?: string, credentials?: Record<string, any>, settings?: (name: string) => unknown, ollama?: unknown, ollamaRunning?: unknown, ollamaHere?: boolean }} input
 */
export function aiProps({ provider, model, fastProvider, fastModel, credentials = {}, settings = () => undefined, ollama, ollamaRunning, ollamaHere }) {
  const say = (p, m) => (p === 'ollama' ? ollamaModelWord(m) : modelWord(p, m))
  const off = (credentials.disabledProviders || []).filter((p) => typeof p === 'string').map((p) => (userRunAi(p) === 'unknown' ? 'custom' : p))
  const codexInUse = settings('codexCliEnabled') === true || provider === 'codex-cli'
  const effort = settings('codexCliModelReasoningEffort')
  const tier = settings('codexCliServiceTier')
  return compact({
    provider: provider ? (userRunAi(provider) === 'unknown' ? 'custom' : provider) : 'none',
    model: say(provider, model),
    fast_provider: fastProvider ? (userRunAi(fastProvider) === 'unknown' ? 'custom' : fastProvider) : undefined,
    fast_model: say(fastProvider, fastModel),
    keys_saved: savedKeys(credentials),
    providers_off: off.length ? [...new Set(off)] : undefined,
    own_endpoints: count(credentials.customProviders) + count(credentials.curlProviders) || undefined,
    litellm_max_output: credentials.litellmMaxTokens,
    ninerouter_max_output: credentials.ninerouterMaxTokens,
    fluxion_protocol: ['openai', 'anthropic'].includes(credentials.fluxionProtocol) ? credentials.fluxionProtocol : undefined,
    codex_model: codexInUse ? modelWord('codex', settings('codexCliModel')) : undefined,
    codex_effort: codexInUse && ['none', 'low', 'medium', 'high', 'xhigh'].includes(effort) ? effort : undefined,
    codex_tier: codexInUse && ['default', 'fast', 'flex'].includes(tier) ? tier : undefined,
    codex_timeout_sec: codexInUse && Number.isFinite(settings('codexCliTimeoutMs')) ? Math.round(settings('codexCliTimeoutMs') / 1000) : undefined,
    answer_language: languageWord(credentials.aiResponseLanguage),
    ...(provider === 'ollama' ? ollamaDetails(ollama, ollamaRunning, ollamaHere) : {}),
  })
}

// ── Speech and search ────────────────────────────────────────────────────────

/** A catalogue id, or 'custom'. */
const inCatalogue = (id, ids) => (typeof id === 'string' && id ? (ids.includes(id) ? id : 'custom') : undefined)
/** "id:MB" for each installed model, the largest first. */
const installedList = (models) => (models || []).slice().sort((a, b) => (b.sizeMb || 0) - (a.sizeMb || 0)).map((m) => `${m.id}:${Math.round(m.sizeMb || 0)}`)

/**
 * @param {{ provider: string, model?: string, language?: string, settings?: (name: string) => unknown, catalogueIds?: string[],
 *   sizes?: Record<string, number>, installed?: Array<{ id: string, sizeMb?: number }>, precision?: string, sharedByDefault?: readonly string[], sharedAlways?: readonly string[] }} input `sizes`: MB by catalogue id; `provider` as speechProviderToSend gives it;
 *   `sharedByDefault`: the models both channels share one copy of while nobody chose; `sharedAlways`: those that share whatever was chosen
 */
export function speechProps({ provider, model, language, settings = () => undefined, catalogueIds = [], sizes = {}, installed = [], precision, sharedByDefault = [], sharedAlways = [] }) {
  const local = provider === 'local-whisper'
  const perChannel = settings('localWhisperPerChannelEnabled') === true
  const words = settings('userDictionary')
  const models = (perChannel ? ['localWhisperModelMic', 'localWhisperModelSystem'] : ['localWhisperModel']).map((s) => settings(s))
  const picked = models.map((id) => sizes[id]).filter(Number.isFinite)
  const chosen = settings('localCohereSharedWorker')
  const oneModel = new Set(models).size === 1
  const oneCopy = oneModel && sharedByDefault.includes(models[0])
  const always = oneModel && sharedAlways.includes(models[0])
  return compact({
    provider,
    model: local ? inCatalogue(settings('localWhisperModel'), catalogueIds) : modelWord(provider, model),
    model_mic: local && perChannel ? inCatalogue(settings('localWhisperModelMic'), catalogueIds) : undefined,
    model_system: local && perChannel ? inCatalogue(settings('localWhisperModelSystem'), catalogueIds) : undefined,
    per_channel: local ? perChannel : undefined,
    shared_copy: local && always ? true : local && typeof chosen === 'boolean' ? chosen : (local && oneCopy) || undefined,
    size_mb: local && picked.length ? picked.reduce((a, b) => a + b, 0) : undefined,
    precision: local ? precision : undefined,
    language: languageWord(language),
    installed_models: installedList(installed.filter((m) => catalogueIds.includes(m.id))),
    dictionary_words: count(words) || undefined,
    max_sample_rate: settings('sttMaxSampleRate'),
    max_channels: settings('sttMaxChannels'),
    dual_stream: settings('sttAllowDualStream'),
  })
}

/** Kinds of file worth telling apart; any other extension is 'other'. */
const FILE_KINDS = ['pdf', 'docx', 'doc', 'txt', 'md', 'csv', 'xlsx', 'xls', 'pptx', 'html', 'json', 'rtf']

/** "csv:2,pdf:1" from file names: the extension only. */
export function fileKinds(names) {
  const n = new Map()
  for (const name of names || []) {
    const ext = /\.([A-Za-z0-9]{1,8})$/.exec(String(name))?.[1]?.toLowerCase()
    const kind = ext && FILE_KINDS.includes(ext) ? ext : 'other'
    n.set(kind, (n.get(kind) || 0) + 1)
  }
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, c]) => `${k}:${c}`)
}

/**
 * @param {{ settings?: (name: string) => unknown, active?: { provider?: string, model?: string, dimensions?: number }, embedCatalogue?: any[], rerankCatalogue?: any[],
 *   installed?: Array<{ id: string, sizeMb?: number }>, library?: { files?: number, totalBytes?: number, largestBytes?: number, names?: string[], modes?: number, ownModes?: number } }} input
 */
export function searchProps({ settings = () => undefined, active, embedCatalogue = [], rerankCatalogue = [], installed = [], library = {} }) {
  const embedding = settings('embedding') || {}
  const reranker = settings('reranker') || {}
  const provider = active?.provider || embedding.provider
  const local = provider === 'local'
  const entry = local ? embedCatalogue.find((m) => m.id === active?.model || m.repo === active?.model || m.modelId === active?.model) : undefined
  const rerankProvider = typeof reranker.provider === 'string' ? reranker.provider : 'local'
  const rerankModel = { openrouter: reranker.openrouterModel, jina: reranker.jinaModel, voyage: reranker.voyageModel, natively: reranker.nativelyModel }[rerankProvider]
  const mb = (bytes) => (Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes / 1048576) : undefined)
  return compact({
    embed_choice: embedding.mode === 'manual' ? 'manual' : 'auto',
    embed_provider: provider,
    embed_model: local ? (entry ? entry.id : active?.model ? 'custom' : undefined) : provider === 'ollama' ? ollamaModelWord(active?.model) : modelWord(provider, active?.model),
    embed_dimensions: active?.dimensions,
    embed_runtime: entry?.runtime,
    embed_size_mb: mb(entry?.bytes),
    embed_max_input: entry ? entry.maxInputTokens ?? entry.contextLength : undefined,
    embed_batch: entry?.maxBatchSize,
    rerank_provider: rerankProvider,
    rerank_model: rerankProvider === 'local' ? inCatalogue(reranker.localModelId, rerankCatalogue.map((m) => m.id)) ?? 'built_in' : modelWord(rerankProvider, rerankModel),
    rerank_candidates: reranker.candidateCount,
    installed_models: installedList(installed),
    files: library.files,
    files_kb: Number.isFinite(library.totalBytes) ? Math.round(library.totalBytes / 1024) : undefined,
    largest_file_kb: Number.isFinite(library.largestBytes) ? Math.round(library.largestBytes / 1024) : undefined,
    file_kinds: library.names?.length ? fileKinds(library.names) : undefined,
    modes: library.modes,
    own_modes: library.ownModes,
  })
}

// ── The computer ─────────────────────────────────────────────────────────────

const GPU_MAKERS = new Map([[0x10de, 'nvidia'], [0x1002, 'amd'], [0x1022, 'amd'], [0x8086, 'intel'], [0x106b, 'apple'], [0x5143, 'qualcomm'], [0x4d4f4351, 'qualcomm'], [0x1414, 'microsoft'], [0x15ad, 'vmware'], [0x1ab8, 'parallels'], [0x80ee, 'virtualbox']])

/** "nvidia:2684": the maker and its device number, the one in use first. */
export function gpuList(devices) {
  return (Array.isArray(devices) ? devices : []).slice().sort((a, b) => Number(!!b?.active) - Number(!!a?.active)).slice(0, 4)
    .map((d) => `${GPU_MAKERS.get(d?.vendorId) || 'other'}:${Number(d?.deviceId || 0).toString(16)}`)
}

const GB = 1073741824
const gb = (bytes) => (Number.isFinite(bytes) && bytes >= 0 ? Math.round((bytes / GB) * 10) / 10 : undefined)

/**
 * @param {{ memory?: { ram_free_gb?: number, pagefile_free_gb?: number }, gpu?: any, gpuStatus?: any, gpuOff?: boolean, displays?: any[],
 *   onBattery?: boolean, translated?: boolean, diskFree?: number, electron?: string, locale?: string, install?: string }} d
 */
export function deviceProps(d) {
  const displays = Array.isArray(d.displays) ? d.displays : []
  return compact({
    ...d.memory,
    disk_free_gb: gb(d.diskFree),
    machine: hardwareName([d.gpu?.machineModelName, d.gpu?.machineModelVersion].filter(Boolean).join(' ')),
    gpus: gpuList(d.gpu?.gpuDevice),
    gpu_drawing: typeof d.gpuStatus?.gpu_compositing === 'string' ? /^enabled/.test(d.gpuStatus.gpu_compositing) : undefined,
    gpu_turned_off: d.gpuOff === true ? true : undefined,
    displays: displays.length || undefined,
    display_sizes: displays.length ? displays.slice(0, 6).map((s) => `${s?.size?.width}x${s?.size?.height}@${s?.scaleFactor}`) : undefined,
    on_battery: d.onBattery,
    translated: d.translated === true ? true : undefined,
    electron: d.electron,
    system_language: typeof d.locale === 'string' ? /^[A-Za-z]{2,3}/.exec(d.locale)?.[0]?.toLowerCase() : undefined,
    installed_in: d.install,
  })
}

/**
 * Where the app runs from: an app on a disk image or moved aside by macOS cannot update itself.
 * @param {string} exePath @param {NodeJS.Platform} platform
 */
export function installPlace(exePath, platform) {
  const p = String(exePath || '')
  switch (platform) {
    case 'darwin':
      if (p.includes('/AppTranslocation/')) return 'moved_aside'
      if (p.startsWith('/Volumes/')) return 'disk_image_or_volume'
      if (p.startsWith('/Applications/')) return 'applications'
      return /^\/Users\/[^/]+\/Applications\//.test(p) ? 'user_applications' : 'other'
    case 'win32':
      if (/\\AppData\\Local\\Programs\\/i.test(p)) return 'user_programs'
      return /^[a-z]:\\Program Files( \(x86\))?\\/i.test(p) ? 'program_files' : 'other'
    default:
      return 'other'
  }
}

// ── When to send ─────────────────────────────────────────────────────────────

export const SETUP_EVENTS = Object.freeze(['device_info', 'app_settings', 'meeting_settings', 'ai_setup', 'speech_setup', 'search_setup'])
/** Changes of one kind told in one launch; the settings of a tester who clicks everything are not worth more. */
export const MAX_CHANGES = 25

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
/** The fields that differ, whichever side has them. */
export function changedFields(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !same(before[k], after[k])).sort()
}

/** Fields that move by themselves: never a reason to send again. */
const DRIFT = new Set(['ram_free_gb', 'pagefile_free_gb', 'disk_free_gb', 'on_battery', 'files_kb'])

/**
 * Sends each kind once (`when: 'launch'`), then only when something in it
 * changed (`when: 'changed'`, with the names of the changed fields).
 * @param {{ emit: (name: string, props: Record<string, unknown>) => void }} deps
 */
export function createSetupReporter({ emit }) {
  const last = new Map()
  const told = new Map()
  return {
    /** @returns {boolean} whether it was sent */
    tell(name, props) {
      try {
        if (!SETUP_EVENTS.includes(name) || !props) return false
        const before = last.get(name)
        if (!before) {
          last.set(name, props)
          emit(name, { ...props, when: 'launch' })
          return true
        }
        const changed = changedFields(before, props).filter((k) => !DRIFT.has(k))
        if (!changed.length) return false
        last.set(name, props)
        const n = (told.get(name) || 0) + 1
        told.set(name, n)
        if (n > MAX_CHANGES) return false
        emit(name, { ...props, when: 'changed', changed: changed.slice(0, 20) })
        return true
      } catch { return false }
    },
    /** Usage statistics came back on: everything counts as new again. */
    reset() { last.clear(); told.clear() },
  }
}
