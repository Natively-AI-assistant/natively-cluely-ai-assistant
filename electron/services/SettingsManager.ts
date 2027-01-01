import { app } from 'electron';
import { tellSetupChanged } from '../utils/setupSignal';
import fs from 'fs';
import path from 'path';
import { throughLockSync } from './outputs/atomicFile';

export interface AppSettings {
    /** The Pro mode a Pro pack's provider rule switched off (2026-11-16): put
     *  back when the AI and speech-to-text are both on Natively API again.
     *  Cleared once used (ipcHandlers restorePackStandDown). */
    packProStandDownModeId?: string | null;
    /** What going without Pro switched off or the trial's end removed, until
     *  the overlay banner is closed or Pro is back (services/proStandDownNotice). */
    proStandDownNotice?: import('./proStandDownNotice').ProStandDownNotice | null;
    /** The Calendar account name whose full-name mentions in saved notes were carried
     *  to the first name (calendarNameMigration); set once per name. */
    calendarFirstNameMigratedFor?: string;
    /** Saved notes were cleaned of models' "empty" placeholders (GitHub #662,
     *  placeholderNotesMigration); set once. */
    placeholderNotesCleaned?: boolean;
    // Only boot-critical or non-encrypted settings should live here.
    // In the future, other non-secret data like 'language' or 'theme'
    // can be moved here from CredentialsManager to allow early boot access.
    isUndetectable?: boolean;
    // macOS only (issue #786): hide the Dock tile while keeping the menu-bar
    // icon and normal (detectable) behaviour. Unset = false. No effect on
    // Windows, which has no Dock.
    hideDockIcon?: boolean;
    // Windows/Linux, Undetectable mode only: what the launcher's X does.
    // Unset or true quits (the 2026-09-12 no-tray rule); false hides, while
    // Toggle Visibility can bring the launcher back (launcherCloseDecision.mjs).
    quitWhenClosingWithoutTray?: boolean;
    disguiseMode?: 'terminal' | 'settings' | 'activity' | 'none';
    verboseLogging?: boolean;
    // Windows only, default on (explicit false opts out). A WH_KEYBOARD_LL hook
    // swallows + self-dispatches the app's own global shortcuts even when stealth
    // typing is OFF, closing the residual leak where a dropped RegisterHotKey
    // registration lets a chord's modifier/completing key reach the foreground.
    stealthShortcutGuard?: boolean;
    // Issue #517: master switch for OS-wide shortcuts. false = only Toggle
    // Visibility stays global (so a hidden window can always come back); every
    // other bind works only while Natively is focused. Unset = true.
    globalShortcutsEnabled?: boolean;
    // Context Intelligence debug logging level (Developer settings). The env
    // var NATIVELY_CONTEXT_DEBUG overrides this — precedence is owned by
    // context-intelligence/debug/debug-config.ts, which reads this value
    // through the bound reader; this store only persists the UI choice.
    contextDebugLevel?: 'off' | 'standard' | 'verbose';
    // What contextDebugLevel was before verbose logging raised it to
    // 'verbose'. Persisted so the restore survives a restart — see
    // AppState.setVerboseLogging.
    contextDebugLevelBeforeVerbose?: 'off' | 'standard' | 'verbose';
    // Lets the user summon the overlay as a standalone AI chatbox (no audio
    // capture, no STT, no meeting record) via the toggle-visibility hotkey
    // while idle. Off by default — the hotkey's existing behavior is unchanged
    // until the user opts in from Settings > General.
    ambientChatEnabled?: boolean;
    /** Ambient AI Chat was turned off once for installs upgraded from an older
     *  build (turnAmbientChatOffOnce); set once, after which the user's own
     *  choice stands. */
    ambientChatResetOnUpgrade?: boolean;
    /** "Open Natively when you log in" default-on for fresh installs
     *  (utils/openAtLoginDefault.ts): 'pending' until written to the OS once,
     *  then 'done' and the user's own choice stands. */
    openAtLoginDefault?: 'pending' | 'done';
    // Automatic answers after the interviewer finishes a question. Off by
    // default: until the user opts in from Settings > General, an answer is
    // produced only by the What-to-Answer hotkey, exactly as before. The
    // trigger itself lives in AppState.scheduleAutoAnswer().
    autoAnswerEnabled?: boolean;
    /** The Auto Answer offer card waiting to show (autoAnswerOffer.ts): 'paid' after a key or licence, 'free' after choosing own keys. */
    autoAnswerOfferPending?: 'paid' | 'free' | null;
    /** Fingerprint of the last Natively API key the server accepted: any plan counts as paid for Auto Answer (autoAnswerOffer.ts). */
    /** Fingerprints of accepted Natively keys (autoAnswerOffer.ts); a single string before 2026-12-14. */
    autoAnswerAcceptedKeyFingerprint?: string | string[] | null;
    /** Auto Answer was switched on by the free trial, not by the user (autoAnswerTrialDefault.ts). */
    autoAnswerOnByTrial?: boolean;
    // Agreement to share the transcripts of meetings where Auto Answer runs, for
    // training the Auto Answer decider (autoAnswerAccess.ts; Evin 2026-11-13).
    // Free users need it to run Auto Answer; for Pro/trial it is an opt-in.
    // null/absent = not agreed. A version below TRAINING_CONSENT_VERSION does
    // not count, so a change of terms asks again.
    autoAnswerTrainingConsent?: { version: number; grantedAt: string } | null;
    // The user removed the Auto Answer model in Settings (2026-12-12): the
    // background install (autoAnswerModelAutoInstall.ts) never brings it back.
    // A Settings "Download" clears it.
    autoAnswerModelRemovedByUser?: boolean;
    // Meeting detection (2026-09-27): Natively reads which meeting the user is in
    // (the Companion extension's meeting tabs, later the meeting apps' windows and
    // microphone use) to link a session to its calendar event exactly and to
    // offer to start one. Local only. Unset = on.
    meetingDetectionEnabled?: boolean;
    // Start automatically (2026-10-15, Settings › Calendar under Detect
    // meetings): a detected call starts Natively after a 10 s countdown on the
    // "meeting detected" offer unless Not now is pressed. Unset = off.
    meetingAutoStartEnabled?: boolean;
    // Calendar reminder lead time in minutes (2026-10-15, Settings › Calendar):
    // 1, 2 or 5. Unset = 2, the reminder's time before it was configurable.
    calendarReminderMinutes?: number;
    // End meetings automatically when the call ends (2026-10-15,
    // services/meeting/MeetingEndDetector.ts): the call's app lets go of the
    // microphone, its browser tab closes, or nothing is said for
    // meetingInactivityStopMinutes (a notice comes a minute before). Unset = on.
    meetingAutoStopEnabled?: boolean;
    // Minutes of silence before the inactivity stop. No UI yet. Unset = 15.
    meetingInactivityStopMinutes?: number;
    // The catch-up after back-to-back meetings (2026-10-15,
    // services/assist/backToBack.ts): decisions and the user's action items
    // across meetings with short gaps, as one launcher card. Unset = on.
    assistCatchUpEnabled?: boolean;
    // The longest gap (minutes) between two meetings of one block. No UI. Unset = 15.
    assistCatchUpGapMinutes?: number;
    // Follow the meeting app's mute (2026-10-15, Settings › Audio): while the
    // user is muted in Zoom / Teams / Meet (read from the app, never changed),
    // the mic channel carries silence of the same length. Unset = on.
    followMeetingMute?: boolean;
    // Dictation (2026-10-15, Settings › Audio; services/dictation): its
    // shortcut (Keybinds › Dictate to Clipboard) records the mic and puts the
    // tidied text on the clipboard. The shortcut is registered only while on.
    // Unset = off.
    dictationEnabled?: boolean;
    // Snapshot shared screens (2026-10-15, Settings › Calendar): while someone
    // else shares a screen in a Zoom / Teams call, a picture every 10 s, kept
    // when it changed, described by the user's vision model for the notes.
    // Never while the user presents. Unset = off.
    screenShareSnapshots?: boolean;
    // The notes window (`?window=notes`, 2026-10-15): where it was and how big,
    // and whether it was open when last used, so a meeting starting reopens it
    // (without taking focus) for someone who keeps it open.
    notesWindowState?: { x: number; y: number; width: number; height: number; open: boolean; layout?: number };
    /** What a meeting opens: the overlay or the notepad (utils/meetingSurface.ts). */
    meetingSurface?: 'overlay' | 'notepad';
    /** The meeting surface the user had when the first-run guide started; put back when it ends. */
    guideSurfaceBefore?: 'overlay' | 'notepad' | null;
    // Direct Assist is the opt-in, single-provider answer path. It deliberately
    // bypasses meeting retrieval and the legacy answer-orchestration pipeline.
    // Keep the persisted default OFF during rollout; the operator kill switch
    // (NATIVELY_DIRECT_ASSIST_KILL_SWITCH) always wins over this preference.
    directAssistEnabled?: boolean;
    /**
     * Whether a failed Direct Assist provider may fall back to another
     * configured provider. Unlike directAssistEnabled the persisted default is
     * ON: it only ever converts a failure into an answer, and every switch is
     * announced in the UI, so it can never route silently.
     */
    actionButtonMode?: 'recap' | 'brainstorm';
    groqFastTextMode?: boolean;
    codexCliEnabled?: boolean;
    codexCliPath?: string;
    codexCliModel?: string;
    codexCliTimeoutMs?: number;
    codexCliSandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access';
    codexCliServiceTier?: 'default' | 'fast' | 'flex';
    // Valid values mirror CodexCliService.resolveCodexReasoningEffort — the union
    // is permissive (the per-model VALID set is enforced at runtime so e.g.
    // xhigh on gpt-5.3-codex is silently downgraded). 'none' means "don't pass
    // -c model_reasoning_effort at all" — distinct from omitting the setting.
    codexCliModelReasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh';
    // Hindsight long-term memory server (optional, user-provisioned sidecar — Cloud OR
    // local). baseUrl empty by default → feature off. Env (HINDSIGHT_BASE_URL) overrides
    // these for dev. apiKey only for Hindsight Cloud. autoStart/serverCommand reserved for
    // the deferred auto-spawn follow-up (auto-start-when-installed, like Ollama).
    hindsightBaseUrl?: string;
    hindsightApiKey?: string;
    hindsightAutoStart?: boolean;
    hindsightServerCommand?: string;
    hindsightLlmProvider?: string;
    // Explicit opt-out sentinel for "I do not want Hindsight at all". Distinct from
    // "hindsightBaseUrl is empty" — that condition means "user hasn't configured yet"
    // (synthetic default applies). `true` here means "user has actively disabled Hindsight"
    // and getHindsightConfig() must return null. Set via the `hindsight:disable` IPC; the
    // renderer offers a "Don't use Hindsight" link in the setup card.
    hindsightExplicitlyDisabled?: boolean;
    // Persisted override for the `hindsightMemory` intelligence flag (see
    // electron/intelligence/intelligenceFlags.ts). HindsightManager.start() flips this ON
    // when the user has a baseUrl configured + autoStart on, so the `memoryFlagOn()` gate
    // inside start() doesn't early-return on the flag's default-OFF registry value. The
    // flag's setting key in the registry is `hindsightMemoryEnabled` — keep them aligned.
    hindsightMemoryEnabled?: boolean;
    // True when the user has explicitly set the hindsightMemory flag to a non-default
    // value. Distinguishes "default OFF, user hasn't touched it" from "user explicitly
    // set OFF" — without this, the auto-flip on every Settings save would silently
    // re-enable a flag the user intentionally disabled. Written by `setIntelligenceFlag`
    // whenever value !== registry default. NAME MUST MATCH the runtime key: the registry
    // setting is `hindsightMemoryEnabled`, so the explicit sibling is
    // `<setting>Explicit` = `hindsightMemoryEnabledExplicit` (read by
    // HindsightManager.hindsightMemoryExplicitlyOff()).
    hindsightMemoryEnabledExplicit?: boolean;
    knowledgeMode?: boolean;
    phoneMirrorEnabled?: boolean;
    phoneMirrorExposeOnLan?: boolean;
    // Phone-only output (#878): while a phone is connected, answer triggers
    // (shortcuts, Auto Answer, phone buttons/chat) must not bring the desktop
    // overlay back on screen. Default false; Cmd/Ctrl+B and the phone's Show
    // still reveal it explicitly.
    phoneMirrorKeepDesktopHidden?: boolean;
    // External optional provider. Default false: do not spawn Ollama unless
    // the user selects an Ollama model or explicitly opts into auto-start.
    autoStartOllama?: boolean;
    // ── Smart Browser Context v2 ───────────────────────────────────────────
    // Manual browser capture is always available (no flag). These control the
    // AUTOMATIC behaviour. Defaults (read at the use sites): coding auto-detect
    // and auto-attach default ON (high-confidence coding only); the AI metadata
    // classifier is OFF (opt-in); job-desc/dev-docs auto-detect OFF. Sensitive
    // categories (email/chat/banking/auth) are ALWAYS blocked — there is no
    // setting to disable that floor.
    browserAutoDetectCoding?: boolean;        // default true
    browserAutoAttachCoding?: boolean;        // default true
    browserAskBeforeUnknown?: boolean;        // default true ("Hold back unsure pages")
    browserAiClassifierEnabled?: boolean;     // default false (opt-in)
    browserAutoDetectJobDescriptions?: boolean; // default false
    browserAutoDetectDeveloperDocs?: boolean; // default false
    // EXPERIMENTAL: when true, the auto-capture path attaches the FULL page
    // content (readable text) for ANY non-sensitive page — not just coding — and
    // lets the answer model pick what it needs. Default false. Sensitive pages
    // (email/chat/banking/auth) are STILL hard-blocked; this only relaxes the
    // coding-only / high-confidence-only gate, never the sensitive floor.
    browserExperimentalFullPageCapture?: boolean; // default false (experimental)
    localWhisperModel?: string;
    /** The user's dictionary: names and words the transcript should spell
     *  right (audio/userDictionary.ts). At most 100, cleaned on save. */
    userDictionary?: string[];
    // Per-channel model overrides for local Whisper. When
    // localWhisperPerChannelEnabled is true, the two LocalWhisperSTT instances
    // pick their own model (mic / system) instead of sharing localWhisperModel.
    // Use case: tiny model for the user's own voice (predictable, fast) + a
    // larger one for system audio (varied accents / jargon).
    localWhisperPerChannelEnabled?: boolean;
    localWhisperModelMic?: string;
    localWhisperModelSystem?: string;
    /** Cohere Transcribe only: microphone and system audio share one loaded
     *  copy of the model instead of one each (audio/whisper/cohere/
     *  sharedWorker.ts). About half the memory; while both channels speak at
     *  once the second transcript comes later. Unset: on for Nano, off for
     *  the 2B model. */
    localCohereSharedWorker?: boolean;
    /** Tell apart people sharing the microphone (a room): diarize the mic
     *  channel and split its voices at save (meeting/roomSpeakers.ts). Off by
     *  default; needs a provider with diarization (Deepgram). */
    roomSpeakersEnabled?: boolean;
    /** Follow the meeting app's microphone: capture from the device Zoom/Teams/
     *  the browser is using, when the user has not pinned one. Off by default;
     *  macOS 14+ only (the OS names the app's device there). */
    followMeetingAppMicDevice?: boolean;
    /** "About you" (Profile Intelligence › Cue Cards): a few lines in the user's
     *  own words (role, team, what they care about) that the meeting notes prompt
     *  reads, like Granola's bio. At most 600 characters; empty = not used. Pro or
     *  trial only (services/proAccess.ts); a free user's text is kept, not read. */
    userBio?: string;
    // Phase 6 — TelemetryService toggle. Defaults to true (local-only JSONL).
    // When false, no telemetry is written to disk and no sinks fire.
    telemetryEnabled?: boolean;
    // Phase 9 — privacy/retention controls. Foundation only. Encryption is
    // documented in docs/engineering/LOCAL_DB_ENCRYPTION_DESIGN.md.
    // 'forever' (default), '7d', '30d', or 'never' (do not store transcripts).
    meetingRetention?: 'forever' | '7d' | '30d' | 'never';
    /**
     * Embedding configuration, independent of the generation model.
     *
     * 'auto' (the default) keeps the existing priority chain, so an upgrading
     * user's active embedding SPACE is unchanged and nothing is re-indexed.
     * 'manual' pins an explicit provider/model.
     *
     * `dimensions` is the MEASURED width for the chosen model, never a guess —
     * see electron/rag/ollamaEmbeddingModels.ts. It is cached here so a probe is
     * not repeated on every launch.
     */
    embedding?: {
        mode?: 'auto' | 'manual';
        provider?: 'natively' | 'ollama' | 'custom' | 'openrouter' | 'voyage' | 'openai' | 'gemini' | 'local';
        model?: string;
        dimensions?: number;
        localModelId?: string;
    };
    /**
     * Reranker configuration, independent of BOTH the generation model and the
     * embedding model. Embedding retrieval finds the candidate set; reranking
     * decides the order of those candidates, and a user may reasonably want a
     * local embedder with a hosted reranker, or the reverse.
     *
     * Absent means provider 'local' — the bundled cross-encoder — so an
     * upgrading user's reranker cannot change because a new setting appeared. See electron/services/reranking/rerankerConfig.ts.
     *
     * The OpenRouter API key is NOT here: it lives in CredentialsManager, and it
     * is the SAME `openrouterApiKey` the embedding and generation paths use.
     * This file is plaintext on disk.
     */
    reranker?: {
        provider?: 'local' | 'natively' | 'openrouter' | 'jina' | 'voyage' | 'custom';
        /**
         * A catalogue id from rag/rerankerModelCatalog.ts, or absent for the
         * bundled model (ms-marco-MiniLM-L-6-v2 as of 2026-09-04 — see
         * BUILT_IN_RERANKER, and do not re-hardcode a name here). Only ONNX
         * entries are valid: a GGUF model is executed by its extension.
         */
        localModelId?: string;
        openrouterModel?: string;
        /** Model id for the Jina AI hosted reranker (jina-reranker-v3.5 and friends). */
        jinaModel?: string;
        voyageModel?: string;
        /**
         * Model id for the Natively-managed reranker. Absent means the one model
         * the API serves — unlike the BYOK providers there is nothing to choose,
         * so this exists only so a second managed model needs no migration.
         */
        nativelyModel?: string;
        candidateCount?: number;
        fallbackToLocal?: boolean;
        lastTest?: {
            at: string;
            model: string;
            latencyMs: number;
            ok: boolean;
            failure?: string;
        };
    };
    /**
     * A user-hosted OpenAI-compatible embedding endpoint — LM Studio
     * (http://localhost:1234/v1), llama.cpp's llama-server (:8080/v1), vLLM,
     * text-embeddings-inference, a LiteLLM proxy.
     *
     * The optional bearer token is NOT here: it lives in CredentialsManager,
     * because this file is plaintext on disk.
     */
    customEmbeddingEndpoint?: string;
    /**
     * A user-hosted OpenAI/Cohere-compatible reranking endpoint (LM Studio,
     * TEI, llama.cpp's llama-server, vLLM, Infinity, or local proxy).
     */
    customRerankerEndpoint?: string;
    customRerankerModel?: string;
    localEmbeddingModelId?: string;
    /**
     * The user chose "Keep MiniLM". Suppresses the lightweight-embedding
     * warning permanently — an unstoppable warning is worse than none, and this
     * one must not become something to click past.
     */
    embeddingLightweightAcknowledged?: boolean;
    providerDataScopes?: {
        transcript?: boolean;
        screenshots?: boolean;
        reference_files?: boolean;
        profile_history?: boolean;
        embeddings?: boolean;
        post_call_summary?: boolean;
        // Verified code execution: when false, the model's code is NOT sent to
        // the cloud (Piston) runner for languages we can't run locally. Default
        // allowed; only the cloud path consults this (local py/js never sends).
        code_execution?: boolean;
    };
    // Kill-switch for verified code execution (running model code against test
    // cases in a sandbox after the answer). Default ON; set false to disable at
    // runtime without a redeploy. Also overridable by env NATIVELY_CODE_VERIFY=off.
    codeVerificationEnabled?: boolean;
    // Screen-understanding routing — VISION-ONLY architecture (legacy OCR removed from runtime).
    //   vision_first   — Default. Send screenshot to the first available vision-capable provider; cascade through fallback chain on failure.
    //   vision_only    — Stricter: require vision-capable provider. No text-only provider fallback. No OCR fallback.
    //   private_vision — Local vision only (Ollama image-capable / Codex local / approved local custom). Never call cloud vision. Hard error if no local vision provider available.
    screenUnderstandingMode?: 'vision_first' | 'vision_only' | 'private_vision';
    /** Which screen the full-screenshot shortcut captures: 'overlay' (default),
     *  'cursor', or 'display:<id>' (electron/screenshotDisplay.ts). */
    screenshotDisplay?: string;
    /** Settings › Overlay › Answer length (llm/answerLength.ts). Absent = Smart.
     *  Shorter and Longer apply only with Pro or a trial. */
    answerLength?: 'shorter' | 'smart' | 'longer';
    // When true (default) and the active mode is a technical / coding interview, prefer
    // direct vision LLM over structured-extract-then-answer for lowest latency.
    technicalInterviewVisionFirst?: boolean;
    // Onboarding and gate flags for persistent settings backup
    seenStartup?: boolean;
    seenProfileOnboarding?: boolean;
    seenModesOnboarding?: boolean;
    permsShown?: boolean;
    // How often the permissions card was closed while a required permission was
    // still missing, and when last; it stops returning at launch after that
    // (src/lib/permissionsCardPolicy.mjs). Cleared once everything is granted.
    permissionsCard?: { dismissals: number; lastDismissedAt: number | null };
    // The first-run guide (src/lib/onboarding/firstRunGuide.mjs): which step a
    // new user is on, across the launcher, overlay, notes window and Settings.
    firstRunGuide?: import('../../src/lib/onboarding/firstRunGuide.mjs').GuideState;
    // The trialStartedAt of the free trial whose profile data the expiry wipe
    // already removed, so the wipe runs once per trial however many windows or
    // launches notice the expiry (ipcHandlers.ts settleExpiredTrial).
    trialExpiryWipedFor?: string;
    // The trial campaign (src/lib/trialCampaign.mjs) this install has already been
    // through. Written only after every reset step persisted, so a failed one retries.
    trialCampaignReset?: string;
    // Live SessionMemory rollout controls (release 2026-06-07c). Env vars take
    // precedence; these let the rollout be driven from settings without a redeploy.
    enableLiveSessionMemory?: boolean;
    liveSessionMemoryKillSwitch?: boolean;
    liveSessionMemoryRolloutPercent?: number;

