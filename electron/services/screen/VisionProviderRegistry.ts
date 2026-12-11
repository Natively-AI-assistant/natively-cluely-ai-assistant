// electron/services/screen/VisionProviderRegistry.ts
//
// Builds the ordered VisionProviderConfig[] consumed by VisionProviderFallbackChain.
//
// Each entry knows:
//   - whether the provider is configured (API key, runtime path)
//   - whether the selected model is vision-capable
//   - whether the data scope policy allows screenshots
//   - how to invoke the provider with an optimized image + prompt
//
// The invocation lives in adapter functions that call into LLMHelper. We
// intentionally lazy-import LLMHelper so tests can replace this registry
// without booting the whole LLM stack.

import type {
  VisionProviderConfig,
  VisionInvocationParams,
  VisionMode,
} from './VisionProviderFallbackChain';
import { CredentialsManager } from '../CredentialsManager';
import { GROQ_PRIMARY_MODEL } from '../../llm/groqModels';
import {
  customProviderSupportsVision,
  customProviderIsLocal,
  isOllamaVisionModelByName,
} from '../../llm/visionCapability';
import {
  readActiveCustomProvider, readActiveCurlProvider, readActiveModelId, readActiveSelection, readFixedVisionModels,
  readOAuthRecordReader, readOllamaRecordTarget, readUsingOllama,
} from '../../llm/activeCustomProvider';
import { gatewaySeatReadsImages, readsImages, resolveVision } from '../../llm/visionResolver';
import { normalizeVisionBaseURL, storedVisionAnswer, storedVisionOverride, storedVisionTest } from '../../llm/visionCapabilityStore';
import { agentRouterWireModel, isAgentRouterModelId } from '../../llm/agentRouter';
import { isProviderFamilyDisabled } from '../../llm/ProviderRouter';

export interface VisionProviderBuildInputs {
  mode: VisionMode;
  localOnly: boolean;
  scopeAllowsScreenshots: boolean;
  /**
   * What the description is for (2026-10-01). `prepass` (the default) runs
   * BEFORE the answer and feeds it. `record` runs AFTER the answer and only
   * stores the screen's text so a later turn can quote it.
   */
  purpose?: 'prepass' | 'record';
  /**
   * May a signed-in Codex or Antigravity model write the record (oauthModel)?
   * Default yes. Automatic screen-share snapshots say no: they fire every
   * 10-30 s, show other people's screens, and would spend the user's ChatGPT
   * or Google quota beside their live answers (code review, 2026-10-24).
   */
  allowOAuthRecord?: boolean;
}

/**
 * Produce the ordered list of vision providers for the given mode. Order is
 * (with the Active Model not Natively, Natively moves to just before the
 * signed-in Codex / Antigravity record rung):
 *   vision_first / vision_only: Natively → OpenAI → Gemini Flash-Lite →
 *                                Gemini Flash → Claude → Gemini Pro → Groq Scout
 *                                → LiteLLM → NVIDIA NIM → … → signed-in Codex /
 *                                Antigravity (record only) → Ollama → Codex → Custom
 *   private_vision: Ollama → Codex → local Custom only
 */
