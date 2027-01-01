import type { AssistCatchUp, AssistDailyBrief, AssistEvent, AssistLiveRecap, AssistMeetingBrief, AssistSender, LiveHelperAction } from './assist'
// Phase 3 — DynamicActionPayload mirrors electron/services/dynamic-actions/DynamicAction.ts.
// Kept as a structural interface (not a class import) to preserve the strict main↔renderer
// type boundary — the renderer never imports from electron/* directly.
/** A server notice as the renderer receives it (electron/services/notices/NoticeService.ts): no envelope, pictures as data: URLs. */
export interface RendererNotice {
  campaignId: string
  /** changes with every signed version of the campaign (an edit keeps the campaign id) */
  version: string
  payload: import('../lib/notices/noticeSchema.mjs').NoticePayload
  /** image id → data:image/(png|jpeg|webp);base64,... */
  images: Record<string, string>
}

/** Mirrors DeciderInstallState (electron/premium/autoAnswer.ts, AutoAnswerModelInstall). */
export type AutoAnswerModelInstall =
  | { state: 'unsupported' }
  | { state: 'not_entitled' }
  | { state: 'available'; variant: string; bytes: number }
  | { state: 'downloading'; variant: string; received: number; total: number }
  | { state: 'installed'; variant: string; version: string; dir: string }
  | { state: 'error'; variant: string; error: string; retryable: boolean; retryAt?: number };

/** Mirrors SavingsSummary (electron/premium/autoAnswer.ts, AutoAnswerModelSavings). */
export interface AutoAnswerModelSavings {
  installedAt: string | null;
  before: { days: number; judgeCalls: number; tokens: number; usd: number };
  after: { days: number; moments: number; local: number; judged: number; tokensSaved: number; usdSaved: number; tokensSpent: number; usdSpent: number } | null;
  projection: { localShare: number; judgeCallsSaved: number; tokensSaved: number; usdSaved: number } | null;
  reference: { model: string; inPerM: number; outPerM: number; outTokensPerCall: number; charsPerToken: number };
}

export interface DynamicActionEvidenceRef {
  source: 'transcript' | 'screen' | 'reference' | 'meeting_history' | 'browser_dom'
  text: string
  timestamp?: number
  speaker?: string
  fileId?: string
  chunkId?: string
}

export interface DynamicActionPayload {
  id: string
  sessionId: string
  modeId: string
  modeTemplateType: string
  type: string
  label: string
  description?: string
  confidence: number
  priority: number
  evidenceRefs: DynamicActionEvidenceRef[]
  status: 'candidate' | 'shown' | 'accepted' | 'dismissed' | 'completed' | 'expired'
  createdAt: number
  expiresAt?: number
  promptInstruction: string
  answerStyle?: {
    maxWords: number
    format: 'bullets' | 'short_script' | 'code' | 'checklist' | 'summary'
    tone: string
  }
}

export type DirectAssistSource = 'typed' | 'stt' | 'screenshot'

export interface DirectAssistRequest {
  requestId: string
  source: DirectAssistSource
  currentRequest: string
  skillId?: string
  manualContext?: string
  referenceContext?: string
  pageContext?: { dom?: string; ocr?: string; url?: string; title?: string } | null
  history?: Array<{
    role: 'user' | 'assistant'
    content: string
    /** Screenshots that turn was sent with, so a follow-up question can still
     *  see them. Main re-validates each path and silently skips any the
     *  screenshot queue has unlinked. */
    imagePaths?: string[]
  }>
  transcript?: string
  imagePaths?: string[]
  requestedLanguage?: string
  requestedFormat?: string
  maxContextChars?: number
}

export interface DirectAssistError {
  code: string
  message: string
  retryable: boolean
  /** HTTP status of the failure, when the provider gave one. */
  status?: number
  /** The provider's own explanation: one line, keys removed, capped in main. */
  detail?: string
  /** The provider was never reached (offline, connection refused). */
  unreachable?: boolean
  /** Every provider tried, when more than one was and none answered. */
  attempts?: Array<{
    provider: string
    model: string
    reason: string
    status?: number
    detail?: string
    unreachable?: boolean
    waitedMs: number
  }>
}

export type DirectAssistEvent =
  | { type: 'start'; requestId: string; provider: string; model: string; trimmedFields: string[]; shortenedFields: string[] }
  | { type: 'delta'; requestId: string; sequence: number; text: string }
  | {
      type: 'provider_switch'
      requestId: string
      /** SNAPSHOT of the delta counter, never a slot of its own — always 0. */
      sequence: number
      from: { provider: string; model: string }
      to: { provider: string; model: string }
      reason: string
      status?: number
      detail?: string
      /** How long `from` was given, retries included. */
      waitedMs: number
      unreachable?: boolean
    }
  | { type: 'done'; requestId: string; sequence: number; provider: string; model: string; fullText?: string }
  | { type: 'error'; requestId: string; sequence: number; partial: boolean; error: DirectAssistError }
  | { type: 'cancel'; requestId: string; sequence: number }

/** Mirrors electron/llm/visionResolver.ts VisionModelState (the renderer never imports from electron/*). */
export interface VisionModelState {
  /** The user's own answer; `auto` leaves it to Natively. */
  setting: 'auto' | 'on' | 'off'
  /** The answer in force, the setting included, and where it came from. */
  reads: 'yes' | 'no' | 'unknown'
  source: 'override' | 'route' | 'provider' | 'test' | 'names' | null
  /** What Natively itself can tell. */
  auto: { reads: 'yes' | 'no' | 'unknown'; source: 'override' | 'route' | 'provider' | 'test' | 'names' | null; testedAt?: number }
  provider: string
  /** A one-time image test of this model is running now. */
  checking: boolean
  /** The one-time test may ask this model now. */
  testable: boolean
  /** Only on the answer to "Test again": the test ran and could not finish. */
  inconclusive?: boolean
}

/** GitHub repositories the user added for interview briefs (#781). Mirrors RepoBriefView in electron/services/repoBrief. */
export interface RepoBriefView {
  key: string;
  owner: string;
  repo: string;
  url: string;
  projectName?: string;
  status: 'queued' | 'building' | 'ready' | 'failed' | 'waiting';
  stage?: string | null;
  error?: { code: string; message: string; retryAt?: number } | null;
  sha?: string;
  tier?: 'small' | 'medium' | 'huge';
  generatedAt?: string;
  functionCount?: number;
}

export interface RepoBriefsState {
  repos: RepoBriefView[];
  suggestions: Array<{ owner: string; repo: string; url: string; projectName?: string }>;
  max: number;
}

export interface ElectronAPI {
  updateContentDimensions: (dimensions: {
    width: number
    height: number
  }) => Promise<void>
  // X-anchored overlay resize. Resolves with the size the main process
  // ACTUALLY applied after its floor(workArea * 0.9) clamp — the renderer
  // adopts that value so its panel width, toggle anchor and hover-gate margin
  // never drift from the real window. Optional: older preloads lack it.
  updateContentDimensionsCentered?: (dimensions: {
    width: number
    height: number
  }) => Promise<{ width: number; height: number } | undefined>
  // Overlay aux windows (pill / resize toggle) coordination
  sendOverlayUiState?: (state: Record<string, unknown>) => Promise<void>
  onOverlayUiState?: (
    callback: (state: Record<string, unknown>) => void
  ) => () => void
  getOverlayUiState?: () => Promise<Record<string, unknown> | null>
  sendOverlayUiAction?: (action: { type: string }) => Promise<void>
  // Managed group drag (macOS + Windows): the pill moves the whole group.
  sendOverlayGroupDrag?: (delta: {
    dx?: number
    dy?: number
    phase?: 'start' | 'move' | 'end'
  }) => Promise<void>
  isOverlayGroupDragManaged?: () => Promise<boolean>
  onOverlayUiAction?: (callback: (action: { type: string }) => void) => () => void
  sendOverlayToggleAnchor?: (payload: { panelRight: number; panelLeft?: number }) => Promise<void>
  overlayResizeEnvelope?: (
    payload:
      | { phase: 'begin'; drag?: { direction: string; startWidth: number; startHeight: number; minWidth: number; minHeight: number; panelLeft: number } }
      | { phase: 'end'; final?: { width: number; height: number } },
  ) => Promise<{ width: number; height: number } | undefined>
  setOverlayHoverInteractive?: (interactive: boolean, source?: 'probe', idleMs?: number) => Promise<void>
  onOverlayHoverReset?: (callback: () => void) => () => void
  onOverlayHoverProbe?: (callback: (point: { x: number; y: number }) => void) => () => void
  dismissOverlayPopovers?: (opts?: { settings?: boolean; model?: boolean }) => Promise<void>
  onToggleExpand: (callback: () => void) => () => void
  /**
   * #630: 'shown-after-mirror', the screen stopped mirroring and Natively,
   * hidden during it, is back; 'shown-while-mirrored', the user showed it on a
   * mirrored screen.
   */
  onMirrorNotice?: (callback: (kind: 'shown-after-mirror' | 'shown-while-mirrored') => void) => () => void
  getRecognitionLanguages: () => Promise<Record<string, any>>
  // Local Whisper model info — used by SettingsOverlay to restrict the
  // Language / Accent selects to what the active local model accepts
  // (models[] entries carry a `languageSupport` from modelLanguageSupport.ts).
  // The model panel itself goes through its own `(window as any).electronAPI`
  // cast, so only the two read APIs SettingsOverlay calls are declared here.
  localWhisperGetModels?: () => Promise<{ models: any[]; activeModelId: string }>
  /** People sharing the microphone: diarize the mic channel and split its voices at save. */
  /** "About you" (Profile Intelligence › Cue Cards, Pro): a few lines the meeting notes prompt reads as the user's own bio. */
  userBioGet?: () => Promise<{ bio: string }>
  userBioSet?: (bio: string) => Promise<{ success: boolean; bio?: string; error?: string }>
  /** The notes window's "Shorten": the tightened line, or null when it must not replace the original. */
  liveNotesShortenLine?: (line: string) => Promise<{ text: string | null }>
  /** The notes window's "Attach image": picks a picture, keeps it with the meeting, describes it for the notes. */
  liveNotesAttachImage?: () => Promise<{ count: number; message?: string }>
  /** Follow the meeting app's microphone (capture from the device Zoom/Teams/the browser uses). */
  followMicDeviceGet?: () => Promise<{ enabled: boolean }>
  followMicDeviceSet?: (enabled: boolean) => Promise<{ success: boolean; error?: string }>
  roomSpeakersGet?: () => Promise<{ enabled: boolean }>
  roomSpeakersSet?: (enabled: boolean) => Promise<{ success: boolean; error?: string }>
  localWhisperGetChannelConfig?: () => Promise<{
    enabled: boolean
    micModelId: string
    systemModelId: string
    globalModelId: string
    /** Cohere Transcribe: one loaded copy of the model for both channels; null while nobody chose. */
    cohereShared?: boolean | null
    /** The models that share one copy while `cohereShared` is null. */
    cohereSharedByDefault?: string[]
    /** The environment variable decides `cohereShared`; the switch cannot change it. */
    cohereSharedForced?: boolean
  }>
  getScreenshots: () => Promise<Array<{ path: string; preview: string }>>
  deleteScreenshot: (
    path: string
  ) => Promise<{ success: boolean; error?: string }>
  onScreenshotTaken: (
    callback: (data: { path: string; preview: string }) => void
  ) => () => void
  onScreenshotAttached: (
    /**
     * `formulaCapture`: a page capture's formula images (#645), which replace an earlier capture's.
     * `quiet`: the phone asked for or sent it, so the overlay lists it without showing itself.
     */
    callback: (data: { path: string; preview: string; formulaCapture?: string; quiet?: boolean }) => void
  ) => () => void
  onCaptureAndProcess: (
    callback: (data: { path: string; preview: string }) => void
  ) => () => void
  onSolutionsReady: (callback: (solutions: string) => void) => () => void
  onResetView: (callback: () => void) => () => void
  onSolutionStart: (callback: () => void) => () => void
  onDebugStart: (callback: () => void) => () => void
  onDebugSuccess: (callback: (data: any) => void) => () => void
  onSolutionError: (callback: (error: string) => void) => () => void
  onProcessingNoScreenshots: (callback: () => void) => () => void
  onProblemExtracted: (callback: (data: any) => void) => () => void
  onSolutionSuccess: (callback: (data: any) => void) => () => void
  onUnauthorized: (callback: () => void) => () => void
  onDebugError: (callback: (error: string) => void) => () => void
  takeScreenshot: () => Promise<{ path: string; preview: string }>
  takeSelectiveScreenshot: () => Promise<{ path: string; preview: string; cancelled?: boolean }>
  takeActiveWindowScreenshot: () => Promise<{ path: string; preview: string } | { error: string }>
  /** Paste a clipboard image into the overlay tray (issue #351). */
  attachClipboardImage: () => Promise<{ empty?: true; success?: true; path?: string; error?: string }>
  /** Drag-drop a local image file into the overlay tray (issue #351). */
  attachLocalImage: (file: File) => Promise<{ success?: boolean; path?: string; error?: string }>
  moveWindowLeft: () => Promise<void>
  moveWindowRight: () => Promise<void>
  moveWindowUp: () => Promise<void>
  moveWindowDown: () => Promise<void>
  windowMinimize: () => Promise<void>
  windowMaximize: () => Promise<void>
  windowClose: () => Promise<void>
  getQuitWhenClosingWithoutTray: () => Promise<boolean>
  setQuitWhenClosingWithoutTray: (enabled: boolean) => Promise<boolean>
  windowIsMaximized: () => Promise<boolean>

  analyzeImageFile: (path: string) => Promise<void>
  quitApp: () => Promise<void>
  restartApp: () => Promise<void>
  toggleWindow: () => Promise<void>
  showWindow: (inactive?: boolean) => Promise<void>
  hideWindow: () => Promise<void>
  showOverlay: () => Promise<void>
  /** The user is about to ask: compile the answer path now, once per process. */
  prepareFirstAnswer: () => Promise<void>
  hideOverlay: () => Promise<void>
  getMeetingActive: () => Promise<boolean>
  onMeetingStateChanged: (callback: (data: { isActive: boolean }) => void) => () => void
  onWindowMaximizedChanged: (callback: (isMaximized: boolean) => void) => () => void
  onEnsureExpanded: (callback: () => void) => () => void
  openExternal: (url: string, opts?: { surface?: string }) => Promise<{ ok: boolean }>
  /** Two-letter country of this computer's internet address, or null. Only for the WeChat Pay plans (src/lib/ipCountry.mjs). */
  getIpCountry?: () => Promise<string | null>
  /** Where this computer is right now, and the countries the checkout does not accept; null when it cannot be told. */
  getCheckoutGeo?: () => Promise<{ country: string | null; noCheckout: string[] | null } | null>
  /** Which kinds of Natively key are saved here (a plan's, a pack's). Never the keys. */
  getSavedKeyKinds?: () => Promise<import('./savedKeyKinds').SavedKeyKinds>
  /** A checkout link just opened in the browser. Sent to the launcher only. */
  onCheckoutOpened?: (callback: (checkout: import('./openedCheckout').OpenedCheckout) => void) => () => void
  // Genie snapshots (electron/genieSnapshots.ts): pictures of popup cards the genie warps.
  genieSnapshotCapture?: (rect: { x: number; y: number; width: number; height: number }) => Promise<{ png: Uint8Array; width: number; height: number } | null>
  genieSnapshotSave?: (key: string, png: Uint8Array) => Promise<boolean>
  genieSnapshotLoad?: (key: string) => Promise<Uint8Array | null>
  genieSnapshotList?: () => Promise<string[]>
  genieSnapshotClear?: (prefix?: string) => Promise<boolean>
  // UX2: in-app TCC repair. macOS only; returns { ok, bundleId, results, message, promptRelaunch }.
  repairTccPermissions: () => Promise<{
    ok: boolean
    bundleId?: string
    results?: Array<{ service: string; ok: boolean; output: string }>
    promptRelaunch?: boolean
    error?: string
    message: string
  }>
  setUndetectable: (state: boolean) => Promise<{ success: boolean; error?: string }>
  getUndetectable: () => Promise<boolean>
  setOverlayMousePassthrough: (enabled: boolean) => Promise<{ success: boolean; enabled: boolean }>
  toggleOverlayMousePassthrough: () => Promise<{ success: boolean; enabled: boolean }>
  getOverlayMousePassthrough: () => Promise<boolean>
  onOverlayMousePassthroughChanged: (callback: (enabled: boolean) => void) => () => void
  setDisguise: (mode: 'terminal' | 'settings' | 'activity' | 'none') => Promise<{ success: boolean; error?: string }>
  getDisguise: () => Promise<'none' | 'terminal' | 'settings' | 'activity'>
  onDisguiseChanged: (callback: (mode: 'terminal' | 'settings' | 'activity' | 'none') => void) => () => void
  setOpenAtLogin: (open: boolean) => Promise<{ success: boolean; error?: string }>
  getOpenAtLogin: () => Promise<boolean>
  onSettingsVisibilityChange: (callback: (isVisible: boolean) => void) => () => void
  toggleSettingsWindow: (coords?: { x: number; y: number }) => Promise<void>
  closeSettingsWindow: () => Promise<void>
  closeAdvancedSettings: () => Promise<void>
  openSettingsTab: (tab: string) => Promise<void>
  onOpenSettingsTab: (callback: (tab: string) => void) => () => void

