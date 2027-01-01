import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import type { SkillUploadPayload } from './services/skills/SkillValidator';
import type { NativelyUsageResponse, NativelyPlansResponse, NativelyPackKeyState } from '../src/types/nativelyUsage';
import type { LastCheckout } from '../src/types/lastCheckout';
import type { OpenedCheckout } from '../src/types/openedCheckout';
import type { SavedKeyKinds } from '../src/types/savedKeyKinds';
import type { MeetingOutputsApi } from '../src/types/meetingOutputs';
import type { ConnectorsApi } from '../src/types/connectors';
import type { AutoAnswerModelInstall, AutoAnswerModelSavings } from './premium/autoAnswer';
type AutoAnswerModelState = { install: AutoAnswerModelInstall; savings: AutoAnswerModelSavings; judgeViaNatively?: boolean };
import { PAGE_CAPTURE_FALLBACK_CHANNEL, PAGE_CAPTURE_STARTED_CHANNEL, type PageCaptureFallbackNotice } from './services/pageCaptureFallback';
import type { CalendarSourceId as CalendarSourceIdInfo, CalendarSourceStatus as CalendarSourceStatusInfo } from './services/calendar/providers/types';

// Out of sight for a while: images, program text and empty heap room go (utils/hiddenPageMemory.ts).
ipcRenderer.on('release-page-memory', () => webFrame.clearCache());

/**
 * Metadata the companion extension sends with a captured page (drives the
 * optional "Page context" chip). Mirrors DomCaptureMeta in PhoneMirrorService.
 */
interface DomCaptureMeta {
  title?: string;
  url?: string;
  source?: string;
  pageType?: string;
  firstLine?: string;
}

type DirectAssistSource = 'typed' | 'stt' | 'screenshot';

interface DirectAssistRequest {
  requestId: string;
  source: DirectAssistSource;
  currentRequest: string;
  skillId?: string;
  manualContext?: string;
  referenceContext?: string;
  pageContext?: { dom?: string; ocr?: string; url?: string; title?: string } | null;
  history?: Array<{
    role: 'user' | 'assistant'
    content: string
    /** Screenshots that turn was sent with, so a follow-up question can still
     *  see them. Main re-validates each path and silently skips any the
     *  screenshot queue has unlinked. */
    imagePaths?: string[]
  }>;
  transcript?: string;
  imagePaths?: string[];
  requestedLanguage?: string;
  requestedFormat?: string;
  maxContextChars?: number;
}

interface DirectAssistError {
  code: string;
  message: string;
  retryable: boolean;
  /** HTTP status of the failure, when the provider gave one. */
  status?: number;
  /** The provider's own explanation: one line, keys removed, capped in main. */
  detail?: string;
  /** The provider was never reached (offline, connection refused). */
  unreachable?: boolean;
  /** Every provider tried, when more than one was and none answered. */
  attempts?: Array<{
    provider: string;
    model: string;
    reason: string;
    status?: number;
    detail?: string;
    unreachable?: boolean;
    waitedMs: number;
  }>;
}

type DirectAssistEvent =
  | { type: 'start'; requestId: string; provider: string; model: string; trimmedFields: string[]; shortenedFields: string[] }
  | { type: 'delta'; requestId: string; sequence: number; text: string }
  | {
      type: 'provider_switch';
      requestId: string;
      /** SNAPSHOT of the delta counter, never a slot of its own — always 0. */
      sequence: number;
      from: { provider: string; model: string };
      to: { provider: string; model: string };
      reason: string;
      status?: number;
      detail?: string;
      /** How long `from` was given, retries included. */
      waitedMs: number;
      unreachable?: boolean;
    }
  | { type: 'done'; requestId: string; sequence: number; provider: string; model: string; fullText?: string }
  | { type: 'error'; requestId: string; sequence: number; partial: boolean; error: DirectAssistError }
  | { type: 'cancel'; requestId: string; sequence: number };

// Types for the exposed Electron API
/** A resumed meeting's earlier answer, for the overlay's chat (services/meeting/meetingResume.ts ResumedChatEntry). */
interface SessionResumedChatEntry {
  type: string;
  timestamp: number;
  question: string;
  answer: string;
  source?: string;
  synthetic?: boolean;
  hasImages?: boolean;
}

/** A blind notes comparison after the pick: which version was A, which was B. */
interface NotesComparePickResult {
  choice: 'A' | 'B' | 'same';
  saved: boolean;
  a: { version: 'current' | number; label: string; provider: string | null; model: string | null };
  b: { version: 'current' | number; label: string; provider: string | null; model: string | null };
  /** The version the pick deleted ('current': an earlier winner became the notes), or null. */
  removed?: 'current' | number | null;
  promoted?: number | null;
}

/** services/meetingDetection/meetingOffer.ts MeetingOfferView. */
interface MeetingOfferPayload {
  id: string;
  title: string | null;
  app: string;
  body: string;
  autoStartAt: number | null;
}

/** What a window sends when its code fails (src/lib/rendererErrorReport.mjs). Main reads it as untrusted (telemetry/rendererErrorsCore.mjs). */
type RendererErrorPayload = { source: 'boundary' | 'onerror' | 'unhandledrejection'; name: string; message: string; stack: string; componentStack: string };

type RepoBriefsState = { repos: import('./services/repoBrief/RepoBriefManager').RepoBriefView[]; suggestions: import('./services/repoBrief/githubRepoLinks').RepoSuggestion[]; max: number };

interface ElectronAPI {
  updateContentDimensions: (dimensions: { width: number; height: number }) => Promise<void>;
  updateContentDimensionsCentered: (dimensions: {
    width: number;
    height: number;
  }) => Promise<{ width: number; height: number } | undefined>;
  sendOverlayUiState: (state: Record<string, unknown>) => Promise<void>;
  onOverlayUiState: (callback: (state: Record<string, unknown>) => void) => () => void;
  getOverlayUiState: () => Promise<Record<string, unknown> | null>;
  sendOverlayToggleAnchor: (payload: { panelRight: number; panelLeft?: number }) => Promise<void>;
  overlayResizeEnvelope: (
    payload:
      | { phase: 'begin'; drag?: { direction: string; startWidth: number; startHeight: number; minWidth: number; minHeight: number; panelLeft: number } }
      | { phase: 'end'; final?: { width: number; height: number } },
  ) => Promise<{ width: number; height: number } | undefined>;
  setOverlayHoverInteractive: (interactive: boolean, source?: 'probe', idleMs?: number) => Promise<void>;
  onOverlayHoverReset: (callback: () => void) => () => void;
  onOverlayHoverProbe: (callback: (point: { x: number; y: number }) => void) => () => void;
  dismissOverlayPopovers: (opts?: { settings?: boolean; model?: boolean }) => Promise<void>;
  sendOverlayUiAction: (action: { type: string }) => Promise<void>;
  sendOverlayGroupDrag: (delta: {
    dx?: number;
    dy?: number;
    phase?: 'start' | 'move' | 'end';
  }) => Promise<void>;
  isOverlayGroupDragManaged: () => Promise<boolean>;
  onOverlayUiAction: (callback: (action: { type: string }) => void) => () => void;
  getRecognitionLanguages: () => Promise<Record<string, any>>;
  getScreenshots: () => Promise<Array<{ path: string; preview: string }>>;
  deleteScreenshot: (path: string) => Promise<{ success: boolean; error?: string }>;
  onScreenshotTaken: (callback: (data: { path: string; preview: string }) => void) => () => void;
  onScreenshotAttached: (callback: (data: { path: string; preview: string; formulaCapture?: string; quiet?: boolean }) => void) => () => void;
  onCaptureAndProcess: (callback: (data: { path: string; preview: string }) => void) => () => void;
  onSolutionsReady: (callback: (solutions: string) => void) => () => void;
  onResetView: (callback: () => void) => () => void;
  onSolutionStart: (callback: () => void) => () => void;
  onDebugStart: (callback: () => void) => () => void;
  onDebugSuccess: (callback: (data: any) => void) => () => void;
  onSolutionError: (callback: (error: string) => void) => () => void;
  onProcessingNoScreenshots: (callback: () => void) => () => void;
  onProblemExtracted: (callback: (data: any) => void) => () => void;
  onSolutionSuccess: (callback: (data: any) => void) => () => void;

  onUnauthorized: (callback: () => void) => () => void;
  onDebugError: (callback: (error: string) => void) => () => void;
  takeScreenshot: () => Promise<void>;
  takeSelectiveScreenshot: () => Promise<{ path: string; preview: string; cancelled?: boolean }>;
  takeActiveWindowScreenshot: () => Promise<{ path: string; preview: string } | { error: string }>;
  /** Paste a clipboard image into the overlay tray (issue #351). */
  attachClipboardImage: () => Promise<{ empty?: true; success?: true; path?: string; error?: string }>;
  /** Drag-drop a local image file into the overlay tray (issue #351). */
  attachLocalImage: (file: File) => Promise<{ success?: boolean; path?: string; error?: string }>;
  moveWindowLeft: () => Promise<void>;
  moveWindowRight: () => Promise<void>;
  moveWindowUp: () => Promise<void>;
  moveWindowDown: () => Promise<void>;
  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<void>;
  windowClose: () => Promise<void>;
  getQuitWhenClosingWithoutTray: () => Promise<boolean>;
  setQuitWhenClosingWithoutTray: (enabled: boolean) => Promise<boolean>;
  windowIsMaximized: () => Promise<boolean>;

  analyzeImageFile: (path: string) => Promise<void>;
  quitApp: () => Promise<void>;
  restartApp: () => Promise<void>;

  // LLM Model Management
  getCurrentLlmConfig: () => Promise<{
    provider: 'ollama' | 'gemini' | 'custom' | 'codex-cli' | 'antigravity';
    /**
     * @deprecated Use `modelId` for selection comparisons and `displayName`
     * for UI labels. Kept as an alias of `modelId` for back-compat.
     *
     * **Behavior change**: prior to the display-name split, `model` returned
     * the custom-provider *name* for custom providers and the *identifier*
     * for everything else (an inconsistent surface). It now always returns
     * the stable identifier — use `displayName` if you need the label.
     */
    model: string;
    /** Stable identifier suitable for equality checks and persistence. */
    modelId: string;
    /** Human-readable label suitable for UI rendering. */
    displayName: string;
    isOllama: boolean;
  }>;
  getAvailableOllamaModels: () => Promise<string[]>;
  /** Whether a denied data scope would ACTUALLY be handled on-device, split by
   *  whether the turn needs vision. Shares the enforcement predicate — see the
   *  handler comment in ipcHandlers.ts. */
  getLocalFallbackStatus: () => Promise<{ text: boolean; vision: boolean }>;
  getProviderStatuses: () => Promise<any[]>;
  getProviderStatus: (id: string) => Promise<any | null>;
  onProviderStatusChanged: (callback: (status: any) => void) => () => void;
  getLocalFallbackPreflight: () => Promise<any | null>;
  runLocalFallbackPreflight: () => Promise<any>;
  switchToOllama: (model?: string, url?: string) => Promise<{ success: boolean; error?: string }>;
  switchToGemini: (
    apiKey?: string,
    modelId?: string,
  ) => Promise<{ success: boolean; error?: string }>;
  testLlmConnection: (
    provider: 'gemini' | 'groq' | 'openai' | 'claude',
    apiKey?: string,
  ) => Promise<{ success: boolean; error?: string }>;
  selectServiceAccount: () => Promise<{
    success: boolean;
    path?: string;
    cancelled?: boolean;
    error?: string;
  }>;

