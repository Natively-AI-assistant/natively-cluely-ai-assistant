/**
 * CredentialsManager - Secure storage for API keys and service account paths
 * Uses Electron's safeStorage API for encryption at rest
 */

import { tellSetupChanged } from '../utils/setupSignal';
import { app, safeStorage } from 'electron';
import fs from 'fs';
import path from 'path';
import * as crypto from 'crypto';
import { deriveFallbackKey, encryptCredentialBlob, decryptCredentialBlob } from './credentialFallbackCrypto';
import { throughLockSync } from './outputs/atomicFile';
// Pure, dependency-free predicates — the single source of truth for "can this
// custom provider carry an image" and "does it stay on this machine". Imported
// rather than re-implemented: the duplicated `multimodal === true` test that
// used to live here is exactly how the two answers drifted apart.
import { customProviderSupportsVision, customProviderIsLocal } from '../llm/visionCapability';
import { readActiveCustomProvider } from '../llm/activeCustomProvider';
import type { OpencodeGoAccess, OpencodeModelMeta } from '../llm/opencode/types';
import { normalizeSttLanguageKey } from '../config/languages';
import { resolveSttModel, type SttModelProvider } from '../audio/sttModelCatalog';

const CREDENTIALS_PATH = path.join(app.getPath('userData'), 'credentials.enc');
// App-managed AES fallback, used ONLY when the OS keyring (safeStorage) is
// unavailable so keys still survive a restart. See credentialFallbackCrypto.ts for
// the (honest) security posture: obfuscation-grade, machine-bound, never plaintext.
const FALLBACK_PATH = path.join(app.getPath('userData'), 'credentials.fallback.enc');
// Per-install random salt for the fallback key derivation (32 raw bytes, 0600).
const SALT_PATH = path.join(app.getPath('userData'), 'credentials.salt');
// Counts CONSECUTIVE cold starts that found a keyring file and could not decrypt
// it. safeStorage.decryptString throws for transient reasons (a locked macOS
// keychain, a denied access prompt, a roaming DPAPI profile mid-sync) as well as
// permanent ones (issue #322: the item's ACL is bound to a signing context that
// no longer matches). One failure cannot tell them apart; repetition across
// distinct launches can. Below the threshold we stay quiet and keep waiting for a
// healthy launch; at it, we stop pretending recovery is coming and ask the user to
// re-enter. Deleted the moment a load or a re-key proves the keyring readable.
const DECRYPT_FAIL_PATH = path.join(app.getPath('userData'), 'credentials.decryptfail');
// Provenance of the two credential files: a sha256 of the exact bytes THIS
// install last wrote to each. It is the only way to tell a store we wrote from
// one we merely found — see the recovery re-key decision in loadCredentials().
const PROVENANCE_PATH = path.join(app.getPath('userData'), 'credentials.provenance.json');
/**
 * Plaintext of the KEY CANARY stored in provenance beside the credential hash.
 *
 * safeStorage can hand two different launches two different KEYS while reporting
 * isEncryptionAvailable() === true to both, so the app has no way to notice it is
 * holding the wrong key until a decrypt fails — and a path that writes before it
 * reads never finds out at all. Reproduced 2026-09-08 on macOS: a blob written
 * under an automated (Playwright-driven) launch could not be decrypted by a
 * normal `electron .` launch, and vice versa, with the Keychain item untouched.
 * Chromium's OSCrypt falls back to a well-known key when the Keychain item is not
 * reachable by the calling process; both keys are stable, so each launcher
 * happily reads its OWN writes and silently cannot read the other's.
 *
 * The canary makes that difference observable BEFORE anything is overwritten:
 * whoever writes the credential file also writes this string encrypted with the
 * key it used, and a later session that cannot decrypt it back is provably
 * holding a different key.
 */
const KEY_CANARY_PLAINTEXT = 'natively.safe-storage.key-canary.v1';
const sha256 = (bytes: Buffer): string => crypto.createHash('sha256').update(bytes).digest('hex');
const DECRYPT_FAIL_PERMANENT_THRESHOLD = 3;

export interface CustomProvider {
    id: string;
    name: string;
    curlCommand: string;
    /**
     * Whether this provider can accept screenshots. When undefined, vision
     * support is auto-detected from the cURL template (an `{{IMAGE_BASE64}}`
     * placeholder, or an OpenAI-compatible `messages` body). Set explicitly to
     * override the guess. See customProviderSupportsVision().
     */
    multimodal?: boolean;
    /** True if this provider's endpoint is loopback/local (skips cloud-scope gating). */
    localOnly?: boolean;
    /**
     * Dot/bracket path to the answer text in the response, e.g.
     * "choices[0].message.content". Collected by Settings > AI Providers and
     * shown on the provider card. Declared here because the field was already
     * being SAVED (save-custom-provider stores the UI payload verbatim) while
     * the type omitted it, which is how it stayed unread: the only consumer was
     * chatWithCurl, and the BUG-05 merge routes every UI-saved provider into
     * the customProvider lane instead. Optional — absent means "detect the
     * shape", which is what extractFromCommonFormats does.
     */
    responsePath?: string;
}

export interface CurlProvider {
    id: string;
    name: string;
    curlCommand: string;
    responsePath: string; // e.g. "choices[0].message.content"
}

/**
 * Providers that carry a per-provider default model. Every member must have a
 * matching `<provider>PreferredModel` field on StoredCredentials — the getter
 * and setter build the key by concatenation, so adding a name here without the
 * field would silently read and write `undefined`.
 */
export type PreferredModelProvider = 'gemini' | 'groq' | 'openai' | 'claude' | 'deepseek' | 'nvidia_nim' | 'openrouter' | 'fluxion' | 'agentrouter' | 'litellm' | 'ninerouter' | 'opencode';

export interface StoredCredentials {
    geminiApiKey?: string;
    groqApiKey?: string;
    openaiApiKey?: string;
    claudeApiKey?: string;
    deepseekApiKey?: string;
    nvidiaNimApiKey?: string;
    litellmApiKey?: string;
    litellmBaseURL?: string;
    /** Manual output ceiling for LiteLLM-proxied models. Unset → Auto (per-model via /model/info). */
    litellmMaxTokens?: number;
    /**
     * 9Router — a self-hosted fallback proxy. The BASE URL is the presence
     * gate everywhere, not the key: 9Router's REQUIRE_API_KEY defaults to
     * false, so a stock local install is legitimately keyless. The key is
     * still required by its POST routes on any instance that enables auth,
     * which is why both fields exist and only one gates.
     */
    ninerouterApiKey?: string;
    ninerouterBaseURL?: string;
    /** Manual output ceiling for 9Router-routed models. Unset → Auto (per-model via /v1/models). */
    ninerouterMaxTokens?: number;
    /**
     * Thinking level sent as `reasoning_effort`. 'auto' or unset sends nothing
     * and leaves the upstream's own choice. The level is honoured and monotonic
     * (none < low < medium < high), but the size of the win is model- and
     * prompt-dependent — on Gemini, 'auto' was itself the fastest measured.
     */
    ninerouterThinking?: string;
    /**
     * Per-model reasoning capability as the catalogue reported it, so the
     * settings dropdown adapts its options to the SELECTED model with no
     * network round-trip. Keyed by the instance's own wire id.
     */
    ninerouterModelMeta?: Record<string, { reasoning?: boolean; thinkingCanDisable?: boolean; thinkingFormat?: string }>;
    googleServiceAccountPath?: string;
    customProviders?: CustomProvider[];
    curlProviders?: CurlProvider[];
    defaultModel?: string;
    /** Model for cheap internal calls (Auto Answer judge, query rewrite, classification). */
    fastModel?: string;
    nativelyApiKey?: string;
    /**
     * A PACK key held beside a monthly/yearly key in nativelyApiKey (2026-11-17).
     * The server keeps packs and subscriptions on separate keys; the app holds
     * both and uses this one FIRST: from when it is held until the pack's own
     * time is over, or it runs out of something the plan still has
     * (nativelyPackInUseUntil; services/packs/nativelyPackFallback.ts). Never
     * set alone: a lone pack key lives in nativelyApiKey like any key.
     */
    nativelyPackApiKey?: string;
    /** ISO time until which the pack key is the one in use: the pack's use-by date, or a shorter hold when the server did not name it. */
    nativelyPackInUseUntil?: string;
    /**
     * The pack moved the AI / speech-to-text / Fast Response to Natively API
     * for this key (fingerprint) and what they were before
     * (services/packs/packNativelySwitch.ts, 2026-11-19).
     */
    nativelyPackSwitch?: NativelySwitchMemory;
    /**
     * Optional bearer token for a user-hosted OpenAI-compatible embedding
     * endpoint. Lives here rather than in settings.json because that file is
     * plaintext on disk; LM Studio and llama.cpp need no token at all, but a
     * LiteLLM/proxy deployment does.
     */
    customEmbeddingApiKey?: string;
    /** Optional bearer token for user-hosted custom reranker endpoint. */
    customRerankerApiKey?: string;
    /**
     * ONE OpenRouter key, THREE consumers: chat/vision generation, embeddings and
     * reranking. Deliberately not split — it is the same vendor and the same
     * credential, and a user who set it up for retrieval should find the chat
     * card already reading "Saved".
     *
     * The coupling is load-bearing in the other direction too: clearing this
     * from the AI Providers card DEACTIVATES any hosted retrieval built on it
     * (see setOpenrouterApiKey -> activateHostedRetrieval). That is why the
     * remove path reports `retrievalDeactivated` and the renderer confirms
     * first, the same shape NVIDIA NIM uses for `sttProviderCleared`.
     */
    openrouterApiKey?: string;
    /**
     * Fluxion AI gateway key. Unlike openrouterApiKey this backs CHAT ONLY —
     * Fluxion exposes no embeddings or rerank endpoint — so there is no
     * activateHostedRetrieval coupling and removing it cannot deactivate
     * retrieval.
     */
    fluxionApiKey?: string;
    /**
     * Which wire protocol to speak to Fluxion.
     *
     * Absent → 'openai', which is the only protocol measured to work on EVERY
     * group: a Claude-group key took /v1/chat/completions and /v1/messages
     * equally (2026-09-18), while a GLM-group key took /v1/chat/completions but
     * answered /v1/messages with a hard 403 "This group does not allow
     * /v1/messages dispatch" (2026-09-19).
     *
     * So the Anthropic endpoint is the RESTRICTED one and this setting is a
     * narrow escape hatch — not, as the docs imply, a per-group requirement.
     */
    fluxionProtocol?: 'openai' | 'anthropic';
    /**
     * AgentRouter gateway key. CHAT ONLY, like fluxionApiKey — AgentRouter has
     * no embeddings or rerank endpoint — so no activateHostedRetrieval
     * coupling. No protocol field either: AgentRouter's protocol is chosen per
     * MODEL (llm/agentRouter.ts agentRouterProtocolFor), not per key.
     */
    agentrouterApiKey?: string;
    /**
     * OpenCode Console inference key. ONE key fronts FOUR wire protocols
     * (Chat Completions, Responses, Anthropic Messages, Gemini generateContent)
     * and each model is served by exactly one of them, so the key alone is not
     * enough to dispatch: the per-model metadata below decides which adapter
     * runs.
     */
    opencodeApiKey?: string;
    /**
     * Per-model routing metadata, as `/inference/v1/models` reported it.
     *
     * Keyed by OpenCode's OWN wire id (`claude-sonnet-5-5`), never the routed
     * form (`opencode/claude-sonnet-5-5`): the adapters strip exactly one
     * prefix and look up the result, and storing both forms is how the two
     * would drift.
     *
     * Absent or empty means "no catalogue yet" — never "no models". The
     * presets in llm/opencode/catalog.ts keep the provider usable until the
     * first fetch lands.
     */
    opencodeModelMeta?: Record<string, OpencodeModelMeta>;
    /**
     * The subset of `opencodeModelMeta` whose catalogue entry carries an
     * image/* input modality. Persisted because VisionProviderRegistry has to
     * answer "can this model read an image?" synchronously, with no handle on
     * LLMHelper's in-memory copy.
     *
     * ABSENT OR EMPTY MEANS UNKNOWN, never "none" — a cold cache must not read
     * as "this provider has no vision models".
     */
    opencodeVisionModels?: string[];
    /**
     * Whether the saved OpenCode key has a Go subscription, as a real request
     * showed it ('yes' | 'no'); absent = not learned yet. Neither catalogue can
     * answer this, because the Go list is public. Cleared with a changed key.
     */
    opencodeGoAccess?: 'yes' | 'no';
    /**
     * The OpenCode model the user promoted to this provider's default, stored
     * prefixed (`opencode/<model>`) for the reason the LiteLLM field gives: it
     * must be the same id the picker, the allow-list and modelAvailable() all
     * compare against.
     */
    opencodePreferredModel?: string;
    jinaApiKey?: string;
    /** Voyage AI key, used for EMBEDDINGS (Voyage is embeddings-only here). */
    voyageApiKey?: string;
    // STT Provider settings
    sttProvider?: 'none' | 'google' | 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'qwen' | 'nvidia_nim' | 'natively' | 'local-whisper' | 'apple-speech';
    nvidiaNimSttModel?: string;
    /** Model per provider where the model is only a value on the app's own
        endpoint (sttModelCatalog.ts). Absent = the provider's default. */
    sttModels?: Partial<Record<SttModelProvider, string>>;
    groqSttApiKey?: string;
    groqSttModel?: string;
    openAiSttApiKey?: string;
    /** Custom OpenAI-compatible STT base URL (e.g. self-hosted Speaches).
     *  Empty / unset → use https://api.openai.com. */
    openAiSttBaseUrl?: string;
    deepgramApiKey?: string;
    elevenLabsApiKey?: string;
    azureApiKey?: string;
    azureRegion?: string;
    ibmWatsonApiKey?: string;
    ibmWatsonRegion?: string;
    sonioxApiKey?: string;
    qwenAsrApiKey?: string;
    sttLanguage?: string;
    aiResponseLanguage?: string;
    // Tavily Search
    tavilyApiKey?: string;
    // Dynamic Model Discovery – preferred models per provider
    geminiPreferredModel?: string;
    groqPreferredModel?: string;
    openaiPreferredModel?: string;
    claudePreferredModel?: string;
    deepseekPreferredModel?: string;
    nvidia_nimPreferredModel?: string;
    openrouterPreferredModel?: string;
    fluxionPreferredModel?: string;
    /** Stored PREFIXED (`agentrouter/<model>`), the form modelAvailable() classifies. */
    agentrouterPreferredModel?: string;
    /**
     * The LiteLLM model the user promoted to this provider's default, stored
     * PREFIXED (`litellm/<model>`) so it is the same id the picker, the
     * allow-list and modelAvailable() all compare against — an unprefixed name
     * here would make those surfaces disagree.
     *
     * Cleared whenever the proxy is removed or repointed: a default naming a
     * model on the old host is worse than none, because routing would fall back
     * to something that no longer exists.
     */
    litellmPreferredModel?: string;
    /**
     * The 9Router model the user promoted to this provider's default, stored
     * PREFIXED (`ninerouter/<model>`) for the reason the LiteLLM field above
     * gives: it must be the same id the picker, the allow-list and
     * modelAvailable() all compare against.
     *
     * Cleared whenever the instance is removed or repointed — a default naming
     * a model on the old host is worse than none, and 9Router instances differ
     * by which upstream accounts their owner has connected.
     */
    ninerouterPreferredModel?: string;
    /**
     * Provider ids the user switched off in Settings → AI Providers. A disabled
     * provider keeps its stored credential but contributes no models to the
     * picker and is never chosen as a routing fallback.
     */
    disabledProviders?: string[];
    /**
     * Per-provider allow-list of model ids that may appear in the picker, keyed
     * by provider id. Absent or EMPTY means "no filter" — every model that
     * provider offers stays selectable. There is deliberately no "none" value:
     * hiding a provider entirely is what `disabledProviders` is for, so no
     * sentinel model id ever reaches persisted state.
     *
     * EXCEPTION — OPT-IN providers (currently LiteLLM only): there an empty list
     * means NOTHING is selected. Those providers front an upstream's entire
     * catalogue (300+ models is normal for a gateway), so defaulting to "all"
     * floods the picker with models nobody chose. The selection is explicit, and
     * a full selection is stored as the full explicit id list — never folded back
     * to [], which would read as "none" and silently deselect everything.
     *
     * Still no sentinel: "none" is the natural empty list, not a magic id. The
     * rule lives in isModelAllowed() (src/utils/modelUtils.ts) and is mirrored by
     * modelAvailable() in ipcHandlers.ts.
     */
    cloudEnabledModels?: Record<string, string[]>;
    /**
     * Last-known model list discovered from the configured LiteLLM proxy.
     * Cached so the model picker can render without a network round-trip —
     * discovery is an explicit user action (`refresh-litellm-models`).
     */
    litellmModels?: string[];
    /**
     * Last-known model list discovered from the configured 9Router instance,
     * cached so the picker renders without a network round-trip. Stored
     * UNPREFIXED (9Router's own ids, `gemini/gemini-3.6-flash`), matching
     * litellmModels — the `ninerouter/` prefix is added at render time.
     */
    ninerouterModels?: string[];
    /**
     * The subset of `ninerouterModels` whose catalogue entry reports
     * `capabilities.vision`. Persisted because VisionProviderRegistry has to
     * answer "can this model read an image?" synchronously, with no handle on
     * LLMHelper's in-memory cache.
     *
     * ABSENT OR EMPTY MEANS UNKNOWN, never "none". A cold cache must not read
     * as "this instance has no vision models" — gating on absent data is what
     * told LiteLLM users with a working vision model that they had none.
     */
    ninerouterVisionModels?: string[];
    /**
     * Per-provider model catalog, as last discovered from that provider's API.
     * Persisted because the allow-list below references these ids: without it the
     * catalog dies on a settings-tab switch and the stored allow-list would point
     * at models the card can no longer render.
     */
    cloudFetchedModels?: Record<string, { id: string; label: string }[]>;
    /** When each provider's catalog was last fetched (epoch ms), for staleness. */
    cloudFetchedAt?: Record<string, number>;
    // Free trial state
    trialToken?: string;   // server-issued signed token (natively_trial_…)
    trialExpiresAt?: string;   // ISO timestamp — local copy for startup check
    trialStartedAt?: string;   // ISO timestamp
    trialClaimed?: boolean;  // set true on first claim, never cleared — hides start card permanently
    /**
     * Set once the trial is over by the server's word or by the trial clock
     * (services/trialClock.ts). Pro then stays off for this trial even when the
     * computer's clock is wound back below trialExpiresAt. Cleared by a new trial.
     */
    trialEndedAt?: string;
    /** The furthest time the trial clock reached (epoch ms); it never runs backwards. */
    trialClockMs?: number;
    /**
     * Companion-extension pairing token. LOOPBACK-SCOPED — only the extension uses
     * it, over 127.0.0.1, and it never travels the wire off-box. Persisted
     * (encrypted via safeStorage) so the extension pairs ONCE and survives
     * restarts; regenerated only on a deliberate "Rotate token". Kept SEPARATE from
     * the phone token: the phone token is exposed in a plaintext-HTTP LAN QR when
     * exposeOnLan is on, so sharing one secret would let a sniffed LAN token reach
     * the extension's /dom capture capability. See PhoneMirrorService + CONTRACT.md.
     *
     * (Field name retained for backward-compat with already-persisted credentials.)
     */
    phoneMirrorToken?: string;
    /**
     * ChatGPT Codex OAuth tokens. Persisted (encrypted via safeStorage) so the
     * user only signs in once per device. Written by CodexOAuthService on a
     * successful PKCE callback+exchange and on each refresh-token rotation;
     * cleared on signOut or on permanent refresh failure (invalid_grant).
     * Shape: { accessToken, refreshToken, idToken?, expiresAt, email?, accountId? }.
     */
    codexOAuthTokens?: {
        accessToken: string;
        refreshToken: string;
        idToken?: string;
        expiresAt: number;
        email?: string;
        accountId?: string;
        /**
         * Epoch ms of the last successful token exchange (initial login OR
         * refresh). Used by the 8-day proactive re-auth check: OpenAI may
         * silently invalidate refresh tokens that have been aging in storage
         * for too long, and the result is a sudden `invalid_grant` mid-use.
         * Tracking the last-exchange time lets us clear credentials and
         * prompt the user to re-auth BEFORE the user hits a broken call.
         * Mirrors open-sse `trackRefreshAt: true` + `maxRefreshAgeMs:
         * 691200000` (8 days) at codex.md:1167 / 1329.
         */
        lastRefreshAt?: number;
    };
    /** Google Antigravity OAuth bundle, persisted through the same encrypted store. */
    antigravityOAuthTokens?: {
        accessToken: string;
        refreshToken: string;
        expiresAt: number;
        projectId: string;
    };
}