    // ── Regional STT relay (Phase 7/8) ─────────────────────────────────────
    // Master switch. When false (DEFAULT), NativelyProSTT behaves byte-for-byte
    // identical to today: it never calls /v1/stt/session and connects directly
    // to the hardcoded Railway WS with the legacy auth frame.
    regionalSttRelayEnabled?: boolean;
    // Client-side rollout gate (0–100). enabled = regionalSttRelayEnabled &&
    // (hash(apiKey) % 100) < regionalSttRelayPercent. PRECEDENCE: if percent is 0
    // but regionalSttRelayEnabled is true, Enabled acts as an explicit override
    // (treated as 100%) — a developer flipping the master switch always gets the
    // relay regardless of the rollout dial. See isRegionalSttRelayEnabledForKey().
    regionalSttRelayPercent?: number;
    // Forced region hint passed to session-create as region_hint. null → let the
    // control plane decide (geo/latency).
    forceSttRelayRegion?: 'us' | 'asia' | null;
    // When false, do NOT append the Railway URL to the fallback chain (lets QA
    // test relays in isolation). DEFAULT true so production always has the net.
    sttRailwayFallbackEnabled?: boolean;
    // Client-side caps echoed into the session-create request. The server is
    // still authoritative (it re-clamps), these are advisory ceilings.
    sttMaxSampleRate?: number;
    sttMaxChannels?: number;
    sttAllowDualStream?: boolean;
    // ── Provider Performance Profile ─────────────────────────────────────
    // Persisted opt-ins for the intelligenceFlags entries of the same name.
    // The flag registry documents each one's default and precedence; these keys
    // exist so the Settings UI has somewhere to write, exactly as
    // `hindsightMemoryEnabled` does for the `hindsightMemory` flag.
    providerPerformanceProfileEnabled?: boolean;
    adaptiveStreamIdleEnabled?: boolean;
    adaptiveTtftEnabled?: boolean;
    providerPerformanceDiagnosticsEnabled?: boolean;
    // The two billable opt-ins. Default OFF in the flag registry; these exist so
    // a user who turns calibration on in Settings keeps it on across restarts.
    providerCalibrationEnabled?: boolean;
    capabilityProbeEnabled?: boolean;
    adaptiveConnectTimeoutEnabled?: boolean;
    adaptiveImageQualityEnabled?: boolean;
    /** The app version of the last launch (2026-12-17): app_updated is sent once
     *  at the first launch on a new version (telemetry/accountEvents.ts). */
    lastAppVersion?: string;
}