export function buildVisionProviders(
  inputs: VisionProviderBuildInputs,
  // Injectable so the rung list can be EXECUTED in a test (2026-10-01): each
  // file is its own bundle, so this module carries a private copy of
  // CredentialsManager that a test cannot reach from outside.
  credentials: CredentialsManager = CredentialsManager.getInstance(),
): VisionProviderConfig[] {
  const providers: Array<VisionProviderConfig | null> = [];

  // With a LOCAL model selected the pre-pass stays off cloud providers (Evin,
  // 2026-10-01). Before this, an Ollama or local-endpoint user's screenshot
  // went to whichever cloud key was configured first, unless "Keep screenshots
  // on this device" was on. Only local rungs remain: a local custom or cURL
  // endpoint that reads images runs the pre-pass; Ollama gets none and reads
  // the screenshot in the answer itself.
  //
  // The RECORD is exempt (Evin, 2026-10-01): it goes to a cloud provider when
  // one is available, so an Ollama user can still ask about an earlier screen,
  // unless "Keep screenshots on this device" is on.
  const cloudAllowed = inputs.mode !== 'private_vision'
    && (inputs.purpose === 'record' || !selectionIsLocal());

  // Natively reads the screen FIRST only when it is the Active Model
  // (2026-12-09). For a user on their own model it comes after their own API
  // keys, as it does for answers: before this, every screenshot went to
  // Natively first and spent the plan's AI usage even with the user's own
  // vision-capable key set up. It stays ahead of the signed-in Codex /
  // Antigravity record rung, which is last on purpose. Unknown Active Model
  // (no helper yet): the order is unchanged.
  // The selection, not the raw model id: a custom / cURL / Ollama pick leaves
  // a stale model id behind (possibly 'natively'). The id is only the fallback
  // when the helper cannot name a selection.
  const selection = readActiveSelection();
  const activeModel = readActiveModelId();
  const nativelyActive = selection ? selection.provider === 'natively' : activeModel === 'natively';
  // Automatic screen-share snapshots (allowOAuthRecord: false, every 10-30 s)
  // keep the old order: moving them onto the user's own pay-per-use keys is a
  // new background cost nobody asked for. The Natively AI switch stops them
  // spending the plan.
  const nativelyLast = inputs.allowOAuthRecord !== false
    && (selection !== null || activeModel !== '') && !nativelyActive;

  if (cloudAllowed) {
    if (!nativelyLast) providers.push(natively(credentials, inputs));
    providers.push(openai(credentials, inputs));
    // Gemini cascade leads with flash-lite (cheapest/fastest), then flash.
    providers.push(geminiFlashLite(credentials, inputs));
    providers.push(geminiFlash(credentials, inputs));
    providers.push(claude(credentials, inputs));
    providers.push(geminiPro(credentials, inputs));
    providers.push(groqScout(credentials, inputs));
    // OpenAI-compatible gateways, last among the cloud rungs. Added 2026-09-03:
    // they were absent entirely, so a profile whose only configured provider was
    // a LiteLLM proxy produced an EMPTY chain and ScreenUnderstandingService
    // reported "no vision-capable provider" for every screenshot — verified live.
    //
    // Seated ONLY when the gateway is the SELECTED model, which is what
    // streamVisionWithFallback enforces — it excludes an unselected gateway
    // outright rather than ordering it last, and this comment previously
    // misdescribed that (code review, 2026-09-04). The distinction matters: a
    // configured base URL is not a standing offer to serve images. Auto-recruiting
    // one as a fallback would send a screenshot to a proxy the user had not
    // pointed this turn at, and the streaming chain would never have done so —
    // two subsystems, two privacy policies.
    providers.push(litellm(credentials, inputs));
    providers.push(nvidiaNim(credentials, inputs));
    providers.push(openrouter(credentials, inputs));
    providers.push(fluxion(credentials, inputs));
    providers.push(agentrouter(credentials, inputs));
    // Unlike the four above, this one knows per model whether it can read an
    // image — see ninerouter() for why that matters, and why an empty
    // catalogue still seats it.
    providers.push(ninerouter(credentials, inputs));
    providers.push(opencode(credentials, inputs));
    providers.push(opendesign(credentials, inputs));
    providers.push(deepseek(credentials, inputs));
    if (nativelyLast) providers.push(natively(credentials, inputs));
    // Last of the cloud rungs: only when nothing above can read the screen.
    providers.push(oauthModel(inputs));
  }

  // Local providers — always allowed, including in private_vision.
  providers.push(ollama(credentials, inputs));
  providers.push(codex(credentials, inputs));
  providers.push(custom(credentials, inputs));
  providers.push(curl(credentials, inputs));

  return (providers.filter(p => p !== null) as VisionProviderConfig[]).map(withUserOverride);
}

// ─── Provider builders ────────────────────────────────────────────────────

function natively(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  // Natively AI switched off in Settings > AI Providers (2026-12-09): not a
  // rung. LLMHelper's outbound boundary would refuse it anyway, but only after
  // the chain had spent an attempt on it.
  const apiKey = isProviderFamilyDisabled('natively', creds.getDisabledProviders?.() ?? [])
    ? null
    : creds.getNativelyApiKey();
  return {
    id: 'natively',
    displayName: 'Natively API',
    modelId: 'natively',
    isLocal: false,
    isConfigured: !!apiKey,
    supportsVision: !!apiKey,
    scopeAllowsScreenshots: true,
    hint: 'natively',
    invoke: async (p) => callLLMHelperVision('natively', p),
  };
}

function openai(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getOpenaiApiKey();
  return {
    id: 'openai',
    displayName: 'OpenAI',
    // The model runVisionRequest('openai') actually sends to (it was a stale `gpt-4o`).
    modelId: readFixedVisionModels().openai ?? 'gpt-4o',
    isLocal: false,
    isConfigured: !!apiKey,
    supportsVision: !!apiKey,
    scopeAllowsScreenshots: true,
    hint: 'openai',
    invoke: async (p) => callLLMHelperVision('openai', p),
  };
}

function geminiFlashLite(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getGeminiApiKey();
  return {
    id: 'gemini_flash_lite',
    displayName: 'Gemini Flash-Lite',
    modelId: 'gemini-3.1-flash-lite',
    isLocal: false,
    isConfigured: !!apiKey,
    supportsVision: !!apiKey,
    scopeAllowsScreenshots: true,
    hint: 'gemini',
    invoke: async (p) => callLLMHelperVision('gemini_flash_lite', p),
  };
}