/**
 * What the Natively switch remembers (services/packs/packNativelySwitch.ts
 * PackSwitchMemory): the key it ran for, by fingerprint, and the settings it
 * moved. Mirrored here so this file needs no import from there.
 */
type NativelySwitchMemory = {
    keyId: string;
    prev: {
        defaultModel?: string;
        sttProvider?: string;
        fastMode?: boolean;
        rerankerProvider?: string;
        embedding?: { mode?: string; provider?: string; model?: string; dimensions?: number };
    };
    pack?: boolean;
    ended?: boolean;
    /** Parts left for a used-up allowance, with the setting each had (packNativelySwitch.ts PackSwitchLeft). */
    left?: {
        ai?: string;
        stt?: string;
        reranker?: string;
        embedding?: { mode?: string; provider?: string; model?: string; dimensions?: number } | null;
    };
};

/**
 * setting_changed for the AI and speech routes (telemetry/settingsWindowsShortcuts.ts).
 * Loaded on first use; a load that fails changes nothing here.
 */
let routeTelemetryModule: typeof import('./telemetry/settingsWindowsShortcuts') | null | undefined;
function routeTelemetry(): typeof import('./telemetry/settingsWindowsShortcuts') | null {
    if (routeTelemetryModule !== undefined) return routeTelemetryModule;
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        routeTelemetryModule = require('./telemetry/settingsWindowsShortcuts');
    } catch {
        routeTelemetryModule = null;
    }
    return routeTelemetryModule ?? null;
}

export class CredentialsManager {
    private static instance: CredentialsManager;
    private credentials: StoredCredentials = {};
    /** Memoized AES-256 key for the app-managed fallback (derived once per process). */
    private fallbackKey?: Buffer;

    /**
     * Set when a keyring file EXISTS but would not decrypt/parse at load, so
     * `this.credentials` does not reflect what is on disk.
     *
     * This is the load→save half of the guard. Skipping the boot-time migrate-up
     * is not enough on its own: `saveCredentials()` writes the WHOLE credential
     * object, so the first ordinary write of a degraded session (a Codex OAuth
     * refresh, any settings write) would re-encrypt an empty-or-partial object
     * over the intact keyring file and destroy every stored key. The failure is
     * silent and unrecoverable when no fallback exists.
     *
     * decryptString throws for TRANSIENT reasons too — a locked macOS keychain,
     * a denied access prompt, a roaming DPAPI profile that has not synced — so
     * the right move is to preserve the file and let the next healthy launch
     * read it, not to overwrite it from a degraded in-memory view.
     *
     * Cleared by a launch that can read the store, or by an explicit user-initiated
     * re-entry once the failure has been classified permanent (see
     * `needsCredentialReentry`).
     */
    private keyringUnreadable = false;
    /**
     * True when the provenance canary proves this session's safeStorage key is
     * NOT the key that wrote the stored credential file. Distinct from
     * `keyringUnreadable`, which is only reached when a decrypt is actually
     * ATTEMPTED and fails — this latches even on a path that would have written
     * first, which is how a credential file gets replaced by a session that
     * could never have read it.
     */
    private keyIdentityMismatch = false;

    /**
     * True once DECRYPT_FAIL_PERMANENT_THRESHOLD distinct cold starts have each
     * found a keyring file they could not decrypt.
     *
     * This is the difference between "wait, it may come back" and "it is not
     * coming back". While false, writes stay refused so a transient failure
     * cannot destroy a recoverable store. Once true, the store is treated as
     * lost rather than pending: the UI can show a re-enter banner, and a
     * user-initiated save is ALLOWED through the degraded guard — refusing it
     * would leave the user with no way out at all, which is strictly worse than
     * overwriting a file that three launches have failed to read.
     */
    private reentryRequired = false;

    /**
     * R-10: set when a NEWER app-managed fallback won this load while a keyring file
     * that we never proved foreign also exists. mtime alone cannot separate (a) a
     * legitimate fallback save whose stale-keyring cleanup failed from (b) a
     * whole-profile restore dropping an OLD fallback beside CURRENT keyring
     * credentials — so the stores are AMBIGUOUS, not ordered.
     *
     * Under that ambiguity no save may destroy either store: writes go to the
     * fallback and leave credentials.enc byte-for-byte intact. Deliberately NOT
     * routed through keyringUnreadable — that refuses writes and tells the user to
     * restart, but a restart does not change mtimes, so the refusal would be
     * permanent and its advice false (the F-703 mistake).
     *
     * Provenance NARROWS this: when the fallback is provably ours and the keyring
     * provably is not, the fallback is authoritative rather than ambiguous, and
     * normal keyring writes may proceed.
     */
    private credentialStoresAmbiguous = false;

    /**
     * A keyring file exists, but the OS keyring was unavailable at load (macOS: a
     * denied keychain prompt, a locked keychain), so nothing read it. That used to
     * pass for "nothing stored", and the first save, often one nobody asked for
     * (Phone Mirror's token at launch), deleted the file with every key in it.
     *
     * Saves still work: they go to the fallback, also when the keyring comes back
     * during the session, and the keyring file stays. The next launch that can read
     * it finds the newer fallback beside it and runs from both (R-10 above).
     */
    private keyringNotRead = false;
    /** The above, and no fallback was read either: what is stored is not known this session. */
    private storedSetUnknown = false;

    /**
     * The keyring file (its hash) whose keys are all in `credentials`; null = none, or
     * not known. While the stores are ambiguous every save goes to the fallback and the
     * keyring file keeps what it had, so a key the user removed came back from it at
     * the next launch, each time, until the "two key sets" card was answered.
     */
    private keyringFileHeld: string | null = null;

    /** After scrubMemory() at quit: `credentials` is empty, and a save would store that. */
    private scrubbed = false;

    private constructor() {
        // Load on construction after app ready
    }

    public static getInstance(): CredentialsManager {
        // Instance anchored on globalThis (22 dist bundles carry a copy of this
        // class). The nasty direction is key DELETION: with per-bundle
        // instances, a revoked key kept being served from a stale copy's
        // decrypted snapshot until restart. One process, one credential truth.
        const g = globalThis as unknown as Record<string, CredentialsManager | undefined>;
        if (!g.__nativelyCredentialsManagerV1__) {
            g.__nativelyCredentialsManagerV1__ = CredentialsManager.instance ?? new CredentialsManager();
        }
        CredentialsManager.instance = g.__nativelyCredentialsManagerV1__;
        return g.__nativelyCredentialsManagerV1__;
    }

    /**
     * Initialize - load credentials from disk
     * Must be called after app.whenReady()
     */
    public init(): void {
        this.loadCredentials();
        // The routes as loaded: the baseline, never sent (loading is not a change).
        routeTelemetry()?.primeRoutes(this.routeFields());
        console.log('[CredentialsManager] Initialized');
        // One-shot diagnostic so we can confirm, from real telemetry, WHICH
        // population hits the "key not persisted" path: the expected Linux-
        // without-keyring case vs a signing/keyring regression on packaged
        // macOS/Windows. Metadata only — never key contents.
        this.emitStorageStatusDiagnostic('startup');
    }

    /**
     * True when a credential store EXISTS on disk but this session could not read
     * it, so `this.credentials` does not reflect what is stored.
     *
     * Call this before any startup self-heal that PERSISTS a single field —
     * main.ts's GOOGLE_APPLICATION_CREDENTIALS write, PhoneMirror's ext-token
     * mint. Those write one key into an otherwise-empty credential set, which is
     * non-empty and so sails past saveCredentials()'s own guard, replacing the
     * recoverable store with a one-field object. The guard has to live at the
     * call site because only the call site knows the write is opportunistic
     * rather than user-intended.
     */
    public wasExistingStoreUnreadable(): boolean {
        return this.keyringUnreadable || this.storedSetUnknown || this.keyMismatchWouldDestroy();
    }

    /**
     * True when keys may be stored that this session does not have, so that a missing
     * licence, key or trial says nothing about Pro. Beyond the above: the keychain was
     * denied at a second launch in a row, and what a setting saved in the first left in
     * the fallback is all that was read.
     */
    public mayLackStoredKeys(): boolean {
        return this.wasExistingStoreUnreadable() || (this.keyringNotRead && !this.keyringFileHeld);
    }

    /**
     * True when the store has failed to decrypt on DECRYPT_FAIL_PERMANENT_THRESHOLD
     * separate cold starts and should be treated as lost rather than pending.
     *
     * Surfaces the "re-enter your keys" banner. While this is false a degraded
     * session refuses writes to protect a store that may still come back; once it
     * is true, a user-initiated save is allowed through so there is a way out.
     */
    public needsCredentialReentry(): boolean {
        return this.reentryRequired;
    }

    // =========================================================================
    // R-10 resolution flow (§19.1) — the user-facing exit from the ambiguous
    // two-store state. While `credentialStoresAmbiguous` is set, the session
    // runs from the union (fallback wins) and never writes to the keyring; the
    // three methods below let the UI show what each store holds and apply the
    // user's choice, ending the ambiguity deliberately instead of never.
    // =========================================================================