export const VALID_CONTEXT_DEBUG_LEVELS = ['off', 'standard', 'verbose'] as const;
export type ContextDebugLevelSetting = typeof VALID_CONTEXT_DEBUG_LEVELS[number];

export const VALID_SCREEN_UNDERSTANDING_MODES = ['vision_first', 'vision_only', 'private_vision'] as const;
export type ScreenUnderstandingMode = typeof VALID_SCREEN_UNDERSTANDING_MODES[number];

// LEGACY values kept ONLY for migration of existing settings.json files written by older builds.
// New code MUST NOT branch on these — they are normalized to a VALID_SCREEN_UNDERSTANDING_MODES value on load.
const LEGACY_SCREEN_MODE_MIGRATION: Record<string, ScreenUnderstandingMode> = {
    auto: 'vision_first',
    balanced: 'vision_first',
    best: 'vision_first',
    fast: 'vision_first',
    ocr_only: 'vision_first',
    private: 'private_vision',
};

/**
 * Stable FNV-1a 32-bit bucket in [0,99] for a string. Used by the client-side
 * STT relay rollout gate so the same key deterministically lands in the same
 * bucket. Mirrors the server's deterministic-rollout intent (docs/01 §8): the
 * exact hash function need not match the server's (the server gates by key-id,
 * the client by key string) — what matters is stability per key on THIS side so
 * a given install's relay decision doesn't flap.
 */