  // LLM Model Management
  getCurrentLlmConfig: () => Promise<{ provider: "ollama" | "gemini" | "custom" | "codex-cli" | "antigravity"; /** @deprecated use `modelId` for selection, `displayName` for UI */ model: string; modelId: string; displayName: string; isOllama: boolean }>
  getAvailableOllamaModels: () => Promise<string[]>
  /** Whether a denied data scope would actually be handled on-device. */
  getLocalFallbackStatus: () => Promise<{ text: boolean; vision: boolean }>
  getProviderStatuses: () => Promise<any[]>
  getProviderStatus: (id: string) => Promise<any | null>
  onProviderStatusChanged: (callback: (status: any) => void) => () => void
  // Returns the latest local-fallback preflight result, or `null` if the
  // preflight has not yet run. The preflight is scheduled ~1.5s after the
  // main window is created. Call `runLocalFallbackPreflight()` to force a
  // fresh run.
  getLocalFallbackPreflight: () => Promise<any | null>
  runLocalFallbackPreflight: () => Promise<any>
  switchToOllama: (model?: string, url?: string) => Promise<{ success: boolean; error?: string }>
  switchToGemini: (apiKey?: string, modelId?: string) => Promise<{ success: boolean; error?: string }>
  testLlmConnection: (provider: 'gemini' | 'groq' | 'openai' | 'claude' | 'deepseek' | 'nvidia_nim' | 'openrouter' | 'fluxion' | 'agentrouter' | 'opencode', apiKey?: string) => Promise<{ success: boolean; error?: string }>
  selectServiceAccount: () => Promise<{ success: boolean; path?: string; cancelled?: boolean; error?: string }>