    /** Key name + last four characters — enough to recognise a key, never enough to use it. */
    private static describeCredentialSet(set: StoredCredentials): { name: string; last4: string }[] {
        return Object.entries(set)
            .filter(([, v]) => typeof v === 'string' && (v as string).trim().length > 0)
            // last4 of a short value IS the value. Mask anything ≤8 chars outright —
            // real provider keys are far longer, so this only hides values whose
            // disclosure would be total.
            .map(([name, v]) => ({ name, last4: (v as string).trim().length > 8 ? (v as string).slice(-4) : '····' }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    /** Read one store from disk WITHOUT touching this.credentials. Returns null if absent/unreadable. */
    private readStoreForResolution(which: 'keyring' | 'fallback'): StoredCredentials | null {
        try {
            const raw = which === 'keyring'
                ? safeStorage.decryptString(throughLockSync(() => fs.readFileSync(CREDENTIALS_PATH)))
                : decryptCredentialBlob(throughLockSync(() => fs.readFileSync(FALLBACK_PATH)), this.getFallbackKey());
            const parsed = JSON.parse(raw);
            return (typeof parsed === 'object' && parsed !== null) ? parsed : null;
        } catch {
            return null;
        }
    }

    /**
     * What the resolution UI shows. `null` when there is nothing to resolve, so
     * the renderer can poll this cheaply and render nothing in the normal case.
     * Values are NEVER returned — names and last-4 only, and nothing is logged.
     */
    public getAmbiguousStoreSummary(): {
        keyring: { keys: { name: string; last4: string }[]; mtimeIso: string | null };
        fallback: { keys: { name: string; last4: string }[]; mtimeIso: string | null };
    } | null {
        if (!this.credentialStoresAmbiguous) return null;
        const mtime = (p: string): string | null => {
            try { return new Date(fs.statSync(p).mtimeMs).toISOString(); } catch { return null; }
        };
        return {
            keyring: {
                keys: CredentialsManager.describeCredentialSet(this.readStoreForResolution('keyring') ?? {}),
                mtimeIso: mtime(CREDENTIALS_PATH),
            },
            fallback: {
                keys: CredentialsManager.describeCredentialSet(this.readStoreForResolution('fallback') ?? {}),
                mtimeIso: mtime(FALLBACK_PATH),
            },
        };
    }

    /**
     * Apply the user's choice and end the ambiguous state.
     *
     * 'keyring'  — the OS-keyring set wins.
     * 'fallback' — the app-managed backup set wins.
     * 'merge'    — union, fallback winning on conflict (today's implicit default,
     *              made an explicit choice per the §19.1 spec).
     *
     * Destroys NOTHING: both files are snapshotted to *.superseded-<ts> BEFORE
     * anything else happens, so even a wrong choice is recoverable by hand. Only
     * then is the flag cleared and the winner persisted through the normal
     * keyring path (which also re-emits the storage diagnostic so telemetry
     * stops counting this install as fallback-mode).
     */
    public resolveAmbiguousStores(choice: 'keyring' | 'fallback' | 'merge'): { ok: boolean; error?: string } {
        if (!this.credentialStoresAmbiguous) {
            return { ok: false, error: 'not_ambiguous' };
        }
        if (choice !== 'keyring' && choice !== 'fallback' && choice !== 'merge') {
            return { ok: false, error: 'invalid_choice' };
        }
        // Degraded guard (CredentialDegradedStoreGuard pins that every caller of
        // saveCredentials() checks this). The two flags are mutually exclusive by
        // construction today — the ambiguous path SKIPS the keyring read, and
        // blocker-1b clears the ambiguity when it latches keyringUnreadable — but
        // if a future path ever set both, resolving here would mutate memory and
        // then have the save refused: exactly the divergence the guard forbids.
        if (this.keyringUnreadable) {
            return { ok: false, error: 'store_degraded' };
        }
        const keyringSet = this.readStoreForResolution('keyring');
        const fallbackSet = this.readStoreForResolution('fallback');
        if (choice === 'keyring' && !keyringSet) return { ok: false, error: 'keyring_unreadable' };
        if (choice === 'fallback' && !fallbackSet) return { ok: false, error: 'fallback_unreadable' };
        // Adversarial review 2026-08-19: 'merge' had NO readability guard, so a
        // keychain locked (or a keyring file corrupted) between load and resolve
        // made keyringSet null and the "union" silently degenerated to
        // fallback-only — persisted over the keyring, dropping keyring-only keys
        // from the live session while reporting ok and a UI that says "keep
        // both". Fall back to the in-memory set: while ambiguous it holds the
        // LOAD-TIME union (keyring ∪ fallback), so keyring-only keys survive a
        // resolve-time read failure. Session edits are already in fallbackSet,
        // which wins the spread.
        const mergeKeyringBase: StoredCredentials = keyringSet ?? { ...this.credentials };

        // 1) Snapshot BOTH stores first. copyFileSync, not rename: the ordering
        //    can then never leave a window with zero on-disk copies, and the
        //    normal save path below cleans up the originals it owns.
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        try {
            if (fs.existsSync(CREDENTIALS_PATH)) fs.copyFileSync(CREDENTIALS_PATH, `${CREDENTIALS_PATH}.superseded-${stamp}`);
            if (fs.existsSync(FALLBACK_PATH)) fs.copyFileSync(FALLBACK_PATH, `${FALLBACK_PATH}.superseded-${stamp}`);
        } catch (snapErr) {
            // No snapshot → no resolution. Refusing is the conservative branch:
            // the session simply stays in the (safe, non-destructive) union mode.
            console.error('[CredentialsManager] Could not snapshot the credential stores; leaving the ambiguous state unresolved:', (snapErr as Error)?.message ?? String(snapErr));
            return { ok: false, error: 'snapshot_failed' };
        }

        // 2) Pick the winner and end the ambiguity. Keep the prior state so a
        //    failed persist can ROLL BACK — without this, a persist_failed left
        //    the flag cleared and memory swapped while disk stayed ambiguous:
        //    the card vanished on remount, the save detour ended, and the next
        //    incidental save applied the choice without confirmation, while the
        //    UI had just said "Nothing was changed".
        const priorCredentials = this.credentials;
        this.credentials =
            choice === 'keyring' ? (keyringSet as StoredCredentials)
            : choice === 'fallback' ? (fallbackSet as StoredCredentials)
            : { ...mergeKeyringBase, ...(fallbackSet ?? {}) };
        this.credentialStoresAmbiguous = false;

        // 3) Persist through the normal path (keyring branch now reachable again;
        //    it also removes the now-redundant live fallback file).
        const persisted = this.saveCredentials();
        if (!persisted) {
            this.credentials = priorCredentials;
            this.credentialStoresAmbiguous = true;
            console.warn(`[CredentialsManager] Resolving the ambiguous stores by "${choice}" could not be persisted; `
                + 'rolled the session back to the ambiguous union. Nothing on disk changed except the two snapshots.');
            return { ok: false, error: 'persist_failed' };
        }
        console.warn(`[CredentialsManager] Ambiguous credential stores resolved by user choice "${choice}". `
            + `Both prior stores are preserved as *.superseded-${stamp}.`);
        this.emitStorageStatusDiagnostic('startup');
        return { ok: true };
    }

    /**
     * Provenance — "did THIS install write that file?"
     *
     * Recorded as a sha256 of the exact bytes written, per file, at write time.
     * It is the discriminator the recovery re-key needs: an unreadable keyring
     * we wrote ourselves is most likely a TRANSIENT decrypt failure (locked
     * keychain, denied prompt) and must be preserved, while an unreadable
     * keyring we never wrote is foreign — a leftover from another signing
     * context or a restored backup — and re-keying over it loses nothing.
     *
     * Absent or unreadable provenance always reads as "unknown", never as
     * "foreign", so a legacy install that predates this file is treated
     * conservatively rather than having its store rewritten.
     */
    private readProvenance(): Record<string, string> {
        try {
            const parsed = JSON.parse(fs.readFileSync(PROVENANCE_PATH, 'utf8'));
            return (parsed && typeof parsed === 'object') ? parsed : {};
        } catch {
            return {};
        }
    }

    private writeProvenance(next: Record<string, string>): void {
        try {
            fs.writeFileSync(PROVENANCE_PATH, JSON.stringify(next), { mode: 0o600 });
        } catch {
            // Best-effort. Losing provenance degrades to "unknown", which is the
            // conservative branch — never the destructive one.
        }
    }

    /** Record that we just wrote `bytes` to `key` ('enc' | 'fallback'). */
    private stampProvenance(key: 'enc' | 'fallback', bytes: Buffer): void {
        const next = this.readProvenance();
        next[key] = sha256(bytes);
        this.writeProvenance(next);
    }

    /**
     * Record that the fallback just written came from a set that held all of the keyring
     * file beside it: what it lacks was removed on purpose. Names this one pair of files,
     * so a file restored or replaced later is united with the other as before.
     */
    private stampUnion(blob: Buffer): void {
        const next = this.readProvenance();
        if (this.keyringFileHeld) next.union = `${this.keyringFileHeld}:${sha256(blob)}`;
        else if ('union' in next) delete next.union;
        else return;
        this.writeProvenance(next);
    }

    /** The keyring file's hash when `blob` already holds all of it, else null. */
    private keyringHeldBy(blob: Buffer): string | null {
        try {
            const keyring = sha256(throughLockSync(() => fs.readFileSync(CREDENTIALS_PATH)));
            return this.readProvenance().union === `${keyring}:${sha256(blob)}` ? keyring : null;
        } catch {
            return null;
        }
    }

    /** Stamp the canary with the key THIS session holds. Always paired with an
     *  'enc' stamp, so the record can never describe a different write. */
    private stampKeyCanary(): void {
        try {
            const next = this.readProvenance();
            next.keyCanary = safeStorage.encryptString(KEY_CANARY_PLAINTEXT).toString('base64');
            this.writeProvenance(next);
        } catch {
            // Best-effort, exactly like the hash stamp: a missing canary reads as
            // UNKNOWN below, which is the conservative branch, never the
            // destructive one.
        }
    }

    /**
     * Is this session's safeStorage key the one that wrote the stored file?
     *
     *   'same'      — the canary decrypts to its known plaintext.
     *   'different' — a canary exists and does NOT come back. Provable mismatch.
     *   'unknown'   — no canary (a store written before this existed), or
     *                 safeStorage is unavailable so the question is meaningless.
     *
     * 'unknown' must never be treated as 'different': a legacy store predates the
     * canary through no fault of its own, and blocking those users from saving
     * would be a worse bug than the one this prevents.
     */
    private probeKeyIdentity(): 'same' | 'different' | 'unknown' {
        let canary: string | undefined;
        try {
            if (!safeStorage.isEncryptionAvailable()) return 'unknown';
            canary = this.readProvenance().keyCanary;
        } catch {
            return 'unknown';
        }
        if (typeof canary !== 'string' || !canary) return 'unknown';
        try {
            return safeStorage.decryptString(Buffer.from(canary, 'base64')) === KEY_CANARY_PLAINTEXT
                ? 'same'
                : 'different';
        } catch {
            // A canary that will not decrypt is the whole point: this session holds
            // a different key. It is NOT 'unknown' — something did write one.
            return 'different';
        }
    }

    private clearProvenance(key: 'enc' | 'fallback'): void {
        const next = this.readProvenance();
        if (key in next) {
            delete next[key];
            this.writeProvenance(next);
        }
    }

    /** true only when the file exists AND its bytes match what we recorded. */
    private fileIsOurs(key: 'enc' | 'fallback', filePath: string): boolean {
        const recorded = this.readProvenance()[key];
        if (!recorded) return false;
        try {
            return sha256(fs.readFileSync(filePath)) === recorded;
        } catch {
            return false;
        }
    }

    /** Consecutive cold starts that could not decrypt the keyring file. */
    private readDecryptFailCount(): number {
        try {
            const raw = fs.readFileSync(DECRYPT_FAIL_PATH, 'utf8');
            const n = Number.parseInt(String(raw).trim(), 10);
            return Number.isFinite(n) && n > 0 ? n : 0;
        } catch {
            return 0;
        }
    }

    /** Record one more failed cold start and return the new total. */
    private bumpDecryptFailCount(): number {
        const next = this.readDecryptFailCount() + 1;
        try {
            fs.writeFileSync(DECRYPT_FAIL_PATH, String(next), { mode: 0o600 });
        } catch {
            // Best-effort. An unwritable sidecar only means the failure is never
            // classified permanent, which leaves the pre-existing (safe) behaviour
            // of refusing writes — never the unsafe direction.
        }
        return next;
    }

    /** The keyring proved readable (load or re-key) — drop the failure history. */
    private clearDecryptFailCount(): void {
        try {
            if (fs.existsSync(DECRYPT_FAIL_PATH)) fs.unlinkSync(DECRYPT_FAIL_PATH);
        } catch { /* best-effort */ }
        this.reentryRequired = false;
    }

    /**
     * Emit a privacy-safe snapshot of OS secure-storage availability via the
     * shared TelemetryService. Carries ONLY booleans/enums/platform — never any
     * key material. Called once at startup and again when an STT key save fails
     * to persist (so the failure can be correlated with the environment).
     *
     * Fields:
     *  - available:   safeStorage.isEncryptionAvailable() — false ⇒ keys won't survive restart
     *  - platform:    process.platform (darwin/win32/linux)
     *  - backend:     (linux only) safeStorage.getSelectedStorageBackend() — the
     *                 key signal: 'basic_text' ⇒ no keyring (expected failure),
     *                 'gnome_libsecret'/'kwallet*' ⇒ keyring present
     *  - packaged:    app.isPackaged — distinguishes the unsigned/dev-build hypothesis
     *
     * Never throws and never blocks; a telemetry/env edge can at worst drop the
     * event. Respects the telemetry consent gate (the service no-ops when the
     * user disabled telemetry).
     */
    public emitStorageStatusDiagnostic(phase: 'startup' | 'stt_save_failed'): void {
        try {
            let available = false;
            try { available = safeStorage.isEncryptionAvailable(); } catch { available = false; }

            const properties: Record<string, unknown> = {
                phase,
                available,
                platform: process.platform,
                packaged: (() => { try { return app.isPackaged === true; } catch { return false; } })(),
                // Which persistence path keys actually take: the OS keyring, or the
                // app-managed AES fallback. Lets us size the keyring-less population and
                // judge whether signing/keyring follow-up is warranted. Never key material.
                // R-10: `available` alone MISREPORTS the path when both stores exist and
                // neither can be proven newer. isEncryptionAvailable() is true there, so
                // this reported mode:'keyring', usedFallback:false while every write went
                // to the app-managed fallback — the affected population counted as zero.
                mode: this.credentialStoresAmbiguous ? 'fallback' : (available ? 'keyring' : 'fallback'),
                usedFallback: !available || this.credentialStoresAmbiguous,
                storesAmbiguous: this.credentialStoresAmbiguous,
                // The gap this event had. It reported available:true, mode:'keyring'
                // on every startup of an outage where safeStorage handed the session
                // the WRONG key — true and useless. `available` says a key exists;
                // this says whether it is the RIGHT one.
                keyIdentity: this.probeKeyIdentity(),
                keyIdentityMismatch: this.keyIdentityMismatch,
                keyringUnreadable: this.keyringUnreadable,
            };

            // Linux is the only platform where the backend enum is meaningful and
            // available — it tells basic_text (no keyring) from gnome_libsecret/kwallet.
            if (process.platform === 'linux') {
                try {
                    const getBackend = (safeStorage as unknown as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend;
                    if (typeof getBackend === 'function') {
                        properties.backend = getBackend.call(safeStorage);
                    }
                } catch { /* backend probe unavailable — leave it off */ }
            }

            const { telemetryService } = require('./telemetry/TelemetryService');
            telemetryService.record('credential_storage_status', properties);
        } catch {
            // Diagnostics must never break credential loading or key saves.
        }
    }

    // =========================================================================
    // Getters
    // =========================================================================

    /**
     * The stored key, falling back to the SAME environment variable
     * ProcessingHelper already builds LLMHelper from.
     *
     * TWO SUBSYSTEMS, TWO KEY SOURCES — verified live, on a real profile.
     * ProcessingHelper reads `process.env.GEMINI_API_KEY` (and siblings) at
     * construction; this class read the encrypted store and NOTHING else. On any
     * machine whose keys arrive through the environment rather than Settings —
     * every developer with a .env, which injects them at boot — the answering
     * path had working providers while VisionProviderRegistry, which builds its
     * chain from these getters, reported `no_vision_provider` with all twelve
     * rungs `skipped(not_configured)`.
     *
     * The user-visible effect was silent and specific: a screenshot turn still
     * answered correctly, because the raw image bytes reach the answering model
     * on a separate path, so nothing looked wrong. But ScreenUnderstandingService
     * produced nothing, so no screen text was ever recorded, and every follow-up
     * about that screenshot failed.
     *
     * The STORE STILL WINS. This is a fallback for a key that is otherwise
     * absent, not an override: a key entered in Settings is never shadowed by a
     * stale shell variable.
     */
    private storedOrEnv(stored: string | undefined, envKey: string): string | undefined {
        const value = (stored ?? '').trim();
        if (value) return value;
        // DEVELOPMENT ONLY. The fallback exists because ProcessingHelper builds
        // LLMHelper from process.env — a dev-time mechanism (a repo .env), and the
        // reason the two subsystems disagreed. It must not reach a packaged user:
        //
        //   * "cleared by the user" and "never set" are the same empty value here,
        //     so in a packaged build this resurrected a key someone had just
        //     deleted in Settings to stop sending data to that provider. The key
        //     stayed active and invisible — Settings cannot show or remove it.
        //   * On Windows, user-level environment variables are inherited by
        //     GUI-launched apps, so an OPENAI_API_KEY set for any other tool would
        //     silently become an active Natively credential.
        //
        // A packaged install configures keys in Settings, where CredentialsManager
        // is already the source of truth, so nothing there needs this.
        if (app.isPackaged) return undefined;
        const fromEnv = (process.env[envKey] ?? '').trim();
        return fromEnv || undefined;
    }

    public getGeminiApiKey(): string | undefined {
        return this.storedOrEnv(this.credentials.geminiApiKey, 'GEMINI_API_KEY');
    }

    public getGroqApiKey(): string | undefined {
        return this.storedOrEnv(this.credentials.groqApiKey, 'GROQ_API_KEY');
    }

    public getOpenaiApiKey(): string | undefined {
        return this.storedOrEnv(this.credentials.openaiApiKey, 'OPENAI_API_KEY');
    }

    public getClaudeApiKey(): string | undefined {
        return this.storedOrEnv(this.credentials.claudeApiKey, 'CLAUDE_API_KEY');
    }

    public getDeepseekApiKey(): string | undefined {
        return this.storedOrEnv(this.credentials.deepseekApiKey, 'DEEPSEEK_API_KEY');
    }

    public getNvidiaNimApiKey(): string | undefined {
        return this.storedOrEnv(this.credentials.nvidiaNimApiKey, 'NVIDIA_NIM_API_KEY');
    }

    /** Persisted loopback-scoped companion-extension token (stable across restarts). */
    public getPhoneMirrorToken(): string | undefined {
        return this.credentials.phoneMirrorToken;
    }

    /**
     * Persisted ChatGPT Codex OAuth tokens. Read by CodexOAuthService.getAccessToken()
     * to refresh-and-retry on a 401 from the Codex API. Returns a defensive deep
     * copy so callers can't mutate the stored bundle by accident.
     */
    public getCodexOAuthTokens(): { accessToken: string; refreshToken: string; idToken?: string; expiresAt: number; email?: string; accountId?: string; lastRefreshAt?: number } | null {
        const t = this.credentials.codexOAuthTokens;
        if (!t || typeof t.accessToken !== 'string' || typeof t.refreshToken !== 'string') return null;
        return { ...t };
    }

    public setCodexOAuthTokens(tokens: { accessToken: string; refreshToken: string; idToken?: string; expiresAt: number; email?: string; accountId?: string; lastRefreshAt?: number }): void {
        // ChatGPT OAuth ROTATES the refresh token on every refresh. If we accept
        // a rotation in memory but fail to persist it, the session keeps working
        // off CodexOAuthService's own cache and the loss only surfaces at the
        // next launch as an invalid_grant re-auth. Refuse up front instead.
        if (this.refuseWriteWhileDegraded('set Codex OAuth tokens')) return;
        this.credentials.codexOAuthTokens = { ...tokens };
        this.saveCredentials();
        console.log('[CredentialsManager] Codex OAuth tokens updated');
    }

    public clearCodexOAuthTokens(): void {
        if (this.refuseWriteWhileDegraded('clear Codex OAuth tokens')) return;
        this.credentials.codexOAuthTokens = undefined;
        this.saveCredentials();
        console.log('[CredentialsManager] Codex OAuth tokens cleared');
    }

    /**
     * Persisted Google Antigravity OAuth tokens. The service never exposes this
     * bundle to the renderer; it reads it only to refresh and call Code Assist.
     */
    public getAntigravityOAuthTokens(): {
        accessToken: string;
        refreshToken: string;
        expiresAt: number;
        projectId: string;
    } | null {
        const tokens = this.credentials.antigravityOAuthTokens;
        if (!tokens || typeof tokens.accessToken !== 'string' || !tokens.accessToken.trim() ||
            typeof tokens.refreshToken !== 'string' || !tokens.refreshToken.trim() ||
            !Number.isFinite(tokens.expiresAt) || typeof tokens.projectId !== 'string' || !tokens.projectId.trim()) {
            return null;
        }
        return { ...tokens, projectId: tokens.projectId.trim() };
    }

    /** Checked write: failed/degraded storage leaves memory unchanged. */
    public setAntigravityOAuthTokens(tokens: {
        accessToken: string;
        refreshToken: string;
        expiresAt: number;
        projectId: string;
    }): boolean {
        if (this.refuseWriteWhileDegraded('set Antigravity OAuth tokens')) return false;
        if (!tokens.accessToken || !tokens.refreshToken || !tokens.projectId?.trim()) return false;
        const previous = this.credentials.antigravityOAuthTokens;
        this.credentials.antigravityOAuthTokens = { ...tokens, projectId: tokens.projectId.trim() };
        if (this.saveCredentials()) {
            console.log('[CredentialsManager] Antigravity OAuth tokens updated');
            return true;
        }
        this.credentials.antigravityOAuthTokens = previous;
        return false;
    }

    /** Checked clear: failed/degraded storage leaves the in-memory store intact. */
    public clearAntigravityOAuthTokens(): boolean {
        if (this.refuseWriteWhileDegraded('clear Antigravity OAuth tokens')) return false;
        const previous = this.credentials.antigravityOAuthTokens;
        if (!previous) return true;
        this.credentials.antigravityOAuthTokens = undefined;
        if (this.saveCredentials()) {
            console.log('[CredentialsManager] Antigravity OAuth tokens cleared');
            return true;
        }
        this.credentials.antigravityOAuthTokens = previous;
        return false;
    }

    public getLitellmApiKey(): string | undefined {
        return this.credentials.litellmApiKey;
    }

    public getLitellmBaseURL(): string | undefined {
        return this.credentials.litellmBaseURL;
    }

    public getLitellmMaxTokens(): number | undefined {
        return this.credentials.litellmMaxTokens;
    }

    public getNinerouterApiKey(): string | undefined {
        return this.credentials.ninerouterApiKey;
    }

    public getNinerouterBaseURL(): string | undefined {
        return this.credentials.ninerouterBaseURL;
    }

    public getNinerouterMaxTokens(): number | undefined {
        return this.credentials.ninerouterMaxTokens;
    }

    public getNinerouterThinking(): string | undefined {
        return this.credentials.ninerouterThinking;
    }

    public getNinerouterModelMeta(): Record<string, { reasoning?: boolean; thinkingCanDisable?: boolean; thinkingFormat?: string }> {
        return this.credentials.ninerouterModelMeta || {};
    }
    public setNinerouterModelMeta(meta: Record<string, { reasoning?: boolean; thinkingCanDisable?: boolean; thinkingFormat?: string }>): void {
        if (this.refuseWriteWhileDegraded('set ninerouter model meta')) return;
        this.credentials.ninerouterModelMeta = meta;
        this.saveCredentials();
    }

    public getGoogleServiceAccountPath(): string | undefined {
        return this.credentials.googleServiceAccountPath;
    }

    public getCustomProviders(): CustomProvider[] {
        return this.credentials.customProviders || [];
    }

    public getSttProvider(): 'none' | 'google' | 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'qwen' | 'nvidia_nim' | 'natively' | 'local-whisper' | 'apple-speech' {
        const provider = this.credentials.sttProvider || 'none';
        // Self-heal: if provider is 'none' but a Natively key exists, the user is in a
        // broken state (key cleared then re-entered via a path that skipped auto-promote,
        // or credentials restored from backup). Silently restore to 'natively' so STT works.
        if (provider === 'none' && this.credentials.nativelyApiKey) {
            // The in-memory heal is safe and useful even when the store is
            // degraded (STT works this session), so it is NOT gated. Only the
            // PERSIST is skipped — writing would either be refused anyway or,
            // worse, log a success the disk never saw. Deliberately not routed
            // through refuseWriteWhileDegraded(): this is a derived value, not
            // a user edit, so there is nothing to report and nothing lost.
            this.credentials.sttProvider = 'natively';
            if (this.keyringUnreadable) {
                console.log('[CredentialsManager] Self-healed sttProvider in memory only (credential store is degraded)');
            } else {
                this.saveCredentials();
                console.log('[CredentialsManager] Self-healed sttProvider: none→natively (Natively key present)');
            }
            return 'natively';
        }
        return provider;
    }

    public getNvidiaNimSttModel(): string { return this.credentials.nvidiaNimSttModel || 'nemotron-asr-streaming'; }
    public setNvidiaNimSttModel(model: string): boolean {
        if (this.refuseWriteWhileDegraded('set NVIDIA NIM STT model')) return false;
        this.credentials.nvidiaNimSttModel = model || 'nemotron-asr-streaming';
        return this.saveCredentials();
    }

    /** The stored model for a catalogued provider, or its default. */
    public getSttModel(provider: SttModelProvider): string {
        return resolveSttModel(provider, this.credentials.sttModels?.[provider]);
    }
    public setSttModel(provider: SttModelProvider, model: string): boolean {
        if (this.refuseWriteWhileDegraded(`set ${provider} STT model`)) return false;
        this.credentials.sttModels = { ...(this.credentials.sttModels || {}), [provider]: resolveSttModel(provider, model) };
        return this.saveCredentials();
    }

    public getDeepgramApiKey(): string | undefined {
        return this.credentials.deepgramApiKey;
    }

    public getGroqSttApiKey(): string | undefined {
        return this.credentials.groqSttApiKey;
    }

    public getGroqSttModel(): string {
        return this.credentials.groqSttModel || 'whisper-large-v3-turbo';
    }

    public getOpenAiSttApiKey(): string | undefined {
        return this.credentials.openAiSttApiKey;
    }

    public getOpenAiSttBaseUrl(): string | undefined {
        return this.credentials.openAiSttBaseUrl;
    }

    public getElevenLabsApiKey(): string | undefined {
        return this.credentials.elevenLabsApiKey;
    }

    public getAzureApiKey(): string | undefined {
        return this.credentials.azureApiKey;
    }

    public getAzureRegion(): string {
        return this.credentials.azureRegion || 'eastus';
    }

    public getIbmWatsonApiKey(): string | undefined {
        return this.credentials.ibmWatsonApiKey;
    }

    public getIbmWatsonRegion(): string {
        return this.credentials.ibmWatsonRegion || 'us-south';
    }

    public getSonioxApiKey(): string | undefined {
        return this.credentials.sonioxApiKey;
    }

    public getQwenAsrApiKey(): string | undefined {
        return this.credentials.qwenAsrApiKey;
    }

    public getTavilyApiKey(): string | undefined {
        return this.credentials.tavilyApiKey;
    }

    public getSttLanguage(): string {
        // Default 'auto', not 'english-us' (changed 2026-08-24). A pinned
        // language is now genuinely strict on Soniox (language_hints_strict),
        // so keeping an English default would have hard-locked every user who
        // never opened the language setting to English — a non-English meeting
        // would stop transcribing rather than degrade. 'auto' is what those
        // users effectively had before, since the old hint was advisory.
        // Every STT provider implements an 'auto' branch (see the note on
        // AppState.setRecognitionLanguage in main.ts).
        return normalizeSttLanguageKey(this.credentials.sttLanguage);
    }

    public getAiResponseLanguage(): string {
        return this.credentials.aiResponseLanguage || 'auto';
    }
    public getDefaultModel(): string {
        // Default to Flash-Lite: ~0.65s first-token vs ~2.3s for full Flash on
        // the same prompt (measured), and faster output streaming — the
        // Cluely-class interactive latency target. Full Flash / Pro remain
        // user-selectable for harder problems.
        return this.credentials.defaultModel || 'gemini-3.1-flash-lite';
    }

    /**
     * The user's chosen fast model, or null when unset.
     *
     * Null is a first-class state meaning "use the measured per-provider ladder",
     * NOT a missing default. Returning a model id here would silently override the
     * judge ladder for every user who never opened the picker.
     */
    public getFastModel(): string | null {
        return this.credentials.fastModel || null;
    }

    public getVoyageApiKey(): string | undefined {
        return this.credentials.voyageApiKey;
    }


    /**
     * Turn a saved (or cleared) hosted key into the retrieval settings it implies.
     *
     * setNativelyApiKey has done this for its own key since 2026-09-08; every
     * other hosted key was written here and then ignored, so pasting one
     * activated nothing and there was no symptom — a rerank that never runs just
     * leaves the cosine order, and an embedding candidate the resolver declines
     * to build falls through to the bundled model.
     *
     * Fire-and-forget on purpose. OpenRouter's rerank catalogue has to be
     * fetched before a model id can be written, and a credential save must never
     * wait on (or fail because of) a network call. hostedKeyActivation catches
     * its own failures and logs every refusal.
     */
    private _hostedActivation: Promise<unknown> = Promise.resolve();

    private activateHostedRetrieval(provider: 'openrouter' | 'jina' | 'voyage', keyPresent: boolean): void {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { applyHostedKeyActivation } = require('./hostedKeyActivation');
            // RETAINED, not discarded. The credential is already durable at this
            // point, so the IPC handler that saved it can await the activation
            // and answer with settled state — see whenHostedRetrievalSettled.
            this._hostedActivation = applyHostedKeyActivation(provider, { keyPresent })
                .catch((err: any) => {
                    console.warn(`[CredentialsManager] hosted retrieval not activated for ${provider}:`, err?.message);
                });
        } catch (err: any) {
            console.warn(`[CredentialsManager] hosted retrieval activation unavailable (${provider}):`, err?.message);
        }
    }

    /**
     * The most recent hosted-key activation, once it has settled.
     *
     * MEASURED LIVE (real OpenRouter key, 2026-09-15): the key save returns in
     * 2ms and the activation lands under a second later, after one catalogue
     * fetch. RerankerSettings.saveKey() calls refreshStatus() the moment the
     * save resolves, so without this it read settings the activation had not
     * written yet and told the user a valid key was "provider-not-selected".
     *
     * Never rejects. The credential write is deliberately independent of the
     * network — a save must not fail because OpenRouter is unreachable — so a
     * failed activation resolves here and the handler still reports the save it
     * actually performed.
     */
    public whenHostedRetrievalSettled(timeoutMs: number = 3000): Promise<void> {
        const settled = this._hostedActivation.then(() => undefined).catch(() => undefined);
        // BOUNDED. listOpenRouterRerankModels aborts at 10s
        // (openrouterRerankModels.ts LIST_TIMEOUT_MS), so an unreachable
        // OpenRouter would otherwise spin the caller's Save button for ten
        // seconds. The activation keeps running past this cap and still lands;
        // the panel is then briefly stale, which is exactly the old behaviour
        // and strictly better than a ten-second spinner.
        //
        // unref() because a pending timer in the main process is a leaked
        // handle — it would hold the event loop open at quit and in tests.
        return Promise.race([
            settled,
            new Promise<void>((resolve) => {
                const t = setTimeout(resolve, Math.max(0, timeoutMs));
                (t as any)?.unref?.();
            }),
        ]);
    }

    public setVoyageApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set voyage api key')) return false;
        this.credentials.voyageApiKey = key.trim() || undefined;
        this.saveCredentials();
        this.activateHostedRetrieval('voyage', !!this.credentials.voyageApiKey);
        return true;
    }

    public getOpenrouterApiKey(): string | undefined {
        return this.credentials.openrouterApiKey;
    }

    public setOpenrouterApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set openrouter api key')) return false;
        this.credentials.openrouterApiKey = key.trim() || undefined;
        this.saveCredentials();
        this.activateHostedRetrieval('openrouter', !!this.credentials.openrouterApiKey);
        return true;
    }

    public getFluxionApiKey(): string | undefined {
        return this.credentials.fluxionApiKey;
    }

    /**
     * No activateHostedRetrieval call, deliberately: Fluxion is chat-only, so
     * unlike the OpenRouter/Voyage/Jina setters this key can never be the thing
     * a hosted embedding or reranker is running on.
     */
    public setFluxionApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set fluxion api key')) return false;
        this.credentials.fluxionApiKey = key.trim() || undefined;
        this.saveCredentials();
        return true;
    }