export function fnv1aBucket(input: string): number {
    let h = 0x811c9dc5; // FNV offset basis
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        // 32-bit FNV prime multiply via shifts (avoids float precision loss).
        h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h % 100;
}

export class SettingsManager {
    private static instance: SettingsManager;
    private settings: AppSettings = {};
    private settingsPath: string;
    /** settings.json did not exist when this launch loaded it. */
    private freshInstall = false;

    private constructor() {
        if (!app.isReady()) {
            throw new Error('[SettingsManager] Cannot initialize before app.whenReady()');
        }
        this.settingsPath = path.join(app.getPath('userData'), 'settings.json');
        this.loadSettings();
    }

    public static getInstance(): SettingsManager {
        // Instance anchored on globalThis: esbuild inlines this module into 53
        // dist bundles, and in any process that co-loads two of them (every
        // test/eval harness) a per-class instance means a settings write in one
        // bundle is invisible to reads in another — a flag flipped in the UI
        // never reaches the answering bundle. One process, one settings truth.
        const g = globalThis as unknown as Record<string, SettingsManager | undefined>;
        if (!g.__nativelySettingsManagerV1__) {
            g.__nativelySettingsManagerV1__ = SettingsManager.instance ?? new SettingsManager();
        }
        SettingsManager.instance = g.__nativelySettingsManagerV1__;
        return g.__nativelySettingsManagerV1__;
    }