  // API Key Management
  setGeminiApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setGroqApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setOpenaiApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setClaudeApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setDeepseekApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setNvidiaNimApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string; sttProviderCleared?: boolean }>
  /** `retrievalDeactivated` is true when CLEARING the key also switched an OpenRouter embedding/reranker off. */
  setOpenrouterApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string; retrievalDeactivated?: boolean }>
  setFluxionConfig: (config: { apiKey?: string; protocol?: 'openai' | 'anthropic' }) => Promise<{ success: boolean; error?: string; message?: string; protocol?: 'openai' | 'anthropic'; protocolDetected?: boolean }>
  setAgentRouterApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string; message?: string }>
  setLitellmConfig: (config: { apiKey: string; baseURL: string; maxTokens?: number }) => Promise<{ success: boolean; error?: string }>
  setNinerouterConfig: (config: { apiKey: string; baseURL: string; maxTokens?: number; thinking?: string }) => Promise<{ success: boolean; error?: string }>
  getAvailableNinerouterModels: () => Promise<string[]>
  refreshNinerouterModels: () => Promise<string[]>
  /** POSTs an unroutable model id: 401 means the key is wrong, anything else means it was accepted. */
  testNinerouterConnection: (config?: { apiKey?: string; baseURL?: string }) => Promise<{ ok: boolean; reason?: 'auth' | 'unreachable' | 'unconfigured'; error?: string; status?: number }>
  setOpencodeApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string; message?: string; models?: string[]; freeSkipped?: number; catalogueError?: string }>
  getAvailableOpencodeModels: () => Promise<string[]>
  getAvailableLiteLLMModels: () => Promise<string[]>
  refreshLiteLLMModels: () => Promise<string[]>
  getCloudFetchedModels: () => Promise<{ models: Record<string, { id: string; label: string }[]>; fetchedAt: Record<string, number> }>
  getDisabledProviders: () => Promise<string[]>
  setDisabledProviders: (providers: string[]) => Promise<{ success: boolean; error?: string }>
  setCloudEnabledModels: (provider: string, models: string[]) => Promise<{ success: boolean; error?: string }>
  setNativelyApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string; proPending?: boolean; proError?: string; storedAs?: 'pack' }>
  setNvidiaNimSttModel: (model: string) => Promise<{ success: boolean; error?: string }>
  setSttModel: (provider: 'deepgram' | 'openai', model: string) => Promise<{ success: boolean; error?: string }>
  // ── In-app review / testimonial prompt ─────────────────────────────────
  reviewGetPromptState: () => Promise<{
    ok: boolean;
    local?: {
      has_reviewed: boolean;
      dismissed_count: number;
      dont_show_again: boolean;
      last_prompted_at: string | null;
      last_dismissed_at: string | null;
      next_eligible_at: string | null;
      session_count: number;
      total_usage_ms: number;
    };
    backend?: { ok: boolean; state?: any; eligible?: boolean; reason?: string } | null;
    eligible?: { eligible: boolean; reason: string };
    error?: string;
  }>
  reviewFlushSession: () => Promise<{ ok: boolean; totals?: { session_count: number; total_usage_ms: number; usage_ms: number; counted: boolean }; error?: string }>
  reviewMarkShown: () => Promise<{ ok: boolean; error?: string }>
  reviewDismissLater: () => Promise<{ ok: boolean; error?: string }>
  reviewDismissForever: () => Promise<{ ok: boolean; error?: string }>
  reviewGetIdentityKind: () => Promise<'key' | 'licence' | 'none' | null>
  reviewSubmit: (payload: { rating: number; review_text: string | null; contactEmail?: string }) => Promise<{ ok: boolean; id?: string; error?: string; status?: number }>
  reviewUpdateTestimonial: (payload: {
    review_id: string;
    name: string | null;
    role: string | null;
    company: string | null;
    can_use_publicly: boolean;
    display_name_publicly: boolean;
  }) => Promise<{ ok: boolean; error?: string; status?: number }>
  // See src/types/nativelyUsage.ts — one definition, shared with the preload
  // bridge. Four user-facing categories over five server-side meters.
  getNativelyUsage: (force?: boolean, which?: 'active' | 'main' | 'pack') => Promise<import('./nativelyUsage').NativelyUsageResponse>
  getNativelyUpgradeLink?: (family?: 'pack' | 'plan') => Promise<{ ok: boolean; token?: string | null; email?: string | null; error?: string }>
  /** Move a live yearly plan up a yearly tier in place. No expectedAmount = preview only, nothing charged. */
  nativelyYearlyUpgrade?: (plan: string, expectedAmount?: number) => Promise<{ ok: boolean; changed?: boolean; error?: string; preview?: { plan: string; amount: number; currency: string } | null }>
  getNativelyPackKey?: () => Promise<import('./nativelyUsage').NativelyPackKeyState>
  removeNativelyPackKey?: () => Promise<{ ok: boolean; error?: string }>
  onNativelyPackFallbackChanged?: (cb: (state: { held: boolean; inUse: boolean; until: string | null; reason: string }) => void) => () => void
  getNativelyPlans: () => Promise<import('./nativelyUsage').NativelyPlansResponse>
  resendNativelyKey: (email: string) => Promise<{ ok: boolean; message?: string; error?: string }>
  getStoredCredentials: () => Promise<{ hasNativelyKey?: boolean; hasOwnAiKey?: boolean; hasGeminiKey: boolean; hasGroqKey: boolean; hasOpenaiKey: boolean; hasClaudeKey: boolean; hasDeepseekKey: boolean; hasNvidiaNimKey?: boolean; hasOpenrouterKey?: boolean; hasFluxionKey?: boolean; fluxionProtocol?: 'openai' | 'anthropic'; hasAgentRouterKey?: boolean; hasLitellmBaseURL?: boolean; litellmBaseURL?: string | null; litellmMaxTokens?: number | null; hasNinerouterBaseURL?: boolean; hasNinerouterKey?: boolean; ninerouterBaseURL?: string | null; ninerouterMaxTokens?: number | null; ninerouterThinking?: string | null; ninerouterModelMeta?: Record<string, { reasoning?: boolean; thinkingCanDisable?: boolean; thinkingFormat?: string }>; hasOpencodeKey?: boolean; opencodePreferredModel?: string; googleServiceAccountPath: string | null; sttProvider: 'none' | 'google' | 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'qwen' | 'nvidia_nim' | 'natively' | 'local-whisper' | 'apple-speech'; hasSttGroqKey: boolean; hasSttOpenaiKey: boolean; hasDeepgramKey: boolean; hasElevenLabsKey: boolean; hasAzureKey: boolean; azureRegion: string; hasIbmWatsonKey: boolean; ibmWatsonRegion: string; groqSttModel?: string; nvidiaNimSttModel?: string; sttModels?: { deepgram?: string; openai?: string }; hasSonioxKey?: boolean; hasQwenAsrKey?: boolean; hasTavilyKey?: boolean; geminiPreferredModel?: string; groqPreferredModel?: string; openaiPreferredModel?: string; claudePreferredModel?: string; deepseekPreferredModel?: string; nvidia_nimPreferredModel?: string; openrouterPreferredModel?: string; fluxionPreferredModel?: string; agentrouterPreferredModel?: string; litellmPreferredModel?: string; ninerouterPreferredModel?: string; disabledProviders?: string[]; cloudEnabledModels?: Record<string, string[]>; sttGroqKey?: string; sttOpenaiKey?: string; sttDeepgramKey?: string; sttElevenLabsKey?: string; sttAzureKey?: string; sttIbmKey?: string; sttSonioxKey?: string; sttQwenAsrKey?: string; openAiSttBaseUrl?: string }>
  // R-10 resolution flow: ambiguous credential stores (names + last-4 only; null when nothing to resolve).
  getAmbiguousCredentialStores: () => Promise<{
    keyring: { keys: { name: string; last4: string }[]; mtimeIso: string | null };
    fallback: { keys: { name: string; last4: string }[]; mtimeIso: string | null };
  } | null>;
  resolveAmbiguousCredentialStores: (choice: 'keyring' | 'fallback' | 'merge') => Promise<{ ok: boolean; error?: string }>;
  // Permissions
  // CR-03: 'unknown' is in Electron 43's declared return union for
  // getMediaAccessStatus and win32 can return it. Omitting it here made the
  // renderer's `as PermStatus` cast unsound.
  checkPermissions:     () => Promise<{ microphone: 'granted'|'denied'|'not-determined'|'restricted'|'unknown'; screen: 'granted'|'denied'|'not-determined'|'restricted'|'unknown'; platform: string }>
  /** Resolves false off darwin: no platform but macOS can grant programmatically. */
  requestMicPermission: () => Promise<boolean>
  /** Opens the OS microphone privacy panel. The only remedy on win32. */
  openMicSettings:      () => Promise<{ ok: boolean; reason?: string }>

  // Free Trial
  /** `persisted: false` = started and live for THIS session, but the credential store could not write it, so a restart loses it. The server keeps the trial and re-issues it (idempotent per hardware id). */
  startTrial:     (surface?: string) => Promise<{ ok: boolean; hasToken?: boolean; persisted?: boolean; started_at?: string; expires_at?: string; expired?: boolean; already_used?: boolean; converted_to?: string | null; usage?: { ai: number; stt_seconds: number; search: number }; limits?: { duration_ms: number; ai_requests: number; stt_minutes: number; search_requests: number }; error?: string; status?: number }>
  getTrialStatus: () => Promise<{ ok: boolean; expired?: boolean; showEndedCard?: boolean; remaining_ms?: number; started_at?: string; expires_at?: string; converted_to?: string | null; usage?: { ai: number; stt_seconds: number; search: number }; limits?: object; error?: string }>
  getLocalTrial:  () => Promise<{ hasToken: boolean; trialClaimed?: boolean; expiresAt?: string; startedAt?: string; expired?: boolean; showEndedCard?: boolean; superseded?: boolean }>
  convertTrial:   (choice: string) => Promise<{ ok: boolean }>
  endTrialByok:        (opts?: { force?: boolean }) => Promise<{ success: boolean; wipeIncomplete?: boolean; error?: string }>
  // Card ledger (toaster policy, src/lib/cards/cardPolicy.mjs)
  cardsGet: () => Promise<{ ok: boolean; ledger?: import('../lib/cards/cardPolicy.mjs').Ledger; error?: string }>
  cardsRecord: (id: string, outcome: string, meta?: { until?: number }) => Promise<{ ok: boolean; ledger?: import('../lib/cards/cardPolicy.mjs').Ledger; error?: string }>
  /** Report a funnel event only the renderer can see (a card on screen, a locked feature opened). */
  funnelTrack: (eventType: string, props?: Record<string, string | number | boolean>) => Promise<{ ok: boolean; result?: string; error?: string }>
  /** The last checkout link this install opened (null when none, or while Usage statistics is off). */
  funnelLastCheckout: () => Promise<import('./lastCheckout').LastCheckout | null>
  /** Whether funnel events are being sent now (Usage statistics on, a packaged build). */
  funnelEnabled: () => Promise<boolean>
  cardsImportLegacy: (legacy: import('../lib/cards/cardPolicy.mjs').LegacyCardHistory) => Promise<{ ok: boolean; ledger?: import('../lib/cards/cardPolicy.mjs').Ledger; error?: string }>
  onCardsChanged: (cb: (ledger: import('../lib/cards/cardPolicy.mjs').Ledger) => void) => () => void
  // Server notices (2026-12-20): the message to show now, if any; pictures are data: URLs, never remote.
  noticesGetCurrent: () => Promise<RendererNotice | null>
  /** The launcher is on screen: ask the server if a check is due. */
  noticesCheckIfDue: () => Promise<{ ok: boolean }>
  noticesRecord: (campaignId: string, event: 'shown' | 'clicked' | 'closed' | 'render_failed', meta?: { buttonId?: string; version?: string }) => Promise<{ ok: boolean; error?: string }>
  onNoticesChanged: (cb: () => void) => () => void
  onTrialEnded:   (cb: (data: { choice: string; expiresAt?: string; showEndedCard?: boolean }) => void) => () => void
  onTrialAllowanceLow?: (cb: (data: { expiresAt?: string | null }) => void) => () => void
  /** Emitted by `trial:start`, so a trial claimed mid-session unlocks Pro surfaces without a relaunch. */
  onTrialStarted: (cb: (data: { expiresAt: string; startedAt: string; usage?: { ai: number; ai_tokens?: number; stt_seconds: number; search: number }; limits?: { duration_ms: number; ai_requests: number; stt_minutes: number; search_requests: number } }) => void) => () => void
  /** A meeting with no AI is starting the free trial by itself. `pending`: on its way. `failed`: it could not (offline, rate limited), so the overlay offers the manual start. `settled`: done, one way or the other. */
  onTrialAutoStart: (cb: (data: { state: 'pending' | 'settled' } | { state: 'failed'; reason: 'unreachable' | 'rate_limited' }) => void) => () => void

  // STT Provider Management
  setSttProvider: (provider: 'none' | 'google' | 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'qwen' | 'nvidia_nim' | 'natively' | 'local-whisper' | 'apple-speech') => Promise<{ success: boolean; error?: string; message?: string }>
  getSttProvider: () => Promise<string>
  getAppleSpeechLocales: () => Promise<{ available: boolean; supported: string[]; installed: string[]; reserved: string[]; maxReserved: number }>
  installAppleSpeechLocale: (locale: string) => Promise<{ ok: boolean; error?: string }>
  releaseAppleSpeechLocale: (locale: string) => Promise<{ ok: boolean; error?: string }>
  onAppleSpeechInstallProgress: (cb: (data: { locale: string; fraction: number }) => void) => () => void
  setGroqSttApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setOpenAiSttApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setOpenAiSttBaseUrl: (url: string) => Promise<{ success: boolean; error?: string }>
  setDeepgramApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setElevenLabsApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setAzureApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setAzureRegion: (region: string) => Promise<{ success: boolean; error?: string }>
  setIbmWatsonApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setGroqSttModel: (model: string) => Promise<{ success: boolean; error?: string }>
  setSonioxApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setQwenAsrApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>
  setIbmWatsonRegion: (region: string) => Promise<{ success: boolean; error?: string }>
  testSttConnection: (provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'qwen' | 'nvidia_nim', apiKey: string, region?: string) => Promise<{ success: boolean; error?: string }>

  // STT Config Events (fired when STT provider/key changes during a meeting)
  onSttConfigChanged: (callback: (data: { configured: boolean; provider: string }) => void) => () => void
  onCredentialsChanged: (callback: () => void) => () => void
  // Hindsight: app-managed companion server needs restart to pick up new AI-provider key.
  onHindsightRestartNeeded: (callback: (data: { provider: string }) => void) => () => void
  // Hindsight: lifecycle state broadcasts from the main process. Persistent top-of-overlay
  // banner subscribes once and surfaces "View log" on failure states.
  onHindsightStatus: (callback: (data: { state: 'spawning' | 'ready' | 'unreachable' | 'spawn-failed' | 'auth-failed'; reason?: string; logPath?: string; at?: number }) => void) => () => void
  // Hindsight: open the server's log file in the OS default viewer. Path is resolved
  // server-side; renderer never supplies a path.
  /** The last Hindsight lifecycle status broadcast, or null before the first. */
  getHindsightStatus: () => Promise<{ state: 'spawning' | 'ready' | 'unreachable' | 'spawn-failed' | 'auth-failed'; reason?: string; logPath?: string; at?: number } | null>
  openHindsightLog: () => Promise<{ ok: boolean; logPath?: string; error?: string }>
  // Hindsight: user-initiated opt-out. Sets the explicit-disable sentinel.
  disableHindsight: () => Promise<{ success: boolean; error?: string }>

  // Native Audio Service Events
  onNativeAudioTranscript: (callback: (transcript: { speaker: string; text: string; final: boolean; timestamp?: number }) => void) => () => void
  onNativeAudioSuggestion: (callback: (suggestion: { context: string; lastQuestion: string; confidence: number }) => void) => () => void
  onNativeAudioConnected: (callback: () => void) => () => void
  onNativeAudioDisconnected: (callback: () => void) => () => void
  onSuggestionGenerated: (callback: (data: { question: string; suggestion: string; confidence: number }) => void) => () => void
  onSuggestionProcessingStart: (callback: () => void) => () => void
  onSuggestionError: (callback: (error: { error: string }) => void) => () => void
  generateSuggestion: (context: string, lastQuestion: string) => Promise<{ suggestion: string }>
  getInputDevices: () => Promise<Array<{ id: string; name: string }>>
  setMeetingInputDevice?: (deviceId: string | null) => Promise<{ success: boolean }>
  getOutputDevices: () => Promise<Array<{ id: string; name: string }>>
  setRecognitionLanguage: (key: string) => Promise<{ success: boolean; error?: string }>
  getAiResponseLanguages: () => Promise<Array<{ label: string; code: string }>>
  setAiResponseLanguage: (language: string) => Promise<{ success: boolean; error?: string }>
  getSttLanguage: () => Promise<string>
  getUserDictionary?: () => Promise<string[]>
  setUserDictionary?: (terms: string[]) => Promise<{ success: boolean; terms?: string[]; error?: string }>
  getAiResponseLanguage: () => Promise<string>
  onSttLanguageAutoDetected: (callback: (bcp47: string) => void) => () => void
  // `titleKey` is the i18n key for the warning banner's heading (main.ts
  // permissionTitleKey). Optional: emitters that predate it, and the in-app
  // TCC-repair result path, send no title and the banner falls back to a
  // generic one.
  onSystemAudioPermissionDenied: (callback: (message: string, titleKey?: string) => void) => () => void
  onDeviceSelectionApplied: (callback: (payload: { kind: 'input' | 'output'; requested: string | null; actual: string | null; fellBack: boolean; reason?: string }) => void) => () => void
  onAudioCaptureFailed: (callback: (payload: { channel: 'system' | 'mic'; message: string; attempt: number; maxAttempts: number; terminal?: boolean; stuck?: boolean; titleKey?: string; /** Advice only (shown once per meeting). */ advisory?: boolean; /** A blocked permission: shown even on a hidden overlay. */ permission?: boolean; /** false: real audio on the channel does not clear it. */ clearsOnRecovery?: boolean; /** The channel carries real audio again: its stuck/terminal warning no longer holds. */ recovered?: boolean }) => void) => () => void

  // STT Status Events
  onSttStatusChanged: (callback: (data: { state: 'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing'; provider: string; error?: string; channel: 'user' | 'interviewer'; reconnectAttempts?: number; /** A stand-in carries the channel while `provider` is down. */ fallback?: { provider: string; notice: string }; /** A local model is slower than speech: not a state change. */ behind?: true }) => void) => () => void

  getNativeAudioStatus: () => Promise<{ connected: boolean }>

  // Intelligence Mode IPC
  generateAssist: () => Promise<{ insight: string | null }>
  generateWhatToSay: (question?: string, imagePaths?: string[], options?: { promptInstruction?: string; domContext?: string; domContextEnvelope?: ContextEnvelope }) => Promise<{
    answer: string | null;
    question?: string;
    error?: string;
    /** Vision pipeline outcome — replaces legacy screenContextStatus/ocrTextLength fields */
    screenContextStatus?: 'not_available' | 'available' | 'failed';
    visionProviderUsed?: string;
    visionModelUsed?: string;
    visionAttempts?: number;
    visionFailureReason?: 'no_vision_provider' | 'all_vision_failed' | 'privacy_blocked' | 'scope_blocked' | 'provider_timeout';
    imageCount?: number;
    usedImageInput?: boolean;
    /** #647 Problem A: the screenshot answer was an assessment refusal that was retried with the capture cropped to the browser's page area. */
    refusalRetry?: { cropped: boolean; improved: boolean };
    /** No answer because another one took its place, or the user stopped it. */
    replaced?: boolean;
    /** The later press was being answered when this one got to it: it never ran. */
    gaveWay?: boolean;
  }>
  /** The Stop key: the answer of a button or of Auto Answer being written ends. `stoppedThrough`: the newest engine run that is over. */
  stopLiveAnswer?: () => Promise<{ stoppedThrough: number }>
  startDirectAssist: (request: DirectAssistRequest) => Promise<{
    accepted: boolean
    requestId: string
    error?: DirectAssistError
  }>
  cancelDirectAssist: (
    requestId: string,
    source?: DirectAssistSource
  ) => Promise<{ success: boolean; cancelled: boolean; error?: string }>
  onDirectAssistEvent: (callback: (event: DirectAssistEvent) => void) => () => void
  generateClarify: () => Promise<{ clarification: string | null }>
  generateCodeHint: (imagePaths?: string[], problemStatement?: string) => Promise<{ hint: string | null }>
  generateBrainstorm: (imagePaths?: string[], problemStatement?: string) => Promise<{ script: string | null }>
  generateFollowUp: (intent: string, userRequest?: string) => Promise<{ refined: string | null; intent: string }>
  generateFollowUpQuestions: () => Promise<{ questions: string | null }>
  generateRecap: () => Promise<{ summary: string | null }>
  /** The overlay's live helpers: What did I miss?, Define, Sound smart. Streams like Recap and Clarify. */
  generateLiveHelper?: (action: LiveHelperAction, opts?: { sinceMs?: number }) => Promise<{ text: string | null }>
  runNoteRecipe?: (input: { recipeId: string; extra?: string; meetingId?: string | null; phase: 'live' | 'ended'; notes?: string }) => Promise<{ text: string | null; error?: string }>
  /** Settings › Overlay › Your buttons: rewrite the user's description into the button's contract (a fallback when no model answers). */
  compileCustomButton?: (input: { name: string; description: string }) => Promise<{ instruction: string; source: 'model' | 'fallback' }>
  /** A press of a custom button: runs like a live helper and streams into Recap's card. */
  generateCustomButton?: (input: { name: string; instruction: string; description?: string; imagePaths?: string[]; readMinutes?: number }) => Promise<{ text: string | null; error?: string }>
  submitManualQuestion: (question: string) => Promise<{ answer: string | null; question: string }>
  getIntelligenceContext: () => Promise<{ context: string; lastAssistantMessage: string | null; activeMode: string }>
  resetIntelligence: () => Promise<{ success: boolean; error?: string }>

  // Dynamic Action Button Mode
  onModeChanged: (callback: (data: { id: string | null; name: string | null; fileCount?: number; indexedCount?: number }) => void) => () => void

  // Modes
  modesGetAll: () => Promise<Array<{ id: string; name: string; templateType: string; customContext: string; isActive: boolean; createdAt: string; referenceFileCount: number }>>
  modesGetActive: () => Promise<{ id: string; name: string; templateType: string; customContext: string; isActive: boolean; createdAt: string } | null>
  modesCreate: (params: { name: string; templateType: string }) => Promise<{ success: boolean; mode?: any; error?: string }>
  modesGenerateFromBrief: (params: { brief: string; requiresGrounding?: boolean; templateHint?: string; key?: string; persist?: boolean }) => Promise<{ success: boolean; mode?: any; draft?: any; attempts?: number; issues?: any[]; persisted?: boolean; error?: string }>
  e2eInvoke: (channel: string, ...args: any[]) => Promise<any>
  modesUpdate: (id: string, updates: { name?: string; templateType?: string; customContext?: string; sourceContract?: any }) => Promise<{ success: boolean; error?: string; message?: string }>
  modesGetSourceContract: (modeId: string) => Promise<any>
  modesDelete: (id: string) => Promise<{ success: boolean; error?: string }>
  modesSetActive: (id: string | null) => Promise<{ success: boolean; error?: string }>
  modesGetReferenceFiles: (modeId: string) => Promise<Array<{ id: string; modeId: string; fileName: string; content: string; createdAt: string }>>
  modesUploadReferenceFile: (modeId: string) => Promise<{ success: boolean; file?: any; cancelled?: boolean; error?: string }>
  modesDeleteReferenceFile: (id: string) => Promise<{ success: boolean; error?: string }>
  modesGetReferenceFileStatus: (modeId: string) => Promise<{ success: boolean; statuses?: Array<{ fileId: string; fileName: string; status: string; chunkCount: number }>; error?: string }>
  onModeFileIndexStatus: (callback: (data: { modeId: string; fileId: string; phase: 'indexing' | 'done' }) => void) => () => void
  onKnowledgeIndexProgress: (callback: (data: { fileId: string; status: string; startedAt?: number; finishedAt?: number; error?: string }) => void) => () => void
  knowledgeListPacks: (modeId: string) => Promise<{ success: boolean; packs: Array<{ id: string; sourceId: string; fileName: string; cardCount: number; entityCount: number; relationCount: number; packVersion: number; updatedAt: string }>; error?: string }>
  knowledgeGetPack: (fileId: string) => Promise<{ success: boolean; pack: any | null; error?: string }>
  knowledgeRegeneratePack: (params: { fileId: string; modeId: string; fileName: string }) => Promise<{ success: boolean; status?: string; pack?: any; error?: string }>
  knowledgeExportPack: (fileId: string) => Promise<{ success: boolean; cancelled?: boolean; exportedFileCount?: number; destRoot?: string; error?: string }>
  knowledgeEditCard: (params: { cardId: string; title?: string; body?: string; entities?: string[]; tags?: string[] }) => Promise<{ success: boolean; card?: any; error?: string }>
  knowledgeApproveCard: (cardId: string) => Promise<{ success: boolean; card?: any; error?: string }>
  knowledgeRejectCard: (cardId: string) => Promise<{ success: boolean; card?: any; error?: string }>
  knowledgeRestoreCardVersion: (params: { cardId: string; versionId: string }) => Promise<{ success: boolean; card?: any; error?: string }>
  // Provider Performance Profile — read-only diagnostics, plus the manual
  // "forget what you measured" reset. There is deliberately no "start
  // calibration" call: calibration is passive, so nothing can be billed.
  providerPerformanceGetDiagnostics?: () => Promise<any>;
  providerPerformanceReset?: (providerId?: string) => Promise<any>;
  providerPerformanceCalibrate?: () => Promise<any>;

  knowledgeGetCardHistory: (cardId: string) => Promise<{ success: boolean; versions: any[]; error?: string }>
  modesGetNoteSections: (modeId: string) => Promise<Array<{ id: string; modeId: string; title: string; description: string; sortOrder: number }>>
  modesAddNoteSection: (modeId: string, title: string, description: string) => Promise<{ success: boolean; section?: any; error?: string }>
  modesUpdateNoteSection: (id: string, updates: { title?: string; description?: string }) => Promise<{ success: boolean; error?: string }>
  modesDeleteNoteSection: (id: string) => Promise<{ success: boolean; error?: string }>
  modesRemoveAllNoteSections: (modeId: string) => Promise<{ success: boolean; error?: string }>
  modesGetDefaultNoteSections?: (modeId: string) => Promise<Array<{ title: string; description: string }>>
  modesApplyNoteTemplate?: (modeId: string, templateId: string) => Promise<{ success: boolean; sections?: Array<{ id: string; modeId: string; title: string; description: string; sortOrder: number }>; error?: 'pro_required' | 'unknown_template' | 'unknown_mode' | 'write_failed' | string }>

  // Meeting Lifecycle
  startMeeting: (metadata?: any) => Promise<{ success: boolean; error?: string; code?: string }>
  endMeeting: () => Promise<{ success: boolean; error?: string }>
  debugInjectTranscript: (segments: Array<{ speaker?: string; text: string; timestamp?: number; confidence?: number }>)
    => Promise<{ success: boolean; injected?: number; error?: string }>
  finalizeMicSTT: () => Promise<void>
  getRecentMeetings: () => Promise<Array<{ id: string; title: string; date: string; duration: string; summary: string }>>
  getMeetingDetails: (id: string) => Promise<any>
  searchGlobalMeetings: (query: string, filters?: any) => Promise<{ enabled: boolean; results: any[] }>
  /** Folders, tags, People and Companies. */
  organise: OrganiseApi
  searchMemories?: (query: string) => Promise<{ enabled: boolean; results: Array<{ text: string; meetingId?: string; meetingTitle?: string; date?: string }> }>
  searchInMeeting: (query: string) => Promise<{ enabled: boolean; results: any[] }>
  generateLectureNotes: (opts?: { title?: string; course?: string }) => Promise<{ enabled: boolean; notes: any }>
  generateDiagram: (text?: string) => Promise<{ enabled: boolean; diagram: any }>
  // ── System-design diagram artifacts (electron/services/diagram/diagramIpc.ts) ──
  /** The feature switch: off = a ```mermaid block is an ordinary code block. */
  getDiagramsEnabled?: () => Promise<boolean>
  onDiagramsEnabledChanged?: (callback: (enabled: boolean) => void) => () => void
  /** One bounded model call to fix a Mermaid block that did not parse. */
  repairDiagram?: (payload: { requestId: string; source: string; diagnostic?: string; stage?: string; manual?: boolean }) => Promise<{ ok: true; source: string } | { ok: false; reason: string }>
  cancelDiagramRepair?: (requestId: string) => Promise<boolean>
  /** The repaired block drew: record it where the broken one was recorded. */
  acceptDiagramRepair?: (payload: { originalSource: string; repairedSource: string }) => Promise<boolean>
  /** Save a diagram the renderer produced (svg text, base64 png, or Mermaid source). */
  exportDiagram?: (payload: { format: 'svg' | 'png' | 'mmd' | 'json' | 'csv'; data: string; name?: string }) => Promise<{ saved: boolean; canceled?: boolean; fileName?: string; silent?: boolean; error?: string }>
  /** Meeting outputs: export, Slack, Notion, CRM notes, the local MCP server, follow-up style. */
  meetingOutputs?: import('./meetingOutputs').MeetingOutputsApi
  /** Settings › Connectors: webhooks, Zapier, automatic sending, API keys, Gmail (src/types/connectors.ts). */
  connectors?: import('./connectors').ConnectorsApi
  /** The main process asks this window to draw a diagram for the phone. */
  onDiagramRenderRequest?: (callback: (request: { requestId: string; key: string; source: string }) => void) => () => void
  sendDiagramRenderResult?: (result: { requestId: string; key: string; ok: boolean; svg?: string }) => void
  // ── Embedding settings (configured independently of the generation model) ──
  getEmbeddingStatus: () => Promise<{
    active: { configured: boolean; provider?: string | null; model?: string | null; dimensions?: number | null; space?: string | null; location?: 'on-device' | 'cloud' | 'unknown'; lightweight?: boolean }
    configured: { mode?: 'auto' | 'manual'; provider?: string; model?: string; dimensions?: number }
    acknowledged: boolean
    scopeAllowsCloud: boolean
    /** §5: a third-party AI provider is configured while embeddings stay lightweight. */
    shouldWarn: boolean
  }>
  getEmbeddingCatalog: () => Promise<{
    providers: Array<{
      id: 'natively' | 'ollama' | 'custom' | 'openrouter' | 'voyage' | 'openai' | 'gemini' | 'local'
      name: string
      cloud: boolean
      managed?: boolean
      available: boolean
      unavailableReason?: 'no_key' | 'not_running' | 'blocked_by_policy' | 'not_configured'
      endpoint?: string
      capabilityUnknown?: boolean
      models: Array<{ id: string; label: string; dimensions: number; dimensionsVerified: boolean; supportedDimensions?: number[]; lightweight?: boolean; recommended?: boolean; note?: string }>
    }>
    hasCatalog?: { openai?: boolean; gemini?: boolean }
  }>
  testEmbeddingModel: (choice?: { provider?: string; model?: string }) => Promise<{
    ok: boolean; provider?: string; model?: string; dimensions?: number; space?: string; latencyMs?: number; error?: string; status?: number; message?: string
  }>
  setEmbeddingConfig: (next: { mode?: string; provider?: string; model?: string; dimensions?: number }) => Promise<{
    success: boolean; previousSpace?: string; activeSpace?: string; reindexRequired?: boolean; incompatibleCount?: number; error?: string; message?: string
  }>
  fetchEmbeddingModels: (providerId: string) => Promise<{
    success: boolean; models?: Array<{ id: string; label: string; dimensions: number; dimensionsVerified: boolean; supportedDimensions?: number[] }>; count?: number; error?: string
  }>
  setEmbeddingVoyageKey: (key: string) => Promise<{ success: boolean; error?: string; message?: string }>
  setEmbeddingOpenRouterKey: (key: string) => Promise<{ success: boolean; models?: unknown[]; count?: number; error?: string; message?: string }>
  setEmbeddingCustomEndpoint: (input: { url?: string; apiKey?: string }) => Promise<{
    success: boolean; endpoint?: string | null; models?: Array<{ id: string; capabilityKnown: boolean }>; reachable?: boolean; error?: string; message?: string
  }>
  acknowledgeLightweightEmbeddings: (acknowledged: boolean) => Promise<{ success: boolean }>

  // ── Reranker ───────────────────────────────────────────────────────────
  // Embedding retrieval finds the candidate set; reranking decides the order of
  // those candidates. Configured independently of the embedding provider.
  getRerankerStatus: () => Promise<{
    provider: 'local' | 'natively' | 'openrouter' | 'jina' | 'voyage' | 'custom'
    openrouterModel: string | null
    jinaModel: string | null
    voyageModel?: string | null
    nativelyModel?: string | null
    customModel?: string | null
    customEndpoint?: string | null
    hasCustomKey?: boolean
    /** The model id for whichever hosted provider is selected. */
    hostedModel: string | null
    candidateCount: number | null
    /** The pool an untouched install reranks — the ceiling the retriever
     *  clamps to. The renderer renders THIS as the fallback rather than a
     *  literal of its own. */
    candidateCountDefault: number
    fallbackToLocal: boolean
    /** Presence only. The key itself never crosses the IPC boundary. */
    hasApiKey: boolean
    eligible: boolean
    ineligibleReason: 'provider-not-selected' | 'local-only-mode' | 'reference-files-scope-denied' | 'no-api-key' | 'no-model' | null
    ineligibleMessage: string | null
    builtIn: { id: string; name: string; bundled: boolean; cached?: boolean; available?: boolean }
    /** The catalogue model in use, when one is selected AND fully installed. */
    selectedLocal: { id: string; name: string } | null
    /** What would actually run right now, resolved the way retrieval resolves it. */
    effective: { kind: 'local' | 'extension' | 'natively' | 'openrouter' | 'jina' | 'voyage' | 'custom'; id: string | null }
    lastTest: { at: string; model: string; latencyMs: number; ok: boolean; failure?: string } | null
  }>
  getRerankerCatalog: (opts?: { refresh?: boolean }) => Promise<{
    models: Array<{
      id: string; label: string; vendor: string; contextLength?: number
      free: boolean; multimodal: boolean
      group: 'recommended' | 'quality' | 'fast' | 'multimodal' | 'other'
      note?: string; description?: string
    }>
    /** True when discovery failed and these are the last known models. */
    stale: boolean
    fetchedAt: number | null
    error?: string
  }>
  setRerankerConfig: (next: {
    provider?: 'local' | 'natively' | 'openrouter' | 'jina' | 'voyage' | 'custom'
    openrouterModel?: string
    jinaModel?: string
    voyageModel?: string
    nativelyModel?: string
    customModel?: string
    candidateCount?: number
    fallbackToLocal?: boolean
  }) => Promise<{ success: boolean; reranker?: unknown; error?: string }>
  setRerankerOpenRouterKey: (key: string) => Promise<{ success: boolean; error?: string; message?: string }>
  setRerankerHostedKey: (provider: string, key: string) => Promise<{ success: boolean; error?: string; message?: string }>
  setRerankerCustomEndpoint: (input: { url?: string; apiKey?: string }) => Promise<{
    success: boolean
    endpoint?: string | null
    models?: Array<{ id: string; label: string }>
    reachable?: boolean
    error?: string
    message?: string
  }>
  getCustomRerankerModels: () => Promise<Array<{ id: string; label: string }>>
  getRerankerHostedProviders: () => Promise<{
    providers: Array<{
      id: 'natively' | 'openrouter' | 'jina' | 'voyage'
      name: string
      keyUrl: string
      keyPlaceholder: string
      staticCatalogue: boolean
      models: Array<{ id: string; label: string; note?: string; recommended?: boolean }>
      /** Presence only — the key never crosses this boundary. */
      hasApiKey: boolean
    }>
  }>
  listLocalRerankerModels: () => Promise<{
    models: Array<{
      id: string; name: string; runtime: 'onnx' | 'gguf'; repo: string
      params: string; note: string; bytes: number; recommended: boolean
      license: { spdx: string; url: string; commercialUseRestricted: boolean; requiresAcknowledgement: boolean }
      state: 'not-installed' | 'partial' | 'installed'
      bytesOnDisk: number
      selected: boolean
      /** GGUF only: the extension that can execute it. */
      extensionId: string | null
      extensionInstalled: boolean | null
      /** GGUF only: a binary that must be on PATH, e.g. llama-server. */
      requiresBinary: string | null
      /** False when Core cannot execute it even once downloaded. */
      supported: boolean
      unsupportedReason: string | null
      /** Only supported ONNX models run in Core's own runtime and can be activated here. */
      activatable: boolean
    }>
    selectedId: string | null
    builtInSelected: boolean
  }>
  installLocalRerankerModel: (id: string) => Promise<{
    success: boolean; error?: string; message?: string; extensionId?: string; digests?: Record<string, string>
  }>
  cancelLocalRerankerModel: (id: string) => Promise<{ success: boolean; error?: string }>
  removeLocalRerankerModel: (id: string) => Promise<{ success: boolean; error?: string; message?: string }>
  /** Hash an installed model's files and fetch again whatever is damaged. `repaired` is empty when it was intact. */
  verifyLocalRerankerModel: (id: string) => Promise<{ success: boolean; repaired?: string[]; error?: string; message?: string }>
  useLocalRerankerModel: (id: string | null) => Promise<{
    success: boolean; activeId?: string | null; topIndex?: number; error?: string; message?: string
  }>
  /** `phase` is 'checking' while a file already on disk is hashed, 'downloading' while one is fetched. */
  onLocalRerankerModelProgress: (callback: (p: { id: string; fraction: number; currentFile: string; phase?: 'checking' | 'downloading' }) => void) => () => void

  listLocalEmbeddingModels: () => Promise<{
    models: Array<{
      id: string; name: string; runtime: 'onnx' | 'gguf'; repo: string
      params: string; note: string; bytes: number; dimensions: number
      supportedDimensions?: number[]
      contextLength?: number
      recommended: boolean; bundled?: boolean
      license: { spdx: string; url: string; commercialUseRestricted: boolean; requiresAcknowledgement: boolean }
      /** true when requiresAcknowledgement is false, or the user has already accepted. */
      acknowledged: boolean
      state: 'not-installed' | 'partial' | 'installed'
      bytesOnDisk: number
      selected: boolean
      supported: boolean
      unsupportedReason: string | null
      activatable: boolean
    }>
    selectedId: string | null
    builtInSelected: boolean
  }>
  installLocalEmbeddingModel: (id: string) => Promise<{
    success: boolean; error?: string; message?: string; digests?: Record<string, string>
    /** Present when error === 'license_not_acknowledged'. */
    requiresAcknowledgement?: boolean; licenseUrl?: string; spdx?: string
  }>
  cancelLocalEmbeddingModel: (id: string) => Promise<{ success: boolean; error?: string }>
  removeLocalEmbeddingModel: (id: string) => Promise<{ success: boolean; error?: string; message?: string }>
  /** Hash an installed model's files and fetch again whatever is damaged. `restartToApply` when the repaired model is the one in use. */
  verifyLocalEmbeddingModel: (id: string) => Promise<{ success: boolean; repaired?: string[]; restartToApply?: boolean; error?: string; message?: string }>
  useLocalEmbeddingModel: (id: string | null) => Promise<{
    success: boolean; activeId?: string | null; dimensions?: number; reindexRequired?: boolean; incompatibleCount?: number; error?: string; message?: string
    /** Present when error === 'license_not_acknowledged'. */
    requiresAcknowledgement?: boolean; licenseUrl?: string; spdx?: string
  }>
  testLocalEmbeddingModel: (id: string) => Promise<{
    success: boolean; latencyMs?: number; dimensions?: number; runtime?: 'onnx' | 'gguf'; accelerator?: string; error?: string; message?: string
  }>
  revealLocalEmbeddingModelsFolder: () => Promise<{ success: boolean }>
  /** Persist the user's acceptance of a catalog model's licence terms. Must be called before install/use on models where requiresAcknowledgement is true. */
  acknowledgeLocalEmbeddingCatalogModel: (id: string) => Promise<{ success: boolean; error?: string; message?: string }>
  /** `phase` is 'checking' while a file already on disk is hashed, 'downloading' while one is fetched. */
  onLocalEmbeddingModelProgress: (callback: (p: { id: string; fraction: number; currentFile: string; phase?: 'checking' | 'downloading' }) => void) => () => void

  listExtensions: () => Promise<{
    available: boolean
    extensions: Array<{
      id: string; name: string; version: string; type: string
      author: string; homepage: string; source: string
      enabled: boolean; running: boolean; disabledReason: string | null
      permissions: string[]
      models: Array<{
        key: string; format: string; approxBytes: number
        state: 'not-downloaded' | 'downloading' | 'ready' | 'verification-failed' | 'blocked-unacknowledged'
        bytes: number | null; reason: string | null
        license: {
          spdx: string; url: string
          commercialUseRestricted: boolean; requiresAcknowledgement: boolean; acknowledged: boolean
        }
      }>
    }>
  }>
  installExtensionFromFolder: () => Promise<{ success: boolean; id?: string; error?: string; errors?: string[]; warnings?: string[] }>
  setExtensionEnabled: (id: string, enabled: boolean) => Promise<{ success: boolean; error?: string }>
  removeExtension: (id: string) => Promise<{ success: boolean; error?: string }>
  acknowledgeExtensionLicense: (id: string, modelKey: string) => Promise<{ success: boolean; error?: string }>
  downloadExtensionModel: (id: string, modelKey: string) => Promise<{ success: boolean; status?: unknown; error?: string; message?: string }>
  cancelExtensionModelDownload: (id: string, modelKey: string) => Promise<{ success: boolean; error?: string }>
  browseExtensionRegistry: (url?: string) => Promise<{
    ok: boolean
    cached?: boolean
    error?: string | null
    entries: Array<{
      id: string; repo: string; latestVersion: string; apiVersion: string; category: string
      modelLicenses?: string[]
      name?: string
      /** Present only when the registry came from a release with built artefacts. */
      download?: { code: string; manifest: string; sha256: { code: string; manifest: string }; bytes?: { code: number; manifest: number } }
      /** Binaries the extension spawns but does not bundle, e.g. llama-server. */
      requiresExternalRuntime?: string[]
    }>
  }>
  /** Takes an extension ID, never a URL — main resolves the download itself. */
  installExtensionFromRegistry: (id: string) => Promise<{ success: boolean; id?: string; error?: string; errors?: string[]; warnings?: string[] }>
  onExtensionModelProgress: (callback: (p: { id: string; modelKey: string; fraction: number }) => void) => () => void

  testReranker: (choice?: { model?: string; provider?: string; endpoint?: string; apiKey?: string }) => Promise<{
    success: boolean
    model?: string
    /** Round trip INCLUDING network. Not model inference time. */
    latencyMs?: number
    costUsd?: number | null
    scoresFinite?: boolean
    indicesValid?: boolean
    rankedExpectedFirst?: boolean
    /** The probe ran, but its result could not be cached to settings. */
    persistError?: string
    error?: string
    message?: string
  }>
  getIntelligenceFlags: () => Promise<Array<{ key: string; enabled: boolean; setting: string; env: string; default: boolean }>>
  setIntelligenceFlag: (key: string, value: boolean | null) => Promise<{ success: boolean; enabled?: boolean; error?: string }>
  getContextDebugConfig: () => Promise<{ level: 'off' | 'standard' | 'verbose'; levelSource: 'environment' | 'setting' | 'default'; contentInclusion: boolean; storedLevel?: 'off' | 'standard' | 'verbose'; logDirectory?: string | null; currentFile?: string | null; error?: string }>
  setContextDebugLevel: (level: 'off' | 'standard' | 'verbose') => Promise<{ ok: boolean; error?: string }>
  openContextDebugFolder: () => Promise<{ ok: boolean; error?: string }>
  clearContextDebugLogs: () => Promise<{ ok: boolean; removed?: number; error?: string }>
  exportContextDebugSession: () => Promise<{ ok: boolean; path?: string; error?: string }>
  getHindsightConfig: () => Promise<{ baseUrl: string; hasApiKey: boolean; autoStart: boolean; serverCommand: string; llmProvider: string; available: boolean; mode: 'local' | 'cloud'; synthetic: boolean; explicitlyDisabled: boolean; authFailed: boolean }>
  setHindsightConfig: (cfg: { baseUrl?: string; apiKey?: string; autoStart?: boolean; serverCommand?: string; llmProvider?: string; enableMemory?: boolean }) => Promise<{ success: boolean; healthy?: boolean; error?: string }>
  testHindsightConnection: () => Promise<{ healthy: boolean; error?: string }>
  updateMeetingTitle: (id: string, title: string) => Promise<boolean>
  updateMeetingSummary: (id: string, updates: { overview?: string, actionItems?: string[], keyPoints?: string[], actionItemsTitle?: string, keyPointsTitle?: string }) => Promise<boolean>
  regenerateMeetingSummary: (id: string, opts?: { templateType?: string; modeId?: string; noteTemplateId?: string | null; tone?: 'professional' | 'warm' | 'concise' | 'friendly' | 'your_style' }) => Promise<{ success: boolean; error?: string }>
  regenerateMeetingFollowUp: (id: string, tone?: 'professional' | 'warm' | 'concise' | 'friendly' | 'your_style') => Promise<{ success: boolean; error?: string }>
  updateMeetingSpeakerLabels: (id: string, labels: Record<string, string>) => Promise<{ success: boolean; labels?: Record<string, string>; notesUpdated?: boolean; error?: string }>
  deleteMeeting: (id: string) => Promise<boolean>
  setWindowMode: (mode: 'launcher' | 'overlay', inactive?: boolean) => Promise<void>
  setMeetingInterfaceTheme: (theme: string) => void
  onMeetingInterfaceThemeChanged: (callback: (theme: string) => void) => () => void
  setGenieAnimationEnabled: (enabled: boolean) => void
  onGenieAnimationChanged: (callback: (enabled: boolean) => void) => () => void
  setKeepOverlaySizeEnabled: (enabled: boolean) => void
  onKeepOverlaySizeChanged: (callback: (enabled: boolean) => void) => () => void
  setOverlayTextSize: (size: number) => void
  onOverlayTextSizeChanged: (callback: (size: number) => void) => () => void
  setOverlayButtonOrder: (order: string[]) => void
  onOverlayButtonOrderChanged: (callback: (order: string[]) => void) => () => void
  setOverlayCustomButtons: (buttons: { id: string; name: string; prompt: string; instruction: string; screenshot: boolean }[]) => void
  onOverlayCustomButtonsChanged: (callback: (buttons: unknown) => void) => () => void

  // Phase 3 — Cluely-style dynamic action cards.
  onIntelligenceDynamicAction: (callback: (data: { action: DynamicActionPayload }) => void) => () => void
  onIntelligenceDynamicActionRetract: (callback: (data: { id: string; reason: string }) => void) => () => void
  acceptDynamicAction: (actionId: string) => Promise<{ success: boolean; action?: DynamicActionPayload; error?: string }>
  dismissDynamicAction: (actionId: string) => Promise<{ success: boolean; error?: string }>
  listDynamicActions: () => Promise<{ success: boolean; actions: DynamicActionPayload[]; error?: string }>

  // Intelligence Mode Events
  onIntelligenceAssistUpdate: (callback: (data: { insight: string }) => void) => () => void
  onIntelligenceSuggestedAnswerToken: (callback: (data: { token: string; question: string; confidence: number }) => void) => () => void
  onIntelligenceSuggestedAnswer: (callback: (data: { answer: string; question: string; confidence: number; generationId?: number; sourceLabel?: string; emittedAt?: number; stopReason?: string }) => void) => () => void
  onIntelligenceSuggestedAnswerDiscard: (callback: (data: { reason: string; generationId?: number; byAutoAnswer?: boolean }) => void) => () => void
  // Verified code execution (background): ✓ badge + corrected message.
  onIntelligenceCodeVerified: (callback: (data: { question: string; passed: number; total: number; language: string; generationId?: number; clientRequestId?: string }) => void) => () => void
  onIntelligenceCodeCorrection: (callback: (data: { question: string; answer: string; note: string; reVerified: boolean; generationId?: number; clientRequestId?: string }) => void) => () => void
  // Sprint 7: dedicated negotiation-coaching channel.
  onIntelligenceNegotiationCoaching: (callback: (data: { payload: any }) => void) => () => void
  // Sprint 9: time-batched IPC token channel.
  onIntelligenceTokenBatch: (callback: (data: { kind: 'suggested_answer' | 'refined_answer' | 'recap' | 'clarify' | 'follow_up_questions'; items: any[] }) => void) => () => void
  onIntelligenceRefinedAnswerToken: (callback: (data: { token: string; intent: string }) => void) => () => void
  onIntelligenceRefinedAnswer: (callback: (data: { answer: string; intent: string }) => void) => () => void
  onIntelligenceFollowUpQuestionsUpdate: (callback: (data: { questions: string }) => void) => () => void
  onIntelligenceFollowUpQuestionsToken: (callback: (data: { token: string }) => void) => () => void
  onIntelligenceRecap: (callback: (data: { summary: string }) => void) => () => void
  onIntelligenceRecapToken: (callback: (data: { token: string }) => void) => () => void
  onIntelligenceClarify: (callback: (data: { clarification: string }) => void) => () => void
  onIntelligenceClarifyToken: (callback: (data: { token: string }) => void) => () => void
  onIntelligenceManualStarted: (callback: () => void) => () => void
  onIntelligenceManualResult: (callback: (data: { answer: string; question: string }) => void) => () => void
  onIntelligenceModeChanged: (callback: (data: { mode: string }) => void) => () => void
  onIntelligenceError: (callback: (data: { error: string, mode: string }) => void) => () => void;
  // Session Management
  /** With `resumedChat` when Resume continues a saved meeting: its earlier answers (src/lib/resumedChat.mjs). */
  onSessionReset: (callback: (payload?: { resumedChat?: Array<{ type: string; timestamp: number; question: string; answer: string; source?: string; synthetic?: boolean; hasImages?: boolean }> }) => void) => () => void;

  // Streaming listeners
  streamGeminiChat: (message: string, imagePaths?: string[], context?: string, options?: { skipSystemPrompt?: boolean, ignoreKnowledgeMode?: boolean, liveQuestion?: boolean, parallel?: boolean, clientRequestId?: string }) => Promise<void>
  onGeminiStreamToken: (callback: (token: string, meta?: { streamId?: number }) => void) => () => void
  onGeminiStreamDone: (callback: (data?: { finalText?: string; streamId?: number; incomplete?: boolean; incompleteReason?: string }) => void) => () => void
  onGeminiStreamStarted: (callback: (data: { streamId: number; clientRequestId?: string; stoppedStreamIds?: number[] }) => void) => () => void
  onGeminiStreamError: (callback: (error: string, meta?: { streamId?: number | null; source?: string }) => void) => () => void;

  // NOTE: onSkillsChanged broadcast subscription was removed. Skills are
  // toggled only via delete; the picker refreshes on Settings unmount, and
  // the overlay fetches its own copy on mount. Add a broadcast here if/when
  // a future "skill changed" event needs to cross surfaces live.
  cancelChatStream: () => void;

  // Model Management
  getDefaultModel: () => Promise<{ model: string }>;
  setModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  setDefaultModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  /** The fast model used for internal calls only. null clears it (= "Auto"). */
  getFastModel: () => Promise<{ model: string | null }>;
  setFastModel: (modelId: string | null) => Promise<{ success: boolean; error?: string }>;
  /** Narrows picker options to the ids the fast path can actually dispatch. */
  filterFastModelCandidates: (ids: string[]) => Promise<{ ids: string[] }>;
  /** "Reads images: Auto / On / Off" per model. Keyed by picker id; null = that id has no row control. */
  getVisionModelStates: (ids: string[]) => Promise<{ states: Record<string, VisionModelState | null> }>;
  setVisionSetting: (id: string, setting: 'auto' | 'on' | 'off') => Promise<{ state: VisionModelState | null }>;
  /** Forget the saved image test and ask the model again now. */
  retestVision: (id: string) => Promise<{ state: VisionModelState | null }>;
  /** An answer changed (a setting, or a background image test finished): ask again. */
  onVisionCapabilityChanged: (callback: () => void) => () => void;
  toggleModelSelector: (coords: { x: number; y: number; activate?: boolean }) => Promise<void>;
  modelSelectorCloseIfOpen: () => Promise<void>;
  // NOTE: this interface and the one in electron/preload.ts are maintained
  // separately and drift. That drift is what hid the Ollama bug: the settings
  // screen reached these through a generic `invoke` that neither file declares
  // and preload does not expose, behind a @ts-ignore that silenced the error.
  /** Real handler shape — `{ success }`, not void. */
  forceRestartOllama: () => Promise<{ success: boolean; reason?: string }>;
  isOllamaReachable: () => Promise<boolean>;
  /** Start the local Ollama daemon when Ollama is the selected provider. */
  ensureOllamaRunning: () => Promise<{ success: boolean; reason?: string; [k: string]: unknown }>;

  // Settings Window
  toggleSettingsWindow: (coords?: { x: number; y: number }) => Promise<void>;

  // Groq Fast Text Mode
  getGroqFastTextMode: () => Promise<{ enabled: boolean; saved?: boolean | null }>;
  setGroqFastTextMode: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  getCodexCliConfig: () => Promise<{ enabled: boolean; path: string; model: string; timeoutMs: number; sandboxMode: string; serviceTier?: string; modelReasoningEffort?: string }>;
  setCodexCliConfig: (config: { enabled: boolean; path: string; model: string; timeoutMs: number; sandboxMode?: string; serviceTier?: string; modelReasoningEffort?: string }) => Promise<{ success: boolean; error?: string; config?: { enabled: boolean; path: string; model: string; timeoutMs: number; sandboxMode: string; serviceTier?: string; modelReasoningEffort?: string } }>;
  testCodexCli: (config?: { enabled?: boolean; path?: string; model?: string; timeoutMs?: number; sandboxMode?: string; serviceTier?: string; modelReasoningEffort?: string }) => Promise<{ success: boolean; error?: string; resolvedPath?: string; config?: { enabled: boolean; path: string; model: string; timeoutMs: number; sandboxMode: string; serviceTier?: string; modelReasoningEffort?: string } }>;
  codexCliAuthStatus: (config?: any) => Promise<{ success: boolean; action: string; output?: string; error?: string; resolvedPath?: string; config?: any }>;
  codexCliLogout: (config?: any) => Promise<{ success: boolean; action: string; output?: string; error?: string; resolvedPath?: string; config?: any }>;
  codexCliLogin: (config?: any) => Promise<{ success: boolean; action: string; output?: string; error?: string; resolvedPath?: string; config?: any }>;
  codexCliDoctor: (config?: any) => Promise<{ success: boolean; action: string; output?: string; error?: string; resolvedPath?: string; config?: any }>;
  getCodexCliModels: () => Promise<{ source: 'codex-cli' | 'unavailable'; models: { id: string; name: string }[]; fetchedAt?: string; clientVersion?: string }>;
  // ChatGPT OAuth (PKCE) — replaces the old `codex login` CLI subprocess.
  codexLoginStatus: () => Promise<{ success: boolean; signedIn: boolean; source?: 'natively' | 'codex-cli' | null; cliLogin?: 'ok' | 'expired' | 'missing' | 'api-key' | 'invalid'; email?: string; expiresAt?: number; error?: string }>;
  antigravityStatus: () => Promise<{ signedIn: boolean; inProgress: boolean; expiresAt?: number; projectId?: string; error?: string; verificationRequired?: boolean }>;
  antigravityStartLogin: () => Promise<{ success: boolean; error?: string }>;
  antigravityCancelLogin: () => Promise<void>;
  antigravityOpenVerification: () => Promise<{ success: boolean; error?: string }>;
  antigravitySignOut: () => Promise<{ success: boolean; error?: string }>;
  antigravityModels: (force?: boolean) => Promise<{ success: boolean; models: { id: string; label: string }[]; error?: string }>;
  onAntigravityStatusChanged: (callback: (status: { signedIn: boolean; inProgress: boolean; expiresAt?: number; projectId?: string; error?: string; verificationRequired?: boolean }) => void) => () => void;
  codexStartLogin: () => Promise<{ success: boolean; email?: string; expiresAt?: number; error?: string }>;
  codexSignOut: () => Promise<{ success: boolean; error?: string }>;
  codexRefreshTokens: () => Promise<{ success: boolean; email?: string; expiresAt?: number; error?: string }>;
  onCodexLoginComplete: (callback: (info: { email?: string }) => void) => () => void;
  onCodexLoginFailed: (callback: (info: { message: string }) => void) => () => void;
  onCodexSignedOut: (callback: () => void) => () => void;
  onCodexTokensRefreshed: (callback: (info: { expiresAt: number }) => void) => () => void;

  // Demo
  seedDemo: () => Promise<{ success: boolean }>;

  // Custom Providers
  saveCustomProvider: (provider: any) => Promise<{ success: boolean; id?: string; error?: string }>;
  getCustomProviders: () => Promise<any[]>;
  deleteCustomProvider: (id: string) => Promise<{ success: boolean; error?: string }>;

  // Follow-up Email
  generateFollowupEmail: (input: any) => Promise<string>;
  extractEmailsFromTranscript: (transcript: Array<{ text: string }>) => Promise<string[]>;
  getCalendarAttendees: (eventId: string) => Promise<Array<{ email: string; name: string }>>;
  /** Calendar events overlapping a saved meeting, nearest start first (the notes' "which event was this"). */
  getMeetingCalendarCandidates: (meetingId: string) => Promise<Array<{ id: string; title: string; startTime: string; endTime: string; link?: string; attendees: Array<{ email: string; name?: string; response?: string }>; linkedBy: string }>>;
  /** When a saved meeting's recording ran (epoch ms), or null when unknown. */
  getMeetingRecordingSpan: (meetingId: string) => Promise<{ startMs: number; endMs: number } | null>;
  /** Link a saved meeting to one of those events, or unlink it (null). */
  setMeetingCalendarEvent: (meetingId: string, eventId: string | null) => Promise<{ success: boolean }>;
  openMailto: (params: { to: string; subject: string; body: string }) => Promise<{ success: boolean; error?: string }>;
  getMailAppInfo?: () => Promise<{ name: string; icon?: string } | null>;

  // Audio Test
  startAudioTest: (deviceId?: string) => Promise<{ success: boolean }>;
  stopAudioTest: () => Promise<{ success: boolean }>;
  onAudioTestLevel: (callback: (level: number) => void) => () => void;
  // UX4: parallel system-audio probe — level + error events emitted during
  // the same startAudioTest lifecycle.
  onAudioTestSystemLevel: (callback: (level: number) => void) => () => void;
  onAudioTestSystemError: (callback: (errorMessage: string) => void) => () => void;

  // Database
  flushDatabase: () => Promise<{ success: boolean }>;

  onUndetectableChanged: (callback: (state: boolean) => void) => () => void;
  /** Settings > General > Usage statistics was switched, in whichever window. */
  onUsageStatisticsChanged: (callback: (on: boolean) => void) => () => void;
  onGroqFastTextChanged: (callback: (enabled: boolean) => void) => () => void;
  onModelChanged: (callback: (modelId: string) => void) => () => void;
  onModelSelectorShown: (callback: () => void) => () => void;
  onModelSelectorHeightBudget: (callback: (maxHeight: number) => void) => () => void;

  onOllamaPullProgress: (callback: (data: { status: string; percent: number }) => void) => () => void;
  onOllamaPullComplete: (callback: () => void) => () => void;
  onOllamaError: (callback: (data: { message: string }) => void) => () => void;

  onMeetingsUpdated: (callback: () => void) => () => void
  onCalendarConnectionChanged: (callback: (connected: boolean) => void) => () => void

  // Provider Compatibility
  onIncompatibleProviderWarning: (callback: (data: { count: number, oldProvider: string, newProvider: string }) => void) => () => void;
  onEmbeddingDegraded: (callback: (data: { kind: 'fallback' | 'persist-failed'; fallbackProvider?: string; reason?: string }) => void) => () => void;
  onReindexProgress: (callback: (phase: 'started' | 'progress' | 'complete', data: { count?: number, done?: number, total?: number, space?: string, partial?: boolean }) => void) => () => void;
  reindexIncompatibleMeetings: () => Promise<void>;

  // Theme API
  getThemeMode: () => Promise<{ mode: 'system' | 'light' | 'dark', resolved: 'light' | 'dark' }>
  setThemeMode: (mode: 'system' | 'light' | 'dark') => Promise<void>
  onThemeChanged: (callback: (data: { mode: 'system' | 'light' | 'dark', resolved: 'light' | 'dark' }) => void) => () => void

  // Calendar
  calendarConnect: () => Promise<{ success: boolean; error?: string }>
  calendarDisconnect: () => Promise<{ success: boolean; error?: string }>
  getCalendarStatus: () => Promise<{ connected: boolean; email?: string; name?: string }>
  getSyncedCalendars: () => Promise<Array<{ id: string; name: string; primary: boolean; color?: string }>>
  /** Every calendar source this platform offers (Apple Calendar on macOS only), with where each stands. */
  getCalendarSources?: () => Promise<Array<{
    id: 'google' | 'outlook' | 'apple' | 'ics'
    state: 'connected' | 'disconnected' | 'unconfigured' | 'notAllowed'
    account?: string
    detail?: string
    lastRefresh?: { at: number; ok: boolean }
  }>>
  /** Connects one source; `input` is the pasted link for 'ics'. `error` is a sentence for the row. */
  calendarSourceConnect?: (id: 'google' | 'outlook' | 'apple' | 'ics', input?: string) => Promise<{ success: boolean; error?: string }>
  calendarSourceDisconnect?: (id: 'google' | 'outlook' | 'apple' | 'ics') => Promise<{ success: boolean }>
  /** Meeting detection (Settings › Calendar): offer to start when a call begins. */
  getMeetingDetectionEnabled?: () => Promise<boolean>
  setMeetingDetectionEnabled?: (on: boolean) => Promise<{ success: boolean; error?: string }>
  /** Start automatically (Settings › Calendar): a detected call starts after a 10 s countdown. Default off. */
  getMeetingAutoStartEnabled?: () => Promise<boolean>
  setMeetingAutoStartEnabled?: (on: boolean) => Promise<{ success: boolean; error?: string }>
  /** Calendar reminder lead time in minutes: 1, 2 or 5. */
  getCalendarReminderMinutes?: () => Promise<number>
  setCalendarReminderMinutes?: (minutes: number) => Promise<{ success: boolean; error?: string }>
  /** The "meeting detected" offer for the launcher's panel (null clears it). autoStartAt: wall time of the automatic start. */
  onMeetingOffer?: (callback: (offer: { id: string; title: string | null; app: string; body: string; autoStartAt: number | null } | null) => void) => () => void
  getMeetingOffer?: () => Promise<{ id: string; title: string | null; app: string; body: string; autoStartAt: number | null } | null>
  startMeetingOffer?: (id: string) => Promise<{ success: boolean }>
  dismissMeetingOffer?: (id: string) => Promise<{ success: boolean }>
  getMeetingAutoStopEnabled?: () => Promise<boolean>
  setMeetingAutoStopEnabled?: (on: boolean) => Promise<{ success: boolean; error?: string }>
  getFollowMeetingMute?: () => Promise<boolean>
  getDictationEnabled?: () => Promise<boolean>
  setDictationEnabled?: (on: boolean) => Promise<{ success: boolean; error?: string }>
  setFollowMeetingMute?: (on: boolean) => Promise<{ success: boolean; error?: string }>
  getMeetingMuteState?: () => Promise<{ muted: boolean; app: string | null }>
  onMeetingMuteChanged?: (callback: (state: { muted: boolean; app: string | null }) => void) => () => void
  getScreenShareSnapshots?: () => Promise<boolean>
  setScreenShareSnapshots?: (on: boolean) => Promise<{ success: boolean; error?: string }>
  meetingAutoStopKeepGoing?: () => Promise<{ success: boolean }>
  /** Pause / resume transcription during a meeting (the notepad's pill). */
  getTranscriptionPaused?: () => Promise<boolean>
  setTranscriptionPaused?: (paused: boolean) => Promise<{ success: boolean; paused: boolean }>
  onTranscriptionPaused?: (callback: (data: { paused: boolean }) => void) => () => void
  /** 0..1, the louder of mic and call audio, sent to the notepad while it is open. */
  onMeetingAudioLevel?: (callback: (level: number) => void) => () => void
  /** Assist (electron/services/assist): the daily brief, You owe, Brief me, the catch-up, Last time. */
  assistGetDailyBrief?: (events: AssistEvent[]) => Promise<AssistDailyBrief>
  assistGetMeetingBrief?: (event: AssistEvent, opts?: { refresh?: boolean }) => Promise<{ ok: true; brief: AssistMeetingBrief } | { ok: false; error: string }>
  assistGetCatchUp?: () => Promise<AssistCatchUp | null>
  assistDismissCatchUp?: (key: string) => Promise<{ ok: boolean }>
  assistGetLiveRecap?: () => Promise<AssistLiveRecap>
  assistDismissLiveRecap?: () => Promise<{ ok: boolean }>
  onAssistLastTimeRecap?: (callback: (payload: AssistLiveRecap) => void) => () => void
  getCatchUpEnabled?: () => Promise<boolean>
  setCatchUpEnabled?: (on: boolean) => Promise<{ success: boolean; error?: string }>
  assistGetSender?: () => Promise<AssistSender>
  assistOpenMailDraft?: (url: string) => Promise<{ ok: boolean; error?: string }>
  /** The calendar reminder's "Running late": open that draft in the launcher. */
  onAssistReminderDraft?: (callback: (req: { kind: 'running_late' | 'no_show' | 'reschedule'; event: AssistEvent }) => void) => () => void
  meetingAutoStopTyping?: () => void
  /** A window's error, to diagnostics (src/lib/rendererErrorReport.mjs sends it; main reads it as untrusted). */
  logErrorToMain?: (payload: { source: 'boundary' | 'onerror' | 'unhandledrejection'; name: string; message: string; stack: string; componentStack: string }) => void
  /** The notes window (`?window=notes`): the overlay's Notes button, its own X. */
  notesWindowToggle?: () => Promise<{ open: boolean }>
  notesWindowClose?: () => Promise<{ success: boolean }>
  notesWindowIsOpen?: () => Promise<boolean>
  liveNotesMeetingInfo?: () => Promise<{ live: boolean; title: string | null; people: number; event?: { id: string; title: string | null; startTime: string | null; endTime: string | null; link: string | null } | null; attendees?: Array<{ email: string; name: string | null }>; selfEmail?: string | null; speakers?: { me: string; them: string } }>
  /** The notepad's title, typed by the user (the meeting is saved under it). */
  /** Copy text from the notepad (main's clipboard: the window is never focused). */
  notesWindowCopyText?: (text: string) => Promise<{ success: boolean }>
  /** Write the OS clipboard from main: the Windows overlay is never a focused
   *  document, which navigator.clipboard needs (src/lib/copyText.ts). */
  clipboardWriteText?: (text: string) => Promise<{ success: boolean }>
  liveNotesSetTitle?: (title: string) => Promise<{ success: boolean; title?: string | null }>
  /** The note template for the running (or next) meeting's notes (noteTemplates.ts); null clears. Pro or a live trial. */
  liveNotesSetTemplate?: (id: string | null) => Promise<{ success: boolean; error?: 'pro_required' | 'unknown_template' }>
  liveNotesGetTemplate?: () => Promise<string | null>
  /** The notepad's folder button: every folder and whether this meeting is in it (held until Stop saves it). */
  /** The calendar's events around now, for "Link a different event". */
  liveNotesCalendarCandidates?: () => Promise<Array<{ id: string; title: string; startTime: string; endTime: string; people: number }>>
  liveNotesLinkEvent?: (eventId: string | null) => Promise<{ success: boolean }>
  /** Add or remove a person on the linked event, for this meeting only. */
  liveNotesSetAttendees?: (change: { add?: string; remove?: string }) => Promise<{ success: boolean; error?: string }>
  getMeetingSurface?: () => Promise<'overlay' | 'notepad'>
  setMeetingSurface?: (surface: 'overlay' | 'notepad') => Promise<{ success: boolean; error?: string }>
  onNotesWindowVisibility?: (callback: (open: boolean) => void) => () => void
  /** The notes window's text and the meeting it belongs to. */
  liveNotesGetState?: () => Promise<{ phase: 'idle' | 'live' | 'ended'; meetingId: string | null; text: string }>
  /** Every change of the notes window's text (main keeps it with the meeting). */
  liveNotesSetText?: (text: string) => void
  onLiveNotesState?: (callback: (state: { phase: 'idle' | 'live' | 'ended'; meetingId: string | null; text?: string }) => void) => () => void
  /** "Open meeting" in the notes window: the launcher opens that meeting. */
  notesWindowOpenMeeting?: (meetingId: string) => Promise<{ success: boolean }>
  notesWindowOpenSavedMeeting?: (meetingId: string) => Promise<{ success: boolean; code?: string }>
  resumeMeeting?: (meetingId: string, request?: { audio?: { inputDeviceId: string | null; outputDeviceId: string | null }; doNotPersist?: boolean }) => Promise<{ success: boolean; error?: string; code?: string }>
  onLauncherOpenMeeting?: (callback: (meetingId: string) => void) => () => void
  /** Earlier versions of a meeting's notes, oldest first. */
  getMeetingNotesVersions?: (meetingId: string) => Promise<Array<{ id: number; label: string; createdAt: number; templateType: string | null; detailedSummary: any }>>
  /** Thumbs up / down on the notes shown (current: versionId null). */
  rateMeetingNotes?: (input: { meetingId: string; rating: 'up' | 'down'; comment?: string; versionId?: number | null }) => Promise<{ success: boolean }>
  getMeetingNotesRating?: (input: { meetingId: string; versionId?: number | null }) => Promise<{ rating: 'up' | 'down'; comment: string | null } | null>
  /** Compare two versions of the notes blind: A and B in a random order, named only after the pick. */
  compareMeetingNotesStart?: (input: { meetingId: string; versions: [number | 'current', number | 'current'] }) => Promise<{ id: string; a: any; b: any } | null>
  compareMeetingNotesPick?: (input: { id: string; choice: 'A' | 'B' | 'same'; reason?: string }) => Promise<{ choice: 'A' | 'B' | 'same'; saved: boolean; a: { version: 'current' | number; label: string; provider: string | null; model: string | null }; b: { version: 'current' | number; label: string; provider: string | null; model: string | null }; removed?: 'current' | number | null; promoted?: number | null } | null>
  onMeetingAutoStopNotice?: (callback: (data: { stopsAt: number | null }) => void) => () => void
  /** A notification's Start (a detected call, the calendar reminder), relayed by main to the launcher. */
  onMeetingStartRequest?: (callback: (req: { title?: string; calendarEventId?: string; via?: 'detected' | 'reminder' }) => void) => () => void
  getUpcomingEvents: () => Promise<Array<{ id: string; title: string; startTime: string; endTime: string; link?: string; source: 'google' | 'outlook' | 'apple' | 'ics'; attendees?: Array<{ email: string; name?: string; photoUrl?: string; response?: 'accepted' | 'declined' | 'tentative' | 'needsAction' }> }>>
  calendarRefresh: () => Promise<{ success: boolean; error?: string; fresh?: boolean }>

  // Auto-Update
  onUpdateAvailable: (callback: (info: any) => void) => () => void
  onUpdateDownloaded: (callback: (info: any) => void) => () => void
  onUpdateChecking: (callback: () => void) => () => void
  onUpdateNotAvailable: (callback: (info: any) => void) => () => void
  onUpdateError: (callback: (err: string) => void) => () => void
  onDownloadProgress: (callback: (progressObj: any) => void) => () => void
  restartAndInstall: () => Promise<void>
  checkForUpdates: () => Promise<void>
  downloadUpdate: () => Promise<void>
  getCanAutoUpdate: () => Promise<{ canAutoUpdate: boolean }>
  testReleaseFetch: () => Promise<{ success: boolean; error?: string }>

  // RAG (Retrieval-Augmented Generation) API
  ragQueryMeeting: (meetingId: string, query: string) => Promise<{ success?: boolean; fallback?: boolean; error?: string }>
  /** Its answer arrives as a chat answer's does (onGeminiStream…), tied to the card named here. */
  ragQueryLive: (query: string, clientRequestId?: string) => Promise<{ success?: boolean; fallback?: boolean; error?: string }>
  ragQueryGlobal: (query: string, scope?: { folderId?: string }) => Promise<{ success?: boolean; fallback?: boolean; error?: string }>
  ragCancelQuery: (options: { meetingId?: string; global?: boolean }) => Promise<{ success: boolean }>
  ragIsMeetingProcessed: (meetingId: string) => Promise<boolean>
  ragGetQueueStatus: () => Promise<{ pending: number; processing: number; completed: number; failed: number }>
  ragRetryEmbeddings: () => Promise<{ success: boolean }>
  onRAGStreamChunk: (callback: (data: { meetingId?: string; global?: boolean; chunk: string }) => void) => () => void
  onRAGStreamComplete: (callback: (data: { meetingId?: string; global?: boolean }) => void) => () => void
  onRAGStreamError: (callback: (data: { meetingId?: string; global?: boolean; error: string }) => void) => () => void

  // Donation API
  getDonationStatus: () => Promise<{ shouldShow: boolean; hasDonated: boolean; lifetimeShows: number }>;
  markDonationToastShown: () => Promise<{ success: boolean }>;
  setDonationComplete: () => Promise<{ success: boolean }>;

  // Keybind Management
  getKeybinds: () => Promise<Array<{ id: string; label: string; accelerator: string; isGlobal: boolean; defaultAccelerator: string }>>
  setKeybind: (id: string, accelerator: string) => Promise<boolean>
  resetKeybinds: () => Promise<Array<{ id: string; label: string; accelerator: string; isGlobal: boolean; defaultAccelerator: string }>>
  onKeybindsUpdate: (callback: (keybinds: Array<any>) => void) => () => void
  onKeybindRegistrationFailed: (callback: (data: { id: string; accelerator: string }) => void) => () => void
  onKeybindRegistrationSucceeded: (callback: (data: { id: string; accelerator: string }) => void) => () => void
  /** Snapshot of currently-failing registrations, for renderers that mount after the boot-time pass. */
  getKeybindRegistrationFailures: () => Promise<Array<{ id: string; accelerator: string }>>
  /** Issue #517: false = only Toggle Visibility stays OS-wide. */
  getGlobalShortcutsEnabled: () => Promise<boolean>
  /** Resolves to the value actually in effect. */
  setGlobalShortcutsEnabled: (enabled: boolean) => Promise<boolean>

  onGlobalShortcut: (callback: (data: { action: string }) => void) => () => void

  // CGEventTap-backed stealth typing (macOS only — graceful degradation elsewhere)
  stealthTapAvailable: () => Promise<boolean>
  stealthTapOpenSettings: () => Promise<void>
  stealthTapStop: () => Promise<void>
  stealthReadClipboard: () => Promise<string>
  stealthWriteClipboard: (text: string) => Promise<void>
  stealthTapStart: () => Promise<boolean>
  /** False on macOS when a composition IME (Pinyin/Hangul/Kanji/…) is
   *  enabled — the tap captures below the IME and breaks composition, so
   *  the renderer falls back to plain DOM focus on click. */
  stealthTapShouldAutoEngage: () => Promise<boolean>
  stealthTapRefreshIme: () => Promise<boolean>
  onStealthTapState: (cb: (state: { active: boolean; reason?: string; target?: 'overlay' | 'notes' }) => void) => () => void
  onStealthKeyCaptured: (cb: (ev: { keyCode: number; chars: string; flags: number; isKeyDown: boolean }) => void) => () => void

  // Profile Engine API
  profileUploadResume: (filePath: string) => Promise<{ success: boolean; error?: string }>
  // D3 (PROFILE_INTELLIGENCE_RESEARCH_AND_REDESIGN.md §15 R3): the backend
  // returns explicit readiness flags so the UI can poll "profile is USABLE"
  // (resume_profile_facts_ready) rather than the coarser hasProfile. Facts are
  // ready as soon as structured extraction is saved — NOT gated on embeddings/AOT.
  profileGetStatus: () => Promise<{
    hasProfile: boolean
    profileMode: boolean
    name?: string
    role?: string
    totalExperienceYears?: number
    resume_structured_extraction_complete?: boolean
    resume_profile_facts_ready?: boolean
    profileFactsReady?: boolean
    jd_structured_extraction_complete?: boolean
    jdFactsReady?: boolean
    aot_pipeline_running?: boolean
    extractionMode?: 'llm' | 'heuristic' | 'none'
  }>
  profileSetMode: (enabled: boolean) => Promise<{ success: boolean; error?: string }>
  profileDelete: () => Promise<{ success: boolean; error?: string }>
  // "Cue Cards": what the user says about themselves that no résumé states.
  profileGetOwnAnswers: () => Promise<{
    success: boolean;
    error?: string;
    questions: Array<{ key: string; label: string; hint: string; drafted: boolean; needsJob?: boolean; maxChars: number }>;
    answers: Array<{ key: string; text: string; status: 'draft' | 'saved'; updatedAt?: string }>;
    drafting: boolean;
  }>;
  profileSaveOwnAnswer: (key: string, text: string) => Promise<{ success: boolean; text?: string; error?: string }>;
  profileUseOwnAnswerDrafts: (keys?: string[]) => Promise<{ success: boolean; changed?: number; error?: string }>;
  profileDraftOwnAnswers: () => Promise<{ success: boolean; written?: string[]; error?: string }>;
  onProfileOwnAnswersUpdated: (callback: (data: { written: string[] }) => void) => () => void;
  profileGetProfile: () => Promise<any>
  repoBriefsList: () => Promise<RepoBriefsState>
  repoBriefsAdd: (url: string, projectName?: string) => Promise<({ success: true } & RepoBriefsState) | { success: false; error?: string; proRequired?: boolean }>
  repoBriefsRemove: (key: string) => Promise<{ success: boolean } & Partial<RepoBriefsState>>
  repoBriefsRefresh: (key: string) => Promise<{ success: boolean; error?: string } & Partial<RepoBriefsState>>
  onRepoBriefsUpdated: (callback: (data: RepoBriefsState) => void) => () => void
  profileGetCompanyDossier: () => Promise<any | null>
  profileSelectFile: () => Promise<{ success?: boolean; cancelled?: boolean; filePath?: string; error?: string }>

  // JD & Research API
  profileUploadJD: (filePath: string) => Promise<{ success: boolean; error?: string }>
  profileDeleteJD: () => Promise<{ success: boolean; error?: string }>
  // forceRefresh omitted/false serves the cached dossier the JD-upload AOT run
  // already paid for; only the explicit Refresh pill passes true. Must stay in
  // sync with the declaration in electron/preload.ts — this is the copy the
  // renderer typechecks against.
  profileResearchCompany: (companyName: string, forceRefresh?: boolean) => Promise<{ success: boolean; dossier?: any; error?: string; searchQuotaExhausted?: boolean }>
  profileGenerateNegotiation: (force?: boolean) => Promise<{ success: boolean; script?: any; error?: string }>
  profileGenerateCoverLetter: (force?: boolean) => Promise<{ success: boolean; letter?: any; error?: string }>
  profileGetNegotiationState: () => Promise<{ success: boolean; state?: any; isActive?: boolean; error?: string }>
  profileResetNegotiation: () => Promise<{ success: boolean; error?: string }>

  // Tavily Search API
  setTavilyApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>

  // Dynamic Model Discovery & Live Catalog
  fetchProviderModels: (provider: 'gemini' | 'groq' | 'openai' | 'claude' | 'deepseek' | 'nvidia_nim' | 'openrouter' | 'fluxion' | 'agentrouter' | 'opencode', apiKey: string) => Promise<{ success: boolean; models?: {id: string, label: string}[]; error?: string }>
  onLiveCatalogUpdated: (callback: (data: { provider?: string; models?: { id: string; label: string }[] }) => void) => () => void
  setProviderPreferredModel: (provider: 'gemini' | 'groq' | 'openai' | 'claude' | 'deepseek' | 'nvidia_nim' | 'openrouter' | 'fluxion' | 'agentrouter' | 'litellm' | 'ninerouter' | 'opencode', modelId: string) => Promise<void>

  // License Management
  licenseActivate: (key: string) => Promise<{ success: boolean; error?: string }>
  licenseCheckPremium: () => Promise<boolean>
  /** packProPaused / packProPausedBy: a Pro pack whose Pro is paused because a provider is off Natively API. */
  licenseGetDetails: () => Promise<{ isPremium: boolean; plan?: string; provider?: string; packProPaused?: 'ai' | 'stt' | 'both'; packProPausedBy?: { model: boolean; fast: boolean; stt: boolean } | null }>
  /** Moves the AI model, Fast Response and speech-to-text back to Natively API so a paused pack's Pro comes back. success: Pro is on now. */
  licenseResumePackPro: () => Promise<{ success: boolean; isPremium: boolean; packProPaused: 'ai' | 'stt' | 'both' | null; packProPausedBy: { model: boolean; fast: boolean; stt: boolean } | null }>
  /** Async startup check — calls Dodo validate endpoint to detect server-side revocations. */
  licenseCheckPremiumAsync: () => Promise<boolean>
  getDiagnosticReportPreview: () => Promise<{ preview: string }>
  sendDiagnosticReport: () => Promise<{ ok: true; ref: string } | { ok: false; error: 'network' | 'unavailable' | 'rate_limited' | 'rejected' }>
  getLastConnectionNotice: () => Promise<{ verdict: string; message: string; healed: boolean; at: number } | null>
  onConnectDiagnosis: (callback: (data: { verdict: string; message: string; healed: boolean }) => void) => () => void
  onLicenseStatusChanged: (callback: (data: { isPremium: boolean, plan?: string }) => void) => () => void
  /** A Pro pack ran out during a meeting (main: PackMeetingClock). */
  onPackEnded?: (cb: (data: { reason: string | null }) => void) => () => void
  onPackRenewed?: (cb: () => void) => () => void
  licenseDeactivate: () => Promise<void>
  licenseGetHardwareId: () => Promise<string>

  // Overlay Opacity (Stealth Mode)
  setOverlayOpacity: (opacity: number) => Promise<void>;
  onOverlayOpacityChanged: (callback: (opacity: number) => void) => () => void;
  setLauncherOpacityPreview: (active: boolean) => Promise<void>;

  // Verbose / Debug Logging
  getVerboseLogging: () => Promise<boolean>;
  setVerboseLogging: (enabled: boolean) => Promise<{ success: boolean }>;
  getUsageStatistics: () => Promise<boolean>;
  setUsageStatistics: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  exportDebugLogs: () => Promise<{ success: boolean; path?: string; files?: string[]; error?: string }>;

  // Windows shortcut guard — the always-on WH_KEYBOARD_LL hook that swallows
  // and self-dispatches Natively's own chords. Default on; an explicit false is
  // the opt-out for EDR/AV-sensitive setups. No-op off Windows.
  getStealthShortcutGuard: () => Promise<boolean>;
  setStealthShortcutGuard: (enabled: boolean) => Promise<{ success: boolean }>;

  // macOS "Hide Dock icon" (#786): hides only the Dock tile; the menu-bar icon
  // and normal (detectable) behaviour stay. Windows has no Dock: the getter
  // reports false and the setter returns { success: false, error: 'unsupported_platform' }.
  getHideDockIcon: () => Promise<boolean>;
  setHideDockIcon: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;

  // Ambient AI Chat — when enabled, meetings run without mic/system audio capture
  getAmbientChatEnabled: () => Promise<boolean>;
  setAmbientChatEnabled: (enabled: boolean) => Promise<{ success: boolean }>;
  // The running meeting captures no audio (started with Ambient AI Chat on)
  getMeetingAudioCapture?: () => Promise<{ withoutAudio: boolean }>;
  onMeetingAudioCapture?: (callback: (data: { withoutAudio: boolean }) => void) => () => void;
  getAutoAnswerEnabled: () => Promise<boolean>;
  setAutoAnswerEnabled: (enabled: boolean) => Promise<{ success: boolean; error?: string; message?: string }>;
  getAutoAnswerAccess: () => Promise<{ available?: boolean; allowed: boolean; basis: 'pro' | 'sharing' | 'none'; uploads: boolean; consent: { version: number; grantedAt: string } | null; enabled: boolean }>;
  setAutoAnswerTrainingConsent: (granted: boolean) => Promise<{ success: boolean; error?: string }>;
  getAutoAnswerOffer: () => Promise<'paid' | 'free' | null>;
  acceptAutoAnswerOffer: (shown: 'paid' | 'free', share: boolean) => Promise<{ success: boolean; error?: string }>;
  closeAutoAnswerOffer: (never: boolean) => Promise<{ success: boolean }>;
  onAutoAnswerOfferChanged: (callback: (offer: 'paid' | 'free' | null) => void) => () => void;
  onAutoAnswerAccessRequired: (callback: (info: { reason: string }) => void) => () => void;
  /** A Pro mode switched off, or trial data removed, without Pro (services/proStandDownNotice.ts); null when it is gone. */
  onProStandDownNotice: (callback: (notice: { modeName: string | null; pack: 'ai' | 'stt' | 'both' | null; removedResume: boolean; removedJd: boolean; at: number } | null) => void) => () => void;
  /** The overlay's banner for it was closed or acted on. */
  proStandDownNoticeSeen: () => Promise<{ success: boolean }>;
  /** One of the user's own AI keys was refused for good (LLMHelper.onOwnKeyRefused). */
  onOwnKeyRefused: (callback: (info: { provider: 'gemini' | 'groq' | 'openai' | 'deepseek' | 'claude'; reason: 'no_credit' | 'invalid' }) => void) => () => void;
  // The on-device Auto Answer model: paid download (API keys + Pro) and its before/after card.
  getAutoAnswerModelStatus?: () => Promise<{ install: AutoAnswerModelInstall; savings: AutoAnswerModelSavings; judgeViaNatively?: boolean }>;
  installAutoAnswerModel?: () => Promise<{ install: AutoAnswerModelInstall; savings: AutoAnswerModelSavings; judgeViaNatively?: boolean }>;
  removeAutoAnswerModel?: () => Promise<{ install: AutoAnswerModelInstall; savings: AutoAnswerModelSavings; judgeViaNatively?: boolean }>;
  onAutoAnswerModelProgress?: (callback: (install: AutoAnswerModelInstall) => void) => () => void;
  getDirectAssistEnabled: () => Promise<boolean>;
  setDirectAssistEnabled: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  onDirectAssistEnabledChanged: (callback: (enabled: boolean) => void) => () => void;

  getCodeVerification: () => Promise<boolean>;
  setCodeVerification: (enabled: boolean) => Promise<{ success: boolean }>;
  getMeetingRetention: () => Promise<'forever' | '7d' | '30d' | 'never'>;
  setMeetingRetention: (retention: 'forever' | '7d' | '30d' | 'never') => Promise<{ success: boolean; error?: string }>;
  onMeetingRetentionChanged: (callback: (retention: 'forever' | '7d' | '30d' | 'never') => void) => () => void;
  getProviderDataScopes: () => Promise<{ transcript?: boolean; screenshots?: boolean; reference_files?: boolean; profile_history?: boolean; embeddings?: boolean; post_call_summary?: boolean }>;
  setProviderDataScopes: (scopes: { transcript?: boolean; screenshots?: boolean; reference_files?: boolean; profile_history?: boolean; embeddings?: boolean; post_call_summary?: boolean }) => Promise<{ success: boolean; error?: string }>;
  onProviderDataScopesChanged: (callback: (scopes: { transcript?: boolean; screenshots?: boolean; reference_files?: boolean; profile_history?: boolean; embeddings?: boolean; post_call_summary?: boolean }) => void) => () => void;
  getScreenshotDisplay: () => Promise<{
    preference: string;
    displays: Array<{ id: number; number: number; name: string; width: number; height: number; primary: boolean }>;
  }>;
  setScreenshotDisplay: (preference: string) => Promise<{ success: boolean; error?: string }>;
  /** Settings › Overlay › Answer length. get: what answers use now (Smart without Pro). */
  getAnswerLength: () => Promise<{ value: 'shorter' | 'smart' | 'longer'; setByRealtimePrompt?: boolean }>;
  setAnswerLength: (value: 'shorter' | 'smart' | 'longer') => Promise<{ success: boolean; error?: string; message?: string }>;
  cropperPickDisplay: () => void;
  cropperDrag: (active: boolean) => void;
  cropperReady: () => void;
  getScreenUnderstandingMode: () => Promise<'vision_first' | 'vision_only' | 'private_vision'>;
  setScreenUnderstandingMode: (mode: 'vision_first' | 'vision_only' | 'private_vision') => Promise<{ success: boolean; error?: string }>;
  onScreenUnderstandingModeChanged: (callback: (mode: 'vision_first' | 'vision_only' | 'private_vision') => void) => () => void;
  getTechnicalInterviewVisionFirst: () => Promise<boolean>;
  setTechnicalInterviewVisionFirst: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  onTechnicalInterviewVisionFirstChanged: (callback: (enabled: boolean) => void) => () => void;
  /** @deprecated alias retained for older renderer builds — maps to technicalInterviewVisionFirst */
  getTechnicalInterviewDirectVision: () => Promise<boolean>;
  /** @deprecated alias retained for older renderer builds — maps to technicalInterviewVisionFirst */
  setTechnicalInterviewDirectVision: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  /** @deprecated alias retained for older renderer builds — maps to technicalInterviewVisionFirstChanged */
  onTechnicalInterviewDirectVisionChanged: (callback: (enabled: boolean) => void) => () => void;
  getLogFilePath: () => Promise<string | null>;
  openLogFile: () => Promise<{ success: boolean; error?: string }>;

  // Onboarding & gate persistent backup flags
  onboardingGetFlags: () => Promise<{
    seenStartup: boolean;
    seenProfileOnboarding: boolean;
    seenModesOnboarding: boolean;
    permsShown: boolean;
  }>;
  onboardingSetFlag: (
    key: 'seenStartup' | 'seenProfileOnboarding' | 'seenModesOnboarding' | 'permsShown',
    value: boolean,
  ) => Promise<{ success: boolean; error?: string }>;
  /** The permissions card's closes while a permission is missing (src/lib/permissionsCardPolicy.mjs). */
  permissionsCardGet: () => Promise<{ dismissals: number; lastDismissedAt: number | null }>;
  permissionsCardRecord: (event: 'dismissed' | 'granted') => Promise<{ success: boolean; error?: string; record?: { dismissals: number; lastDismissedAt: number | null } }>;
  /** First-run guide (src/lib/onboarding/firstRunGuide.mjs): state lives in main, every window follows it. */
  guideGet: () => Promise<import('../lib/onboarding/firstRunGuide.mjs').GuideState>;
  guideDispatch: (event: import('../lib/onboarding/firstRunGuide.mjs').GuideEvent) => Promise<import('../lib/onboarding/firstRunGuide.mjs').GuideState>;
  onGuideChanged: (cb: (state: import('../lib/onboarding/firstRunGuide.mjs').GuideState) => void) => () => void;
  /** First-launch shortcut tour: taught shortcuts become practice presses. */
  onboardingSetShortcutTour: (active: boolean) => Promise<{ success: boolean }>;
  onOnboardingTourShortcut: (callback: (actionId: string) => void) => () => void;

  // Arch
  getArch: () => Promise<string>;
  getOsVersion: () => Promise<string>;

  // Cropper API
  cropperConfirmed: (bounds: { x: number; y: number; width: number; height: number }) => void;
  cropperCancelled: () => void;
  /** Launcher only: the boot reveal animation has fully landed, so main can
   *  restore this window's background throttling. */
  notifyLauncherRevealComplete: () => void;
  /** Overlay only: its listeners are there. */
  notifyOverlayListens: () => void;
  onResetCropper: (callback: (data: { hudPosition: { x: number; y: number } }) => void) => () => void;

  // Platform
  platform: NodeJS.Platform;

  // Skills
  skillsRefresh: () => Promise<SkillSummary[]>;
  skillsOpenFolder: () => Promise<{ success: boolean; path: string; error?: string }>;
  /** Picks a SKILL.md through main's (capture-guarded) dialog; returns skills:upload's payload. */
  skillsPickFile?: () => Promise<{ canceled: boolean; error?: string; payload?: { kind: 'file'; filename: string; contentBase64: string } }>;
  // Per-skill management: hard-delete. Built-ins are refused inside the
  // manager. Enable/disable is intentionally NOT exposed on the renderer —
  // users who don't want a skill delete it instead.
  skillsDelete: (id: string) => Promise<{ success: boolean; error?: string }>;
  /** "Use in every answer": the skill rides every live and typed answer without its /name. */
  skillsSetAlwaysOn?: (id: string, alwaysOn: boolean) => Promise<{ success: boolean; error?: string }>;
  // Skill upload — step-3 wiring. `skillsUpload(payload, { autoInstall: true })`
  // is a one-shot validate+install; `skillsPreview(payload)` always sets
  // `autoInstall: false` so the renderer can show a confirm card first.
  skillsUpload: (
    payload: SkillUploadPayload,
    opts?: { autoInstall?: boolean }
  ) => Promise<UploadSkillOutcome>;
  skillsPreview: (payload: SkillUploadPayload) => Promise<UploadSkillOutcome>;

  // Phone Mirror
  phoneMirrorGetInfo: () => Promise<PhoneMirrorInfo>;
  phoneMirrorEnable: (exposeOnLan: boolean) => Promise<PhoneMirrorInfo | { error: string }>;
  phoneMirrorDisable: () => Promise<{ success: true }>;
  phoneMirrorSetLan: (exposeOnLan: boolean) => Promise<PhoneMirrorInfo | { error: string }>;
  phoneMirrorRotateToken: () => Promise<PhoneMirrorInfo | { error: string }>;
  phoneMirrorSetKeepDesktopHidden: (enabled: boolean) => Promise<PhoneMirrorInfo | { error: string }>;
  // Arm the 60s one-click pairing window for the companion browser extension.
  phoneMirrorArmExtension: () => Promise<{ armedMs: number } | { error: string }>;
  phoneMirrorListTabs: () => Promise<{ tabs: Array<{ id: number; title: string; url: string }>; error?: string }>;
  phoneMirrorCaptureTab: (tabId: number) => Promise<{ ok: boolean; reason?: string }>;
  // Smart Browser Context v2 — pre-answer auto-context pull. Resolves attached:true
  // when a coding page was auto-attached (arrives via onDomContextReceived), else
  // attached:false (answer proceeds without browser context).
  phoneMirrorRequestAutoContext: () => Promise<{ attached: boolean; reason?: string; category?: string }>;
  // Phone Mirror shows the overlay's attached-screenshot tray and, once a
  // question is sent, the screenshots it was sent with. Overlay window only.
  phoneMirrorSetAttachments?: (items: Array<{ path: string; preview: string }>) => void;
  phoneMirrorImagesSent?: (id: string, paths: string[]) => void;
  // Phone Mirror's Speak chip reads Stop while the overlay's Speak button records.
  phoneMirrorSetRecording?: (active: boolean) => void;
  onPhoneMirrorDetach?: (callback: (data: { path: string }) => void) => () => void;
  // Smart Browser Context v2 — auto-capture settings.
  browserContextGetSettings: () => Promise<BrowserContextSettings | { error: string }>;
  browserContextSetSettings: (
    patch: Partial<{
      browserAutoDetectCoding: boolean;
      browserAutoAttachCoding: boolean;
      browserAskBeforeUnknown: boolean;
      browserAiClassifierEnabled: boolean;
      browserAutoDetectJobDescriptions: boolean;
      browserAutoDetectDeveloperDocs: boolean;
      browserExperimentalFullPageCapture: boolean;
    }>,
  ) => Promise<BrowserContextSettings | { error: string }>;
  onPhoneMirrorStatus: (callback: (info: PhoneMirrorInfo) => void) => () => void;
  onPhoneMirrorIncomingChat: (
    callback: (data: { message: string; streamId: string }) => void,
  ) => () => void;
  onDomContextReceived: (
    callback: (dom: string, meta?: DomCaptureMeta, envelope?: ContextEnvelope) => void,
  ) => () => void;
  // The Cmd/Ctrl+Shift+Y page capture fell back to a screenshot; the notice
  // says why so the overlay can surface it. Mirrors PageCaptureFallbackNotice
  // in electron/services/pageCaptureFallback.ts.
  onPageCaptureFallback: (
    callback: (notice: PageCaptureFallbackNotice) => void,
  ) => () => void;
  // A ⌘/Ctrl+Y page capture just started (in flight). The next answer request
  // waits briefly for its delivery instead of racing past it.
  onPageCaptureStarted: (callback: () => void) => () => void;
}