  // API Key Management
  setGeminiApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setGroqApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setOpenaiApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setClaudeApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setDeepseekApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  /** `sttProviderCleared` is true when clearing this key also switched the
   *  speech provider off — the two share one credential. */
  setNvidiaNimApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string; sttProviderCleared?: boolean }>;
  /** `retrievalDeactivated` is true when CLEARING the key also switched an OpenRouter embedding/reranker off. */
  setOpenrouterApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string; retrievalDeactivated?: boolean }>;
  setFluxionConfig: (config: { apiKey?: string; protocol?: 'openai' | 'anthropic' }) => Promise<{ success: boolean; error?: string; message?: string; protocol?: 'openai' | 'anthropic'; protocolDetected?: boolean }>;
  setAgentRouterApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string; message?: string }>;
  setLitellmConfig: (config: { apiKey: string; baseURL: string; maxTokens?: number }) => Promise<{ success: boolean; error?: string }>;
  getAvailableLiteLLMModels: () => Promise<string[]>;
  refreshLiteLLMModels: () => Promise<string[]>;
  getCloudFetchedModels: () => Promise<{ models: Record<string, { id: string; label: string }[]>; fetchedAt: Record<string, number> }>;
  getDisabledProviders: () => Promise<string[]>;
  setDisabledProviders: (providers: string[]) => Promise<{ success: boolean; error?: string }>;
  setCloudEnabledModels: (provider: string, models: string[]) => Promise<{ success: boolean; error?: string }>;
  setNativelyApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string; proPending?: boolean; proError?: string; storedAs?: 'pack' }>;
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
  }>;
  reviewFlushSession: () => Promise<{ ok: boolean; totals?: { session_count: number; total_usage_ms: number; usage_ms: number; counted: boolean }; error?: string }>;
  reviewMarkShown: () => Promise<{ ok: boolean; error?: string }>;
  reviewDismissLater: () => Promise<{ ok: boolean; error?: string }>;
  reviewDismissForever: () => Promise<{ ok: boolean; error?: string }>;
  reviewGetIdentityKind: () => Promise<'key' | 'licence' | 'none' | null>;
  reviewSubmit: (payload: { rating: number; review_text: string | null; contactEmail?: string }) => Promise<{ ok: boolean; id?: string; error?: string; status?: number }>;
  reviewUpdateTestimonial: (payload: {
    review_id: string;
    name: string | null;
    role: string | null;
    company: string | null;
    can_use_publicly: boolean;
    display_name_publicly: boolean;
  }) => Promise<{ ok: boolean; error?: string; status?: number }>;
  // Shape imported, not restated. This used to be written out here AND in
  // src/types/electron.d.ts, so the resource model would have had to be
  // remembered in three places.
  getNativelyUsage: (force?: boolean, which?: 'active' | 'main' | 'pack') => Promise<NativelyUsageResponse>;
  getNativelyUpgradeLink: (family?: 'pack' | 'plan') => Promise<{ ok: boolean; token?: string | null; email?: string | null; error?: string }>;
  nativelyYearlyUpgrade: (plan: string, expectedAmount?: number) => Promise<{ ok: boolean; changed?: boolean; error?: string; preview?: { plan: string; amount: number; currency: string } | null }>;
  getNativelyPackKey: () => Promise<NativelyPackKeyState>;
  removeNativelyPackKey: () => Promise<{ ok: boolean; error?: string }>;
  onNativelyPackFallbackChanged: (cb: (state: { held: boolean; inUse: boolean; until: string | null; reason: string }) => void) => () => void;
  /** The plan catalog — allowances and prices, straight from the server, so the
   *  plan table never carries its own copy of numbers the server enforces. */
  getNativelyPlans: () => Promise<NativelyPlansResponse>;
  resendNativelyKey: (email: string) => Promise<{ ok: boolean; message?: string; error?: string }>;
  getStoredCredentials: () => Promise<{
    /** Any AI route of the user's own (trialPolicy.hasOwnAiKey: custom and cURL providers count). */
    hasOwnAiKey?: boolean;
    hasGeminiKey: boolean;
    hasGroqKey: boolean;
    hasOpenaiKey: boolean;
    hasClaudeKey: boolean;
    hasDeepseekKey: boolean;
    hasNvidiaNimKey?: boolean;
    hasOpenrouterKey?: boolean;
    hasFluxionKey?: boolean;
    fluxionProtocol?: 'openai' | 'anthropic';
    hasAgentRouterKey?: boolean;
    disabledProviders?: string[];
    cloudEnabledModels?: Record<string, string[]>;
    hasNativelyKey: boolean;
    googleServiceAccountPath: string | null;
    sttProvider: string;
    sttModels?: { deepgram?: string; openai?: string };
    hasSttGroqKey: boolean;
    hasSttOpenaiKey: boolean;
    hasDeepgramKey: boolean;
    hasElevenLabsKey: boolean;
    hasAzureKey: boolean;
    azureRegion: string;
    hasIbmWatsonKey: boolean;
    ibmWatsonRegion: string;
    hasSonioxKey: boolean;
    hasQwenAsrKey: boolean;
  }>;
  // Free Trial
  startTrial: (surface?: string) => Promise<{
    ok: boolean;
    hasToken?: boolean;
    started_at?: string;
    expires_at?: string;
    expired?: boolean;
    already_used?: boolean;
    converted_to?: string | null;
    usage?: { ai: number; stt_seconds: number; search: number };
    limits?: {
      duration_ms: number;
      ai_requests: number;
      stt_minutes: number;
      search_requests: number;
    };
    error?: string;
    status?: number;
  }>;
  getTrialStatus: () => Promise<{
    ok: boolean;
    expired?: boolean;
    /** Main's verdict on an expired trial: must the user choose? */
    showEndedCard?: boolean;
    remaining_ms?: number;
    started_at?: string;
    expires_at?: string;
    converted_to?: string | null;
    usage?: { ai: number; stt_seconds: number; search: number };
    limits?: object;
    error?: string;
  }>;
  getLocalTrial: () => Promise<{
    hasToken: boolean;
    trialClaimed?: boolean;
    expiresAt?: string;
    startedAt?: string;
    expired?: boolean;
    showEndedCard?: boolean;
    /** The expired token was cleared: a licence or key replaced the trial. */
    superseded?: boolean;
  }>;
  convertTrial: (choice: string) => Promise<{ ok: boolean }>;
  endTrialByok: (opts?: { force?: boolean }) => Promise<{ success: boolean; wipeIncomplete?: boolean; error?: string }>;
  onTrialEnded: (cb: (data: { choice: string; expiresAt?: string; showEndedCard?: boolean }) => void) => () => void;
  /** A Pro pack ran out during a meeting (main: PackMeetingClock). `reason` is 'hours_used', 'window_closed' or null. */
  onPackEnded: (cb: (data: { reason: string | null }) => void) => () => void;
  /** Hours were added to a pack that ended mid-meeting; it is metered again. */
  onPackRenewed: (cb: () => void) => () => void;
  /** The trial's AI allowance is in its last quarter (main: trial:status poll). */
  onTrialAllowanceLow: (cb: (data: { expiresAt?: string | null }) => void) => () => void;
  // Card ledger (toaster policy): shows, strikes and retirements per card.
  cardsGet: () => Promise<{ ok: boolean; ledger?: any; error?: string }>;
  cardsRecord: (id: string, outcome: string, meta?: { until?: number }) => Promise<{ ok: boolean; ledger?: any; error?: string }>;
  /** Report a funnel event only the renderer can see (a card on screen, a locked feature opened). */
  funnelTrack: (eventType: string, props?: Record<string, string | number | boolean>) => Promise<{ ok: boolean; result?: string; error?: string }>;
  /** The last checkout link this install opened (null when none, or while Usage statistics is off). */
  funnelLastCheckout: () => Promise<LastCheckout | null>;
  /** Whether funnel events are being sent now (Usage statistics on, a packaged build). */
  funnelEnabled: () => Promise<boolean>;
  cardsImportLegacy: (legacy: Record<string, unknown>) => Promise<{ ok: boolean; ledger?: any; error?: string }>;
  onCardsChanged: (cb: (ledger: any) => void) => () => void;
  // Server notices (2026-12-20): the message to show now, if any; pictures are data: URLs.
  noticesGetCurrent: () => Promise<{ campaignId: string; payload: import('../src/lib/notices/noticeSchema.mjs').NoticePayload; images: Record<string, string> } | null>;
  /** The launcher is on screen: ask the server if a check is due. */
  noticesCheckIfDue: () => Promise<{ ok: boolean }>;
  noticesRecord: (campaignId: string, event: 'shown' | 'clicked' | 'closed' | 'render_failed', meta?: { buttonId?: string; version?: string }) => Promise<{ ok: boolean; error?: string }>;
  onNoticesChanged: (cb: () => void) => () => void;
  /** Emitted by `trial:start` so a trial claimed mid-session unlocks without a relaunch. */
  onTrialStarted: (cb: (data: {
    expiresAt: string;
    startedAt: string;
    usage?: { ai: number; ai_tokens?: number; stt_seconds: number; search: number };
    limits?: object;
  }) => void) => () => void;
  /** A meeting with no AI is starting the free trial by itself: on its way, could not, or done. */
  onTrialAutoStart: (cb: (data: { state: 'pending' | 'settled' } | { state: 'failed'; reason: 'unreachable' | 'rate_limited' }) => void) => () => void;
  onModesActiveCleared: (cb: () => void) => () => void;

  // STT Provider Management
  setSttProvider: (
    provider:
      | 'none'
      | 'google'
      | 'groq'
      | 'openai'
      | 'deepgram'
      | 'elevenlabs'
      | 'azure'
      | 'ibmwatson'
      | 'soniox'
      | 'qwen'
      | 'nvidia_nim'
      | 'natively'
      | 'local-whisper' | 'apple-speech',
  ) => Promise<{ success: boolean; error?: string }>;
  getAppleSpeechLocales: () => Promise<{ available: boolean; supported: string[]; installed: string[]; reserved: string[]; maxReserved: number }>;
  installAppleSpeechLocale: (locale: string) => Promise<{ ok: boolean; error?: string }>;
  releaseAppleSpeechLocale: (locale: string) => Promise<{ ok: boolean; error?: string }>;
  onAppleSpeechInstallProgress: (cb: (data: { locale: string; fraction: number }) => void) => () => void;
  localWhisperGetModels: () => Promise<{ models: any[]; activeModelId: string }>;
  localWhisperGetRecoveryNotice: () => Promise<{
    recovered: true;
    badModelId: string;
    fallbackModelId: string;
    message: string;
  } | null>;
  // Generalized ONNX load-sentinel recovery surface (intent / embeddings /
  // reranker). Whisper keeps its dedicated banner; the other three families
  // share a single channel keyed by `family`.
  onnxGetRecoveryNotice: (family: 'whisper' | 'intent' | 'embeddings' | 'reranker') => Promise<{
    family: 'whisper' | 'intent' | 'embeddings' | 'reranker';
    badModelId: string;
    message: string;
  } | null>;
  onnxResetFamily: (family: 'whisper' | 'intent' | 'embeddings' | 'reranker') => Promise<{ success: boolean; error?: string }>;
  localWhisperSetModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  localWhisperResetToDefault: () => Promise<{ success: boolean; error?: string; modelId?: string }>;
  localWhisperGetChannelConfig: () => Promise<{
    enabled: boolean;
    micModelId: string;
    systemModelId: string;
    globalModelId: string;
    /** Cohere Transcribe: one loaded copy of the model for both channels; null while nobody chose. */
    cohereShared: boolean | null;
    /** The models that share one copy while `cohereShared` is null. */
    cohereSharedByDefault: string[];
    /** The environment variable decides `cohereShared`; the switch cannot change it. */
    cohereSharedForced: boolean;
  }>;
  localWhisperSetChannelConfig: (cfg: {
    enabled?: boolean;
    micModelId?: string;
    systemModelId?: string;
    globalModelId?: string;
    cohereShared?: boolean;
  }) => Promise<{ success: boolean; error?: string }>;
  localWhisperDeleteModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  localWhisperStartDownload: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  onLocalWhisperDownloadProgress: (
    callback: (data: { modelId: string; progress: number }) => void,
  ) => () => void;
  onLocalWhisperDownloadComplete: (callback: (data: { modelId: string }) => void) => () => void;
  onLocalWhisperDownloadError: (
    callback: (data: { modelId: string; error: string }) => void,
  ) => () => void;
  localWhisperPreload: (
    modelId?: string,
  ) => Promise<{ success: boolean; reason?: string; error?: string }>;
  localWhisperGetHardware: () => Promise<{
    arch: string;
    platform: string;
    cpuModel: string;
    isAppleSilicon: boolean;
    totalRamGb: number;
    tier: string;
    recommendation: string;
    recommendedModel: string;
  }>;
  getSttProvider: () => Promise<string>;
  setGroqSttApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setOpenAiSttApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setOpenAiSttBaseUrl: (url: string) => Promise<{ success: boolean; error?: string }>;
  setDeepgramApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setElevenLabsApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setAzureApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setAzureRegion: (region: string) => Promise<{ success: boolean; error?: string }>;
  setIbmWatsonApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setGroqSttModel: (model: string) => Promise<{ success: boolean; error?: string }>;
  setSonioxApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setQwenAsrApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  setNvidiaNimSttModel: (model: string) => Promise<{ success: boolean; error?: string }>;
  setSttModel: (provider: 'deepgram' | 'openai', model: string) => Promise<{ success: boolean; error?: string }>;
  setIbmWatsonRegion: (region: string) => Promise<{ success: boolean; error?: string }>;
  testSttConnection: (
    provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'qwen' | 'nvidia_nim',
    apiKey: string,
    region?: string,
  ) => Promise<{ success: boolean; error?: string }>;

  // STT Config Events
  onSttConfigChanged: (
    callback: (data: { configured: boolean; provider: string }) => void,
  ) => () => void;
  onCredentialsChanged: (callback: () => void) => () => void;

  // Native Audio Service Events
  onNativeAudioTranscript: (
    callback: (transcript: { speaker: string; text: string; final: boolean }) => void,
  ) => () => void;
  onNativeAudioSuggestion: (
    callback: (suggestion: { context: string; lastQuestion: string; confidence: number }) => void,
  ) => () => void;
  onNativeAudioConnected: (callback: () => void) => () => void;
  onNativeAudioDisconnected: (callback: () => void) => () => void;
  onSuggestionGenerated: (
    callback: (data: { question: string; suggestion: string; confidence: number; sourceLabel?: string }) => void,
  ) => () => void;
  onSuggestionProcessingStart: (callback: () => void) => () => void;
  onSuggestionError: (callback: (error: { error: string }) => void) => () => void;
  generateSuggestion: (context: string, lastQuestion: string) => Promise<{ suggestion: string }>;
  getInputDevices: () => Promise<Array<{ id: string; name: string }>>;
  setMeetingInputDevice: (deviceId: string | null) => Promise<{ success: boolean }>;
  getOutputDevices: () => Promise<Array<{ id: string; name: string }>>;
  setRecognitionLanguage: (key: string) => Promise<{ success: boolean; error?: string }>;
  getAiResponseLanguages: () => Promise<Array<{ label: string; code: string }>>;
  setAiResponseLanguage: (language: string) => Promise<{ success: boolean; error?: string }>;
  getSttLanguage: () => Promise<string>;
  getUserDictionary: () => Promise<string[]>;
  setUserDictionary: (terms: string[]) => Promise<{ success: boolean; terms?: string[]; error?: string }>;
  getAiResponseLanguage: () => Promise<string>;
  onSttLanguageAutoDetected: (callback: (bcp47: string) => void) => () => void;
  onSystemAudioPermissionDenied: (callback: (message: string, titleKey?: string) => void) => () => void;
  getSystemAudioPermissionWarning: () => Promise<string | null>;
  onDeviceSelectionApplied: (
    callback: (payload: {
      kind: 'input' | 'output';
      requested: string | null;
      actual: string | null;
      fellBack: boolean;
      reason?: string;
    }) => void,
  ) => () => void;
  onAudioCaptureFailed: (
    callback: (payload: {
      channel: 'system' | 'mic';
      message: string;
      attempt: number;
      maxAttempts: number;
      terminal?: boolean;
      stuck?: boolean;
      titleKey?: string;
      /** Advice only (shown once per meeting). */
      advisory?: boolean;
      /** A blocked permission: shown even on a hidden overlay. */
      permission?: boolean;
      /** false: real audio on the channel does not clear it. */
      clearsOnRecovery?: boolean;
      /** The channel carries real audio again: its stuck/terminal warning no longer holds. */
      recovered?: boolean;
    }) => void,
  ) => () => void;

  // STT Status Events
  onSttStatusChanged: (
    callback: (data: {
      state: 'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing';
      provider: string;
      error?: string;
      channel: 'user' | 'interviewer';
      reconnectAttempts?: number;
      /** A stand-in carries the channel while `provider` is down (audio/sttFailover.ts). */
      fallback?: { provider: string; notice: string };
      /** A local model is slower than speech: not a state change. */
      behind?: true;
    }) => void,
  ) => () => void;

  // Intelligence Mode IPC
  generateAssist: () => Promise<{ insight: string | null }>;
  generateWhatToSay: (
    question?: string,
    imagePaths?: string[],
    options?: { promptInstruction?: string; domContext?: string; domContextEnvelope?: unknown },
  ) => Promise<{
    answer: string | null;
    question?: string;
    error?: string;
    screenContextStatus?: 'not_available' | 'available' | 'failed';
    ocrTextLength?: number;
    imageCount?: number;
    usedImageInput?: boolean;
    /** #647 Problem A: the screenshot answer was an assessment refusal that was retried with the capture cropped to the browser's page area. */
    refusalRetry?: { cropped: boolean; improved: boolean };
    /** No answer because another one took its place, or the user stopped it. */
    replaced?: boolean;
    /** The later press was being answered when this one got to it: it never ran. */
    gaveWay?: boolean;
  }>;
  /** The Stop key: the answer of a button or of Auto Answer being written ends. `stoppedThrough`: the newest engine run that is over. */
  stopLiveAnswer: () => Promise<{ stoppedThrough: number }>;
  startDirectAssist: (
    request: DirectAssistRequest,
  ) => Promise<{ accepted: boolean; requestId: string; error?: DirectAssistError }>;
  cancelDirectAssist: (
    requestId: string,
    source?: DirectAssistSource,
  ) => Promise<{ success: boolean; cancelled: boolean; error?: string }>;
  onDirectAssistEvent: (callback: (event: DirectAssistEvent) => void) => () => void;
  generateFollowUp: (
    intent: string,
    userRequest?: string,
  ) => Promise<{ refined: string | null; intent: string }>;
  generateRecap: () => Promise<{ summary: string | null }>;
  generateLiveHelper: (action: 'catch_me_up' | 'define' | 'sound_smart' | 'follow_up_questions', opts?: { sinceMs?: number }) => Promise<{ text: string | null }>;
  /** A notepad recipe (electron/llm/noteRecipes.ts) over the live or finished meeting. */
  runNoteRecipe: (input: { recipeId: string; extra?: string; meetingId?: string | null; phase: 'live' | 'ended'; notes?: string }) => Promise<{ text: string | null; error?: string }>;
  compileCustomButton: (input: { name: string; description: string }) => Promise<{ instruction: string; source: 'model' | 'fallback' }>;
  generateCustomButton: (input: { name: string; instruction: string; description?: string; imagePaths?: string[]; readMinutes?: number }) => Promise<{ text: string | null; error?: string }>;
  submitManualQuestion: (question: string) => Promise<{ answer: string | null; question: string }>;
  getIntelligenceContext: () => Promise<{
    context: string;
    lastAssistantMessage: string | null;
    activeMode: string;
  }>;
  testInjectTranscript: (segment: {
    speaker: string;
    text: string;
    timestamp?: number;
    final?: boolean;
  }) => Promise<{ success: boolean; error?: string }>;
  testGetModeContext: () => Promise<{
    success: boolean;
    block?: string;
    suffix?: string;
    error?: string;
  }>;
  resetIntelligence: () => Promise<{ success: boolean; error?: string }>;

  // Meeting Lifecycle
  startMeeting: (metadata?: any) => Promise<{ success: boolean; error?: string }>;
  endMeeting: () => Promise<{ success: boolean; error?: string }>;
  /** Test-only (deep-run 2 issue 10): inject transcript segments with origin
   *  'test'. No-ops unless NATIVELY_TEST_TRANSCRIPT_INJECTION=1 AND the build
   *  is unpackaged — the gate lives in the main-process handler. */
  debugInjectTranscript: (segments: Array<{ speaker?: string; text: string; timestamp?: number; confidence?: number }>)
    => Promise<{ success: boolean; injected?: number; error?: string }>;
  /** Resolves with `{ pending }` — true when the mic provider reports a trailing final in flight. Older mains resolve void. */
  finalizeMicSTT: () => Promise<{ pending: boolean } | void>;
  getRecentMeetings: () => Promise<
    Array<{ id: string; title: string; date: string; duration: string; summary: string }>
  >;
  getMeetingDetails: (id: string) => Promise<any>;
  searchGlobalMeetings: (query: string, filters?: any) => Promise<{ enabled: boolean; results: any[] }>;
  searchMemories: (query: string) => Promise<{ enabled: boolean; results: Array<{ text: string; meetingId?: string; meetingTitle?: string; date?: string }> }>;
  searchInMeeting: (query: string) => Promise<{ enabled: boolean; results: any[] }>;
  generateLectureNotes: (opts?: { title?: string; course?: string }) => Promise<{ enabled: boolean; notes: any }>;
  generateDiagram: (text?: string) => Promise<{ enabled: boolean; diagram: any }>;
  // ── System-design diagram artifacts (electron/services/diagram/diagramIpc.ts) ──
  /** The feature switch: off = a ```mermaid block is an ordinary code block. */
  getDiagramsEnabled: () => Promise<boolean>;
  onDiagramsEnabledChanged: (callback: (enabled: boolean) => void) => () => void;
  /** One bounded model call to fix a Mermaid block that did not parse. */
  repairDiagram: (payload: { requestId: string; source: string; diagnostic?: string; stage?: string; manual?: boolean }) => Promise<{ ok: true; source: string } | { ok: false; reason: string }>;
  cancelDiagramRepair: (requestId: string) => Promise<boolean>;
  /** The repaired block drew: record it where the broken one was recorded. */
  acceptDiagramRepair: (payload: { originalSource: string; repairedSource: string }) => Promise<boolean>;
  /** Save a diagram the renderer produced (svg text, base64 png, or Mermaid source). */
  exportDiagram: (payload: { format: 'svg' | 'png' | 'mmd' | 'json' | 'csv'; data: string; name?: string }) => Promise<{ saved: boolean; canceled?: boolean; fileName?: string; silent?: boolean; error?: string }>;
  /** Meeting outputs: export, Slack, Notion, CRM notes, the local MCP server, follow-up style (services/outputs). */
  meetingOutputs: MeetingOutputsApi;
  connectors: ConnectorsApi;
  /** The main process asks this window to draw a diagram for the phone. */
  onDiagramRenderRequest: (callback: (request: { requestId: string; key: string; source: string }) => void) => () => void;
  sendDiagramRenderResult: (result: { requestId: string; key: string; ok: boolean; svg?: string }) => void;
  // ── Embedding settings (configured independently of the generation model) ──
  getEmbeddingStatus: () => Promise<{
    active: { configured: boolean; provider?: string | null; model?: string | null; dimensions?: number | null; space?: string | null; location?: 'on-device' | 'cloud' | 'unknown'; lightweight?: boolean };
    configured: { mode?: 'auto' | 'manual'; provider?: string; model?: string; dimensions?: number };
    acknowledged: boolean;
    scopeAllowsCloud: boolean;
    /** §5: a third-party AI provider is configured while embeddings stay lightweight. */
    shouldWarn: boolean;
  }>;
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
  }>;
  testEmbeddingModel: (choice?: { provider?: string; model?: string }) => Promise<{
    ok: boolean; provider?: string; model?: string; dimensions?: number; space?: string; latencyMs?: number; error?: string; status?: number; message?: string;
  }>;
  setEmbeddingConfig: (next: { mode?: string; provider?: string; model?: string; dimensions?: number }) => Promise<{
    success: boolean; previousSpace?: string; activeSpace?: string; reindexRequired?: boolean; error?: string; message?: string;
  }>;
  fetchEmbeddingModels: (providerId: string) => Promise<{
    success: boolean; models?: Array<{ id: string; label: string; dimensions: number; dimensionsVerified: boolean; supportedDimensions?: number[] }>; count?: number; error?: string
  }>;
  setEmbeddingVoyageKey: (key: string) => Promise<{ success: boolean; error?: string; message?: string }>;
  setEmbeddingOpenRouterKey: (key: string) => Promise<{ success: boolean; models?: unknown[]; count?: number; error?: string; message?: string }>;
  setEmbeddingCustomEndpoint: (input: { url?: string; apiKey?: string }) => Promise<{
    success: boolean; endpoint?: string | null; models?: Array<{ id: string; capabilityKnown: boolean }>; reachable?: boolean; error?: string; message?: string
  }>;
  setRerankerCustomEndpoint: (input: { url?: string; apiKey?: string }) => Promise<{
    success: boolean; endpoint?: string | null; models?: Array<{ id: string; label: string }>; reachable?: boolean; error?: string; message?: string
  }>;
  getCustomRerankerModels: () => Promise<Array<{ id: string; label: string }>>;
  acknowledgeLightweightEmbeddings: (acknowledged: boolean) => Promise<{ success: boolean }>;
  getIntelligenceFlags: () => Promise<Array<{ key: string; enabled: boolean; setting: string; env: string; default: boolean }>>;
  setIntelligenceFlag: (key: string, value: boolean | null) => Promise<{ success: boolean; enabled?: boolean; error?: string }>;
  getContextDebugConfig: () => Promise<{ level: 'off' | 'standard' | 'verbose'; levelSource: 'environment' | 'setting' | 'default'; contentInclusion: boolean; storedLevel?: 'off' | 'standard' | 'verbose'; logDirectory?: string | null; currentFile?: string | null; error?: string }>;
  setContextDebugLevel: (level: 'off' | 'standard' | 'verbose') => Promise<{ ok: boolean; error?: string }>;
  openContextDebugFolder: () => Promise<{ ok: boolean; error?: string }>;
  clearContextDebugLogs: () => Promise<{ ok: boolean; removed?: number; error?: string }>;
  exportContextDebugSession: () => Promise<{ ok: boolean; path?: string; error?: string }>;
  getHindsightConfig: () => Promise<{ baseUrl: string; hasApiKey: boolean; autoStart: boolean; serverCommand: string; llmProvider: string; available: boolean; mode: 'local' | 'cloud'; synthetic: boolean; explicitlyDisabled: boolean; authFailed: boolean }>;
  setHindsightConfig: (cfg: { baseUrl?: string; apiKey?: string; autoStart?: boolean; serverCommand?: string; llmProvider?: string }) => Promise<{ success: boolean; healthy?: boolean; error?: string }>;
  testHindsightConnection: () => Promise<{ healthy: boolean; error?: string }>;
  updateMeetingTitle: (id: string, title: string) => Promise<boolean>;
  updateMeetingSummary: (
    id: string,
    updates: {
      overview?: string;
      actionItems?: string[];
      keyPoints?: string[];
      actionItemsTitle?: string;
      keyPointsTitle?: string;
    },
  ) => Promise<boolean>;
  onMeetingsUpdated: (callback: () => void) => () => void;
  onCalendarConnectionChanged: (callback: (connected: boolean) => void) => () => void;

  // Intelligence Mode Events
  onIntelligenceAssistUpdate: (callback: (data: { insight: string }) => void) => () => void;
  onIntelligenceSuggestedAnswer: (
    callback: (data: { answer: string; question: string; confidence: number; sourceLabel?: string; generationId?: number; stopReason?: string }) => void,
  ) => () => void;
  onIntelligenceSuggestedAnswerDiscard: (
    callback: (data: { reason: string; generationId?: number; byAutoAnswer?: boolean }) => void,
  ) => () => void;
  onIntelligenceCodeVerified: (
    callback: (data: { question: string; passed: number; total: number; language: string; generationId?: number; clientRequestId?: string }) => void,
  ) => () => void;
  onIntelligenceCodeCorrection: (
    callback: (data: { question: string; answer: string; note: string; reVerified: boolean; generationId?: number; clientRequestId?: string }) => void,
  ) => () => void;
  onIntelligenceRefinedAnswer: (
    callback: (data: { answer: string; intent: string }) => void,
  ) => () => void;
  onIntelligenceRecap: (callback: (data: { summary: string }) => void) => () => void;
  onIntelligenceClarify: (callback: (data: { clarification: string }) => void) => () => void;
  onIntelligenceClarifyToken: (callback: (data: { token: string }) => void) => () => void;
  onIntelligenceManualStarted: (callback: () => void) => () => void;
  onIntelligenceManualResult: (
    callback: (data: { answer: string; question: string }) => void,
  ) => () => void;
  onIntelligenceModeChanged: (callback: (data: { mode: string }) => void) => () => void;
  onIntelligenceError: (callback: (data: { error: string; mode: string }) => void) => () => void;
  // Sprint 7: dedicated negotiation-coaching channel. Replaces the
  // sentinel-string multiplex through suggested_answer_token / suggested_answer.
  onIntelligenceNegotiationCoaching: (callback: (data: { payload: any }) => void) => () => void;
  // Sprint 9: time-batched IPC token channel. Carries a batch of streaming
  // tokens for ANY of the 5 streaming kinds in one IPC send. Replaces
  // per-token sends to the 5 individual channels (which still exist as
  // unused defense-in-depth bridges).
  onIntelligenceTokenBatch: (
    callback: (data: {
      kind: 'suggested_answer' | 'refined_answer' | 'recap' | 'clarify' | 'follow_up_questions';
      items: any[];
    }) => void,
  ) => () => void;

  // Model Management
  getDefaultModel: () => Promise<{ model: string }>;
  setModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  setDefaultModel: (modelId: string) => Promise<{ success: boolean; error?: string }>;
  toggleModelSelector: (coords: { x: number; y: number; activate?: boolean }) => Promise<void>;
  modelSelectorCloseIfOpen: () => Promise<void>;
  /** Returns the handler's real shape. This was declared `Promise<void>` while
   *  the handler has always returned `{ success }`, which is why the settings
   *  screen read `result.success` behind a @ts-ignore. */
  forceRestartOllama: () => Promise<{ success: boolean; reason?: string }>;
  isOllamaReachable: () => Promise<boolean>;
  /** Start the local Ollama daemon if the user has Ollama selected. The handler
   *  has existed since the OllamaManager work and had no bridge, so the settings
   *  screen reached it through a generic `invoke` that this preload does not
   *  expose — see AIProvidersSettings.ensureOllamaStartup. */
  ensureOllamaRunning: () => Promise<{ success: boolean; reason?: string; [k: string]: unknown }>;

  // Settings Window
  toggleSettingsWindow: (coords?: { x: number; y: number }) => Promise<void>;

  // Groq Fast Text Mode
  getGroqFastTextMode: () => Promise<{ enabled: boolean; saved?: boolean | null }>;
  setGroqFastTextMode: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  getCodexCliConfig: () => Promise<{
    enabled: boolean;
    path: string;
    model: string;
    timeoutMs: number;
    sandboxMode?: string;
    serviceTier?: string;
    modelReasoningEffort?: string;
  }>;
  setCodexCliConfig: (config: {
    enabled: boolean;
    path: string;
    model: string;
    timeoutMs: number;
    sandboxMode?: string;
    serviceTier?: string;
    modelReasoningEffort?: string;
  }) => Promise<{
    success: boolean;
    error?: string;
    config?: {
      enabled: boolean;
      path: string;
      model: string;
      timeoutMs: number;
      sandboxMode?: string;
      serviceTier?: string;
      modelReasoningEffort?: string;
    };
  }>;
  testCodexCli: (config?: {
    enabled?: boolean;
    path?: string;
    model?: string;
    timeoutMs?: number;
    sandboxMode?: string;
    serviceTier?: string;
    modelReasoningEffort?: string;
  }) => Promise<{
    success: boolean;
    error?: string;
    resolvedPath?: string;
    config?: {
      enabled: boolean;
      path: string;
      model: string;
      timeoutMs: number;
      sandboxMode?: string;
      serviceTier?: string;
      modelReasoningEffort?: string;
    };
  }>;
  codexCliAuthStatus: (config?: any) => Promise<{ success: boolean; action: string; output?: string; error?: string; resolvedPath?: string; config?: any }>;
  codexCliLogout: (config?: any) => Promise<{ success: boolean; action: string; output?: string; error?: string; resolvedPath?: string; config?: any }>;
  codexCliLogin: (config?: any) => Promise<{ success: boolean; action: string; output?: string; error?: string; resolvedPath?: string; config?: any }>;
  codexCliDoctor: (config?: any) => Promise<{ success: boolean; action: string; output?: string; error?: string; resolvedPath?: string; config?: any }>;
  getCodexCliModels: () => Promise<{ source: 'codex-cli' | 'unavailable'; models: { id: string; name: string }[]; fetchedAt?: string; clientVersion?: string }>;
  // ChatGPT OAuth IPCs — replace the old `codex login` CLI subprocess flow.
  // startLogin kicks off the PKCE flow + opens the system browser; the
  // renderer listens for codex:login:complete / :failed events to update UI.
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
  getMeetingCalendarCandidates: (meetingId: string) => Promise<Array<{ id: string; title: string; startTime: string; endTime: string; link?: string; attendees: Array<{ email: string; name?: string; response?: string }>; linkedBy: string }>>;
  getMeetingRecordingSpan: (meetingId: string) => Promise<{ startMs: number; endMs: number } | null>;
  setMeetingCalendarEvent: (meetingId: string, eventId: string | null) => Promise<{ success: boolean }>;
  openMailto: (params: {
    to: string;
    subject: string;
    body: string;
  }) => Promise<{ success: boolean; error?: string }>;
  getMailAppInfo: () => Promise<{ name: string; icon?: string } | null>;

  // Audio Test
  startAudioTest: (deviceId?: string) => Promise<{ success: boolean }>;
  stopAudioTest: () => Promise<{ success: boolean }>;
  onAudioTestLevel: (callback: (level: number) => void) => () => void;
  // UX4: parallel system-audio probe — system audio level + error events
  // emitted during the same startAudioTest lifecycle.
  onAudioTestSystemLevel: (callback: (level: number) => void) => () => void;
  onAudioTestSystemError: (callback: (errorMessage: string) => void) => () => void;

  // Database
  flushDatabase: () => Promise<{ success: boolean }>;
  showWindow: () => Promise<void>;
  hideWindow: () => Promise<void>;
  showOverlay: () => Promise<void>;
  prepareFirstAnswer: () => Promise<void>;
  hideOverlay: () => Promise<void>;
  getMeetingActive: () => Promise<boolean>;
  onMeetingStateChanged: (callback: (data: { isActive: boolean }) => void) => () => void;
  onWindowMaximizedChanged: (callback: (isMaximized: boolean) => void) => () => void;
  onEnsureExpanded: (callback: () => void) => () => void;
  onToggleExpand: (callback: () => void) => () => void;
  openSettingsTab: (tab: string) => Promise<void>;
  onOpenSettingsTab: (callback: (tab: string) => void) => () => void;
  setOverlayMousePassthrough: (enabled: boolean) => Promise<{ success: boolean; enabled: boolean }>;
  toggleOverlayMousePassthrough: () => Promise<{ success: boolean; enabled: boolean }>;
  getOverlayMousePassthrough: () => Promise<boolean>;
  onOverlayMousePassthroughChanged: (callback: (enabled: boolean) => void) => () => void;

  // Streaming listeners
  streamGeminiChat: (
    message: string,
    imagePaths?: string[],
    context?: string,
    options?: { skipSystemPrompt?: boolean; ignoreKnowledgeMode?: boolean; liveQuestion?: boolean; parallel?: boolean; clientRequestId?: string },
  ) => Promise<void>;
  onGeminiStreamToken: (callback: (token: string, meta?: { streamId?: number }) => void) => () => void;
  onGeminiStreamDone: (callback: (data?: { finalText?: string; streamId?: number; incomplete?: boolean; incompleteReason?: string }) => void) => () => void;
  onGeminiStreamStarted: (callback: (data: { streamId: number; clientRequestId?: string; stoppedStreamIds?: number[] }) => void) => () => void;
  onGeminiStreamError: (callback: (error: string, meta?: { streamId?: number | null; source?: string }) => void) => () => void;

  onUndetectableChanged: (callback: (state: boolean) => void) => () => void;
  /** Settings > General > Usage statistics was switched, in whichever window. */
  onUsageStatisticsChanged: (callback: (on: boolean) => void) => () => void;
  onSettingsWindowShown: (callback: () => void) => () => void;
  onGroqFastTextChanged: (callback: (enabled: boolean) => void) => () => void;
  onModelChanged: (callback: (modelId: string) => void) => () => void;
  /** The model dropdown window was just shown (it is reused, never remounted). */
  onModelSelectorShown: (callback: () => void) => () => void;
  /** Tallest the model dropdown panel may be where it now sits, in DIPs. */
  onModelSelectorHeightBudget: (callback: (maxHeight: number) => void) => () => void;

  // Ollama
  onOllamaPullProgress: (
    callback: (data: { status: string; percent: number }) => void,
  ) => () => void;
  onOllamaPullComplete: (callback: () => void) => () => void;

  // Theme API
  getThemeMode: () => Promise<{ mode: 'system' | 'light' | 'dark'; resolved: 'light' | 'dark' }>;
  // Genie snapshots (electron/genieSnapshots.ts): pictures of popup cards the genie warps.
  genieSnapshotCapture?: (rect: { x: number; y: number; width: number; height: number }) => Promise<{ png: Uint8Array; width: number; height: number } | null>;
  genieSnapshotSave?: (key: string, png: Uint8Array) => Promise<boolean>;
  genieSnapshotLoad?: (key: string) => Promise<Uint8Array | null>;
  genieSnapshotList?: () => Promise<string[]>;
  genieSnapshotClear?: (prefix?: string) => Promise<boolean>;
  setThemeMode: (mode: 'system' | 'light' | 'dark') => Promise<void>;
  onThemeChanged: (
    callback: (data: { mode: 'system' | 'light' | 'dark'; resolved: 'light' | 'dark' }) => void,
  ) => () => void;

  // Calendar
  calendarConnect: () => Promise<{ success: boolean; error?: string }>;
  calendarDisconnect: () => Promise<{ success: boolean; error?: string }>;
  getCalendarStatus: () => Promise<{ connected: boolean; email?: string; name?: string }>;
  getSyncedCalendars: () => Promise<Array<{ id: string; name: string; primary: boolean; color?: string }>>;
  /** Every calendar source this platform offers, with where each stands (Settings › Calendar). */
  getCalendarSources: () => Promise<CalendarSourceStatusInfo[]>;
  /** Connects one source; `input` is the pasted link for 'ics'. `error` is a sentence for the row. */
  calendarSourceConnect: (id: CalendarSourceIdInfo, input?: string) => Promise<{ success: boolean; error?: string }>;
  calendarSourceDisconnect: (id: CalendarSourceIdInfo) => Promise<{ success: boolean }>;
  getMeetingDetectionEnabled: () => Promise<boolean>;
  setMeetingDetectionEnabled: (on: boolean) => Promise<{ success: boolean; error?: string }>;
  getMeetingAutoStartEnabled: () => Promise<boolean>;
  setMeetingAutoStartEnabled: (on: boolean) => Promise<{ success: boolean; error?: string }>;
  getCalendarReminderMinutes: () => Promise<number>;
  setCalendarReminderMinutes: (minutes: number) => Promise<{ success: boolean; error?: string }>;
  /** The "meeting detected" offer for the launcher's panel (null clears it). */
  onMeetingOffer: (callback: (offer: MeetingOfferPayload | null) => void) => () => void;
  getMeetingOffer: () => Promise<MeetingOfferPayload | null>;
  startMeetingOffer: (id: string) => Promise<{ success: boolean }>;
  dismissMeetingOffer: (id: string) => Promise<{ success: boolean }>;
  getMeetingAutoStopEnabled: () => Promise<boolean>;
  setMeetingAutoStopEnabled: (on: boolean) => Promise<{ success: boolean; error?: string }>;
  /** Follow the meeting app's mute (Settings › Audio). */
  getFollowMeetingMute: () => Promise<boolean>;
  getDictationEnabled: () => Promise<boolean>;
  setDictationEnabled: (on: boolean) => Promise<{ success: boolean; error?: string }>;
  setFollowMeetingMute: (on: boolean) => Promise<{ success: boolean; error?: string }>;
  /** Whether the user is muted in the meeting app right now, and which app says so. */
  getMeetingMuteState: () => Promise<{ muted: boolean; app: string | null }>;
  onMeetingMuteChanged: (callback: (state: { muted: boolean; app: string | null }) => void) => () => void;
  /** Snapshot shared screens (Settings › Calendar). */
  getScreenShareSnapshots: () => Promise<boolean>;
  setScreenShareSnapshots: (on: boolean) => Promise<{ success: boolean; error?: string }>;
  /** The overlay's auto-stop notice: Keep going. */
  meetingAutoStopKeepGoing: () => Promise<{ success: boolean }>;
  /** Pause / resume transcription during a meeting (the notepad's pill). */
  getTranscriptionPaused: () => Promise<boolean>;
  setTranscriptionPaused: (paused: boolean) => Promise<{ success: boolean; paused: boolean }>;
  onTranscriptionPaused: (callback: (data: { paused: boolean }) => void) => () => void;
  /** 0..1, the louder of mic and call audio, sent to the notepad while it is open. */
  onMeetingAudioLevel: (callback: (level: number) => void) => () => void;
  /** The user is typing in the overlay (throttled by the caller). */
  meetingAutoStopTyping: () => void;
  /** A window's error, to diagnostics (renderer_error). Fire and forget: nothing comes back. */
  logErrorToMain: (payload: RendererErrorPayload) => void;
  /** Assist (electron/services/assist): the daily brief, You owe, Brief me, the catch-up, Last time. */
  assistGetDailyBrief: (events: unknown[]) => Promise<any>;
  assistGetMeetingBrief: (event: unknown, opts?: { refresh?: boolean }) => Promise<any>;
  assistGetCatchUp: () => Promise<any>;
  assistDismissCatchUp: (key: string) => Promise<{ ok: boolean }>;
  assistGetLiveRecap: () => Promise<any>;
  assistDismissLiveRecap: () => Promise<{ ok: boolean }>;
  onAssistLastTimeRecap: (callback: (payload: any) => void) => () => void;
  getCatchUpEnabled: () => Promise<boolean>;
  setCatchUpEnabled: (on: boolean) => Promise<{ success: boolean; error?: string }>;
  assistGetSender: () => Promise<{ name: string | null; email: string | null; google: boolean }>;
  assistOpenMailDraft: (url: string) => Promise<{ ok: boolean; error?: string }>;
  onAssistReminderDraft: (callback: (req: { kind: string; event: any }) => void) => () => void;
  /** Show (the time it stops at) or clear (null) the "stops in 1 minute" notice. */
  onMeetingAutoStopNotice: (callback: (data: { stopsAt: number | null }) => void) => () => void;
  /** The notes window (`?window=notes`): the overlay's Notes button, its own X. */
  notesWindowToggle: () => Promise<{ open: boolean }>;
  notesWindowClose: () => Promise<{ success: boolean }>;
  notesWindowIsOpen: () => Promise<boolean>;
  onNotesWindowVisibility: (callback: (open: boolean) => void) => () => void;
  /** The notes window's text and the meeting it belongs to. */
  liveNotesGetState: () => Promise<{ phase: 'idle' | 'live' | 'ended'; meetingId: string | null; text: string }>;
  liveNotesMeetingInfo: () => Promise<{ live: boolean; title: string | null; people: number; event?: { id: string; title: string | null; startTime: string | null; endTime: string | null; link: string | null } | null; attendees?: Array<{ email: string; name: string | null }>; selfEmail?: string | null; speakers?: { me: string; them: string } }>;
  /** The notepad's title, typed by the user (the meeting is saved under it). */
  /** Copy text from the notepad (main's clipboard: the window is never focused). */
  notesWindowCopyText: (text: string) => Promise<{ success: boolean }>;
  /** Write the OS clipboard from main: the Windows overlay is never a focused
   *  document, which navigator.clipboard needs (src/lib/copyText.ts). */
  clipboardWriteText: (text: string) => Promise<{ success: boolean }>;
  liveNotesSetTitle: (title: string) => Promise<{ success: boolean; title?: string | null }>;
  /** The note template for the running (or next) meeting's notes; null clears. */
  liveNotesSetTemplate: (id: string | null) => Promise<{ success: boolean; error?: 'pro_required' | 'unknown_template' }>;
  liveNotesGetTemplate: () => Promise<string | null>;
  /** The calendar's events around now, for "Link a different event". */
  liveNotesCalendarCandidates: () => Promise<Array<{ id: string; title: string; startTime: string; endTime: string; people: number }>>;
  liveNotesLinkEvent: (eventId: string | null) => Promise<{ success: boolean }>;
  /** Add or remove a person on the linked event, for this meeting only. */
  liveNotesSetAttendees: (change: { add?: string; remove?: string }) => Promise<{ success: boolean; error?: string }>;
  /** Every change of the notes window's text (main keeps it with the meeting). */
  liveNotesSetText: (text: string) => void;
  onLiveNotesState: (callback: (state: { phase: 'idle' | 'live' | 'ended'; meetingId: string | null; text?: string }) => void) => () => void;
  /** "Open meeting" in the notes window: the launcher opens that meeting. */
  notesWindowOpenMeeting: (meetingId: string) => Promise<{ success: boolean }>;
  /** The notepad on a saved meeting (the meeting page's notepad button). */
  notesWindowOpenSavedMeeting: (meetingId: string) => Promise<{ success: boolean; code?: string }>;
  /** Resume: recording again into a saved meeting (services/meeting/meetingResume.ts). */
  resumeMeeting: (meetingId: string, request?: { audio?: { inputDeviceId: string | null; outputDeviceId: string | null }; doNotPersist?: boolean }) => Promise<{ success: boolean; error?: string; code?: string }>;
  onLauncherOpenMeeting: (callback: (meetingId: string) => void) => () => void;
  /** Earlier versions of a meeting's notes, oldest first. */
  getMeetingNotesVersions: (meetingId: string) => Promise<Array<{ id: number; label: string; createdAt: number; templateType: string | null; detailedSummary: any }>>;
  /** Thumbs up / down on the notes shown (current: versionId null). */
  rateMeetingNotes: (input: { meetingId: string; rating: 'up' | 'down'; comment?: string; versionId?: number | null }) => Promise<{ success: boolean }>;
  getMeetingNotesRating: (input: { meetingId: string; versionId?: number | null }) => Promise<{ rating: 'up' | 'down'; comment: string | null } | null>;
  /** Compare two versions of the notes blind: A and B in a random order, named only after the pick. */
  compareMeetingNotesStart: (input: { meetingId: string; versions: [number | 'current', number | 'current'] }) => Promise<{ id: string; a: any; b: any } | null>;
  compareMeetingNotesPick: (input: { id: string; choice: 'A' | 'B' | 'same'; reason?: string }) => Promise<NotesComparePickResult | null>;
  /** A notification's Start (a detected call, the calendar reminder), relayed by main to the launcher. */
  onMeetingStartRequest: (callback: (req: { title?: string; calendarEventId?: string; via?: 'detected' | 'reminder' }) => void) => () => void;
  getUpcomingEvents: () => Promise<
    Array<{
      id: string;
      title: string;
      startTime: string;
      endTime: string;
      link?: string;
      source: CalendarSourceIdInfo;
    }>
  >;
  calendarRefresh: () => Promise<{ success: boolean; error?: string; fresh?: boolean }>;

  // Auto-Update
  onUpdateAvailable: (callback: (info: any) => void) => () => void;
  onUpdateDownloaded: (callback: (info: any) => void) => () => void;
  onUpdateChecking: (callback: () => void) => () => void;
  onUpdateNotAvailable: (callback: (info: any) => void) => () => void;
  onUpdateError: (callback: (err: string) => void) => () => void;
  onDownloadProgress: (callback: (progressObj: any) => void) => () => void;
  restartAndInstall: () => Promise<void>;
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  getCanAutoUpdate: () => Promise<{ canAutoUpdate: boolean }>;
  testReleaseFetch: () => Promise<{ success: boolean; error?: string }>;

  // RAG (Retrieval-Augmented Generation) API
  ragQueryMeeting: (
    meetingId: string,
    query: string,
  ) => Promise<{ success?: boolean; fallback?: boolean; error?: string }>;
  /** Its answer arrives as a chat answer's does (onGeminiStream…), tied to the card named here. */
  ragQueryLive: (
    query: string,
    clientRequestId?: string,
  ) => Promise<{ success?: boolean; fallback?: boolean; error?: string }>;
  ragQueryGlobal: (
    query: string,
    scope?: { folderId?: string },
  ) => Promise<{ success?: boolean; fallback?: boolean; error?: string }>;
  /** Folders, tags, People and Companies (electron/services/organise/organiseIpc.ts). */
  organise: Record<string, (...args: any[]) => any>;
  ragCancelQuery: (options: {
    meetingId?: string;
    global?: boolean;
  }) => Promise<{ success: boolean }>;
  ragIsMeetingProcessed: (meetingId: string) => Promise<boolean>;
  ragGetQueueStatus: () => Promise<{
    pending: number;
    processing: number;
    completed: number;
    failed: number;
  }>;
  ragRetryEmbeddings: () => Promise<{ success: boolean }>;
  onRAGStreamChunk: (
    callback: (data: { meetingId?: string; global?: boolean; live?: boolean; chunk: string }) => void,
  ) => () => void;
  onRAGStreamComplete: (
    callback: (data: { meetingId?: string; global?: boolean; live?: boolean }) => void,
  ) => () => void;
  onRAGStreamError: (
    callback: (data: { meetingId?: string; global?: boolean; live?: boolean; error: string }) => void,
  ) => () => void;

  // Keybind Management
  getKeybinds: () => Promise<
    Array<{
      id: string;
      label: string;
      accelerator: string;
      isGlobal: boolean;
      defaultAccelerator: string;
    }>
  >;
  setKeybind: (id: string, accelerator: string) => Promise<boolean>;
  resetKeybinds: () => Promise<
    Array<{
      id: string;
      label: string;
      accelerator: string;
      isGlobal: boolean;
      defaultAccelerator: string;
    }>
  >;
  onKeybindsUpdate: (callback: (keybinds: Array<any>) => void) => () => void;
  /**
   * Global shortcuts the OS currently refuses to hand over. Snapshot
   * counterpart to onKeybindRegistrationFailed — the boot-time registration
   * pass fires before any window exists, so a renderer that only listens
   * misses every conflict that was present at launch.
   */
  getKeybindRegistrationFailures: () => Promise<
    Array<{ id: string; accelerator: string }>
  >;
  getGlobalShortcutsEnabled: () => Promise<boolean>;
  setGlobalShortcutsEnabled: (enabled: boolean) => Promise<boolean>;

  // Global shortcut events (stealth: fired even when window is not focused)
  onGlobalShortcut: (callback: (data: { action: string }) => void) => () => void;

  // CGEventTap-backed stealth keyboard tap (macOS only). Returns false on
  // non-macOS or when the native module / Accessibility permission is missing.
  // M5 cleanup: three dead query-style IPCs were removed — they never had
  // main-side handlers; tap state arrives via onStealthTapState instead.
  stealthTapAvailable: () => Promise<boolean>;
  stealthTapOpenSettings: () => Promise<void>;
  stealthTapStop: () => Promise<void>;
  /** Clipboard text for the stealth-typed box's paste (overlay only). */
  stealthReadClipboard: () => Promise<string>;
  /** Copy/cut from the stealth-typed box (overlay only). */
  stealthWriteClipboard: (text: string) => Promise<void>;
  stealthTapStart: () => Promise<boolean>;
  /** False on macOS when a composition IME (Pinyin/Hangul/Kanji/…) is
   *  enabled — the tap captures below the IME and breaks composition, so
   *  the renderer falls back to plain DOM focus on click. */
  stealthTapShouldAutoEngage: () => Promise<boolean>;
  /** Re-probe the IME list mid-session (renderer calls this on window focus)
   *  so a Pinyin/Hangul source added AFTER mount updates the auto-engage
   *  decision. Was missing from the bridge — the renderer's optional call
   *  silently no-op'd and the stale mount-time value swallowed CJK
   *  composition keystrokes (F-116). */
  stealthTapRefreshIme: () => Promise<boolean>;
  /** Ollama runtime failure notifications (F-119). */
  onOllamaError: (cb: (data: { message: string }) => void) => () => void;
  onStealthTapState: (cb: (state: { active: boolean; reason?: string; target?: 'overlay' | 'notes' }) => void) => () => void;
  onStealthKeyCaptured: (
    cb: (ev: { keyCode: number; chars: string; flags: number; isKeyDown: boolean }) => void,
  ) => () => void;

  // Donation API
  getDonationStatus: () => Promise<{
    shouldShow: boolean;
    hasDonated: boolean;
    lifetimeShows: number;
  }>;
  markDonationToastShown: () => Promise<{ success: boolean }>;
  setDonationComplete: () => Promise<{ success: boolean }>;

  // Profile Engine API
  profileUploadResume: (filePath: string) => Promise<{ success: boolean; error?: string }>;
  profileGetStatus: () => Promise<{
    hasProfile: boolean;
    profileMode: boolean;
    name?: string;
    role?: string;
    totalExperienceYears?: number;
  }>;
  profileSetMode: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  profileDelete: () => Promise<{ success: boolean; error?: string }>;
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
  profileGetProfile: () => Promise<any>;
  repoBriefsList: () => Promise<RepoBriefsState>;
  repoBriefsAdd: (url: string, projectName?: string) => Promise<({ success: true } & RepoBriefsState) | { success: false; error?: string; proRequired?: boolean }>;
  repoBriefsRemove: (key: string) => Promise<{ success: boolean } & Partial<RepoBriefsState>>;
  repoBriefsRefresh: (key: string) => Promise<{ success: boolean; error?: string } & Partial<RepoBriefsState>>;
  onRepoBriefsUpdated: (callback: (data: RepoBriefsState) => void) => () => void;
  profileGetCompanyDossier: () => Promise<any | null>;
  profileSelectFile: () => Promise<{
    success?: boolean;
    cancelled?: boolean;
    filePath?: string;
    error?: string;
  }>;

  // JD & Research API
  profileUploadJD: (filePath: string) => Promise<{ success: boolean; error?: string }>;
  profileDeleteJD: () => Promise<{ success: boolean; error?: string }>;
  // OKF Profile Intelligence (2026-07-02).
  knowledgeExportProfilePack: () => Promise<{ success: boolean; path?: string; fileCount?: number; error?: string; violations?: Array<{ path: string; reason: string }> }>;
  knowledgeListProfilePacks: () => Promise<{ success: boolean; error?: string; packs: Array<{ id: string; fileName: string; cardCount: number; entityCount: number; packVersion: number; updatedAt: string; cardsByType: Record<string, number> }> }>;
  knowledgeGetProfilePack: (kind: string) => Promise<{ success: boolean; error?: string; pack?: { id: string; fileName: string; packVersion: number; updatedAt: string; cards: Array<{ id: string; type: string; title: string; conceptId: string; body: string; confidence: string; tags: string[]; entities: string[]; sourceQuotes: string[]; pii: boolean }> } }>;
  // forceRefresh omitted/false serves the cached dossier — which the JD-upload
  // AOT run has usually already paid for. Only the Refresh pill passes true.
  profileResearchCompany: (
    companyName: string,
    forceRefresh?: boolean,
  ) => Promise<{ success: boolean; dossier?: any; error?: string; searchQuotaExhausted?: boolean }>;
  profileGenerateNegotiation: (
    force?: boolean,
  ) => Promise<{ success: boolean; script?: any; error?: string }>;
  profileGenerateCoverLetter: (
    force?: boolean,
  ) => Promise<{ success: boolean; letter?: any; error?: string }>;
  profileGetNegotiationState: () => Promise<{
    success: boolean;
    state?: any;
    isActive?: boolean;
    error?: string;
  }>;
  profileResetNegotiation: () => Promise<{ success: boolean; error?: string }>;

  // Role Insight — résumé × job-description requirement analysis.
  // Report/status payloads are intentionally `any` here: their shape is owned by
  // premium/electron/knowledge/roleInsight/types.ts, and duplicating it in the
  // preload contract would create two definitions free to drift apart.
  roleInsightGetStatus: () => Promise<any>;
  roleInsightGetReport: (analysisId?: string) => Promise<{ success: boolean; report?: any; error?: string }>;
  roleInsightListHistory: () => Promise<{ success: boolean; history: any[]; error?: string }>;
  roleInsightAnalyse: (options?: { jobUrl?: string; skipExternalVerification?: boolean }) => Promise<{
    success: boolean;
    report?: any;
    error?: string;
    cancelled?: boolean;
    missingSources?: string[];
    diagnosticId?: string;
  }>;
  roleInsightCancel: () => Promise<{ success: boolean; error?: string }>;
  roleInsightApplyCorrection: (args: {
    analysisId: string;
    requirementId?: string | null;
    kind: string;
    detail?: string;
    evidenceText?: string;
    priority?: string;
    mandatory?: boolean;
    evidenceId?: string;
  }) => Promise<{ success: boolean; report?: any; error?: string }>;
  roleInsightAnswerClarification: (args: {
    analysisId: string;
    requirementId: string;
    answer: string;
    detail?: string;
  }) => Promise<{ success: boolean; report?: any; error?: string }>;
  roleInsightSaveToProfile: (args: {
    analysisId: string;
    requirementId: string;
    claim: string;
  }) => Promise<{ success: boolean; error?: string }>;
  roleInsightPasteJd: (text: string) => Promise<{ success: boolean; error?: string }>;
  roleInsightImportJdUrl: (url: string) => Promise<{ success: boolean; error?: string; sourceUrl?: string }>;
  onRoleInsightProgress: (
    callback: (payload: { stage: string | null; analysing: boolean }) => void,
  ) => () => void;

  // Tavily Search API
  setTavilyApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;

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
  getStealthShortcutGuard: () => Promise<boolean>;
  setStealthShortcutGuard: (enabled: boolean) => Promise<{ success: boolean }>;
  getHideDockIcon: () => Promise<boolean>;
  setHideDockIcon: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  debugDropHotkey: (id: string) => Promise<{ dropped: boolean }>;

  // Ambient AI Chat — when enabled, meetings run without mic/system audio capture
  getAmbientChatEnabled: () => Promise<boolean>;
  setAmbientChatEnabled: (enabled: boolean) => Promise<{ success: boolean }>;
  // The running meeting captures no audio (started with Ambient AI Chat on)
  getMeetingAudioCapture: () => Promise<{ withoutAudio: boolean }>;
  onMeetingAudioCapture: (callback: (data: { withoutAudio: boolean }) => void) => () => void;
  getAutoAnswerEnabled: () => Promise<boolean>;
  setAutoAnswerEnabled: (enabled: boolean) => Promise<{ success: boolean; error?: string; message?: string }>;
  getAutoAnswerAccess: () => Promise<{ available: boolean; allowed: boolean; basis: 'pro' | 'sharing' | 'none'; uploads: boolean; consent: { version: number; grantedAt: string } | null; enabled: boolean }>;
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
  /**
   * #630: 'shown-after-mirror', the screen stopped mirroring and Natively,
   * hidden during it, is back; 'shown-while-mirrored', the user showed it on a
   * mirrored screen.
   */
  onMirrorNotice: (callback: (kind: 'shown-after-mirror' | 'shown-while-mirrored') => void) => () => void;
  getAutoAnswerModelStatus: () => Promise<AutoAnswerModelState>;
  installAutoAnswerModel: () => Promise<AutoAnswerModelState>;
  removeAutoAnswerModel: () => Promise<AutoAnswerModelState>;
  onAutoAnswerModelProgress: (callback: (install: AutoAnswerModelInstall) => void) => () => void;
  getDirectAssistEnabled: () => Promise<boolean>;
  setDirectAssistEnabled: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  onDirectAssistEnabledChanged: (callback: (enabled: boolean) => void) => () => void;
  getCodeVerification: () => Promise<boolean>;
  setCodeVerification: (enabled: boolean) => Promise<{ success: boolean }>;
  getMeetingRetention: () => Promise<'forever' | '7d' | '30d' | 'never'>;
  setMeetingRetention: (
    retention: 'forever' | '7d' | '30d' | 'never',
  ) => Promise<{ success: boolean; error?: string }>;
  onMeetingRetentionChanged: (
    callback: (retention: 'forever' | '7d' | '30d' | 'never') => void,
  ) => () => void;
  getProviderDataScopes: () => Promise<{
    transcript?: boolean;
    screenshots?: boolean;
    reference_files?: boolean;
    profile_history?: boolean;
    embeddings?: boolean;
    post_call_summary?: boolean;
  }>;
  setProviderDataScopes: (scopes: {
    transcript?: boolean;
    screenshots?: boolean;
    reference_files?: boolean;
    profile_history?: boolean;
    embeddings?: boolean;
    post_call_summary?: boolean;
  }) => Promise<{ success: boolean; error?: string }>;
  onProviderDataScopesChanged: (
    callback: (scopes: {
      transcript?: boolean;
      screenshots?: boolean;
      reference_files?: boolean;
      profile_history?: boolean;
      embeddings?: boolean;
      post_call_summary?: boolean;
    }) => void,
  ) => () => void;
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
  setScreenUnderstandingMode: (
    mode: 'vision_first' | 'vision_only' | 'private_vision',
  ) => Promise<{ success: boolean; error?: string }>;
  onScreenUnderstandingModeChanged: (
    callback: (mode: 'vision_first' | 'vision_only' | 'private_vision') => void,
  ) => () => void;
  getTechnicalInterviewVisionFirst: () => Promise<boolean>;
  setTechnicalInterviewVisionFirst: (
    enabled: boolean,
  ) => Promise<{ success: boolean; error?: string }>;
  onTechnicalInterviewVisionFirstChanged: (callback: (enabled: boolean) => void) => () => void;
  /** @deprecated alias for technicalInterviewVisionFirst — retained so older renderer builds keep working. */
  getTechnicalInterviewDirectVision: () => Promise<boolean>;
  /** @deprecated alias for technicalInterviewVisionFirst — retained so older renderer builds keep working. */
  setTechnicalInterviewDirectVision: (
    enabled: boolean,
  ) => Promise<{ success: boolean; error?: string }>;
  /** @deprecated alias for technicalInterviewVisionFirstChanged — retained so older renderer builds keep working. */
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
  guideGet: () => Promise<import('../src/lib/onboarding/firstRunGuide.mjs').GuideState>;
  guideDispatch: (event: import('../src/lib/onboarding/firstRunGuide.mjs').GuideEvent) => Promise<import('../src/lib/onboarding/firstRunGuide.mjs').GuideState>;
  onGuideChanged: (cb: (state: import('../src/lib/onboarding/firstRunGuide.mjs').GuideState) => void) => () => void;
  /** First-launch shortcut tour: taught shortcuts become practice presses. */
  onboardingSetShortcutTour: (active: boolean) => Promise<{ success: boolean }>;
  onOnboardingTourShortcut: (callback: (actionId: string) => void) => () => void;

  // Arch
  getArch: () => Promise<string>;
  getOsVersion: () => Promise<string>;

  // Cropper API
  cropperConfirmed: (bounds: Electron.Rectangle) => void;
  cropperCancelled: () => void;
  onResetCropper: (
    callback: (data: { hudPosition: { x: number; y: number } }) => void,
  ) => () => void;

  // Platform
  platform: NodeJS.Platform;

  // Modes API
  modesGetAll: () => Promise<
    Array<{
      id: string;
      name: string;
      templateType: string;
      customContext: string;
      isActive: boolean;
      createdAt: string;
      referenceFileCount: number;
    }>
  >;
  modesGetActive: () => Promise<{
    id: string;
    name: string;
    templateType: string;
    customContext: string;
    isActive: boolean;
    createdAt: string;
  } | null>;
  modesCreate: (params: {
    name: string;
    templateType: string;
  }) => Promise<{ success: boolean; mode?: any; error?: string }>;
  modesGenerateFromBrief: (params: {
    brief: string;
    requiresGrounding?: boolean;
    templateHint?: string;
    key?: string;
    persist?: boolean;
  }) => Promise<{
    success: boolean;
    mode?: any;
    draft?: any;
    attempts?: number;
    issues?: any[];
    persisted?: boolean;
    error?: string;
  }>;
  /** Present only in NATIVELY_E2E=1 sessions (F-117). */
  e2eInvoke?: (channel: string, ...args: any[]) => Promise<any>;
  modesUpdate: (
    id: string,
    updates: { name?: string; templateType?: string; customContext?: string; sourceContract?: any },
  ) => Promise<{ success: boolean; error?: string }>;
  modesGetSourceContract: (modeId: string) => Promise<any>;
  modesBuildUserSourceContract: (input: {
    modeId: string;
    templateType: string;
    switches: string[];
    hasLiveTranscriptCapable?: boolean;
  }) => Promise<any>;
  /** Context Intelligence V3 — the two-option Answer policy control (§6).
   *  All decisions (v3Enabled, offered, labels) are made main-side; the
   *  renderer only renders what this returns. */
  answerPolicyGet: (input: { modeId?: string; templateType?: string }) => Promise<any>;
  answerPolicySet: (input: { modeId?: string; templateType?: string; policy?: string | null }) => Promise<{ success: boolean; error?: string }>;
  // Context Intelligence V3 rollout controls. Their handlers were registered in
  // ipcHandlers.ts and had NO bridge here and no caller anywhere in the repo,
  // so neither was reachable from a shipped app (`e2eInvoke`, the only generic
  // passthrough, is undefined unless NATIVELY_E2E=1).
  contextIntelligenceFlagGet: () => Promise<{
    ok: boolean; enabled?: boolean; persisted?: boolean | null;
    default?: boolean; envOverride?: string | null; error?: string;
  }>;
  contextIntelligenceFlagSet: (input: { enabled?: boolean | null }) =>
    Promise<{ success: boolean; enabled?: boolean; error?: string }>;
  contextIntelligenceRolloutMetrics: (input?: {
    baselineContamination?: number | null;
    baselineOrchestrationP95Ms?: number | null;
    minTurns?: number;
  }) => Promise<{ ok: boolean; metrics?: any; abort?: any; error?: string }>;
  modesDelete: (id: string) => Promise<{ success: boolean; error?: string }>;
  modesSetActive: (id: string | null) => Promise<{ success: boolean; error?: string }>;
  modesGetReferenceFiles: (
    modeId: string,
  ) => Promise<
    Array<{ id: string; modeId: string; fileName: string; content: string; createdAt: string }>
  >;
  modesUploadReferenceFile: (
    modeId: string,
  ) => Promise<{ success: boolean; cancelled?: boolean; file?: any; error?: string }>;
  modesDeleteReferenceFile: (id: string) => Promise<{ success: boolean; error?: string }>;
  modesGetReferenceFileStatus: (
    modeId: string,
  ) => Promise<{ success: boolean; statuses?: Array<{ fileId: string; fileName: string; status: string; chunkCount: number }>; error?: string }>;
  onModeFileIndexStatus: (callback: (data: { modeId: string; fileId: string; phase: 'indexing' | 'done' }) => void) => () => void;
  onKnowledgeIndexProgress: (callback: (data: { fileId: string; status: string; startedAt?: number; finishedAt?: number; error?: string }) => void) => () => void;
  knowledgeListPacks: (modeId: string) => Promise<{ success: boolean; packs: Array<{ id: string; sourceId: string; fileName: string; cardCount: number; entityCount: number; relationCount: number; packVersion: number; updatedAt: string }>; error?: string }>;
  knowledgeGetPack: (fileId: string) => Promise<{ success: boolean; pack: any | null; error?: string }>;
  knowledgeRegeneratePack: (params: { fileId: string; modeId: string; fileName: string }) => Promise<{ success: boolean; status?: string; pack?: any; error?: string }>;
  knowledgeExportPack: (fileId: string) => Promise<{ success: boolean; cancelled?: boolean; exportedFileCount?: number; destRoot?: string; error?: string }>;
  knowledgeEditCard: (params: { cardId: string; title?: string; body?: string; entities?: string[]; tags?: string[] }) => Promise<{ success: boolean; card?: any; error?: string }>;
  knowledgeApproveCard: (cardId: string) => Promise<{ success: boolean; card?: any; error?: string }>;
  knowledgeRejectCard: (cardId: string) => Promise<{ success: boolean; card?: any; error?: string }>;
  knowledgeRestoreCardVersion: (params: { cardId: string; versionId: string }) => Promise<{ success: boolean; card?: any; error?: string }>;
  knowledgeGetCardHistory: (cardId: string) => Promise<{ success: boolean; versions: any[]; error?: string }>;
  modesGetNoteSections: (modeId: string) => Promise<
    Array<{
      id: string;
      modeId: string;
      title: string;
      description: string;
      sortOrder: number;
      createdAt: string;
    }>
  >;
  modesAddNoteSection: (
    modeId: string,
    title: string,
    description: string,
  ) => Promise<{ success: boolean; section?: any; error?: string }>;
  modesUpdateNoteSection: (
    id: string,
    updates: { title?: string; description?: string },
  ) => Promise<{ success: boolean; error?: string }>;
  modesDeleteNoteSection: (id: string) => Promise<{ success: boolean; error?: string }>;
  modesRemoveAllNoteSections: (modeId: string) => Promise<{ success: boolean; error?: string }>;
  modesApplyNoteTemplate: (modeId: string, templateId: string) => Promise<{ success: boolean; sections?: any[]; error?: string }>;
  modesGetDefaultNoteSections: (modeId: string) => Promise<Array<{ title: string; description: string }>>;

  // Meeting interface theme — cross-window propagation. The settings window
  // writes the new theme to localStorage and calls `setMeetingInterfaceTheme`,
  // which sends an IPC to main; main re-broadcasts to every window so the
  // overlay window's React state stays in sync with the launcher's. Without
  // this, the overlay reads stale theme on next meeting start (half-paint hang).
  setMeetingInterfaceTheme: (theme: string) => void;
  onMeetingInterfaceThemeChanged: (callback: (theme: string) => void) => () => void;
  // Settings → Advanced → "Genie animation", passed to every window the same way.
  setGenieAnimationEnabled: (enabled: boolean) => void;
  onGenieAnimationChanged: (callback: (enabled: boolean) => void) => () => void;
  // Settings → Advanced → "Keep overlay size", passed to every window the same way.
  setKeepOverlaySizeEnabled: (enabled: boolean) => void;
  onKeepOverlaySizeChanged: (callback: (enabled: boolean) => void) => () => void;
  // Settings › Overlay: the meeting overlay's text size in px, passed to every window the same way.
  setOverlayTextSize: (size: number) => void;
  onOverlayTextSizeChanged: (callback: (size: number) => void) => () => void;
  // Settings › Overlay: the meeting overlay's button order, passed to every window the same way.
  setOverlayButtonOrder: (order: string[]) => void;
  onOverlayButtonOrderChanged: (callback: (order: string[]) => void) => () => void;
  setOverlayCustomButtons: (buttons: { id: string; name: string; prompt: string; instruction: string; screenshot: boolean }[]) => void;
  onOverlayCustomButtonsChanged: (callback: (buttons: unknown) => void) => () => void;

  // Cancel the in-flight gemini-chat-stream. Renderer wires this to "drop
  // the current answer" user actions (Escape, navigation, chat-overlay unmount).
  // Without explicit cancel the chat IPC handler keeps streaming tokens that
  // the renderer silently discards — wasting provider quota and feeling slow
  // because a subsequent question's first token has to wait for the prior
  // response to drain through the supersession check.
  cancelChatStream: () => void;
  onDomContextReceived: (
    callback: (dom: string, meta?: DomCaptureMeta, envelope?: unknown) => void,
  ) => () => void;

  // Skills — types live in the interface so the IPC contract is type-checked
  // at preload-build time. The actual upload/outcome types are mirrored
  // (structurally compatible) in src/types/electron.d.ts.
  skillsRefresh: () => Promise<unknown[]>;
  skillsOpenFolder: () => Promise<{ success: boolean; path: string; error?: string }>;
  skillsSetAlwaysOn: (id: string, alwaysOn: boolean) => Promise<{ success: boolean; error?: string }>;
  /** Picks a SKILL.md through main's (capture-guarded) dialog; returns skills:upload's payload. */
  skillsPickFile: () => Promise<{ canceled: boolean; error?: string; payload?: { kind: 'file'; filename: string; contentBase64: string } }>;
  skillsDelete: (id: string) => Promise<{ success: boolean; error?: string }>;
  skillsUpload: (
    payload: SkillUploadPayload,
    opts?: { autoInstall?: boolean }
  ) => Promise<unknown>;
  skillsPreview: (payload: SkillUploadPayload) => Promise<unknown>;
}