    public get<K extends keyof AppSettings>(key: K): AppSettings[K] {
        if (this.settingsUnreadable) this.readAgain();
        return this.settings[key];
    }

    /** True when settings.json did not exist at load: a first launch. */
    public isFreshInstall(): boolean {
        return this.freshInstall;
    }

    /**
     * @returns true when the value was persisted; false when the store is
     * degraded and the write was refused. CR-04: callers that report success to
     * the renderer must check this — several used to report success while disk
     * was unchanged, so the setting silently reverted on restart.
     */
    public set<K extends keyof AppSettings>(key: K, value: AppSettings[K]): boolean {
        if (this.settingsUnreadable) this.readAgain();
        // R-15: when the store is degraded, saveSettings() refuses. Mutating
        // in-memory first left the process believing the write succeeded while
        // disk still held the old value — and roughly fifteen IPC handlers report
        // success to the renderer off this call. Refuse before mutating so memory
        // and disk cannot disagree.
        if (this.settingsUnreadable) {
            console.warn(`[SettingsManager] Refusing to set "${String(key)}": the settings store is degraded this session (see the quarantine warning at startup).`);
            return false;
        }
        const hadPreviousValue = Object.prototype.hasOwnProperty.call(this.settings, key);
        const previousValue = this.settings[key];
        this.settings[key] = value;
        if (this.saveSettings()) return true;

        // A write can fail even when the store loaded successfully (for example,
        // a locked Windows profile, antivirus holding the destination, or a full
        // disk). Keep the live process aligned with the last durable value so IPC
        // callers never broadcast a change that will disappear on restart.
        if (hadPreviousValue) {
            this.settings[key] = previousValue;
        } else {
            delete this.settings[key];
        }
        return false;
    }