/**
 * Why a page capture (Cmd/Ctrl+Shift+Y) fell back to a screenshot. Mirrors
 * electron/services/pageCaptureFallback.ts (main is the canonical source).
 */
export interface PageCaptureFallbackNotice {
  kind: 'not-connected' | 'needs-host-permission' | 'timeout' | 'no-tab' | 'error' | 'formulas';
  label: string;
  detail: string;
  reason: string;
}

/**
 * Metadata sent by the companion extension with a captured page; drives the
 * optional "Page context" chip. Mirrors DomCaptureMeta in PhoneMirrorService.
 */
export interface DomCaptureMeta {
  title?: string;
  url?: string;
  source?: string;
  pageType?: string;
  firstLine?: string;
}

/* ─────────────── Smart Browser Context v2 (RENDERER mirror) ───────────────
 * Duplicated per subsystem (the extension package + electron compile separately
 * and can't share a file). Canonical source: natively-browser/src/capture/types.ts;
 * desktop mirror: electron/services/browser-context/types.ts. A drift-guard test
 * in each suite string-compares the union literals across all three copies. Keep
 * these in sync when editing a union.
 */
export type BrowserContextCategory =
  | 'coding_problem'
  | 'coding_editor'
  | 'interview_assessment'
  | 'developer_docs'
  | 'job_description'
  | 'google_docs_visible'
  | 'notes'
  | 'article'
  | 'email'
  | 'chat'
  | 'banking'
  | 'auth'
  | 'unknown';