function geminiFlash(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getGeminiApiKey();
  return {
    id: 'gemini_flash',
    displayName: 'Gemini Flash',
    modelId: 'gemini-3.8-flash',
    isLocal: false,
    isConfigured: !!apiKey,
    supportsVision: !!apiKey,
    scopeAllowsScreenshots: true,
    hint: 'gemini',
    invoke: async (p) => callLLMHelperVision('gemini_flash', p),
  };
}

function claude(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getClaudeApiKey();
  return {
    id: 'claude',
    displayName: 'Claude',
    modelId: readFixedVisionModels().claude ?? 'claude-sonnet-4-6',
    isLocal: false,
    isConfigured: !!apiKey,
    supportsVision: !!apiKey,
    scopeAllowsScreenshots: true,
    hint: 'claude',
    invoke: async (p) => callLLMHelperVision('claude', p),
  };
}

function geminiPro(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getGeminiApiKey();
  return {
    id: 'gemini_pro',
    displayName: 'Gemini Pro',
    modelId: 'gemini-3.1-pro-preview',
    isLocal: false,
    isConfigured: !!apiKey,
    supportsVision: !!apiKey,
    scopeAllowsScreenshots: true,
    hint: 'gemini',
    invoke: async (p) => callLLMHelperVision('gemini_pro', p),
  };
}

function groqScout(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getGroqApiKey();
  return {
    // The `groq_scout` id is a stable key (health tracking, telemetry, the
    // provider-order tests) and stays even though Scout itself is gone. The
    // model id is derived, not repeated — a second literal is how the NEXT
    // retirement gets missed in one of the two places.
    id: 'groq_scout',
    displayName: `Groq (${GROQ_PRIMARY_MODEL})`,
    modelId: GROQ_PRIMARY_MODEL,
    isLocal: false,
    isConfigured: !!apiKey,
    supportsVision: !!apiKey,
    scopeAllowsScreenshots: true,
    hint: 'groq',
    invoke: async (p) => callLLMHelperVision('groq_scout', p),
  };
}

function ollama(_creds: CredentialsManager, inputs: VisionProviderBuildInputs): VisionProviderConfig {
  // The after-the-answer RECORD only (2026-10-01, Evin's rule: "send it to
  // cloud if available, else send it to the Ollama model"). The PRE-PASS never
  // uses Ollama: it runs before the answer inside 6 s, and Ollama reads the
  // screenshot in the answer itself.
  //
  // Fed by the live helper, not the credential store: this rung used to read
  // `ollamaBaseUrl` / `ollamaModel` from credentials, which nothing ever wrote,
  // so it had never run. The helper names the model only when Ollama is the
  // SELECTED provider and `/api/show` (else the name list) says an installed
  // model reads images; ScreenUnderstandingService resolves it before building.
  //
  // "Local" is earned from the daemon's host, as for the custom and cURL
  // rungs: OLLAMA_URL / switchToOllama can point at another machine, and that
  // must not satisfy "Keep screenshots on this device".
  const target = inputs.purpose === 'record' ? readOllamaRecordTarget() : null;
  return {
    id: 'ollama',
    displayName: target ? `Ollama (${target.model})` : 'Ollama (local)',
    modelId: target?.model,
    isLocal: !!target && customProviderIsLocal({ curlCommand: target.url }),
    isConfigured: !!target,
    supportsVision: !!target,
    scopeAllowsScreenshots: true,
    hint: 'ollama',
    invoke: async (p) => callLLMHelperVision('ollama', p),
  };
}

function codex(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const cliPath = (creds.getAllCredentials() as any)?.codexCliPath as string | undefined;
  // Codex CLI vision capability is not yet verified across builds — we configure
  // the provider as available but the vision flag is conservative. See ROADMAP.
  //
  // SAFETY — READ BEFORE FLIPPING `supportsVision` TO TRUE.
  // `isLocal: true` below is a ROUTING hint (no API key, runs via a local CLI
  // binary), NOT a statement about where the pixels go. Codex CLI sends to
  // chatgpt.com/backend-api/codex/responses — it is a CLOUD vision provider.
  //
  // VisionProviderFallbackChain implements `private_vision` as "skip every
  // provider where isLocal !== true", so the moment `supportsVision` becomes
  // true this entry becomes a private_vision-eligible CLOUD destination, and
  // the Settings copy "Use a local vision model (Ollama) only. Cloud vision is
  // never called." becomes false on the one screenshot path that is wired.
  //
  // This is inert TODAY only because `supportsVision: false` and `invoke`
  // throws. Do not enable it: Codex already reads screenshots for the RECORD
  // through oauthModel() (2026-10-24), and turning this on would add a second
  // Codex attempt to every chain. If it is ever enabled for the pre-pass
  // instead, it MUST also keep `isLocal: false` (or the chain needs a separate
  // `isOnDevice` predicate). Note
  // electron/llm/visionPolicy.ts deliberately does NOT share this predicate —
  // its `isLocalVisionProvider()` is Ollama-only for exactly this reason.
  return {
    id: 'codex_cli',
    displayName: 'Codex CLI',
    modelId: (creds.getAllCredentials() as any)?.codexCliModel,
    // false since 2026-10-01: Codex sends to chatgpt.com. `true` was a routing
    // hint that would have made this rung eligible under "Keep screenshots on
    // this device" the day `supportsVision` was flipped (see SAFETY above).
    isLocal: false,
    // `codexCliPath` lives in SettingsManager, never in the credential store,
    // so this has always been false. No Codex pre-pass is built: it is a slow
    // reasoning route, the pre-pass has 6 s, and a rung that cannot answer in
    // time delays every screenshot answer by that much.
    isConfigured: !!cliPath,
    supportsVision: false,
    scopeAllowsScreenshots: true,
    hint: 'codex',
    invoke: async () => { throw new Error('Codex CLI vision unverified — capability disabled'); },
  };
}