    // Resolved screen-understanding mode with default and runtime validation.
    // Use this instead of get('screenUnderstandingMode') from callers so the default applies consistently.
    public getScreenUnderstandingMode(): ScreenUnderstandingMode {
        const stored = this.settings.screenUnderstandingMode;
        if (stored && (VALID_SCREEN_UNDERSTANDING_MODES as readonly string[]).includes(stored)) {
            return stored;
        }
        return 'vision_first';
    }

    /** Persisted UI choice only — env-var precedence lives in debug-config. */
    public getContextDebugLevel(): ContextDebugLevelSetting {
        const stored = this.settings.contextDebugLevel;
        if (stored && (VALID_CONTEXT_DEBUG_LEVELS as readonly string[]).includes(stored)) return stored;
        return 'off';
    }

    /**
     * CR-04: this used to mutate `this.settings` directly and then call
     * saveSettings(), which REFUSES when the store is degraded — so memory and
     * disk diverged, the IPC handler reported success, and the setting reverted
     * on restart. The R-15 guard lives in set(); go through it.
     * @returns false when the write was refused.
     */
    public setContextDebugLevel(level: ContextDebugLevelSetting): boolean {
        if (!(VALID_CONTEXT_DEBUG_LEVELS as readonly string[]).includes(level)) {
            throw new Error(`[SettingsManager] Invalid contextDebugLevel: ${level}`);
        }
        return this.set('contextDebugLevel', level);
    }

    /**
     * CR-04: same bypass as setContextDebugLevel. Worse here, because the IPC
     * handler also BROADCASTS screen-understanding-mode-changed to every window
     * — so the whole UI switched mode while disk still held the old value.
     * @returns false when the write was refused.
     */
    public setScreenUnderstandingMode(mode: ScreenUnderstandingMode): boolean {
        if (!(VALID_SCREEN_UNDERSTANDING_MODES as readonly string[]).includes(mode)) {
            throw new Error(`[SettingsManager] Invalid screenUnderstandingMode: ${mode}`);
        }
        return this.set('screenUnderstandingMode', mode);
    }

    public getTechnicalInterviewVisionFirst(): boolean {
        return this.settings.technicalInterviewVisionFirst !== false;
    }

    /**
     * Emergency operator stop for Direct Assist. This is intentionally a
     * hard-off switch: renderer settings can never override it. The value is
     * read on every call so a test harness or a managed launch environment can
     * establish the effective state before any request is dispatched.
     */
    public isDirectAssistKilledByOperator(): boolean {
        const raw = String(process.env.NATIVELY_DIRECT_ASSIST_KILL_SWITCH ?? '')
            .trim()
            .toLowerCase();
        return raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes';
    }

    /** Effective Direct Assist state. Persisted default is false. */
    public getDirectAssistEnabled(): boolean {
        if (this.isDirectAssistKilledByOperator()) return false;
        return this.settings.directAssistEnabled === true;
    }