export type AutoPolicy =
  | 'auto'
  | 'auto_if_high_confidence'
  | 'ask'
  | 'manual'
  | 'blocked';

export type BrowserContextSensitivity = 'low' | 'medium' | 'high' | 'critical';

export type ClassificationConfidence = 'high' | 'medium' | 'low';

export type CaptureMode = 'auto' | 'manual' | 'selected_text' | 'screenshot_fallback';

export type ExtractionSource =
  | 'platform-selector'
  | 'embedded-state'
  | 'editor-dom'
  | 'selection'
  | 'readability'
  | 'innerText'
  | 'screenshot';

/**
 * The structured capture the desktop forwards to the overlay alongside the
 * legacy `dom` string. `payload` is category-specific (coding problem, notes,
 * developer docs, …); the renderer only needs the meta + category to render a
 * richer chip and thread the envelope back into the answer request.
 */
export interface ContextEnvelope<TPayload = unknown> {
  envelopeVersion: 1;
  contextId: string;
  source: 'browser_extension';
  captureMode: CaptureMode;
  category: BrowserContextCategory;
  sensitivity: BrowserContextSensitivity;
  confidence: ClassificationConfidence;
  meta: {
    platform?: string;
    title?: string;
    host?: string;
    url?: string;
    urlHash?: string;
    capturedAt: number;
    charCount: number;
    extractionSource: ExtractionSource;
    /** True when the extractor missed the essential fields for this category. */
    partial?: boolean;
    /** Which essential fields were missing (drives the chip hint). */
    missing?: string[];
  };
  payload: TPayload;
}