export const PROCESSING_EVENTS = {
  //global states
  UNAUTHORIZED: 'procesing-unauthorized',
  NO_SCREENSHOTS: 'processing-no-screenshots',

  //states for generating the initial solution
  INITIAL_START: 'initial-start',
  PROBLEM_EXTRACTED: 'problem-extracted',
  SOLUTION_SUCCESS: 'solution-success',
  INITIAL_SOLUTION_ERROR: 'solution-error',

  //states for processing the debugging
  DEBUG_START: 'debug-start',
  DEBUG_SUCCESS: 'debug-success',
  DEBUG_ERROR: 'debug-error',
} as const;

// Expose the Electron API to the renderer process
contextBridge.exposeInMainWorld('electronAPI', {
  // ── TEST-ONLY eval bridges (gated in main by NODE_ENV==='test') ──────────────
  // Exposed unconditionally but inert in production: the underlying IPC handlers
  // ('test-inject-transcript') refuse unless NODE_ENV==='test'. Used by the real
  // UI eval (intelligence-eval-real-ui) to feed the production transcript path
  // and read profile debug metadata WITHOUT bypassing the UI or leaking content.
  __evalInjectTranscript: (segment: { speaker: string; text: string; timestamp?: number; final?: boolean }) =>
    ipcRenderer.invoke('test-inject-transcript', segment),
  __evalProfileDebug: () => ipcRenderer.invoke('profile:get-status'),
  updateContentDimensions: (dimensions: { width: number; height: number }) =>
    ipcRenderer.invoke('update-content-dimensions', dimensions),
  updateContentDimensionsCentered: (dimensions: { width: number; height: number }) =>
    ipcRenderer.invoke('update-content-dimensions-centered', dimensions),
  // ── Overlay aux windows (pill / resize toggle) coordination ──────────────
  // Overlay renderer → main → aux windows: UI-state broadcast.
  sendOverlayUiState: (state: Record<string, unknown>) =>
    ipcRenderer.invoke('overlay-ui-state', state),
  onOverlayUiState: (callback: (state: Record<string, unknown>) => void) => {
    const subscription = (_: any, state: Record<string, unknown>) => callback(state);
    ipcRenderer.on('overlay-ui-state', subscription);
    return () => {
      ipcRenderer.removeListener('overlay-ui-state', subscription);
    };
  },
  // Aux window → main: the last broadcast, for a window that (re)loaded after it.
  getOverlayUiState: () => ipcRenderer.invoke('overlay-ui-state:get'),
  // Overlay renderer → main: live panel right edge (toggle window rides it).
  sendOverlayToggleAnchor: (payload: { panelRight: number; panelLeft?: number }) =>
    ipcRenderer.invoke('overlay-toggle-anchor', payload),
  // Overlay renderer → main: smooth-resize envelope (see WindowHelper).
  overlayResizeEnvelope: (
    payload:
      | { phase: 'begin'; drag?: { direction: string; startWidth: number; startHeight: number; minWidth: number; minHeight: number; panelLeft: number } }
      | { phase: 'end'; final?: { width: number; height: number } },
  ) => ipcRenderer.invoke('overlay-resize-envelope', payload),
  // Overlay renderer → main: hover hit-test (margins click-through gate).
  setOverlayHoverInteractive: (interactive: boolean, source?: 'probe', idleMs?: number) =>
    ipcRenderer.invoke('overlay-hover-interactive', interactive, source, idleMs),
  // Main → overlay renderer: main reset the gate to interactive (overlay shown).
  onOverlayHoverReset: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('overlay-hover-reset', subscription);
    return () => {
      ipcRenderer.removeListener('overlay-hover-reset', subscription);
    };
  },
  // Main → overlay renderer: where the pointer is, while the gate is shut.
  onOverlayHoverProbe: (callback: (point: { x: number; y: number }) => void) => {
    const subscription = (_: any, point: { x: number; y: number }) => callback(point);
    ipcRenderer.on('overlay-hover-probe', subscription);
    return () => {
      ipcRenderer.removeListener('overlay-hover-probe', subscription);
    };
  },
  // Any Natively window → main: dismiss the overlay dropdowns (settings /
  // model selector). Used by the click-catcher, the aux windows, and the
  // overlay renderer's click-outside handler.
  dismissOverlayPopovers: (opts?: { settings?: boolean; model?: boolean }) =>
    ipcRenderer.invoke('overlay-popovers:dismiss', opts),
  // Aux windows → main → overlay renderer: user actions.
  sendOverlayUiAction: (action: { type: string }) =>
    ipcRenderer.invoke('overlay-ui-action', action),
  // Pill window → main: drag the overlay group as one (macOS: the pill is a
  // child window and must drag its parent; Windows: bypasses the modal move loop).
  sendOverlayGroupDrag: (delta: { dx?: number; dy?: number; phase?: 'start' | 'move' | 'end' }) =>
    ipcRenderer.invoke('overlay-group-drag', delta),
  isOverlayGroupDragManaged: () => ipcRenderer.invoke('overlay-group-drag-managed'),
  onOverlayUiAction: (callback: (action: { type: string }) => void) => {
    const subscription = (_: any, action: { type: string }) => callback(action);
    ipcRenderer.on('overlay-ui-action', subscription);
    return () => {
      ipcRenderer.removeListener('overlay-ui-action', subscription);
    };
  },
  getRecognitionLanguages: () => ipcRenderer.invoke('get-recognition-languages'),
  takeScreenshot: () => ipcRenderer.invoke('take-screenshot'),
  takeSelectiveScreenshot: () => ipcRenderer.invoke('take-selective-screenshot'),
  takeActiveWindowScreenshot: () => ipcRenderer.invoke('take-active-window-screenshot'),
  attachClipboardImage: () => ipcRenderer.invoke('attach-clipboard-image'),
  // The path stays out of the renderer: Electron 32 removed File.path, and
  // only a File the user dropped has one (getPathForFile gives '' otherwise).
  attachLocalImage: (file: File) => ipcRenderer.invoke('attach-local-image', webUtils.getPathForFile(file)),
  getScreenshots: () => ipcRenderer.invoke('get-screenshots'),
  deleteScreenshot: (path: string) => ipcRenderer.invoke('delete-screenshot', path),

  // Event listeners
  onScreenshotTaken: (callback: (data: { path: string; preview: string }) => void) => {
    const subscription = (_: any, data: { path: string; preview: string }) => callback(data);
    ipcRenderer.on('screenshot-taken', subscription);
    return () => {
      ipcRenderer.removeListener('screenshot-taken', subscription);
    };
  },
  onScreenshotAttached: (callback: (data: { path: string; preview: string; formulaCapture?: string; quiet?: boolean }) => void) => {
    const subscription = (_: any, data: { path: string; preview: string; formulaCapture?: string; quiet?: boolean }) => callback(data);
    ipcRenderer.on('screenshot-attached', subscription);
    return () => {
      ipcRenderer.removeListener('screenshot-attached', subscription);
    };
  },
  onCaptureAndProcess: (callback: (data: { path: string; preview: string }) => void) => {
    const subscription = (_: any, data: { path: string; preview: string }) => callback(data);
    ipcRenderer.on('capture-and-process', subscription);
    return () => {
      ipcRenderer.removeListener('capture-and-process', subscription);
    };
  },
  onSolutionsReady: (callback: (solutions: string) => void) => {
    const subscription = (_: any, solutions: string) => callback(solutions);
    ipcRenderer.on('solutions-ready', subscription);
    return () => {
      ipcRenderer.removeListener('solutions-ready', subscription);
    };
  },
  onResetView: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('reset-view', subscription);
    return () => {
      ipcRenderer.removeListener('reset-view', subscription);
    };
  },
  onSolutionStart: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on(PROCESSING_EVENTS.INITIAL_START, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.INITIAL_START, subscription);
    };
  },
  onDebugStart: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on(PROCESSING_EVENTS.DEBUG_START, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.DEBUG_START, subscription);
    };
  },

  onDebugSuccess: (callback: (data: any) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('debug-success', subscription);
    return () => {
      ipcRenderer.removeListener('debug-success', subscription);
    };
  },
  onDebugError: (callback: (error: string) => void) => {
    const subscription = (_: any, error: string) => callback(error);
    ipcRenderer.on(PROCESSING_EVENTS.DEBUG_ERROR, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.DEBUG_ERROR, subscription);
    };
  },
  onSolutionError: (callback: (error: string) => void) => {
    const subscription = (_: any, error: string) => callback(error);
    ipcRenderer.on(PROCESSING_EVENTS.INITIAL_SOLUTION_ERROR, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.INITIAL_SOLUTION_ERROR, subscription);
    };
  },
  onProcessingNoScreenshots: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on(PROCESSING_EVENTS.NO_SCREENSHOTS, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.NO_SCREENSHOTS, subscription);
    };
  },

  onProblemExtracted: (callback: (data: any) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on(PROCESSING_EVENTS.PROBLEM_EXTRACTED, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.PROBLEM_EXTRACTED, subscription);
    };
  },
  onSolutionSuccess: (callback: (data: any) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on(PROCESSING_EVENTS.SOLUTION_SUCCESS, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.SOLUTION_SUCCESS, subscription);
    };
  },
  onUnauthorized: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on(PROCESSING_EVENTS.UNAUTHORIZED, subscription);
    return () => {
      ipcRenderer.removeListener(PROCESSING_EVENTS.UNAUTHORIZED, subscription);
    };
  },
  moveWindowLeft: () => ipcRenderer.invoke('move-window-left'),
  moveWindowRight: () => ipcRenderer.invoke('move-window-right'),
  moveWindowUp: () => ipcRenderer.invoke('move-window-up'),
  moveWindowDown: () => ipcRenderer.invoke('move-window-down'),
  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowMaximize: () => ipcRenderer.invoke('window-maximize'),
  windowClose: () => ipcRenderer.invoke('window-close'),
  getQuitWhenClosingWithoutTray: () => ipcRenderer.invoke('get-quit-when-closing-without-tray'),
  setQuitWhenClosingWithoutTray: (enabled: boolean) => ipcRenderer.invoke('set-quit-when-closing-without-tray', enabled),
  windowIsMaximized: () => ipcRenderer.invoke('window-is-maximized'),

  analyzeImageFile: (path: string) => ipcRenderer.invoke('analyze-image-file', path),
  quitApp: () => ipcRenderer.invoke('quit-app'),
  restartApp: () => ipcRenderer.invoke('restart-app'),
  toggleWindow: () => ipcRenderer.invoke('toggle-window'),
  showWindow: (inactive?: boolean) => ipcRenderer.invoke('show-window', inactive),
  hideWindow: () => ipcRenderer.invoke('hide-window'),
  showOverlay: () => ipcRenderer.invoke('show-overlay'),
  prepareFirstAnswer: () => ipcRenderer.invoke('prepare-first-answer'),
  hideOverlay: () => ipcRenderer.invoke('hide-overlay'),
  getMeetingActive: () => ipcRenderer.invoke('get-meeting-active'),
  onMeetingStateChanged: (callback: (data: { isActive: boolean }) => void) => {
    const subscription = (_: any, data: { isActive: boolean }) => callback(data);
    ipcRenderer.on('meeting-state-changed', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-state-changed', subscription);
    };
  },
  onWindowMaximizedChanged: (callback: (isMaximized: boolean) => void) => {
    const subscription = (_: any, isMaximized: boolean) => callback(isMaximized);
    ipcRenderer.on('window-maximized-changed', subscription);
    return () => {
      ipcRenderer.removeListener('window-maximized-changed', subscription);
    };
  },
  onEnsureExpanded: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('ensure-expanded', subscription);
    return () => {
      ipcRenderer.removeListener('ensure-expanded', subscription);
    };
  },
  // toggleAdvancedSettings was removed (F-121): it invoked
  // 'toggle-advanced-settings', a channel no handler ever registered — any
  // caller got a silent "No handler registered" rejection. Zero call sites.
  openSettingsTab: (tab: string) => ipcRenderer.invoke('settings:open-tab', tab),
  onOpenSettingsTab: (callback: (tab: string) => void) => {
    const subscription = (_: any, tab: string) => callback(tab);
    ipcRenderer.on('settings:open-tab', subscription);
    return () => {
      ipcRenderer.removeListener('settings:open-tab', subscription);
    };
  },
  openExternal: (url: string, opts?: { surface?: string }) => ipcRenderer.invoke('open-external', url, opts),
  // Two-letter country of this computer's internet address, or null (src/lib/ipCountry.mjs).
  getIpCountry: (): Promise<string | null> => ipcRenderer.invoke('ip-country'),
  // Where this computer is right now, and the countries the checkout does not accept; null when it cannot be told.
  getCheckoutGeo: (): Promise<{ country: string | null; noCheckout: string[] | null } | null> => ipcRenderer.invoke('checkout-geo'),
  // Which kinds of Natively key are saved here (a plan's, a pack's). Never the keys.
  getSavedKeyKinds: (): Promise<SavedKeyKinds> => ipcRenderer.invoke('saved-key-kinds'),
  // A checkout link just opened in the browser (any buy button, any window). Sent to the launcher only.
  onCheckoutOpened: (callback: (checkout: OpenedCheckout) => void) => {
    const subscription = (_: any, checkout: OpenedCheckout) => callback(checkout);
    ipcRenderer.on('checkout-opened', subscription);
    return () => {
      ipcRenderer.removeListener('checkout-opened', subscription);
    };
  },
  // Genie snapshots (electron/genieSnapshots.ts): pictures of popup cards the
  // genie warps. capture reads this window's own compositor output.
  genieSnapshotCapture: (rect: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('genie-snapshot:capture', rect) as Promise<{ png: Uint8Array; width: number; height: number } | null>,
  genieSnapshotSave: (key: string, png: Uint8Array) => ipcRenderer.invoke('genie-snapshot:save', key, png) as Promise<boolean>,
  genieSnapshotLoad: (key: string) => ipcRenderer.invoke('genie-snapshot:load', key) as Promise<Uint8Array | null>,
  genieSnapshotList: () => ipcRenderer.invoke('genie-snapshot:list') as Promise<string[]>,
  genieSnapshotClear: (prefix?: string) => ipcRenderer.invoke('genie-snapshot:clear', prefix) as Promise<boolean>,
  // UX2: in-app TCC repair. Returns { ok, bundleId, results, promptRelaunch, message }.
  // Renderer should show the `message` and prompt the user to fully quit and reopen.
  repairTccPermissions: () => ipcRenderer.invoke('repair-tcc-permissions'),
  setUndetectable: (state: boolean) => ipcRenderer.invoke('set-undetectable', state),
  getUndetectable: () => ipcRenderer.invoke('get-undetectable'),
  setOverlayMousePassthrough: (enabled: boolean) =>
    ipcRenderer.invoke('set-overlay-mouse-passthrough', enabled),
  toggleOverlayMousePassthrough: () => ipcRenderer.invoke('toggle-overlay-mouse-passthrough'),
  getOverlayMousePassthrough: () => ipcRenderer.invoke('get-overlay-mouse-passthrough'),
  setOpenAtLogin: (open: boolean) => ipcRenderer.invoke('set-open-at-login', open),
  getOpenAtLogin: () => ipcRenderer.invoke('get-open-at-login'),
  setDisguise: (mode: 'terminal' | 'settings' | 'activity' | 'none') =>
    ipcRenderer.invoke('set-disguise', mode),
  getDisguise: () => ipcRenderer.invoke('get-disguise'),
  onDisguiseChanged: (callback: (mode: 'terminal' | 'settings' | 'activity' | 'none') => void) => {
    const subscription = (_: any, mode: any) => callback(mode);
    ipcRenderer.on('disguise-changed', subscription);
    return () => {
      ipcRenderer.removeListener('disguise-changed', subscription);
    };
  },

  // Skills — local SKILL.md instructions surfaced in Settings and the overlay.
  skillsRefresh: () => ipcRenderer.invoke('skills:list'),
  skillsOpenFolder: () => ipcRenderer.invoke('skills:open-folder'),
  skillsPickFile: () => ipcRenderer.invoke('skills:pick-file'),
  skillsSetAlwaysOn: (id: string, alwaysOn: boolean) => ipcRenderer.invoke('skills:set-always-on', id, alwaysOn),
  // Per-skill management: hard-delete. Built-ins are refused inside the
  // manager. Enable/disable is intentionally NOT exposed — users who don't
  // want a skill delete it instead (see SkillsSettings.tsx).
  skillsDelete: (id: string) => ipcRenderer.invoke('skills:delete', id),
  // Skill upload — step-3 wiring. `skillsUpload` is the general call (opts.autoInstall
  // defaults to false on the renderer side; main process uses ?? false). `skillsPreview`
  // is sugar for `autoInstall: false` — the renderer's confirm step calls `skillsUpload`
  // again with `autoInstall: true` to commit.
  skillsUpload: (payload: SkillUploadPayload, opts?: { autoInstall?: boolean }) =>
    ipcRenderer.invoke('skills:upload', payload, opts),
  skillsPreview: (payload: SkillUploadPayload) =>
    ipcRenderer.invoke('skills:upload', payload, { autoInstall: false }),

  // Phone Mirror — stream live AI responses to a paired phone over the LAN.
  phoneMirrorGetInfo: () => ipcRenderer.invoke('phone-mirror:get-info'),
  phoneMirrorEnable: (exposeOnLan: boolean) =>
    ipcRenderer.invoke('phone-mirror:enable', exposeOnLan),
  phoneMirrorDisable: () => ipcRenderer.invoke('phone-mirror:disable'),
  phoneMirrorSetLan: (exposeOnLan: boolean) =>
    ipcRenderer.invoke('phone-mirror:set-lan', exposeOnLan),
  phoneMirrorRotateToken: () => ipcRenderer.invoke('phone-mirror:rotate-token'),
  phoneMirrorSetKeepDesktopHidden: (enabled: boolean) =>
    ipcRenderer.invoke('phone-mirror:set-keep-desktop-hidden', enabled),
  phoneMirrorArmExtension: () => ipcRenderer.invoke('phone-mirror:arm-extension'),
  phoneMirrorListTabs: () => ipcRenderer.invoke('phone-mirror:list-tabs'),
  phoneMirrorCaptureTab: (tabId: number) => ipcRenderer.invoke('phone-mirror:capture-tab', tabId),
  phoneMirrorRequestAutoContext: () => ipcRenderer.invoke('phone-mirror:request-auto-context'),
  phoneMirrorPushScreenshot: (screenshotPath?: string) =>
    ipcRenderer.invoke('phone-mirror:push-screenshot', screenshotPath),
  // The overlay's attached-screenshot tray, and the screenshots a question was
  // sent with, mirrored on the phone (overlay window only; main checks).
  phoneMirrorSetAttachments: (items: Array<{ path: string; preview: string }>) =>
    ipcRenderer.send('phone-mirror:attachments', items),
  phoneMirrorImagesSent: (id: string, paths: string[]) =>
    ipcRenderer.send('phone-mirror:images-sent', id, paths),
  // The Answer button is recording the mic (reads Stop); the phone's chip follows.
  phoneMirrorSetRecording: (active: boolean) =>
    ipcRenderer.send('phone-mirror:recording', active),
  // The phone took a screenshot or photo off the tray; the overlay removes it.
  onPhoneMirrorDetach: (callback: (data: { path: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('phone-mirror:detach', subscription);
    return () => {
      ipcRenderer.removeListener('phone-mirror:detach', subscription);
    };
  },
  // Smart Browser Context v2 — auto-capture settings.
  browserContextGetSettings: () => ipcRenderer.invoke('browser-context:get-settings'),
  browserContextSetSettings: (patch: Record<string, boolean>) =>
    ipcRenderer.invoke('browser-context:set-settings', patch),
  onPhoneMirrorStatus: (callback: (info: any) => void) => {
    const subscription = (_: any, info: any) => callback(info);
    ipcRenderer.on('phone-mirror:status', subscription);
    return () => {
      ipcRenderer.removeListener('phone-mirror:status', subscription);
    };
  },
  onPhoneMirrorIncomingChat: (callback: (data: { message: string; streamId: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('phone-mirror:incoming-chat', subscription);
    return () => {
      ipcRenderer.removeListener('phone-mirror:incoming-chat', subscription);
    };
  },

  onSettingsVisibilityChange: (callback: (isVisible: boolean) => void) => {
    const subscription = (_: any, isVisible: boolean) => callback(isVisible);
    ipcRenderer.on('settings-visibility-changed', subscription);
    return () => {
      ipcRenderer.removeListener('settings-visibility-changed', subscription);
    };
  },

  onToggleExpand: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('toggle-expand', subscription);
    return () => {
      ipcRenderer.removeListener('toggle-expand', subscription);
    };
  },

  // LLM Model Management
  getCurrentLlmConfig: () => ipcRenderer.invoke('get-current-llm-config'),
  getAvailableOllamaModels: () => ipcRenderer.invoke('get-available-ollama-models'),
  getLocalFallbackStatus: () => ipcRenderer.invoke('get-local-fallback-status'),
  getProviderStatuses: () => ipcRenderer.invoke('get-provider-statuses'),
  getProviderStatus: (id: string) => ipcRenderer.invoke('get-provider-status', id),
  onProviderStatusChanged: (callback: (status: any) => void) => {
    const subscription = (_: any, status: any) => callback(status);
    ipcRenderer.on('provider-status-changed', subscription);
    return () => ipcRenderer.removeListener('provider-status-changed', subscription);
  },
  getLocalFallbackPreflight: () => ipcRenderer.invoke('get-local-fallback-preflight'),
  runLocalFallbackPreflight: () => ipcRenderer.invoke('run-local-fallback-preflight'),
  switchToOllama: (model?: string, url?: string) =>
    ipcRenderer.invoke('switch-to-ollama', model, url),
  switchToGemini: (apiKey?: string, modelId?: string) =>
    ipcRenderer.invoke('switch-to-gemini', apiKey, modelId),
  testLlmConnection: (provider: 'gemini' | 'groq' | 'openai' | 'claude' | 'deepseek' | 'nvidia_nim' | 'openrouter' | 'fluxion' | 'agentrouter' | 'opencode', apiKey: string) =>
    ipcRenderer.invoke('test-llm-connection', provider, apiKey),
  selectServiceAccount: () => ipcRenderer.invoke('select-service-account'),

  // API Key Management
  setGeminiApiKey: (apiKey: string) => ipcRenderer.invoke('set-gemini-api-key', apiKey),
  setGroqApiKey: (apiKey: string) => ipcRenderer.invoke('set-groq-api-key', apiKey),
  setOpenaiApiKey: (apiKey: string) => ipcRenderer.invoke('set-openai-api-key', apiKey),
  setClaudeApiKey: (apiKey: string) => ipcRenderer.invoke('set-claude-api-key', apiKey),
  setDeepseekApiKey: (apiKey: string) => ipcRenderer.invoke('set-deepseek-api-key', apiKey),
  setNvidiaNimApiKey: (apiKey: string) => ipcRenderer.invoke('set-nvidia-nim-api-key', apiKey),
  setOpenrouterApiKey: (apiKey: string) => ipcRenderer.invoke('set-openrouter-api-key', apiKey),
  setFluxionConfig: (config: { apiKey?: string; protocol?: 'openai' | 'anthropic' }) => ipcRenderer.invoke('set-fluxion-config', config),
  setAgentRouterApiKey: (apiKey: string) => ipcRenderer.invoke('set-agentrouter-api-key', apiKey),
  setLitellmConfig: (config: { apiKey: string; baseURL: string; maxTokens?: number }) => ipcRenderer.invoke('set-litellm-config', config),
  getAvailableLiteLLMModels: () => ipcRenderer.invoke('get-available-litellm-models'),
  refreshLiteLLMModels: () => ipcRenderer.invoke('refresh-litellm-models'),
  setNinerouterConfig: (config: { apiKey: string; baseURL: string; maxTokens?: number; thinking?: string }) => ipcRenderer.invoke('set-ninerouter-config', config),
  getAvailableNinerouterModels: () => ipcRenderer.invoke('get-available-ninerouter-models'),
  refreshNinerouterModels: () => ipcRenderer.invoke('refresh-ninerouter-models'),
  testNinerouterConnection: (config?: { apiKey?: string; baseURL?: string }) => ipcRenderer.invoke('test-ninerouter-connection', config),
  // OpenCode — one key, four wire protocols. Models are stored prefixed
  // (`opencode/<id>`); the metadata that decides the protocol is persisted main-side.
  setOpencodeApiKey: (apiKey: string) => ipcRenderer.invoke('set-opencode-api-key', apiKey),
  getAvailableOpencodeModels: () => ipcRenderer.invoke('get-available-opencode-models'),
  getCloudFetchedModels: () => ipcRenderer.invoke('get-cloud-fetched-models'),
  getDisabledProviders: () => ipcRenderer.invoke('get-disabled-providers'),
  setDisabledProviders: (providers: string[]) => ipcRenderer.invoke('set-disabled-providers', providers),
  setCloudEnabledModels: (provider: string, models: string[]) => ipcRenderer.invoke('set-cloud-enabled-models', provider, models),
  setNativelyApiKey: (apiKey: string) => ipcRenderer.invoke('set-natively-api-key', apiKey),

  // ── In-app review / testimonial prompt ─────────────────────────────────
  reviewGetPromptState: () => ipcRenderer.invoke('review:get-prompt-state'),
  reviewFlushSession: () => ipcRenderer.invoke('review:flush-session'),
  reviewMarkShown: () => ipcRenderer.invoke('review:mark-shown'),
  reviewDismissLater: () => ipcRenderer.invoke('review:dismiss-later'),
  reviewDismissForever: () => ipcRenderer.invoke('review:dismiss-forever'),
  reviewGetIdentityKind: () => ipcRenderer.invoke('review:get-identity-kind'),
  reviewSubmit: (payload: { rating: number; review_text: string | null; contactEmail?: string }) => ipcRenderer.invoke('review:submit', payload),
  reviewUpdateTestimonial: (payload: {
    review_id: string;
    name: string | null;
    role: string | null;
    company: string | null;
    can_use_publicly: boolean;
    display_name_publicly: boolean;
  }) => ipcRenderer.invoke('review:update-testimonial', payload),
  getNativelyUsage: (force?: boolean, which?: 'active' | 'main' | 'pack') =>
    ipcRenderer.invoke('get-natively-usage', force || which ? { ...(force ? { force: true } : {}), ...(which ? { which } : {}) } : undefined),
  getNativelyUpgradeLink: (family?: 'pack' | 'plan') => ipcRenderer.invoke('get-natively-upgrade-link', family),
  nativelyYearlyUpgrade: (plan: string, expectedAmount?: number) => ipcRenderer.invoke('natively-yearly-upgrade', plan, expectedAmount),
  getNativelyPackKey: () => ipcRenderer.invoke('get-natively-pack-key'),
  removeNativelyPackKey: () => ipcRenderer.invoke('remove-natively-pack-key'),
  onNativelyPackFallbackChanged: (cb: (state: { held: boolean; inUse: boolean; until: string | null; reason: string }) => void) => {
    const handler = (_: unknown, state: { held: boolean; inUse: boolean; until: string | null; reason: string }) => cb(state);
    ipcRenderer.on('natively-pack-fallback-changed', handler);
    return () => { ipcRenderer.removeListener('natively-pack-fallback-changed', handler); };
  },
  getNativelyPlans: () => ipcRenderer.invoke('get-natively-plans'),
  resendNativelyKey: (email: string) => ipcRenderer.invoke('resend-natively-key', email),
  getStoredCredentials: () => ipcRenderer.invoke('get-stored-credentials'),
  // R-10 resolution flow: ambiguous credential stores (names + last-4 only).
  getAmbiguousCredentialStores: () => ipcRenderer.invoke('credentials:get-ambiguous-stores'),
  resolveAmbiguousCredentialStores: (choice: 'keyring' | 'fallback' | 'merge') =>
    ipcRenderer.invoke('credentials:resolve-ambiguous-stores', choice),

  // Permissions
  checkPermissions: () => ipcRenderer.invoke('permissions:check'),
  requestMicPermission: () => ipcRenderer.invoke('permissions:request-mic'),
  openMicSettings: () => ipcRenderer.invoke('permissions:open-mic-settings'),

  // Free Trial
  startTrial: (surface?: string) => ipcRenderer.invoke('trial:start', surface),
  getTrialStatus: () => ipcRenderer.invoke('trial:status'),
  getLocalTrial: () => ipcRenderer.invoke('trial:get-local'),
  convertTrial: (choice: string) => ipcRenderer.invoke('trial:convert', choice),
  endTrialByok: (opts?: { force?: boolean }) => ipcRenderer.invoke('trial:end-byok', opts),
  onTrialEnded: (cb: (data: { choice: string; expiresAt?: string; showEndedCard?: boolean }) => void) => {
    const sub = (_: any, data: any) => cb(data);
    ipcRenderer.on('trial-ended', sub);
    return () => ipcRenderer.removeListener('trial-ended', sub);
  },
  onPackEnded: (cb: (data: { reason: string | null }) => void) => {
    const sub = (_: any, data: any) => cb({ reason: typeof data?.reason === 'string' ? data.reason : null });
    ipcRenderer.on('pack-ended', sub);
    return () => ipcRenderer.removeListener('pack-ended', sub);
  },
  onPackRenewed: (cb: () => void) => {
    const sub = () => cb();
    ipcRenderer.on('pack-renewed', sub);
    return () => ipcRenderer.removeListener('pack-renewed', sub);
  },
  onTrialAllowanceLow: (cb: (data: { expiresAt?: string | null }) => void) => {
    const sub = (_: any, data: any) => cb(data);
    ipcRenderer.on('trial-allowance-low', sub);
    return () => ipcRenderer.removeListener('trial-allowance-low', sub);
  },
  cardsGet: () => ipcRenderer.invoke('cards:get'),
  cardsRecord: (id: string, outcome: string, meta?: { until?: number }) => ipcRenderer.invoke('cards:record', id, outcome, meta),
  funnelTrack: (eventType: string, props?: Record<string, string | number | boolean>) => ipcRenderer.invoke('funnel:track', eventType, props),
  funnelLastCheckout: () => ipcRenderer.invoke('funnel:last-checkout'),
  funnelEnabled: () => ipcRenderer.invoke('funnel:enabled'),
  cardsImportLegacy: (legacy: Record<string, unknown>) => ipcRenderer.invoke('cards:import-legacy', legacy),
  onCardsChanged: (cb: (ledger: any) => void) => {
    const sub = (_: any, ledger: any) => cb(ledger);
    ipcRenderer.on('cards:changed', sub);
    return () => ipcRenderer.removeListener('cards:changed', sub);
  },
  noticesGetCurrent: () => ipcRenderer.invoke('notices:get-current'),
  noticesCheckIfDue: () => ipcRenderer.invoke('notices:check-if-due'),
  noticesRecord: (campaignId: string, event: 'shown' | 'clicked' | 'closed' | 'render_failed', meta?: { buttonId?: string; version?: string }) => ipcRenderer.invoke('notices:record', campaignId, event, meta),
  onNoticesChanged: (cb: () => void) => {
    const sub = () => cb();
    ipcRenderer.on('notices:changed', sub);
    return () => ipcRenderer.removeListener('notices:changed', sub);
  },
  onTrialStarted: (cb: (data: any) => void) => {
    const sub = (_: any, data: any) => cb(data);
    ipcRenderer.on('trial-started', sub);
    return () => ipcRenderer.removeListener('trial-started', sub);
  },
  onTrialAutoStart: (cb: (data: any) => void) => {
    const sub = (_: any, data: any) => cb(data);
    ipcRenderer.on('trial-auto-start', sub);
    return () => ipcRenderer.removeListener('trial-auto-start', sub);
  },

  // STT Provider Management
  setSttProvider: (
    provider:
      | 'none'
      | 'google'
      | 'groq'
      | 'openai'
      | 'deepgram'
      | 'elevenlabs'
      | 'azure'
      | 'ibmwatson'
      | 'soniox'
      | 'qwen'
      | 'nvidia_nim'
      | 'natively'
      | 'local-whisper' | 'apple-speech',
  ) => ipcRenderer.invoke('set-stt-provider', provider),
  getSttProvider: () => ipcRenderer.invoke('get-stt-provider'),
  getAppleSpeechLocales: () => ipcRenderer.invoke('apple-speech:get-locales'),
  installAppleSpeechLocale: (locale: string) => ipcRenderer.invoke('apple-speech:install-locale', locale),
  releaseAppleSpeechLocale: (locale: string) => ipcRenderer.invoke('apple-speech:release-locale', locale),
  onAppleSpeechInstallProgress: (cb: (data: { locale: string; fraction: number }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('apple-speech:install-progress', listener);
    return () => ipcRenderer.removeListener('apple-speech:install-progress', listener);
  },
  setGroqSttApiKey: (apiKey: string) => ipcRenderer.invoke('set-groq-stt-api-key', apiKey),
  setOpenAiSttApiKey: (apiKey: string) => ipcRenderer.invoke('set-openai-stt-api-key', apiKey),
  setOpenAiSttBaseUrl: (url: string) => ipcRenderer.invoke('set-openai-stt-base-url', url),
  setDeepgramApiKey: (apiKey: string) => ipcRenderer.invoke('set-deepgram-api-key', apiKey),
  setElevenLabsApiKey: (apiKey: string) => ipcRenderer.invoke('set-elevenlabs-api-key', apiKey),
  setAzureApiKey: (apiKey: string) => ipcRenderer.invoke('set-azure-api-key', apiKey),
  setAzureRegion: (region: string) => ipcRenderer.invoke('set-azure-region', region),
  setIbmWatsonApiKey: (apiKey: string) => ipcRenderer.invoke('set-ibmwatson-api-key', apiKey),
  setGroqSttModel: (model: string) => ipcRenderer.invoke('set-groq-stt-model', model),
  setSonioxApiKey: (apiKey: string) => ipcRenderer.invoke('set-soniox-api-key', apiKey),
  setQwenAsrApiKey: (apiKey: string) => ipcRenderer.invoke('set-qwen-asr-api-key', apiKey),
  setNvidiaNimSttModel: (model: string) => ipcRenderer.invoke('set-nvidia-nim-stt-model', model),
  setSttModel: (provider: 'deepgram' | 'openai', model: string) => ipcRenderer.invoke('set-stt-model', provider, model),
  setIbmWatsonRegion: (region: string) => ipcRenderer.invoke('set-ibmwatson-region', region),
  testSttConnection: (
    provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'qwen' | 'nvidia_nim',
    apiKey: string,
    region?: string,
  ) => ipcRenderer.invoke('test-stt-connection', provider, apiKey, region),
  localWhisperGetModels: () => ipcRenderer.invoke('local-whisper-get-models'),
  localWhisperGetRecoveryNotice: () => ipcRenderer.invoke('local-whisper-get-recovery-notice'),
  onnxGetRecoveryNotice: (family) => ipcRenderer.invoke('onnx-get-recovery-notice', family),
  onnxResetFamily: (family) => ipcRenderer.invoke('onnx-reset-family', family),
  localWhisperSetModel: (modelId: string) => ipcRenderer.invoke('local-whisper-set-model', modelId),
  // In-app recovery: resets the active local-Whisper model + per-channel
  // overrides back to the safe fallback. See electron/ipcHandlers.ts handler.
  localWhisperResetToDefault: () => ipcRenderer.invoke('local-whisper-reset-to-default'),
  userBioGet: () => ipcRenderer.invoke('user-bio-get'),
  userBioSet: (bio: string) => ipcRenderer.invoke('user-bio-set', bio),
  liveNotesShortenLine: (line: string) => ipcRenderer.invoke('live-notes:shorten-line', line),
  liveNotesAttachImage: () => ipcRenderer.invoke('live-notes:attach-image'),
  followMicDeviceGet: () => ipcRenderer.invoke('follow-mic-device-get'),
  followMicDeviceSet: (enabled: boolean) => ipcRenderer.invoke('follow-mic-device-set', enabled),
  roomSpeakersGet: () => ipcRenderer.invoke('room-speakers-get'),
  roomSpeakersSet: (enabled: boolean) => ipcRenderer.invoke('room-speakers-set', enabled),
  localWhisperGetChannelConfig: () => ipcRenderer.invoke('local-whisper-get-channel-config'),
  localWhisperSetChannelConfig: (cfg: {
    enabled?: boolean;
    micModelId?: string;
    systemModelId?: string;
    globalModelId?: string;
    cohereShared?: boolean;
  }) => ipcRenderer.invoke('local-whisper-set-channel-config', cfg),
  localWhisperDeleteModel: (modelId: string) =>
    ipcRenderer.invoke('local-whisper-delete-model', modelId),
  localWhisperStartDownload: (modelId: string) =>
    ipcRenderer.invoke('local-whisper-start-download', modelId),
  localWhisperCancelDownload: (modelId: string) =>
    ipcRenderer.invoke('local-whisper-cancel-download', modelId),
  localWhisperGetDownloadState: (modelId?: string) =>
    ipcRenderer.invoke('local-whisper-get-download-state', modelId),
  onLocalWhisperDownloadProgress: (cb: (data: { modelId: string; progress: number }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-whisper-download-progress', listener);
    return () => ipcRenderer.removeListener('local-whisper-download-progress', listener);
  },
  onLocalWhisperDownloadComplete: (cb: (data: { modelId: string }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-whisper-download-complete', listener);
    return () => ipcRenderer.removeListener('local-whisper-download-complete', listener);
  },
  onLocalWhisperDownloadError: (cb: (data: { modelId: string; error: string }) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('local-whisper-download-error', listener);
    return () => ipcRenderer.removeListener('local-whisper-download-error', listener);
  },
  localWhisperPreload: (modelId?: string) => ipcRenderer.invoke('local-whisper-preload', modelId),
  localWhisperGetHardware: () => ipcRenderer.invoke('local-whisper-get-hardware'),

  // STT Config Events (Adapted from public PR #173 — verify premium interaction)
  onSttConfigChanged: (callback: (data: { configured: boolean; provider: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('stt-config-changed', subscription);
    return () => {
      ipcRenderer.removeListener('stt-config-changed', subscription);
    };
  },
  onCredentialsChanged: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('credentials-changed', subscription);
    return () => {
      ipcRenderer.removeListener('credentials-changed', subscription);
    };
  },
  // Hindsight: the app-managed companion server inherited the OLD AI-provider env at
  // spawn and won't pick up new keys until restart. HindsightManager.notifyHindsightOfKeyChange
  // broadcasts this event after every AI key save; the Intelligence Settings panel surfaces
  // a small inline nudge so the user knows what to do.
  onHindsightRestartNeeded: (callback: (data: { provider: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('hindsight-restart-needed', subscription);
    return () => {
      ipcRenderer.removeListener('hindsight-restart-needed', subscription);
    };
  },
  // Hindsight: lifecycle state broadcasts from the main process. `state` is one of
  // 'spawning' | 'ready' | 'unreachable' | 'spawn-failed'. The persistent top-of-overlay
  // banner subscribes once and surfaces a "View log" affordance on failure states.
  onHindsightStatus: (callback: (data: { state: string; reason?: string; logPath?: string; at?: number }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('hindsight-status', subscription);
    return () => {
      ipcRenderer.removeListener('hindsight-status', subscription);
    };
  },
  // Hindsight: the last lifecycle status broadcast (null before the first), for a
  // window that subscribes after it went out.
  getHindsightStatus: () => ipcRenderer.invoke('hindsight:get-status'),
  // Hindsight: open the server's log file in the OS default viewer. Restricted to the
  // Hindsight log path (under app userData); renderer cannot pass arbitrary paths.
  openHindsightLog: () => ipcRenderer.invoke('open-hindsight-log'),
  // User-initiated Hindsight opt-out. Sets the explicit-disable sentinel so the synthetic
  // default can't silently re-enable Hindsight on next launch. Idempotent.
  disableHindsight: () => ipcRenderer.invoke('hindsight:disable'),

  // Native Audio Service Events
  onNativeAudioTranscript: (
    callback: (transcript: { speaker: string; text: string; final: boolean }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('native-audio-transcript', subscription);
    return () => {
      ipcRenderer.removeListener('native-audio-transcript', subscription);
    };
  },
  onNativeAudioSuggestion: (
    callback: (suggestion: { context: string; lastQuestion: string; confidence: number }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('native-audio-suggestion', subscription);
    return () => {
      ipcRenderer.removeListener('native-audio-suggestion', subscription);
    };
  },
  onNativeAudioConnected: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('native-audio-connected', subscription);
    return () => {
      ipcRenderer.removeListener('native-audio-connected', subscription);
    };
  },
  onNativeAudioDisconnected: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('native-audio-disconnected', subscription);
    return () => {
      ipcRenderer.removeListener('native-audio-disconnected', subscription);
    };
  },
  onSuggestionGenerated: (
    callback: (data: { question: string; suggestion: string; confidence: number; sourceLabel?: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('suggestion-generated', subscription);
    return () => {
      ipcRenderer.removeListener('suggestion-generated', subscription);
    };
  },
  onSuggestionProcessingStart: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('suggestion-processing-start', subscription);
    return () => {
      ipcRenderer.removeListener('suggestion-processing-start', subscription);
    };
  },
  onSuggestionError: (callback: (error: { error: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('suggestion-error', subscription);
    return () => {
      ipcRenderer.removeListener('suggestion-error', subscription);
    };
  },
  generateSuggestion: (context: string, lastQuestion: string) =>
    ipcRenderer.invoke('generate-suggestion', context, lastQuestion),

  getNativeAudioStatus: () => ipcRenderer.invoke('native-audio-status'),
  getInputDevices: () => ipcRenderer.invoke('get-input-devices'),
  setMeetingInputDevice: (deviceId: string | null) => ipcRenderer.invoke('meeting:set-input-device', deviceId),
  getOutputDevices: () => ipcRenderer.invoke('get-output-devices'),
  setRecognitionLanguage: (key: string) => ipcRenderer.invoke('set-recognition-language', key),
  getAiResponseLanguages: () => ipcRenderer.invoke('get-ai-response-languages'),
  setAiResponseLanguage: (language: string) =>
    ipcRenderer.invoke('set-ai-response-language', language),
  getSttLanguage: () => ipcRenderer.invoke('get-stt-language'),
  getUserDictionary: () => ipcRenderer.invoke('user-dictionary-get'),
  setUserDictionary: (terms: string[]) => ipcRenderer.invoke('user-dictionary-set', terms),
  getAiResponseLanguage: () => ipcRenderer.invoke('get-ai-response-language'),
  onSttLanguageAutoDetected: (callback: (bcp47: string) => void) => {
    const subscription = (_: any, bcp47: string) => callback(bcp47);
    ipcRenderer.on('stt-language-auto-detected', subscription);
    return () => {
      ipcRenderer.removeListener('stt-language-auto-detected', subscription);
    };
  },
  onSystemAudioPermissionDenied: (callback: (message: string, titleKey?: string) => void) => {
    // `titleKey` is the i18n key for the banner heading (main.ts
    // permissionTitleKey). Optional second argument — older main-process
    // emitters send only `message`, in which case the renderer falls back to
    // a generic title.
    const subscription = (_: any, message: string, titleKey?: string) => callback(message, titleKey);
    ipcRenderer.on('system-audio-permission-denied', subscription);
    return () => {
      ipcRenderer.removeListener('system-audio-permission-denied', subscription);
    };
  },
  getSystemAudioPermissionWarning: () => ipcRenderer.invoke('get-system-audio-permission-warning'),
  onDeviceSelectionApplied: (
    callback: (payload: {
      kind: 'input' | 'output';
      requested: string | null;
      actual: string | null;
      fellBack: boolean;
      reason?: string;
    }) => void,
  ) => {
    const subscription = (_: any, payload: any) => callback(payload);
    ipcRenderer.on('device-selection-applied', subscription);
    return () => {
      ipcRenderer.removeListener('device-selection-applied', subscription);
    };
  },
  onAudioCaptureFailed: (
    callback: (payload: {
      channel: 'system' | 'mic';
      message: string;
      attempt: number;
      maxAttempts: number;
      terminal?: boolean;
      stuck?: boolean;
      titleKey?: string;
      advisory?: boolean;
      permission?: boolean;
      clearsOnRecovery?: boolean;
      recovered?: boolean;
    }) => void,
  ) => {
    const subscription = (_: any, payload: any) => callback(payload);
    ipcRenderer.on('audio-capture-failed', subscription);
    return () => {
      ipcRenderer.removeListener('audio-capture-failed', subscription);
    };
  },

  // STT Status Events
  onSttStatusChanged: (
    callback: (data: {
      state: 'connected' | 'reconnecting' | 'failed' | 'awaiting-audio' | 'preparing';
      provider: string;
      error?: string;
      channel: 'user' | 'interviewer';
      reconnectAttempts?: number;
      /** A stand-in carries the channel while `provider` is down (audio/sttFailover.ts). */
      fallback?: { provider: string; notice: string };
      /** A local model is slower than speech: not a state change. */
      behind?: true;
    }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('stt-status', subscription);
    return () => {
      ipcRenderer.removeListener('stt-status', subscription);
    };
  },

  // Intelligence Mode IPC
  generateAssist: () => ipcRenderer.invoke('generate-assist'),
  generateWhatToSay: (
    question?: string,
    imagePaths?: string[],
    options?: { promptInstruction?: string; domContext?: string; domContextEnvelope?: unknown },
  ) => ipcRenderer.invoke('generate-what-to-say', question, imagePaths, options),
  stopLiveAnswer: () => ipcRenderer.invoke('stop-live-answer'),
  startDirectAssist: (request: DirectAssistRequest) =>
    ipcRenderer.invoke('direct-assist-stream', request),
  cancelDirectAssist: (requestId: string, source?: DirectAssistSource) =>
    ipcRenderer.invoke('direct-assist-cancel', requestId, source),
  onDirectAssistEvent: (callback: (event: DirectAssistEvent) => void) => {
    const subscription = (_: Electron.IpcRendererEvent, event: DirectAssistEvent) => callback(event);
    ipcRenderer.on('direct-assist-event', subscription);
    return () => {
      ipcRenderer.removeListener('direct-assist-event', subscription);
    };
  },
  generateClarify: () => ipcRenderer.invoke('generate-clarify'),
  generateCodeHint: (imagePaths?: string[], problemStatement?: string) =>
    ipcRenderer.invoke('generate-code-hint', imagePaths, problemStatement),
  generateBrainstorm: (imagePaths?: string[], problemStatement?: string) =>
    ipcRenderer.invoke('generate-brainstorm', imagePaths, problemStatement),
  generateFollowUp: (intent: string, userRequest?: string) =>
    ipcRenderer.invoke('generate-follow-up', intent, userRequest),
  generateFollowUpQuestions: () => ipcRenderer.invoke('generate-follow-up-questions'),
  generateRecap: () => ipcRenderer.invoke('generate-recap'),
  generateLiveHelper: (action: 'catch_me_up' | 'define' | 'sound_smart' | 'follow_up_questions', opts?: { sinceMs?: number }) =>
    ipcRenderer.invoke('generate-live-helper', action, opts),
  runNoteRecipe: (input: { recipeId: string; extra?: string; meetingId?: string | null; phase: 'live' | 'ended'; notes?: string }) =>
    ipcRenderer.invoke('note-recipe:run', input),
  compileCustomButton: (input: { name: string; description: string }) =>
    ipcRenderer.invoke('custom-button:compile', input),
  generateCustomButton: (input: { name: string; instruction: string; description?: string; imagePaths?: string[]; readMinutes?: number }) =>
    ipcRenderer.invoke('generate-custom-button', input),
  submitManualQuestion: (question: string) =>
    ipcRenderer.invoke('submit-manual-question', question),
  getIntelligenceContext: () => ipcRenderer.invoke('get-intelligence-context'),
  testInjectTranscript: (segment: {
    speaker: string;
    text: string;
    timestamp?: number;
    final?: boolean;
  }) => ipcRenderer.invoke('test-inject-transcript', segment),
  testGetModeContext: () => ipcRenderer.invoke('test-get-mode-context'),
  resetIntelligence: () => ipcRenderer.invoke('reset-intelligence'),

  onModeChanged: (callback: (data: { id: string | null; name: string | null; fileCount?: number; indexedCount?: number }) => void) => {
    const subscription = (_: any, data: { id: string | null; name: string | null }) =>
      callback(data);
    ipcRenderer.on('mode-changed', subscription);
    return () => {
      ipcRenderer.removeListener('mode-changed', subscription);
    };
  },

  // Meeting Lifecycle
  startMeeting: (metadata?: any) => ipcRenderer.invoke('start-meeting', metadata),
  endMeeting: () => ipcRenderer.invoke('end-meeting'),
  debugInjectTranscript: (segments: Array<{ speaker?: string; text: string; timestamp?: number; confidence?: number }>) =>
    ipcRenderer.invoke('debug-inject-transcript', segments),
  finalizeMicSTT: () => ipcRenderer.invoke('finalize-mic-stt'),
  getRecentMeetings: () => ipcRenderer.invoke('get-recent-meetings'),
  getMeetingDetails: (id: string) => ipcRenderer.invoke('get-meeting-details', id),
  searchGlobalMeetings: (query: string, filters?: any) => ipcRenderer.invoke('search:global-meetings', { query, filters }),
  searchMemories: (query: string) => ipcRenderer.invoke('search:memories', query),
  searchInMeeting: (query: string) => ipcRenderer.invoke('search:in-meeting', { query }),
  generateLectureNotes: (opts?: { title?: string; course?: string }) => ipcRenderer.invoke('lecture:generate-notes', opts),
  generateDiagram: (text?: string) => ipcRenderer.invoke('diagram:generate', { text }),
  getDiagramsEnabled: () => ipcRenderer.invoke('diagram:get-enabled'),
  onDiagramsEnabledChanged: (callback: (enabled: boolean) => void) => {
    const subscription = (_e: any, enabled: boolean) => callback(enabled === true);
    ipcRenderer.on('diagram:enabled-changed', subscription);
    return () => { ipcRenderer.removeListener('diagram:enabled-changed', subscription); };
  },
  repairDiagram: (payload: { requestId: string; source: string; diagnostic?: string; stage?: string; manual?: boolean }) => ipcRenderer.invoke('diagram:repair', payload),
  cancelDiagramRepair: (requestId: string) => ipcRenderer.invoke('diagram:repair-cancel', requestId),
  acceptDiagramRepair: (payload: { originalSource: string; repairedSource: string }) => ipcRenderer.invoke('diagram:repair-accepted', payload),
  exportDiagram: (payload: { format: 'svg' | 'png' | 'mmd' | 'json' | 'csv'; data: string; name?: string }) => ipcRenderer.invoke('diagram:export', payload),
  meetingOutputs: {
    exportPdf: (meetingId) => ipcRenderer.invoke('outputs:export-pdf', meetingId),
    getShareLink: (meetingId) => ipcRenderer.invoke('outputs:share-link-get', meetingId),
    createShareLink: (meetingId, opts) => ipcRenderer.invoke('outputs:share-link-create', meetingId, opts),
    revokeShareLink: (meetingId) => ipcRenderer.invoke('outputs:share-link-revoke', meetingId),
    getConnections: () => ipcRenderer.invoke('outputs:get-connections'),
    addSlackWebhook: (label, url) => ipcRenderer.invoke('outputs:slack-add', label, url),
    removeSlackWebhook: (id) => ipcRenderer.invoke('outputs:slack-remove', id),
    testSlackWebhook: (id) => ipcRenderer.invoke('outputs:slack-test', id),
    saveToken: (service, token, instanceUrl) => ipcRenderer.invoke('outputs:save-token', service, token, instanceUrl),
    testConnection: (service) => ipcRenderer.invoke('outputs:test', service),
    disconnect: (service) => ipcRenderer.invoke('outputs:disconnect', service),
    oauthServices: () => ipcRenderer.invoke('outputs:oauth-services'),
    connectWithBrowser: (service) => ipcRenderer.invoke('outputs:oauth-connect', service),
    cancelBrowserConnect: () => ipcRenderer.invoke('outputs:oauth-cancel'),
    searchNotion: (query) => ipcRenderer.invoke('outputs:notion-search', query),
    setNotionParent: (parent) => ipcRenderer.invoke('outputs:notion-set-parent', parent),
    composeSlack: (meetingId, opts) => ipcRenderer.invoke('outputs:slack-compose', meetingId, opts),
    sendSlack: (payload) => ipcRenderer.invoke('outputs:slack-send', payload),
    sendNotion: (meetingId, opts) => ipcRenderer.invoke('outputs:notion-send', meetingId, opts),
    resumeNotion: (meetingId) => ipcRenderer.invoke('outputs:notion-resume', meetingId),
    previewCrm: (meetingId, service) => ipcRenderer.invoke('outputs:crm-preview', meetingId, service),
    sendCrm: (meetingId, service, emails) => ipcRenderer.invoke('outputs:crm-send', meetingId, service, emails),
    enrichAttendees: (meetingId) => ipcRenderer.invoke('outputs:enrich-attendees', meetingId),
    setMcpEnabled: (enabled) => ipcRenderer.invoke('outputs:mcp-set-enabled', enabled),
    resetMcpToken: () => ipcRenderer.invoke('outputs:mcp-reset-token'),
    getWritingStyle: (modeId) => ipcRenderer.invoke('outputs:style-get', modeId),
    getWritingStyleForMeeting: (meetingId) => ipcRenderer.invoke('outputs:style-get-for-meeting', meetingId),
    listWritingSamples: (modeId) => ipcRenderer.invoke('outputs:style-list', modeId),
    addWritingSample: (modeId, text) => ipcRenderer.invoke('outputs:style-add', modeId, text),
    removeWritingSample: (modeId, id) => ipcRenderer.invoke('outputs:style-remove', modeId, id),
    recordFollowUpSent: (payload) => ipcRenderer.invoke('outputs:style-record-followup', payload),
    refreshWritingStyle: (modeId) => ipcRenderer.invoke('outputs:style-refresh', modeId),
    saveFollowUpEdit: (payload) => ipcRenderer.invoke('outputs:followup-save', payload),
    openNotionPage: (url) => ipcRenderer.invoke('outputs:open-notion-page', url),
  } satisfies MeetingOutputsApi,
  // Settings › Connectors: webhooks and Zapier, automatic sending, personal API keys, Gmail.
  connectors: {
    listFolders: () => ipcRenderer.invoke('connectors:list-folders'),
    listWebhooks: () => ipcRenderer.invoke('connectors:webhooks-list'),
    createWebhook: (input) => ipcRenderer.invoke('connectors:webhook-create', input),
    updateWebhook: (id, patch) => ipcRenderer.invoke('connectors:webhook-update', id, patch),
    deleteWebhook: (id) => ipcRenderer.invoke('connectors:webhook-delete', id),
    testWebhook: (id) => ipcRenderer.invoke('connectors:webhook-test', id),
    rotateWebhookSecret: (id) => ipcRenderer.invoke('connectors:webhook-rotate', id),
    listAutoSendRules: () => ipcRenderer.invoke('connectors:autosend-list'),
    createAutoSendRule: (input) => ipcRenderer.invoke('connectors:autosend-create', input),
    updateAutoSendRule: (id, patch) => ipcRenderer.invoke('connectors:autosend-update', id, patch),
    deleteAutoSendRule: (id) => ipcRenderer.invoke('connectors:autosend-delete', id),
    listApiKeys: () => ipcRenderer.invoke('connectors:apikeys-list'),
    createApiKey: (input) => ipcRenderer.invoke('connectors:apikey-create', input),
    revokeApiKey: (id) => ipcRenderer.invoke('connectors:apikey-revoke', id),
    getGmailStatus: () => ipcRenderer.invoke('connectors:gmail-status'),
    connectGmail: () => ipcRenderer.invoke('connectors:gmail-connect'),
    cancelGmailConnect: () => ipcRenderer.invoke('connectors:gmail-cancel'),
    disconnectGmail: () => ipcRenderer.invoke('connectors:gmail-disconnect'),
    setGmailBriefsEnabled: (enabled) => ipcRenderer.invoke('connectors:gmail-set-briefs', enabled),
    sendGmailFollowUp: (input) => ipcRenderer.invoke('connectors:gmail-send-followup', input),
  } satisfies ConnectorsApi,
  onDiagramRenderRequest: (callback: (request: { requestId: string; key: string; source: string }) => void) => {
    const subscription = (_e: any, request: any) => callback(request);
    ipcRenderer.on('diagram:render-request', subscription);
    return () => { ipcRenderer.removeListener('diagram:render-request', subscription); };
  },
  sendDiagramRenderResult: (result: { requestId: string; key: string; ok: boolean; svg?: string }) => ipcRenderer.send('diagram:render-result', result),
  getEmbeddingStatus: () => ipcRenderer.invoke('embedding:get-status'),
  getEmbeddingCatalog: () => ipcRenderer.invoke('embedding:get-catalog'),
  testEmbeddingModel: (choice?: { provider?: string; model?: string }) => ipcRenderer.invoke('embedding:test', choice),
  setEmbeddingConfig: (next: { mode?: string; provider?: string; model?: string; dimensions?: number }) => ipcRenderer.invoke('embedding:set-config', next),
  fetchEmbeddingModels: (providerId: string) => ipcRenderer.invoke('embedding:fetch-models', providerId),
  setEmbeddingVoyageKey: (key: string) => ipcRenderer.invoke('embedding:set-voyage-key', key),
  setEmbeddingOpenRouterKey: (key: string) => ipcRenderer.invoke('embedding:set-openrouter-key', key),
  setEmbeddingCustomEndpoint: (input: { url?: string; apiKey?: string }) => ipcRenderer.invoke('embedding:set-custom-endpoint', input),
  acknowledgeLightweightEmbeddings: (acknowledged: boolean) => ipcRenderer.invoke('embedding:acknowledge-lightweight', acknowledged),

  // Reranker. One surface, provider as a choice inside it. The OpenRouter key is
  // the SAME credential the embedding and generation paths use — this never
  // reads it back, only reports whether one is configured.
  getRerankerStatus: () => ipcRenderer.invoke('reranker:get-status'),
  getRerankerCatalog: (opts?: { refresh?: boolean }) => ipcRenderer.invoke('reranker:get-catalog', opts),
  setRerankerConfig: (next: {
    // Was 'local' | 'openrouter' — already missing 'jina' before this change.
    // The object is forwarded opaquely so the omission never failed at runtime,
    // which is exactly why it went unnoticed; kept in step with the handler now.
    provider?: 'local' | 'natively' | 'openrouter' | 'jina' | 'voyage' | 'custom';
    openrouterModel?: string;
    jinaModel?: string;
    voyageModel?: string;
    nativelyModel?: string;
    customModel?: string;
    candidateCount?: number;
    fallbackToLocal?: boolean;
  }) => ipcRenderer.invoke('reranker:set-config', next),
  setRerankerOpenRouterKey: (key: string) => ipcRenderer.invoke('reranker:set-openrouter-key', key),
  setRerankerHostedKey: (provider: string, key: string) => ipcRenderer.invoke('reranker:set-hosted-key', provider, key),
  setRerankerCustomEndpoint: (input: { url?: string; apiKey?: string }) => ipcRenderer.invoke('reranker:set-custom-endpoint', input),
  getCustomRerankerModels: () => ipcRenderer.invoke('reranker:get-custom-models'),
  getRerankerHostedProviders: () => ipcRenderer.invoke('reranker:hosted-providers'),
  testReranker: (choice?: { model?: string; provider?: string; endpoint?: string; apiKey?: string }) => ipcRenderer.invoke('reranker:test', choice),

  // Direct model install: download a reranker without staging an extension.
  listLocalRerankerModels: () => ipcRenderer.invoke('reranker:list-local-models'),
  installLocalRerankerModel: (id: string) => ipcRenderer.invoke('reranker:install-local-model', id),
  cancelLocalRerankerModel: (id: string) => ipcRenderer.invoke('reranker:cancel-local-model', id),
  removeLocalRerankerModel: (id: string) => ipcRenderer.invoke('reranker:remove-local-model', id),
  verifyLocalRerankerModel: (id: string) => ipcRenderer.invoke('reranker:verify-local-model', id),
  useLocalRerankerModel: (id: string | null) => ipcRenderer.invoke('reranker:use-local-model', id),
  onLocalRerankerModelProgress: (callback: (p: { id: string; fraction: number; currentFile: string; phase?: 'checking' | 'downloading' }) => void) => {
    const subscription = (_e: any, payload: any) => callback(payload);
    ipcRenderer.on('reranker:model-progress', subscription);
    return () => { ipcRenderer.removeListener('reranker:model-progress', subscription); };
  },

  // Direct embedding model install: curated local models for embeddings
  listLocalEmbeddingModels: () => ipcRenderer.invoke('embedding:list-local-models'),
  installLocalEmbeddingModel: (id: string) => ipcRenderer.invoke('embedding:install-local-model', id),
  cancelLocalEmbeddingModel: (id: string) => ipcRenderer.invoke('embedding:cancel-local-model', id),
  removeLocalEmbeddingModel: (id: string) => ipcRenderer.invoke('embedding:remove-local-model', id),
  verifyLocalEmbeddingModel: (id: string) => ipcRenderer.invoke('embedding:verify-local-model', id),
  useLocalEmbeddingModel: (id: string | null) => ipcRenderer.invoke('embedding:use-local-model', id),
  testLocalEmbeddingModel: (id: string) => ipcRenderer.invoke('embedding:test-local-model', id),
  revealLocalEmbeddingModelsFolder: () => ipcRenderer.invoke('embedding:reveal-folder'),
  acknowledgeLocalEmbeddingCatalogModel: (id: string) => ipcRenderer.invoke('embedding:acknowledge-catalog-license', id),
  onLocalEmbeddingModelProgress: (callback: (p: { id: string; fraction: number; currentFile: string; phase?: 'checking' | 'downloading' }) => void) => {
    const subscription = (_e: any, payload: any) => callback(payload);
    ipcRenderer.on('embedding:model-progress', subscription);
    return () => { ipcRenderer.removeListener('embedding:model-progress', subscription); };
  },

  // Extensions. Reranker extensions surface inside Settings > Reranker.
  listExtensions: () => ipcRenderer.invoke('extensions:list'),
  installExtensionFromFolder: () => ipcRenderer.invoke('extensions:install-from-folder'),
  setExtensionEnabled: (id: string, enabled: boolean) => ipcRenderer.invoke('extensions:set-enabled', id, enabled),
  removeExtension: (id: string) => ipcRenderer.invoke('extensions:remove', id),
  acknowledgeExtensionLicense: (id: string, modelKey: string) => ipcRenderer.invoke('extensions:acknowledge-license', id, modelKey),
  downloadExtensionModel: (id: string, modelKey: string) => ipcRenderer.invoke('extensions:download-model', id, modelKey),
  cancelExtensionModelDownload: (id: string, modelKey: string) => ipcRenderer.invoke('extensions:cancel-download', id, modelKey),
  browseExtensionRegistry: (url?: string) => ipcRenderer.invoke('extensions:browse-registry', url),
  // Takes an EXTENSION ID, never a URL: main resolves the download itself.
  installExtensionFromRegistry: (id: string) => ipcRenderer.invoke('extensions:install-from-registry', id),
  onExtensionModelProgress: (callback: (p: { id: string; modelKey: string; fraction: number }) => void) => {
    const subscription = (_e: any, payload: any) => callback(payload);
    ipcRenderer.on('extensions:model-progress', subscription);
    return () => { ipcRenderer.removeListener('extensions:model-progress', subscription); };
  },
  getIntelligenceFlags: () => ipcRenderer.invoke('intelligence-flags:get'),
  setIntelligenceFlag: (key: string, value: boolean | null) => ipcRenderer.invoke('intelligence-flags:set', { key, value }),
  getContextDebugConfig: () => ipcRenderer.invoke('context-debug:get-config'),
  setContextDebugLevel: (level: 'off' | 'standard' | 'verbose') => ipcRenderer.invoke('context-debug:set-level', { level }),
  openContextDebugFolder: () => ipcRenderer.invoke('context-debug:open-folder'),
  clearContextDebugLogs: () => ipcRenderer.invoke('context-debug:clear'),
  exportContextDebugSession: () => ipcRenderer.invoke('context-debug:export'),
  getHindsightConfig: () => ipcRenderer.invoke('hindsight-config:get'),
  setHindsightConfig: (cfg: { baseUrl?: string; apiKey?: string; autoStart?: boolean; serverCommand?: string; llmProvider?: string; enableMemory?: boolean }) => ipcRenderer.invoke('hindsight-config:set', cfg),
  testHindsightConnection: () => ipcRenderer.invoke('hindsight-config:test'),
  updateMeetingTitle: (id: string, title: string) =>
    ipcRenderer.invoke('update-meeting-title', { id, title }),
  updateMeetingSummary: (id: string, updates: any) =>
    ipcRenderer.invoke('update-meeting-summary', { id, updates }),
  regenerateMeetingSummary: (id: string, opts?: { templateType?: string; modeId?: string; noteTemplateId?: string | null; tone?: 'professional' | 'warm' | 'concise' | 'friendly' | 'your_style' }) =>
    ipcRenderer.invoke('regenerate-meeting-summary', { id, templateType: opts?.templateType, modeId: opts?.modeId, noteTemplateId: opts?.noteTemplateId, tone: opts?.tone }),
  regenerateMeetingFollowUp: (id: string, tone?: 'professional' | 'warm' | 'concise' | 'friendly' | 'your_style') =>
    ipcRenderer.invoke('regenerate-meeting-followup', { id, tone }),
  updateMeetingSpeakerLabels: (id: string, labels: Record<string, string>) =>
    ipcRenderer.invoke('update-meeting-speaker-labels', { id, labels }),
  deleteMeeting: (id: string) => ipcRenderer.invoke('delete-meeting', id),

  onMeetingsUpdated: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('meetings-updated', subscription);
    return () => {
      ipcRenderer.removeListener('meetings-updated', subscription);
    };
  },
  onCalendarConnectionChanged: (callback: (connected: boolean) => void) => {
    const subscription = (_: unknown, connected: boolean) => callback(!!connected);
    ipcRenderer.on('calendar-connection-changed', subscription);
    return () => {
      ipcRenderer.removeListener('calendar-connection-changed', subscription);
    };
  },

  // Window Mode
  setWindowMode: (mode: 'launcher' | 'overlay', inactive?: boolean) =>
    ipcRenderer.invoke('set-window-mode', mode, inactive),

  // Intelligence Mode Events
  onIntelligenceAssistUpdate: (callback: (data: { insight: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-assist-update', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-assist-update', subscription);
    };
  },
  // Phase 3 — Dynamic Action Cards
  onIntelligenceDynamicAction: (callback: (data: { action: any }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-dynamic-action', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-dynamic-action', subscription);
    };
  },
  // Auto Answer V3 offer card: main retracts a card by id (expired / replaced / committed).
  onIntelligenceDynamicActionRetract: (callback: (data: { id: string; reason: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-dynamic-action-retract', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-dynamic-action-retract', subscription);
    };
  },
  acceptDynamicAction: (actionId: string) => ipcRenderer.invoke('dynamic-action:accept', actionId),
  dismissDynamicAction: (actionId: string) =>
    ipcRenderer.invoke('dynamic-action:dismiss', actionId),
  listDynamicActions: () => ipcRenderer.invoke('dynamic-action:list'),
  onIntelligenceSuggestedAnswerToken: (
    callback: (data: { token: string; question: string; confidence: number }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-suggested-answer-token', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-suggested-answer-token', subscription);
    };
  },
  onIntelligenceSuggestedAnswer: (
    callback: (data: { answer: string; question: string; confidence: number; sourceLabel?: string; generationId?: number; stopReason?: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-suggested-answer', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-suggested-answer', subscription);
    };
  },
  // Orphaned-scaffold fix: drop the open what-to-answer scaffold row when a
  // stream ends with no final answer (superseded / declined / errored).
  onIntelligenceSuggestedAnswerDiscard: (
    callback: (data: { reason: string; generationId?: number; byAutoAnswer?: boolean }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-suggested-answer-discard', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-suggested-answer-discard', subscription);
    };
  },
  // Verified code execution: ✓ badge when shown code passed executed tests.
  onIntelligenceCodeVerified: (
    callback: (data: { question: string; passed: number; total: number; language: string; generationId?: number; clientRequestId?: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-code-verified', subscription);
    return () => { ipcRenderer.removeListener('intelligence-code-verified', subscription); };
  },
  // Verified code execution: a NEW corrected message when shown code failed.
  onIntelligenceCodeCorrection: (
    callback: (data: { question: string; answer: string; note: string; reVerified: boolean; generationId?: number; clientRequestId?: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-code-correction', subscription);
    return () => { ipcRenderer.removeListener('intelligence-code-correction', subscription); };
  },
  // Sprint 7: dedicated negotiation-coaching channel.
  onIntelligenceNegotiationCoaching: (callback: (data: { payload: any }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-negotiation-coaching', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-negotiation-coaching', subscription);
    };
  },
  // Sprint 9: time-batched IPC token channel.
  onIntelligenceTokenBatch: (callback: (data: { kind: string; items: any[] }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-token-batch', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-token-batch', subscription);
    };
  },
  onIntelligenceRefinedAnswerToken: (
    callback: (data: { token: string; intent: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-refined-answer-token', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-refined-answer-token', subscription);
    };
  },
  onIntelligenceRefinedAnswer: (callback: (data: { answer: string; intent: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-refined-answer', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-refined-answer', subscription);
    };
  },
  onIntelligenceRecapToken: (callback: (data: { token: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-recap-token', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-recap-token', subscription);
    };
  },
  onIntelligenceRecap: (callback: (data: { summary: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-recap', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-recap', subscription);
    };
  },
  onIntelligenceClarifyToken: (callback: (data: { token: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-clarify-token', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-clarify-token', subscription);
    };
  },
  onIntelligenceClarify: (callback: (data: { clarification: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-clarify', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-clarify', subscription);
    };
  },
  onIntelligenceFollowUpQuestionsToken: (callback: (data: { token: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-follow-up-questions-token', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-follow-up-questions-token', subscription);
    };
  },
  onIntelligenceFollowUpQuestionsUpdate: (callback: (data: { questions: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-follow-up-questions-update', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-follow-up-questions-update', subscription);
    };
  },
  onIntelligenceManualStarted: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('intelligence-manual-started', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-manual-started', subscription);
    };
  },
  onIntelligenceManualResult: (callback: (data: { answer: string; question: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-manual-result', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-manual-result', subscription);
    };
  },
  onIntelligenceModeChanged: (callback: (data: { mode: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-mode-changed', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-mode-changed', subscription);
    };
  },
  onIntelligenceError: (callback: (data: { error: string; mode: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('intelligence-error', subscription);
    return () => {
      ipcRenderer.removeListener('intelligence-error', subscription);
    };
  },
  onSessionReset: (callback: (payload?: { resumedChat?: SessionResumedChatEntry[] }) => void) => {
    const subscription = (_event: unknown, payload?: { resumedChat?: SessionResumedChatEntry[] }) => callback(payload && typeof payload === 'object' ? payload : undefined);
    ipcRenderer.on('session-reset', subscription);
    return () => {
      ipcRenderer.removeListener('session-reset', subscription);
    };
  },

  // Streaming Chat
  streamGeminiChat: (
    message: string,
    imagePaths?: string[],
    context?: string,
    options?: { skipSystemPrompt?: boolean; ignoreKnowledgeMode?: boolean; liveQuestion?: boolean; parallel?: boolean; clientRequestId?: string },
  ) => ipcRenderer.invoke('gemini-chat-stream', message, imagePaths, context, options),

  onGeminiStreamToken: (callback: (token: string, meta?: { streamId?: number }) => void) => {
    // meta is an optional 2nd arg carrying { streamId } (audit finding #3). Existing
    // (token)=>… callbacks ignore it; the renderer uses it to drop stale-stream tokens.
    const subscription = (_: any, token: string, meta?: { streamId?: number }) => callback(token, meta);
    ipcRenderer.on('gemini-stream-token', subscription);
    return () => {
      ipcRenderer.removeListener('gemini-stream-token', subscription);
    };
  },

  onGeminiStreamStarted: (callback: (data: { streamId: number; clientRequestId?: string; stoppedStreamIds?: number[] }) => void) => {
    const subscription = (_: any, data: { streamId: number; clientRequestId?: string; stoppedStreamIds?: number[] }) => callback(data);
    ipcRenderer.on('gemini-stream-started', subscription);
    return () => {
      ipcRenderer.removeListener('gemini-stream-started', subscription);
    };
  },
  onGeminiStreamDone: (callback: (data?: { finalText?: string; streamId?: number; incomplete?: boolean; incompleteReason?: string }) => void) => {
    const subscription = (_: any, data?: { finalText?: string; streamId?: number; incomplete?: boolean; incompleteReason?: string }) => callback(data);
    ipcRenderer.on('gemini-stream-done', subscription);
    return () => {
      ipcRenderer.removeListener('gemini-stream-done', subscription);
    };
  },

  onGeminiStreamError: (callback: (error: string, meta?: { streamId?: number | null; source?: string }) => void) => {
    const subscription = (_: any, error: string, meta?: { streamId?: number | null; source?: string }) => callback(error, meta);
    ipcRenderer.on('gemini-stream-error', subscription);
    return () => {
      ipcRenderer.removeListener('gemini-stream-error', subscription);
    };
  },

  // NOTE: onSkillsChanged broadcast subscription was removed. The main
  // process no longer broadcasts on delete (the only mutation left); the
  // Settings panel re-fetches via skillsRefresh after a successful delete,
  // and the overlay's autocomplete picker is fetched once on mount — users
  // who delete a skill in Settings then switch to the overlay will see the
  // stale autocomplete until the next mount, which is acceptable for v1.

  // Model Management
  getDefaultModel: () => ipcRenderer.invoke('get-default-model'),
  setModel: (modelId: string) => ipcRenderer.invoke('set-model', modelId),
  setDefaultModel: (modelId: string) => ipcRenderer.invoke('set-default-model', modelId),
  getFastModel: () => ipcRenderer.invoke('get-fast-model'),
  setFastModel: (modelId: string | null) => ipcRenderer.invoke('set-fast-model', modelId),
  filterFastModelCandidates: (ids: string[]) => ipcRenderer.invoke('filter-fast-model-candidates', ids),
  getVisionModelStates: (ids: string[]) => ipcRenderer.invoke('vision-capability:describe', ids),
  setVisionSetting: (id: string, setting: 'auto' | 'on' | 'off') => ipcRenderer.invoke('vision-capability:set', id, setting),
  retestVision: (id: string) => ipcRenderer.invoke('vision-capability:retest', id),
  onVisionCapabilityChanged: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('vision-capability-changed', subscription);
    return () => {
      ipcRenderer.removeListener('vision-capability-changed', subscription);
    };
  },
  toggleModelSelector: (coords: { x: number; y: number; activate?: boolean }) =>
    ipcRenderer.invoke('toggle-model-selector', coords),
  modelSelectorCloseIfOpen: () => ipcRenderer.invoke('model-selector:close-if-open'),
  forceRestartOllama: () => ipcRenderer.invoke('force-restart-ollama'),
  isOllamaReachable: () => ipcRenderer.invoke('is-ollama-reachable'),
  ensureOllamaRunning: () => ipcRenderer.invoke('ensure-ollama-running'),

  // Settings Window
  toggleSettingsWindow: (coords?: { x: number; y: number }) =>
    ipcRenderer.invoke('toggle-settings-window', coords),

  // Groq Fast Text Mode
  getGroqFastTextMode: () => ipcRenderer.invoke('get-groq-fast-text-mode'),
  setGroqFastTextMode: (enabled: boolean) => ipcRenderer.invoke('set-groq-fast-text-mode', enabled),
  getCodexCliConfig: () => ipcRenderer.invoke('get-codex-cli-config'),
  setCodexCliConfig: (config: {
    enabled: boolean;
    path: string;
    model: string;
    timeoutMs: number;
    sandboxMode?: string;
    serviceTier?: string;
    modelReasoningEffort?: string;
  }) => ipcRenderer.invoke('set-codex-cli-config', config),
  testCodexCli: (config?: {
    enabled?: boolean;
    path?: string;
    model?: string;
    timeoutMs?: number;
    sandboxMode?: string;
    serviceTier?: string;
    modelReasoningEffort?: string;
  }) => ipcRenderer.invoke('test-codex-cli', config),
  codexCliAuthStatus: (config?: any) => ipcRenderer.invoke('codex-cli:auth-status', config),
  codexCliLogout: (config?: any) => ipcRenderer.invoke('codex-cli:logout', config),
  codexCliLogin: (config?: any) => ipcRenderer.invoke('codex-cli:login', config),
  codexCliDoctor: (config?: any) => ipcRenderer.invoke('codex-cli:doctor', config),
  getCodexCliModels: () => ipcRenderer.invoke('codex-cli:models'),
  // ChatGPT OAuth (PKCE) — replaces the old `codex login` CLI subprocess.
  // The renderer listens for `codex:login:complete` / `:failed` /
  // `:signed-out` / `:tokens:refreshed` events for live UI updates.
  codexLoginStatus: () => ipcRenderer.invoke('codex:login-status'),
  antigravityStatus: () => ipcRenderer.invoke('antigravity:status'),
  antigravityStartLogin: () => ipcRenderer.invoke('antigravity:start-login'),
  antigravityCancelLogin: () => ipcRenderer.invoke('antigravity:cancel-login'),
  antigravityOpenVerification: () => ipcRenderer.invoke('antigravity:open-verification'),
  antigravitySignOut: () => ipcRenderer.invoke('antigravity:sign-out'),
  antigravityModels: (force?: boolean) => ipcRenderer.invoke('antigravity:models', force),
  onAntigravityStatusChanged: (callback) => {
    const listener = (_: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]) => callback(status);
    ipcRenderer.on('antigravity:status-changed', listener);
    return () => ipcRenderer.removeListener('antigravity:status-changed', listener);
  },
  codexStartLogin: () => ipcRenderer.invoke('codex:start-login'),
  codexSignOut: () => ipcRenderer.invoke('codex:sign-out'),
  codexRefreshTokens: () => ipcRenderer.invoke('codex:refresh-tokens'),
  onCodexLoginComplete: (callback: (info: { email?: string }) => void) => {
    const subscription = (_: any, info: any) => callback(info || {});
    ipcRenderer.on('codex:login:complete', subscription);
    return () => { ipcRenderer.removeListener('codex:login:complete', subscription); };
  },
  onCodexLoginFailed: (callback: (info: { message: string }) => void) => {
    const subscription = (_: any, info: any) => callback(info || { message: 'Unknown error' });
    ipcRenderer.on('codex:login:failed', subscription);
    return () => { ipcRenderer.removeListener('codex:login:failed', subscription); };
  },
  onCodexSignedOut: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('codex:signed-out', subscription);
    return () => { ipcRenderer.removeListener('codex:signed-out', subscription); };
  },
  onCodexTokensRefreshed: (callback: (info: { expiresAt: number }) => void) => {
    const subscription = (_: any, info: any) => callback(info || {});
    ipcRenderer.on('codex:tokens:refreshed', subscription);
    return () => { ipcRenderer.removeListener('codex:tokens:refreshed', subscription); };
  },

  // Demo
  seedDemo: () => ipcRenderer.invoke('seed-demo'),

  // Custom Providers
  saveCustomProvider: (provider: any) => ipcRenderer.invoke('save-custom-provider', provider),
  getCustomProviders: () => ipcRenderer.invoke('get-custom-providers'),
  deleteCustomProvider: (id: string) => ipcRenderer.invoke('delete-custom-provider', id),

  // Follow-up Email
  generateFollowupEmail: (input: any) => ipcRenderer.invoke('generate-followup-email', input),
  extractEmailsFromTranscript: (transcript: Array<{ text: string }>) =>
    ipcRenderer.invoke('extract-emails-from-transcript', transcript),
  getCalendarAttendees: (eventId: string) => ipcRenderer.invoke('get-calendar-attendees', eventId),
  getMeetingCalendarCandidates: (meetingId: string) => ipcRenderer.invoke('meeting-calendar-candidates', meetingId),
  getMeetingRecordingSpan: (meetingId: string) => ipcRenderer.invoke('meeting-recording-span', meetingId),
  setMeetingCalendarEvent: (meetingId: string, eventId: string | null) => ipcRenderer.invoke('meeting-set-calendar-event', { meetingId, eventId }),
  openMailto: (params: { to: string; subject: string; body: string }) =>
    ipcRenderer.invoke('open-mailto', params),
  getMailAppInfo: () => ipcRenderer.invoke('mail-app-info'),

  // Audio Test
  startAudioTest: (deviceId?: string) => ipcRenderer.invoke('start-audio-test', deviceId),
  stopAudioTest: () => ipcRenderer.invoke('stop-audio-test'),
  onAudioTestLevel: (callback: (level: number) => void) => {
    const subscription = (_: any, level: number) => callback(level);
    ipcRenderer.on('audio-test-level', subscription);
    return () => {
      ipcRenderer.removeListener('audio-test-level', subscription);
    };
  },
  // UX4: parallel system-audio probe level meter. Wired during the existing
  // startAudioTest so users see both mic AND system audio levels in Settings
  // before starting a meeting.
  onAudioTestSystemLevel: (callback: (level: number) => void) => {
    const subscription = (_: any, level: number) => callback(level);
    ipcRenderer.on('audio-test-system-level', subscription);
    return () => {
      ipcRenderer.removeListener('audio-test-system-level', subscription);
    };
  },
  onAudioTestSystemError: (callback: (errorMessage: string) => void) => {
    const subscription = (_: any, errorMessage: string) => callback(errorMessage);
    ipcRenderer.on('audio-test-system-error', subscription);
    return () => {
      ipcRenderer.removeListener('audio-test-system-error', subscription);
    };
  },

  // Database
  flushDatabase: () => ipcRenderer.invoke('flush-database'),

  onUndetectableChanged: (callback: (state: boolean) => void) => {
    const subscription = (_: any, state: boolean) => callback(state);
    ipcRenderer.on('undetectable-changed', subscription);
    return () => {
      ipcRenderer.removeListener('undetectable-changed', subscription);
    };
  },
  onUsageStatisticsChanged: (callback: (on: boolean) => void) => {
    const subscription = (_: any, on: boolean) => callback(on);
    ipcRenderer.on('usage-statistics-changed', subscription);
    return () => {
      ipcRenderer.removeListener('usage-statistics-changed', subscription);
    };
  },

  // Settings staleness fix (2026-08-21): the settings window is created once at
  // app start and only hidden/shown afterwards, so mount-time fetches go stale.
  // The focus-refresh path never fires for the overlay-anchored popover — it is
  // shown with showInactive(). This event fires on EVERY show, both paths.
  onSettingsWindowShown: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('settings-window-shown', subscription);
    return () => {
      ipcRenderer.removeListener('settings-window-shown', subscription);
    };
  },

  onOverlayMousePassthroughChanged: (callback: (enabled: boolean) => void) => {
    const subscription = (_: any, enabled: boolean) => callback(enabled);
    ipcRenderer.on('overlay-mouse-passthrough-changed', subscription);
    return () => {
      ipcRenderer.removeListener('overlay-mouse-passthrough-changed', subscription);
    };
  },

  onGroqFastTextChanged: (callback: (enabled: boolean) => void) => {
    const subscription = (_: any, enabled: boolean) => callback(enabled);
    ipcRenderer.on('groq-fast-text-changed', subscription);
    return () => {
      ipcRenderer.removeListener('groq-fast-text-changed', subscription);
    };
  },

  onModelChanged: (callback: (modelId: string) => void) => {
    const subscription = (_: any, modelId: string) => callback(modelId);
    ipcRenderer.on('model-changed', subscription);
    return () => {
      ipcRenderer.removeListener('model-changed', subscription);
    };
  },

  onModelSelectorShown: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('model-selector:shown', subscription);
    return () => {
      ipcRenderer.removeListener('model-selector:shown', subscription);
    };
  },

  onModelSelectorHeightBudget: (callback: (maxHeight: number) => void) => {
    const subscription = (_: any, maxHeight: number) => callback(maxHeight);
    ipcRenderer.on('model-selector:height-budget', subscription);
    return () => {
      ipcRenderer.removeListener('model-selector:height-budget', subscription);
    };
  },

  onOllamaPullProgress: (callback: (data: { status: string; percent: number }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('ollama:pull-progress', subscription);
    return () => {
      ipcRenderer.removeListener('ollama:pull-progress', subscription);
    };
  },

  onOllamaPullComplete: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('ollama:pull-complete', subscription);
    return () => {
      ipcRenderer.removeListener('ollama:pull-complete', subscription);
    };
  },

  // Theme API
  getThemeMode: () => ipcRenderer.invoke('theme:get-mode'),
  setThemeMode: (mode: 'system' | 'light' | 'dark') => ipcRenderer.invoke('theme:set-mode', mode),
  onThemeChanged: (
    callback: (data: { mode: 'system' | 'light' | 'dark'; resolved: 'light' | 'dark' }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('theme:changed', subscription);
    return () => {
      ipcRenderer.removeListener('theme:changed', subscription);
    };
  },

  // Calendar API
  calendarConnect: () => ipcRenderer.invoke('calendar-connect'),
  calendarDisconnect: () => ipcRenderer.invoke('calendar-disconnect'),
  getCalendarStatus: () => ipcRenderer.invoke('get-calendar-status'),
  getSyncedCalendars: () => ipcRenderer.invoke('calendar-get-synced-calendars'),
  getCalendarSources: () => ipcRenderer.invoke('calendar-get-sources'),
  calendarSourceConnect: (id: CalendarSourceIdInfo, input?: string) => ipcRenderer.invoke('calendar-source-connect', id, input),
  calendarSourceDisconnect: (id: CalendarSourceIdInfo) => ipcRenderer.invoke('calendar-source-disconnect', id),
  getMeetingDetectionEnabled: () => ipcRenderer.invoke('get-meeting-detection-enabled'),
  setMeetingDetectionEnabled: (on: boolean) => ipcRenderer.invoke('set-meeting-detection-enabled', on),
  getMeetingAutoStartEnabled: () => ipcRenderer.invoke('get-meeting-auto-start-enabled'),
  setMeetingAutoStartEnabled: (on: boolean) => ipcRenderer.invoke('set-meeting-auto-start-enabled', on),
  getCalendarReminderMinutes: () => ipcRenderer.invoke('get-calendar-reminder-minutes'),
  setCalendarReminderMinutes: (minutes: number) => ipcRenderer.invoke('set-calendar-reminder-minutes', minutes),
  onMeetingOffer: (callback: (offer: MeetingOfferPayload | null) => void) => {
    const subscription = (_: any, offer: MeetingOfferPayload | null) => callback(offer);
    ipcRenderer.on('meeting:offer', subscription);
    return () => {
      ipcRenderer.removeListener('meeting:offer', subscription);
    };
  },
  getMeetingOffer: () => ipcRenderer.invoke('meeting-offer:current'),
  startMeetingOffer: (id: string) => ipcRenderer.invoke('meeting-offer:start', id),
  dismissMeetingOffer: (id: string) => ipcRenderer.invoke('meeting-offer:dismiss', id),
  getMeetingAutoStopEnabled: () => ipcRenderer.invoke('get-meeting-auto-stop-enabled'),
  setMeetingAutoStopEnabled: (on: boolean) => ipcRenderer.invoke('set-meeting-auto-stop-enabled', on),
  meetingAutoStopKeepGoing: () => ipcRenderer.invoke('meeting-auto-stop-keep-going'),
  getTranscriptionPaused: () => ipcRenderer.invoke('meeting:get-transcription-paused'),
  setTranscriptionPaused: (paused: boolean) => ipcRenderer.invoke('meeting:set-transcription-paused', paused),
  onTranscriptionPaused: (callback: (data: { paused: boolean }) => void) => {
    const subscription = (_: any, data: any) => callback({ paused: data?.paused === true });
    ipcRenderer.on('meeting-transcription-paused', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-transcription-paused', subscription);
    };
  },
  onMeetingAudioLevel: (callback: (level: number) => void) => {
    const subscription = (_: any, level: any) => callback(typeof level === 'number' ? level : 0);
    ipcRenderer.on('meeting-audio-level', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-audio-level', subscription);
    };
  },
  meetingAutoStopTyping: () => ipcRenderer.send('meeting-auto-stop-typing'),
  logErrorToMain: (payload: RendererErrorPayload) => ipcRenderer.send('renderer:error', payload),
  assistGetDailyBrief: (events: unknown[]) => ipcRenderer.invoke('assist:get-daily-brief', events),
  assistGetMeetingBrief: (event: unknown, opts?: { refresh?: boolean }) => ipcRenderer.invoke('assist:get-meeting-brief', event, opts),
  assistGetCatchUp: () => ipcRenderer.invoke('assist:get-catch-up'),
  assistDismissCatchUp: (key: string) => ipcRenderer.invoke('assist:dismiss-catch-up', key),
  assistGetLiveRecap: () => ipcRenderer.invoke('assist:get-live-recap'),
  assistDismissLiveRecap: () => ipcRenderer.invoke('assist:dismiss-live-recap'),
  onAssistLastTimeRecap: (callback: (payload: any) => void) => {
    const subscription = (_: any, payload: any) => callback(payload && typeof payload === 'object' ? payload : null);
    ipcRenderer.on('assist:last-time-recap', subscription);
    return () => {
      ipcRenderer.removeListener('assist:last-time-recap', subscription);
    };
  },
  getCatchUpEnabled: () => ipcRenderer.invoke('assist:get-catch-up-enabled'),
  setCatchUpEnabled: (on: boolean) => ipcRenderer.invoke('assist:set-catch-up-enabled', on),
  assistGetSender: () => ipcRenderer.invoke('assist:get-sender'),
  assistOpenMailDraft: (url: string) => ipcRenderer.invoke('assist:open-mail-draft', url),
  onAssistReminderDraft: (callback: (req: { kind: string; event: any }) => void) => {
    const subscription = (_: any, req: any) => { if (req && typeof req === 'object') callback(req); };
    ipcRenderer.on('assist:reminder-draft', subscription);
    return () => {
      ipcRenderer.removeListener('assist:reminder-draft', subscription);
    };
  },
  getFollowMeetingMute: () => ipcRenderer.invoke('get-follow-meeting-mute'),
  getDictationEnabled: () => ipcRenderer.invoke('get-dictation-enabled'),
  setDictationEnabled: (on: boolean) => ipcRenderer.invoke('set-dictation-enabled', on),
  setFollowMeetingMute: (on: boolean) => ipcRenderer.invoke('set-follow-meeting-mute', on),
  getMeetingMuteState: () => ipcRenderer.invoke('get-meeting-mute-state'),
  onMeetingMuteChanged: (callback: (state: { muted: boolean; app: string | null }) => void) => {
    const subscription = (_: any, state: any) => callback({ muted: state?.muted === true, app: typeof state?.app === 'string' ? state.app : null });
    ipcRenderer.on('meeting-mute-changed', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-mute-changed', subscription);
    };
  },
  getScreenShareSnapshots: () => ipcRenderer.invoke('get-screen-share-snapshots'),
  setScreenShareSnapshots: (on: boolean) => ipcRenderer.invoke('set-screen-share-snapshots', on),
  notesWindowToggle: () => ipcRenderer.invoke('notes-window:toggle'),
  notesWindowClose: () => ipcRenderer.invoke('notes-window:close'),
  notesWindowIsOpen: () => ipcRenderer.invoke('notes-window:is-open'),
  getMeetingSurface: () => ipcRenderer.invoke('meeting-surface:get'),
  setMeetingSurface: (surface: 'overlay' | 'notepad') => ipcRenderer.invoke('meeting-surface:set', surface),
  onNotesWindowVisibility: (callback: (open: boolean) => void) => {
    const subscription = (_: any, value: any) => callback(value === true);
    ipcRenderer.on('notes-window-visibility', subscription);
    return () => {
      ipcRenderer.removeListener('notes-window-visibility', subscription);
    };
  },
  liveNotesGetState: () => ipcRenderer.invoke('live-notes:get-state'),
  liveNotesMeetingInfo: () => ipcRenderer.invoke('live-notes:meeting-info'),
  notesWindowCopyText: (text: string) => ipcRenderer.invoke('notes-window:copy-text', text),
  clipboardWriteText: (text: string) => ipcRenderer.invoke('clipboard:write-text', text),
  liveNotesSetTitle: (title: string) => ipcRenderer.invoke('live-notes:set-title', title),
  liveNotesSetTemplate: (id: string | null) => ipcRenderer.invoke('live-notes:set-template', id),
  liveNotesGetTemplate: () => ipcRenderer.invoke('live-notes:get-template'),
  liveNotesCalendarCandidates: () => ipcRenderer.invoke('live-notes:calendar-candidates'),
  liveNotesLinkEvent: (eventId: string | null) => ipcRenderer.invoke('live-notes:link-event', { eventId }),
  liveNotesSetAttendees: (change: { add?: string; remove?: string }) => ipcRenderer.invoke('live-notes:set-attendees', change),
  liveNotesSetText: (text: string) => ipcRenderer.send('live-notes:set-text', text),
  onLiveNotesState: (callback: (state: { phase: 'idle' | 'live' | 'ended'; meetingId: string | null; text?: string }) => void) => {
    const subscription = (_: any, value: any) => callback(value);
    ipcRenderer.on('live-notes-state', subscription);
    return () => {
      ipcRenderer.removeListener('live-notes-state', subscription);
    };
  },
  notesWindowOpenMeeting: (meetingId: string) => ipcRenderer.invoke('notes-window:open-meeting', meetingId),
  notesWindowOpenSavedMeeting: (meetingId: string) => ipcRenderer.invoke('notes-window:open-saved-meeting', meetingId),
  resumeMeeting: (meetingId: string, request?: { audio?: { inputDeviceId: string | null; outputDeviceId: string | null }; doNotPersist?: boolean }) => ipcRenderer.invoke('meeting:resume', meetingId, request),
  onLauncherOpenMeeting: (callback: (meetingId: string) => void) => {
    const subscription = (_: any, value: any) => callback(String(value));
    ipcRenderer.on('launcher:open-meeting', subscription);
    return () => {
      ipcRenderer.removeListener('launcher:open-meeting', subscription);
    };
  },
  getMeetingNotesVersions: (meetingId: string) => ipcRenderer.invoke('meeting-notes:versions', meetingId),
  rateMeetingNotes: (input: { meetingId: string; rating: 'up' | 'down'; comment?: string; versionId?: number | null }) => ipcRenderer.invoke('meeting-notes:rate', input),
  getMeetingNotesRating: (input: { meetingId: string; versionId?: number | null }) => ipcRenderer.invoke('meeting-notes:get-rating', input),
  compareMeetingNotesStart: (input: { meetingId: string; versions: [number | 'current', number | 'current'] }) => ipcRenderer.invoke('meeting-notes:compare-start', input),
  compareMeetingNotesPick: (input: { id: string; choice: 'A' | 'B' | 'same'; reason?: string }) => ipcRenderer.invoke('meeting-notes:compare-pick', input),
  onMeetingAutoStopNotice: (callback: (data: { stopsAt: number | null }) => void) => {
    const subscription = (_: any, data: { stopsAt: number | null }) => callback(data);
    ipcRenderer.on('meeting-auto-stop-notice', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-auto-stop-notice', subscription);
    };
  },
  onMeetingStartRequest: (callback: (req: { title?: string; calendarEventId?: string; via?: 'detected' | 'reminder' }) => void) => {
    const subscription = (_: any, req: any) => callback(req && typeof req === 'object' ? req : {})
    ipcRenderer.on('meeting:start-request', subscription)
    return () => {
      ipcRenderer.removeListener('meeting:start-request', subscription)
    }
  },
  getUpcomingEvents: () => ipcRenderer.invoke('get-upcoming-events'),
  calendarRefresh: () => ipcRenderer.invoke('calendar-refresh'),

  // Auto-Update
  onUpdateAvailable: (callback: (info: any) => void) => {
    const subscription = (_: any, info: any) => callback(info);
    ipcRenderer.on('update-available', subscription);
    return () => {
      ipcRenderer.removeListener('update-available', subscription);
    };
  },
  onUpdateDownloaded: (callback: (info: any) => void) => {
    const subscription = (_: any, info: any) => callback(info);
    ipcRenderer.on('update-downloaded', subscription);
    return () => {
      ipcRenderer.removeListener('update-downloaded', subscription);
    };
  },
  onUpdateChecking: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('update-checking', subscription);
    return () => {
      ipcRenderer.removeListener('update-checking', subscription);
    };
  },
  onUpdateNotAvailable: (callback: (info: any) => void) => {
    const subscription = (_: any, info: any) => callback(info);
    ipcRenderer.on('update-not-available', subscription);
    return () => {
      ipcRenderer.removeListener('update-not-available', subscription);
    };
  },
  onUpdateError: (callback: (err: string) => void) => {
    const subscription = (_: any, err: string) => callback(err);
    ipcRenderer.on('update-error', subscription);
    return () => {
      ipcRenderer.removeListener('update-error', subscription);
    };
  },
  onDownloadProgress: (callback: (progressObj: any) => void) => {
    const subscription = (_: any, progressObj: any) => callback(progressObj);
    ipcRenderer.on('download-progress', subscription);
    return () => {
      ipcRenderer.removeListener('download-progress', subscription);
    };
  },
  restartAndInstall: () => ipcRenderer.invoke('quit-and-install-update'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  getCanAutoUpdate: () => ipcRenderer.invoke('get-can-auto-update'),
  testReleaseFetch: () => ipcRenderer.invoke('test-release-fetch'),

  // RAG API
  ragQueryMeeting: (meetingId: string, query: string) =>
    ipcRenderer.invoke('rag:query-meeting', { meetingId, query }),
  ragQueryLive: (query: string, clientRequestId?: string) => ipcRenderer.invoke('rag:query-live', { query, clientRequestId }),
  ragQueryGlobal: (query: string, scope?: { folderId?: string }) => ipcRenderer.invoke('rag:query-global', { query, ...(scope?.folderId ? { folderId: scope.folderId } : {}) }),
  organise: {
    listFolders: () => ipcRenderer.invoke('organise:folders:list'),
    createFolder: (name: string) => ipcRenderer.invoke('organise:folders:create', { name }),
    renameFolder: (id: string, name: string) => ipcRenderer.invoke('organise:folders:rename', { id, name }),
    deleteFolder: (id: string) => ipcRenderer.invoke('organise:folders:delete', { id }),
    setFolderRules: (id: string, rules: Array<{ kind: string; value: string }>) => ipcRenderer.invoke('organise:folders:set-rules', { id, rules }),
    applyFolderRulesToPast: (id: string) => ipcRenderer.invoke('organise:folders:apply-past', { id }),
    dismissPastOffer: (id: string) => ipcRenderer.invoke('organise:folders:dismiss-past', { id }),
    getMeeting: (meetingId: string) => ipcRenderer.invoke('organise:meeting:get', { meetingId }),
    setMeetingFolder: (meetingId: string, folderId: string, inFolder: boolean) => ipcRenderer.invoke('organise:meeting:set-folder', { meetingId, folderId, inFolder }),
    setMeetingTags: (meetingId: string, tags: string[]) => ipcRenderer.invoke('organise:meeting:set-tags', { meetingId, tags }),
    listMeetings: (filter: { folderId?: string; tag?: string }) => ipcRenderer.invoke('organise:meetings:list', filter || {}),
    listTags: () => ipcRenderer.invoke('organise:tags:list'),
    listPeople: (query?: string) => ipcRenderer.invoke('organise:people:list', { query }),
    getPerson: (id: string) => ipcRenderer.invoke('organise:people:get', { id }),
    updatePerson: (id: string, patch: Record<string, string>) => ipcRenderer.invoke('organise:people:update', { id, patch }),
    resolveFact: (factId: number, accept: boolean) => ipcRenderer.invoke('organise:people:resolve-fact', { factId, accept }),
    listCompanies: (query?: string) => ipcRenderer.invoke('organise:companies:list', { query }),
    getCompany: (domain: string) => ipcRenderer.invoke('organise:companies:get', { domain }),
    updateCompany: (domain: string, patch: Record<string, string>) => ipcRenderer.invoke('organise:companies:update', { domain, patch }),
    draftCompanyDescription: (domain: string) => ipcRenderer.invoke('organise:companies:draft-description', { domain }),
    /** Older meetings were indexed in the background: People and Companies refresh. */
    onPeopleIndexed: (callback: () => void) => {
      const subscription = () => callback();
      ipcRenderer.on('organise:people-indexed', subscription);
      return () => { ipcRenderer.removeListener('organise:people-indexed', subscription); };
    },
  },
  ragCancelQuery: (options: { meetingId?: string; global?: boolean }) =>
    ipcRenderer.invoke('rag:cancel-query', options),
  ragIsMeetingProcessed: (meetingId: string) =>
    ipcRenderer.invoke('rag:is-meeting-processed', meetingId),
  ragGetQueueStatus: () => ipcRenderer.invoke('rag:get-queue-status'),
  ragRetryEmbeddings: () => ipcRenderer.invoke('rag:retry-embeddings'),

  onIncompatibleProviderWarning: (
    callback: (data: { count: number; oldProvider: string; newProvider: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('embedding:incompatible-provider-warning', subscription);
    return () => {
      ipcRenderer.removeListener('embedding:incompatible-provider-warning', subscription);
    };
  },
  // Silent-degradation notices (F-120): EmbeddingPipeline has always
  // broadcast these; nothing consumed them, so a fallback embedding provider
  // (semantic-search quality drop) and a failed space persist (vectors stuck
  // "pending" until re-index) were invisible to the user.
  onEmbeddingDegraded: (
    callback: (data: { kind: 'fallback' | 'persist-failed'; fallbackProvider?: string; reason?: string }) => void,
  ) => {
    const onFallback = (_: any, data: any) => callback({ kind: 'fallback', ...data });
    const onPersistFailed = (_: any, data: any) => callback({ kind: 'persist-failed', ...data });
    ipcRenderer.on('embedding:fallback-activated', onFallback);
    ipcRenderer.on('embedding:space-persist-failed', onPersistFailed);
    return () => {
      ipcRenderer.removeListener('embedding:fallback-activated', onFallback);
      ipcRenderer.removeListener('embedding:space-persist-failed', onPersistFailed);
    };
  },
  // Automatic background re-index progress (fired when the embedding space changes,
  // e.g. after a Gemini embedding-model upgrade). started → progress* → complete.
  onReindexProgress: (
    callback: (
      phase: 'started' | 'progress' | 'complete',
      data: { count?: number; done?: number; total?: number; space?: string; partial?: boolean },
    ) => void,
  ) => {
    const onStarted = (_: any, data: any) => callback('started', data);
    const onProgress = (_: any, data: any) => callback('progress', data);
    const onComplete = (_: any, data: any) => callback('complete', data);
    ipcRenderer.on('embedding:reindex-started', onStarted);
    ipcRenderer.on('embedding:reindex-progress', onProgress);
    ipcRenderer.on('embedding:reindex-complete', onComplete);
    return () => {
      ipcRenderer.removeListener('embedding:reindex-started', onStarted);
      ipcRenderer.removeListener('embedding:reindex-progress', onProgress);
      ipcRenderer.removeListener('embedding:reindex-complete', onComplete);
    };
  },
  reindexIncompatibleMeetings: () => ipcRenderer.invoke('rag:reindex-incompatible-meetings'),

  onRAGStreamChunk: (
    callback: (data: { meetingId?: string; global?: boolean; live?: boolean; chunk: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('rag:stream-chunk', subscription);
    return () => {
      ipcRenderer.removeListener('rag:stream-chunk', subscription);
    };
  },
  onRAGStreamComplete: (callback: (data: { meetingId?: string; global?: boolean }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('rag:stream-complete', subscription);
    return () => {
      ipcRenderer.removeListener('rag:stream-complete', subscription);
    };
  },
  onRAGStreamError: (
    callback: (data: { meetingId?: string; global?: boolean; live?: boolean; error: string }) => void,
  ) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('rag:stream-error', subscription);
    return () => {
      ipcRenderer.removeListener('rag:stream-error', subscription);
    };
  },

  // Keybind Management
  getKeybinds: () => ipcRenderer.invoke('keybinds:get-all'),
  setKeybind: (id: string, accelerator: string) =>
    ipcRenderer.invoke('keybinds:set', id, accelerator),
  resetKeybinds: () => ipcRenderer.invoke('keybinds:reset'),
  getKeybindRegistrationFailures: () =>
    ipcRenderer.invoke('keybinds:get-registration-failures'),
  getGlobalShortcutsEnabled: () => ipcRenderer.invoke('keybinds:get-global-enabled'),
  setGlobalShortcutsEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('keybinds:set-global-enabled', enabled),
  onKeybindsUpdate: (callback: (keybinds: Array<any>) => void) => {
    const subscription = (_: any, keybinds: any) => callback(keybinds);
    ipcRenderer.on('keybinds:update', subscription);
    return () => {
      ipcRenderer.removeListener('keybinds:update', subscription);
    };
  },
  onKeybindRegistrationFailed: (callback: (data: { id: string; accelerator: string }) => void) => {
    const subscription = (_: any, data: { id: string; accelerator: string }) => callback(data);
    ipcRenderer.on('keybinds:registration-failed', subscription);
    return () => {
      ipcRenderer.removeListener('keybinds:registration-failed', subscription);
    };
  },
  onKeybindRegistrationSucceeded: (callback: (data: { id: string; accelerator: string }) => void) => {
    const subscription = (_: any, data: { id: string; accelerator: string }) => callback(data);
    ipcRenderer.on('keybinds:registration-succeeded', subscription);
    return () => {
      ipcRenderer.removeListener('keybinds:registration-succeeded', subscription);
    };
  },

  // Global shortcut listener — fired stealthily from main process without focusing the window
  onGlobalShortcut: (callback: (data: { action: string }) => void) => {
    const subscription = (_: any, data: { action: string }) => callback(data);
    ipcRenderer.on('global-shortcut', subscription);
    return () => {
      ipcRenderer.removeListener('global-shortcut', subscription);
    };
  },

  // Stealth keyboard tap bridge. Three dead query-style IPCs were dropped in
  // the M5 cleanup — they had no main-side handler and were not called from
  // src/; tap state arrives via onStealthTapState instead.
  stealthTapAvailable: () => ipcRenderer.invoke('stealth-tap:available'),
  stealthTapOpenSettings: () => ipcRenderer.invoke('stealth-tap:open-settings'),
  stealthTapStop: () => ipcRenderer.invoke('stealth-tap:stop'),
  stealthReadClipboard: () => ipcRenderer.invoke('stealth-edit:read-clipboard'),
  stealthWriteClipboard: (text: string) => ipcRenderer.invoke('stealth-edit:write-clipboard', text),
  stealthTapStart: () => ipcRenderer.invoke('stealth-tap:start'),
  stealthTapShouldAutoEngage: () => ipcRenderer.invoke('stealth-tap:should-auto-engage'),
  stealthTapRefreshIme: () => ipcRenderer.invoke('stealth-tap:refresh-ime'),
  // Ollama runtime failures (unreachable / no models, after the fallback also
  // failed). Main has always broadcast 'ollama-error'; the bridge never
  // exposed it, so the notification went nowhere (F-119).
  onOllamaError: (cb: (data: { message: string }) => void) => {
    const sub = (_: any, data: { message: string }) => cb(data);
    ipcRenderer.on('ollama-error', sub);
    return () => {
      ipcRenderer.removeListener('ollama-error', sub);
    };
  },
  onStealthTapState: (cb: (state: { active: boolean; reason?: string; target?: 'overlay' | 'notes' }) => void) => {
    const sub = (_: any, state: { active: boolean; reason?: string; target?: 'overlay' | 'notes' }) => cb(state);
    ipcRenderer.on('stealth-tap-state', sub);
    return () => {
      ipcRenderer.removeListener('stealth-tap-state', sub);
    };
  },
  onStealthKeyCaptured: (
    cb: (ev: { keyCode: number; chars: string; flags: number; isKeyDown: boolean }) => void,
  ) => {
    const sub = (
      _: any,
      ev: { keyCode: number; chars: string; flags: number; isKeyDown: boolean },
    ) => cb(ev);
    ipcRenderer.on('stealth-key-captured', sub);
    return () => {
      ipcRenderer.removeListener('stealth-key-captured', sub);
    };
  },

  // Donation API
  getDonationStatus: () => ipcRenderer.invoke('get-donation-status'),
  markDonationToastShown: () => ipcRenderer.invoke('mark-donation-toast-shown'),
  setDonationComplete: () => ipcRenderer.invoke('set-donation-complete'),

  // Profile Engine API
  profileUploadResume: (filePath: string) => ipcRenderer.invoke('profile:upload-resume', filePath),
  profileGetStatus: () => ipcRenderer.invoke('profile:get-status'),
  profileSetMode: (enabled: boolean) => ipcRenderer.invoke('profile:set-mode', enabled),
  profileDelete: () => ipcRenderer.invoke('profile:delete'),
  profileGetOwnAnswers: () => ipcRenderer.invoke('profile:get-own-answers'),
  profileSaveOwnAnswer: (key: string, text: string) => ipcRenderer.invoke('profile:save-own-answer', key, text),
  profileUseOwnAnswerDrafts: (keys?: string[]) => ipcRenderer.invoke('profile:use-own-answer-drafts', keys),
  profileDraftOwnAnswers: () => ipcRenderer.invoke('profile:draft-own-answers'),
  onProfileOwnAnswersUpdated: (callback: (data: { written: string[] }) => void) => {
    const subscription = (_: any, data: { written: string[] }) => callback(data);
    ipcRenderer.on('profile:own-answers-updated', subscription);
    return () => { ipcRenderer.removeListener('profile:own-answers-updated', subscription); };
  },
  profileGetProfile: () => ipcRenderer.invoke('profile:get-profile'),
  repoBriefsList: () => ipcRenderer.invoke('repo-briefs:list'),
  repoBriefsAdd: (url: string, projectName?: string) => ipcRenderer.invoke('repo-briefs:add', url, projectName),
  repoBriefsRemove: (key: string) => ipcRenderer.invoke('repo-briefs:remove', key),
  repoBriefsRefresh: (key: string) => ipcRenderer.invoke('repo-briefs:refresh', key),
  onRepoBriefsUpdated: (callback: (data: any) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('repo-briefs:updated', subscription);
    return () => { ipcRenderer.removeListener('repo-briefs:updated', subscription); };
  },
  profileGetCompanyDossier: () => ipcRenderer.invoke('profile:get-company-dossier'),
  profileSelectFile: () => ipcRenderer.invoke('profile:select-file'),

  // JD & Research API
  profileUploadJD: (filePath: string) => ipcRenderer.invoke('profile:upload-jd', filePath),
  profileDeleteJD: () => ipcRenderer.invoke('profile:delete-jd'),
  // OKF Profile Intelligence (2026-07-02): export the profile OKF bundle (explicit
  // user action, premium + okfProfileMarkdownExport gated) and read pack data for
  // the (flag-gated) Knowledge inspector UI.
  knowledgeExportProfilePack: () => ipcRenderer.invoke('knowledge:export-profile-pack'),
  knowledgeListProfilePacks: () => ipcRenderer.invoke('knowledge:list-profile-packs'),
  knowledgeGetProfilePack: (kind: string) => ipcRenderer.invoke('knowledge:get-profile-pack', kind),
  profileResearchCompany: (companyName: string, forceRefresh?: boolean) =>
    ipcRenderer.invoke('profile:research-company', companyName, forceRefresh === true),
  profileGenerateNegotiation: (force?: boolean) =>
    ipcRenderer.invoke('profile:generate-negotiation', force),
  profileGenerateCoverLetter: (force?: boolean) =>
    ipcRenderer.invoke('profile:generate-cover-letter', force),
  profileGetNegotiationState: () => ipcRenderer.invoke('profile:get-negotiation-state'),
  profileResetNegotiation: () => ipcRenderer.invoke('profile:reset-negotiation'),

  // Role Insight
  roleInsightGetStatus: () => ipcRenderer.invoke('roleInsight:get-status'),
  roleInsightGetReport: (analysisId?: string) => ipcRenderer.invoke('roleInsight:get-report', analysisId),
  roleInsightListHistory: () => ipcRenderer.invoke('roleInsight:list-history'),
  roleInsightAnalyse: (options?: { jobUrl?: string; skipExternalVerification?: boolean }) =>
    ipcRenderer.invoke('roleInsight:analyse', options ?? {}),
  roleInsightCancel: () => ipcRenderer.invoke('roleInsight:cancel'),
  roleInsightApplyCorrection: (args: any) => ipcRenderer.invoke('roleInsight:apply-correction', args),
  roleInsightAnswerClarification: (args: any) => ipcRenderer.invoke('roleInsight:answer-clarification', args),
  roleInsightSaveToProfile: (args: any) => ipcRenderer.invoke('roleInsight:save-to-profile', args),
  roleInsightPasteJd: (text: string) => ipcRenderer.invoke('roleInsight:paste-jd', text),
  roleInsightImportJdUrl: (url: string) => ipcRenderer.invoke('roleInsight:import-jd-url', url),
  onRoleInsightProgress: (callback: (payload: { stage: string | null; analysing: boolean }) => void) => {
    const listener = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('role-insight-progress', listener);
    return () => ipcRenderer.removeListener('role-insight-progress', listener);
  },

  // Tavily Search API
  setTavilyApiKey: (apiKey: string) => ipcRenderer.invoke('set-tavily-api-key', apiKey),

  // Dynamic Model Discovery & Live Catalog
  fetchProviderModels: (provider: 'gemini' | 'groq' | 'openai' | 'claude' | 'deepseek' | 'nvidia_nim' | 'openrouter' | 'fluxion' | 'agentrouter' | 'opencode', apiKey: string) =>
    ipcRenderer.invoke('fetch-provider-models', provider, apiKey),
  onLiveCatalogUpdated: (callback: (data: { provider?: string; models?: any[] }) => void) => {
    const subscription = (_: any, data: { provider?: string; models?: any[] }) => callback(data);
    ipcRenderer.on('models-catalog-updated', subscription);
    return () => {
      ipcRenderer.removeListener('models-catalog-updated', subscription);
    };
  },
  setProviderPreferredModel: (provider: 'gemini' | 'groq' | 'openai' | 'claude' | 'deepseek' | 'nvidia_nim' | 'openrouter' | 'fluxion' | 'agentrouter' | 'litellm' | 'ninerouter' | 'opencode', modelId: string) =>
    ipcRenderer.invoke('set-provider-preferred-model', provider, modelId),

  // License Management
  licenseActivate: (key: string) => ipcRenderer.invoke('license:activate', key),
  licenseCheckPremium: () => ipcRenderer.invoke('license:check-premium'),
  licenseGetDetails: () => ipcRenderer.invoke('license:get-details'),
  // A Pro pack's paused Pro: move the AI model, Fast Response and speech-to-text back to Natively API.
  licenseResumePackPro: () => ipcRenderer.invoke('license:resume-pack-pro'),
  licenseCheckPremiumAsync: () => ipcRenderer.invoke('license:check-premium-async'),
  licenseDeactivate: () => ipcRenderer.invoke('license:deactivate'),
  licenseGetHardwareId: () => ipcRenderer.invoke('license:get-hardware-id'),
  // The opt-in diagnostic report: what would be sent, and sending it (only on a click).
  getDiagnosticReportPreview: () => ipcRenderer.invoke('diagnostic-report:preview'),
  sendDiagnosticReport: () => ipcRenderer.invoke('diagnostic-report:send'),
  getLastConnectionNotice: () => ipcRenderer.invoke('connect-diagnosis:last'),
  // The connection check found why Natively cannot be reached (connectivityWatcher).
  onConnectDiagnosis: (callback: (data: { verdict: string; message: string; healed: boolean }) => void) => {
    const subscription = (_: unknown, data: { verdict: string; message: string; healed: boolean }) => callback(data)
    ipcRenderer.on('connect-diagnosis', subscription)
    return () => {
      ipcRenderer.removeListener('connect-diagnosis', subscription)
    }
  },
  onLicenseStatusChanged: (callback: (data: { isPremium: boolean; plan?: string }) => void) => {
    const subscription = (_: any, data: { isPremium: boolean; plan?: string }) => callback(data);
    ipcRenderer.on('license-status-changed', subscription);
    return () => {
      ipcRenderer.removeListener('license-status-changed', subscription);
    };
  },

  onModesActiveCleared: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on('modes-active-cleared', subscription);
    return () => {
      ipcRenderer.removeListener('modes-active-cleared', subscription);
    };
  },

  // Overlay Opacity (Stealth Mode)
  setOverlayOpacity: (opacity: number) => ipcRenderer.invoke('set-overlay-opacity', opacity),
  onOverlayOpacityChanged: (callback: (opacity: number) => void) => {
    const subscription = (_: any, opacity: number) => callback(opacity);
    ipcRenderer.on('overlay-opacity-changed', subscription);
    return () => {
      ipcRenderer.removeListener('overlay-opacity-changed', subscription);
    };
  },
  setLauncherOpacityPreview: (active: boolean) => ipcRenderer.invoke('set-launcher-opacity-preview', active),

  // Verbose / Debug Logging
  getVerboseLogging: () => ipcRenderer.invoke('get-verbose-logging'),
  setVerboseLogging: (enabled: boolean) => ipcRenderer.invoke('set-verbose-logging', enabled),
  getUsageStatistics: () => ipcRenderer.invoke('get-usage-statistics'),
  setUsageStatistics: (enabled: boolean) => ipcRenderer.invoke('set-usage-statistics', enabled),
  exportDebugLogs: () => ipcRenderer.invoke('export-debug-logs'),
  getStealthShortcutGuard: () => ipcRenderer.invoke('get-stealth-shortcut-guard'),
  setStealthShortcutGuard: (enabled: boolean) => ipcRenderer.invoke('set-stealth-shortcut-guard', enabled),
  getHideDockIcon: () => ipcRenderer.invoke('get-hide-dock-icon'),
  setHideDockIcon: (enabled: boolean) => ipcRenderer.invoke('set-hide-dock-icon', enabled),
  debugDropHotkey: (id: string) => ipcRenderer.invoke('debug:drop-hotkey', id),

  // Ambient AI Chat — when enabled, meetings run without mic/system audio capture
  getAmbientChatEnabled: () => ipcRenderer.invoke('get-ambient-chat-enabled'),
  setAmbientChatEnabled: (enabled: boolean) => ipcRenderer.invoke('set-ambient-chat-enabled', enabled),
  // The running meeting captures no audio (started with Ambient AI Chat on)
  getMeetingAudioCapture: () => ipcRenderer.invoke('meeting:get-audio-capture'),
  onMeetingAudioCapture: (callback: (data: { withoutAudio: boolean }) => void) => {
    const subscription = (_: any, data: { withoutAudio: boolean }) => callback(data);
    ipcRenderer.on('meeting-audio-capture', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-audio-capture', subscription);
    };
  },
  getAutoAnswerEnabled: () => ipcRenderer.invoke('get-auto-answer-enabled'),
  setAutoAnswerEnabled: (enabled: boolean) => ipcRenderer.invoke('set-auto-answer-enabled', enabled),
  getAutoAnswerAccess: () => ipcRenderer.invoke('auto-answer:get-access'),
  setAutoAnswerTrainingConsent: (granted: boolean) => ipcRenderer.invoke('auto-answer:set-training-consent', granted),
  getAutoAnswerOffer: () => ipcRenderer.invoke('auto-answer:offer'),
  acceptAutoAnswerOffer: (shown: 'paid' | 'free', share: boolean) => ipcRenderer.invoke('auto-answer:offer-accept', shown, share === true),
  closeAutoAnswerOffer: (never: boolean) => ipcRenderer.invoke('auto-answer:offer-close', never === true),
  onAutoAnswerOfferChanged: (callback: (offer: 'paid' | 'free' | null) => void) => {
    const subscription = (_: unknown, info: { offer?: 'paid' | 'free' | null }) => callback(info?.offer ?? null);
    ipcRenderer.on('auto-answer:offer-changed', subscription);
    return () => { ipcRenderer.removeListener('auto-answer:offer-changed', subscription); };
  },
  onMirrorNotice: (callback: (kind: 'shown-after-mirror' | 'shown-while-mirrored') => void) => {
    const subscription = (_: unknown, kind: 'shown-after-mirror' | 'shown-while-mirrored') => callback(kind);
    ipcRenderer.on('stealth:mirror-notice', subscription);
    return () => { ipcRenderer.removeListener('stealth:mirror-notice', subscription); };
  },
  onProStandDownNotice: (callback: (notice: { modeName: string | null; pack: 'ai' | 'stt' | 'both' | null; removedResume: boolean; removedJd: boolean; at: number } | null) => void) => {
    const subscription = (_: unknown, notice: { modeName: string | null; pack: 'ai' | 'stt' | 'both' | null; removedResume: boolean; removedJd: boolean; at: number } | null) => callback(notice);
    ipcRenderer.on('pro:stand-down-notice', subscription);
    return () => { ipcRenderer.removeListener('pro:stand-down-notice', subscription); };
  },
  proStandDownNoticeSeen: () => ipcRenderer.invoke('pro:stand-down-notice-seen'),
  onOwnKeyRefused: (callback: (info: { provider: 'gemini' | 'groq' | 'openai' | 'deepseek' | 'claude'; reason: 'no_credit' | 'invalid' }) => void) => {
    const subscription = (_: unknown, info: { provider: 'gemini' | 'groq' | 'openai' | 'deepseek' | 'claude'; reason: 'no_credit' | 'invalid' }) => callback(info);
    ipcRenderer.on('own-key-refused', subscription);
    return () => { ipcRenderer.removeListener('own-key-refused', subscription); };
  },
  onAutoAnswerAccessRequired: (callback: (info: { reason: string }) => void) => {
    const subscription = (_: any, info: { reason: string }) => callback(info);
    ipcRenderer.on('auto-answer:access-required', subscription);
    return () => { ipcRenderer.removeListener('auto-answer:access-required', subscription); };
  },
  getAutoAnswerModelStatus: () => ipcRenderer.invoke('auto-answer-model:get-status'),
  installAutoAnswerModel: () => ipcRenderer.invoke('auto-answer-model:install'),
  removeAutoAnswerModel: () => ipcRenderer.invoke('auto-answer-model:remove'),
  onAutoAnswerModelProgress: (callback: (install: AutoAnswerModelInstall) => void) => {
    const subscription = (_: Electron.IpcRendererEvent, install: AutoAnswerModelInstall) => callback(install);
    ipcRenderer.on('auto-answer-model:progress', subscription);
    return () => { ipcRenderer.removeListener('auto-answer-model:progress', subscription); };
  },
  getDirectAssistEnabled: () => ipcRenderer.invoke('get-direct-assist-enabled'),
  setDirectAssistEnabled: (enabled: boolean) => ipcRenderer.invoke('set-direct-assist-enabled', enabled),
  onDirectAssistEnabledChanged: (callback: (enabled: boolean) => void) => {
    const subscription = (_: Electron.IpcRendererEvent, enabled: boolean) => callback(enabled);
    ipcRenderer.on('direct-assist-enabled-changed', subscription);
    return () => {
      ipcRenderer.removeListener('direct-assist-enabled-changed', subscription);
    };
  },
  getCodeVerification: () => ipcRenderer.invoke('get-code-verification'),
  setCodeVerification: (enabled: boolean) => ipcRenderer.invoke('set-code-verification', enabled),
  getMeetingRetention: () => ipcRenderer.invoke('get-meeting-retention'),
  setMeetingRetention: (retention: 'forever' | '7d' | '30d' | 'never') =>
    ipcRenderer.invoke('set-meeting-retention', retention),
  onMeetingRetentionChanged: (
    callback: (retention: 'forever' | '7d' | '30d' | 'never') => void,
  ) => {
    const subscription = (_: any, retention: 'forever' | '7d' | '30d' | 'never') =>
      callback(retention);
    ipcRenderer.on('meeting-retention-changed', subscription);
    return () => {
      ipcRenderer.removeListener('meeting-retention-changed', subscription);
    };
  },
  getProviderDataScopes: () => ipcRenderer.invoke('get-provider-data-scopes'),
  setProviderDataScopes: (scopes: any) => ipcRenderer.invoke('set-provider-data-scopes', scopes),
  onProviderDataScopesChanged: (callback: (scopes: any) => void) => {
    const subscription = (_: any, scopes: any) => callback(scopes);
    ipcRenderer.on('provider-data-scopes-changed', subscription);
    return () => {
      ipcRenderer.removeListener('provider-data-scopes-changed', subscription);
    };
  },
  getScreenshotDisplay: () => ipcRenderer.invoke('get-screenshot-display'),
  setScreenshotDisplay: (preference: string) => ipcRenderer.invoke('set-screenshot-display', preference),
  getAnswerLength: () => ipcRenderer.invoke('answer-length:get'),
  setAnswerLength: (value: 'shorter' | 'smart' | 'longer') => ipcRenderer.invoke('answer-length:set', value),
  getScreenUnderstandingMode: () => ipcRenderer.invoke('get-screen-understanding-mode'),
  setScreenUnderstandingMode: (mode: 'vision_first' | 'vision_only' | 'private_vision') =>
    ipcRenderer.invoke('set-screen-understanding-mode', mode),
  onScreenUnderstandingModeChanged: (
    callback: (mode: 'vision_first' | 'vision_only' | 'private_vision') => void,
  ) => {
    const subscription = (_: any, mode: 'vision_first' | 'vision_only' | 'private_vision') =>
      callback(mode);
    ipcRenderer.on('screen-understanding-mode-changed', subscription);
    return () => {
      ipcRenderer.removeListener('screen-understanding-mode-changed', subscription);
    };
  },
  getTechnicalInterviewVisionFirst: () =>
    ipcRenderer.invoke('get-technical-interview-vision-first'),
  setTechnicalInterviewVisionFirst: (enabled: boolean) =>
    ipcRenderer.invoke('set-technical-interview-vision-first', enabled),
  onTechnicalInterviewVisionFirstChanged: (callback: (enabled: boolean) => void) => {
    const subscription = (_: any, enabled: boolean) => callback(enabled);
    ipcRenderer.on('technical-interview-vision-first-changed', subscription);
    return () => {
      ipcRenderer.removeListener('technical-interview-vision-first-changed', subscription);
    };
  },
  // Deprecated aliases — kept so renderer builds compiled against the old API keep working.
  getTechnicalInterviewDirectVision: () =>
    ipcRenderer.invoke('get-technical-interview-direct-vision'),
  setTechnicalInterviewDirectVision: (enabled: boolean) =>
    ipcRenderer.invoke('set-technical-interview-direct-vision', enabled),
  onTechnicalInterviewDirectVisionChanged: (callback: (enabled: boolean) => void) => {
    const subscription = (_: any, enabled: boolean) => callback(enabled);
    ipcRenderer.on('technical-interview-vision-first-changed', subscription);
    return () => {
      ipcRenderer.removeListener('technical-interview-vision-first-changed', subscription);
    };
  },
  getLogFilePath: () => ipcRenderer.invoke('get-log-file-path'),
  openLogFile: () => ipcRenderer.invoke('open-log-file'),

  // Onboarding & gate persistent backup flags
  onboardingGetFlags: () => ipcRenderer.invoke('onboarding:get-flags'),
  onboardingSetFlag: (
    key: 'seenStartup' | 'seenProfileOnboarding' | 'seenModesOnboarding' | 'permsShown',
    value: boolean
  ) => ipcRenderer.invoke('onboarding:set-flag', key, value),
  permissionsCardGet: () => ipcRenderer.invoke('permissions-card:get'),
  permissionsCardRecord: (event: 'dismissed' | 'granted') => ipcRenderer.invoke('permissions-card:record', event),
  guideGet: () => ipcRenderer.invoke('guide:get'),
  guideDispatch: (event: import('../src/lib/onboarding/firstRunGuide.mjs').GuideEvent) => ipcRenderer.invoke('guide:dispatch', event),
  onGuideChanged: (cb: (state: import('../src/lib/onboarding/firstRunGuide.mjs').GuideState) => void) => {
    const sub = (_: unknown, state: import('../src/lib/onboarding/firstRunGuide.mjs').GuideState) => cb(state);
    ipcRenderer.on('guide:changed', sub);
    return () => ipcRenderer.removeListener('guide:changed', sub);
  },
  onboardingSetShortcutTour: (active: boolean) => ipcRenderer.invoke('onboarding:set-shortcut-tour', active),
  onOnboardingTourShortcut: (callback: (actionId: string) => void) => {
    const subscription = (_: any, actionId: string) => callback(actionId);
    ipcRenderer.on('onboarding:tour-shortcut', subscription);
    return () => {
      ipcRenderer.removeListener('onboarding:tour-shortcut', subscription);
    };
  },

  // Arch
  getArch: () => ipcRenderer.invoke('get-arch'),
  getOsVersion: () => ipcRenderer.invoke('get-os-version'),

  // Cropper API
  cropperConfirmed: (bounds: Electron.Rectangle) => ipcRenderer.send('cropper-confirmed', bounds),
  cropperCancelled: () => ipcRenderer.send('cropper-cancelled'),
  cropperPickDisplay: () => ipcRenderer.send('cropper-display-picked'),
  cropperDrag: (active: boolean) => ipcRenderer.send('cropper-drag', active === true),
  cropperReady: () => ipcRenderer.send('cropper-ready'),
  /** Launcher only: the boot reveal animation has fully landed. */
  notifyLauncherRevealComplete: () => ipcRenderer.send('launcher:reveal-complete'),
  /** Overlay only: its listeners are there. */
  notifyOverlayListens: () => ipcRenderer.send('overlay:listens'),
  onResetCropper: (callback: (data: { hudPosition: { x: number; y: number } }) => void) => {
    const subscription = (
      _: Electron.IpcRendererEvent,
      data: { hudPosition: { x: number; y: number } },
    ) => callback(data);
    ipcRenderer.on('reset-cropper', subscription);
    return () => {
      ipcRenderer.removeListener('reset-cropper', subscription);
    };
  },

  // Platform
  platform: process.platform,

  // Modes API
  modesGetAll: () => ipcRenderer.invoke('modes:get-all'),
  modesGetActive: () => ipcRenderer.invoke('modes:get-active'),
  modesCreate: (params: { name: string; templateType: string }) =>
    ipcRenderer.invoke('modes:create', params),
  modesGenerateFromBrief: (params: {
    brief: string;
    requiresGrounding?: boolean;
    templateHint?: string;
    key?: string;
    persist?: boolean;
  }) => ipcRenderer.invoke('modes:generate-from-brief', params),
  // E2E test bridge — generic invoke for the __e2e__:* handlers. GATED on the
  // same env that registers those handlers: the previous comment claimed this
  // was a "no-op surface in a shipped app", but NATIVELY_E2E gates only the
  // __e2e__:* HANDLERS, not the channel argument — an unconditional
  // passthrough let any renderer code reach every production channel
  // ('quit-app', 'set-openai-api-key', 'delete-meeting', …), defeating the
  // curated bridge's containment (F-117, live-reproduced in
  // scripts/audit/F-117-repro.mjs). Undefined in shipped sessions.
  ...(process.env.NATIVELY_E2E === '1'
    ? {
        e2eInvoke: (channel: string, ...args: any[]) =>
          ipcRenderer.invoke(channel, ...args),
      }
    : {}),
  modesUpdate: (
    id: string,
    updates: { name?: string; templateType?: string; customContext?: string; sourceContract?: any },
  ) => ipcRenderer.invoke('modes:update', id, updates),
  modesGetSourceContract: (modeId: string) =>
    ipcRenderer.invoke('modes:get-source-contract', modeId),
  modesBuildUserSourceContract: (input: {
    modeId: string;
    templateType: string;
    switches: string[];
    hasLiveTranscriptCapable?: boolean;
  }) => ipcRenderer.invoke('modes:build-user-source-contract', input),
  answerPolicyGet: (input: { modeId?: string; templateType?: string }) =>
    ipcRenderer.invoke('context-intelligence:answer-policy-get', input),
  answerPolicySet: (input: { modeId?: string; templateType?: string; policy?: string | null }) =>
    ipcRenderer.invoke('context-intelligence:answer-policy-set', input),

  // ── V3 rollout: flag + metrics ───────────────────────────────────────────
  //
  // flag.ts documents its own fix for "the F1 pattern — a documented path with
  // no caller", so that "enabling a rollout stage must not require relaunching
  // the app from a shell with an env var set". The handler that WRITES that
  // persisted setting then had no bridge, which reproduced the same pattern one
  // layer up: the env var stayed the only working switch.
  //
  // rollout-metrics is the sole consumer of the contamination rate, the abort
  // conditions and the orchestration percentiles that recordTurnMetrics
  // collects on every single turn. Without this line all of it was computed and
  // unreadable.
  contextIntelligenceFlagGet: () =>
    ipcRenderer.invoke('context-intelligence:flag-get'),
  contextIntelligenceFlagSet: (input: { enabled?: boolean | null }) =>
    ipcRenderer.invoke('context-intelligence:flag-set', input),
  contextIntelligenceRolloutMetrics: (input?: {
    baselineContamination?: number | null;
    baselineOrchestrationP95Ms?: number | null;
    minTurns?: number;
  }) => ipcRenderer.invoke('context-intelligence:rollout-metrics', input ?? {}),
  modesDelete: (id: string) => ipcRenderer.invoke('modes:delete', id),
  modesSetActive: (id: string | null) => ipcRenderer.invoke('modes:set-active', id),
  modesGetReferenceFiles: (modeId: string) =>
    ipcRenderer.invoke('modes:get-reference-files', modeId),
  modesUploadReferenceFile: (modeId: string) =>
    ipcRenderer.invoke('modes:upload-reference-file', modeId),
  modesDeleteReferenceFile: (id: string) => ipcRenderer.invoke('modes:delete-reference-file', id),
  modesGetReferenceFileStatus: (modeId: string) =>
    ipcRenderer.invoke('modes:get-reference-file-status', modeId),
  onModeFileIndexStatus: (callback: (data: { modeId: string; fileId: string; phase: 'indexing' | 'done' }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('mode-file-index-status', subscription);
    return () => {
      ipcRenderer.removeListener('mode-file-index-status', subscription);
    };
  },
  knowledgeListPacks: (modeId: string) => ipcRenderer.invoke('knowledge:list-packs', modeId),
  knowledgeGetPack: (fileId: string) => ipcRenderer.invoke('knowledge:get-pack', fileId),
  knowledgeRegeneratePack: (params: { fileId: string; modeId: string; fileName: string }) =>
    ipcRenderer.invoke('knowledge:regenerate-pack', params),
  knowledgeExportPack: (fileId: string) => ipcRenderer.invoke('knowledge:export-pack', fileId),
  knowledgeEditCard: (params: { cardId: string; title?: string; body?: string; entities?: string[]; tags?: string[] }) =>
    ipcRenderer.invoke('knowledge:edit-card', params),
  knowledgeApproveCard: (cardId: string) => ipcRenderer.invoke('knowledge:approve-card', cardId),
  knowledgeRejectCard: (cardId: string) => ipcRenderer.invoke('knowledge:reject-card', cardId),
  knowledgeRestoreCardVersion: (params: { cardId: string; versionId: string }) =>
    ipcRenderer.invoke('knowledge:restore-card-version', params),
  // Provider Performance Profile — read-only diagnostics, plus a manual reset
  // that is the "recalibrate" affordance Phase 22 asks for. Deliberately no
  // "start calibration" call: calibration here is PASSIVE (production turns are
  // the samples), so there is nothing to start and nothing to bill.
  providerPerformanceGetDiagnostics: () => ipcRenderer.invoke('provider-performance:get-diagnostics'),
  providerPerformanceReset: (providerId?: string) => ipcRenderer.invoke('provider-performance:reset', providerId),
  // The one call in this feature that can bill the user. Both its flags default
  // OFF; with them off this issues no request and reports why.
  providerPerformanceCalibrate: () => ipcRenderer.invoke('provider-performance:calibrate'),
  knowledgeGetCardHistory: (cardId: string) => ipcRenderer.invoke('knowledge:get-card-history', cardId),
  onKnowledgeIndexProgress: (callback: (data: { fileId: string; status: string; startedAt?: number; finishedAt?: number; error?: string }) => void) => {
    const subscription = (_: any, data: any) => callback(data);
    ipcRenderer.on('knowledge-index-progress', subscription);
    return () => {
      ipcRenderer.removeListener('knowledge-index-progress', subscription);
    };
  },
  modesGetNoteSections: (modeId: string) => ipcRenderer.invoke('modes:get-note-sections', modeId),
  modesAddNoteSection: (modeId: string, title: string, description: string) =>
    ipcRenderer.invoke('modes:add-note-section', modeId, title, description),
  modesUpdateNoteSection: (id: string, updates: { title?: string; description?: string }) =>
    ipcRenderer.invoke('modes:update-note-section', id, updates),
  modesDeleteNoteSection: (id: string) => ipcRenderer.invoke('modes:delete-note-section', id),
  modesRemoveAllNoteSections: (modeId: string) =>
    ipcRenderer.invoke('modes:remove-all-note-sections', modeId),
  modesApplyNoteTemplate: (modeId: string, templateId: string) =>
    ipcRenderer.invoke('modes:apply-note-template', modeId, templateId),
  modesGetDefaultNoteSections: (modeId: string) => ipcRenderer.invoke('modes:get-default-note-sections', modeId),

  // Meeting interface theme — see ElectronAPI interface for rationale.
  setMeetingInterfaceTheme: (theme: string) => {
    ipcRenderer.send('interface-theme:set', theme);
  },
  onMeetingInterfaceThemeChanged: (callback: (theme: string) => void) => {
    const handler = (_evt: unknown, theme: string) => callback(theme);
    ipcRenderer.on('interface-theme:changed', handler);
    return () => {
      ipcRenderer.removeListener('interface-theme:changed', handler);
    };
  },
  setGenieAnimationEnabled: (enabled: boolean) => {
    ipcRenderer.send('genie-animation:set', enabled);
  },
  onGenieAnimationChanged: (callback: (enabled: boolean) => void) => {
    const handler = (_evt: unknown, enabled: boolean) => callback(enabled);
    ipcRenderer.on('genie-animation:changed', handler);
    return () => {
      ipcRenderer.removeListener('genie-animation:changed', handler);
    };
  },
  setKeepOverlaySizeEnabled: (enabled: boolean) => {
    ipcRenderer.send('keep-overlay-size:set', enabled);
  },
  onKeepOverlaySizeChanged: (callback: (enabled: boolean) => void) => {
    const handler = (_evt: unknown, enabled: boolean) => callback(enabled);
    ipcRenderer.on('keep-overlay-size:changed', handler);
    return () => {
      ipcRenderer.removeListener('keep-overlay-size:changed', handler);
    };
  },
  setOverlayTextSize: (size: number) => {
    ipcRenderer.send('overlay-text-size:set', size);
  },
  onOverlayTextSizeChanged: (callback: (size: number) => void) => {
    const handler = (_evt: unknown, size: number) => callback(size);
    ipcRenderer.on('overlay-text-size:changed', handler);
    return () => {
      ipcRenderer.removeListener('overlay-text-size:changed', handler);
    };
  },
  setOverlayButtonOrder: (order: string[]) => {
    ipcRenderer.send('overlay-buttons:set', order);
  },
  onOverlayButtonOrderChanged: (callback: (order: string[]) => void) => {
    const handler = (_evt: unknown, order: string[]) => callback(order);
    ipcRenderer.on('overlay-buttons:changed', handler);
    return () => {
      ipcRenderer.removeListener('overlay-buttons:changed', handler);
    };
  },
  setOverlayCustomButtons: (buttons: { id: string; name: string; prompt: string; instruction: string; screenshot: boolean }[]) => {
    ipcRenderer.send('overlay-custom-buttons:set', buttons);
  },
  onOverlayCustomButtonsChanged: (callback: (buttons: unknown) => void) => {
    const handler = (_evt: unknown, buttons: unknown) => callback(buttons);
    ipcRenderer.on('overlay-custom-buttons:changed', handler);
    return () => {
      ipcRenderer.removeListener('overlay-custom-buttons:changed', handler);
    };
  },

  // Cancel the in-flight chat stream. See ElectronAPI interface for rationale.
  cancelChatStream: () => {
    ipcRenderer.send('gemini-chat-stream-stop');
  },
  onDomContextReceived: (
    callback: (dom: string, meta?: DomCaptureMeta, envelope?: unknown) => void,
  ) => {
    // The desktop sends (dom, meta?, envelope?) — meta drives the "Page context"
    // chip, envelope (Smart Browser Context v2) carries the structured capture.
    // Forwarding the extra args is back-compatible: existing callers that only
    // declare (dom) or (dom, meta) simply ignore the trailing arg(s).
    const subscription = (_: any, dom: string, meta?: DomCaptureMeta, envelope?: unknown) =>
      callback(dom, meta, envelope);
    ipcRenderer.on('dom-context-received', subscription);
    return () => {
      ipcRenderer.removeListener('dom-context-received', subscription);
    };
  },
  // Cmd/Ctrl+Shift+Y page capture fell back to a screenshot — the notice says
  // why (extension not connected, site not granted, timeout, …) so the overlay
  // can show it instead of the fallback happening silently.
  // The ⌘/Ctrl+Y capture hotkey just started — an in-flight capture the next
  // "What should I say?" should briefly wait for (one-motion ⌘Y→Enter).
  onPageCaptureStarted: (callback: () => void) => {
    const subscription = () => callback();
    ipcRenderer.on(PAGE_CAPTURE_STARTED_CHANNEL, subscription);
    return () => {
      ipcRenderer.removeListener(PAGE_CAPTURE_STARTED_CHANNEL, subscription);
    };
  },
  onPageCaptureFallback: (callback: (notice: PageCaptureFallbackNotice) => void) => {
    const subscription = (_: unknown, notice: PageCaptureFallbackNotice) => callback(notice);
    ipcRenderer.on(PAGE_CAPTURE_FALLBACK_CHANNEL, subscription);
    return () => {
      ipcRenderer.removeListener(PAGE_CAPTURE_FALLBACK_CHANNEL, subscription);
    };
  },
} as ElectronAPI);

// Tell the main process this page has its bridge (preloadBridgeGuard.ts): a
// page that loads without it gets reloaded, which it cannot ask for itself.
try { ipcRenderer.send('natively:preload-ready'); } catch { /* the guard reloads us */ }

// Renderer-side console forwarding to main-process log file.
// When verbose logging is on, patch console.log/warn/error so that renderer
// output appears in ~/Documents/natively_debug.log alongside main-process logs.
(function patchRendererConsole() {
  let _verbose = false;

  const _origLog = console.log.bind(console);
  const _origWarn = console.warn.bind(console);
  const _origError = console.error.bind(console);

  function serialize(...args: any[]): string {
    return args
      .map((a) => {
        if (a instanceof Error) return a.stack || a.message;
        if (typeof a === 'object') {
          try {
            return JSON.stringify(a);
          } catch {
            return String(a);
          }
        }
        return String(a);
      })
      .join(' ');
  }

  console.log = (...args: any[]) => {
    _origLog(...args);
    if (_verbose) ipcRenderer.send('forward-log-to-file', 'log', serialize(...args));
  };
  console.warn = (...args: any[]) => {
    _origWarn(...args);
    if (_verbose) ipcRenderer.send('forward-log-to-file', 'warn', serialize(...args));
  };
  console.error = (...args: any[]) => {
    _origError(...args);
    if (_verbose) ipcRenderer.send('forward-log-to-file', 'error', serialize(...args));
  };

  // Sync verbose flag from main process at startup
  ipcRenderer
    .invoke('get-verbose-logging')
    .then((v: boolean) => {
      _verbose = v;
    })
    .catch(() => {});

  // Keep flag in sync when the user toggles verbose in settings
  ipcRenderer.on('verbose-logging-changed', (_event: any, enabled: boolean) => {
    _verbose = enabled;
  });
})();