    public getFluxionProtocol(): 'openai' | 'anthropic' {
        return this.credentials.fluxionProtocol === 'anthropic' ? 'anthropic' : 'openai';
    }

    public setFluxionProtocol(protocol: 'openai' | 'anthropic'): boolean {
        if (this.refuseWriteWhileDegraded('set fluxion protocol')) return false;
        this.credentials.fluxionProtocol = protocol === 'anthropic' ? 'anthropic' : 'openai';
        this.saveCredentials();
        return true;
    }

    public getAgentRouterApiKey(): string | undefined {
        return this.credentials.agentrouterApiKey;
    }

    /** No activateHostedRetrieval call, for the reason setFluxionApiKey gives: chat-only. */
    public setAgentRouterApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set agentrouter api key')) return false;
        this.credentials.agentrouterApiKey = key.trim() || undefined;
        this.saveCredentials();
        return true;
    }

    public getJinaApiKey(): string | undefined {
        return this.credentials.jinaApiKey;
    }

    public setJinaApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set jina api key')) return false;
        this.credentials.jinaApiKey = key.trim() || undefined;
        this.saveCredentials();
        this.activateHostedRetrieval('jina', !!this.credentials.jinaApiKey);
        return true;
    }

    public getCustomEmbeddingApiKey(): string | undefined {
        return this.credentials.customEmbeddingApiKey;
    }

    public setCustomEmbeddingApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set custom embedding api key')) return false;
        this.credentials.customEmbeddingApiKey = key.trim() || undefined;
        this.saveCredentials();
        return true;
    }

    public getCustomRerankerApiKey(): string | undefined {
        return this.credentials.customRerankerApiKey;
    }

    public setCustomRerankerApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set custom reranker api key')) return false;
        this.credentials.customRerankerApiKey = key.trim() || undefined;
        this.saveCredentials();
        return true;
    }

    /**
     * The Natively key IN USE: the saved key, or the pack key held beside it
     * while it is in use: a live pack is used first (see nativelyPackFallback.ts).
     * Every request, the voice pipeline, retrieval and the pack clock read this.
     */
    public getNativelyApiKey(now: number = Date.now()): string | undefined {
        return this.isNativelyPackInUse(now) ? this.credentials.nativelyPackApiKey : this.credentials.nativelyApiKey;
    }

    /** The saved (main) Natively key, whatever is in use right now. */
    public getMainNativelyApiKey(): string | undefined {
        return this.credentials.nativelyApiKey;
    }

    public getNativelyPackApiKey(): string | undefined {
        return this.credentials.nativelyPackApiKey;
    }

    public getNativelyPackInUseUntil(): string | undefined {
        return this.credentials.nativelyPackInUseUntil;
    }

    public isNativelyPackInUse(now: number = Date.now()): boolean {
        const until = Date.parse(this.credentials.nativelyPackInUseUntil || '');
        return !!this.credentials.nativelyPackApiKey && Number.isFinite(until) && until > now;
    }

    public getNativelyPackSwitch(): NativelySwitchMemory | undefined {
        return this.credentials.nativelyPackSwitch;
    }

    /**
     * The pack switch to or from Natively API (services/packs/packNativelySwitch.ts):
     * the settings named and what to remember, in ONE save, so a refused or
     * failed write never leaves the settings moved with nothing to put them back
     * from. False: nothing was saved.
     */
    public applyNativelyPackSwitch(
        change: { defaultModel?: string; sttProvider?: string },
        memory: NativelySwitchMemory | null,
    ): boolean {
        if (this.refuseWriteWhileDegraded('natively pack switch')) return false;
        const before = { ...this.credentials };
        if (change.defaultModel !== undefined) this.credentials.defaultModel = change.defaultModel;
        if (change.sttProvider !== undefined) this.credentials.sttProvider = change.sttProvider as StoredCredentials['sttProvider'];
        this.credentials.nativelyPackSwitch = memory ?? undefined;
        if (this.saveCredentials()) return true;
        this.credentials = before;
        return false;
    }

    /** Hold (or drop, with null) a pack key beside the saved key. Dropping or replacing it ends its use. */
    public setNativelyPackApiKey(key: string | null): boolean {
        if (this.refuseWriteWhileDegraded('set natively pack key')) return false;
        const trimmed = (key || '').trim();
        // Another key never inherits the old one's in-use time.
        if ((trimmed || undefined) !== this.credentials.nativelyPackApiKey) this.credentials.nativelyPackInUseUntil = undefined;
        this.credentials.nativelyPackApiKey = trimmed || undefined;
        this.saveCredentials();
        return true;
    }

    /** Use the pack key until `iso` (the pack's use-by date, or a hold), or stop using it with null. */
    public setNativelyPackInUseUntil(iso: string | null): boolean {
        if (this.refuseWriteWhileDegraded('set natively pack in use')) return false;
        this.credentials.nativelyPackInUseUntil = iso && this.credentials.nativelyPackApiKey ? iso : undefined;
        this.saveCredentials();
        return true;
    }

    public getDisabledProviders(): string[] {
        return this.credentials.disabledProviders || [];
    }

    public setDisabledProviders(providers: string[]): boolean {
        if (this.refuseWriteWhileDegraded('set disabled providers')) return false;
        this.credentials.disabledProviders = providers;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Disabled providers updated (${providers.length})`);
        return persisted;
    }

    /** Empty array means "no filter" — all of this provider's models are allowed. */
    public getCloudEnabledModels(provider: string): string[] {
        return this.credentials.cloudEnabledModels?.[provider] || [];
    }

    public setCloudEnabledModels(provider: string, models: string[]): boolean {
        if (this.refuseWriteWhileDegraded('set cloud enabled models')) return false;
        if (!this.credentials.cloudEnabledModels) this.credentials.cloudEnabledModels = {};
        this.credentials.cloudEnabledModels[provider] = models;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Enabled models for ${provider}: ${models.length || 'all'}`);
        return persisted;
    }

    /** Keep saved Antigravity selections when a routing alias leaves the picker. */
    public migrateAntigravityPickerAliases(aliases: ReadonlyMap<string, string>): boolean {
        const prefix = 'antigravity:';
        const previousDefault = this.credentials.defaultModel;
        const previousEnabled = this.credentials.cloudEnabledModels;
        const enabled = previousEnabled?.antigravity || [];
        const remap = (id: string): string => {
            const replacement = aliases.get(id.startsWith(prefix) ? id.slice(prefix.length) : id);
            return replacement ? `${prefix}${replacement}` : id;
        };
        const nextDefault = previousDefault?.startsWith(prefix) ? remap(previousDefault) : previousDefault;
        const remapped = enabled.map(remap);
        const enabledChanged = remapped.some((id, index) => id !== enabled[index]);
        if (!enabledChanged && nextDefault === previousDefault) return true;
        if (this.refuseWriteWhileDegraded('migrate Antigravity picker aliases')) return false;

        this.credentials.defaultModel = nextDefault;
        if (enabledChanged) {
            this.credentials.cloudEnabledModels = { ...previousEnabled, antigravity: [...new Set(remapped)] };
        }
        if (this.saveCredentials()) return true;
        this.credentials.defaultModel = previousDefault;
        this.credentials.cloudEnabledModels = previousEnabled;
        return false;
    }

    /** Cached LiteLLM proxy model ids. Empty until a discovery has succeeded. */
    public getCloudFetchedModels(provider: string): { id: string; label: string }[] {
        return this.credentials.cloudFetchedModels?.[provider] || [];
    }

    public getAllCloudFetchedModels(): Record<string, { id: string; label: string }[]> {
        return this.credentials.cloudFetchedModels || {};
    }

    public getCloudFetchedAt(): Record<string, number> {
        return this.credentials.cloudFetchedAt || {};
    }

    public setCloudFetchedModels(provider: string, models: { id: string; label: string }[], fetchedAt: number): boolean {
        if (this.refuseWriteWhileDegraded('set cloud fetched models')) return false;
        if (!this.credentials.cloudFetchedModels) this.credentials.cloudFetchedModels = {};
        if (!this.credentials.cloudFetchedAt) this.credentials.cloudFetchedAt = {};
        this.credentials.cloudFetchedModels[provider] = models;
        this.credentials.cloudFetchedAt[provider] = fetchedAt;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Cached ${models.length} model(s) for ${provider}`);
        return persisted;
    }

    public getLitellmModels(): string[] {
        return this.credentials.litellmModels || [];
    }

    public setLitellmModels(models: string[]): void {
        if (this.refuseWriteWhileDegraded('set litellm models')) return;
        this.credentials.litellmModels = models;
        this.saveCredentials();
        console.log(`[CredentialsManager] LiteLLM model cache updated (${models.length} model(s))`);
    }

    public getNinerouterModels(): string[] {
        return this.credentials.ninerouterModels || [];
    }
    public getNinerouterVisionModels(): string[] {
        return this.credentials.ninerouterVisionModels || [];
    }
    public setNinerouterVisionModels(models: string[]): void {
        if (this.refuseWriteWhileDegraded('set ninerouter vision models')) return;
        this.credentials.ninerouterVisionModels = models;
        this.saveCredentials();
    }
    public setNinerouterModels(models: string[]): void {
        if (this.refuseWriteWhileDegraded('set ninerouter models')) return;
        this.credentials.ninerouterModels = models;
        this.saveCredentials();
        console.log(`[CredentialsManager] 9Router model cache updated (${models.length} model(s))`);
    }

    // ── OpenCode ──────────────────────────────────────────────────────────

    public getOpencodeApiKey(): string | undefined {
        return this.credentials.opencodeApiKey;
    }

    /**
     * Persist the OpenCode key.
     *
     * A CHANGED key clears the catalogue with it: metadata fetched with one
     * workspace's key names models another workspace may not serve, so keeping
     * it would offer ids that only 404. A same-key re-save keeps the catalogue
     * (the common case is a user pasting the key again after a restart).
     * Returns the real write result, per the convention on the STT key setters,
     * so Settings can report a refused write instead of a false "Saved".
     */
    public setOpencodeApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set opencode api key')) return false;
        const trimmed = (key || '').trim();
        const previous = (this.credentials.opencodeApiKey || '').trim();
        this.credentials.opencodeApiKey = trimmed || undefined;
        if (!trimmed || trimmed !== previous) {
            this.credentials.opencodeModelMeta = undefined;
            this.credentials.opencodeVisionModels = undefined;
            this.credentials.opencodeGoAccess = undefined;
            // A default naming a model on the old workspace is worse than none.
            this.credentials.opencodePreferredModel = undefined;
        }
        const persisted = this.saveCredentials();
        console.log(
            trimmed
                ? `[CredentialsManager] OpenCode API key updated (persisted=${persisted})`
                : `[CredentialsManager] OpenCode API key cleared (persisted=${persisted})`,
        );
        return persisted;
    }

    public getOpencodeModelMeta(): Record<string, OpencodeModelMeta> {
        return this.credentials.opencodeModelMeta || {};
    }

    public setOpencodeModelMeta(meta: Record<string, OpencodeModelMeta>): boolean {
        if (this.refuseWriteWhileDegraded('set opencode model meta')) return false;
        this.credentials.opencodeModelMeta = meta;
        return this.saveCredentials();
    }

    public getOpencodeGoAccess(): OpencodeGoAccess {
        const v = this.credentials.opencodeGoAccess;
        return v === 'yes' || v === 'no' ? v : 'unknown';
    }

    /**
     * Store the usage endpoint's answer for `forKey`. Dropped when it is about
     * another key: a read that outlived a key change must not hand the old
     * key's Go status to the new one.
     */
    public setOpencodeGoAccess(access: OpencodeGoAccess, forKey: string): boolean {
        if ((forKey || '').trim() !== (this.credentials.opencodeApiKey || '').trim()) return false;
        if (this.refuseWriteWhileDegraded('set opencode go access')) return false;
        const next = access === 'yes' || access === 'no' ? access : undefined;
        if (this.credentials.opencodeGoAccess === next) return true;
        this.credentials.opencodeGoAccess = next;
        return this.saveCredentials();
    }

    public getOpencodeVisionModels(): string[] {
        return this.credentials.opencodeVisionModels || [];
    }

    public setOpencodeVisionModels(ids: string[]): boolean {
        if (this.refuseWriteWhileDegraded('set opencode vision models')) return false;
        this.credentials.opencodeVisionModels = ids;
        return this.saveCredentials();
    }

    public getAllCredentials(): StoredCredentials {
        return { ...this.credentials };
    }

    // =========================================================================
    // Vision provider availability — used by the vision-first screen pipeline
    // =========================================================================

    /**
     * True if at least one configured provider is vision-capable.
     * Used by ScreenUnderstandingService to gate vision_only / decide fallback.
     */
    public anyVisionProviderConfigured(): boolean {
        if (this.getNativelyApiKey()) return true;              // Natively API supports vision
        if (this.getOpenaiApiKey()) return true;                 // gpt-4o / gpt-5 vision
        if (this.getClaudeApiKey()) return true;                 // Claude vision
        if (this.getGeminiApiKey()) return true;                 // Gemini vision
        if (this.getGroqApiKey()) return true;                   // Groq qwen3.8-27b vision
        // OpenCode's catalogue says per model whether it reads images, and the
        // screenshot chain gates on that. Presence here only says the provider
        // is configured: a text-only model is refused at the seat.
        if (this.getOpencodeApiKey()) return true;
        // Custom providers. TWO fixes over the previous `customProviders.some(
        // p => p.multimodal === true)`:
        //   • getAllCustomProviders() — the old read missed the store the
        //     Settings UI actually writes to, so no UI-saved provider ever
        //     counted (see that accessor).
        //   • customProviderSupportsVision() — the shared predicate, so the
        //     Settings default of "Auto-detect" (which stores NO multimodal
        //     key) is answered the same way here as in the streaming vision
        //     chain. `multimodal === true` treated auto-detect as "no vision".
        // ACTIVE only, not every saved provider. The vision chain and
        // runVisionRequest both resolve the custom provider from the live
        // LLMHelper instance, so a saved-but-unselected one cannot serve an
        // image request — counting it here made vision_only allow a turn that
        // then died with "No vision-capable provider configured".
        // getAllCustomProviders() stays the right accessor for questions about
        // what EXISTS; this is a question about what can run.
        if (customProviderSupportsVision(readActiveCustomProvider())) return true;
        return this.anyLocalVisionProviderConfigured();
    }

    /**
     * True if at least one LOCAL vision provider is configured (Ollama vision model,
     * Codex CLI with vision support, or a local-only custom provider).
     * Used by private_vision mode to enforce no cloud-vision calls.
     */
    public anyLocalVisionProviderConfigured(): boolean {
        // Ollama: caller verifies the configured model is vision-capable via modelCapabilities.
        // Here we only assert the runtime is configured — model gating happens in the chain.
        const ollamaBaseUrl = (this.credentials as any).ollamaBaseUrl as string | undefined;
        if (ollamaBaseUrl && ollamaBaseUrl.trim().length > 0) return true;
        // Codex CLI is local in normal install — capability is verified by ProviderRouter.
        const codexCliPath = (this.credentials as any).codexCliPath as string | undefined;
        if (codexCliPath && codexCliPath.trim().length > 0) return true;
        // A local-only custom endpoint (LM Studio, llama.cpp, an Ollama gateway
        // on 127.0.0.1 or the LAN). The docstring above has always promised
        // this branch; it did not exist, so private_vision refused for a user
        // whose only vision provider was a local custom one. BOTH predicates
        // are required: customProviderIsLocal keeps a CLOUD custom endpoint
        // from satisfying private_vision, which is the whole point of the mode.
        const activeCustom = readActiveCustomProvider();
        if (customProviderIsLocal(activeCustom) && customProviderSupportsVision(activeCustom)) {
            return true;
        }
        return false;
    }

    // =========================================================================
    // Setters (auto-save)
    // =========================================================================

    public setGeminiApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set gemini api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.geminiApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] Gemini API Key updated');
        return persisted;
    }

    public setGroqApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set groq api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.groqApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] Groq API Key updated');
        return persisted;
    }

    public setOpenaiApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set openai api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.openaiApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] OpenAI API Key updated');
        return persisted;
    }

    public setClaudeApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set claude api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.claudeApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] Claude API Key updated');
        return persisted;
    }

    public setDeepseekApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set deepseek api key')) return false;
        const trimmed = key.trim();
        this.credentials.deepseekApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] DeepSeek API Key updated');
        return persisted;
    }

    public setNvidiaNimApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set NVIDIA NIM api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.nvidiaNimApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] NVIDIA NIM API Key updated');
        return persisted;
    }

    /**
     * Persist the loopback-scoped companion-extension token. Pass an empty string
     * to clear it (next start mints a fresh one). Only the PhoneMirrorService
     * writes this — on first start (mint) and on Rotate token. The phone token is
     * NOT persisted (per-session, LAN-exposed) and is intentionally separate.
     */
    public setPhoneMirrorToken(token: string): void {
        if (this.refuseWriteWhileDegraded('set phone mirror token')) return;
        this.credentials.phoneMirrorToken = token || undefined;
        this.saveCredentials();
        console.log('[CredentialsManager] Extension pairing token updated');
    }

    /**
     * Persist LiteLLM proxy config. baseURL is the proxy location (required to
     * enable the provider); apiKey is the optional virtual/master key;
     * maxTokens is the optional user-set output ceiling (0/undefined → default).
     * Passing an empty baseURL clears everything, disabling the provider.
     */
    /**
     * Persist the 9Router connection.
     *
     * Mirrors setLitellmConfig, including the two behaviours that are easy to
     * miss: an empty base URL clears EVERYTHING (that is Remove), and a blank
     * key on a re-save keeps the stored one, because the Settings field is
     * masked and left empty when the user is only changing max-tokens.
     */
    public setNinerouterConfig(apiKey: string, baseURL: string, maxTokens?: number, thinking?: string): boolean {
        if (this.refuseWriteWhileDegraded('set ninerouter config')) return false;
        const trimmedURL = (baseURL || '').trim();
        const trimmedKey = (apiKey || '').trim();
        const previousURL = (this.credentials.ninerouterBaseURL || '').trim();
        if (!trimmedURL) {
            this.credentials.ninerouterApiKey = undefined;
            this.credentials.ninerouterBaseURL = undefined;
            this.credentials.ninerouterMaxTokens = undefined;
            this.credentials.ninerouterPreferredModel = undefined;
            this.credentials.ninerouterModels = undefined;
            this.credentials.ninerouterVisionModels = undefined;
            this.credentials.ninerouterThinking = undefined;
            this.credentials.ninerouterModelMeta = undefined;
            const cleared = this.saveCredentials();
            console.log('[CredentialsManager] 9Router config cleared');
            return cleared;
        }
        // Repointing at a different instance invalidates the default AND the
        // discovered catalogue: which models a 9Router serves is a function of
        // which upstream accounts its owner has connected, so two instances
        // rarely agree. A same-URL re-save keeps both.
        if (previousURL && previousURL !== trimmedURL) {
            this.credentials.ninerouterPreferredModel = undefined;
            this.credentials.ninerouterModels = undefined;
            this.credentials.ninerouterVisionModels = undefined;
            this.credentials.ninerouterModelMeta = undefined;
        }
        this.credentials.ninerouterApiKey = trimmedKey || this.credentials.ninerouterApiKey || undefined;
        this.credentials.ninerouterBaseURL = trimmedURL;
        const mt = Number(maxTokens);
        this.credentials.ninerouterMaxTokens = Number.isFinite(mt) && mt > 0 ? Math.floor(mt) : undefined;
        this.credentials.ninerouterThinking = (thinking || '').trim() || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] 9Router config updated');
        return persisted;
    }

    public setLitellmConfig(apiKey: string, baseURL: string, maxTokens?: number): boolean {
        if (this.refuseWriteWhileDegraded('set litellm config')) return false;
        const trimmedURL = (baseURL || '').trim();
        const trimmedKey = (apiKey || '').trim();
        const previousURL = (this.credentials.litellmBaseURL || '').trim();
        if (!trimmedURL) {
            this.credentials.litellmApiKey = undefined;
            this.credentials.litellmBaseURL = undefined;
            this.credentials.litellmMaxTokens = undefined;
            this.credentials.litellmPreferredModel = undefined;
            const cleared = this.saveCredentials();
            console.log('[CredentialsManager] LiteLLM config cleared');
            return cleared;
        }
        // Repointing at a different proxy invalidates the default the same way it
        // invalidates the discovered-model cache (dropped by the IPC handler): the
        // model it names belongs to the old host. A same-URL re-save — the common
        // case, e.g. changing only max-tokens — keeps it.
        if (previousURL && previousURL !== trimmedURL) {
            this.credentials.litellmPreferredModel = undefined;
        }
        // Empty key + existing stored key = keep it (the Settings field is masked
        // and left blank when re-saving e.g. just the max-tokens). Clearing the
        // key entirely is done via Remove (empty baseURL clears everything).
        this.credentials.litellmApiKey = trimmedKey || this.credentials.litellmApiKey || undefined;
        this.credentials.litellmBaseURL = trimmedURL;
        const mt = Number(maxTokens);
        this.credentials.litellmMaxTokens = Number.isFinite(mt) && mt > 0 ? Math.floor(mt) : undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] LiteLLM config updated');
        return persisted;
    }

    /**
     * Returns saveCredentials()'s boolean (true = the write actually reached
     * disk), per the convention documented on the STT key setters below, so the
     * IPC layer can surface a REAL error instead of a false "Saved".
     */
    public setGoogleServiceAccountPath(filePath: string): boolean {
        if (this.refuseWriteWhileDegraded('set google service account path')) return false;
        // Empty/whitespace normalizes to `undefined`, not `''` — same convention as
        // the STT key setters below, so the key is absent from the persisted JSON
        // rather than present-and-empty. Callers clear the path by passing ''.
        const trimmed = (filePath || '').trim();
        this.credentials.googleServiceAccountPath = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log(trimmed
            ? `[CredentialsManager] Google Service Account path updated (persisted=${persisted})`
            : `[CredentialsManager] Google Service Account path cleared (persisted=${persisted})`);
        return persisted;
    }

    public setSttProvider(provider: 'none' | 'google' | 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'qwen' | 'nvidia_nim' | 'natively' | 'local-whisper' | 'apple-speech'): boolean {
        if (this.refuseWriteWhileDegraded('set stt provider')) return false;
        this.credentials.sttProvider = provider;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] STT Provider set to: ${provider}`);
        return persisted;
    }

    // NOTE: the STT key setters return saveCredentials()'s boolean (true = the write
    // actually reached disk) so the IPC layer can surface a REAL error instead of a
    // false "Saved" when a write fails. Do not change these back to void.
    //
    // Empty/whitespace input is normalized to `undefined` (not `''`) so the canonical
    // `hasKey = (k?: string) => !!(k && k.trim().length > 0)` check returns false on
    // reload — matching `setNativelyApiKey` / `setDeepseekApiKey`. The Remove button
    // (which calls these with `''`) still correctly clears the stored key.
    public setDeepgramApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set deepgram api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.deepgramApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] Deepgram API Key updated');
        return persisted;
    }

    public setGroqSttApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set groq stt api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.groqSttApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] Groq STT API Key updated');
        return persisted;
    }

    public setOpenAiSttApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set open ai stt api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.openAiSttApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] OpenAI STT API Key updated');
        return persisted;
    }

    public setOpenAiSttBaseUrl(url: string): boolean {
        if (this.refuseWriteWhileDegraded('set open ai stt base url')) return false;
        // Store undefined (not empty string) when clearing, so callers can fall back
        // to the default api.openai.com endpoint with a simple truthiness check.
        const trimmed = url.trim();
        this.credentials.openAiSttBaseUrl = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] OpenAI STT Base URL set to: ${trimmed || '(default)'}`);
        return persisted;
    }

    public setGroqSttModel(model: string): boolean {
        if (this.refuseWriteWhileDegraded('set groq stt model')) return false;
        this.credentials.groqSttModel = model;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Groq STT Model set to: ${model}`);
        return persisted;
    }

    public setElevenLabsApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set eleven labs api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.elevenLabsApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] ElevenLabs API Key updated');
        return persisted;
    }

    public setAzureApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set azure api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.azureApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] Azure API Key updated');
        return persisted;
    }

    public setAzureRegion(region: string): boolean {
        if (this.refuseWriteWhileDegraded('set azure region')) return false;
        this.credentials.azureRegion = region;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Azure Region set to: ${region}`);
        return persisted;
    }

    public setIbmWatsonApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set ibm watson api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.ibmWatsonApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] IBM Watson API Key updated');
        return persisted;
    }

    public setIbmWatsonRegion(region: string): boolean {
        if (this.refuseWriteWhileDegraded('set ibm watson region')) return false;
        this.credentials.ibmWatsonRegion = region;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] IBM Watson Region set to: ${region}`);
        return persisted;
    }

    public setSonioxApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set soniox api key')) return false;
        const trimmed = (key || '').trim();
        this.credentials.sonioxApiKey = trimmed || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] Soniox API Key updated');
        return persisted;
    }

    public setQwenAsrApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set qwen asr api key')) return false;
        this.credentials.qwenAsrApiKey = (key || '').trim() || undefined;
        return this.saveCredentials();
    }

    public setTavilyApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set tavily api key')) return false;
        // Store undefined (not empty string) when removing, so hasKey() checks stay consistent
        this.credentials.tavilyApiKey = key.trim() || undefined;
        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] Tavily API Key updated');
        return persisted;
    }

    public setSttLanguage(language: string): boolean {
        if (this.refuseWriteWhileDegraded('set stt language')) return false;
        this.credentials.sttLanguage = language;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] STT Language set to: ${language}`);
        return persisted;
    }

    /**
     * Dispatch the persisted STT key for a given provider. Used by the
     * `test-stt-connection` IPC when the renderer sends the `__USE_STORED__`
     * sentinel (e.g. post-restart, when the input field is empty but the key is
     * on disk). Returns `undefined` for unsupported providers or when no key is
     * stored — caller should branch on the result and surface a clean error to
     * the renderer.
     *
     * NEVER call from a code path that would round-trip the key back into
     * renderer state — the masked pre-population regression from #318 was
     * caused by exactly that pattern. This getter is test-time only.
     */
    public getStoredSttKeyForProvider(provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'qwen' | 'nvidia_nim'): string | undefined {
        switch (provider) {
            case 'groq':       return this.credentials.groqSttApiKey;
            case 'openai':     return this.credentials.openAiSttApiKey;
            case 'deepgram':   return this.credentials.deepgramApiKey;
            case 'elevenlabs': return this.credentials.elevenLabsApiKey;
            case 'azure':      return this.credentials.azureApiKey;
            case 'ibmwatson':  return this.credentials.ibmWatsonApiKey;
            case 'soniox':     return this.credentials.sonioxApiKey;
            case 'qwen':       return this.credentials.qwenAsrApiKey;
            case 'nvidia_nim': return this.credentials.nvidiaNimApiKey;
        }
    }

    public setAiResponseLanguage(language: string): boolean {
        if (this.refuseWriteWhileDegraded('set ai response language')) return false;
        this.credentials.aiResponseLanguage = language;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] AI Response Language set to: ${language}`);
        return persisted;
    }
    public setDefaultModel(model: string): boolean {
        if (this.refuseWriteWhileDegraded('set default model')) return false;
        this.credentials.defaultModel = model;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Default Model set to: ${model}`);
        return persisted;
    }

    /**
     * @returns false when the write was refused or did not persist. Boolean, not
     * void: a void setter is how a refused write gets reported to the UI as a
     * success and then vanishes on restart.
     */
    public setFastModel(model: string | null): boolean {
        if (this.refuseWriteWhileDegraded('set fast model')) return false;
        this.credentials.fastModel = model ?? undefined;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Fast Model set to: ${model ?? '(auto)'}`);
        return persisted;
    }

    /**
     * The settings a pack moved to Natively API (services/packs/packNativelySwitch.ts)
     * go back to what they were, where they are still on Natively API. Mutates
     * only; the caller saves.
     */
    private packFastModeListener: ((on: boolean) => void) | null = null;
    private packEmbeddingListener: ((choice: NonNullable<NativelySwitchMemory['prev']['embedding']>) => void) | null = null;

    /** Applies a Fast Response Mode the pack put-back turned on again to the running AI and the windows. */
    public setPackFastModeListener(fn: ((on: boolean) => void) | null): void {
        this.packFastModeListener = fn;
    }

    /** Puts back the embedding choice the switch replaced (re-indexing runs there, after this save). */
    public setPackEmbeddingListener(fn: ((choice: NonNullable<NativelySwitchMemory['prev']['embedding']>) => void) | null): void {
        this.packEmbeddingListener = fn;
    }

    private putBackPackSwitch(reason: string, changed: { defaultModel?: string; sttProvider?: string; rerankerProvider?: string }): void {
        const packSwitch = this.credentials.nativelyPackSwitch;
        if (!packSwitch) return;
        this.credentials.nativelyPackSwitch = undefined;
        const prev = packSwitch.prev || {};
        if (prev.defaultModel && this.credentials.defaultModel === 'natively') {
            this.credentials.defaultModel = prev.defaultModel;
            changed.defaultModel = prev.defaultModel;
        }
        if (prev.sttProvider && this.credentials.sttProvider === 'natively') {
            this.credentials.sttProvider = prev.sttProvider as StoredCredentials['sttProvider'];
            changed.sttProvider = prev.sttProvider;
        }
        // Fast Response Mode lives in SettingsManager (like the reranker above).
        // Saved here; the running AI and the windows follow through the
        // listener ipcHandlers registers (setPackFastModeListener).
        if (prev.fastMode) {
            try {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { SettingsManager } = require('./SettingsManager');
                const settings = SettingsManager.getInstance();
                if (!settings.get('groqFastTextMode') && settings.set('groqFastTextMode', true)) {
                    try { this.packFastModeListener?.(true); } catch { /* the next launch or toggle applies it */ }
                }
            } catch { /* the user turns it on again */ }
        }
        // The reranker, back to the user's own while it is still on Natively API.
        if (prev.rerankerProvider) {
            try {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { SettingsManager } = require('./SettingsManager');
                const settings = SettingsManager.getInstance();
                const current = (settings.get('reranker') as { provider?: string } | undefined) ?? {};
                if (current.provider === 'natively' && settings.set('reranker', { ...current, provider: prev.rerankerProvider })) {
                    changed.rerankerProvider = prev.rerankerProvider;
                }
            } catch { /* the reranker revert below still lands on local */ }
        }
        // Embeddings: put back through the Retrieval settings path (it checks the
        // provider and re-indexes), which runs after this save.
        if (prev.embedding) {
            try { this.packEmbeddingListener?.(prev.embedding); } catch { /* the user picks it again */ }
        }
        console.log(`[CredentialsManager] ${reason} — put back the settings from before the Natively switch`);
    }

    /**
     * Undo the auto-promotions setNativelyApiKey() performs when a key is stored.
     * Mutates only; the caller saves.
     *
     * Returns what actually changed so a caller can re-sync the runtime (LLMHelper
     * model, STT pipeline) instead of guessing.
     */
    private applyNativelyAutoDefaultRevert(reason: string): { defaultModel?: string; sttProvider?: string; rerankerProvider?: string } {
        const changed: { defaultModel?: string; sttProvider?: string; rerankerProvider?: string } = {};
        // A pack moved these to Natively API: what was there before goes back
        // first, not the fallbacks below.
        this.putBackPackSwitch(reason, changed);
        if (this.credentials.defaultModel === 'natively') {
            this.credentials.defaultModel = 'gemini-3.1-flash-lite';
            changed.defaultModel = this.credentials.defaultModel;
            console.log(`[CredentialsManager] ${reason} — reset default model to Gemini Flash-Lite`);
        }
        if (this.credentials.sttProvider === 'natively') {
            this.credentials.sttProvider = 'none';
            changed.sttProvider = 'none';
            console.log(`[CredentialsManager] ${reason} — reset STT provider to none`);
        }
        // The reranker lives in SettingsManager, not in credentials, so this
        // reaches across. It has to: this same function is what runs when a key
        // is CLEARED and when the server REFUSES one, and leaving a user pointed
        // at a managed reranker they cannot authenticate to would fail every
        // rerank silently (a failed rerank keeps the existing order, so there is
        // no symptom to notice).
        if (this.setRerankerProviderIfManaged('local', reason)) {
            changed.rerankerProvider = 'local';
        }
        return changed;
    }

    /**
     * Move the reranker between 'local' and 'natively', and ONLY between those.
     *
     * Returns whether anything changed. Never throws: a settings store that
     * cannot be read must not take down key storage, and the reranker falling
     * back to 'local' is already the safe outcome.
     *
     * `to: 'natively'` promotes only from an auto-default ('local' or unset).
     * `to: 'local'` reverts only from 'natively'.
     *
     * An explicit 'openrouter' or 'jina' is a DELIBERATE CHOICE and is never
     * touched. See AUTO_ASSIGNED_MODEL_IDS below for the same bug being fixed
     * once already on the model side — a user's explicit pick was silently
     * replaced the moment they added a key.
     */
    private setRerankerProviderIfManaged(to: 'natively' | 'local', reason: string): boolean {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { SettingsManager } = require('./SettingsManager');
            const settings = SettingsManager.getInstance();
            const current = (settings.get('reranker') as { provider?: string } | undefined) ?? {};
            const provider = current.provider;

            if (to === 'natively') {
                const isAutoDefault = !provider || provider === 'local';
                if (!isAutoDefault) return false;
                // A hosted reranker sends RETRIEVED DOCUMENT TEXT off this
                // machine, and unlike the model and STT promotions it does so
                // without the user invoking anything — the next background query
                // ships file contents. So this promotion, alone among the three,
                // asks the privacy policy first.
                //
                // Skipping when the scope is denied is not just belt-and-braces:
                // the runtime gate would make the selection inert today, and then
                // ARM IT the moment the user allowed the scope for some unrelated
                // reason — a change they never consented to and would not connect
                // to a key they pasted weeks earlier.
                const scopes = settings.get('providerDataScopes') as { reference_files?: boolean } | undefined;
                if (scopes?.reference_files === false) {
                    console.log(`[CredentialsManager] ${reason} — reranker NOT promoted: reference-file content may not leave this device`);
                    return false;
                }
            } else if (provider !== 'natively') {
                return false;
            }

            settings.set('reranker', { ...current, provider: to });
            console.log(`[CredentialsManager] ${reason} — reranker provider set to ${to}`);
            return true;
        } catch (err: any) {
            console.warn(`[CredentialsManager] reranker provider not updated (${reason}):`, err?.message);
            return false;
        }
    }

    /**
     * Public revert, for when a stored key turns out NOT to authenticate.
     *
     * setNativelyApiKey() promotes the default model (and STT) to 'natively' and
     * saves BEFORE anything has checked that the key works. When the server then
     * refuses the key, the user is left routed at an endpoint that rejects them —
     * silently, because the failure branch only logged. This is how that caller
     * undoes the promotion.
     *
     * Deliberately keyed on the CURRENT value being 'natively' rather than on a
     * pre-call snapshot: re-saving a key that was already stored leaves the
     * snapshot reading 'natively' too, so restoring it would restore the broken
     * state. Falling back to the same safe defaults the key-cleared path uses
     * always lands somewhere that can actually serve a request.
     */
    public revertNativelyAutoDefaults(reason: string): { defaultModel?: string; sttProvider?: string; rerankerProvider?: string } {
        if (this.refuseWriteWhileDegraded('revert natively auto defaults')) return {};
        const hadPackSwitch = !!this.credentials.nativelyPackSwitch;
        const changed = this.applyNativelyAutoDefaultRevert(reason);
        // rerankerProvider is deliberately NOT part of this condition: it lives
        // in SettingsManager and has already persisted itself. Adding it here
        // would write the credentials file for a change that is not in it.
        if (changed.defaultModel || changed.sttProvider || hadPackSwitch) this.saveCredentials();
        return changed;
    }

    public setNativelyApiKey(key: string): boolean {
        if (this.refuseWriteWhileDegraded('set natively api key')) return false;
        const trimmed = key.trim();
        // A different saved key starts fresh: whatever ran the old one out does
        // not apply to it, so the held pack key goes back to standing by.
        if ((trimmed || undefined) !== this.credentials.nativelyApiKey) this.credentials.nativelyPackInUseUntil = undefined;
        this.credentials.nativelyApiKey = trimmed || undefined;

        if (trimmed) {
            // Auto-promote natively to default model unless user already chose a non-Gemini/Groq model
            const current = this.credentials.defaultModel || '';
            // Only ids the APP itself ever auto-assigns count as auto-defaults
            // (code-review 2026-08-23): the prefix list had grown to include
            // 'openai/gpt-oss-' and 'groq/', which the auto paths NEVER set —
            // they are deliberately pickable in the model selector — so a
            // user's explicit choice was silently replaced with 'natively' the
            // moment they added a key, contradicting groqModels.ts's "we do
            // not silently reroute a model the user picked deliberately".
            // Auto-assigned ids, past and present: the gemini defaults, the
            // historical Groq fallbacks (llama-3.3, scout — both retired,
            // which is exactly why sitting on them must not be treated as a
            // choice), the former Groq default qwen/qwen3.6-27b (retired
            // 2026-09-14) and the current one, qwen/qwen3.8-27b.
            const AUTO_ASSIGNED_MODEL_IDS = new Set([
                'gemini', 'llama',
                'llama-3.3-70b-versatile',
                'meta-llama/llama-4-scout-17b-16e-instruct',
                'qwen/qwen3.6-27b',
                'qwen/qwen3.8-27b',
            ]);
            const isAutoDefault = !current
                || current.startsWith('gemini-')
                || AUTO_ASSIGNED_MODEL_IDS.has(current);
            if (isAutoDefault) {
                this.credentials.defaultModel = 'natively';
                console.log('[CredentialsManager] Auto-set default model to natively');
            }

            // Auto-promote natively STT if still on 'none' or the default Google STT
            if (!this.credentials.sttProvider || this.credentials.sttProvider === 'none' || this.credentials.sttProvider === 'google') {
                this.credentials.sttProvider = 'natively';
                console.log('[CredentialsManager] Auto-set STT provider to natively');
            }

            // Same promotion for the managed reranker, so a pasted key makes
            // Natively the active provider for generation, speech, embeddings
            // and reranking alike. (Embeddings need nothing here — the resolver
            // already probes Natively FIRST whenever a key exists, and pinning
            // embeddingMode:'manual' would replace that preference with "Natively
            // or nothing", deleting the fallback chain.)
            this.setRerankerProviderIfManaged('natively', 'Natively key stored');
        } else {
            // Key cleared — revert natively-auto-set defaults back to safe fallbacks
            this.applyNativelyAutoDefaultRevert('Natively key cleared');
        }

        const persisted = this.saveCredentials();
        console.log('[CredentialsManager] Natively API Key updated');
        return persisted;
    }

    public getPreferredModel(provider: PreferredModelProvider): string | undefined {
        const key = `${provider}PreferredModel` as keyof StoredCredentials;
        return this.credentials[key] as string | undefined;
    }

    public setPreferredModel(provider: PreferredModelProvider, modelId: string): boolean {
        if (this.refuseWriteWhileDegraded('set preferred model')) return false;
        const key = `${provider}PreferredModel` as keyof StoredCredentials;
        (this.credentials as any)[key] = modelId;
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] ${provider} preferred model set to: ${modelId}`);
        return persisted;
    }

    public saveCustomProvider(provider: CustomProvider): boolean {
        if (this.refuseWriteWhileDegraded('save custom provider')) return false;
        if (!this.credentials.customProviders) {
            this.credentials.customProviders = [];
        }
        // Check if exists, update if so
        const index = this.credentials.customProviders.findIndex(p => p.id === provider.id);
        if (index !== -1) {
            this.credentials.customProviders[index] = provider;
        } else {
            this.credentials.customProviders.push(provider);
        }
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Custom Provider '${provider.name}' saved`);
        return persisted;
    }

    public deleteCustomProvider(id: string): boolean {
        if (this.refuseWriteWhileDegraded('delete custom provider')) return false;
        if (!this.credentials.customProviders) return true;
        this.credentials.customProviders = this.credentials.customProviders.filter(p => p.id !== id);
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Custom Provider '${id}' deleted`);
        return persisted;
    }

    public getCurlProviders(): CurlProvider[] {
        return this.credentials.curlProviders || [];
    }

    /**
     * EVERY user-configured custom provider, from both stores.
     *
     * There are two, for historical reasons: `customProviders` (legacy) and
     * `curlProviders`. The shipping Settings UI writes exclusively to the
     * second — `save-custom-provider` calls saveCurlProvider — so on any
     * install configured with the current app, `customProviders` is EMPTY.
     *
     * Consumers that read only one store therefore answer questions about a
     * list the user's providers are not in. That is not hypothetical: reading
     * `customProviders` alone made anyVisionProviderConfigured() return false
     * for a provider explicitly marked multimodal, and vision_only mode then
     * refused every screenshot with "no vision provider configured". Use this
     * accessor for any question about what the user has configured.
     *
     * (ipcHandlers spreads the two lists inline in several places; those are
     * correct, just duplicated — they can migrate to this accessor.)
     */
    public getAllCustomProviders(): CustomProvider[] {
        return [
            ...(this.credentials.curlProviders || []),
            ...(this.credentials.customProviders || []),
        ] as CustomProvider[];
    }

    public saveCurlProvider(provider: CurlProvider): boolean {
        if (this.refuseWriteWhileDegraded('save curl provider')) return false;
        if (!this.credentials.curlProviders) {
            this.credentials.curlProviders = [];
        }
        const index = this.credentials.curlProviders.findIndex(p => p.id === provider.id);
        if (index !== -1) {
            this.credentials.curlProviders[index] = provider;
        } else {
            this.credentials.curlProviders.push(provider);
        }
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Curl Provider '${provider.name}' saved`);
        return persisted;
    }

    public deleteCurlProvider(id: string): boolean {
        if (this.refuseWriteWhileDegraded('delete curl provider')) return false;
        if (!this.credentials.curlProviders) return true;
        this.credentials.curlProviders = this.credentials.curlProviders.filter(p => p.id !== id);
        const persisted = this.saveCredentials();
        console.log(`[CredentialsManager] Curl Provider '${id}' deleted`);
        return persisted;
    }

    // ── Free Trial ─────────────────────────────────────────────
    public getTrialToken(): string | undefined {
        return this.credentials.trialToken;
    }

    public getTrialExpiresAt(): string | undefined {
        return this.credentials.trialExpiresAt;
    }

    public getTrialStartedAt(): string | undefined {
        return this.credentials.trialStartedAt;
    }

    public getTrialClaimed(): boolean {
        return this.credentials.trialClaimed === true;
    }

    public getTrialEndedAt(): string | undefined {
        return this.credentials.trialEndedAt;
    }

    /**
     * The trial is over (the server said so, or the trial clock passed its
     * expiry). Memory always, disk only on a healthy store, as setTrialToken
     * does. A no-op without a trial, or once already marked.
     */
    public markTrialEnded(): void {
        if (!this.credentials.trialToken || this.credentials.trialEndedAt) return;
        this.credentials.trialEndedAt = new Date().toISOString();
        console.log('[CredentialsManager] Trial marked ended');
        this.saveSoon('persist trial ended');
    }

    public getTrialClockMs(): number | undefined {
        const v = this.credentials.trialClockMs;
        return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    }

    /** Memory always, disk only on a healthy store. The caller spaces the writes. */
    public setTrialClockMs(ms: number): void {
        if (!this.credentials.trialToken || !Number.isFinite(ms)) return;
        this.credentials.trialClockMs = ms;
        this.saveSoon('persist trial clock');
    }

    /** What the pending save is for, while there is one. */
    private saveSoonPending: string | null = null;
    /**
     * Save on the next turn of the event loop, not inside the caller. The trial
     * clock and the trial-ended mark are written from proAccess.isProOrTrialActive,
     * which sits on the live-answer and MCP request paths; a full encrypt and
     * write there (slow under antivirus on Windows) held those up. Several
     * calls before it runs make one write of the latest state. Memory is
     * already updated, so every read sees the new value at once.
     */
    private saveSoon(op: string): void {
        if (this.saveSoonPending) return;
        this.saveSoonPending = op;
        setTimeout(() => this.savePending(), 0);
    }

    private savePending(): void {
        const op = this.saveSoonPending;
        if (!op) return;
        this.saveSoonPending = null;
        try {
            if (this.refuseWriteWhileDegraded(op)) return;
            this.saveCredentials();
        } catch (e: any) {
            console.warn(`[CredentialsManager] ${op} failed:`, e?.message || e);
        }
    }

    /**
     * Store a started trial.
     *
     * Returns whether the token reached DISK, which is not the same as whether
     * the trial works. The two are separated because a trial is unlike every
     * other credential here: the server has already burned this machine's
     * one-per-HWID row by the time we are called, so a write we cannot perform
     * must not also throw the trial away.
     *
     * What this used to do — `if (refuseWriteWhileDegraded(...)) return;` — was
     * the exact shape of the "I pressed Start and got no trial" reports. In a
     * degraded session (unreadable keyring, or this launch holding a different
     * encryption key) it returned BEFORE assigning, so the token never reached
     * memory either. `trial:start` ignored the void return and answered ok, the
     * renderer then polled `trial:status`, CredentialsManager had no token, and
     * the user was left with a spent trial and no sign of it.
     *
     * So: memory ALWAYS gets the token, disk only when the store is healthy.
     * Memory-only still gives a working trial for this session, and the caller
     * is told it will not survive a restart. The degraded guard still gates the
     * WRITE, which is the part that could clobber intact stored keys with a
     * partially-loaded object — that protection is untouched.
     */
    public setTrialToken(token: string, expiresAt: string, startedAt: string): { persisted: boolean } {
        this.credentials.trialToken = token;
        this.credentials.trialExpiresAt = expiresAt;
        this.credentials.trialStartedAt = startedAt;
        this.credentials.trialClaimed = true;
        // A new trial starts its own clock at the server's start time.
        delete this.credentials.trialEndedAt;
        const startedMs = Date.parse(startedAt);
        if (Number.isFinite(startedMs)) this.credentials.trialClockMs = startedMs;
        else delete this.credentials.trialClockMs;

        if (this.refuseWriteWhileDegraded('persist trial token')) {
            console.warn('[CredentialsManager] Trial token held in MEMORY ONLY — the credential store is degraded, '
                + 'so this trial will not survive a restart. It remains valid on the server: pressing Start again '
                + 'from a healthy session re-issues the same trial (the API is idempotent per hardware id).');
            return { persisted: false };
        }

        const persisted = this.saveCredentials();
        if (persisted) {
            console.log('[CredentialsManager] Trial token stored, expires:', expiresAt);
        } else {
            console.error('[CredentialsManager] Trial token could NOT be written to disk. It is live for this '
                + 'session only; the server still holds the trial and will re-issue the same one.');
        }
        return { persisted };
    }

    public clearTrialToken(): void {
        if (this.refuseWriteWhileDegraded('clear trial token')) return;
        delete this.credentials.trialToken;
        delete this.credentials.trialExpiresAt;
        delete this.credentials.trialStartedAt;
        delete this.credentials.trialEndedAt;
        delete this.credentials.trialClockMs;
        // trialClaimed intentionally NOT cleared — keeps start card hidden after token wipe
        this.saveCredentials();
        console.log('[CredentialsManager] Trial token cleared');
    }

    /**
     * Remember that this device has had its free trial, without holding one.
     * The automatic start (src/lib/trial/autoTrial.mjs) calls this when the
     * server says the trial is already used: with no card left to record that
     * answer, this flag is what stops the next meeting asking again and lets
     * the Natively API card take the trial's place.
     *
     * Memory always, disk only on a healthy store, as setTrialToken does: a
     * degraded session then still stops asking, and the next healthy launch
     * asks once more and writes the answer.
     */
    public markTrialClaimed(): { changed: boolean; persisted: boolean } {
        if (this.credentials.trialClaimed === true) return { changed: false, persisted: true };
        this.credentials.trialClaimed = true;
        if (this.refuseWriteWhileDegraded('persist trial claimed')) return { changed: true, persisted: false };
        return { changed: true, persisted: this.saveCredentials() };
    }

    /**
     * Forget that this device ever took a free trial: token, expiry, start AND the
     * claimed flag that clearTrialToken deliberately keeps. Only the one-time trial
     * campaign (src/lib/trialCampaign.mjs) calls this; every other path must keep
     * the flag so the start card stays hidden.
     *
     * `persisted` is false while the credential store is degraded or the write
     * failed, so the caller can retry next launch instead of recording a reset that
     * did not happen. Nothing to clear counts as persisted, but ONLY on a healthy
     * store: a degraded one decrypted nothing, so an empty memory says nothing
     * about what the file still holds.
     */
    public resetTrialClaim(): { persisted: boolean } {
        if (this.refuseWriteWhileDegraded('reset trial claim')) return { persisted: false };
        const c = this.credentials;
        const hadAny = c.trialToken !== undefined || c.trialExpiresAt !== undefined
            || c.trialStartedAt !== undefined || c.trialClaimed !== undefined;
        if (!hadAny) return { persisted: true };
        delete c.trialToken;
        delete c.trialExpiresAt;
        delete c.trialStartedAt;
        delete c.trialClaimed;
        delete c.trialEndedAt;
        delete c.trialClockMs;
        const persisted = this.saveCredentials();
        console.log(persisted
            ? '[CredentialsManager] Trial claim reset (trial campaign)'
            : '[CredentialsManager] Trial claim reset in memory but NOT written to disk; will retry next launch');
        return { persisted };
    }

    public clearAll(): void {
        this.saveSoonPending = null;
        this.scrubMemory();
        // The app goes on with an empty store: what is saved from here on is meant.
        this.scrubbed = false;
        this.keyringNotRead = false;
        this.storedSetUnknown = false;
        if (fs.existsSync(CREDENTIALS_PATH)) {
            throughLockSync(() => fs.unlinkSync(CREDENTIALS_PATH));
        }
        const plaintextPath = CREDENTIALS_PATH + '.json';
        if (fs.existsSync(plaintextPath)) {
            fs.unlinkSync(plaintextPath);
        }
        // App-managed fallback + its salt, and the cached derived key.
        this.removeFallbackFile();
        try {
            if (fs.existsSync(SALT_PATH)) fs.unlinkSync(SALT_PATH);
        } catch (err) {
            console.warn('[CredentialsManager] Could not remove device salt:', err);
        }
        this.fallbackKey = undefined;
        console.log('[CredentialsManager] All credentials cleared');
    }

    /**
     * Scrub all API keys from memory to minimize exposure window.
     * Called on app quit and credential clear.
     *
     * Nothing is saved after it: the app still runs for a moment while it quits,
     * and a trial-clock save or a token refresh that landed then wrote the emptied
     * set over every stored key. A save already waiting for its turn goes first.
     */
    public scrubMemory(): void {
        this.savePending();
        this.scrubbed = true;
        // Overwrite each string field with empty before discarding
        for (const key of Object.keys(this.credentials) as (keyof StoredCredentials)[]) {
            const val = this.credentials[key];
            if (typeof val === 'string') {
                (this.credentials as any)[key] = '';
            }
        }
        this.credentials = {};
        console.log('[CredentialsManager] Memory scrubbed');
    }

    // =========================================================================
    // Storage (Encrypted)
    // =========================================================================

    /**
     * True when credentials can actually be written to disk so they survive a
     * restart — via EITHER the OS keyring (safeStorage) OR the app-managed AES
     * fallback. The fallback only needs a writable userData dir, which is
     * effectively always true, so the only way this returns false is a genuinely
     * unwritable disk. Callers (the STT-key save handlers) use it to decide whether
     * to warn the user; with the fallback in place that warning is now rare.
     */
    public isPersistenceAvailable(): boolean {
        try {
            if (safeStorage.isEncryptionAvailable()) return true;
        } catch {
            // fall through to the fallback check
        }
        // Fallback path: usable as long as we can derive a key and write the file.
        try {
            return !!this.getFallbackKey();
        } catch {
            return false;
        }
    }

    /**
     * Load (or create) the per-install 32-byte random salt that anchors the
     * fallback key derivation. Stored as raw bytes at 0600. A fresh, random salt
     * per install is the ONLY machine/install-binding input — see getFallbackKey()
     * for why we deliberately avoid volatile attributes like hostname.
     *
     * Read errors are handled carefully: a *missing* salt (first run) creates one;
     * a *wrong-length* salt (truncated/corrupt, unrecoverable anyway) regenerates;
     * but a *transient* read error (EIO/EACCES on an existing file) FAILS CLOSED —
     * we must not regenerate a salt that would orphan a still-recoverable fallback.
     */
    private getOrCreateDeviceSalt(): Buffer {
        if (fs.existsSync(SALT_PATH)) {
            let existing: Buffer;
            try {
                existing = throughLockSync(() => fs.readFileSync(SALT_PATH));
            } catch (err) {
                // The salt file exists but we couldn't read it right now. Regenerating
                // would permanently strand any existing encrypted fallback, so refuse.
                throw new Error(`device salt exists but is unreadable (transient): ${(err as Error)?.message || err}`);
            }
            if (existing.length === 32) return existing;
            console.warn('[CredentialsManager] Device salt has wrong length; regenerating (existing fallback, if any, becomes unrecoverable)');
            // fall through to regenerate
        }
        const salt = crypto.randomBytes(32);
        const tmp = SALT_PATH + '.tmp';
        fs.writeFileSync(tmp, salt, { mode: 0o600 });
        throughLockSync(() => fs.renameSync(tmp, SALT_PATH));
        return salt;
    }

    /**
     * Derive (once) and memoize the AES key for the app-managed fallback.
     *
     * Key-material composition:
     *   - Stable domain/version tag (`'natively-credential-fallback-v1'`) so a
     *     future KDF migration can rotate without colliding with old keys.
     *   - The per-install RANDOM 32-byte salt from SALT_PATH — this is the SOLE
     *     machine/install binding. It never leaves this box and differs per
     *     install, so a copied or cloud-synced fallback file is still useless
     *     elsewhere.
     *
     * Deliberately omitted (would only add fragility):
     *   - `process.platform` — is a constant on a given machine; adds no
     *     entropy. Including it would risk breaking the fallback if Electron's
     *     platform reporting ever drifts (e.g. Linux container reporting a
     *     different `process.platform` than the host).
     *   - `os.hostname()` — flips with Wi-Fi/DHCP/mDNS `.lan`↔`.local` and
     *     machine renames. Would silently orphan the fallback on a rename.
     *   - `os.userInfo().username` — can change with admin/SSH contexts.
     *   - `app.getPath('userData')` — moves when the disguise feature calls
     *     `app.setName()`.
     */
    private getFallbackKey(): Buffer {
        if (this.fallbackKey) return this.fallbackKey;
        const salt = this.getOrCreateDeviceSalt();
        const materialParts = [
            'natively-credential-fallback-v1', // stable domain/version tag
        ];
        this.fallbackKey = deriveFallbackKey(materialParts, salt);
        return this.fallbackKey;
    }

    /**
     * Persist the in-memory credentials. Prefers the OS keyring (safeStorage); when
     * that is unavailable, falls back to an app-managed AES-256-GCM file so keys
     * still survive a restart (the fix for "STT keys reset to none"). Returns true
     * when the write reached disk by either path, false only when even the fallback
     * write threw (a genuinely unwritable disk). The STT-key handlers use the return
     * to decide whether to warn.
     */
    private saveCredentials(): boolean {
        if (this.scrubbed) {
            console.warn('[CredentialsManager] Not saved: the app is quitting and the keys are already out of memory');
            return false;
        }
        // REFUSE to write over a keyring file we could not read at load.
        // `this.credentials` is empty-or-partial in that state, and this method
        // serializes the whole object, so writing would replace intact stored
        // keys with nothing. The read failure may well be transient (locked
        // keychain, denied prompt, unsynced roaming profile), so the file is
        // preserved for the next launch instead. See `keyringUnreadable`.
        //
        // Returns false — the same contract as an unwritable disk — so the STT
        // key handlers surface a real error rather than a false "Saved".
        // ...UNLESS the failure has already been classified permanent. Three
        // separate cold starts have each failed to read it, so "wait for a healthy
        // launch" has stopped being advice and become a dead end. At that point
        // refusing the write leaves the user with no way to use the app at all,
        // which is strictly worse than overwriting a file nothing can read.
        // Same contract as keyringUnreadable, on the earlier signal: a session
        // provably holding a different key must not replace the file, whether or
        // not it ever attempted a decrypt. reentryRequired is honoured here too —
        // once the store is classified unrecoverable, refusing writes only leaves
        // the user with no way to use the app.
        if (this.keyMismatchWouldDestroy() && !this.reentryRequired) {
            console.error(
                '[CredentialsManager] Refusing to save: this session holds a different encryption key than the one '
                + 'that wrote the stored credentials, so saving would replace a file this session could never have '
                + 'read. RECOVERY: start the app the same way it was started when the credentials were saved.',
            );
            return false;
        }
        if (this.keyringUnreadable && !this.reentryRequired) {
            console.error(
                '[CredentialsManager] Refusing to save: the stored credential file could not be read this '
                + 'session, so saving would overwrite it with an incomplete set. RECOVERY: quit and reopen the '
                + 'app with your keychain unlocked (on Windows, signed in to the profile that saved the keys) — '
                + 'a launch that can read the file clears this automatically and nothing is lost.',
            );
            return false;
        }
        const wasReentry = this.reentryRequired;
        const persisted = this.writeCredentials();
        if (persisted && wasReentry) {
            // The re-entered value is on disk under a freshly written keyring item.
            // Clear the degraded state so the rest of the session behaves normally
            // and the banner drops immediately rather than after a restart.
            this.keyringUnreadable = false;
            this.keyIdentityMismatch = false;
            this.clearDecryptFailCount();
            console.log('[CredentialsManager] Re-entered credentials persisted — degraded state cleared');
        }
        // Every writer of the AI or speech choice ends here: one setting_changed per
        // route this write moved. Reads the stored fields; never throws.
        if (persisted) {
            routeTelemetry()?.tellRoutes(this.routeFields());
            tellSetupChanged();
        }
        return persisted;
    }

    /** The stored route fields as they are, never through a getter (getSttProvider saves). */
    private routeFields(): { defaultModel?: string; sttProvider?: string; customProviders?: CustomProvider[]; curlProviders?: CurlProvider[] } {
        const c = this.credentials || {};
        return { defaultModel: c.defaultModel, sttProvider: c.sttProvider, customProviders: c.customProviders, curlProviders: c.curlProviders };
    }

    /**
     * Reject a mutation BEFORE it touches `this.credentials`.
     *
     * 21 of the setters on this class are `void` — they mutate in-memory state,
     * call saveCredentials(), and discard the result. Before the degraded-store
     * guard existed, saveCredentials() effectively always succeeded, so that was
     * harmless. Now it can refuse, and a `void` setter would leave the in-memory
     * value diverged from disk: Settings would show a key as saved that vanishes
     * on restart, and worse, CodexOAuthService caches its own copy of a rotated
     * refresh token in memory — so an unpersisted rotation reads as fine until
     * the next launch forces a re-auth.
     *
     * Every setter therefore calls this FIRST and returns without mutating when
     * it says no. Rejecting before the mutation (rather than reporting after) is
     * what keeps memory and disk in agreement on every path, including the ones
     * that cannot report a failure.
     */
    /**
     * The canary refuses a write ONLY when this session also has nothing loaded.
     *
     * The flag says "my key is not the key that wrote the file". On its own that
     * is not a reason to refuse: a session can legitimately hold a different key
     * and still have a perfectly good credential set — the app-managed fallback
     * exists for exactly that, and `preferFallbackThisLoad` (keyring read SKIPPED
     * because the fallback is newer) reaches write time with keyringUnreadable
     * false and writes allowed. Blanket-refusing on the flag alone would have
     * broken those sessions, which is a worse bug than the one being fixed.
     *
     * What must never happen is replacing a file this session could not read with
     * an EMPTY set. That is the conjunction below, and it is also exactly the
     * shape of the observed outage: keyring unreadable, no fallback, credentials
     * empty, and a startup token-write about to overwrite it.
     */
    private keyMismatchWouldDestroy(): boolean {
        return this.keyIdentityMismatch && Object.keys(this.credentials).length === 0;
    }

    private refuseWriteWhileDegraded(op: string): boolean {
        if (this.scrubbed) {
            console.warn(`[CredentialsManager] "${op}" not applied: the app is quitting and the keys are already out of memory`);
            return true;
        }
        if (!this.keyringUnreadable && !this.keyMismatchWouldDestroy()) return false;
        // Permanent failure: the user is re-entering by hand and must be allowed
        // to. Mirrors the same escape hatch in saveCredentials() — the two have to
        // agree or the setter would reject a mutation the save would have accepted.
        if (this.reentryRequired) return false;
        // The two degraded states need DIFFERENT recovery advice. "Unlock your
        // keychain" is useless when the keychain is unlocked and simply handed
        // this launch a different key — the user has to start the app the way it
        // was started when the credentials were saved.
        console.error(
            this.keyMismatchWouldDestroy()
                ? `[CredentialsManager] Refusing "${op}": this session holds a different encryption key than the `
                  + 'one that wrote the stored credentials, so the change was NOT applied and the stored file is '
                  + 'untouched. RECOVERY: start the app the same way it was started when the credentials were '
                  + 'saved (an automated/test launcher and a normal launch do not share a key).'
                : `[CredentialsManager] Refusing "${op}": the stored credential file could not be read this session. `
                  + 'The change was NOT applied in memory either, so what you see still matches what is on disk. '
                  + 'RECOVERY: quit and reopen the app with your keychain unlocked (on Windows, signed in to the '
                  + 'profile that saved the keys).',
        );
        return true;
    }

    /** The actual write. Split from saveCredentials() so the degraded check has
     *  exactly one home and cannot be bypassed by a future caller. */
    private writeCredentials(preserveFallback = false): boolean {

        // Try the OS keyring first. When safeStorage is available, this is the
        // preferred path. On Windows the underlying DPAPI can still throw after
        // isEncryptionAvailable() returns true (e.g. policy restrictions, roaming
        // profiles) — we must catch that and fall through to the app-managed
        // fallback instead of returning false, otherwise keys are silently lost
        // on restart (the bug reported for Deepgram and other STT keys).
        try {
            // R-10: while the two stores are ambiguous the keyring file is the ONLY
            // remaining copy of whatever it holds that the fallback does not. Writing
            // over it — which this branch does unconditionally — is what destroyed the
            // user's current credentials after a whole-profile restore. Skip to the
            // fallback branch, which is additionally stopped from calling
            // removeKeyringFile(), so BOTH files survive.
            // The same goes for a keyring file nothing read (keyringNotRead).
            if (safeStorage.isEncryptionAvailable() && !this.credentialStoresAmbiguous && !this.keyringNotRead) {
                const data = JSON.stringify(this.credentials);
                const encrypted = safeStorage.encryptString(data);
                const tmpEnc = CREDENTIALS_PATH + '.tmp';
                fs.writeFileSync(tmpEnc, encrypted);
                throughLockSync(() => fs.renameSync(tmpEnc, CREDENTIALS_PATH));
                // Record that these exact bytes are OURS, so a later unreadable
                // load can tell a transient decrypt failure from a foreign file.
                this.stampProvenance('enc', Buffer.from(encrypted));
                // Paired with the hash above so the canary always describes the key
                // that wrote THIS file — that pairing is what makes the mismatch
                // check below trustworthy.
                this.stampKeyCanary();
                // Keyring is the source of truth now — drop any stale fallback file.
                //
                // EXCEPT during a recovery re-key. There, the keyring item we just
                // wrote is UNPROVEN: this session reached here precisely because
                // the previous item would not decrypt, and encryptString succeeding
                // says nothing about whether a FUTURE cold start can read it back
                // (issue #322 is an ACL/signing-context mismatch, and the write side
                // never fails). Deleting the fallback here would bet the user's only
                // remaining readable copy on that assumption. Keep it until a real
                // cold-start decrypt proves the keyring readable — that path, below
                // in loadCredentials(), is what finally removes it.
                if (!preserveFallback) this.removeFallbackFile();
                return true;
            }
        } catch (keyringErr) {
            // Keyring write failed — don't give up yet. Try the fallback below.
            // Whitelist `message` only: on Windows, DPAPI exceptions can include
            // user SIDs and profile paths, which we don't want in any downstream
            // log scraper.
            console.warn('[CredentialsManager] Keyring save failed, trying app-managed fallback:', (keyringErr as Error)?.message ?? String(keyringErr));
        }

        // OS keyring unavailable or threw — use the app-managed encrypted fallback so the
        // key is not silently lost on restart. Weaker than the keyring (see
        // credentialFallbackCrypto.ts) but never plaintext at rest.
        try {
            const blob = encryptCredentialBlob(JSON.stringify(this.credentials), this.getFallbackKey());
            const tmpFb = FALLBACK_PATH + '.tmp';
            fs.writeFileSync(tmpFb, blob, { mode: 0o600 });
            throughLockSync(() => fs.renameSync(tmpFb, FALLBACK_PATH));
            this.stampProvenance('fallback', Buffer.from(blob));
            if (this.credentialStoresAmbiguous || this.keyringNotRead) this.stampUnion(Buffer.from(blob));
            // Stale keyring file is now out of sync (the fallback has the latest
            // credentials). Remove it so loadCredentials() does not find it on
            // next startup and treat the old keyring data as authoritative —
            // otherwise the just-saved key would be silently overwritten by the
            // stale keyring contents when loadCredentials() deletes the fallback.
            if (this.credentialStoresAmbiguous) {
                console.warn('[CredentialsManager] Saved to the app-managed fallback and left the keyring file untouched '
                    + '(both credential stores are present and neither can be proven newer). '
                    + 'RECOVERY: if your keys look out of date, quit the app and delete credentials.fallback.enc from the '
                    + 'user-data directory — the keyring file still holds the other set.');
            } else if (this.keyringNotRead) {
                console.warn('[CredentialsManager] Saved to the app-managed fallback. The keyring file was not read this session '
                    + '(the OS keyring was unavailable at launch) and is left as it is: a launch that can read it has both.');
            } else {
                this.removeKeyringFile();
                console.warn('[CredentialsManager] OS keyring unavailable; saved via app-managed encrypted fallback (machine-bound, will survive restart)');
            }
            return true;
        } catch (error) {
            console.error('[CredentialsManager] Failed to save credentials:', (error as Error)?.message ?? String(error));
            return false;
        }
    }

    /** Remove the app-managed fallback file (best-effort). */
    private removeFallbackFile(): void {
        try {
            if (fs.existsSync(FALLBACK_PATH)) {
                throughLockSync(() => fs.unlinkSync(FALLBACK_PATH));
                // Drop its provenance too, or a file restored later at the same
                // path would still look like ours.
                this.clearProvenance('fallback');
            }
        } catch (err) {
            console.warn('[CredentialsManager] Could not remove fallback credential file:', err);
        }
    }

    /**
     * Remove the stale OS keyring credential file (best-effort).
     * Called when the keyring write failed and we fell back to the app-managed
     * fallback — the old keyring file contains stale credentials and would
     * be treated as authoritative by loadCredentials() on next startup,
     * silently discarding the just-saved keys.
     */
    private removeKeyringFile(): void {
        try {
            if (fs.existsSync(CREDENTIALS_PATH)) {
                throughLockSync(() => fs.unlinkSync(CREDENTIALS_PATH));
                this.clearProvenance('enc');
                console.log('[CredentialsManager] Removed keyring credential file');
            }
        } catch (err) {
            console.warn('[CredentialsManager] Could not remove keyring credential file:', err);
        }
    }

    /** Remove any leftover legacy plaintext credential file (security invariant). */
    private removePlaintextFile(): void {
        const plaintextPath = CREDENTIALS_PATH + '.json';
        if (fs.existsSync(plaintextPath)) {
            try {
                fs.unlinkSync(plaintextPath);
                console.log('[CredentialsManager] Removed plaintext credential file');
            } catch (cleanupErr) {
                console.warn('[CredentialsManager] Could not remove plaintext credential file:', cleanupErr);
            }
        }
    }

    /**
     * Deliberately discard an unreadable keyring file and start fresh.
     *
     * Kept explicit and user-initiated because it destroys whatever the
     * unreadable file held — the automatic behaviour is always to preserve it,
     * since the read failure is often transient.
     *
     * NOT YET WIRED TO ANY UI. There is deliberately no IPC handler for this: a
     * one-click "wipe my credentials" is the wrong first thing to hand someone
     * whose keychain is merely locked, and the recovery that loses nothing is a
     * restart. It exists so the escape hatch is a decision already made (and
     * tested) if a support case ever needs it. `isCredentialStoreDegraded()` is
     * the read-only half and is the one to surface first if this state ever
     * shows up in the wild — a Settings banner explaining why saving is off.
     */
    public resetDegradedCredentialStore(): void {
        // BOTH signals, or the reset is a half-reset: clearing keyringUnreadable
        // while leaving keyIdentityMismatch latched left writes refused after an
        // explicit user request to discard the file — caught by the existing
        // degraded-store guard test, which is exactly what it is there for.
        if (!this.keyringUnreadable && !this.keyIdentityMismatch) return;
        console.warn('[CredentialsManager] Discarding the unreadable keyring file at explicit user request');
        this.removeKeyringFile();
        this.keyringUnreadable = false;
        // The discarded file's canary described a key we are deliberately walking
        // away from; keeping it would re-latch the mismatch on the next load.
        this.keyIdentityMismatch = false;
        try {
            const prov = this.readProvenance();
            delete prov.keyCanary;
            this.writeProvenance(prov);
        } catch { /* best-effort, same as every other provenance write */ }
    }

    /** True when the credential store could not be read this session and writes are being refused. */
    public isCredentialStoreDegraded(): boolean {
        return this.keyringUnreadable || this.keyMismatchWouldDestroy();
    }

    /**
     * True while refuseWriteWhileDegraded() turns every change away. A setter that
     * answered `false` then changed nothing, in memory either; one that answered
     * `false` while this is false holds the change until the app is closed (the
     * disk could not be written).
     */
    public refusesWrites(): boolean {
        return this.scrubbed || (this.isCredentialStoreDegraded() && !this.reentryRequired);
    }

    private loadCredentials(): void {
        // True when the keyring reported itself AVAILABLE but the keyring file
        // still failed to decrypt/parse. Distinct from "keyring unavailable":
        // an unavailable keyring is a stable platform state, whereas a failed
        // decrypt may be transient, so the two lead to different write-back
        // behaviour in step 2. See the migrate-up comment there.
        let keyringReadFailed = false;
        // Recomputed from scratch on every load (init() may run more than once).
        this.keyringUnreadable = false;
        this.credentialStoresAmbiguous = false;
        this.keyringNotRead = false;
        this.storedSetUnknown = false;
        this.keyringFileHeld = null;
        this.scrubbed = false;
        // KEY IDENTITY, checked BEFORE anything can be written.
        //
        // Every other protection here reacts to a decrypt that was attempted and
        // failed. That is one step too late for a session which writes before it
        // reads — setPhoneMirrorToken on startup, for instance — because by then
        // the file it could never have read has already been replaced. The canary
        // answers "is my key the key that wrote this?" without needing to touch
        // the credential file at all.
        this.keyIdentityMismatch = false;
        try {
            if (fs.existsSync(CREDENTIALS_PATH) && this.probeKeyIdentity() === 'different') {
                this.keyIdentityMismatch = true;
                console.warn(
                    '[CredentialsManager] This session\'s encryption key is NOT the key that wrote the stored '
                    + 'credential file — saves are DISABLED so it cannot be overwritten. The file is intact and a '
                    + 'launch holding the original key will read it normally. This is usually the app being started '
                    + 'a different way than it was when the credentials were saved (an automated/test launcher, a '
                    + 'different signing context, or a second copy of the app).',
                );
            }
        } catch { /* probe is advisory; never let it break a load */ }
        // R-10: prefer the newer fallback for THIS load without deleting anything.
        let preferFallbackThisLoad = false;
        try {
            // 1) Encrypted keyring file is authoritative when the keyring is available.
            //    However, if a previous saveCredentials() hit the fallback path AND the
            //    stale-keyring cleanup failed (rare — locked file, permissions, etc.),
            //    the on-disk keyring is stale relative to the fallback we just wrote.
            //    Reading it would silently discard the fresh fallback. Detect this via
            //    mtimes: when the fallback is newer than the keyring, drop the keyring
            //    before loading.
            //
            //    Caveat: this check assumes that any legitimate round-trip through
            //    the keyring path leaves the keyring mtime >= fallback mtime (the
            //    fallback is removed by removeFallbackFile() on line ~1035 immediately
            //    after a keyring load). It will mis-fire in two scenarios:
            //      (a) backup-restore copies a stale fallback next to a current keyring
            //          — the fallback is newer (from the restore time) but contains
            //          STALE data from another machine. This is rare; the user will
            //          re-enter the key on first save.
            //      (b) cross-machine copy where both files share a salt (impossible —
            //          SALT_PATH is machine-bound via os.userInfo/MachineGuid, so a
            //          cross-machine fallback cannot decrypt anyway).
            //    Both edge cases are bounded and recoverable; the worst outcome is a
            //    single re-entry of the affected credential.
            if (fs.existsSync(CREDENTIALS_PATH)) {
                let keyringAvailable = false;
                try { keyringAvailable = safeStorage.isEncryptionAvailable(); } catch { keyringAvailable = false; }
                this.keyringNotRead = !keyringAvailable;

                if (keyringAvailable && fs.existsSync(FALLBACK_PATH)) {
                    try {
                        const keyringMtime = fs.statSync(CREDENTIALS_PATH).mtimeMs;
                        const fallbackMtime = fs.statSync(FALLBACK_PATH).mtimeMs;
                        // The fallback's mtime reflects the LAST time a saveCredentials()
                        // completed its atomic rename. If the keyring is older than the
                        // fallback, the only way that can happen on a healthy machine is
                        // a saveCredentials() that hit the fallback path because the
                        // keyring write threw (rare — DPAPI policy/roaming profile), or a
                        // one-time migration when isEncryptionAvailable() flipped back
                        // from false to true (in which case the migrate-up branch at line
                        // ~1067 deletes the fallback immediately after re-writing the
                        // keyring, so this comparison won't see the new mtimes).
                        //
                        // KNOWN MIS-FIRE: a user-side backup-restore that drops a stale
                        // `credentials.fallback.enc` (different machine, different salt)
                        // next to a current `credentials.enc` would trigger this branch.
                        // The fallback would then "win" — but the fallback decrypts with
                        // THIS machine's salt and key material, so decryption would fail
                        // with an auth error (the GCM tag wouldn't verify) and loadCredentials
                        // would log "Failed to read app-managed fallback" and start fresh.
                        // The user would simply re-enter the affected key on next save.
                        // Bounded and recoverable; documented in the comment block above.
                        if (fallbackMtime > keyringMtime) {
                            // R-10: PREFER the fallback for this load; never delete the
                            // keyring file. The "KNOWN MIS-FIRE" note above concluded a
                            // restored fallback was harmless because it "decrypts with
                            // THIS machine's salt ... so decryption would fail". That is
                            // false for a WHOLE-PROFILE restore: getFallbackKey() derives
                            // from a CONSTANT plus a salt stored in the SAME userData
                            // directory as the ciphertext, so salt and blob travel
                            // together and the key re-derives identically. Decryption
                            // SUCCEEDS — and the delete had already destroyed the user's
                            // CURRENT credentials, silently reverting them with no error.
                            //
                            // Provenance (added on main) is a better discriminator than
                            // mtime: if the fallback is provably ours and the keyring is
                            // not, the fallback is authoritative and normal writes may
                            // continue. Only when that is INCONCLUSIVE do we treat the
                            // two stores as ambiguous and stop writing to the keyring.
                            //
                            // PROVENANCE DOES NOT HELP HERE — measured, not assumed.
                            // The obvious improvement is "if the fallback is provably
                            // ours and the keyring is not, the fallback is authoritative"
                            // (fileIsOurs). That is WRONG for precisely the case this
                            // guard exists to protect: a whole-profile restore carries
                            // the provenance record along with the salt and both blobs,
                            // so the RESTORED fallback hashes as ours while the user's
                            // CURRENT keyring — whose record the restore just
                            // overwrote — hashes as foreign. The "decisive" branch then
                            // destroys exactly the credentials we are protecting.
                            // Verified: enabling that narrowing made R-10's repro write
                            // STALE-FROM-BACKUP over the live keyring.
                            //
                            // So mtime-newer is ALWAYS treated as ambiguous: prefer the
                            // fallback for this load, destroy neither store.
                            preferFallbackThisLoad = true;
                            this.credentialStoresAmbiguous = true;
                            console.warn('[CredentialsManager] Fallback is newer than the keyring file and neither can be proven newer in a '
                                + 'trustworthy way; preferring it for this load, preserving BOTH files, and not writing to the keyring this session.');
                        }
                    } catch (statErr) {
                        // statSync failed — proceed with the normal path; if the keyring
                        // is unreadable we'll fall through to the fallback below.
                    }
                }

                if (keyringAvailable && !preferFallbackThisLoad && fs.existsSync(CREDENTIALS_PATH)) {
                    const encrypted = throughLockSync(() => fs.readFileSync(CREDENTIALS_PATH));
                    let keyringSuccess = false;
                    try {
                        const decrypted = safeStorage.decryptString(encrypted);
                        const parsed = JSON.parse(decrypted);
                        if (typeof parsed === 'object' && parsed !== null) {
                            this.credentials = parsed;
                            console.log('[CredentialsManager] Loaded encrypted credentials');
                            keyringSuccess = true;
                        } else {
                            throw new Error('Decrypted credentials is not a valid object');
                        }
                    } catch (keyringReadError) {
                        console.error('[CredentialsManager] Failed to read/decrypt keyring credentials. Falling through to app-managed fallback:', keyringReadError);
                        keyringReadFailed = true;
                    }

                    if (keyringSuccess) {
                        // A cold start just decrypted the keyring item. This is the
                        // ONLY event that proves the keyring is genuinely readable,
                        // so it is the only place allowed to retire the safety net:
                        // it clears the failure history, drops any re-enter banner,
                        // and removes the now-redundant fallback.
                        this.clearDecryptFailCount();
                        // Keyring is authoritative — clean up any stale fallback + plaintext.
                        this.removeFallbackFile();
                        this.removePlaintextFile();
                        return;
                    }
                }
                // Either the keyring is unavailable, or it is available but the file
                // would not decrypt/parse. Both fall through to the app-managed
                // fallback below; `keyringReadFailed` distinguishes them for the
                // migrate-up decision in step 2.
                console.warn(
                    keyringReadFailed
                        ? '[CredentialsManager] Encrypted credentials present but unreadable; trying app-managed fallback'
                        : preferFallbackThisLoad
                            // R-10: the read was SKIPPED, not failed — saying "keyring
                            // unavailable" sent support chasing a problem that does not exist.
                            ? '[CredentialsManager] Keyring read skipped this load (a newer app-managed fallback takes precedence); trying fallback'
                            : '[CredentialsManager] Encrypted credentials present but keyring unavailable; trying app-managed fallback',
                );
                // Classify: transient (wait for a healthy launch) or permanent
                // (stop waiting, ask the user to re-enter). Counted per COLD START,
                // not per decrypt call, so a session that retries internally cannot
                // inflate its way to the threshold. Only counted when the keyring
                // reported itself available — an unavailable keyring is a stable
                // platform state, not a decrypt failure, and must never escalate.
                if (keyringReadFailed) {
                    const failures = this.bumpDecryptFailCount();
                    this.reentryRequired = failures >= DECRYPT_FAIL_PERMANENT_THRESHOLD;
                    console.warn(
                        `[CredentialsManager] Keyring decrypt failure ${failures}/${DECRYPT_FAIL_PERMANENT_THRESHOLD}`
                        + (this.reentryRequired
                            ? ' — treating the stored credentials as unrecoverable; re-entry required.'
                            : ' — still treating this as transient; the file is preserved.'),
                    );
                }
            }

            // 2) App-managed encrypted fallback.
            if (fs.existsSync(FALLBACK_PATH)) {
                try {
                    const blob = throughLockSync(() => fs.readFileSync(FALLBACK_PATH));
                    const decrypted = decryptCredentialBlob(blob, this.getFallbackKey());
                    const parsed = JSON.parse(decrypted);
                    if (typeof parsed === 'object' && parsed !== null) {
                        if (this.credentialStoresAmbiguous) {
                            // R-10: the keyring read was SKIPPED, not failed, so its contents
                            // are still available and may hold keys the fallback has never
                            // seen. Replacing wholesale dropped them from the active set
                            // (measured: a restored fallback holding only geminiApiKey hid
                            // the user's openai and claude keys, and the next save wrote that
                            // reduced set to disk). Union them, fallback winning on conflict.
                            // Not again once the fallback was saved from that union: what it
                            // lacks then, the user has removed since.
                            let keyringSet: StoredCredentials = {};
                            this.keyringFileHeld = this.keyringHeldBy(blob);
                            if (!this.keyringFileHeld) {
                                try {
                                    const bytes = throughLockSync(() => fs.readFileSync(CREDENTIALS_PATH));
                                    const kr = JSON.parse(safeStorage.decryptString(bytes));
                                    if (typeof kr === 'object' && kr !== null) {
                                        keyringSet = kr;
                                        this.keyringFileHeld = sha256(bytes);
                                    }
                                } catch { /* unreadable — the fallback alone is the best we have */ }
                            }
                            // A key bought while the keyring could not be read has ended the
                            // trial that only the keyring's file still holds. Brought back,
                            // it was over at the next launch and took the résumé with it.
                            if (parsed.nativelyApiKey && parsed.nativelyApiKey !== '__trial__' && !parsed.trialToken) {
                                keyringSet = { ...keyringSet, trialToken: undefined, trialExpiresAt: undefined, trialStartedAt: undefined };
                            }
                            this.credentials = { ...keyringSet, ...parsed };
                            console.warn('[CredentialsManager] Both credential stores are present and neither can be proven newer. '
                                + 'Running from their union (app-managed fallback wins on conflict); BOTH files are preserved and '
                                + 'saves will not overwrite the keyring file this session.');
                        } else {
                            this.credentials = parsed;
                            if (this.keyringNotRead) this.keyringFileHeld = this.keyringHeldBy(blob);
                            console.log('[CredentialsManager] Loaded credentials from app-managed fallback');
                        }
                    } else {
                        throw new Error('Fallback credentials is not a valid object');
                    }
                } catch (fbErr) {
                    console.error('[CredentialsManager] Failed to read app-managed fallback — starting fresh:', fbErr);
                    this.credentials = {};
                    // R-10 blocker 1b: "starting fresh" is only safe when there is nothing
                    // left to lose. A fallback that will not decrypt carries NO information,
                    // so it is no evidence the keyring is stale and must not win the mtime
                    // race — recover by reading the keyring we skipped. Refusing instead
                    // would lock the user out of their real credentials on EVERY boot, since
                    // the undecryptable file stays newer forever (the F-703 lockout shape).
                    if (fs.existsSync(CREDENTIALS_PATH)) {
                        let recovered = false;
                        try {
                            const kr = JSON.parse(safeStorage.decryptString(throughLockSync(() => fs.readFileSync(CREDENTIALS_PATH))));
                            if (typeof kr === 'object' && kr !== null) {
                                this.credentials = kr;
                                recovered = true;
                                console.warn('[CredentialsManager] The app-managed fallback could not be decrypted and carries no usable data; '
                                    + 'loaded the encrypted keyring instead. The unreadable fallback is left on disk and is ignored.');
                                // The keyring was just PROVEN readable — same fact the
                                // normal-path success clears the failure history on.
                                // Without this, stale counts made the next transient
                                // failure latch re-entry at an effective threshold of 1.
                                this.clearDecryptFailCount();
                            }
                        } catch { /* keyring unreadable too — fall through to the refusal */ }
                        if (!recovered) {
                            // The keyring genuinely failed a cold-start decrypt (we
                            // tried it directly, and this branch only runs when the
                            // keyring reported itself available) — so it must COUNT
                            // toward DECRYPT_FAIL_PERMANENT_THRESHOLD. The normal bump
                            // is gated on keyringReadFailed, which the prefer path never
                            // sets because it SKIPS the read; without this bump, a
                            // newer-but-undecryptable fallback beside an undecryptable
                            // keyring refused writes on every boot FOREVER with the
                            // re-entry escape hatch permanently out of reach.
                            // Count ONCE per cold start. The normal path already bumped
                            // when it attempted the read itself (keyringReadFailed), so
                            // bumping unconditionally here double-counted a single boot
                            // and latched re-entry after 2 launches instead of 3 —
                            // weakening a threshold that exists to protect a store that
                            // may still come back. Only the PREFER path, which skips the
                            // read and so never sets keyringReadFailed, needs this bump.
                            const failures = keyringReadFailed
                                ? this.readDecryptFailCount()
                                : this.bumpDecryptFailCount();
                            this.reentryRequired = failures >= DECRYPT_FAIL_PERMANENT_THRESHOLD;
                            this.keyringUnreadable = true;
                            console.warn('[CredentialsManager] Neither credential store could be read '
                                + `(keyring decrypt failure ${failures}/${DECRYPT_FAIL_PERMANENT_THRESHOLD}). `
                                + (this.reentryRequired
                                    ? 'Treating the stored credentials as unrecoverable; re-entry is now allowed.'
                                    : 'Saves are disabled this session so the existing keyring file is not overwritten with an empty set.'));
                        }
                        this.credentialStoresAmbiguous = false;
                    }
                }

                // Migrate up: if the keyring is now available, re-persist via safeStorage
                // (saveCredentials prefers the keyring and deletes the fallback).
                //
                // NOT when we got here because the keyring file failed to decrypt.
                // safeStorage.decryptString can throw for reasons that are TRANSIENT
                // and have nothing to do with the file being corrupt — a locked
                // macOS keychain, a denied keychain-access prompt, a roaming DPAPI
                // profile that has not synced yet. Migrating up in that state would
                // overwrite intact keyring data with whatever the fallback holds,
                // which may be older (the staleness guard above only removes the
                // keyring when the fallback is NEWER, so an older fallback reaches
                // here untouched). Silently reverting a user to a previous set of
                // credentials is worse than running this session off the fallback
                // and leaving the keyring alone: the next successful boot recovers
                // everything.
                //
                // Writes are then refused for the rest of the session
                // (`keyringUnreadable` → saveCredentials returns false). Note this
                // has to be a FULL refusal, not "write to the fallback only and
                // leave the keyring alone": the mtime staleness guard at the top of
                // this method removes the keyring whenever the fallback is NEWER, so
                // a fallback-only write would make the NEXT boot delete the very
                // keyring file we are preserving here.
                let keyringNow = false;
                try { keyringNow = safeStorage.isEncryptionAvailable(); } catch { keyringNow = false; }
                if (keyringReadFailed) {
                    this.keyringUnreadable = true;
                    // RECOVERY RE-KEY, gated on PROVENANCE.
                    //
                    // Two states look identical here — keyring present, decrypt
                    // throws, fallback older — and they want opposite handling:
                    //
                    //   (a) a keyring holding STALE/FOREIGN data (a leftover from
                    //       another signing context, or a restored backup). The
                    //       fallback is the real store; re-keying from it heals
                    //       the install and loses nothing.
                    //   (b) a keyring WE wrote, whose decrypt failure is transient
                    //       (locked keychain, denied prompt). Re-keying reverts the
                    //       user to older credentials and destroys the newer ones —
                    //       CredentialDegradedStoreGuard2026_08_05 pins this shut.
                    //
                    // Provenance separates them: we hash every file we write. The
                    // re-key fires ONLY when the fallback is provably ours AND the
                    // keyring provably is not. Absent provenance reads as UNKNOWN,
                    // never as foreign, so a legacy install that predates this file
                    // takes the conservative branch and is left untouched.
                    const fallbackIsOurs = this.fileIsOurs('fallback', FALLBACK_PATH);
                    const keyringIsOurs = this.fileIsOurs('enc', CREDENTIALS_PATH);
                    if (keyringNow && !keyringIsOurs && fallbackIsOurs && Object.keys(this.credentials).length > 0) {
                        // The new keyring item is UNPROVEN until a cold start
                        // decrypts it, so the fallback is kept as the safety net —
                        // see the preserveFallback argument to writeCredentials().
                        const rekeyed = this.writeCredentials(true);
                        console.warn('[CredentialsManager] The keyring file was not written by this install and will not decrypt; '
                            + 're-keyed from the app-managed fallback ' + (rekeyed ? 'successfully' : 'UNSUCCESSFULLY') + '. '
                            + 'The fallback is deliberately preserved until a cold start proves the new keyring item readable.');
                    } else {
                        console.warn('[CredentialsManager] Running from the app-managed fallback because the keyring file would not decrypt. '
                        + 'Leaving the keyring file untouched in case the failure was transient — some recently-saved credentials may be missing '
                        + 'this session, and saves are disabled until a launch that can read it.');
                    }
                } else if (preferFallbackThisLoad) {
                    // R-10: do NOT migrate up on the prefer path. Skipping the keyring
                    // READ leaves keyringReadFailed false, so this branch used to fire and
                    // saveCredentials() re-encrypted the restored fallback straight over
                    // credentials.enc, then deleted the fallback — destroying exactly the
                    // credentials the "don't delete the keyring file" change protects.
                    // Preserving a file while overwriting its contents milliseconds later
                    // is not preservation.
                    console.warn('[CredentialsManager] Running from a newer app-managed fallback; leaving the existing keyring file untouched (no migrate-up).');
                } else if (keyringNow && Object.keys(this.credentials).length > 0) {
                    console.log('[CredentialsManager] Keyring now available — migrating fallback credentials to keyring');
                    this.saveCredentials();
                }
                this.removePlaintextFile();
                return;
            }

            // 3) Nothing stored. Clean up any legacy plaintext file regardless.
            this.removePlaintextFile();
            if (keyringReadFailed) {
                // NOT a fresh install: there IS a keyring file, it just would not
                // decrypt, and there is no fallback to recover from. This is the
                // most dangerous shape of the degraded state — `credentials` is
                // EMPTY, so an unguarded save would replace every stored key with
                // nothing and leave no copy anywhere. Refuse writes and keep the
                // file for a launch that can read it.
                this.keyringUnreadable = true;
                console.warn(
                    '[CredentialsManager] Keyring credentials unreadable and no fallback present — starting with empty '
                    + 'credentials this session. The existing credential file is preserved and saves are DISABLED so it '
                    + 'cannot be overwritten; restart after unlocking your keychain / signing in to your profile.',
                );
            } else if (this.keyringNotRead) {
                this.storedSetUnknown = true;
                console.warn('[CredentialsManager] There are stored credentials, but the OS keyring is unavailable, so they could not be '
                    + 'read. Starting without them; the file is kept. RECOVERY: quit and reopen the app, and allow it to use the keychain.');
            } else {
                console.log('[CredentialsManager] No stored credentials found');
            }
        } catch (error) {
            // The catch-all also lands here with a partial/empty `credentials`
            // while a credential file may still exist on disk. Same reasoning as
            // above: refuse writes rather than risk overwriting it.
            console.error('[CredentialsManager] Failed to load credentials:', error);
            this.credentials = {};
            try {
                if (fs.existsSync(CREDENTIALS_PATH) || fs.existsSync(FALLBACK_PATH)) {
                    this.keyringUnreadable = true;
                    console.warn('[CredentialsManager] A credential file exists but the load failed — saves are DISABLED this session to protect it');
                }
            } catch { /* best-effort */ }
        }
    }
}

/**
 * Sentinel string the renderer sends when the input field is empty post-restart
 * (the #318 fix intentionally does NOT pre-populate masked values) but the key
 * IS on disk. Resolved at call time in main — the raw key never round-trips
 * back into renderer state, so the masked-key regression cannot recur.
 *
 * Centralized here so the renderer can `require` it from the SAME module that
 * resolves it (ipcHandlers.ts) without duplicating the magic string in two
 * places. The renderer pulls the value via preload.ts if needed in the future;
 * for now both sides hard-code the literal and a source-text guard test pins
 * them against drift.
 */
export const USE_STORED_KEY_SENTINEL = '__USE_STORED__';

/**
 * Resolve an STT API key coming from the renderer side, applying the
 * `__USE_STORED__` sentinel → persisted-key substitution and validating that
 * the result is non-empty.
 *
 * Return shape is the IPC contract used by `test-stt-connection`:
 *   - `{ ok: true,  apiKey }`       → caller should use `apiKey` against the provider
 *   - `{ ok: false, error }`       → caller should return this directly to the renderer
 *
 * Pure function (no I/O), so it is unit-testable without spinning up Electron.
 * Refactored out of the inline handler in ipcHandlers.ts to make the sentinel
 * resolution contract independently verifiable (M-1 from the pre-release review).
 */
export function resolveSttTestKey(
    provider: 'groq' | 'openai' | 'deepgram' | 'elevenlabs' | 'azure' | 'ibmwatson' | 'soniox' | 'qwen',
    apiKey: string | undefined | null,
): { ok: true; apiKey: string } | { ok: false; error: string } {
    if (apiKey === USE_STORED_KEY_SENTINEL) {
        const stored = CredentialsManager.getInstance().getStoredSttKeyForProvider(provider);
        if (!stored || !stored.trim()) {
            return {
                ok: false,
                error: 'No API key saved for this provider. Please add one in Settings.',
            };
        }
        apiKey = stored;
    }
    if (!apiKey || !apiKey.trim()) {
        return { ok: false, error: 'No API key provided.' };
    }
    return { ok: true, apiKey: apiKey.trim() };
}