export interface CodingProblemPayload {
  platform?: string;
  problemTitle?: string;
  problemStatement?: string;
  inputFormat?: string;
  outputFormat?: string;
  examples?: string;
  constraints?: string;
  starterCode?: string;
  visibleCode?: string;
  language?: string;
  selectedText?: string;
  /** What the page showed for the last run of the code (#646), as a labelled RUN RESULT section. */
  runResult?: string;
}

export interface NotesPayload {
  editorType:
    | 'google_docs'
    | 'notion'
    | 'textarea'
    | 'contenteditable'
    | 'prosemirror'
    | 'unknown';
  selectedText?: string;
  visibleText?: string;
}

export interface DeveloperDocsPayload {
  title?: string;
  headings?: string[];
  mainText?: string;
  codeBlocks?: string[];
  publicUrl?: string;
}

/** Resolved Smart Browser Context auto-capture settings (defaults applied). */
export interface BrowserContextSettings {
  autoDetectCoding: boolean;
  autoAttachCoding: boolean;
  askBeforeUnknown: boolean;
  aiClassifierEnabled: boolean;
  autoDetectJobDescriptions: boolean;
  autoDetectDeveloperDocs: boolean;
  experimentalFullPageCapture: boolean;
}

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  source: 'builtin' | 'userData';
  enabled: boolean;
  alwaysOn?: boolean; // "Use in every answer" (Settings › Skills)
}