function custom(creds: CredentialsManager, inputs: VisionProviderBuildInputs): VisionProviderConfig {
  // The active custom provider lives on the live LLMHelper instance (set via
  // switchToCustom in main.ts). That is the ONLY provider this entry may
  // advertise, because `invoke` resolves the provider from that same instance
  // (runVisionRequest reads this.customProvider).
  //
  // There used to be a `|| customProviders[0]` fallback here, which broke that
  // correspondence in both directions: with a cloud model selected it seated an
  // entry whose invoke throws "No custom provider configured", and with two
  // legacy providers configured it gated on #1's flags while sending to #2 —
  // directly against the comment above it. If no custom provider is active,
  // there is no custom vision target, and isConfigured:false skips the rung.
  const active = readActiveCustomProvider();

  // Both answers come from the SHARED predicates rather than a local copy.
  // `multimodal === true` here disagreed with customProviderSupportsVision in
  // the streaming chain: it read the Settings default of "Auto-detect" (which
  // stores no flag at all) as "no vision", so auto-detect was dead on this
  // path, and it trusted an explicit flag on a template that cannot carry an
  // image, committing to a provider that then dropped the screenshot.
  const multimodal = customProviderSupportsVision(active);
  // Keeps `private_vision` from calling a public custom endpoint. The local
  // copy this replaces recognized only loopback and .local, so an LM Studio box
  // at 192.168.1.50 was "local" to the streaming chain and "cloud" here.
  const localOnly = customProviderIsLocal(active);

  return {
    id: 'custom',
    displayName: active?.name || 'Custom Provider',
    modelId: (active as any)?.model,
    isLocal: localOnly,
    isConfigured: !!active,
    supportsVision: multimodal,
    scopeAllowsScreenshots: inputs.scopeAllowsScreenshots,
    hint: 'custom',
    invoke: async (p) => callLLMHelperVision('custom', p),
  };
}

/**
 * A LiteLLM proxy as a vision rung.
 *
 * `isConfigured` keys off the base URL, matching every other LiteLLM gate in the
 * app (ipcHandlers' modelAvailable) — the API key is optional because a keyless
 * local proxy is supported.
 *
 * `supportsVision` cannot be answered from here: the proxy fronts arbitrary
 * upstreams and only its own config knows whether the routed model takes images.
 * Seating it as vision-capable is the honest choice — the alternative, gating on
 * a guess, is what produced "no vision provider configured" for users who had
 * one. It sits last among the cloud rungs, so a wrong guess costs one failed
 * attempt and the chain moves on; the health tracker deprioritizes it after that.
 */
function litellm(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const baseURL = creds.getLitellmBaseURL();
  // The SELECTED model, not the saved preference: runVisionRequest dispatches
  // against LLMHelper's live currentModelId, so a rung seated off a stored
  // preference would advertise one model and execute another.
  const activeModelId = readActiveModelId();
  const isSelected = /^litellm\//i.test(activeModelId);
  const modelId = isSelected ? activeModelId : '';
  return {
    id: 'litellm',
    displayName: modelId ? `LiteLLM (${modelId.replace(/^litellm\//, '')})` : 'LiteLLM proxy',
    modelId,
    isLocal: false,
    isConfigured: !!baseURL && isSelected,
    // A model tested as text-only is not seated; untested seats as before.
    // The rule LLMHelper's streaming chain uses (2026-10-01).
    supportsVision: !!baseURL && isSelected
      && gatewaySeatReadsImages('litellm', modelId, registryVisionFacts(normalizeVisionBaseURL(baseURL))),
    scopeAllowsScreenshots: true,
    hint: 'generic',
    invoke: async (p) => callLLMHelperVision('litellm', p),
  };
}