    // ── Smart Browser Context v2 — resolved settings (single default source) ──
    // Manual capture is always on (not represented here). These resolve the
    // documented defaults so callers never repeat them. Sensitive blocking is a
    // hard floor in the policy engine and is intentionally NOT a setting.
    public getBrowserContextSettings(): {
        autoDetectCoding: boolean;
        autoAttachCoding: boolean;
        askBeforeUnknown: boolean;
        aiClassifierEnabled: boolean;
        autoDetectJobDescriptions: boolean;
        autoDetectDeveloperDocs: boolean;
        experimentalFullPageCapture: boolean;
    } {
        const s = this.settings;
        return {
            autoDetectCoding: s.browserAutoDetectCoding !== false, // default true
            autoAttachCoding: s.browserAutoAttachCoding !== false, // default true
            askBeforeUnknown: s.browserAskBeforeUnknown !== false, // default true
            aiClassifierEnabled: s.browserAiClassifierEnabled === true, // default false (opt-in)
            autoDetectJobDescriptions: s.browserAutoDetectJobDescriptions === true, // default false
            autoDetectDeveloperDocs: s.browserAutoDetectDeveloperDocs === true, // default false
            experimentalFullPageCapture: s.browserExperimentalFullPageCapture === true, // default false (experimental)
        };
    }

    // ── Regional STT relay (Phase 7/8) typed accessors ─────────────────────
    // These apply the documented defaults consistently so callers never have to
    // remember them. The class is the single source of truth for the relay flag
    // defaults; NativelyProSTT reads through these.

    public getRegionalSttRelayEnabled(): boolean {
        return this.settings.regionalSttRelayEnabled === true; // default false
    }

    public getRegionalSttRelayPercent(): number {
        const raw = this.settings.regionalSttRelayPercent;
        if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0; // default 0
        return Math.max(0, Math.min(100, Math.floor(raw)));
    }

    public getForceSttRelayRegion(): 'us' | 'asia' | null {
        const raw = this.settings.forceSttRelayRegion;
        return raw === 'us' || raw === 'asia' ? raw : null; // default null
    }

    public getSttRailwayFallbackEnabled(): boolean {
        return this.settings.sttRailwayFallbackEnabled !== false; // default true
    }

    public getSttMaxSampleRate(): number {
        const raw = this.settings.sttMaxSampleRate;
        return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 16000; // default 16000
    }

    public getSttMaxChannels(): number {
        const raw = this.settings.sttMaxChannels;
        return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1; // default 1
    }

    public getSttAllowDualStream(): boolean {
        return this.settings.sttAllowDualStream === true; // default false
    }

    /**
     * Deterministic client-side rollout gate for the regional STT relay.
     *
     * PRECEDENCE (documented):
     *   - Master OFF (regionalSttRelayEnabled !== true)  → always false.
     *   - Master ON + percent <= 0                       → true (override = 100%).
     *     Rationale: a developer/dogfooder who flips the master switch with no
     *     rollout dial set expects the relay ON, not silently gated to nothing.
     *   - Master ON + percent >= 100                     → true.
     *   - Master ON + 0 < percent < 100                  → (hash(key) % 100) < percent.
     *
     * The hash is a stable FNV-1a over the key string, so the same key always
     * lands in the same bucket; raising the percent only ever adds keys
     * (monotonic) — mirroring the server's rollout semantics (docs/01 §8).
     */
    public isRegionalSttRelayEnabledForKey(apiKey: string | undefined | null): boolean {
        if (!this.getRegionalSttRelayEnabled()) return false;
        const percent = this.getRegionalSttRelayPercent();
        if (percent <= 0) return true;   // Enabled-as-override
        if (percent >= 100) return true;
        const bucket = fnv1aBucket(apiKey ?? '');
        return bucket < percent;
    }

    private loadSettings(): void {
        try {
            this.freshInstall = !fs.existsSync(this.settingsPath);
            if (!this.freshInstall) {
                const data = throughLockSync(() => fs.readFileSync(this.settingsPath, 'utf8'));
                try {
                    const parsed = JSON.parse(data);
                    // Minimal validation to ensure it's an object before assigning
                    if (typeof parsed === 'object' && parsed !== null) {
                        this.settings = parsed;
                        this.migrateLegacySettings();
                        console.log('[SettingsManager] Settings loaded successfully', { keys: Object.keys(this.settings).length });
                    } else {
                        throw new Error('Settings JSON is not a valid object');
                    }
                } catch (parseError) {
                    // F-703: the file EXISTS but is unreadable. Continuing with
                    // `{}` is fine for reads, but the next set() used to
                    // serialize that empty object straight over settings.json —
                    // destroying every user setting (~60 keys incl. API/CLI
                    // paths, retention, provider scopes, onboarding state) on
                    // the first toggle after a corrupt read. CredentialsManager
                    // treats this exact situation as unacceptable and refuses
                    // writes for the session; mirror that here so a recoverable
                    // file is never overwritten with a partial one.
                    this.quarantineUnreadableSettings(parseError);
                }
                console.log('[SettingsManager] Settings loaded');
            }
        } catch (e) {
            // F-703: same reasoning as the parse failure above — a file we
            // could not READ must not be overwritten from an empty in-memory
            // object. (A genuinely absent file is handled by the existsSync
            // branch above and stays writable, so first-run is unaffected.)
            console.error('[SettingsManager] Failed to read settings file; continuing READ-ONLY for this session:', e);
            this.continueUnread();
        }
        this.turnAmbientChatOffOnce();
    }

    // Ambient AI Chat skips capture and STT for every meeting, and builds before
    // the overlay's "Ambient" chip showed nothing about it, so users who had
    // switched it on read it as broken transcription (#679, #696). Turn it off
    // once when this build first loads an older settings.json. The marker is set
    // in memory on every path, including a fresh install, so it is persisted by
    // the same write that turns the setting back on and the reset never repeats.
    private turnAmbientChatOffOnce(): void {
        if (this.settings.ambientChatResetOnUpgrade) return;
        this.settings.ambientChatResetOnUpgrade = true;
        if (this.settings.ambientChatEnabled === true) {
            console.warn('[SettingsManager] Turning Ambient AI Chat off once after the upgrade');
            this.set('ambientChatEnabled', false);
        }
    }