// ---------------------------------------------------------------------------
// Skill upload — step-3 wiring. Mirrors electron/services/skills/SkillValidator.ts
// and electron/services/skills/SkillUploader.ts exactly. Renderers MUST only
// consume these through the IPC bridge (no direct imports from electron/*).
// ---------------------------------------------------------------------------

export type SkillValidationField =
  | 'name'
  | 'description'
  | 'instructions'
  | 'structure'
  | 'yaml'
  | 'name_collision'
  | 'size';

export interface SkillValidationError {
  field: SkillValidationField;
  code: string;
  message: string;
  conflictingId?: string;
}

export interface SkillUploadFile {
  path: string;
  contentBase64: string;
}

export interface SkillUploadPreview {
  id: string;
  name: string;
  description: string;
  instructionsPreview: string;
  referenceCount: number;
  assetCount: number;
  scriptCount: number;
  otherCount: number;
  totalBytes: number;
  fileTree: string[];
  sourceFolderName?: string;
}

export type SkillUploadPayload =
  | { kind: 'file'; filename: string; contentBase64: string }
  | { kind: 'folder'; files: SkillUploadFile[] };

export type UploadSkillOutcome =
  | { stage: 'validated'; preview: SkillUploadPreview }
  | { stage: 'installed'; preview: SkillUploadPreview; skill: SkillSummary; installedPath: string }
  | { stage: 'failed'; errors: SkillValidationError[]; preview?: SkillUploadPreview };