/**
 * A 9Router instance as a vision rung.
 *
 * Differs from litellm() above in exactly one way, and it is the point of the
 * whole seat: `supportsVision` is ANSWERED rather than assumed. LiteLLM's
 * builder seats every proxied model as vision-capable because /model/info says
 * nothing about modalities, and its comment is right that gating on a guess is
 * what produced "no vision provider configured" for users who had one.
 *
 * 9Router's /v1/models reports `capabilities.vision` per model, and the
 * discovery path persists the vision-capable subset. On a stock instance 30 of
 * 47 are capable and 17 are not, so assuming would route screenshots into
 * seventeen models that cannot read them.
 *
 * An EMPTY persisted list means the catalogue has never been fetched, which is
 * UNKNOWN, not "none" — so it falls back to LiteLLM's behaviour and seats the
 * rung. Failing closed on absent data is the bug, not the fix.
 */
function ninerouter(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const baseURL = creds.getNinerouterBaseURL();
  // The SELECTED model, not the stored preference — same reason litellm() gives:
  // runVisionRequest dispatches against LLMHelper's live currentModelId.
  const activeModelId = readActiveModelId();
  const isSelected = /^ninerouter\//i.test(activeModelId);
  const modelId = isSelected ? activeModelId : '';
  const wireId = modelId.replace(/^ninerouter\//i, '');
  // The same rule LLMHelper's streaming chain seats this rung by (2026-10-01).
  const supportsImages = gatewaySeatReadsImages('ninerouter', modelId,
    registryVisionFacts(normalizeVisionBaseURL(baseURL), { ninerouterVisionModels: creds.getNinerouterVisionModels?.() || [] }));
  return {
    id: 'ninerouter',
    displayName: modelId ? `9Router (${wireId})` : '9Router',
    modelId,
    isLocal: false,
    isConfigured: !!baseURL && isSelected,
    supportsVision: !!baseURL && isSelected && supportsImages,
    scopeAllowsScreenshots: true,
    hint: 'generic',
    invoke: async (p) => callLLMHelperVision('ninerouter', p),
  };
}

/**
 * OpenCode as a vision rung.
 *
 * Same shape as ninerouter(): that provider's catalogue is the only
 * trustworthy answer to "does this model read images?", and its per-model
 * answer is persisted and read back through visionCapabilityStore. OpenCode is
 * the same case with a sharper edge: a text-only model answers HTTP 200 with a
 * confident answer that never saw the screenshot, so "send it and see" is worse
 * than refusing. An unknown answer still seats the rung (SEAT_ON_UNKNOWN).
 */
function opencode(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getOpencodeApiKey?.();
  // The SELECTED model, not the stored preference: runVisionRequest dispatches
  // against LLMHelper's live currentModelId.
  const activeModelId = readActiveModelId();
  const isSelected = /^opencode\//i.test(activeModelId);
  const modelId = isSelected ? activeModelId : '';
  const supportsImages = gatewaySeatReadsImages('opencode', modelId,
    registryVisionFacts('', { opencodeVisionModels: creds.getOpencodeVisionModels?.() || [] }));
  return {
    id: 'opencode',
    displayName: modelId ? `OpenCode (${modelId.replace(/^opencode\//, '')})` : 'OpenCode',
    modelId,
    isLocal: false,
    isConfigured: !!apiKey && isSelected,
    supportsVision: !!apiKey && isSelected && supportsImages,
    scopeAllowsScreenshots: true,
    hint: 'generic',
    invoke: async (p) => callLLMHelperVision('opencode', p),
  };
}

/** An NVIDIA NIM endpoint as a vision rung. Same reasoning as litellm() above. */
function nvidiaNim(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getNvidiaNimApiKey?.();
  const activeModelId = readActiveModelId();
  const isSelected = /^nvidia_nim\//i.test(activeModelId);
  const modelId = isSelected ? activeModelId : '';
  return {
    id: 'nvidia_nim',
    displayName: modelId ? `NVIDIA NIM (${modelId.replace(/^nvidia_nim\//, '')})` : 'NVIDIA NIM',
    modelId,
    isLocal: false,
    isConfigured: !!apiKey && isSelected,
    supportsVision: !!apiKey && isSelected && gatewaySeatReadsImages('nvidia_nim', modelId, registryVisionFacts()),
    scopeAllowsScreenshots: true,
    hint: 'generic',
    invoke: async (p) => callLLMHelperVision('nvidia_nim', p),
  };
}

/**
 * OpenRouter as a vision rung. Same reasoning as litellm() and nvidiaNim():
 * gated on `isSelected`, so it is only ever a rung for the model the user
 * actually picked and never gets auto-recruited into someone else's turn.
 *
 * Registered rather than omitted DELIBERATELY. All three shipped presets take
 * images, and without an entry here a user whose only configured provider is
 * OpenRouter would get "no vision provider" on every screenshot while the
 * streaming chain was perfectly willing to call it — the gap litellm()'s own
 * comment records having fixed.
 */
function openrouter(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getOpenrouterApiKey?.();
  const activeModelId = readActiveModelId();
  const isSelected = /^openrouter\//i.test(activeModelId);
  const modelId = isSelected ? activeModelId : '';
  return {
    id: 'openrouter',
    displayName: modelId ? `OpenRouter (${modelId.replace(/^openrouter\//, '')})` : 'OpenRouter',
    modelId,
    isLocal: false,
    isConfigured: !!apiKey && isSelected,
    // The rule LLMHelper's streaming chain seats this rung by (2026-10-01):
    // OpenRouter's own catalogue, when fetched, decides.
    supportsVision: !!apiKey && isSelected
      && gatewaySeatReadsImages('openrouter', modelId, registryVisionFacts()),
    scopeAllowsScreenshots: true,
    hint: 'generic',
    invoke: async (p) => callLLMHelperVision('openrouter', p),
  };
}

function opendesign(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getOpendesignApiKey?.();
  const activeModelId = readActiveModelId();
  const isSelected = /^opendesign\//i.test(activeModelId);
  const modelId = isSelected ? activeModelId : '';
  return {
    id: 'opendesign',
    displayName: modelId ? `OpenDesign Go (${modelId.replace(/^opendesign\//, '')})` : 'OpenDesign Go',
    modelId,
    isLocal: false,
    isConfigured: !!apiKey && isSelected,
    supportsVision: !!apiKey && isSelected
      && gatewaySeatReadsImages('opendesign', modelId, registryVisionFacts()),
    scopeAllowsScreenshots: true,
    hint: 'generic',
    invoke: async (p) => callLLMHelperVision('opendesign', p),
  };
}

/**
 * Fluxion AI as a vision rung. Same `isSelected` gate as the three gateways
 * above, and for Fluxion the gate is doing more work than it is for them: its
 * model ids are the upstream vendors' own, so an ungated Fluxion rung would be
 * indistinguishable in the logs from the user's real Anthropic/OpenAI/Gemini
 * provider while spending a different account.
 *
 * `supportsVision` is reported for the SELECTED model only, and the image-only
 * ids (gpt-image-2, nano-banana-2) never reach here because modelFetcher drops
 * them from the chat catalogue — they answer on /v1/images/generations, which
 * is not a chat endpoint at all.
 */
function fluxion(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getFluxionApiKey?.();
  const activeModelId = readActiveModelId();
  const isSelected = /^fluxion\//i.test(activeModelId);
  const modelId = isSelected ? activeModelId : '';
  return {
    id: 'fluxion',
    displayName: modelId ? `Sidrune (${modelId.replace(/^fluxion\//, '')})` : 'Sidrune',
    modelId,
    isLocal: false,
    isConfigured: !!apiKey && isSelected,
    supportsVision: !!apiKey && isSelected && gatewaySeatReadsImages('fluxion', modelId, registryVisionFacts()),
    scopeAllowsScreenshots: true,
    hint: 'generic',
    invoke: async (p) => callLLMHelperVision('fluxion', p),
  };
}

/**
 * AgentRouter as a vision rung. Fluxion's `isSelected` gate, for Fluxion's
 * reason (bare vendor ids — an ungated rung would look exactly like the user's
 * real Anthropic/OpenAI provider while spending a different account), plus a
 * per-model gate from the capability table, so a model that cannot read images
 * is never handed a screenshot. All four live models can (measured 2026-09-30).
 * Mirrors the seat LLMHelper's streaming vision chain builds
 * (agentRouterModelSupportsVision), so the two cannot disagree.
 */
function agentrouter(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getAgentRouterApiKey?.();
  const activeModelId = readActiveModelId();
  const isSelected = isAgentRouterModelId(activeModelId);
  const modelId = isSelected ? activeModelId : '';
  const readsImages = isSelected && gatewaySeatReadsImages('agentrouter', activeModelId, registryVisionFacts());
  return {
    id: 'agentrouter',
    displayName: modelId ? `AgentRouter (${agentRouterWireModel(modelId)})` : 'AgentRouter',
    modelId,
    isLocal: false,
    isConfigured: !!apiKey && isSelected,
    supportsVision: !!apiKey && readsImages,
    scopeAllowsScreenshots: true,
    hint: 'generic',
    invoke: async (p) => callLLMHelperVision('agentrouter', p),
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────

// The saved facts both screenshot paths read: provider catalogues and one-time
// test results (visionCapabilityStore). `baseURL` is the normalised address of a
// self-hosted provider, '' for hosted services — the key LLMHelper writes under.
/**
 * Direct DeepSeek, for the model the user selected (2026-10-01). Seated only
 * when the resolver says that model reads images — the name list for Flash
 * (measured), or a passed one-time test. Never on unknown: deepseek-v4-pro
 * answers HTTP 200 without seeing the image. Last among the cloud rungs, so it
 * matters only when nothing faster is configured; before this a DeepSeek-only
 * user got no pre-pass at all.
 */
function deepseek(creds: CredentialsManager, _inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const apiKey = creds.getDeepseekApiKey?.();
  const selection = readActiveSelection();
  const isSelected = selection?.provider === 'deepseek';
  const modelId = isSelected ? selection!.model : '';
  const reads = isSelected
    && readsImages(resolveVision({ provider: 'deepseek', model: modelId }, registryVisionFacts()), false);
  return {
    id: 'deepseek',
    displayName: modelId ? `DeepSeek (${modelId})` : 'DeepSeek',
    modelId,
    isLocal: false,
    isConfigured: !!apiKey && isSelected,
    supportsVision: !!apiKey && reads,
    scopeAllowsScreenshots: true,
    hint: 'generic',
    invoke: async (p) => callLLMHelperVision('deepseek', p),
  };
}

function oauthModel(inputs: VisionProviderBuildInputs): VisionProviderConfig | null {
  // The after-the-answer RECORD only, the same split as the Ollama rung. Codex
  // and Antigravity sign in with OAuth, so this registry saw no key for either
  // and a user with no vision key of any other kind had no rung at all: every
  // screenshot ended `all_vision_failed` and no follow-up could quote the
  // screen (issue #647). The streaming chain already sends the screenshot to
  // them in the answer, so they write the record too rather than leave it
  // empty. Which one, and when, is LLMHelper.getOAuthRecordReader's rule —
  // the streaming chain's own availability rule.
  //
  // Never the PRE-PASS: Codex is a reasoning route that cannot transcribe a
  // screen inside its 6 s, and a rung that always times out there would add
  // that much to every screenshot answer (see codex()).
  //
  // A cloud send, so it sits inside `cloudAllowed`: "Keep screenshots on this
  // device" never reaches it.
  // Absent, not "not configured", outside the record: it can never run there,
  // and a skipped entry in every pre-pass ledger would read as a failure.
  if (inputs.purpose !== 'record') return null;
  const reader = inputs.allowOAuthRecord !== false ? readOAuthRecordReader() : null;
  return {
    id: 'oauth_model',
    displayName: !reader ? 'Codex / Antigravity'
      : reader.family === 'codex-cli' ? `Codex CLI (${reader.model})`
      : `Antigravity (${reader.model.replace(/^antigravity:/, '')})`,
    modelId: reader?.model,
    isLocal: false,
    isConfigured: !!reader,
    supportsVision: !!reader,
    scopeAllowsScreenshots: true,
    hint: 'generic',
    invoke: async (p) => callLLMHelperVision('oauth_model', p),
  };
}

/**
 * UNREACHABLE FROM THE UI TODAY (found in phase 5c-2): only the
 * `switch-to-curl-provider` IPC selects a cURL-lane provider, the preload does
 * not expose it, and saved cURL providers are loaded as custom providers (the
 * rung above). This rung works if that lane is ever revived.
 *
 * The cURL provider the user selected (2026-10-01), on the same two shared
 * predicates as the custom rung above: it must be able to carry an image, and
 * it is local only when its host is loopback or private — never by default, so
 * a hosted endpoint cannot satisfy "Keep screenshots on this device".
 */
function curl(_creds: CredentialsManager, inputs: VisionProviderBuildInputs): VisionProviderConfig {
  const selection = readActiveSelection();
  const active = selection?.provider === 'curl' ? readActiveCurlProvider() : null;
  return {
    id: 'curl',
    displayName: active?.name || 'cURL provider',
    modelId: (active as any)?.model,
    isLocal: customProviderIsLocal(active),
    isConfigured: !!active,
    supportsVision: customProviderSupportsVision(active),
    scopeAllowsScreenshots: inputs.scopeAllowsScreenshots,
    hint: 'custom',
    invoke: async (p) => callLLMHelperVision('curl', p),
  };
}

/**
 * Did the user select a model that runs on this machine? Ollama, or a custom /
 * cURL endpoint on a loopback or private host (customProviderIsLocal — never
 * "local" by default). No selection known → false: today's behaviour.
 */
function selectionIsLocal(): boolean {
  const selection = readActiveSelection();
  // No nameable selection: still local when Ollama is the selected provider
  // (it has no model name at startup, or with nothing installed).
  if (!selection) return readUsingOllama();
  if (selection.provider === 'ollama') return true;
  if (selection.provider === 'custom') return customProviderIsLocal(readActiveCustomProvider());
  if (selection.provider === 'curl') return customProviderIsLocal(readActiveCurlProvider());
  return false;
}

/**
 * The rung that carries the SELECTED model, with a key that changes whenever
 * that selection does, or null when no rung does. Vendor rungs (OpenAI,
 * Claude, Gemini, Groq, Natively) run a fixed model, so the selection does not
 * own their breaker. Used by ScreenUnderstandingService to forget a breaker
 * that was opened for a different selection.
 */
export function selectionRung(): { id: string; key: string } | null {
  const selection = readActiveSelection();
  if (!selection) return null;
  const GATEWAYS = ['litellm', 'nvidia_nim', 'openrouter', 'fluxion', 'agentrouter', 'ninerouter', 'opencode', 'opendesign', 'deepseek'];
  const id = GATEWAYS.includes(selection.provider) ? selection.provider
    : selection.provider === 'custom' || selection.provider === 'curl' ? selection.provider
    : null;
  if (!id) return null;
  // A custom or cURL provider keeps its id when its command is edited.
  const command = id === 'custom' ? readActiveCustomProvider()?.curlCommand
    : id === 'curl' ? readActiveCurlProvider()?.curlCommand : '';
  return { id, key: `${selection.provider}|${selection.model}|${command ?? ''}` };
}

function registryVisionFacts(
  baseURL = '',
  extra: { ninerouterVisionModels?: readonly string[]; opencodeVisionModels?: readonly string[] } = {},
) {
  return {
    ...extra,
    providerReportsVision: (p: string, m: string) => storedVisionAnswer(p, m, baseURL),
    testedVision: (p: string, m: string) => storedVisionTest(p, m, baseURL)?.reads,
    overriddenVision: (p: string, m: string) => storedVisionOverride(p, m, baseURL),
  };
}

// The rungs whose model is fixed, not asked of the resolver: rung id → the
// provider its model is saved under. "Reads images: Off" (Settings, phase 4)
// is about the MODEL, whichever rung would send to it — the same rule, and
// the same list, as LLMHelper.buildVisionChain's fixedRungModel.
const FIXED_RUNG_PROVIDER: Readonly<Record<string, string>> = {
  natively: 'natively', openai: 'openai', claude: 'claude', groq_scout: 'groq',
  gemini_flash_lite: 'gemini', gemini_flash: 'gemini', gemini_pro: 'gemini',
};

/** A fixed-model rung the user switched Off reads no screenshot. (A custom or
 *  cURL provider has its own "Screenshot / Vision Support" control.) */
function withUserOverride(p: VisionProviderConfig): VisionProviderConfig {
  const provider = FIXED_RUNG_PROVIDER[p.id];
  if (!p.supportsVision || !provider || !p.modelId) return p;
  return storedVisionOverride(provider, p.modelId) === false ? { ...p, supportsVision: false } : p;
}

// Single definition, re-exported. The local copy this replaces had drifted:
// it was missing llama-4, granite3.2-vision, mistral-small3.1 and
// llama-guard3-vision, so a user running one of those got no vision here while
// the streaming chain happily used it.
export function isOllamaVisionModel(modelId: string): boolean {
  return isOllamaVisionModelByName(modelId);
}

/**
 * Call into LLMHelper to run a vision request against the chosen cloud provider.
 * We funnel everything through LLMHelper.streamChat so the auth, retries, and
 * per-provider payload shape are handled in one place.
 */
async function callLLMHelperVision(providerId: string, params: VisionInvocationParams): Promise<string> {
  const helper = await getActiveLLMHelper();
  if (!helper) throw new Error('LLMHelper not initialized');
  // `signal` and `timeoutMs` used to stop here. VisionProviderFallbackChain
  // builds an AbortController per attempt and arms it with perProviderTimeoutMs
  // (12s), but this hand-off dropped both, so the chain's budget and its
  // cancellation were INERT for every cloud rung — whatever inner deadline the
  // provider method happened to carry was the real one. For the Natively rung
  // that was generateWithNatively's 8s text default, which is why every
  // screenshot in natively_debug (3).log failed at exactly 8.0s and the
  // chain's 12s never appeared anywhere.
  return helper.runVisionRequest(
    providerId,
    params.userPrompt,
    params.systemPrompt,
    params.optimized.path,
    { signal: params.signal, timeoutMs: params.timeoutMs },
  );
}

/**
 * Retrieve the live LLMHelper instance. main.ts owns the LLMHelper; we expose
 * it via a global accessor function set up there. If the accessor is missing,
 * return null and let the caller fail closed.
 */
async function getActiveLLMHelper(): Promise<any | null> {
  const g = global as any;
  if (typeof g.__nativelyGetLLMHelper === 'function') {
    try {
      return g.__nativelyGetLLMHelper();
    } catch {
      return null;
    }
  }
  return null;
}