    // Normalize legacy screen-understanding mode values written by older builds.
    // Runs once on load; rewrites settings.json if any migration was applied.
    private migrateLegacySettings(): void {
        const raw = this.settings.screenUnderstandingMode as unknown as string | undefined;
        if (!raw) return;
        if ((VALID_SCREEN_UNDERSTANDING_MODES as readonly string[]).includes(raw)) return;
        const migrated = LEGACY_SCREEN_MODE_MIGRATION[raw];
        if (migrated) {
            console.warn(`[SettingsManager] Migrating legacy screenUnderstandingMode "${raw}" → "${migrated}" (OCR runtime path removed)`);
            this.set('screenUnderstandingMode', migrated);
        } else {
            console.warn(`[SettingsManager] Unknown legacy screenUnderstandingMode "${raw}" — defaulting to vision_first`);
            this.set('screenUnderstandingMode', 'vision_first');
        }
    }

    /**
     * F-703: set when settings.json exists but could not be read/parsed. While
     * true the in-memory object is a partial view, so persisting it would
     * destroy the user's real settings. Reads continue to work (callers get
     * defaults); writes are refused for the session, exactly as
     * CredentialsManager does for an unreadable keyring.
     */
    private settingsUnreadable = false;

    /** True when settings could not be loaded and writes are being refused. */
    public isDegraded(): boolean {
        return this.settingsUnreadable;
    }

    /**
     * Until the file can be read the app runs on defaults, but for one: the file
     * may say that usage statistics are off, so nothing is counted or sent.
     * (Never saved: every write is refused.)
     */
    private continueUnread(): void {
        this.settings = { telemetryEnabled: false };
        this.settingsUnreadable = true;
        this.readAgainAt = Date.now() + 1000;
    }

    private readAgainAt = 0;
    /**
     * A file held by a virus scanner or a backup for a moment at the start is
     * free soon after. Looked at once a second, because the defaults allow what
     * the user may have switched off: the meeting, the files and the résumé went
     * to the cloud for the whole session (2026-12-25).
     */
    private readAgain(): void {
        if (Date.now() < this.readAgainAt) return;
        this.readAgainAt = Date.now() + 1000;
        try {
            const parsed = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
            if (typeof parsed !== 'object' || parsed === null) return;
            this.settings = parsed;
            this.settingsUnreadable = false;
        } catch { return; }
        console.log('[SettingsManager] settings.json can be read again; the saved settings are in use');
        this.migrateLegacySettings();
        this.turnAmbientChatOffOnce();
    }

    /**
     * R-15: a file that cannot be PARSED will never parse — the content is
     * deterministic — so refusing writes for "this session" actually refused them
     * on every launch, forever, with no recovery path (isDegraded() had no
     * callers and nothing ever cleared the flag). A 0-byte, whitespace-only,
     * "null" or BOM-prefixed settings.json therefore bricked the settings store
     * permanently, and saveSettings' missing fsync is one of the ways such a file
     * gets created in the first place.
     *
     * F-703's underlying concern was still right: never overwrite a recoverable
     * file with an empty object. Quarantine satisfies both — the original bytes
     * are PRESERVED under a timestamped name for recovery, and the app continues
     * with defaults on a writable store so it self-heals on the next write.
     *
     * If the rename itself fails we fall back to F-703's read-only stance, which
     * is the correct conservative choice: we could not move the file, so we must
     * not overwrite it either.
     */
    private quarantineUnreadableSettings(cause: unknown): void {
        this.settings = {};
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const quarantinePath = `${this.settingsPath}.corrupt-${stamp}`;
        try {
            fs.renameSync(this.settingsPath, quarantinePath);
            this.settingsUnreadable = false;
            console.error(
                `[SettingsManager] settings.json could not be parsed and was moved to ${quarantinePath}. `
                + 'Continuing with defaults on a writable store; the original file is preserved for recovery. Cause:',
                cause,
            );
        } catch (renameErr) {
            this.continueUnread();
            console.error(
                '[SettingsManager] settings.json could not be parsed AND could not be quarantined; '
                + 'continuing READ-ONLY so the existing file is not overwritten. Parse cause:',
                cause, 'Quarantine error:', renameErr,
            );
        }
    }

    private saveSettings(): boolean {
        if (this.settingsUnreadable) {
            console.warn('[SettingsManager] Refusing to save: settings.json was unreadable and could not be quarantined, so writing would overwrite it with an incomplete set. Repair or remove the file, then restart.');
            return false;
        }
        const tmpPath = this.settingsPath + '.tmp';
        try {
            // R-15: write + fsync + rename. Without the fsync the rename could be
            // durable while the DATA was still in the page cache, so a power loss
            // left a 0-byte settings.json — which is exactly the input that used to
            // brick the store permanently. Only the FILE is synced: fsync on a
            // directory handle is not supported on Windows, so syncing the parent
            // would break the win32 path for a guarantee we do not need here.
            const fd = fs.openSync(tmpPath, 'w');
            try {
                fs.writeFileSync(fd, JSON.stringify(this.settings, null, 2));
                fs.fsyncSync(fd);
            } finally {
                fs.closeSync(fd);
            }
            throughLockSync(() => fs.renameSync(tmpPath, this.settingsPath));
            tellSetupChanged();
            return true;
        } catch (e) {
            console.error('[SettingsManager] Failed to save settings:', e);
            try {
                if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
            } catch {
                // Best-effort cleanup only; the original settings file remains
                // authoritative and the caller receives false either way.
            }
            return false;
        }
    }
}