// (The `failed` branch carries an optional `preview` when validation
// succeeded but install failed, so the renderer can keep showing the
// preview card alongside the install-time error message.)

export interface PhoneMirrorInfo {
  running: boolean;
  enabled: boolean;
  exposeOnLan: boolean;
  port: number;
  loopbackUrl: string | null;
  primaryUrl: string | null;
  lanUrls: string[];
  /** Phone (LAN) token — embedded in the QR/pairing URL. Not the extension token. */
  token: string | null;
  /** Loopback-scoped extension token — used for the manual `port:extToken` pairing string. */
  extToken: string | null;
  qrDataUrl: string | null;
  clients: number;
  extensionConnected: boolean;
  /** Epoch ms of the last successful one-click extension pair this session (0 = none). */
  extPairedAt?: number;
  /** Resolved bind host — '127.0.0.1' for loopback-only, '0.0.0.0' when LAN-exposed. */
  bindAddress: string;
  /** Phone-only output (#878): keep the desktop overlay hidden while a phone is connected. */
  keepDesktopHidden?: boolean;
}

// ── Folders, tags, People, Companies (electron/services/organise) ──────────
export type OrganiseRuleKind = 'title' | 'attendee' | 'mode'
export interface OrganiseFolder {
  id: string
  name: string
  position: number
  meetingCount: number
  rules: Array<{ kind: OrganiseRuleKind; value: string }>
  /** When "Apply to past meetings" was offered for the current rules; null while still open. */
  pastOfferedAt: number | null
}
export interface OrganiseTag { id: number; name: string; meetingCount: number }
export interface OrganiseMeetingRow { id: string; title: string; date: string; duration: string; summary: string; summaryStatus?: string }
export interface OrganisePerson {
  id: string
  name: string
  email: string | null
  title: string | null
  company: string | null
  companyDomain: string | null
  meetingCount: number
  lastMetAt: string | null
}
export interface OrganiseMeetingRef { id: string; title: string; date: string; startMs: number }
export interface OrganiseActionItem { text: string; owner?: string; deadline?: string; meetingId: string; meetingTitle: string; date: string }
export interface OrganiseFact {
  id: number
  kind: 'title' | 'company'
  value: string
  quote: string
  status: 'suggested' | 'accepted' | 'dismissed'
  meetingId: string
  meetingTitle: string
}
export interface OrganisePersonDetail extends OrganisePerson {
  notes: string | null
  titleSource: string | null
  companySource: string | null
  meetings: OrganiseMeetingRef[]
  openActionItems: OrganiseActionItem[]
  lastMet: { meetingId: string; title: string; date: string; recap: string } | null
  suggestions: OrganiseFact[]
}
export interface OrganiseCompany { domain: string; name: string; peopleCount: number; meetingCount: number; lastMetAt: string | null }
export interface OrganiseCompanyDetail extends OrganiseCompany {
  description: string | null
  descriptionSource: string | null
  notes: string | null
  people: OrganisePerson[]
  meetings: OrganiseMeetingRef[]
  openActionItems: OrganiseActionItem[]
}
export interface OrganiseApi {
  /** Older meetings were indexed in the background; refresh People / Companies. Returns the unsubscribe. */
  onPeopleIndexed?: (callback: () => void) => () => void
  listFolders: () => Promise<OrganiseFolder[]>
  createFolder: (name: string) => Promise<OrganiseFolder | null>
  renameFolder: (id: string, name: string) => Promise<boolean>
  deleteFolder: (id: string) => Promise<boolean>
  setFolderRules: (id: string, rules: Array<{ kind: OrganiseRuleKind; value: string }>) => Promise<{ saved: Array<{ kind: OrganiseRuleKind; value: string }>; offerPast: boolean } | null>
  applyFolderRulesToPast: (id: string) => Promise<{ added: number }>
  dismissPastOffer: (id: string) => Promise<boolean>
  getMeeting: (meetingId: string) => Promise<{ folderIds: string[]; tags: string[] }>
  setMeetingFolder: (meetingId: string, folderId: string, inFolder: boolean) => Promise<boolean>
  setMeetingTags: (meetingId: string, tags: string[]) => Promise<string[] | null>
  listMeetings: (filter: { folderId?: string; tag?: string }) => Promise<OrganiseMeetingRow[]>
  listTags: () => Promise<OrganiseTag[]>
  listPeople: (query?: string) => Promise<OrganisePerson[]>
  getPerson: (id: string) => Promise<OrganisePersonDetail | null>
  updatePerson: (id: string, patch: { name?: string; title?: string; company?: string; notes?: string }) => Promise<boolean>
  resolveFact: (factId: number, accept: boolean) => Promise<boolean>
  listCompanies: (query?: string) => Promise<OrganiseCompany[]>
  getCompany: (domain: string) => Promise<OrganiseCompanyDetail | null>
  updateCompany: (domain: string, patch: { name?: string; description?: string; descriptionSource?: 'user' | 'drafted'; notes?: string }) => Promise<boolean>
  draftCompanyDescription: (domain: string) => Promise<{ text: string | null; reason?: 'no-notes' | 'not-enough' | 'failed' | 'not-allowed' }>
}

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
